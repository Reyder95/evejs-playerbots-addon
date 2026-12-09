"use strict";

// Null-sec miners work belts near a headquarters without belts and dock at
// home between trips; a mining job whose trips keep coming back empty ends
// instead of running for days (Luna, 2026-12-08).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../integration/server/server/src/services/playerbots/playerBotOperationRuntime"), "utf8");

function slice(from, to, after = "") {
  const start = source.indexOf(from, after ? source.indexOf(after) : 0);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `missing ${from}`);
  return source.slice(start, end);
}

// HQ system 1 (no belts, null-sec) - 2 (no belts) - 3 (belts) - 4 (belts, high-sec)
const SYSTEMS = new Map([
  [1, { security: -0.3, belts: 0, gates: [2] }],
  [2, { security: -0.2, belts: 0, gates: [1, 3] }],
  [3, { security: -0.4, belts: 2, gates: [2, 4] }],
  [4, { security: 0.9, belts: 3, gates: [3] }],
]);

function helpers(evacuation = 60_000_001) {
  const context = {
    worldData: {
      getSolarSystemByID: (id) => (SYSTEMS.has(id) ? { security: SYSTEMS.get(id).security } : null),
      getAsteroidBeltsForSystem: (id) => Array.from({ length: (SYSTEMS.get(id) || {}).belts || 0 }, (_, index) => ({ itemID: id * 100 + index })),
      getStargatesForSystem: (id) => ((SYSTEMS.get(id) || {}).gates || []).map((to) => ({ destinationSolarSystemID: to })),
      getStargateByID: () => null,
    },
    normalizePositiveInteger: (value) => (Number(value) > 0 ? Math.trunc(Number(value)) : 0),
    stationSystemID: (stationID) => (Number(stationID) === 1_030_000_000_000 ? 1 : Number(stationID) === 60_000_004 ? 4 : 0),
    findThreatEvacuationStation: () => evacuation,
    Number, Math, Array, Set,
  };
  vm.runInNewContext(`${slice("function findNearestBeltSystem(", "// ---------------------------------------------------------------- hauling")};
    this.findNearestBeltSystem = findNearestBeltSystem; this.miningSystemOf = miningSystemOf;
    this.miningTripSystemOf = miningTripSystemOf; this.minerEvacuationStation = minerEvacuationStation;`, context);
  return context;
}

test("the nearest belts within range, never pathing below the security floor", () => {
  const h = helpers();
  assert.deepEqual({ ...h.findNearestBeltSystem(1, -1, 5) }, { systemID: 3, hops: 2 });
  assert.equal(h.findNearestBeltSystem(1, -1, 1), null, "out of range");
  assert.equal(h.findNearestBeltSystem(1, 0.45, 5), null, "a high-sec floor never leaves null-sec");
  assert.deepEqual({ ...h.findNearestBeltSystem(1, -1, 5, [3]) }, { systemID: 4, hops: 3 });
});

test("a headquarters miner mines its belt system and falls back home, not to a far repair station", () => {
  const h = helpers(60_000_004);
  const hqMiner = { homeStationID: 1_030_000_000_000, miningSystemID: 3 };
  assert.equal(h.miningSystemOf(hqMiner), 3);
  assert.equal(h.miningTripSystemOf({ ...hqMiner, tripSystemID: 1 }), 1, "a moon field trip stays at the base");
  assert.equal(h.minerEvacuationStation(hqMiner, {}), 1_030_000_000_000);
  const stationMiner = { homeStationID: 60_000_004 };
  assert.equal(h.miningSystemOf(stationMiner), 4);
  assert.equal(h.minerEvacuationStation(stationMiner, {}), 60_000_004, "other miners keep the evacuation station");
});

async function unload(operation) {
  const calls = { finished: [], records: [] };
  const context = {
    operation,
    bot: { characterID: 7 },
    calls,
    oreInCargo: () => ({}),
    inventory: { unloadCargo: () => ({ success: true, unloaded: {} }) },
    isMiningCommandShip: () => false,
    addCounts: () => {},
    record: (op, message) => calls.records.push(message),
    finishDurable: async (op, message) => { calls.finished.push(message); return { done: true }; },
    saveOperationDurable: async () => {},
    blockDurable: async () => { throw new Error("must not block"); },
    STEP_DELAY_MS: 1_000,
    MAX_EMPTY_MINING_RETURNS: 3,
    Date, Number, Object, JSON,
  };
  const block = slice('  if (operation.stage === "unload") {', '  if (operation.stage === "refine") {', "async function advanceMining(");
  vm.runInNewContext(`this.run = async () => { ${block} return null; };`, context);
  return { step: await context.run(), calls };
}

test("three empty returns in a row end the mining job", async () => {
  const operation = { stage: "unload", beltID: 300, trips: 0, oreMined: {} };
  for (let index = 0; index < 2; index += 1) {
    const { calls } = await unload(operation);
    assert.equal(operation.stage, "undock");
    assert.deepEqual(calls.finished, []);
    operation.stage = "unload";
  }
  const { calls } = await unload(operation);
  assert.equal(calls.finished.length, 1);
  assert.match(calls.finished[0], /3 trips in a row came back empty/);
  assert.match(source, /operation\.trips \+= 1;\n {4}operation\.emptyReturns = 0;/, "a productive trip resets the count");
});
