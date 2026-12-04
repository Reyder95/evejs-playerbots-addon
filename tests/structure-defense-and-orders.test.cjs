"use strict";

// Bots answer like players: a bot corporation's structure under attack brings
// its owners, allies and a grudge or war; fleet commanders give orders in
// plain words; intel and threats in chat move pilots.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src");
const pb = (name) => require(path.join(root, "services/playerbots", name));

test("a bot corporation's structure under fire brings owners, alliance and partners, a grudge, then a war", () => {
  const defense = pb("playerBotStructureDefenseRuntime");
  const d = defense._testing.deps;
  const calls = [];
  const events = [];
  let rivalWar = 0;
  defense._testing.reset();
  d.repo = () => ({ ensureTable() {}, read: () => ({ success: true, data: {} }), write: () => ({ success: true }) });
  d.structures = () => ({ getStructureByID: (id) => (id === 1 ? { structureID: 1, ownerCorpID: 98000100, itemName: "Home Astrahus", solarSystemID: 30000001 } : { structureID: 2, ownerCorpID: 98000999 }) });
  d.styles = () => ({ isBotCorporation: (id) => id === 98000100 });
  d.corporations = () => ({ getCorporationRecord: (id) => (id === 98000100 ? { allianceID: 99000001 } : {}), getAllianceCorporationIDs: () => [98000100, 98000200] });
  d.deals = () => ({ partnersOf: () => [98000300] });
  d.characters = () => ({ getCharacterRecord: (id) => (id === 500 ? { corporationID: 98000777, characterName: "Raider" } : { solarSystemID: 30000001 }) });
  d.bots = () => ({ listBots: () => [{ characterID: 9, corporationID: 98000100, characterName: "Owner" }] });
  d.corpHelp = () => ({ request: (victim, attacker, scene, options) => { calls.push(options); return { inSpace: [1], docked: [2], nearby: [3] }; } });
  d.grievance = () => ({ recordAggression: () => ({ hostileUntilMs: 1 }), markRivalWar: () => { rivalWar += 1; return true; } });
  d.chat = () => ({ onStructureAttacked: () => {}, onStructureTimer: () => {} });
  d.brain = () => ({ noteEvent: (type, payload) => events.push({ type, payload }) });
  d.logger = () => ({ info() {} });
  let now = 1_000_000;
  d.now = () => now;
  const scene = { systemID: 30000001 };
  const raider = { itemID: 77, session: { characterID: 500, corporationID: 98000777, characterName: "Raider" } };
  const first = defense.onStructureDamaged(scene, raider, { itemID: 1, state: 110 }, now);
  assert.equal(first.sent, 3);
  assert.deepEqual(calls[0].corporationIDs.sort(), [98000100, 98000200, 98000300]);
  assert.equal(calls[0].patrolStructureID, 1);
  assert.equal(first.hostile, true);
  assert.equal(events[0].type, "structure-attacked");
  assert.equal(defense.onStructureDamaged(scene, raider, { itemID: 1 }, now + 1_000), null, "one alarm per structure at a time");
  now += 60_000; defense.onStructureDamaged(scene, raider, { itemID: 1 }, now);
  now += 60_000; const third = defense.onStructureDamaged(scene, raider, { itemID: 1 }, now);
  assert.equal(third.war, true, "a third alarm in a day queues a war");
  assert.equal(rivalWar, 1);
  assert.equal(defense.onStructureDamaged(scene, raider, { itemID: 2 }, now), null, "a player corporation's structure is the player's");
  const ally = { itemID: 78, session: { characterID: 600, corporationID: 98000100 } };
  assert.equal(defense.onStructureDamaged(scene, ally, { itemID: 1 }, now + 120_000), null, "own pilots are not attackers");
});

test("a reinforced structure's timer gets a defense fleet that holds the grid", () => {
  const defense = pb("playerBotStructureDefenseRuntime");
  const d = defense._testing.deps;
  const calls = [];
  defense._testing.reset();
  let now = 5_000_000;
  d.now = () => now;
  d.corpHelp = () => ({ request: (victim, attacker, scene, options) => { calls.push(options); return { inSpace: [], docked: [], nearby: [1, 2] }; } });
  defense.onStructureDamaged({ systemID: 30000001 }, { itemID: 77, session: { characterID: 500, corporationID: 98000777 } },
    { itemID: 1, state: 111, stateEndsAt: now + 3_600_000 }, now);
  calls.length = 0;
  assert.equal(defense.tickTimers(now), 0, "too early");
  now += 3_600_000 - 10 * 60_000;
  assert.equal(defense.tickTimers(now), 2);
  assert.equal(calls[0].holdOnly, true);
  assert.equal(defense.tickTimers(now), 0, "once per timer");
});

test("the damage hook sends structure damage to the defense, deferred", async () => {
  const hook = require(path.join(root, "space/runtime/playerBotThreatDamageHook"));
  const seen = [];
  const ok = hook.dispatchPlayerBotThreatResponse({}, { itemID: 1 }, { kind: "structure", itemID: 2 }, {}, 0, {
    getAppliedDamageAmount: () => 10, getStructureDefenseRuntime: () => ({ onStructureDamaged: (...args) => seen.push(args) }),
  });
  assert.equal(ok, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seen.length, 1);
});

test("fleet orders in plain words", () => {
  const orders = pb("playerBotFleetOrdersRuntime");
  const types = (text) => orders.parseOrder(text).map((action) => action.type + (action.name ? `:${action.name}` : ""));
  assert.deepEqual(types("undock and follow"), ["undock", "follow"]);
  assert.deepEqual(types("everyone warp to me"), ["follow"]);
  assert.deepEqual(types("primary Bob Smith"), ["attack:Bob Smith"]);
  assert.deepEqual(types("shoot my target"), ["attack"]);
  assert.deepEqual(types("stand down"), ["stop"]);
  assert.deepEqual(types("dock up"), ["dock"]);
  assert.deepEqual(types("guard me"), ["escort"]);
  assert.deepEqual(types("lol nice"), []);
  const dna = orders.parseOrder("<url=fitting:587:2048;1:2488;5::>Rifter</url>")[0];
  assert.equal(dna.type, "fit");
  assert.equal(dna.dna.shipTypeID, 587);
  assert.deepEqual(orders.parseOrder("fitting://90000001/1234")[0], { type: "fit", fittingID: 1234 });
});

test("ship DNA becomes a fitting record with slots", () => {
  const orders = pb("playerBotFleetOrdersRuntime");
  const d = orders._testing.deps;
  d.fitting = () => ({ typeHasEffectName: (typeID, effect) => (typeID === 1 && effect === "hiPower") || (typeID === 2 && effect === "loPower") });
  d.registry = () => ({ resolveItemByTypeID: (typeID) => ({ 1: { categoryID: 7 }, 2: { categoryID: 7 }, 3: { categoryID: 18 }, 4: { categoryID: 8 }, 587: { name: "Rifter" } })[typeID] || {} });
  const record = orders._testing.dnaRecord({ shipTypeID: 587, items: [{ typeID: 1, quantity: 2 }, { typeID: 2, quantity: 1 }, { typeID: 3, quantity: 5 }, { typeID: 4, quantity: 100 }] });
  assert.deepEqual(record.fitData, [[1, 27, 1], [1, 28, 1], [2, 11, 1], [3, 87, 5], [4, 5, 100]]);
  assert.equal(record.shipTypeID, 587);
});

test("only the fleet boss or commander commands, and only their corporation's or alliance's bots", () => {
  const orders = pb("playerBotFleetOrdersRuntime");
  const d = orders._testing.deps;
  const fleet = { fleetID: 5, members: new Map([[100, { role: 1 }], [101, { role: 4 }], [9, { role: 4 }], [10, { role: 4 }], [11, { role: 4 }]]) };
  const bots = { 9: { characterID: 9, characterName: "A" }, 10: { characterID: 10, characterName: "B" }, 11: { characterID: 11, characterName: "C" } };
  const records = { 100: { corporationID: 1, allianceID: 50 }, 101: { corporationID: 1 }, 9: { corporationID: 1 }, 10: { corporationID: 2, allianceID: 50 }, 11: { corporationID: 3 } };
  d.bots = () => ({ getBotByCharacterID: (id) => bots[id] || null });
  d.fleets = () => ({ getMemberFleetForCharacter: () => fleet, getBossCharacterID: () => 100 });
  d.characters = () => ({ getCharacterRecord: (id) => records[id] || {} });
  d.sessions = () => ({ findSessionByCharacterID: () => ({}) });
  const ctx = orders._testing.command(100);
  assert.deepEqual(ctx.bots.map((bot) => bot.characterID), [9, 10]);
  assert.ok(orders._testing.command(101).error, "a plain member cannot order");
  assert.ok(orders._testing.command(9).error, "a bot cannot order");
});

test("intel in chat: a reported gang near home sends patrols and pulls miners; a threat guards structures", () => {
  const intel = pb("playerBotChatIntelRuntime");
  const d = intel._testing.deps;
  intel._testing.reset();
  const started = [];
  const stopped = [];
  const guarded = [];
  const roster = [
    { characterID: 1, characterName: "Sec", corporationID: 98000100, specialty: "security" },
    { characterID: 2, characterName: "Miner", corporationID: 98000100, specialty: "mining" },
  ];
  d.bots = () => ({ getBotByCharacterID: (id) => roster.find((bot) => bot.characterID === id) || null, listBots: () => roster });
  d.worldData = () => ({ getSolarSystems: () => [{ solarSystemID: 30000142, solarSystemName: "Jita" }, { solarSystemID: 30000143, solarSystemName: "New Caldari" }], getStationsForSystem: () => [{ stationID: 60003760 }] });
  d.characters = () => ({ getCharacterRecord: (id) => (id === 2 ? { solarSystemID: 30000142 } : { corporationID: id === 900 ? 98000999 : 0 }) });
  d.styles = () => ({ isBotCorporation: (id) => id === 98000100 });
  d.fightBack = () => ({ nearHome: () => true });
  d.operations = () => ({
    peekOperation: (id) => (id === 2 ? { kind: "mine", status: "active" } : null),
    stopOperation: (name) => { stopped.push(name); return { success: true }; },
    hasRoleShipFit: () => true,
    startCombat: (name, mode, options) => { started.push({ name, options }); return { success: true }; },
  });
  d.structures = () => ({ listOwnedStructures: () => [{ structureID: 7, itemName: "Home Astrahus", solarSystemID: 30000143 }] });
  d.corpHelp = () => ({ request: (victim, attacker, scene, options) => { guarded.push(options); return { nearby: [1, 2] }; } });
  d.brain = () => ({ noteEvent() {} });
  d.logger = () => ({ info() {} });
  assert.deepEqual(intel.systemsNamed("gang of 10 in New Caldari and Jita"), [30000143, 30000142]);
  intel.onPlayerMessage({ authorCharacterID: 900, message: "reds in Jita, +10", channel: "corp", corporationIDs: [98000100] });
  assert.deepEqual(stopped, ["Miner"]);
  assert.equal(started[0].options.patrolSystemID, 30000142);
  intel.onPlayerMessage({ authorCharacterID: 900, message: "we are coming for your Astrahus tonight", channel: "local", systemID: 30000142, corporationIDs: [98000100] });
  assert.equal(guarded[0].patrolStructureID, 7);
  assert.equal(guarded[0].holdOnly, true);
  assert.equal(intel.onPlayerMessage({ authorCharacterID: 900, message: "nice weather", channel: "local", corporationIDs: [98000100] }), null);
});

test("corp help can hold a grid without shooting, and answers for several corporations", () => {
  const help = pb("playerBotCorpHelpRuntime");
  const d = help._testing.deps;
  help._testing.lastCall.clear();
  const started = [];
  const engaged = [];
  d.bots = () => ({ listBots: () => [
    { characterID: 1, characterName: "A", corporationID: 1, specialty: "security" },
    { characterID: 2, characterName: "B", corporationID: 2, specialty: "security" },
    { characterID: 3, characterName: "C", corporationID: 3, specialty: "security" },
  ] });
  d.characters = () => ({ getCharacterRecord: () => ({ solarSystemID: 30000001 }) });
  d.operations = () => ({ peekOperation: () => null, hasRoleShipFit: () => true, startCombat: (name, mode, options) => { started.push({ name, options }); return { success: true }; } });
  d.fightBack = () => ({ engage: (bot) => { engaged.push(bot.characterName); return { engaged: true }; } });
  d.worldData = () => ({ getStationsForSystem: () => [] });
  d.config = () => ({ get: () => ({}) });
  d.space = () => ({ findStargateRoute: () => ({ success: true, systemIDs: [1] }) });
  d.logger = () => ({ info() {} });
  d.later = () => null;
  const sent = help.request({ characterID: 99, corporationID: 1 }, { itemID: 55 }, { systemID: 30000001 },
    { corporationIDs: [2], holdOnly: true, patrolStructureID: 55, limit: 5 });
  assert.equal(engaged.length, 0, "nobody shoots the structure itself");
  assert.deepEqual(started.map((entry) => entry.name).sort(), ["A", "B"]);
  assert.equal(started[0].options.patrolStationID, 55, "no NPC station: the structure is the base");
  assert.equal(sent.nearby.length, 2);
});

test("the session-scan hotspot: bot timers skip the docked-client pass, which runs once a second", () => {
  const source = fs.readFileSync(path.join(root, "services/security/crimewatchState.js"), "utf8");
  assert.match(source, /if \(playerBotTimerCharacters\.has\(characterID\)\) continue;/);
  assert.match(source, /if \(session\._playerBotActor === true\) playerBotTimerCharacters\.add\(characterID\);/);
  assert.match(source, /if \(now - lastUnplacedTimerSyncAt < UNPLACED_TIMER_SYNC_MS && now >= lastUnplacedTimerSyncAt\) return;/);
});

test("guns fire as soon as the lock lands; fights the sweep started are kept going", () => {
  const step = fs.readFileSync(path.join(root, "services/playerbots/playerBotCombatStepRuntime.js"), "utf8");
  assert.match(step, /fireWhenLocked\(bot, attached, target\);/);
  assert.match(step, /computeTargetLockDurationMs\(entity, target\)/);
  const sweep = fs.readFileSync(path.join(root, "services/playerbots/playerBotProactiveEngageRuntime.js"), "utf8");
  assert.match(sweep, /refreshFights\(now\);/);
});

test("miners fight rats with their drones and warp off from pilots", () => {
  const source = fs.readFileSync(path.join(root, "services/playerbots/playerBotMinerDefenseRuntime.js"), "utf8");
  assert.match(source, /const fight = Boolean\(!byPilot && attached/);
  const fightBack = fs.readFileSync(path.join(root, "services/playerbots/playerBotFightBackRuntime.js"), "utf8");
  assert.doesNotMatch(fightBack, /operation\.kind === "mine"\)\);/);
});

test("bots join fleets of their corporation, alliance, allies and other bots only", () => {
  const up = pb("playerBotFleetUpRuntime");
  const records = { 9: { corporationID: 1 }, 10: { corporationID: 1 }, 11: { corporationID: 2, allianceID: 7 }, 12: { corporationID: 3 }, 13: { corporationID: 4 } };
  up._testing.deps.characters = () => ({ getCharacterRecord: (id) => records[id] || {} });
  const bot = { characterID: 9, corporationID: 1 };
  let partner = false;
  up._testing.deps.bots = () => ({ getBotByCharacterID: (id) => (id === 13 ? { characterID: 13 } : null) });
  up._testing.deps.corporations = () => ({ getCorporationRecord: (id) => ({ 1: { allianceID: 7 }, 2: { allianceID: 7 } })[id] || {} });
  up._testing.deps.deals = () => ({ isPartner: (a, b) => partner && b === 3 });
  assert.equal(up.mayAcceptInvite(bot, 10), true, "own corporation");
  assert.equal(up.mayAcceptInvite(bot, 11), true, "same alliance");
  assert.equal(up.mayAcceptInvite(bot, 12), false, "a stranger");
  assert.equal(up.mayAcceptInvite(bot, 13), true, "another bot's fleet");
  partner = true;
  assert.equal(up.mayAcceptInvite(bot, 12), true, "a trade-deal partner");
  const fleet = fs.readFileSync(path.join(root, "services/fleets/fleetRuntime.js"), "utf8");
  assert.match(fleet, /mayAcceptInvite\(bot, inviterCharID\) === true/);
});

test("headquarters ship stock: targets, issue to a pilot, and Jump Freighter hauls", () => {
  const stock = pb("playerBotCorpShipStockRuntime");
  const d = stock._testing.deps;
  stock._testing.reset();
  const rungs = [
    { name: "Caracal fit", tier: 3, hullTypeID: 621, moduleTypeIDs: [10, 10, 11], droneTypeIDs: [], fitCargoPlan: [{ typeID: 20, quantity: 500 }] },
    { name: "Kestrel fit", tier: 2, hullTypeID: 602, moduleTypeIDs: [10], droneTypeIDs: [], fitCargoPlan: [] },
  ];
  d.catalog = () => ({ styledRungs: () => rungs });
  d.styles = () => ({ isBotCorporation: (id) => id === 98000100 });
  const members = Array.from({ length: 9 }, (_, index) => ({ characterID: index + 1, corporationID: 98000100, specialty: index < 6 ? "security" : "trade" }));
  const targets = new Map(stock.stockTargets(98000100, members).map((row) => [row.typeID, row.units]));
  assert.equal(targets.get(621), 1, "6 fighters: 2 ships, one of each fit");
  assert.equal(targets.get(602), 1);
  assert.equal(targets.get(10), 3);
  assert.equal(targets.get(20), 500);
  assert.deepEqual(stock.stockTargets(98000999, members), [], "player corporations are left alone");
  // Issue: the whole Caracal package is there.
  const moved = [];
  let items = [
    { itemID: 1, typeID: 621, ownerID: 98000100, flagID: 117, quantity: 1 },
    { itemID: 2, typeID: 10, ownerID: 98000100, flagID: 117, stacksize: 3 },
    { itemID: 3, typeID: 11, ownerID: 98000100, flagID: 119, stacksize: 1 },
  ];
  d.corpRuntime = () => ({ getCorporationOffices: () => [{ stationID: 60000001, officeID: 555 }] });
  d.itemStore = () => ({ listCharacterItems: () => [], listContainerItems: () => items, transferItemToOwnerLocationIdempotent: (...args) => { moved.push(args); return { success: true }; } });
  d.operations = () => ({ canUseRung: () => true });
  d.logger = () => ({ info() {} });
  const issued = stock.issue({ characterID: 7, characterName: "Sec", corporationID: 98000100 }, "security", 60000001);
  assert.equal(issued.rung.hullTypeID, 621);
  assert.deepEqual(moved.map((args) => [args[0], args[1], args[2], args[3]]), [[1, 7, 60000001, 4], [2, 7, 60000001, 4], [3, 7, 60000001, 4]]);
  // A Freighter pilot hauls only when the corporation has no Jump Freighter pilot.
  items = [];
  const groups = { 31: 513, 32: 902 };
  d.registry = () => ({ resolveItemByTypeID: (typeID) => ({ groupID: groups[typeID] || 0 }) });
  const ships = { 50: 31, 51: 32 };
  d.characters = () => ({ getCharacterRecord: (id) => ({ shipTypeID: ships[id] || 0 }) });
  const roster = [...members, { characterID: 50, corporationID: 98000100, specialty: "trade" }, { characterID: 51, corporationID: 98000100, specialty: "trade" }];
  d.bots = () => ({ listBots: () => roster });
  d.economy = () => ({ JITA_BUY_STATION_ID: 60003760, REGIONAL_HUB_STATION_IDS: {}, listSellOffers: () => [{ stationID: 60003760, price: 1000, quantity: 1000 }] });
  d.space = () => ({ findStargateRoute: () => ({ success: true, systemIDs: [1, 2] }) });
  d.worldData = () => ({ getStationByID: () => ({ solarSystemID: 1 }), getStructureByID: () => null });
  d.corpWallet = () => ({ getCorporationWalletBalance: () => 1e10, adjustCorporationWalletDivisionBalance: () => ({ success: true }) });
  d.wallet = () => ({ adjustCharacterBalance: () => ({ success: true }) });
  d.depot = () => ({ resolveDepot: () => ({ stationID: 60000001 }) });
  {
    assert.equal(stock.planHaul({ characterID: 50, characterName: "Freight", corporationID: 98000100, specialty: "trade" }), null, "the Jump Freighter goes first");
    const haul = stock.planHaul({ characterID: 51, characterName: "JF", corporationID: 98000100, specialty: "trade" });
    assert.equal(haul.hubStationID, 60000001);
    assert.equal(haul.sourceStationID, 60003760);
    assert.equal(haul.stock.corporationID, 98000100);
    assert.ok(haul.maxSpend > 0, "paid by the corporation");
    assert.equal(stock.planHaul({ characterID: 51, characterName: "JF", corporationID: 98000100, specialty: "trade" }), null, "one haul at a time");
  }
});
