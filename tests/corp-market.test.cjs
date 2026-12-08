"use strict";

// Corporation markets, phase 1: far-off corporations get a market at their
// headquarters station; pilots buy there first once it is open.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const market = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotCorpMarketRuntime.js"));

function setup({ security = 0.2, jumps = 3 } = {}) {
  const d = market._testing.deps;
  d.styles = () => ({ isBotCorporation: () => true });
  d.corporations = () => ({ getCorporationRecord: () => ({ stationID: 60000001 }) });
  d.world = () => ({ getStationByID: (id) => ({ solarSystemID: id === 60000001 ? 30000001 : 30000142 }), getSolarSystemByID: () => ({ security }) });
  d.economy = () => ({ REGIONAL_HUB_STATION_IDS: { 1: 60003760 }, findSellStationsForPackage: () => [{ stationID: 60000001, complete: true }] });
  d.home = () => ({ jumpsBetween: () => jumps });
  d.outfit = () => ({ priceOf: () => 1000 });
  d.repo = () => ({ createTableRepository: () => ({ read: () => ({ success: false }), write: () => {} }) });
  d.corpWallet = () => ({ getCorporationWalletBalance: () => 0 });
  market._testing.reset();
}

test("a low-sec or far-off corporation gets a market; a high-sec one near a hub does not", () => {
  setup({ security: 0.2, jumps: 3 });
  assert.equal(market.marketFor(10).stationID, 60000001);
  setup({ security: 0.9, jumps: 12 });
  assert.ok(market.marketFor(10), "more than 8 jumps from the hub");
  setup({ security: 0.9, jumps: 3 });
  assert.equal(market.marketFor(10), null);
});

test("one trader opens it; pilots buy at home only once it is listed; prices carry the distance markup", () => {
  setup({ security: 0.2, jumps: 10 });
  const plan = market.planFor({ characterID: 1, corporationID: 10 });
  assert.deepEqual(plan, { kind: "corp-market", stationID: 60000001, restock: false });
  assert.equal(market.planFor({ characterID: 2, corporationID: 10 }), null, "one market pilot per corporation");
  assert.equal(market.stocks({ characterID: 3, corporationID: 10 }, [{ typeID: 34, quantity: 1 }]), 0, "not open yet");
  assert.equal(market._testing.askPrice(34, 10), 1100);
  assert.equal(market._testing.askPrice(34, 40), 1150, "capped at 15%");
});

test("the market pilot flies home, takes the one-time stock and lists it", async () => {
  setup({ security: 0.2, jumps: 10 });
  const d = market._testing.deps;
  const granted = [];
  const listed = [];
  d.operations = () => ({ roleLadder: () => [{ hullTypeID: 587 }], getUpgradePackageNeeds: () => [{ typeID: 587, quantity: 1 }, { typeID: 3082, quantity: 2 }] });
  d.itemStore = () => ({ ITEM_FLAGS: { HANGAR: 4 }, grantItemsToOwnerLocation: (owner, station, flag, rows) => { granted.push(rows[0].itemType); return { success: true }; } });
  d.inventory = () => ({ listHangar: () => granted.map((typeID, i) => ({ itemID: 100 + i, typeID })) });
  d.trade = () => ({ listSellOrder: async (name, itemID, qty, price) => { listed.push([itemID, price]); return { success: true }; } });
  const kit = { travelToStation: async () => null, save() {}, record() {}, block: (op, s, m) => ({ blocked: m }), finish: (op, m) => ({ finished: m }) };
  const operation = { stage: "to-home", corporationID: 10 };
  const bot = { characterID: 1, characterName: "Ana", corporationID: 10 };
  await market.advance(operation, bot, kit);
  assert.equal(operation.stage, "seed");
  await market.advance(operation, bot, kit);
  assert.ok(granted.includes(587) && granted.includes(34), "ladder goods and minerals");
  let out = await market.advance(operation, bot, kit);
  while (out && out.delayMs) out = await market.advance(operation, bot, kit);
  assert.match(out.finished, /Corporation market at 60000001: \d+ sell order/);
  assert.equal(listed.length, granted.length);
  assert.equal(market.stocks({ characterID: 3, corporationID: 10 }, [{ typeID: 34, quantity: 1 }]), 60000001, "pilots buy at home now");
});

test("a restock run is due after six hours; short goods are bought at the hub with corporation money; ore buy orders follow", async () => {
  setup({ security: 0.2, jumps: 10 });
  const d = market._testing.deps;
  let now = 1_000_000;
  d.now = () => now;
  const stock = [];
  d.operations = () => ({ roleLadder: () => [{ hullTypeID: 587 }], getUpgradePackageNeeds: () => [{ typeID: 3082, quantity: 2 }] });
  d.itemStore = () => ({ ITEM_FLAGS: { HANGAR: 4 }, grantItemsToOwnerLocation: (o, s2, f, rows) => { stock.push(rows[0].itemType); return { success: true }; } });
  d.inventory = () => ({ listHangar: () => [] });
  d.trade = () => ({ listSellOrder: async () => ({ success: true }), placeBuyOrder: async () => ({ success: true }) });
  d.economy = () => ({ REGIONAL_HUB_STATION_IDS: { 1: 60003760 }, findSellStationsForPackage: () => [], listSellOffers: () => [], getHubStationIDForBot: () => 60003760 });
  const credited = [];
  d.corpWallet = () => ({ getCorporationWalletBalance: () => 10_000_000_000, adjustCorporationWalletDivisionBalance: () => ({ success: true }) });
  d.wallet = () => ({ adjustCharacterBalance: (id, amount) => { credited.push(amount); return { success: true }; } });
  d.corpEconomy = () => ({ addPilotDebt() {} });
  const kit = { inventory: { getCargoBayFree: () => 1e9, getUnitVolume: () => 5, listHangar: () => [], loadToCargo() {}, unloadCargo() {} },
    travelToStation: async () => null, buyMarketUnits: async () => ({ bought: 6 }), save() {}, record() {}, finish: (op, m) => ({ finished: m }) };
  const bot = { characterID: 1, characterName: "Ana", corporationID: 10 };
  const open = { stage: "to-home", corporationID: 10 };
  let out = await market.advance(open, bot, kit);
  while (out && out.delayMs) out = await market.advance(open, bot, kit);
  assert.match(out.finished, /buy order\(s\) for ore and ice/);
  assert.equal(market.planFor(bot), null, "no restock before six hours");
  now += 7 * 60 * 60_000;
  const plan = market.planFor(bot);
  assert.equal(plan.restock, true);
  const run = { stage: "check", corporationID: 10 };
  out = await market.advance(run, bot, kit);
  assert.equal(run.stage, "to-hub");
  assert.ok(credited.length >= 2, "the corporation paid for the restock");
  while (out && out.delayMs) out = await market.advance(run, bot, kit);
  assert.match(out.finished, /Corporation market at 60000001/);
  assert.equal(market.buysAt(bot, [1230]), 60000001, "miners sell Veldspar at home");
});

test("a corporation without its own open market uses its alliance's nearest one", async () => {
  setup({ security: 0.2, jumps: 4 });
  const d = market._testing.deps;
  d.now = () => Date.now();
  d.corporations = () => ({
    getCorporationRecord: (id) => ({ stationID: id === 20 ? 60000020 : 60000001, allianceID: 77 }),
    getAllianceCorporationIDs: () => [10, 20],
  });
  d.world = () => ({ getStationByID: (id) => ({ solarSystemID: id === 60000020 ? 30000020 : id === 60000001 ? 30000001 : 30000142 }), getSolarSystemByID: () => ({ security: 0.2 }) });
  d.operations = () => ({ roleLadder: () => [], getUpgradePackageNeeds: () => [] });
  d.itemStore = () => ({ ITEM_FLAGS: { HANGAR: 4 }, grantItemsToOwnerLocation: () => ({ success: true }) });
  d.inventory = () => ({ listHangar: () => [] });
  d.trade = () => ({ listSellOrder: async () => ({ success: true }) });
  const kit = { travelToStation: async () => null, save() {}, record() {}, finish: (op, m) => ({ finished: m }) };
  const op = { stage: "to-home", corporationID: 10 };
  let out = await market.advance(op, { characterID: 1, characterName: "Ana", corporationID: 10 }, kit);
  while (out && out.delayMs) out = await market.advance(op, { characterID: 1, characterName: "Ana", corporationID: 10 }, kit);
  assert.equal(market.stationFor({ characterID: 5, corporationID: 20 }), 60000001, "corporation 20 buys at corporation 10's market");
});

test("a restock takes the corporation's own stock from its office first and queues builds for the rest", async () => {
  setup({ security: 0.2, jumps: 10 });
  const d = market._testing.deps;
  let now = 5_000_000;
  d.now = () => now;
  const moved = [];
  const queued = [];
  d.operations = () => ({ roleLadder: () => [{ hullTypeID: 587 }], getUpgradePackageNeeds: () => [{ typeID: 587, quantity: 1 }, { typeID: 3082, quantity: 2 }] });
  d.itemStore = () => ({ ITEM_FLAGS: { HANGAR: 4 }, grantItemsToOwnerLocation: () => ({ success: true }),
    listContainerItems: () => [{ itemID: 9, typeID: 587, stacksize: 3 }],
    transferItemToOwnerLocationIdempotent: (itemID) => { moved.push(itemID); return { success: true }; } });
  d.corpRuntime = () => ({ getCorporationOffices: () => [{ stationID: 60000001, officeID: 7 }] });
  d.registry = () => ({ resolveItemByTypeID: (id) => ({ categoryID: id === 587 ? 6 : 7 }) });
  d.industry = () => ({ queueAdd: (corp, typeID, quantity) => { queued.push([typeID, quantity]); return { success: true }; } });
  d.inventory = () => ({ listHangar: () => [] });
  d.trade = () => ({ listSellOrder: async () => ({ success: true }), placeBuyOrder: async () => ({ success: true }) });
  d.economy = () => ({ REGIONAL_HUB_STATION_IDS: { 1: 60003760 }, findSellStationsForPackage: () => [], listSellOffers: () => [], getHubStationIDForBot: () => 60003760 });
  d.corpWallet = () => ({ getCorporationWalletBalance: () => 1e10, adjustCorporationWalletDivisionBalance: () => ({ success: true }) });
  d.wallet = () => ({ adjustCharacterBalance: () => ({ success: true }) });
  d.corpEconomy = () => ({ addPilotDebt() {} });
  const kit = { inventory: { getCargoBayFree: () => 1e9, getUnitVolume: () => 5, listHangar: () => [], loadToCargo() {}, unloadCargo() {} },
    travelToStation: async () => null, buyMarketUnits: async () => ({ bought: 6 }), save() {}, record() {}, finish: (op, m) => ({ finished: m }) };
  const bot = { characterID: 1, characterName: "Ana", corporationID: 10 };
  const open = { stage: "to-home", corporationID: 10 };
  let out = await market.advance(open, bot, kit);
  while (out && out.delayMs) out = await market.advance(open, bot, kit);
  const run = { stage: "check", corporationID: 10 };
  await market.advance(run, bot, kit);
  assert.deepEqual(moved, [9], "the hull built by the corporation goes on the shelf");
  assert.deepEqual(queued, [["3082", 6]], "the module still short is queued with the builders");
  assert.deepEqual(run.restockList, [{ typeID: 3082, quantity: 6 }], "and bought at the hub meanwhile");
});
