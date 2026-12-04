"use strict";

// Security response: pilots with online guns stay in the fight without
// drones (CONCORD hulls carry none), fleet guards fight through the shared
// combat step, guarded miners do not call for help, and achievements are off.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = "../integration/server/server/src/services/playerbots/";
const policy = require(`${root}playerBotEngagementPolicy`);
const src = (name) => fs.readFileSync(path.join(__dirname, root, `${name}.js`), "utf8");

const healthy = { inSpace: true, isCapsule: false, hullDamage: 0, armorDamage: 0, shield: 1, capacitorRatio: 1, warpScrambleStatus: 0 };

test("a ship with online guns and no drones stays in the fight before any range is read", () => {
  const fit = { weaponRange: 0, totalDrones: 0, capacitorUsePerSecond: 0 };
  assert.equal(policy.decide({ state: healthy, fit, tankLayer: "shield", engaged: true, deployed: 0, guns: 4 }, {}, 0).action, "continue");
  assert.equal(policy.decide({ state: healthy, fit, tankLayer: "shield", engaged: true, deployed: 0, guns: 0 }, {}, 0).reason, "no-combat-drones");
});

test("fleet duty fights through the shared combat step and lets the tactical AI lock", () => {
  const fleet = src("playerBotFleetCommandRuntime");
  assert.match(fleet, /require\("\.\/playerBotCombatStepRuntime"\)\.step\(bot, targetID/);
  assert.match(fleet, /space: lockOnly, noManeuver: true/);
  assert.doesNotMatch(fleet, /space: null, noManeuver: true/);
});

test("a guard that lost its ship is replaced at once and keeps its guard role", () => {
  const fleet = src("playerBotFleetCommandRuntime");
  assert.match(fleet, /shipTypeID\) !== 670\);/);
  assert.match(fleet, /lostGuardIDs/);
});

test("a miner with its guard out on grid does not call for help; one on its own does", () => {
  const defense = require(`${root}playerBotMinerDefenseRuntime`);
  const d = defense._testing.deps;
  const saved = d.fleet;
  d.fleet = () => ({ liveGuardFor: (id) => (id === 1 ? 77 : 0), _combatKit: { weaponModules: () => [] } });
  try {
    assert.equal(defense.guarded({ characterID: 1 }, {}), true);
    assert.equal(defense.guarded({ characterID: 2 }, {}), false);
  } finally { d.fleet = saved; }
});

test("achievements are off by default: recorders become no-ops, helpers stay", () => {
  const off = require(`${root}playerBotAchievementsOff`);
  off._testing.reset();
  const previous = process.env.EVEJS_PLAYER_BOTS_ACHIEVEMENTS;
  delete process.env.EVEJS_PLAYER_BOTS_ACHIEVEMENTS;
  let calls = 0;
  const runtime = {
    recordMining: () => { calls += 1; return { success: true, data: { changed: true } }; },
    reconcileFactionWarfareKills: () => { calls += 1; },
    areFactionWarfareEnemies: () => true,
    snapshotFactionWarfareWinner: (record) => record,
    METHOD_IDS: {},
  };
  const result = off.install({ runtime, force: true });
  assert.deepEqual([...result.replaced].sort(), ["reconcileFactionWarfareKills", "recordMining"]);
  assert.equal(runtime.recordMining(1, 2, 3, 4).data.changed, false);
  runtime.reconcileFactionWarfareKills();
  assert.equal(calls, 0);
  assert.equal(runtime.areFactionWarfareEnemies(1, 2), true);
  assert.equal(process.env.ELYSIAN_EVE_NATIVE_ACHIEVEMENTS_ENABLED, "false");
  process.env.EVEJS_PLAYER_BOTS_ACHIEVEMENTS = "1";
  off._testing.reset();
  assert.equal(off.install({ runtime: {}, force: true }).installed, false);
  if (previous === undefined) delete process.env.EVEJS_PLAYER_BOTS_ACHIEVEMENTS; else process.env.EVEJS_PLAYER_BOTS_ACHIEVEMENTS = previous;
  delete process.env.ELYSIAN_EVE_NATIVE_ACHIEVEMENTS_ENABLED;
});

test("a guard counts only on the miner's grid, and a withdraw from the combat step is honoured", () => {
  const fleet = src("playerBotFleetCommandRuntime");
  assert.match(fleet, /if \(!onSameGrid\(id, guardID\)\) continue;/);
  assert.match(fleet, /GUARD_GRID_METERS = 250_000/);
  assert.match(fleet, /stepped\.withdraw && stepped\.withdraw !== "no-combat-drones"/);
});

test("filling empty guides writes the guide file once", () => {
  const commands = src("playerBotCorpCommands");
  assert.match(commands, /rollCorporationVoice\(corporationID, 0, \{ save: false \}\)/);
  assert.match(commands, /if \(filled\) corpVoice\(\)\.flush\(\);/);
});
