"use strict";
// Corporation ship SKINs: one SKIN per hull, worn by every bot flying it.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");

const root = process.env.EVEJS_ROOT;
const file = root && path.join(root, "server/src/services/playerbots/playerBotCorpSkinsRuntime.js");
const ready = Boolean(file && fs.existsSync(file));

function setup() {
  delete require.cache[require.resolve(file)];
  const runtime = require(file);
  const { deps } = runtime._testing;
  const calls = { given: [], applied: [], logos: [], grants: [], refreshed: 0 };
  const licences = new Set();
  const applied = new Map();
  const ships = { 1: { shipID: 101, shipTypeID: 44996, allianceID: 9 }, 2: { shipID: 102, shipTypeID: 44996 }, 3: { shipID: 103, shipTypeID: 587 }, 4: { shipID: 104, shipTypeID: 670 }, 5: { shipID: 105, shipTypeID: 44996 } };
  deps.repo = () => ({ read: () => ({ success: false }), write: () => ({ success: true }) });
  deps.cosmetics = () => ({
    readCatalog: () => ({
      shipTypesByTypeID: { 44996: { skinIDs: [7, 8] }, 587: { skinIDs: [] } },
      skinsBySkinID: { 7: { skinID: 7, internalName: "marshal_discovery", material: { displayName: { en: "Discovery Bound" } } }, 8: { skinID: 8, internalName: "Marshal Other" } },
      materialsByMaterialID: {},
    }),
    getAppliedSkinRecord: (shipID) => (applied.has(shipID) ? { skinID: applied.get(shipID) } : null),
    getEffectiveLicenseRecord: (charID, skinID) => (licences.has(`${charID}:${skinID}`) ? { skinID } : null),
    giveSkin: (charID, skinID) => { calls.given.push([charID, skinID]); licences.add(`${charID}:${skinID}`); return { success: true }; },
    applySkinToShip: (shipID, skinID, options) => { calls.applied.push([shipID, skinID, options.characterID]); applied.set(shipID, skinID); return { success: true }; },
  });
  deps.evermarks = () => ({ SHIP_LOGO_ENTITLEMENT_CORPORATION: 1, SHIP_LOGO_ENTITLEMENT_ALLIANCE: 2, COSMETIC_TYPE_CORPORATION_LOGO: 1, COSMETIC_TYPE_ALLIANCE_LOGO: 2 });
  deps.entitlements = () => ({ getOwnedShipLogoEntitlement: () => null, grantShipLogoEntitlement: (c, t, e) => { calls.grants.push([c, t, e]); return { success: true }; } });
  deps.logos = () => ({ setDisplayedLogo: (shipID, slot, type) => { calls.logos.push([shipID, slot, type]); return { success: true }; } });
  deps.characters = () => ({ getCharacterRecord: (id) => ships[id] || {} });
  deps.registry = () => ({ resolveItemByTypeID: (id) => ({ name: { 44996: "Marshal", 587: "Rifter" }[id] || "" }) });
  deps.space = () => ({ getActorSpace: () => ({ entity: {}, scene: { broadcastSlimItemChanges() { calls.refreshed += 1; } } }) });
  deps.bots = () => ({ listBots: () => [
    { characterID: 1, corporationID: 50 }, { characterID: 2, corporationID: 50 }, { characterID: 3, corporationID: 50 },
    { characterID: 4, corporationID: 50 }, { characterID: 5, corporationID: 60 },
  ] });
  runtime._testing.reset();
  return { runtime, calls };
}

test("lists one row per hull in use, with that hull's SKINs by display name", { skip: !ready }, () => {
  const { runtime } = setup();
  const view = runtime.describe(50);
  assert.deepEqual(view.hulls.map((hull) => [hull.name, hull.pilots]), [["Marshal", 2], ["Rifter", 1]]);
  assert.deepEqual(view.hulls[0].skins.map((skin) => skin.name), ["Discovery Bound", "Marshal Other"]);
  assert.equal(view.emblems, true);
});

test("a chosen SKIN is licensed and applied to every corp bot on that hull, once", { skip: !ready }, () => {
  const { runtime, calls } = setup();
  assert.equal(runtime.setSkin(50, 587, 7).success, false, "a SKIN for another hull is refused");
  assert.equal(runtime.setSkin(50, 44996, 7).success, true);
  assert.equal(runtime.pass().changes, 2);
  assert.deepEqual(calls.applied, [[101, 7, 1], [102, 7, 2]], "other corporations, other hulls and capsules are left alone");
  assert.deepEqual(calls.given, [[1, 7], [2, 7]]);
  assert.equal(calls.refreshed, 2);
  // Corporation emblem for both; alliance emblem only for the pilot in an alliance.
  assert.equal(calls.logos.filter((row) => row[2] === 1).length, 2);
  assert.deepEqual(calls.logos.filter((row) => row[2] === 2).map((row) => row[0]), [101]);
  assert.equal(runtime.pass().changes, 0, "nothing to redo");
  assert.equal(calls.applied.length, 2);
  assert.equal(runtime.describe(50).hulls[0].selected, 7);
});

test("emblems can be switched off and a SKIN cleared", { skip: !ready }, () => {
  const { runtime, calls } = setup();
  runtime.setEmblems(50, false);
  runtime.setSkin(50, 44996, 8);
  runtime.pass();
  assert.equal(calls.logos.length, 0);
  assert.equal(runtime.setSkin(50, 44996, 0).success, true);
  assert.equal(runtime.describe(50).hulls[0].selected, 0);
  assert.equal(runtime.pass().changes, 2, "the SKIN comes off again");
  assert.deepEqual(calls.applied.slice(-2).map((row) => row[1]), [null, null]);
  assert.equal(runtime.pass().changes, 0);
});
