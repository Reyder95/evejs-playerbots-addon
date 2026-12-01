"use strict";

// The production graph expands a target into jobs and raw materials.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const graphModule = require("../integration/server/server/src/services/playerbots/playerBotIndustryGraph");

// Minerals 34/35 (group 18), PI 2393 (cat 43), moon goo 16634 (group 427),
// datacore 20410 (group 333), relic 30752 (cat 34).
const types = {
  34: { groupID: 18 }, 35: { groupID: 18 }, 2393: { categoryID: 43 }, 16634: { groupID: 427 },
  20410: { groupID: 333 }, 30752: { categoryID: 34 }, 999: { groupID: 1 },
};
const definitions = [
  // Component 100 from minerals (10 per run gives 1).
  { blueprintTypeID: 1100, activities: { manufacturing: { time: 60, products: [{ typeID: 100, quantity: 1 }],
    materials: [{ typeID: 34, quantity: 10 }, { typeID: 2393, quantity: 1 }] } } },
  // Reaction 200 from moon goo, 2 per run.
  { blueprintTypeID: 1200, activities: { reaction: { time: 3600, products: [{ typeID: 200, quantity: 2 }],
    materials: [{ typeID: 16634, quantity: 100 }] } } },
  // T1 ship 300 from minerals; invents T2 blueprint 1400.
  { blueprintTypeID: 1300, activities: {
    manufacturing: { time: 600, products: [{ typeID: 300, quantity: 1 }], materials: [{ typeID: 35, quantity: 1000 }] },
    invention: { time: 900, products: [{ typeID: 1400, quantity: 10, probability: 0.5 }], materials: [{ typeID: 20410, quantity: 2 }] },
  } },
  // T2 ship 400: T1 hull, components, reaction product, an unbuildable 999.
  { blueprintTypeID: 1400, activities: { manufacturing: { time: 1200, products: [{ typeID: 400, quantity: 1 }],
    materials: [{ typeID: 300, quantity: 1 }, { typeID: 100, quantity: 5 }, { typeID: 200, quantity: 3 }, { typeID: 999, quantity: 1 }] } } },
  // T3 blueprint 1500 from a relic.
  { blueprintTypeID: 30752, activities: { invention: { time: 900, products: [{ typeID: 1500, quantity: 3, probability: 0.25 }],
    materials: [{ typeID: 20410, quantity: 3 }] } } },
];
const graph = graphModule.buildGraph(definitions, (id) => types[id]);

test("leaves are classified by who supplies them", () => {
  const { classifyLeaf, LEAF } = graphModule;
  assert.equal(classifyLeaf(types[34]), LEAF.MINERAL);
  assert.equal(classifyLeaf(types[2393]), LEAF.PLANETARY);
  assert.equal(classifyLeaf(types[16634]), LEAF.MOON);
  assert.equal(classifyLeaf(types[20410]), LEAF.DATACORE);
  assert.equal(classifyLeaf(types[30752]), LEAF.RELIC);
  assert.equal(classifyLeaf(types[999]), LEAF.MARKET);
});

test("a T2 ship expands into invention, reactions, components and the hull, deepest first", () => {
  const plan = graphModule.expand(graph, 400, 2);
  const kinds = plan.jobs.map((job) => `${job.activity}:${job.productTypeID}x${job.runs}`);
  assert.deepEqual(kinds, ["invention:1400x2", "manufacturing:300x2", "manufacturing:100x10", "reaction:200x3", "manufacturing:400x2"]);
  assert.equal(plan.raw[34], 100);
  assert.equal(plan.raw[2393], 10);
  assert.equal(plan.raw[16634], 300);
  assert.equal(plan.raw[35], 2000);
  assert.equal(plan.raw[20410], 4);
  assert.equal(plan.buy[999], 2);
  assert.equal(plan.blueprints.find((bp) => bp.blueprintTypeID === 1400).source, "invention");
});

test("stock is netted at every level and ME cuts materials", () => {
  const plan = graphModule.expand(graph, 400, 2, { stock: { 300: 2, 100: 4 } });
  assert.equal(plan.jobs.some((job) => job.productTypeID === 300), false);
  assert.equal(plan.jobs.find((job) => job.productTypeID === 100).runs, 6);
  const researched = graphModule.expand(graph, 300, 10, { blueprintME: () => 10 });
  assert.equal(researched.raw[35], 9000);
  assert.equal(graphModule.materialUnits(1, 7, 10), 7);
});

test("relic invention consumes relics; unbuildable producers are bought", () => {
  const t3 = graphModule.buildGraph([...definitions,
    { blueprintTypeID: 1500, activities: { manufacturing: { time: 60, products: [{ typeID: 500, quantity: 1 }], materials: [{ typeID: 34, quantity: 1 }] } } }],
  (id) => types[id]);
  const plan = graphModule.expand(t3, 500, 3);
  assert.equal(plan.raw[30752], 4);
  assert.equal(plan.raw[20410], 12);
  const bought = graphModule.expand(graph, 400, 1, { buildable: (producer) => producer.activity !== "reaction" });
  assert.equal(bought.buy[200], 3);
  assert.equal(bought.jobs.some((job) => job.activity === "reaction"), false);
});
