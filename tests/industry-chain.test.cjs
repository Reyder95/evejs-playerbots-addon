"use strict";

// Corporation industry chains: job ordering, doctrine demand, gathering hauls.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const chain = require("../integration/server/server/src/services/playerbots/playerBotIndustryChainRuntime");
const gathering = require("../integration/server/server/src/services/playerbots/playerBotGatheringRuntime");

const writes = [];
chain._testing.setRepo({ ensureTable() {}, read: () => ({ success: false }), write: (...args) => writes.push(args) });

test("jobs are claimed only once the jobs making their inputs are done", () => {
  chain._testing.memory.plans = {};
  const plan = { corporationID: 98000001, jobs: [
    { id: 1, activity: "reaction", productTypeID: 200, blueprintTypeID: 1200, materials: [{ typeID: 16634 }], status: "queued" },
    { id: 2, activity: "invention", productTypeID: 1400, blueprintTypeID: 1300, materials: [{ typeID: 20410 }], status: "queued" },
    { id: 3, activity: "manufacturing", productTypeID: 400, blueprintTypeID: 1400, materials: [{ typeID: 200 }], status: "queued" },
  ] };
  assert.equal(chain._testing.claimJob(plan, 7).id, 1);
  assert.equal(chain._testing.claimJob(plan, 8).id, 2);
  assert.equal(chain._testing.claimJob(plan, 9), null, "the T2 build waits for its reaction and its invention");
  plan.jobs[0].status = "done";
  plan.jobs[1].status = "done";
  assert.equal(chain._testing.claimJob(plan, 9).id, 3);
  assert.ok(writes.length >= 3);
});

test("industry job times convert from file time", () => {
  const ms = Date.UTC(2026, 10, 28);
  const filetime = (BigInt(ms) + 11_644_473_600_000n) * 10_000n;
  assert.equal(chain._testing.filetimeToMs(filetime.toString()), ms);
  assert.equal(chain.speed() >= 1, true);
});

test("a gathering haul is value-balanced across what the plan needs", () => {
  const prices = { 1: 1_000, 2: 100_000, 3: 50_000_000 };
  const haul = gathering._testing.planHaul({ 1: 5_000, 2: 100, 3: 2 }, 30, (id) => prices[id], () => 0.5);
  const value = Object.entries(haul).reduce((sum, [id, units]) => sum + prices[id] * units, 0);
  assert.ok(value <= 10_000_000 + 1, `value ${value}`);
  assert.equal(haul["1"], 5_000);
  assert.equal(haul["2"], 50);
  assert.equal(haul["3"], undefined);
  assert.deepEqual(gathering._testing.planHaul({}, 30, () => 1), {});
});

test("gathering bases from the nearest suitable system with a station", () => {
  const { deps } = gathering._testing;
  const world = {
    getStationByID: (id) => ({ 60000001: { solarSystemID: 1 } })[id],
    getStructureByID: () => null,
    getSolarSystemByID: (id) => ({ 1: { security: 0.9 }, 2: { security: 0.3 }, 3: { security: 0.1 } })[id],
    getStationsForSystem: (id) => (id === 3 ? [{ stationID: 60000003 }] : id === 1 ? [{ stationID: 60000001 }] : []),
  };
  deps.worldData = () => world;
  deps.quiet = () => ({ _testing: { neighbours: (id) => ({ 1: [2], 2: [1, 3], 3: [2] })[id] || [] } });
  const site = gathering._testing.findSiteSystem(60000001, { maxJumps: 4, security: (sec) => sec < 0.45 });
  assert.deepEqual({ ...site }, { systemID: 3, stationID: 60000003 });
});
