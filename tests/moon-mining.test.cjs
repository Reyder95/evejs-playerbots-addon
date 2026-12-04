"use strict";
// Moon mining: refineries anchor at a free moon, bot corporations run pulls,
// and miners work their corporation's ore field before a belt.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const root = process.env.EVEJS_ROOT;
const dir = root && path.join(root, "server/src/services/playerbots");
const file = dir && path.join(dir, "playerBotMoonMiningRuntime.js");
const ready = Boolean(file && fs.existsSync(file));

function setup(extra = {}) {
  delete require.cache[require.resolve(file)];
  const runtime = require(file);
  const { deps } = runtime._testing;
  const world = {
    structures: extra.structures || [],
    points: [{ beaconID: 900, moonID: 40, position: { x: 0, y: 0, z: 0 } }, { beaconID: 901, moonID: 41, position: { x: 9e9, y: 0, z: 0 } }],
    fields: extra.fields || {},
    extractions: {}, started: [], advanced: [], granted: [], onlined: [], gm: extra.gm === true,
  };
  deps.registry = () => ({ resolveItemByTypeID: (id) => ({ 35835: { name: "Athanor" }, 35832: { name: "Astrahus" }, 500: { name: "Bitumens", volume: 10 }, 501: { name: "Sylvite", volume: 10 } }[id] || {}), resolveItemByName: () => ({ success: true, match: { typeID: 4051 } }) });
  deps.world = () => ({ getMoonMiningPointsForSystem: (systemID) => (systemID === 30 ? world.points : []) });
  deps.structures = () => ({ listStructures: () => world.structures });
  // Legal only within 250 km of a beacon and not straight "east" of the centre.
  deps.placement = () => ({ validateDeploymentPlacement: ({ position }) => {
    const beacon = world.points.find((point) => Math.hypot(position.x - point.position.x, position.z - point.position.z) < 250_000);
    if (position.x > 0 && position.z === 0 && position.x < 1e9) return { success: false };
    return { success: true, data: beacon ? { moonMiningBeaconID: beacon.beaconID } : {} };
  } });
  deps.corporations = () => ({ getCorporationRecord: (id) => ({ ceoID: id === 7 ? 700 : 0, allianceID: { 7: 99, 8: 99 }[id] || 0 }) });
  deps.orders = () => ({ managedSpecialty: (id) => (id === 7 ? "mining" : "") });
  deps.gmOutfit = () => ({ gmAssist: () => world.gm });
  deps.repo = () => ({ read: () => ({ success: false }), write: () => ({ success: true }) });
  deps.serviceModules = () => ({
    STRUCTURE_SERVICE_SLOT_FLAGS: [164, 165, 166], STRUCTURE_FUEL_BAY_FLAG: 172,
    listFittedStructureServiceModules: (id) => world.granted.filter((row) => row.structureID === id && row.typeID === 45009).map((row) => ({ typeID: 45009, flagID: row.flagID })),
    tryAutoOnlineFittedStructureServiceModule: (id) => { world.onlined.push(id); return { success: true }; },
  });
  deps.itemStore = () => ({ grantItemsToOwnerLocation: (owner, structureID, flagID, grants) => { world.granted.push({ owner, structureID, flagID, typeID: grants[0].itemType }); return { success: true }; } });
  class Service {
    _getState() { return { extractions: world.extractions }; }
    Handle_StartNewExtraction(args, session) { world.started.push({ args, session }); world.extractions[1] = { extractionID: 1, structureID: args[0], state: "active" }; return { ok: true }; }
    static gmAdvanceExtraction(structureID, phase) { world.advanced.push([structureID, phase]); return { success: true }; }
  }
  deps.extractions = () => Service;
  deps.fields = () => ({ FIELD_TABLE: "moonMiningFields" });
  deps.database = () => ({ read: () => ({ success: true, data: world.fields }) });
  runtime._testing.reset();
  return { runtime, world };
}

const kit = (ship, log = []) => ({
  log,
  warps: [],
  record(operation, text) { log.push(text); },
  save() {},
  space: {
    getActorSpace: () => ({ scene: { getShipEntityForSession: () => ship }, session: { solarsystemid2: 30 } }),
    warpToPoint(bot, point) { this.owner.warps.push(point); return { success: true }; },
  },
});

test("a refinery is anchored within range of a free moon beacon; other structures are left alone", { skip: !ready }, () => {
  const { runtime } = setup();
  const far = { position: { x: 5_000_000, y: 0, z: 0 } };
  const tools = kit(far); tools.space.owner = tools;
  assert.equal(runtime.deploymentStep({ typeID: 35832 }, {}, tools), null, "an Astrahus anchors as before");
  const operation = { typeID: 35835 };
  const first = runtime.deploymentStep(operation, {}, tools);
  assert.deepEqual(first, { wait: { delayMs: 15_000 } });
  assert.deepEqual(tools.warps[0], { x: 0, y: 0, z: 0 });
  assert.equal(operation.moonSite.moonID, 40);
  const near = kit({ position: { x: 1_000, y: 0, z: 0 } }); near.space.owner = near;
  const second = runtime.deploymentStep(operation, {}, near);
  assert.equal(second.selected.success, true);
  assert.ok(Math.hypot(second.selected.position.x, second.selected.position.z) < 250_000);
  assert.notEqual(second.selected.offset.z, 0, "the first legal direction, not the refused one");
});

test("no free moon: the refinery anchors where it would have", { skip: !ready }, () => {
  const taken = [{ structureID: 1, typeID: 35835, solarSystemID: 30, ownerCorpID: 7, moonMiningBinding: { moonID: 40, beaconID: 900 } },
    { structureID: 2, typeID: 35835, solarSystemID: 30, ownerCorpID: 7, position: { x: 9e9 + 1000, y: 0, z: 0 } }];
  const { runtime } = setup({ structures: taken });
  assert.deepEqual(runtime.freePoints(30), []);
  const tools = kit({ position: { x: 0, y: 0, z: 0 } }); tools.space.owner = tools;
  const operation = { typeID: 35835 };
  assert.equal(runtime.deploymentStep(operation, {}, tools), null);
  assert.equal(operation.moonSiteGaveUp, true);
  assert.equal(runtime.corpHasMoon(7), true);
  assert.equal(runtime.corpHasMoon(8), false);
});

test("a bound bot-corporation refinery gets a drill (GM assistance), a pull, and the pull is brought forward", { skip: !ready }, () => {
  const structures = [{ structureID: 1, typeID: 35835, solarSystemID: 30, ownerCorpID: 7, moonMiningBinding: { moonID: 40, beaconID: 900 } },
    { structureID: 3, typeID: 35835, solarSystemID: 30, ownerCorpID: 55, moonMiningBinding: { moonID: 41, beaconID: 901 } }];
  const { runtime, world } = setup({ structures, gm: true });
  const saved = process.env.EVEJS_PLAYER_BOTS_MOON_PULL_HOURS;
  process.env.EVEJS_PLAYER_BOTS_MOON_PULL_HOURS = "6";
  try {
    runtime.pass(1_000_000);
    assert.deepEqual(world.granted.map((row) => row.typeID), [45009, 4051], "drill and fuel");
    assert.deepEqual(world.onlined, [1]);
    assert.equal(world.started.length, 1, "the player corporation's refinery is left to its owner");
    assert.deepEqual(world.started[0].args, [1, 518_460, false]);
    assert.equal(world.started[0].session.shipID, 1, "the CEO, in control of the refinery");
    assert.equal(world.started[0].session.characterID, 700);
    runtime.pass(1_000_000 + 60_000);
    assert.equal(world.started.length, 1, "one pull at a time");
    assert.equal(world.advanced.length, 0, "not before the wait is over");
    runtime.pass(1_000_000 + 7 * 3_600_000);
    assert.deepEqual(world.advanced, [[1, "decay"]]);
    runtime.pass(1_000_000 + 8 * 3_600_000);
    assert.equal(world.advanced.length, 1, "once a pull");
  } finally { if (saved === undefined) delete process.env.EVEJS_PLAYER_BOTS_MOON_PULL_HOURS; else process.env.EVEJS_PLAYER_BOTS_MOON_PULL_HOURS = saved; }
});

test("without GM assistance nothing is granted and the pull runs its six days", { skip: !ready }, () => {
  const structures = [{ structureID: 1, typeID: 35835, solarSystemID: 30, ownerCorpID: 7, moonMiningBinding: { moonID: 40, beaconID: 900 } }];
  const { runtime, world } = setup({ structures });
  runtime.pass(1_000_000);
  runtime.pass(1_000_000 + 30 * 3_600_000);
  assert.equal(world.granted.length, 0);
  assert.equal(world.started.length, 1);
  assert.equal(world.advanced.length, 0);
});

test("miners get their corporation's or alliance's ore field, until it is taken on paper", { skip: !ready }, () => {
  const future = Date.now() + 3_600_000;
  const fields = {
    a: { extractionID: 11, structureID: 1, solarSystemID: 30, ownerID: 7, decayAtMs: future, rocks: [{ itemID: 7001, typeID: 500, quantity: 100 }, { itemID: 7002, typeID: 501, quantity: 50 }, { itemID: 7003, typeID: 500, quantity: 20 }] },
    old: { extractionID: 12, structureID: 1, solarSystemID: 30, ownerID: 7, decayAtMs: Date.now() - 1, rocks: [{ itemID: 8001, typeID: 500, quantity: 100 }] },
  };
  const { runtime } = setup({ fields });
  const mine = runtime.fieldFor({ corporationID: 7 }, 30);
  assert.equal(mine.extractionID, 11);
  assert.equal(mine.rockID, 7001);
  assert.deepEqual(mine.ores, [{ typeID: 500, volume: 10, weight: 120 }, { typeID: 501, volume: 10, weight: 50 }]);
  assert.equal(runtime.fieldFor({ corporationID: 8 }, 30).extractionID, 11, "an alliance mate");
  assert.equal(runtime.fieldFor({ corporationID: 9 }, 30), null, "a stranger mines belts");
  assert.equal(runtime.fieldFor({ corporationID: 7 }, 31), null);
  assert.equal(runtime.nextRock(11, (id) => id === 7003), 7003);
  assert.equal(runtime.nextRock(11, () => false), 0);
  runtime.notePaperTrip(11, 1_700);
  assert.equal(runtime.fieldFor({ corporationID: 7 }, 30), null, "all 1,700 m3 taken");
});

test("the mining job, the structure job and the world seed use it", { skip: !ready }, () => {
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  const operation = read("playerBotOperationRuntime.js");
  assert.match(operation, /const belt = moonField \? \{ itemID: moonField\.rockID \} : pickBelt\(operation\);/);
  assert.match(operation, /startSimulatedMiningTrip\(operation, bot, belt, moonField\)/);
  assert.match(operation, /nextRock\(operation\.moonFieldID/);
  assert.match(read("playerBotStructureRuntime.js"), /const selected = \(moonStep && moonStep\.selected\) \|\| chooseDeploymentOffset\(bot, operation\.typeID\);/);
  const seed = read("playerBotWorldSeedRuntime.js");
  assert.match(seed, /playerBotMoonMiningRuntime"\)\.seedSpot\(systemID, typeIDValue\)/);
  assert.match(seed, /"Standup Reprocessing Facility I", "Standup Moon Drill I"/);
});
