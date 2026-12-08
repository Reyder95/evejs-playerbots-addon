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
  assert.deepEqual(plan, { kind: "corp-market", stationID: 60000001 });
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
  assert.match(out.finished, /market at 60000001 is open/);
  assert.equal(listed.length, granted.length);
  assert.equal(market.stocks({ characterID: 3, corporationID: 10 }, [{ typeID: 34, quantity: 1 }]), 60000001, "pilots buy at home now");
});
