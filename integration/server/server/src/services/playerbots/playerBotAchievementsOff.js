"use strict";

// Achievements are off on a Playerbots server. Every chat line, jump, kill,
// mining cycle, market order and fleet join from thousands of bots went
// through the achievement catalog (matching, checkpoints, rewards), which
// cost the game loop time for something neither bots nor players need here.
//
// install() turns the catalog off (the server's own switch,
// ELYSIAN_EVE_NATIVE_ACHIEVEMENTS_ENABLED=false) and replaces every
// recording adapter with a no-op that reports "nothing changed", so callers
// skip even the work they do before the catalog's own switch is read.
// Pure helpers (faction-war enemy checks, the killmail's faction-war winner,
// location values, method IDs) are kept: killmails still use them.
//
// EVEJS_PLAYER_BOTS_ACHIEVEMENTS=1 keeps achievements on.

const NOTHING = Object.freeze({ success: true, data: Object.freeze({ changed: false, disabled: true }) });
const KEEP = new Set([
  "METHOD_IDS",
  "_helpers",
  "buildLocationValues",
  "snapshotFactionWarfareWinner",
  "areFactionWarfareEnemies",
]);

let installed = false;

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_ACHIEVEMENTS || "0").trim() === "1";
}

function install(options = {}) {
  if (installed && !options.force) return { installed: true, already: true };
  if (enabled()) return { installed: false, reason: "achievements are on (EVEJS_PLAYER_BOTS_ACHIEVEMENTS=1)" };
  process.env.ELYSIAN_EVE_NATIVE_ACHIEVEMENTS_ENABLED = "false";
  let runtime = options.runtime || null;
  if (!runtime) {
    try { runtime = require("../achievement/achievementRuntime"); } catch (_) { runtime = null; }
  }
  const replaced = [];
  if (runtime && typeof runtime === "object") {
    for (const [name, value] of Object.entries(runtime)) {
      if (KEEP.has(name) || typeof value !== "function") continue;
      if (!/^(record|reconcile)/.test(name)) continue;
      try {
        runtime[name] = function achievementsOff() { return NOTHING; };
        replaced.push(name);
      } catch (_) { /* a frozen export keeps working behind the catalog's own switch */ }
    }
  }
  installed = true;
  try {
    require("../../utils/logger").info(`[PlayerBots] Achievements are off (${replaced.length} recorders skipped); EVEJS_PLAYER_BOTS_ACHIEVEMENTS=1 turns them back on.`);
  } catch (_) { /* logging is a bonus */ }
  return { installed: true, replaced };
}

module.exports = { install, enabled, NOTHING, _testing: { reset() { installed = false; } } };
