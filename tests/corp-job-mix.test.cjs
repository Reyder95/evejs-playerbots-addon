"use strict";

// Every bot corporation keeps at least one pilot in every job and shares the
// rest by its standing orders (the founding specialty only seeds the first
// order). Nobody changes corporation; a pilot gets its new job's skill profile.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots/");
const mix = require(path.join(root, "playerBotCorpMixRuntime.js"));
const orders = require(path.join(root, "playerBotCorpOrdersRuntime.js"));

function world(size = 100, standing = [{ id: "planetary", text: "Develop our planets", setBy: "founding" }]) {
  orders._testing.setState({ 98000003: { orders: standing }, 98000004: { orders: [{ id: "defend", text: "Defend our space" }] } });
  const bots = [];
  for (let i = 0; i < size; i += 1) {
    bots.push({ characterID: 1000 + i, characterName: `Pilot ${i}`, specialty: "planetary", corporationID: 98000003, specialtyCorporationID: 98000003, status: "idle", founder: i === 0 });
  }
  bots.push({ characterID: 5000, characterName: "Guard Home", specialty: "security", corporationID: 98000004, specialtyCorporationID: 98000004, status: "idle" });
  const changed = [];
  const reprofiled = [];
  const busy = new Set([1001, 1002]);
  mix._testing.setDeps({
    bots: () => ({
      getPlanningRoster: () => bots,
      setBotSpecialty: (id, specialty) => {
        const bot = bots.find((entry) => entry.characterID === id);
        changed.push([id, specialty]);
        return { success: true, bot: { ...bot, specialty } };
      },
    }),
    corporations: () => ({ getCorporationRecord: (id) => ({
      98000003: { corporationID: 98000003, foundingOperationID: "evejs-playerbots:planetary", ceoID: 1000 },
      98000004: { corporationID: 98000004, foundingOperationID: "evejs-playerbots:security", ceoID: 5000 },
    })[id] || null }),
    characters: () => ({ getCharacterRecord: (id) => ({ stationID: busy.has(id) ? 0 : 60003760 }) }),
    operations: () => ({ getOperation: () => null }),
    cycles: () => ({ getCycle: () => null }),
    fleets: () => ({ isEnrolled: () => false }),
    provisioning: () => ({ reprofileForSpecialty: (bot) => { reprofiled.push([bot.characterID, bot.specialty]); return 3; } }),
    log: () => ({ info() {} }),
  });
  return { bots, changed, reprofiled, busy };
}

test("job targets: one in every job, the rest by order weight, summing to the corporation", () => {
  const targets = orders.jobTargets(98000003, 100, { specialty: "planetary", orders: [{ id: "planetary" }], priorityIDs: [] });
  assert.deepEqual(targets, { trade: 14, industry: 14, planetary: 39, security: 13, sovereignty: 13, exploration: 7 });
  const tiny = orders.jobTargets(1, 3, { specialty: "trade", orders: [{ id: "trade" }], priorityIDs: [] });
  assert.equal(Object.values(tiny).reduce((a, b) => a + b, 0), 3);
  assert.equal(tiny.trade, 1);
  const pirates = orders.jobTargets(2, 10, { specialty: "piracy", orders: [], priorityIDs: [] });
  assert.equal(pirates.security, undefined);
  assert.equal(pirates.piracy, 2);
});

test("a planetary corporation spreads its pilots over every job by its orders", () => {
  const w = world(100);
  let total = 0;
  for (let pass = 0; pass < 5; pass += 1) total += mix.pass().changes;
  const counts = {};
  for (const bot of w.bots.filter((entry) => entry.corporationID === 98000003)) counts[bot.specialty] = (counts[bot.specialty] || 0) + 1;
  // Planetary stops one over its target of 39: within the mix's tolerance.
  assert.equal(counts.planetary, 40);
  assert.equal(counts.security, 13);
  assert.equal(counts.sovereignty, 13);
  assert.equal(counts.trade, 13);
  assert.equal(counts.industry, 14);
  assert.equal(counts.exploration, 7);
  assert.equal(total, 60);
  assert.equal(w.reprofiled.length, 60, "each pilot gets its new job's skills");
  assert.ok(w.bots.every((bot) => bot.corporationID === bot.specialtyCorporationID));
  assert.equal(w.bots[0].specialty, "planetary", "the founder keeps its job");
  assert.equal(w.bots[1].specialty, "planetary", "a pilot in space keeps its job");
  assert.equal(mix.pass().changes, 0, "done: another pass changes nothing");
  mix._testing.resetDeps();
});

test("a small change of orders does not churn pilots; an empty job is always filled", () => {
  const w = world(100);
  for (let pass = 0; pass < 5; pass += 1) mix.pass();
  // The brain swaps the order for economy: the gaps stay within tolerance for most jobs.
  orders._testing.setState({ 98000003: { orders: [{ id: "economy", text: "Grow the economy" }] } });
  const before = w.changed.length;
  mix.pass();
  const moved = w.changed.length - before;
  assert.ok(moved > 0 && moved <= 20, `moved ${moved}`);
  mix._testing.resetDeps();
});

test("free-text orders map to catalog orders; at most three", () => {
  assert.equal(orders.classify("expand our borders"), "expand");
  assert.equal(orders.classify("work on industry tasks"), "industry");
  assert.equal(orders.classify("raid the neighbours"), "raid");
  assert.equal(orders.MAX_ORDERS, 3);
});
