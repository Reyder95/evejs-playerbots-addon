"use strict";

// Standing orders steer work and priorities; the brain keeps locked orders;
// raids are legal only in low/null or at war; combat pilots go first until
// their corporation is seeded; rolled guides read the corporation's name.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots/");
const orders = require(path.join(root, "playerBotCorpOrdersRuntime.js"));
const work = require(path.join(root, "playerBotWorkPriorityRuntime.js"));
const roll = require(path.join(root, "playerBotCorpVoiceRollRuntime.js"));
const gang = require(path.join(root, "playerBotGangRuntime.js"));

test("standing orders lead the work order after the pilot's own job", () => {
  const order = work.workOrder({ characterID: 7, specialty: "trade", corporationID: 1 }, {
    readPriorities: () => ({ priorityIDs: [] }), brain: null, readOrders: () => ["sovereignty", "combat"],
  });
  assert.deepEqual(order.slice(0, 3).sort(), ["combat", "sovereignty", "trade"].sort());
});

test("orders imply priorities and work kinds", () => {
  orders._testing.setState({ 5: { orders: [{ id: "expand", text: "Expand our borders" }, { id: "industry", text: "Work on industry tasks" }] } });
  assert.deepEqual(orders.priorityIDs(5), ["sovereignty", "stations", "economy"]);
  assert.deepEqual(orders.workKinds(5), ["sovereignty", "combat", "industry", "mining"]);
  assert.equal(orders.hasOrder(5, "expand"), true);
  assert.equal(orders.hasOrder(5, "raid"), false);
});

test("rolled guides follow the name: a Foundation is formal, raiders are crude, every roll differs", () => {
  assert.equal(roll.kindOf("The Foundation"), "formal");
  assert.equal(roll.kindOf("Blood Raiders Cartel"), "crude");
  assert.equal(roll.kindOf("Deep Core Mining Inc"), "industrial");
  const formal = roll.rollVoice("The Foundation", 0).text;
  assert.match(formal, /formal|courteous/i);
  assert.match(formal, /no insults|never by nickname or insult/i);
  assert.ok(formal.length <= 1200);
  const texts = new Set([0, 1, 2, 3, 4, 5].map((n) => roll.rollVoice("The Foundation", n).text));
  assert.ok(texts.size > 1);
});

test("a raid treats the rival's pilots as enemies only in low/null or at war", () => {
  const d = gang._testing.deps;
  const saved = { grievance: d.grievance, worldData: d.worldData };
  d.grievance = () => ({ atWar: () => false, isHostileCorporation: () => false, isHostileCharacter: () => false });
  d.worldData = () => ({ getSolarSystemByID: (id) => ({ security: id === 1 ? 0.9 : 0.2 }) });
  try {
    const raid = { purpose: "raid", corporationID: 10, targetCorporationID: 20 };
    assert.equal(gang._testing.isEnemy(raid, { characterID: 5, corporationID: 20, solarsystemid2: 2 }), true);
    assert.equal(gang._testing.isEnemy(raid, { characterID: 5, corporationID: 20, solarsystemid2: 1 }), false, "no high-sec ganks");
    assert.equal(gang._testing.isEnemy(raid, { characterID: 5, corporationID: 30, solarsystemid2: 2 }), false, "only the rival");
    d.grievance = () => ({ atWar: () => true, isHostileCorporation: () => false, isHostileCharacter: () => false });
    assert.equal(gang._testing.isEnemy(raid, { characterID: 5, corporationID: 20, solarsystemid2: 1 }), true, "at war: anywhere");
  } finally { Object.assign(d, saved); }
});
