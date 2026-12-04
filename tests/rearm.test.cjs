"use strict";
// A combat pilot with empty guns rearms when docked, and a ship with drones
// in its bay is not "out of ammunition".
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const root = process.env.EVEJS_ROOT;
const dir = root && path.join(root, "server/src/services/playerbots");
const file = dir && path.join(dir, "playerBotRearmRuntime.js");
const ready = Boolean(file && fs.existsSync(file));

function setup(extra = {}) {
  delete require.cache[require.resolve(file)];
  const runtime = require(file);
  const { deps } = runtime._testing;
  const world = { docked: true, balance: 50_000_000, free: 1000, cargo: [], loaded: new Set(), granted: [], charged: [], ...extra };
  // Two Neutron Blaster Cannons (typeID 3186, large hybrid) and one Cruise launcher (typeID 19739).
  const modules = [{ itemID: 1, typeID: 3186, flagID: 27 }, { itemID: 2, typeID: 3186, flagID: 28 }, { itemID: 3, typeID: 19739, flagID: 29 }, { itemID: 4, typeID: 2048, flagID: 11 }];
  const types = { "Antimatter Charge L": { typeID: 238, volume: 0.025 }, "Scourge Cruise Missile": { typeID: 204, volume: 0.05 }, "Antimatter Charge S": { typeID: 222, volume: 0.0025 }, "Multifrequency L": { typeID: 256, volume: 1 } };
  const accepts = { 3186: new Set([238]), 19739: new Set([204]) };
  deps.fitting = () => ({
    getFittedModuleItems: () => modules,
    typeHasEffectName: (typeID, name) => (typeID === 3186 && name === "turretFitted") || (typeID === 19739 && name === "launcherFitted"),
    getLoadedChargeByFlag: (charID, shipID, flagID) => (world.loaded.has(flagID) ? { typeID: 1 } : null),
    isChargeCompatibleWithModule: (moduleTypeID, chargeTypeID) => Boolean(accepts[moduleTypeID] && accepts[moduleTypeID].has(chargeTypeID)),
  });
  deps.registry = () => ({ resolveItemByName: (name) => (types[name] ? { success: true, match: { ...types[name], name } } : { success: false }) });
  deps.itemStore = () => ({ ITEM_FLAGS: { CARGO_HOLD: 5 }, listCharacterItems: () => world.cargo, grantItemsToOwnerLocation: (owner, locationID, flagID, grants) => { world.granted.push({ owner, locationID, flagID, ...grants[0] }); return { success: true }; } });
  deps.characters = () => ({ getCharacterRecord: () => ({ shipID: 900, stationID: world.docked ? 60000001 : 0 }) });
  deps.inventory = () => ({ getCargoCapacity: () => ({ free: world.free }) });
  deps.economy = () => ({ getJitaReferencePrice: (typeID) => ({ 238: 100, 204: 500 }[typeID] || 0) });
  deps.wallet = () => ({ getCharacterWallet: () => ({ balance: world.balance }), adjustCharacterBalanceAsync: async (id, delta) => { world.charged.push(delta); } });
  deps.logger = () => ({ info() {} });
  runtime._testing.reset();
  return { runtime, world };
}

test("empty guns and an empty hold: each kind of weapon gets a charge it accepts, paid for by the pilot", { skip: !ready }, async () => {
  const { runtime, world } = setup();
  assert.deepEqual(runtime.dryWeapons({ characterID: 7 }, 900), [{ typeID: 3186, count: 2 }, { typeID: 19739, count: 1 }]);
  const result = await runtime.rearm({ characterID: 7 });
  assert.equal(result.rearmed, true);
  assert.deepEqual(world.granted.map((row) => [row.itemType, row.quantity, row.locationID, row.flagID]), [[238, 3000, 900, 5], [204, 1500, 900, 5]]);
  assert.deepEqual(world.charged, [-360_000, -900_000]);
  assert.match(result.message, /Rearmed: 3,000 Antimatter Charge L, 1,500 Scourge Cruise Missile for 1,260,000 ISK\./);
});

test("nothing is bought for a ship with charges loaded or in the hold, in space, or switched off", { skip: !ready }, async () => {
  let world; let runtime;
  ({ runtime, world } = setup({ loaded: new Set([27, 28, 29]) }));
  assert.equal((await runtime.rearm({ characterID: 7 })).needed, false);
  ({ runtime, world } = setup({ cargo: [{ typeID: 238 }, { typeID: 204 }] }));
  assert.equal((await runtime.rearm({ characterID: 7 })).needed, false);
  ({ runtime, world } = setup({ docked: false }));
  assert.equal((await runtime.rearm({ characterID: 7 })).needed, false);
  assert.equal(world.granted.length, 0);
  ({ runtime, world } = setup());
  process.env.EVEJS_PLAYER_BOTS_REARM = "0";
  try { assert.equal((await runtime.rearm({ characterID: 7 })).needed, false); } finally { delete process.env.EVEJS_PLAYER_BOTS_REARM; }
});

test("a small hold or a thin wallet buys less; nothing affordable says so", { skip: !ready }, async () => {
  let world; let runtime;
  ({ runtime, world } = setup({ free: 20 })); // half of 20 m3: 400 rounds of antimatter fill it
  await runtime.rearm({ characterID: 7 });
  assert.deepEqual(world.granted.map((row) => row.quantity), [400]);
  ({ runtime, world } = setup({ balance: 1_200 })); // ten rounds at 120 ISK
  await runtime.rearm({ characterID: 7 });
  assert.deepEqual(world.granted.map((row) => row.quantity), [10]);
  ({ runtime, world } = setup({ balance: 0 }));
  const broke = await runtime.rearm({ characterID: 7 });
  assert.deepEqual([broke.needed, broke.rearmed], [true, false]);
  assert.match(broke.message, /none could be bought/);
});

test("the fleet guard, a retreating pilot and the combat step use it", { skip: !ready }, () => {
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  const fleet = read("playerBotFleetCommandRuntime.js");
  assert.match(fleet, /kit\.record\(operation, repaired\.message\);[\s\S]{0,200}playerBotRearmRuntime"\)\.rearm\(bot\)/);
  assert.match(fleet, /fleetType === "escort" \|\| fleetType === "combat"\) && Date\.now\(\) - Number\(operation\.rearmCheckedAtMs/);
  assert.match(read("playerBotOperationRuntime.js"), /delete operation\.threatRetreat;[\s\S]{0,200}playerBotRearmRuntime"\)\.rearm\(bot\)/);
  // Drones in the bay keep a ship in the fight.
  assert.match(read("playerBotCombatStepRuntime.js"), /flagID: store\.ITEM_FLAGS\.DRONE_BAY \}\) \|\| \[\];\s+if \(bay\.length > 0\) return false;/);
});
