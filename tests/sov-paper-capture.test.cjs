"use strict";

// Sov work out of sight runs the Entosis capture on paper through the game's
// capture authorities (Indra, 2026-12-06).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");

const file = path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotSovereigntyRuntime.js");

function load(world) {
  const real = Module.createRequire(file);
  const mocks = {
    "../../space/worldData": {},
    "../sovereignty/sovState": { getSystemState: () => (world.hubStatus === "neutral"
      ? { structures: [{ itemID: 1020, typeID: 32458, ownerID: 1000132, corporationID: 1000132 }] }
      : { allianceID: 99, infrastructureHubID: 1020, structures: [{ itemID: 1020, typeID: 32458 }] }) },
    "../sovereignty/sovCaptureState": {
      registerEntosisWarmup: (o) => { world.calls.push(["register", o.linkID, o.targetID]); return { success: true }; },
      beginEntosisScoring: (o) => { world.calls.push(["begin", o.linkID]); return { success: true }; },
      stopEntosisScoring: (o) => { world.calls.push(["stop", o.linkID]); return { success: true }; },
    },
    "../../space/modules/entosisLinkRuntime": {
      consumeEntosisStrontium: (session, entity) => { world.fuel -= 1; world.calls.push(["fuel", entity.itemID]); return world.fuel >= 0 ? { success: true } : { success: false, errorMsg: "ENTOSIS_STRONTIUM_REQUIRED" }; },
      tickSovereigntyCaptureForScene: (scene) => { world.calls.push(["tick", scene.systemID]); },
    },
    "../inventory/itemStore": {
      ITEM_FLAGS: { CARGO_HOLD: 5 },
      listCharacterItems: (characterID, filter) => (filter.flagID === 5
        ? [{ typeID: 16275, quantity: world.fuel }]
        : [{ itemID: 777, typeID: 34593, flagID: 27 }]),
    },
    "./playerBotFidelityRuntime": { shouldSimulate: () => world.outOfSight },
  };
  const fake = (id) => (Object.hasOwn(mocks, id) ? mocks[id] : real(id));
  const mod = { exports: {} };
  new vm.Script(Module.wrap(fs.readFileSync(file, "utf8")), { filename: file }).runInThisContext()(mod.exports, fake, mod, file, path.dirname(file));
  return mod.exports;
}

test("out of sight: warm-up, scoring after five minutes, a strontium a cycle, ticks; a player stops it and it flies live", async () => {
  const world = { calls: [], fuel: 10, hubStatus: "neutral", outOfSight: true };
  const sov = load(world);
  // The live flow's neutral-hub classifier reads the system state; keep it neutral.
  const records = [];
  const kit = { record: (op, text) => records.push(text), save() {}, block: (op, status, reason) => ({ blocked: status, reason }) };
  const operation = { kind: "sovereignty", stage: "node", objectiveKind: "neutral-hub", systemID: 30000001, targetID: 1020, allianceID: 99 };
  const character = { solarSystemID: 30000001, shipID: 555, allianceID: 99 };
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const classify = sov._paper && sov._paper.paperScoring;
    assert.ok(classify, "paper capture is exported for tests");
    let step = await classify(operation, { characterID: 5 }, kit, character);
    assert.equal(operation.stage, "paper-scoring");
    assert.deepEqual(world.calls.slice(0, 3), [["register", 777, 1020], ["fuel", 555], ["tick", 30000001]]);
    assert.equal(step.delayMs, 60_000);
    now += 2 * 60_000;
    await classify(operation, { characterID: 5 }, kit, character);
    assert.ok(!world.calls.some((c) => c[0] === "begin"), "still warming up");
    now += 3 * 60_000;
    await classify(operation, { characterID: 5 }, kit, character);
    assert.ok(world.calls.some((c) => c[0] === "begin"), "scoring after the warm-up cycle");
    assert.equal(world.calls.filter((c) => c[0] === "fuel").length, 2, "one strontium per five-minute cycle");
    world.outOfSight = false;
    step = await classify(operation, { characterID: 5 }, kit, character);
    assert.equal(operation.stage, "node", "a player near: flown live");
    assert.ok(world.calls.some((c) => c[0] === "stop"));
    assert.equal(operation.paperScoring, undefined);
  } finally { Date.now = realNow; }
});

test("out of sight: no strontium sends the pilot home instead of undocking a live ship", async () => {
  const world = { calls: [], fuel: 1, hubStatus: "neutral", outOfSight: true };
  const sov = load(world);
  const kit = { record() {}, save() {}, block: (op, status, reason) => ({ blocked: status, reason }) };
  const operation = { kind: "sovereignty", stage: "node", objectiveKind: "neutral-hub", systemID: 30000001, targetID: 1020, allianceID: 99 };
  await sov._paper.paperScoring(operation, { characterID: 5 }, kit, { solarSystemID: 30000001, shipID: 555 });
  assert.equal(operation.stage, "return");
  assert.equal(operation.withdrawRequested, true);
  assert.ok(!world.calls.some((c) => c[0] === "register"));
});

test("out of sight: a captured hub ends the paper capture and the pilot goes home", async () => {
  const world = { calls: [], fuel: 10, hubStatus: "neutral", outOfSight: true };
  const sov = load(world);
  const kit = { record() {}, save() {}, block: (op, status, reason) => ({ blocked: status, reason }) };
  const operation = { kind: "sovereignty", stage: "node", objectiveKind: "neutral-hub", systemID: 30000001, targetID: 1020, allianceID: 99 };
  const character = { solarSystemID: 30000001, shipID: 555 };
  await sov._paper.paperScoring(operation, { characterID: 5 }, kit, character);
  world.hubStatus = "claimed";
  await sov._paper.paperScoring(operation, { characterID: 5 }, kit, character);
  assert.equal(operation.stage, "return");
  assert.match(operation.withdrawReason, /capture is complete/);
  assert.ok(world.calls.some((c) => c[0] === "stop"));
});
