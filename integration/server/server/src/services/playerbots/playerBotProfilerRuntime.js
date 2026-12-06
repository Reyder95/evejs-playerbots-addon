"use strict";

// Where the game server's main thread spends its time: a CPU profile of the
// main thread for a while, summed by function and by file (self time), and
// written to the server log so PlayerbotsLogs.bat picks it up.
//
// Taken on request (/playerbots test profile [seconds]) and once on its own
// when tick lag is above the director lag limit for most of 5 minutes (at
// least 70% of the checks; lag comes in bursts, so one quiet check must not
// restart the clock), at most every 30 minutes. With a performance folder set,
// the summary and the raw V8 profile are saved there too.
//
// Memory: a sampling heap profile runs for the whole life of the server (one
// sample per 512 KB allocated, negligible cost). Every hour, and when the heap
// first passes 75%, 85% and 92% of its limit, what is still alive is summed by
// the code that allocated it, written to the log (WARN "Heap ...") and saved
// as heap-*.json, so a slow climb to the heap limit shows its owner.

const path = require("path");

const SAMPLE_INTERVAL_US = 5_000;
const DEFAULT_SECONDS = 60;
const MAX_SECONDS = 600;
const AUTO_AFTER_MS = 5 * 60_000;
const AUTO_EVERY_MS = 30 * 60_000;
const CHECK_MS = 15_000;
const TOP = 25;
const LAG_SHARE = 0.7;
const HEAP_SAMPLE_BYTES = 512 * 1024;
const HEAP_REPORT_EVERY_MS = 60 * 60_000;
const HEAP_MARKS = [75, 85, 92];

let running = null;
let lastAutoAt = 0;
let lagChecks = []; // true = above the limit, newest last
let heapSession = null;
let heapStartedAt = 0;
let lastHeapReportAt = 0;
const heapMarksHit = new Set();
let heapReporting = false;
let lastHeapSummary = null;
let timer = null;
let lastSummary = null;

function log(level, message) {
  try { require("../../utils/logger")[level](`[PlayerBots] ${message}`); } catch (_) { /* no logger */ }
}

function shortUrl(url) {
  const text = String(url || "").replace(/^file:\/\//, "");
  if (!text) return "(native)";
  const index = text.indexOf("/src/");
  return index >= 0 ? text.slice(index + 1) : path.basename(text);
}

// Self time per function and per file from a V8 CPU profile.
function summarize(profile, top = TOP) {
  const nodes = Array.isArray(profile && profile.nodes) ? profile.nodes : [];
  const samples = Array.isArray(profile && profile.samples) ? profile.samples : [];
  const deltas = Array.isArray(profile && profile.timeDeltas) ? profile.timeDeltas : [];
  const byNode = new Map(nodes.map((node) => [node.id, node]));
  const selfUs = new Map();
  for (let index = 0; index < samples.length; index += 1) {
    const id = samples[index];
    const delta = Math.max(0, Number(deltas[index + 1] ?? deltas[index]) || 0);
    selfUs.set(id, (selfUs.get(id) || 0) + delta);
  }
  const totalUs = [...selfUs.values()].reduce((sum, value) => sum + value, 0) || 1;
  const byFunction = new Map();
  const byFile = new Map();
  let idleUs = 0;
  let gcUs = 0;
  for (const [id, us] of selfUs) {
    const frame = (byNode.get(id) || {}).callFrame || {};
    const name = String(frame.functionName || "(anonymous)");
    if (name === "(idle)") { idleUs += us; continue; }
    if (name === "(garbage collector)") gcUs += us;
    const file = shortUrl(frame.url);
    const key = `${name} ${file}:${Number(frame.lineNumber) + 1}`;
    byFunction.set(key, (byFunction.get(key) || 0) + us);
    byFile.set(file, (byFile.get(file) || 0) + us);
  }
  // Who causes the work: each sample goes to the nearest playerbots frame on
  // its stack (the bot code that led to it), else the nearest server frame.
  const parentOf = new Map();
  for (const node of nodes) for (const child of node.children || []) parentOf.set(child, node.id);
  const ownerMemo = new Map();
  const frameKey = (frame) => `${String(frame.functionName || "(anonymous)")} ${shortUrl(frame.url)}:${Number(frame.lineNumber) + 1}`;
  const ownerOf = (id) => {
    if (ownerMemo.has(id)) return ownerMemo.get(id);
    let cursor = id;
    let fallback = null;
    let owner = null;
    for (let depth = 0; cursor !== undefined && depth < 200; depth += 1) {
      const frame = (byNode.get(cursor) || {}).callFrame || {};
      const url = String(frame.url || "");
      if (url.includes("/playerbots/")) { owner = frameKey(frame); break; }
      if (!fallback && url.includes("/src/")) fallback = frameKey(frame);
      cursor = parentOf.get(cursor);
    }
    const result = owner || fallback || "(outside server code)";
    ownerMemo.set(id, result);
    return result;
  };
  const byOwner = new Map();
  for (const [id, us] of selfUs) {
    const frame = (byNode.get(id) || {}).callFrame || {};
    if (frame.functionName === "(idle)") continue;
    const owner = ownerOf(id);
    byOwner.set(owner, (byOwner.get(owner) || 0) + us);
  }
  const rank = (map) => [...map].sort((a, b) => b[1] - a[1]).slice(0, top)
    .map(([key, us]) => ({ key, ms: Math.round(us / 1000), share: Math.round((us / totalUs) * 1000) / 10 }));
  return {
    seconds: Math.round(totalUs / 1e5) / 10,
    busyShare: Math.round(((totalUs - idleUs) / totalUs) * 1000) / 10,
    gcShare: Math.round((gcUs / totalUs) * 1000) / 10,
    functions: rank(byFunction),
    files: rank(byFile),
    owners: rank(byOwner),
  };
}

function writeSummary(summary, reason) {
  lastSummary = { at: new Date().toISOString(), reason, ...summary };
  // Logged as warnings so PlayerbotsLogs.bat keeps them in its errors section.
  log("warn", `Profile (${reason}): ${summary.seconds} s sampled, main thread busy ${summary.busyShare}%, garbage collection ${summary.gcShare}%.`);
  summary.files.slice(0, 15).forEach((row, index) => log("warn", `Profile file #${index + 1}: ${row.share}% ${row.ms} ms ${row.key}`));
  summary.functions.forEach((row, index) => log("warn", `Profile function #${index + 1}: ${row.share}% ${row.ms} ms ${row.key}`));
  (summary.owners || []).forEach((row, index) => log("warn", `Profile caused by #${index + 1}: ${row.share}% ${row.ms} ms ${row.key}`));
}

// Profiles the main thread for `seconds`; resolves with the summary.
function start(seconds = DEFAULT_SECONDS, reason = "requested") {
  if (running) return { started: false, message: "A profile is already running." };
  const duration = Math.max(5, Math.min(MAX_SECONDS, Math.trunc(Number(seconds) || DEFAULT_SECONDS)));
  let inspector;
  try { inspector = require("node:inspector"); } catch (error) { return { started: false, message: `Profiler unavailable: ${error.message}` }; }
  const session = new inspector.Session();
  const post = (method, params = {}) => new Promise((resolve, reject) =>
    session.post(method, params, (error, result) => (error ? reject(error) : resolve(result))));
  running = (async () => {
    try {
      session.connect();
      await post("Profiler.enable");
      await post("Profiler.setSamplingInterval", { interval: SAMPLE_INTERVAL_US });
      await post("Profiler.start");
      log("info", `Profiling the main thread for ${duration} s (${reason}).`);
      await new Promise((resolve) => { const wait = setTimeout(resolve, duration * 1000); if (wait.unref) wait.unref(); });
      const { profile } = await post("Profiler.stop");
      const summary = summarize(profile);
      writeSummary(summary, reason);
      try { require("./playerBotPerfLogRuntime").saveProfile({ at: new Date().toISOString(), reason, ...summary }, profile); } catch (_) { /* log only */ }
      return summary;
    } catch (error) {
      log("warn", `Profile failed: ${error.message}`);
      return null;
    } finally {
      try { session.disconnect(); } catch (_) { /* closed */ }
      running = null;
    }
  })();
  return { started: true, seconds: duration, message: `Profiling the main thread for ${duration} s; the result goes to the server log (run PlayerbotsLogs.bat after).` };
}

// Once tick lag has been above the director lag limit for at least 70% of
// the checks over 5 minutes, take one 60 s profile (at most every 30 minutes).
// A file named "profile-now" in the perf folder (_local/playerbots-perf)
// asks for a profile at once; it is removed when the profile starts. Bot
// jobs starting late count like tick lag (the autoscale's lateness limit).
function requestedByFile() {
  try {
    const folder = require("./playerBotPerfLogRuntime").dir();
    if (!folder) return false;
    const fs = require("node:fs");
    const flag = require("node:path").join(folder, "profile-now");
    if (!fs.existsSync(flag)) return false;
    fs.unlinkSync(flag);
    return true;
  } catch (_) { return false; }
}

function checkLag() {
  checkHeap();
  if (running) return;
  if (requestedByFile()) {
    start(DEFAULT_SECONDS, "requested by the profile-now file");
    return;
  }
  let lag = 0;
  let limit = 1000;
  let late = 0;
  try { lag = Number(require("./playerBotLoadController").getPlayerBotLoadController().getStatus().eventLoopP95Ms) || 0; } catch (_) { return; }
  try { limit = Number(require("./playerBotConfigurationRuntime").getSettings().directorLagLimitMs) || 1000; } catch (_) { limit = 1000; }
  try { late = Number(require("./playerBotAutonomyRuntime").stepLatenessMs()) || 0; } catch (_) { late = 0; }
  const lateLimit = Number(process.env.EVEJS_PLAYER_BOTS_AUTOSCALE_LATENESS_MS) || 60_000;
  const now = Date.now();
  const window = Math.max(1, Math.round(AUTO_AFTER_MS / CHECK_MS));
  // Late steps count only on a busy thread (lateness on an idle one is the
  // scheduler's queue, which a CPU profile does not show).
  lagChecks.push(lag > limit || (late > lateLimit * 5 && lag > 50));
  if (lagChecks.length > window) lagChecks = lagChecks.slice(-window);
  if (lagChecks.length < window || now - lastAutoAt < AUTO_EVERY_MS) return;
  const above = lagChecks.filter(Boolean).length;
  if (above < window * LAG_SHARE) return;
  lastAutoAt = now;
  start(DEFAULT_SECONDS, `tick lag above ${limit} ms or bot steps over ${Math.round(lateLimit * 5 / 1000)} s late in ${above} of ${window} checks over 5 minutes`);
}

// Live allocations by allocating function, file and owner (the nearest
// playerbots frame, else the nearest server frame), from a sampling heap
// profile.
function summarizeHeap(profile, top = TOP) {
  const byFunction = new Map();
  const byFile = new Map();
  const byOwner = new Map();
  let total = 0;
  const add = (map, key, bytes) => map.set(key, (map.get(key) || 0) + bytes);
  const frameKey = (frame) => `${String(frame.functionName || "(anonymous)")} ${shortUrl(frame.url)}:${Number(frame.lineNumber) + 1}`;
  const stack = [{ node: profile && profile.head, owner: null, fallback: null }];
  let guard = 0;
  while (stack.length && guard < 2_000_000) {
    guard += 1;
    const { node, owner, fallback } = stack.pop();
    if (!node) continue;
    const frame = node.callFrame || {};
    const url = String(frame.url || "");
    const nextOwner = owner || (url.includes("/playerbots/") ? frameKey(frame) : null);
    const nextFallback = url.includes("/src/") ? frameKey(frame) : fallback;
    const bytes = Math.max(0, Number(node.selfSize) || 0);
    if (bytes > 0) {
      total += bytes;
      add(byFunction, frameKey(frame), bytes);
      add(byFile, shortUrl(frame.url), bytes);
      // The owner is the innermost playerbots frame: walking down, a deeper
      // playerbots frame replaces an outer one.
      const deepOwner = url.includes("/playerbots/") ? frameKey(frame) : nextOwner;
      add(byOwner, deepOwner || nextFallback || "(outside server code)", bytes);
    }
    for (const child of node.children || []) {
      stack.push({ node: child, owner: url.includes("/playerbots/") ? frameKey(frame) : nextOwner, fallback: nextFallback });
    }
  }
  const rank = (map) => [...map].sort((a, b) => b[1] - a[1]).slice(0, top)
    .map(([key, bytes]) => ({ key, mb: Math.round(bytes / 1048576), share: Math.round((bytes / (total || 1)) * 1000) / 10 }));
  return { sampledMb: Math.round(total / 1048576), functions: rank(byFunction), files: rank(byFile), owners: rank(byOwner) };
}

function heapPost(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (!heapSession) { reject(new Error("heap sampling is not running")); return; }
    heapSession.post(method, params, (error, result) => (error ? reject(error) : resolve(result)));
  });
}

async function startHeapSampling() {
  if (heapSession || process.env.EVEJS_PLAYER_BOTS_HEAP_SAMPLING === "0") return false;
  try {
    const inspector = require("node:inspector");
    heapSession = new inspector.Session();
    heapSession.connect();
    await heapPost("HeapProfiler.enable");
    await heapPost("HeapProfiler.startSampling", { samplingInterval: HEAP_SAMPLE_BYTES });
    heapStartedAt = Date.now();
    lastHeapReportAt = heapStartedAt;
    return true;
  } catch (error) {
    log("warn", `Heap sampling unavailable: ${error.message}`);
    try { heapSession && heapSession.disconnect(); } catch (_) { /* closed */ }
    heapSession = null;
    return false;
  }
}

function heapUse() {
  const v8 = require("v8");
  const stats = v8.getHeapStatistics();
  const used = Number(stats.used_heap_size) || 0;
  const limit = Number(stats.heap_size_limit) || 1;
  return { used, limit, percent: Math.round((used / limit) * 1000) / 10 };
}

// Sums what the heap sampling saw still alive; resolves with the summary.
async function heapReport(reason = "requested") {
  if (heapReporting) return null;
  if (!heapSession && !(await startHeapSampling())) return null;
  heapReporting = true;
  try {
    const { profile } = await heapPost("HeapProfiler.getSamplingProfile");
    const use = heapUse();
    const summary = {
      at: new Date().toISOString(), reason,
      heapMb: Math.round(use.used / 1048576), limitMb: Math.round(use.limit / 1048576), percent: use.percent,
      sampledSinceMin: Math.round((Date.now() - heapStartedAt) / 60_000),
      ...summarizeHeap(profile),
    };
    lastHeapSummary = summary;
    log("warn", `Heap (${reason}): ${summary.heapMb} of ${summary.limitMb} MB (${summary.percent}%); ${summary.sampledMb} MB of live allocations sampled over ${summary.sampledSinceMin} min.`);
    summary.owners.slice(0, 15).forEach((row, index) => log("warn", `Heap kept by #${index + 1}: ${row.share}% ${row.mb} MB ${row.key}`));
    summary.functions.slice(0, 15).forEach((row, index) => log("warn", `Heap allocated in #${index + 1}: ${row.share}% ${row.mb} MB ${row.key}`));
    try { require("./playerBotPerfLogRuntime").saveHeap(summary, profile); } catch (_) { /* log only */ }
    return summary;
  } catch (error) {
    log("warn", `Heap report failed: ${error.message}`);
    return null;
  } finally {
    heapReporting = false;
  }
}

function checkHeap() {
  if (!heapSession || heapReporting) return;
  let use;
  try { use = heapUse(); } catch (_) { return; }
  const now = Date.now();
  const mark = HEAP_MARKS.filter((value) => use.percent >= value && !heapMarksHit.has(value)).pop();
  if (mark) {
    for (const value of HEAP_MARKS) if (value <= mark) heapMarksHit.add(value);
    lastHeapReportAt = now;
    heapReport(`heap passed ${mark}% of its limit`);
    return;
  }
  if (now - lastHeapReportAt >= HEAP_REPORT_EVERY_MS) {
    lastHeapReportAt = now;
    heapReport("hourly");
  }
}

function startWatch() {
  if (timer || process.env.EVEJS_PLAYER_BOTS_AUTO_PROFILE === "0") return;
  timer = setInterval(checkLag, CHECK_MS);
  if (timer.unref) timer.unref();
  startHeapSampling();
}

function stopWatch() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  start, startWatch, stopWatch, heapReport,
  status: () => ({ running: Boolean(running), last: lastSummary, heap: lastHeapSummary }),
  _testing: { summarize, summarizeHeap, checkLag, lagChecks: () => lagChecks, reset() { lagChecks = []; lastAutoAt = 0; heapMarksHit.clear(); } },
};
