"use strict";

// The server side of the coordinator (Stage 0; Luna, 2026-12-08).
//
// Every TICK_MS it builds a small world snapshot (aggregates only, never
// per-bot) and sends it to the coordinator process: the whole snapshot the
// first time and after the process restarts, then only what changed. The
// process answers with the queued projects that may start under the caps.
// Projects themselves live in playerBotProjectStore.
//
// The snapshot holds, per corporation, its alliance, wallet (to the nearest
// million, so it changes rarely), pilots by job, idle and working; systems
// held per alliance; active wars; the latest news; the systems in live
// players' areas; and the projects. It is built from counts the director
// process already made (aggregates()), so it never walks the roster.
//
// Off by default: EVEJS_PLAYER_BOTS_COORDINATOR=1 turns it on. With it off,
// nothing here runs and the server behaves as before.

const path = require("path");

const TICK_MS = 60_000;
const RESTART_MS = 30_000;
const MAX_BYTES = 200_000;
const SLOW_MS = 50;
const HEAP_MB = 96;
const WORKER = path.join(__dirname, "playerBotCoordinator.worker.js");

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  store: lazy("./playerBotProjectStore"),
  directorProcess: lazy("./playerBotDirectorProcessRuntime"),
  corporations: lazy("../corporation/corporationState"),
  corpWallet: lazy("../corporation/corpWalletState"),
  sovereignty: lazy("../sovereignty/sovState"),
  wars: lazy("../corporation/warRuntimeState"),
  story: lazy("./playerBotStoryRuntime"),
  quiet: lazy("./playerBotQuietTravelRuntime"),
  feature: lazy("./playerBotFeatureLog"),
  fork: () => require("child_process").fork,
};

const state = {
  child: null, ready: false, pid: 0, startedAt: 0, restarts: 0, lastExit: null, lastError: null,
  timer: null, restartTimer: null, seq: 0, sent: null, needFull: true,
  last: { at: null, bytes: 0, full: false, buildMs: 0, admitted: 0, waiting: 0, room: null }, worker: null,
  totals: { snapshots: 0, deltas: 0, admitted: 0, oversize: 0 },
};

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String((typeof process !== "undefined" && process.env && process.env.EVEJS_PLAYER_BOTS_COORDINATOR) || "0").trim() === "1";
}

function note(event, text, level = "info") {
  try { deps.feature().note("coordinator", event, text, level); } catch (_) { /* log is a bonus */ }
}

// FILETIME string to ms.
function fileTimeMs(value) {
  try { return Number(BigInt(String(value || "0")) / 10_000n) - 11_644_473_600_000; } catch (_) { return 0; }
}

function buildWorld(now = Date.now()) {
  const world = { now, corps: {}, systemsHeld: {}, wars: [], news: [], playerAreas: [], projects: [] };
  let agg = null;
  try { agg = deps.directorProcess().aggregates(); } catch (_) { agg = null; }
  if (agg) {
    for (const [corp, roster] of Object.entries(agg.rosterByCorp || {})) {
      const corporationID = positive(corp);
      if (!corporationID) continue;
      let allianceID = 0;
      try { allianceID = positive((deps.corporations().getCorporationRecord(corporationID) || {}).allianceID); } catch (_) { allianceID = 0; }
      let wallet = 0;
      try { wallet = Number(deps.corpWallet().getCorporationWalletBalance(corporationID, 1000)) || 0; } catch (_) { wallet = 0; }
      const working = Number(agg.workingByCorp && agg.workingByCorp[corp]) || 0;
      world.corps[corp] = {
        allianceID,
        walletM: Math.round(wallet / 1_000_000),
        roster: Number(roster) || 0,
        working,
        idle: Math.max(0, (Number(roster) || 0) - working),
        jobs: { ...(agg.jobsByCorp && agg.jobsByCorp[corp] || {}) },
        workingJobs: { ...(agg.workingJobsByCorp && agg.workingJobsByCorp[corp] || {}) },
      };
    }
  }
  try {
    const states = deps.sovereignty().listAllSovereigntySystemStates() || [];
    for (const system of states) {
      const allianceID = positive(system && system.allianceID);
      if (allianceID) world.systemsHeld[allianceID] = (world.systemsHeld[allianceID] || 0) + 1;
    }
  } catch (_) { /* no sovereignty data */ }
  try {
    for (const war of deps.wars().listAllWars() || []) {
      const started = fileTimeMs(war && war.timeStarted);
      const finished = fileTimeMs(war && war.timeFinished);
      if (!(started > 0 && started <= now) || (finished > 0 && finished <= now)) continue;
      world.wars.push([positive(war.declaredByID), positive(war.againstID)]);
      if (world.wars.length >= 200) break;
    }
  } catch (_) { /* no wars */ }
  try {
    world.news = (deps.story().recent(10) || []).map((entry) => ({ id: positive(entry.id), kind: String(entry.kind || ""),
      importance: Number(entry.importance) || 1, corporationIDs: entry.corporationIDs || [], systemID: positive(entry.systemID),
      text: String(entry.text || "").slice(0, 120) }));
  } catch (_) { world.news = []; }
  try { world.playerAreas = [...(deps.quiet().playerSystems() || [])].map(positive).filter(Boolean).sort((a, b) => a - b).slice(0, 300); } catch (_) { world.playerAreas = []; }
  try { world.projects = deps.store().summaries(); } catch (_) { world.projects = []; }
  return world;
}

// What changed since the last snapshot sent: per corporation, else per key.
function diff(previous, next) {
  const set = {};
  const remove = [];
  for (const key of Object.keys(next)) {
    if (key === "corps") {
      const before = previous.corps || {};
      for (const [corp, row] of Object.entries(next.corps)) {
        if (JSON.stringify(before[corp]) !== JSON.stringify(row)) set[`corps.${corp}`] = row;
      }
      for (const corp of Object.keys(before)) if (!(corp in next.corps)) remove.push(`corps.${corp}`);
    } else if (JSON.stringify(previous[key]) !== JSON.stringify(next[key])) {
      set[key] = next[key];
    }
  }
  return { full: false, set, remove };
}

// Keep a full snapshot under MAX_BYTES: the least important parts go first.
function fit(world) {
  let text = JSON.stringify(world);
  if (text.length <= MAX_BYTES) return { world, bytes: text.length };
  state.totals.oversize += 1;
  const trimmed = { ...world, news: world.news.slice(0, 3), wars: world.wars.slice(0, 50), playerAreas: world.playerAreas.slice(0, 100) };
  text = JSON.stringify(trimmed);
  if (text.length > MAX_BYTES) trimmed.projects = trimmed.projects.slice(0, 500);
  return { world: trimmed, bytes: JSON.stringify(trimmed).length };
}

function send(message) {
  if (!state.child || !state.child.connected) return false;
  try { state.child.send(message); return true; } catch (error) { state.lastError = `send: ${error.message}`; return false; }
}

function spawn() {
  if (state.child || !enabled()) return;
  let child;
  try {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    child = deps.fork()(WORKER, [], { stdio: ["ignore", "inherit", "inherit", "ipc"], execArgv: [`--max-old-space-size=${HEAP_MB}`], env });
  } catch (error) {
    state.lastError = `fork: ${error.message}`;
    scheduleRestart();
    return;
  }
  state.child = child;
  state.ready = false;
  state.needFull = true;
  state.startedAt = Date.now();
  child.on("message", onMessage);
  child.on("error", (error) => { state.lastError = String(error && error.message || error).slice(0, 200); });
  child.on("exit", (code, signal) => {
    if (state.child !== child) return;
    state.child = null;
    state.ready = false;
    state.lastExit = { at: new Date().toISOString(), code, signal };
    note("exited", `code ${code}, signal ${signal || "none"}; new projects wait until it restarts`, "warn");
    scheduleRestart();
  });
}

function scheduleRestart() {
  if (state.restartTimer || !enabled()) return;
  state.restartTimer = setTimeout(() => {
    state.restartTimer = null;
    state.restarts += 1;
    spawn();
  }, RESTART_MS);
  if (state.restartTimer.unref) state.restartTimer.unref();
}

function stopChild() {
  const child = state.child;
  state.child = null;
  state.ready = false;
  if (child) { try { child.kill(); } catch (_) { /* gone */ } }
}

function tick(now = Date.now()) {
  if (!enabled()) { stopChild(); return false; }
  try { deps.store().tick(now); } catch (error) { state.lastError = `store: ${error.message}`; }
  if (!state.child) { spawn(); return false; }
  if (!state.ready) return false;
  const started = Date.now();
  let built;
  try { built = fit(buildWorld(now)); } catch (error) { state.lastError = `snapshot: ${error.message}`; return false; }
  const payload = state.needFull || !state.sent ? { full: true, world: built.world } : diff(state.sent, built.world);
  const bytes = payload.full ? built.bytes : JSON.stringify(payload).length;
  state.seq += 1;
  if (!send({ type: "world", seq: state.seq, payload, bytes })) return false;
  state.sent = built.world;
  state.needFull = false;
  const buildMs = Date.now() - started;
  state.last = { ...state.last, at: new Date(now).toISOString(), bytes, full: payload.full, buildMs };
  state.totals[payload.full ? "snapshots" : "deltas"] += 1;
  if (buildMs > SLOW_MS) note("slow-snapshot", `${buildMs} ms on the game thread (${bytes} bytes)`, "warn");
  return true;
}

function onMessage(message) {
  if (!message || typeof message !== "object") return;
  if (message.type === "ready") {
    state.ready = true;
    state.pid = positive(message.pid);
    note("ready", `pid ${state.pid}`);
    return;
  }
  if (message.type === "error") { state.lastError = String(message.message || "").slice(0, 300); return; }
  if (message.type === "status") { state.worker = message.status || null; return; }
  if (message.type === "plan") {
    state.worker = message.status || state.worker;
    const admit = Array.isArray(message.admit) ? message.admit : [];
    let admitted = 0;
    for (const id of admit) {
      try { if (deps.store().setStatus(String(id), "active", "admitted under the caps").success) admitted += 1; } catch (_) { /* next tick */ }
    }
    state.totals.admitted += admitted;
    state.last = { ...state.last, admitted, waiting: Object.keys(message.waiting || {}).length, room: message.room || null };
  }
}

function start() {
  if (state.timer) return;
  if (enabled()) spawn();
  state.timer = setInterval(() => { try { tick(); } catch (error) { state.lastError = `tick: ${error.message}`; } }, TICK_MS);
  if (state.timer.unref) state.timer.unref();
}

function stop() {
  if (state.timer) { clearInterval(state.timer); state.timer = null; }
  if (state.restartTimer) { clearTimeout(state.restartTimer); state.restartTimer = null; }
  try { deps.store().save(true); } catch (_) { /* best effort */ }
  stopChild();
}

function status() {
  let store = null;
  try { store = deps.store().status(); } catch (_) { store = null; }
  return {
    enabled: enabled(),
    running: Boolean(state.child && state.ready),
    pid: state.pid || null,
    startedAt: state.startedAt ? new Date(state.startedAt).toISOString() : null,
    restarts: state.restarts,
    lastExit: state.lastExit,
    lastError: state.lastError,
    tickSeconds: TICK_MS / 1000,
    last: state.last,
    totals: state.totals,
    worker: state.worker,
    store,
  };
}

module.exports = { start, stop, enabled, status, _testing: { deps, state, buildWorld, diff, fit, tick, onMessage, MAX_BYTES } };
