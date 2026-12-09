"use strict";

// The Industry tab's build queue: items resolve by name or type ID, only
// buildable items are queued, order can change, queued targets come first in
// the plan, finished ones are marked done and never sold.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const file = path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotIndustryChainRuntime.js");
const chains = require(file);

function setup() {
  const d = chains._testing.deps;
  const saved = { registry: d.registry, graph: d.graph };
  const rows = new Map();
  chains._testing.reset();
  chains._testing.setRepo({ ensureTable() {}, read: (table, key) => (rows.has(key) ? { success: true, data: rows.get(key) } : { success: false }), write: (table, key, value) => { rows.set(key, value); return { success: true }; } });
  const types = { 24698: { typeID: 24698, name: "Drake" }, 34: { typeID: 34, name: "Tritanium" } };
  d.registry = () => ({
    resolveItemByTypeID: (id) => types[id] || null,
    resolveItemByName: (name) => {
      const match = Object.values(types).find((type) => type.name.toLowerCase() === String(name).toLowerCase());
      return match ? { success: true, match } : { success: false, suggestions: ["Drake"] };
    },
  });
  d.graph = () => ({ getServerGraph: () => ({ producers: new Map([[24698, { productTypeID: 24698 }]]) }) });
  return () => { Object.assign(d, saved); chains._testing.reset(); };
}

test("items are queued by name or type ID; raw materials and unknown names are refused", () => {
  const restore = setup();
  try {
    assert.equal(chains.queueAdd(7, "drake", 3).success, true);
    assert.equal(chains.queueAdd(7, "24698", 1).success, true);
    assert.match(chains.queueAdd(7, "Tritanium", 5).message, /cannot be queued/);
    assert.match(chains.queueAdd(7, "Drak", 1).message, /Did you mean: Drake/);
    assert.equal(chains.queueAdd(7, "Drake", 0).success, false);
    const queue = chains.getQueue(7);
    assert.deepEqual(queue.map((entry) => [entry.name, entry.quantity, entry.status]), [["Drake", 3, "queued"], ["Drake", 1, "queued"]]);
    assert.equal(chains.queueMove(7, queue[1].id, "up").success, true);
    assert.equal(chains.getQueue(7)[0].quantity, 1);
    assert.equal(chains.queueRemove(7, queue[0].id).success, true);
    assert.equal(chains.getQueue(7).length, 1);
    chains._testing.memory.plans = null;
    assert.equal(chains.queueClear(7).success, true);
    assert.equal(chains.getQueue(7).length, 0);
  } finally { restore(); }
});

test("the plan puts the queue first and never sells queued builds", () => {
  const source = fs.readFileSync(file, "utf8");
  assert.match(source, /const targets = botRun \? \[\.\.\.queued, \.\.\.shipStock, \.\.\.doctrineTargets\(corp, members, stock\)\] : \[\.\.\.queued\];/);
  assert.match(source, /if \(target\.reason === "queue" \|\| target\.reason === "stock"\) continue;/, "queued builds and the ship stock are never sold");
  assert.match(source, /const wanted = Number\(entry\.baseline \|\| 0\) \+ entry\.quantity;/, "stock already held is not counted");
});

test("the catalog groups buildable items by category and group; the brain queues at most two of its own picks", () => {
  const restore = setup();
  const d = chains._testing.deps;
  const savedCorps = d.corporations;
  const savedBots = d.bots;
  d.corporations = () => ({ getCorporationRecord: () => ({ isNPC: false, ceoID: 1 }) });
  d.bots = () => ({ hasBotProfile: () => true, listBots: () => [], getPlanningRoster: () => [] });
  try {
    const types = { 24698: { typeID: 24698, name: "Drake", categoryID: 6, groupID: 419, groupName: "Combat Battlecruiser" } };
    d.registry = () => ({ resolveItemByTypeID: (id) => types[id] || { typeID: id, name: `T${id}`, categoryID: 7, groupID: 1, groupName: "G" }, resolveItemByName: () => ({ success: false }) });
    d.graph = () => ({ getServerGraph: () => ({ producers: new Map([[24698, { productTypeID: 24698 }], [2, { productTypeID: 2 }], [3, { productTypeID: 3 }], [4, { productTypeID: 4 }]]) }) });
    const catalog = chains.buildCatalog();
    const ships = catalog.categories.find((category) => category.name === "Ships");
    assert.equal(ships.groups[0].name, "Combat Battlecruiser");
    assert.equal(ships.groups[0].items[0].name, "Drake");
    chains._testing.memory.plans = { 9: { corporationID: 9, needs: [{ typeID: 2, units: 3 }], shortlist: [{ typeID: 3 }, { typeID: 4 }] } };
    assert.equal(chains.brainQueue(9, [{ typeID: 24698, quantity: 1 }]).added, 0, "only needs and shortlist");
    const result = chains.brainQueue(9, [{ typeID: 2, quantity: 3 }, { typeID: 3, quantity: 1 }, { typeID: 4, quantity: 1 }]);
    assert.equal(result.added, 2);
    assert.ok(chains.getQueue(9).every((entry) => entry.setBy === "brain"));
  } finally { d.corporations = savedCorps; d.bots = savedBots; restore(); }
});

test("a player corporation with a queue and bot members is planned; a missing office is explained", () => {
  const source = fs.readFileSync(file, "utf8");
  assert.match(source, /corporation\.isNPC === true\) return false;/);
  assert.match(source, /It has no office at its headquarters/);
  assert.match(source, /Planning failed: /);
  assert.match(source, /\^catalog:\(\\d\+\)\$/, "community fits can be queued whole");
});

test("an untrained builder leaves a skill-gated job queued for a qualified builder", () => {
  const restore = setup();
  const deps = chains._testing.deps;
  const previous = { industryStaticData: deps.industryStaticData, skillState: deps.skillState };
  const skill = { typeID: 26252, level: 1 };
  deps.industryStaticData = () => ({
    getBlueprintDefinitionByTypeID: (id) => (id === 501 ? { activities: { manufacturing: { skills: [skill] } } } : null),
  });
  deps.skillState = () => ({
    getCharacterSkillMap: (characterID) => (characterID === 2 ? new Map([[26252, { trainedSkillLevel: 1 }]]) : new Map()),
  });
  try {
    const job = { id: 1, blueprintTypeID: 501, productTypeID: 500, activity: "manufacturing", reason: "queue", status: "queued" };
    const plan = { corporationID: 98000004, jobs: [job] };
    assert.equal(chains._testing.claimJob(plan, 1), null);
    assert.deepEqual(job.missingSkills, [skill]);
    assert.equal(job.status, "queued");
    assert.equal(chains._testing.claimJob(plan, 2), job);
    assert.equal(job.claimedBy, 2);
    assert.equal(job.missingSkills, undefined);
  } finally {
    Object.assign(deps, previous);
    restore();
  }
});
