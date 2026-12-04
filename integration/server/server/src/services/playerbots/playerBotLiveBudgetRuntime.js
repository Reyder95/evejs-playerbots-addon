"use strict";

// Live out of sight, as far as the server can carry it. Bots out of a
// player's sight work on paper (quiet travel, simulated trips, naps between
// steps), which costs almost nothing but leaves space empty. This keeps a
// budget of working pilots fully live anyway: the systems where the most
// pilots work are added to the "watched" set until the budget is covered,
// so in those systems bots undock, fly their trips and stay connected
// between steps.
//
// The budget follows the server's headroom: it grows while the game loop is
// quick and memory is low, and shrinks at once when the loop slows past
// EVEJS_PLAYER_BOTS_LIVE_MAX_P95_MS or the heap passes
// EVEJS_PLAYER_BOTS_LIVE_MAX_HEAP_PERCENT. Systems already live are kept
// while they still qualify, so bots do not flip between live and paper.
// Off unless EVEJS_PLAYER_BOTS_LIVE_BUDGET is set (only a player's area is live).

const { monitorEventLoopDelay } = require("node:perf_hooks");
const v8 = require("node:v8");

const REFRESH_MS = 60_000;
const MIN_TARGET = 50;
const EMPTY = new Set();

let histogram = null;
try {
  histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
} catch (_) { histogram = null; }

const state = { target: null, chosen: new Set(), at: 0, computing: false, last: null };

function envNumber(name, fallback, min, max) {
  const raw = process.env[name];
  const value = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback;
}
// Off by default: out of sight, bots work on paper (simulated) and only a
// player's area is live. A budget keeps busy systems live with nobody watching,
// which on a busy server left pilots docked and connected, waiting for steps.
const startBudget = () => envNumber("EVEJS_PLAYER_BOTS_LIVE_BUDGET", 0, 0, 25_000);
const maxP95 = () => envNumber("EVEJS_PLAYER_BOTS_LIVE_MAX_P95_MS", 600, 50, 10_000);
const maxHeap = () => envNumber("EVEJS_PLAYER_BOTS_LIVE_MAX_HEAP_PERCENT", 78, 30, 95);
const enabled = () => startBudget() > 0;

function maxOnline() {
  try { return Math.max(MIN_TARGET, Number(require("./playerBotConfigurationRuntime").getSettings().maxOnline) || 5_000); } catch (_) { return 5_000; }
}

function readLoad() {
  let p95 = 0;
  if (histogram) {
    p95 = histogram.percentile(95) / 1e6;
    histogram.reset();
  }
  const heap = v8.getHeapStatistics();
  return { p95: Math.round(p95), heapPercent: Math.round((heap.used_heap_size / heap.heap_size_limit) * 100) };
}

// The next budget from the last one and the load.
function nextTarget(current, load, limits) {
  const cap = Math.max(MIN_TARGET, limits.maxOnline);
  if (current === null || current === undefined) return Math.min(limits.start, cap);
  if (load.p95 > limits.maxP95 || load.heapPercent > limits.maxHeap) return Math.max(MIN_TARGET, Math.floor(current * 0.7));
  if (load.p95 < limits.maxP95 / 3 && load.heapPercent < limits.maxHeap - 10) return Math.min(cap, Math.ceil(current * 1.15) + 10);
  return Math.min(cap, current);
}

// Systems with the most working pilots until the budget is covered. A
// system already live counts a little more, so the set stays steady.
function chooseSystems(countsBySystem, target, previous = EMPTY) {
  const ranked = [...countsBySystem.entries()]
    .filter(([systemID, count]) => systemID > 0 && count > 0)
    .sort((a, b) => (b[1] * (previous.has(b[0]) ? 1.25 : 1)) - (a[1] * (previous.has(a[0]) ? 1.25 : 1)) || a[0] - b[0]);
  const chosen = new Set();
  let covered = 0;
  for (const [systemID, count] of ranked) {
    if (covered >= target) break;
    chosen.add(systemID);
    covered += count;
  }
  return { chosen, covered };
}

function workingBySystem() {
  const counts = new Map();
  const characters = require("../character/characterState");
  for (const id of require("./playerBotSpaceRuntime").workingIDs()) {
    const record = characters.getCharacterRecord(id) || {};
    const systemID = Math.trunc(Number(record.solarSystemID) || 0);
    if (systemID > 0) counts.set(systemID, (counts.get(systemID) || 0) + 1);
  }
  return counts;
}

function recompute(now = Date.now()) {
  const load = readLoad();
  const limits = { start: startBudget(), maxP95: maxP95(), maxHeap: maxHeap(), maxOnline: maxOnline() };
  state.target = nextTarget(state.target, load, limits);
  const counts = workingBySystem();
  const { chosen, covered } = chooseSystems(counts, state.target, state.chosen);
  state.chosen = chosen;
  state.last = { at: new Date(now).toISOString(), ...load, target: state.target, systems: chosen.size, pilots: covered, workingSystems: counts.size };
}

// The live-budget systems; recomputed at most once a minute.
function systems(now = Date.now()) {
  if (!enabled()) return EMPTY;
  if (state.computing || now - state.at < REFRESH_MS) return state.chosen;
  state.computing = true;
  state.at = now;
  try { recompute(now); } catch (error) { state.last = { ...(state.last || {}), error: String(error.message || error).slice(0, 200) }; }
  finally { state.computing = false; }
  return state.chosen;
}

function stats() {
  return { enabled: enabled(), ...(state.last || {}), target: state.target };
}

module.exports = { systems, stats, enabled, _testing: { nextTarget, chooseSystems, state, reset: () => { state.target = null; state.chosen = new Set(); state.at = 0; state.last = null; } } };
