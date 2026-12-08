"use strict";

// Memory relief. EveJS keeps two caches that have no size limit and are
// keyed by character or ship: each character's skill map (skillState) and
// each ship's fitting snapshot (fittingRuntime). They are sized for a few
// players; thousands of bots fill them until the heap sits near its limit
// and the server spends its time collecting garbage (seconds-long freezes).
//
// Every CHECK_MS the heap is measured. Above TRIM_AT percent of its limit
// (EVEJS_PLAYER_BOTS_MEMORY_TRIM_AT, default 70), at most once in
// TRIM_EVERY_MS:
//   - every cached skill map is dropped (the server rebuilds one the next
//     time that character's skills are read), and
//   - the fitting snapshots of bots that are not in space are dropped, a
//     slice of the roster at a time.
// Both are caches: dropping them costs a rebuild on next use, nothing else.
// EVEJS_PLAYER_BOTS_MEMORY_KEEPER=0 turns it off.

const CHECK_MS = 2 * 60_000;
const TRIM_EVERY_MS = 10 * 60_000;
// Hysteresis: a trim that leaves the heap above TRIM_AT did not help (the
// heap is live data, not cache), so the next waits twice as long, up to
// MAX_TRIM_EVERY_MS; rebuilding the dropped caches costs CPU (2026-12-08: a
// trim every 10 minutes all night at 71-76%). Back under TRIM_AT - RESET_BELOW
// the wait returns to TRIM_EVERY_MS; above EMERGENCY_AT it trims anyway.
const MAX_TRIM_EVERY_MS = 80 * 60_000;
const RESET_BELOW = 5;
const EMERGENCY_AT = 88;
const SNAPSHOT_SLICE = 4_000;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  skills: lazy("../skills/skillState"),
  fitting: lazy("../../_secondary/fitting/fittingRuntime"),
  bots: lazy("./playerBotRuntime"),
  characters: lazy("../character/characterState"),
  space: lazy("./playerBotSpaceRuntime"),
  logger: lazy("../../utils/logger"),
  heap: () => {
    const stats = require("node:v8").getHeapStatistics();
    return Math.round((Number(stats.used_heap_size) || 0) / (Number(stats.heap_size_limit) || 1) * 1000) / 10;
  },
};

let timer = null;
let lastTrimAt = 0;
let cursor = 0;
let trimEveryMs = TRIM_EVERY_MS;
let judgePending = false;
const stats = { checks: 0, trims: 0, snapshotsDropped: 0, lastPercent: 0, lastNote: "", waitMinutes: TRIM_EVERY_MS / 60_000 };

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_MEMORY_KEEPER || "1").trim() !== "0";
}

function trimAt() {
  const value = Number(process.env.EVEJS_PLAYER_BOTS_MEMORY_TRIM_AT);
  return Number.isFinite(value) && value >= 30 && value <= 95 ? value : 70;
}

function trim(percent, now = Date.now()) {
  lastTrimAt = now;
  stats.trims += 1;
  try { deps.skills().clearCachedCharacterSkillMaps(); } catch (_) { /* an older server */ }
  let dropped = 0;
  try {
    const fitting = deps.fitting();
    const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
    if (cursor >= roster.length) cursor = 0;
    const end = Math.min(roster.length, cursor + SNAPSHOT_SLICE);
    for (let index = cursor; index < end; index += 1) {
      const bot = roster[index];
      if (!bot) continue;
      // A ship flying right now keeps its snapshot: the fight is using it.
      let inSpace = false;
      try { inSpace = (deps.space().getBotPresenceInfo(bot) || {}).inSpace === true; } catch (_) { inSpace = false; }
      if (inSpace) continue;
      const characterID = Number(bot.characterID) || 0;
      const shipID = Number((deps.characters().getCharacterRecord(characterID) || {}).shipID) || 0;
      if (!characterID || !shipID) continue;
      if (fitting.invalidateShipFittingSnapshot(characterID, shipID, { assumeActiveShipModules: true })) dropped += 1;
      if (fitting.invalidateShipFittingSnapshot(characterID, shipID, {})) dropped += 1;
    }
    cursor = end >= roster.length ? 0 : end;
  } catch (_) { /* skill maps were still dropped */ }
  stats.snapshotsDropped += dropped;
  stats.lastNote = `heap at ${percent}% of its limit: dropped the cached skill maps and ${dropped} fitting snapshot(s) of docked bots`;
  try { deps.logger().warn(`[PlayerBots] Memory: ${stats.lastNote}.`); } catch (_) { /* logging is a bonus */ }
  return dropped;
}

function check(now = Date.now()) {
  stats.checks += 1;
  if (!enabled()) return false;
  let percent = 0;
  try { percent = deps.heap(); } catch (_) { return false; }
  stats.lastPercent = percent;
  const limit = trimAt();
  // The first check after a trim judges it.
  if (judgePending) {
    judgePending = false;
    if (percent >= limit) trimEveryMs = Math.min(MAX_TRIM_EVERY_MS, trimEveryMs * 2);
  }
  if (percent < limit - RESET_BELOW) trimEveryMs = TRIM_EVERY_MS;
  stats.waitMinutes = trimEveryMs / 60_000;
  if (percent < limit) return false;
  const wait = percent >= EMERGENCY_AT ? TRIM_EVERY_MS : trimEveryMs;
  if (now - lastTrimAt < wait) return false;
  trim(percent, now);
  judgePending = true;
  return true;
}

function start() {
  if (timer || !enabled()) return;
  timer = setInterval(() => { try { check(); } catch (_) { /* next check */ } }, CHECK_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { check, start, stop, status: () => ({ enabled: enabled(), trimAt: trimAt(), ...stats }), _testing: { deps, stats, reset() { lastTrimAt = 0; cursor = 0; trimEveryMs = TRIM_EVERY_MS; judgePending = false; } } };
