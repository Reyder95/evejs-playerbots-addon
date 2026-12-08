"use strict";

// Sovereignty Hubs for claimed systems (Luna, 2026-12-07): a sovereignty
// pilot with nothing to capture buys a hub (or queues one with the builders),
// a corporation freighter is handed it and launches it at the sun.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const hubs = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotSovHubRuntime.js"));
const HUB = 32458;

function world(options = {}) {
  const d = hubs._testing.deps;
  const saved = { ...d };
  const stored = {};
  const corps = { 98000003: { corporationID: 98000003, allianceID: options.noAlliance ? 0 : 99000002 } };
  const systems = { ...(options.systems || {}) };
  const calls = { queued: [], transfers: [], deliveries: [], funded: [] };
  d.repo = () => ({ ensureTable() {}, read: () => ({ success: Boolean(stored.v), data: stored.v }), write: (t, p, v) => { stored.v = JSON.parse(JSON.stringify(v)); return { success: true }; } });
  d.territory = () => ({ getClaims: () => ({ 98000003: [101, 102, 103] }), getOperatorClaims: () => ({ 98000003: [103] }) });
  d.sovState = () => ({ getSystemState: (id) => systems[id] || null });
  d.corporations = () => ({ getCorporationRecord: (id) => corps[id] || null });
  d.corpRuntime = () => ({ getCorporationOffices: () => options.offices || [] });
  d.itemStore = () => ({
    ITEM_FLAGS: { HANGAR: 4 },
    listContainerItems: (owner, location) => (options.officeItems || {})[location] || [],
    transferItemToOwnerLocationIdempotent: (itemID, owner, location, flag) => { calls.transfers.push([itemID, owner, location, flag]); return { success: true }; },
    findItemById: () => null,
  });
  d.economy = () => ({ findSellStationsForPackage: () => options.sellers || [] });
  d.industry = () => ({ queueAdd: (corp, item, count, opts) => { calls.queued.push([corp, item, count, opts.setBy]); return { success: true }; } });
  d.outfit = () => ({ priceOf: () => 500_000_000 });
  d.operations = () => ({
    findUpgradeMarketStation: () => 60003760,
    assertCanStart: (bot) => (options.busy && options.busy.includes(bot.characterID) ? "busy" : null),
    startSovHubDelivery: (name, request) => { calls.deliveries.push([name, request]); return { success: true }; },
    getOperation: () => null,
  });
  d.bots = () => ({ listBots: () => options.roster || [] });
  d.characters = () => ({ getCharacterRecord: (id) => (options.records || {})[id] || {} });
  d.registry = () => ({ resolveItemByTypeID: (id) => (id === HUB ? { volume: 60_000 } : { capacity: id === 20185 ? 465_000 : 4_000 }) });
  d.corpWallet = () => ({ getCorporationWalletBalance: () => options.corpBalance || 0, adjustCorporationWalletDivisionBalance: (c, div, delta) => { calls.funded.push(delta); return { success: true }; } });
  d.wallet = () => ({ adjustCharacterBalance: () => ({ success: true }) });
  d.corpEconomy = () => ({ addPilotDebt() {} });
  d.logger = () => ({ warn() {}, info() {} });
  d.now = () => 1_800_000_000_000;
  hubs._testing.reset();
  return { calls, stored, restore: () => { Object.assign(d, saved); hubs._testing.reset(); } };
}

const pilot = { characterID: 1, characterName: "Sov One", corporationID: 98000003, specialty: "sovereignty" };
function kit(log = []) {
  return {
    inventory: { listHangar: () => [] },
    travelToStation: async () => null,
    buyMarketUnits: async () => ({ bought: 1 }),
    record: (op, text) => log.push(text),
    save() {},
    block: (op, status, why) => ({ blocked: status, why }),
    finish: (op, why) => ({ done: true, why }),
  };
}

test("a sovereignty pilot takes an automatic claim with no hub; the operator's claims and held systems are left out", () => {
  const w = world({ systems: { 101: { structures: [{ typeID: HUB }] } } });
  assert.deepEqual(hubs.planFor(pilot), { kind: "sov-hub", systemID: 102 }, "101 has a hub, 103 is the operator's");
  w.restore();
  const n = world({ noAlliance: true });
  assert.equal(hubs.planFor(pilot), null, "sovereignty needs an alliance");
  n.restore();
});

test("none for sale: the hub goes on the corporation's build queue once", async () => {
  const w = world();
  const op = { stage: "source", targetSystemID: 102, corporationID: 98000003 };
  const out = await hubs.advanceSupply(op, pilot, kit());
  assert.equal(out.done, true);
  assert.deepEqual(w.calls.queued, [[98000003, String(HUB), 1, "sovereignty"]]);
  assert.equal(hubs._testing.state().hubs[0].status, "queued");
  assert.equal(hubs.planFor(pilot).systemID, 101, "the queued system is taken; the next one is offered");
  w.restore();
});

test("for sale: the corporation funds it and the pilot flies to the market", async () => {
  const w = world({ sellers: [{ stationID: 60003760 }], corpBalance: 10_000_000_000 });
  const op = { stage: "source", targetSystemID: 102, corporationID: 98000003 };
  const log = [];
  await hubs.advanceSupply(op, pilot, { ...kit(log), travelToStation: async () => ({ delayMs: 1 }) });
  assert.equal(op.stage, "to-market");
  assert.equal(op.marketStationID, 60003760);
  assert.deepEqual(w.calls.funded, [-550_000_000], "the corporation pays the hub (and a margin) above its reserve");
  w.restore();
});

test("a ready hub is handed to a free corporation freighter where it lies", () => {
  const roster = [
    { characterID: 7, characterName: "Hauler Small", corporationID: 98000003, specialty: "trade" },
    { characterID: 8, characterName: "Hauler Big", corporationID: 98000003, specialty: "trade" },
  ];
  const records = { 7: { shipTypeID: 648, stationID: 60003760 }, 8: { shipTypeID: 20185, stationID: 60003760 } };
  const w = world({ roster, records });
  hubs._testing.state().hubs.push({ id: 1, corporationID: 98000003, systemID: 102, status: "ready", itemID: 555, stationID: 60003760, ownerID: 1 });
  hubs.dispatch(1_800_000_000_000, { force: true });
  assert.deepEqual(w.calls.transfers, [[555, 8, 60003760, 4]], "only the freighter can carry 60,000 m³");
  assert.equal(w.calls.deliveries[0][0], "Hauler Big");
  assert.equal(hubs._testing.state().hubs[0].status, "delivering");
  w.restore();
});

test("no freighter free: the hub waits", () => {
  const w = world({ roster: [{ characterID: 8, characterName: "Hauler Big", corporationID: 98000003, specialty: "trade" }], records: { 8: { shipTypeID: 20185 } }, busy: [8] });
  hubs._testing.state().hubs.push({ id: 1, corporationID: 98000003, systemID: 102, status: "ready", itemID: 555, stationID: 60003760, ownerID: 1 });
  assert.deepEqual(hubs.dispatch(1_800_000_000_000, { force: true }), { waiting: 1 });
  assert.equal(hubs._testing.state().hubs[0].status, "ready");
  w.restore();
});
