"use strict";

// The last 24 hours of the universe, one sample a minute, for the dashboard's
// graphs: who is online, in space and working against the living floor, the
// server's health, what the director did, and the mix of jobs. Kept in memory
// and saved beside the perf records (EVEJS_PLAYER_BOTS_PERF_DIR) every ten
// minutes, so a restart keeps the graphs.

const fs = require("node:fs");
const path = require("node:path");

const SAMPLE_EVERY_MS = 60_000;
const KEEP = 24 * 60; // samples
const SAVE_EVERY = 10; // samples
const JOB_KINDS_KEPT = 8;

let samples = [];
let timer = null;
let lastTotals = null;
let sinceSave = 0;
let sampling = false;

function safe(fn, fallback = null) {
  try { return fn(); } catch (_) { return fallback; }
}

function file() {
  const dir = String(process.env.EVEJS_PLAYER_BOTS_PERF_DIR || "").trim();
  return dir ? path.join(dir, "history-24h.json") : "";
}

function load() {
  const target = file();
  if (!target) return;
  try {
    const rows = JSON.parse(fs.readFileSync(target, "utf8"));
    const since = Date.now() - KEEP * SAMPLE_EVERY_MS;
    if (Array.isArray(rows)) samples = rows.filter((row) => row && Number(row.t) >= since).slice(-KEEP);
  } catch (_) { /* no saved history yet */ }
}

function save() {
  const target = file();
  if (!target) return;
  fs.promises.mkdir(path.dirname(target), { recursive: true })
    .then(() => fs.promises.writeFile(target, JSON.stringify(samples), "utf8"))
    .catch(() => {});
}

// One sample: counts read from the same places the perf record reads them.
async function sample(now = Date.now()) {
  const space = require("./playerBotSpaceRuntime");
  const capacity = require("./playerBotCapacityRuntime");
  let sessions = 0;
  let humans = 0;
  safe(() => {
    for (const session of require("../chat/sessionRegistry").getSessions()) {
      if (!session) continue;
      if (capacity.isPlayerBotSession(session)) sessions += 1; else humans += 1;
    }
  });
  const shownOnline = safe(() => {
    const playerBots = require("./playerBotRuntime");
    const list = typeof playerBots.getPlanningRoster === "function" ? playerBots.getPlanningRoster() : playerBots.listBots();
    let count = 0;
    for (const bot of list) if (space.isShownOnline(bot.characterID)) count += 1;
    return count;
  }, 0);
  const work = safe(() => space.splitWork(), null);
  const status = safe(() => require("./playerBotDirectorProcessRuntime").status(), {}) || {};
  const snapshot = status.snapshot || {};
  const totals = status.totals || {};
  const delta = (key) => (lastTotals ? Math.max(0, (Number(totals[key]) || 0) - (Number(lastTotals[key]) || 0)) : 0);
  const assigned = delta("assigned");
  const nothing = delta("nothing");
  const tried = delta("tried");
  lastTotals = { ...totals };
  const unseenInSpace = Object.values(snapshot.unseenInSpace || {}).reduce((sum, value) => sum + (Number(value) || 0), 0)
    - (Number((snapshot.unseenInSpace || {})["no job"]) || 0);
  let lagP95 = 0;
  try {
    const telemetry = await require("./playerBotPerformanceTelemetry").getTelemetry().getSnapshot({});
    lagP95 = Math.round(Number(telemetry && telemetry.eventLoop && telemetry.eventLoop.current && telemetry.eventLoop.current.p95Ms) || 0);
  } catch (_) { lagP95 = 0; }
  const jobs = Object.entries(snapshot.kinds || {})
    .sort((left, right) => right[1] - left[1])
    .slice(0, JOB_KINDS_KEPT);
  return {
    t: now,
    online: shownOnline,
    sessions,
    humans,
    inSpace: (Number(status.inSpace) || 0) + Math.max(0, unseenInSpace),
    working: work ? work.all.size : 0,
    floor: Number(snapshot.minWorking) || 0,
    roster: Number(snapshot.roster) || 0,
    tried,
    assigned,
    nothing,
    lagP95,
    heapMb: Math.round(process.memoryUsage().heapUsed / 1048576),
    jobs: Object.fromEntries(jobs),
  };
}

async function tick() {
  if (sampling) return;
  sampling = true;
  try {
    const row = await sample();
    samples.push(row);
    if (samples.length > KEEP) samples.splice(0, samples.length - KEEP);
    sinceSave += 1;
    if (sinceSave >= SAVE_EVERY) { sinceSave = 0; save(); }
  } catch (_) { /* next minute */ } finally {
    sampling = false;
  }
}

function start() {
  if (timer) return;
  load();
  timer = setInterval(tick, SAMPLE_EVERY_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  save();
}

// The samples since `since` (ms), oldest first.
function history(since = 0) {
  const from = Number(since) || 0;
  return { everyMs: SAMPLE_EVERY_MS, samples: from ? samples.filter((row) => row.t > from) : samples.slice() };
}

module.exports = { start, stop, history, _testing: { sample, tick, reset() { samples = []; lastTotals = null; sinceSave = 0; }, get samples() { return samples; } } };
