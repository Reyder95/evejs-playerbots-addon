"use strict";

// Freight convoys: public courier contracts for corporation hauling, taken by
// the corporation's freighter pilots, tracked by leaks and sightings
// (Luna, 2026-12-06).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const dir = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const convoys = require(path.join(dir, "playerBotConvoyRuntime.js"));

function world() {
  const d = convoys._testing.deps;
  const w = { contracts: new Map(), created: [], moved: [], news: [], sold: [], nextID: 500 };
  const rows = new Map();
  d.repo = () => ({ createTableRepository: () => ({ ensureTable() {}, read: (t, k) => (rows.has(k) ? { success: true, data: rows.get(k) } : { success: false }), write: (t, k, v) => { rows.set(k, v); return { success: true }; } }) });
  d.random = () => 0.1; // always leak
  d.bots = () => ({ getPlanningRoster: () => [{ characterID: 7, corporationID: 10, characterName: "Hauler Seven" }], getBotByCharacterID: () => ({ characterName: "Hauler Seven" }) });
  d.corporations = () => ({ getCorporationRecord: (id) => ({ corporationName: id === 10 ? "Acme" : "Other", allianceID: id === 10 ? 99 : 0 }) });
  d.engineering = () => ({ complexFor: () => ({ structureID: 1035 }), headquartersStationID: () => 60003760 });
  d.hangars = () => ({ officeAt: (corp, loc) => ({ officeID: loc === 1035 ? 801 : 802 }), _isBotRun: () => true });
  d.chain = () => ({ finishedForSale: () => [{ itemID: 1, typeID: 24698, quantity: 3 }] });
  d.itemStore = () => ({
    listContainerItems: (owner, loc, flag) => (loc === 801 ? [{ itemID: 1, typeID: 24698, quantity: 3, ownerID: 10 }]
      : loc === 60003760 && owner === 7 ? [{ itemID: 1, typeID: 24698, quantity: 3 }] : loc === 802 ? [{ itemID: 1, typeID: 24698, quantity: 3 }] : []),
    transferItemToOwnerLocationIdempotent: (...args) => { w.moved.push(args.slice(0, 4)); return { success: true }; },
  });
  d.inventory = () => ({ getUnitVolume: () => 15_000 });
  d.economy = () => ({ getJitaReferencePrice: () => 40_000_000 });
  d.world = () => ({ getStationByID: (id) => (id === 60003760 ? { solarSystemID: 30000142, regionID: 10000002 } : null),
    getStructureByID: (id) => (id === 1035 ? { solarSystemID: 30000144, regionID: 10000002 } : null),
    getSolarSystemByID: (id) => ({ solarSystemName: id === 30000142 ? "Jita" : "Perimeter", regionID: 10000002 }) });
  d.space = () => ({ getActorSession: () => ({ characterID: 7 }) });
  d.contracts = () => ({
    createContract: async (info) => { const id = w.nextID++; w.created.push(info); w.contracts.set(id, { contractID: id, status: 0, type: 3 }); return { success: true, contractIDs: [id] }; },
    getContractRecord: (id) => w.contracts.get(id) || null,
  });
  d.story = () => ({ record: (entry) => w.news.push(entry) });
  d.trade = () => ({ listSellOrder: async (...args) => { w.sold.push(args); return { success: true }; } });
  d.logger = () => ({ warn() {}, info() {} });
  d.characters = () => ({ peekCharacterRecord: () => ({ structureID: 1035, stationID: 0 }) });
  return w;
}

test("a corporation posts a public freight contract from its complex to headquarters, with the cargo's value as collateral", async () => {
  convoys._testing.reset();
  const w = world();
  convoys._testing.setState({ convoys: {} });
  const cargo = convoys._testing.cargoFor(10, { kind: "complex", locationID: 1035, officeID: 801 }, { kind: "hq", locationID: 60003760 });
  assert.equal(cargo.items.length, 1);
  assert.equal(cargo.value, 120_000_000);
  const convoy = await convoys._testing.post(10, { kind: "complex", locationID: 1035, officeID: 801 }, { kind: "hq", locationID: 60003760 }, cargo, "finished goods to market");
  assert.ok(convoy);
  const info = w.created[0];
  assert.equal(info.contractType, 3);
  assert.equal(info.isPrivate, false, "public: players can read the board");
  assert.equal(info.collateral, 120_000_000);
  assert.equal(info.reward, 1_200_000);
  assert.match(w.news[0].text, /Acme/, "a leak names the corporation and the route");
  // Bot haulers of the corporation or its alliance take it; others do not.
  const contract = { contractID: convoy.contractID, status: 0 };
  assert.equal(convoys.isConvoyFor(contract, { characterID: 8, corporationID: 10 }), true);
  assert.equal(convoys.isConvoyFor(contract, { characterID: 8, corporationID: 11, allianceID: 99 }), true);
  assert.equal(convoys.isConvoyFor(contract, { characterID: 8, corporationID: 12, allianceID: 5 }), false);
  assert.equal(convoys.isConvoyFor(contract, { characterID: 7, corporationID: 10 }), false, "not the issuer");
  // Underway: a sighting; delivered: filed at headquarters and listed for sale.
  w.contracts.get(convoy.contractID).status = 1;
  await convoys._testing.reconcile();
  assert.match(w.news.at(-1).text, /Sighting|Gate watchers/);
  w.contracts.get(convoy.contractID).status = 4;
  await convoys._testing.reconcile();
  assert.equal(convoys._testing.load().convoys[String(convoy.contractID)].outcome, "delivered");
  assert.ok(w.sold.length >= 1, "finished goods are listed at headquarters");
  assert.equal(convoys.routes()[0].status, "delivered");
});

test("a failed courier is a lost convoy: news for wreck hunters", async () => {
  convoys._testing.reset();
  const w = world();
  convoys._testing.setState({ convoys: { 9: { contractID: 9, corporationID: 10, issuerID: 7, fromName: "Perimeter", toName: "Jita", items: [], postedAt: Date.now(), departedAt: Date.now(), closedAt: 0, value: 5e9 } } });
  w.contracts.set(9, { contractID: 9, status: 7 });
  await convoys._testing.reconcile();
  assert.equal(convoys._testing.load().convoys["9"].outcome, "lost");
  assert.match(w.news.at(-1).text, /never arrived/);
});

test("escorts grow with the cargo value; cheap runs fly alone; the map gets trade routes", () => {
  const fleet = fs.readFileSync(path.join(dir, "playerBotFleetCommandRuntime.js"), "utf8");
  assert.match(fleet, /value < set\("escortSmallMillions", 300\) \* m \? 0 : value < set\("escortMediumMillions", 1_000\) \* m \? 2 : value < set\("escortLargeMillions", 3_000\) \* m \? 4/);
  const map = fs.readFileSync(path.join(dir, "playerBotMapApiRuntime.js"), "utf8");
  assert.match(map, /tradeRoutes:/);
  const logistics = fs.readFileSync(path.join(dir, "playerBotAllianceLogisticsRuntime.js"), "utf8");
  assert.match(logistics, /isConvoyFor\(contract, identity\)/);
});

test("fuel blocks go to the corporation's low/null-sec structure; an alliance mate without a complex sends its stock to one with one; cyno sightings make news", async () => {
  convoys._testing.reset();
  const w = world();
  convoys._testing.setState({ convoys: {} });
  const d = convoys._testing.deps;
  d.world = () => ({ getStationByID: () => ({ solarSystemID: 30000142, regionID: 1 }), getStructureByID: () => ({ solarSystemID: 30002000, regionID: 1 }),
    getSolarSystemByID: (id) => ({ solarSystemName: id === 30002000 ? "Tama" : "Jita", security: id === 30002000 ? 0.3 : 0.9 }) });
  const structureState = path.join(dir, "../structure/structureState.js");
  require.cache[structureState] = { id: structureState, filename: structureState, loaded: true,
    exports: { listOwnedStructures: () => [{ structureID: 1036, solarSystemID: 30002000 }] } };
  try {
    const leg = convoys._testing.supplyLeg(10, 60003760, 802);
    assert.equal(leg.to.locationID, 1036);
    assert.equal(leg.from.kind, "hq-fuel");
  } finally { delete require.cache[structureState]; }
  d.corporations = () => ({ getCorporationRecord: () => ({ corporationName: "Acme", allianceID: 99 }), getAllianceCorporationIDs: () => [10, 20] });
  d.engineering = () => ({ complexFor: (id) => (id === 20 ? { structureID: 1040 } : null), headquartersStationID: () => 60003760 });
  const allied = convoys._testing.alliedLeg(10, 60003760, 802);
  assert.equal(allied.to.corporationID, 20);
  assert.equal(allied.to.locationID, 1040);
  convoys.cynoSighted(10, 30002000);
  assert.match(w.news.at(-1).text, /Cynosural field sighted in Tama/);
});
