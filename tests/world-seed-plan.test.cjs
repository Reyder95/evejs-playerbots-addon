"use strict";

// World seed plan: a seed gives a random but repeatable plan, and no two
// homes are closer than the minimum gap in jumps.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

// Four null-sec regions of 20 systems each, every region a line, regions
// chained end to end: region r holds systems r*100+1 .. r*100+20.
const systems = [];
const links = [];
for (let r = 1; r <= 4; r += 1) {
  for (let i = 1; i <= 20; i += 1) {
    const id = r * 100 + i;
    systems.push([id, `S${id}`, r * 1000 + i, 0, 0, -0.5, r]);
    if (i > 1) links.push([id - 1, id]);
  }
  if (r > 1) links.push([(r - 1) * 100 + 20, r * 100 + 1]);
}
const corporations = [98000001, 98000002, 98000003, 98000004];
const stubs = {
  "./playerBotMapApiRuntime": { buildStaticMap: () => ({ systems, links, names: { 1: "R1", 2: "R2", 3: "R3", 4: "R4" } }) },
  "../../space/worldData": { getAsteroidBeltsForSystem: () => [1, 2], getSolarSystemByID: () => ({ security: -0.5 }) },
  "../corporation/corporationState": {
    getCorporationRecord: (id) => ({ corporationName: `Corp ${id}`, allianceID: 0, ceoID: 1 }),
    isNpcCorporationID: () => false,
  },
  "../structure/structureState": { peekStructures: () => [], getStructureTypeByID: () => null },
  "../sovereignty/sovState": { listAllSovereigntySystemStates: () => [] },
  "../sovereignty/sovSystemRules": { isSovereigntyClaimableSolarSystem: () => true },
  "./playerBotRuntime": { listBotProfiles: () => corporations.map((corporationID, i) => ({ characterID: 9000 + i, corporationID })) },
  "../character/characterState": { readSharedCharacterRecord: () => null },
  "../inventory/itemTypeRegistry": { resolveItemByName: (name) => ({ success: true, match: { name, typeID: 1 } }) },
  "../chat/sessionRegistry": { getSessions: () => [] },
};
const originalRequire = Module.prototype.require;
Module.prototype.require = function require(id) {
  return Object.prototype.hasOwnProperty.call(stubs, id) ? stubs[id] : originalRequire.apply(this, arguments);
};
const seed = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotWorldSeedRuntime.js"));
// The plan requires its services lazily, so the stubs stay in place.

const jumps = (a, b) => {
  // Systems are on one chain in id order across regions.
  const index = (id) => (Math.floor(id / 100) - 1) * 20 + (id % 100);
  return Math.abs(index(a) - index(b));
};

test("a seed gives the same plan every time, a different seed another, and homes keep the gap", () => {
  const a = seed.buildPlan({ seed: 42, minGapJumps: 15 });
  const b = seed.buildPlan({ seed: 42, minGapJumps: 15 });
  assert.deepEqual(a.corporations.map((c) => c.homeSystemID), b.corporations.map((c) => c.homeSystemID));
  const placed = a.corporations.filter((c) => c.homeSystemID);
  assert.ok(placed.length >= 2);
  for (const left of placed) for (const right of placed) {
    if (left !== right) assert.ok(jumps(left.homeSystemID, right.homeSystemID) >= 15, `${left.homeSystemID}-${right.homeSystemID}`);
  }
  const variety = new Set();
  for (let value = 1; value <= 20; value += 1) {
    variety.add(seed.buildPlan({ seed: value, minGapJumps: 0 }).corporations.map((c) => c.homeSystemID).join(","));
  }
  assert.ok(variety.size > 5, "seeds give different plans");
});

test("a gap no region can meet is reported, not ignored", () => {
  const plan = seed.buildPlan({ seed: 7, minGapJumps: 30 });
  assert.ok(plan.corporations.some((c) => /at least 30 jumps/.test(c.error || "")));
  assert.equal(plan.minGapJumps, 30);
});
