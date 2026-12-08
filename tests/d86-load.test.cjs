"use strict";

// d86: after a restart (profile 2026-12-08 21:16 UTC) the patrol search
// checked docking rights at every structure in every null-sec system it
// passed (5% of the game thread), and replacement ships came in a burst
// (3.6%). NPC stations sort first, so their systems skip the structure
// checks; replacement ships are paced like readiness.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("the patrol search uses the lowest NPC station and checks structures only where there is none", () => {
  const combat = source("playerBotCombatRuntime.js");
  assert.match(combat, /const station = firstNpcStation\(current\.systemID\) \|\| getCombatBaseLocations\(bot, current\.systemID\)\[0\];/);
  const body = combat.slice(combat.indexOf("function firstNpcStation("), combat.indexOf("function listPirateBaseCandidates("));
  const pick = new Function("worldData", "normalizeID", `${body}; return firstNpcStation;`)(
    { getStationsForSystem: (id) => (id === 1 ? [{ stationID: 60000300 }, { itemID: 60000100 }, { stationID: 0 }] : []) },
    (value) => Math.trunc(Number(value) || 0));
  assert.equal(pick(1).stationID, 60000100);
  assert.equal(pick(2), null);
});

test("replacement ships are paced server-wide and a waiting pilot is retried once", () => {
  const readiness = source("playerBotShipReadinessRuntime.js");
  assert.match(readiness, /if \(!fallbackSlot\(\)\) \{/);
  assert.match(readiness, /if \(id && !fallbackWaiting\.has\(id\) && fallbackWaiting\.size < 5_000\)/);
  assert.match(readiness, /EVEJS_PLAYER_BOTS_READINESS_PER_MINUTE/);
});
