"use strict";

// Offline simulation: work no real player can see is resolved docked, with
// the time and yield of a live trip on average.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const file = require.resolve("../integration/server/server/src/services/playerbots/playerBotFidelityRuntime");

function load({ env = {}, watched = new Set(), enrolled = new Set(), ores = [] } = {}) {
  const module = { exports: {} };
  const context = {
    module, exports: module.exports, Date, Math, Number, String, Set, Map, Array, Object,
    process: { env },
    require: (id) => {
      if (id === "./playerBotQuietTravelRuntime") return { watchedSystems: () => watched };
      if (id === "./playerBotFleetCommandRuntime") return { isEnrolled: (cid) => enrolled.has(cid) };
      if (id === "../mining/miningVisuals") return { getSolarSystemOreTypeRecords: () => ores };
      if (id === "../mining/miningInventory") return { classifyMiningMaterialType: (r) => ({ kind: r.ice ? "ice" : "ore" }) };
      if (id === "../fitting/liveFittingState") return { getTypeAttributeValue: () => 0 };
      throw new Error(`unexpected require ${id}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
  return module.exports;
}

test("simulates only unwatched systems, never fleet members, and can be turned off", () => {
  const fidelity = load({ watched: new Set([30000001]), enrolled: new Set([9]) });
  assert.equal(fidelity.shouldSimulate(30000001), false);
  assert.equal(fidelity.shouldSimulate(30000002), true);
  assert.equal(fidelity.shouldSimulate(30000002, { characterID: 9 }), false);
  assert.equal(load({ env: { EVEJS_PLAYER_BOTS_OFFLINE_SIM: "0" } }).shouldSimulate(30000002), false);
});

test("a simulated trip fills the hold at the calibrated rate, capped by the trip limit", () => {
  const fidelity = load();
  const ores = [{ typeID: 1230, volume: 0.1, weight: 1 }];
  const full = fidelity.planMiningTrip({ ores, capacityM3: 1000, rawRateM3s: 1, maxTripMs: 60 * 60_000, ratio: 2, random: () => 0.5 });
  assert.equal(full.durationMs, 500_000);
  assert.equal(Math.round(full.m3), 1000);
  assert.equal(full.ore["1230"], 10000);
  const capped = fidelity.planMiningTrip({ ores, capacityM3: 100000, rawRateM3s: 1, maxTripMs: 10 * 60_000, ratio: 1, random: () => 0.5 });
  assert.equal(capped.durationMs, (600 + 120) * 1000);
  assert.equal(Math.round(capped.m3), 720);
  assert.equal(fidelity.planMiningTrip({ ores: [], capacityM3: 1000, rawRateM3s: 1 }), null);
});

test("live trips calibrate the simulated rate", () => {
  const fidelity = load();
  assert.equal(fidelity.calibration().ratio, 1.25);
  fidelity.observeLiveMiningTrip({ m3: 900, seconds: 600, estimatedRate: 1 });
  assert.equal(fidelity.calibration().ratio, 1.5);
  fidelity.observeLiveMiningTrip({ m3: 0, seconds: 600, estimatedRate: 1 });
  assert.equal(fidelity.calibration().samples, 1);
});

test("ore comes from the system's belts and a cut-short trip keeps its share", () => {
  const fidelity = load({ ores: [{ typeID: 1, volume: 0.1 }, { typeID: 2, volume: 1, ice: true }] });
  assert.deepEqual([...fidelity.oreCandidates(30000002).map((o) => o.typeID)], [1]);
  assert.deepEqual({ ...fidelity.portion({ 1: 100, 2: 3 }, 0.5) }, { 1: 50, 2: 1 });
  assert.equal(fidelity.estimateMiningRate([{ typeID: 1 }, { typeID: 2 }], () => 0), 1);
});

test("a simulated patrol replays a live one of the same kind, or a modest prior", () => {
  const fidelity = load();
  const key = fidelity.combatKey("security", 0.9);
  assert.equal(key, "security:high");
  assert.equal(fidelity.combatKey("security", -0.2), "security:null");
  const prior = fidelity.planCombatTrip(fidelity.combatKey("security", -0.5));
  assert.equal(prior.prior, true);
  assert.equal(prior.isk, Math.round(3 * 400_000 * 0.7)); // conservative until calibrated
  fidelity.observeCombatTrip(key, { seconds: 900, kills: 5, isk: 250_000, loot: { 2048: 3 } });
  const replay = fidelity.planCombatTrip(key, { random: () => 0 });
  assert.equal(replay.prior, false);
  assert.equal(replay.durationMs, 900_000);
  assert.equal(replay.kills, 5);
  assert.equal(replay.loot["2048"], 3);
  assert.equal(fidelity.observeCombatTrip(key, { seconds: 5 }), false);
});
