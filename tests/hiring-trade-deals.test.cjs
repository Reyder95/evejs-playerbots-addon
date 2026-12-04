"use strict";
// Hiring (nightly seeding of ordered pilots) and trade deals (orders,
// deliveries, standing, alliances, partners spared from raids).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const root = process.env.EVEJS_ROOT;
const dir = root && path.join(root, "server/src/services/playerbots");
const ready = Boolean(dir && fs.existsSync(path.join(dir, "playerBotHiringRuntime.js")));
const fresh = (name) => { const file = path.join(dir, name); delete require.cache[require.resolve(file)]; return require(file); };
const at = (hour, minute = 0) => new Date(2026, 11, 2, hour, minute, 0).getTime();

function hiringWorld(extra = {}) {
  const hiring = fresh("playerBotHiringRuntime.js");
  const { deps } = hiring._testing;
  const world = {
    now: at(12), lag: 0, players: 0, roster: [], wallets: { 7: 1e9, 50: 2e8 }, members: { 7: 3, 50: 40 }, limit: { 7: 1000, 50: 60 },
    mails: [], chat: [], settings: { rosterTarget: 100, rosterCeiling: 5000 }, bot: new Set([50]), ...extra,
  };
  for (let index = 0; index < 40; index += 1) world.roster.push({ characterID: 9000 + index, corporationID: 50, specialty: "mining" });
  deps.now = () => world.now;
  deps.lag = () => world.lag;
  deps.wait = async () => {};
  deps.repo = () => ({ read: () => ({ success: false }), write: () => ({ success: true }) });
  deps.corporations = () => ({ getCorporationRecord: (id) => (world.members[id] === undefined ? null : { corporationID: id, isNPC: false }), getCharacterIDsInCorporation: (id) => Array.from({ length: world.members[id] || 0 }) });
  deps.memberLimit = () => ({ effectiveCorporationMemberLimit: (record) => world.limit[record.corporationID] });
  deps.wallet = () => ({ getCorporationWalletBalance: (id) => world.wallets[id] || 0, adjustCorporationWalletDivisionBalance: async (id, key, delta) => { world.wallets[id] += delta; } });
  deps.orders = () => ({ managedSpecialty: (id) => (world.bot.has(id) ? "mining" : ""), jobTargets: () => ({ mining: 5, security: 5, trade: 2 }) });
  deps.config = () => ({ getSettings: () => world.settings, updateSettings: (patch) => { Object.assign(world.settings, patch); } });
  deps.sessions = () => ({ getSessions: () => Array.from({ length: world.players }, (_, index) => ({ characterID: 100 + index, solarsystemid2: 30 })) });
  deps.mail = () => ({ isk: (value) => `${Math.round(value).toLocaleString("en-US")} ISK`, corporationLink: (id) => `corp ${id}`, sendToLeaders: (id, title, sections) => { if (world.bot.has(id)) return { success: false }; world.mails.push({ id, title, text: JSON.stringify(sections) }); return { success: true }; } });
  deps.chat = () => ({ speak: (bot, text, options) => { world.chat.push({ text, room: options.room || "local" }); } });
  deps.characters = () => ({ getCharacterRecord: () => ({ solarSystemID: 30 }) });
  deps.bots = () => ({
    SPECIALTIES: [{ id: "mining" }, { id: "security" }, { id: "trade" }], MAX_BOTS_PER_CORPORATION: 300, MAX_BOTS_PER_PLAYER_CORPORATION: 15000,
    listBots: () => world.roster, getBotCount: () => world.roster.length,
    createBotInTeam: (specialty, corporationID) => { const bot = { characterID: 20_000 + world.roster.length, characterName: `Pilot ${world.roster.length}`, corporationID, specialty: specialty.id }; world.roster.push(bot); world.members[corporationID] += 1; return bot; },
  });
  hiring._testing.reset();
  return { hiring, world };
}

test("hire price rises with the corporation's size; bot corporations ask for 100 down to 10", { skip: !ready }, () => {
  const { hiring } = hiringWorld();
  assert.equal(hiring.priceFor(0), 5_000_000);
  assert.equal(hiring.priceFor(250), 15_000_000);
  assert.equal(hiring.priceFor(5000), 25_000_000);
  assert.equal(hiring.botHireSize(0), 100);
  assert.equal(hiring.botHireSize(125), 55);
  assert.equal(hiring.botHireSize(900), 10);
});

test("a player's order waits for the nightly window, then every bot pauses while pilots join and are paid for", { skip: !ready }, async () => {
  const { hiring, world } = hiringWorld();
  const placed = hiring.place(7, 12, { by: "player" });
  assert.equal(placed.success, true);
  assert.match(placed.message, /12 pilots at 5,100,000 ISK each/);
  assert.equal(hiring.place(1, 5).success, false, "not a corporation");
  assert.equal(hiring.tick(at(13)), null, "the afternoon is not the window");
  world.now = at(4, 30); world.players = 1;
  assert.equal(hiring.tick(world.now), null, "a player is online before 07:00");
  world.lag = 900; world.players = 0;
  assert.equal(hiring.tick(world.now), null, "the server is busy");
  world.lag = 0;
  let pausedDuring = false;
  const create = hiring._testing.deps.bots().createBotInTeam;
  const bots = hiring._testing.deps.bots();
  hiring._testing.deps.bots = () => ({ ...bots, createBotInTeam: (...args) => { pausedDuring = hiring.isSeeding(); return create(...args); } });
  await hiring.tick(world.now);
  assert.equal(pausedDuring, true, "isSeeding() is true while pilots are created");
  assert.equal(hiring.isSeeding(), false);
  assert.equal(world.members[7], 15);
  assert.equal(world.wallets[7], 1e9 - 12 * 5_100_000);
  // The most under-staffed jobs first: nobody mined or guarded yet.
  const jobs = world.roster.filter((bot) => bot.corporationID === 7).map((bot) => bot.specialty);
  assert.equal(jobs.filter((job) => job === "trade").length, 2);
  assert.deepEqual(world.mails.map((mail) => mail.title), ["Recruitment: your new pilots are being seeded", "Recruitment: 12 new pilots joined"]);
  assert.match(world.mails[1].text, /New pilots added: <b>12<\/b> of 12 ordered/);
  assert.match(world.mails[1].text, /5,100,000 ISK each/);
  assert.match(world.mails[1].text, /61,200,000 ISK/);
  assert.ok(world.chat.some((line) => line.room === "corp_7" && /12 new pilots/.test(line.text)));
  assert.equal(world.settings.rosterTarget, 100, "52 pilots is still under the target");
  assert.equal(world.members[50], 55, "the bot corporation hired too: 15 is what half its wallet buys");
  assert.equal(hiring.tick(at(5)), null, "one window a night");
});

test("the roster target follows a player's order past it; bot corporations stay under it and within wallet and member limit", { skip: !ready }, async () => {
  const { hiring, world } = hiringWorld();
  world.settings.rosterTarget = 45;
  hiring.place(7, 20, { by: "player" });
  world.now = at(4, 5);
  await hiring.tick(world.now);
  // The player's 20 already take the roster past its target, so the bot corporation orders nothing tonight.
  assert.equal(hiring._testing.state().orders.some((order) => order.corporationID === 50), false);
  assert.equal(world.settings.rosterTarget, world.roster.length, "raised to the new size");
  assert.ok(world.roster.length > 45);
});

test("what a wallet cannot pay for stays queued and is dropped after three nights", { skip: !ready }, async () => {
  const { hiring, world } = hiringWorld();
  world.wallets[7] = 5_100_000 * 2 + 10;
  hiring.place(7, 5, { by: "player" });
  for (let night = 0; night < 3; night += 1) {
    world.now = at(4, 10) + night * 86_400_000;
    await hiring.tick(world.now);
  }
  const order = hiring._testing.state().orders.find((entry) => entry.corporationID === 7);
  assert.equal(order.hired, 2);
  assert.equal(order.status, "dropped");
  assert.match(order.note, /wallet cannot pay/);
});

function dealWorld() {
  const deals = fresh("playerBotTradeDealsRuntime.js");
  const { deps } = deals._testing;
  const world = { now: at(12), hostile: new Set(), wallets: { 7: 5e8, 50: 5e8, 51: 5e8 }, alliance: { 7: 0, 50: 0, 51: 0 }, mails: [], moved: [], paid: [], applications: [], accepted: [], needs: { 50: [{ typeID: 34, units: 1000 }] }, bot: new Set([50, 51]) };
  deps.now = () => world.now;
  deps.random = () => 0.9;
  deps.repo = () => ({ read: () => ({ success: false }), write: () => ({ success: true }) });
  deps.corporations = () => ({
    getCorporationRecord: (id) => (world.wallets[id] === undefined ? null : { corporationID: id, corporationName: `Corp ${id}`, isNPC: false, ceoID: id * 10, allianceID: world.alliance[id], stationID: 60000000 + id }),
    isNpcCorporationID: (id) => id < 10 && id !== 7,
    getAllianceRecord: (id) => ({ allianceName: `Alliance ${id}`, executorCorporationID: Object.keys(world.alliance).map(Number).find((corp) => world.alliance[corp] === id) }),
  });
  deps.offices = () => ({ getCorporationOffices: () => [] });
  deps.characters = () => ({ getCharacterRecord: (id) => ({ corporationID: id === 777 ? 7 : 0 }) });
  deps.grievance = () => ({ atWar: () => false, isHostileCorporation: (a, b) => world.hostile.has(`${a}:${b}`), getOverview: () => ({ grievances: [] }) });
  deps.orders = () => ({ managedSpecialty: (id) => (world.bot.has(id) ? "trade" : "") });
  deps.chains = () => ({ brainView: (id) => ({ needs: world.needs[id] || [] }) });
  deps.economy = () => ({ getJitaReferencePrice: (typeID) => ({ 34: 10, 35: 20 }[typeID] || 0), findBestJitaSeedStation: () => 60003760, JITA_BUY_STATION_ID: 60003760 });
  deps.depot = () => ({ resolveDepot: (id) => ({ stationID: 61000000 + id }) });
  deps.registry = () => ({ resolveItemByTypeID: (id) => ({ 34: { name: "Tritanium", volume: 0.01 }, 35: { name: "Pyerite", volume: 0.01 } }[id] || null), resolveItemByName: (name) => (/trit/i.test(name) ? { success: true, match: { typeID: 34, name: "Tritanium", volume: 0.01 } } : { success: false }) });
  deps.inventory = () => ({ listHangar: () => [{ itemID: 1, quantity: 400 }], unitsOf: (stack) => stack.quantity });
  deps.itemStore = () => ({ transferItemToOwnerLocationIdempotent: (itemID, owner, locationID, flagID) => { world.moved.push({ itemID, owner, locationID, flagID }); return { success: true }; } });
  deps.corpWallet = () => ({ getCorporationWalletBalance: (id) => world.wallets[id] || 0, adjustCorporationWalletDivisionBalance: async (id, key, delta) => { world.wallets[id] += delta; } });
  deps.wallet = () => ({ adjustCharacterBalanceAsync: async (id, amount) => { world.paid.push([id, amount]); } });
  deps.mail = () => ({
    isk: (value) => `${Math.round(value).toLocaleString("en-US")} ISK`, corporationLink: (id) => `<a href="showinfo:2//${id}">Corp ${id}</a>`, allianceLink: (id, name) => `<a href="showinfo:16159//${id}">${name}</a>`,
    typeLink: (id) => `<a href="showinfo:${id}">type ${id}</a>`, stationLink: (id) => `station ${id}`, characterLink: (id) => `pilot ${id}`, plain: (text) => String(text), senderFor: (id) => id * 10 + 1,
    humanLeaders: (id) => (world.bot.has(id) ? [] : [id * 10]),
    sendToLeaders: (id, title, sections) => { if (world.bot.has(id)) return { success: false }; world.mails.push({ id, title, text: JSON.stringify(sections) }); return { success: true }; },
  });
  deps.bridge = () => ({ requestLine: async () => "Keep the haulers moving." });
  deps.bots = () => ({ listBots: () => [{ characterID: 501, corporationID: 50 }, { characterID: 511, corporationID: 51 }], getBotByCharacterID: (id) => ({ 500: { characterID: 500, corporationID: 50 }, 510: { characterID: 510, corporationID: 51 }, 71: { characterID: 71, corporationID: 7 } }[id] || null) });
  deps.space = () => ({ getActorSession: (bot) => ({ characterID: bot.characterID }) });
  deps.corpRegistry = () => ({ Handle_ApplyToJoinAlliance: (args, session) => { world.applications.push([args[0], session.characterID]); } });
  deps.allianceRegistry = () => ({ Handle_UpdateApplication: (args, session) => { world.accepted.push([args[0], session.characterID]); } });
  deps.applications = () => ({ getAllianceApplication: () => null });
  deals._testing.reset();
  return { deals, world };
}

const kit = () => ({ done: "", finish(operation, text) { this.done = text; return { finished: true }; } });

test("a player opens a deal with a bot corporation at once; a bot corporation's deal with a player is a proposal", { skip: !ready }, () => {
  const { deals, world } = dealWorld();
  const opened = deals.open(7, 50, { by: "dashboard" });
  assert.equal(opened.success, true);
  assert.equal(opened.deal.status, "active");
  assert.equal(deals.isPartner(50, 7), true, "raids and rival wars leave a partner alone");
  assert.equal(deals.open(7, 50).success, false, "one deal a pair");
  world.hostile.add("7:51");
  assert.match(deals.open(7, 51).message, /hostile or at war/);
  world.hostile.clear();
  const proposal = deals.open(51, 7, { by: "bot" });
  assert.equal(proposal.deal.status, "proposed");
  assert.equal(deals.isPartner(51, 7), true, "a pending deal counts too");
  assert.match(world.mails.at(-1).title, /Corp 51 proposes a trade deal/);
  assert.equal(deals.answer(proposal.deal.id, 51, true).success, false, "only the asked side answers");
  assert.equal(deals.answer(proposal.deal.id, 7, true).deal.status, "active");
  assert.equal(deals.openFromChat({ corporationID: 51 }, 777).success, false, "already partners");
});

test("an order is flown by the seller's hauler, handed over, paid for and raises the standing", { skip: !ready }, async () => {
  const { deals, world } = dealWorld();
  const deal = deals.open(7, 50).deal;
  const order = deals.placeOrder(deal.id, 7, "Tritanium", 1000);
  assert.equal(order.success, true);
  assert.equal(order.order.unitPrice, 11.5);
  assert.equal(deals.placeOrder(deal.id, 7, "Unobtainium", 5).success, false);
  assert.equal(deals.planDelivery({ characterID: 71, corporationID: 7 }, { balance: 1e9 }), null, "the buyer's own pilots do not fly it");
  const hauler = { characterID: 501, corporationID: 50 };
  const plan = deals.planDelivery(hauler, { balance: 1e9 });
  assert.equal(plan.hubStationID, 61000007, "the buyer's headquarters");
  assert.deepEqual(plan.items, [{ typeID: 34, quantity: 1000, referencePrice: 10 }]);
  assert.equal(plan.deal.orderID, order.order.id);
  assert.equal(deals.planDelivery({ characterID: 502, corporationID: 50 }, { balance: 1e9 }), null, "one hauler an order");
  const tools = kit();
  await deals.deliver({ operationID: "OP1", hubStationID: 61000007, deal: plan.deal }, hauler, tools);
  assert.deepEqual(world.moved, [{ itemID: 1, owner: 7, locationID: 61000007, flagID: 62 }]);
  assert.deepEqual(world.paid, [[501, 4600]]);
  assert.equal(world.wallets[7], 5e8 - 4600);
  assert.ok(deals.standingOf(7, 50) >= 2);
  const view = deals.describe(7).deals[0];
  assert.equal(view.orders[0].delivered, 400);
  assert.equal(view.orders[0].status, "open", "600 still to come");
  const mail = world.mails.at(-1);
  assert.match(mail.title, /Trade deal delivery from Corp 50/);
  assert.match(mail.text, /showinfo:34/);
  assert.match(mail.text, /showinfo:2\/\/50/);
});

test("deals run themselves: a bot corporation orders what its industry needs, and automation can be switched off", { skip: !ready }, async () => {
  const { deals, world } = dealWorld();
  const deal = deals.open(7, 50).deal;
  await deals.pass(world.now);
  const orders = deals.describe(50).deals[0].orders;
  assert.equal(orders.length, 1);
  assert.equal(orders[0].buyer, 50);
  assert.equal(orders[0].by, "auto");
  assert.equal(deals.setAuto(deal.id, 50, false).success, true);
  deals.cancelOrder(deal.id, 50, orders[0].id);
  await deals.pass(world.now + 3_600_000);
  assert.equal(deals.describe(50).deals[0].orders.filter((order) => order.status === "open").length, 0);
});

test("at high standing a bot corporation applies to its partner's alliance, and a player partner is told", { skip: !ready }, () => {
  const { deals, world } = dealWorld();
  const deal = deals.open(7, 50).deal;
  deals._testing.addStanding(7, 50, 59);
  assert.equal(deals._testing.allianceStep(deal), null, "not yet");
  deals._testing.addStanding(7, 50, 5);
  assert.equal(deals._testing.allianceStep(deal), "offered", "nobody has an alliance: the player is asked to found one");
  assert.match(world.mails.at(-1).title, /would join an alliance with you/);
  world.alliance[7] = 99000001;
  assert.equal(deals._testing.allianceStep(deal), null, "asked only every few days");
  world.now += 4 * 86_400_000;
  assert.equal(deals._testing.allianceStep(deal), "applied");
  assert.deepEqual(world.applications, [[99000001, 500]], "the bot corporation's CEO applies to the player's alliance");
  assert.match(world.mails.at(-1).title, /Corp 50 has applied to join Alliance 99000001/);
  assert.match(world.mails.at(-1).text, /showinfo:16159\/\/99000001/);
});

test("the daily report to a corporation's leaders covers deals, security, standing and the brain's talking point", { skip: !ready }, async () => {
  const { deals, world } = dealWorld();
  const deal = deals.open(7, 50).deal;
  deals.placeOrder(deal.id, 7, 34, 500);
  world.mails.length = 0;
  await deals.brief(7);
  const mail = world.mails[0];
  assert.equal(mail.title, "Corp 7: daily report");
  for (const heading of ["Trade deals", "Security", "Standing with other corporations", "From the bridge"]) assert.match(mail.text, new RegExp(heading));
  assert.match(mail.text, /We ordered 500 x <a href=\\"showinfo:34\\">/);
  assert.match(mail.text, /Keep the haulers moving\./);
  assert.equal(await deals.brief(50), null, "a bot corporation with no human leader gets none");
});

test("mail uses the game's formatting: showinfo links and line breaks", { skip: !ready }, () => {
  const mail = fresh("playerBotCorpMailRuntime.js");
  mail._testing.deps.corporations = () => ({ getCorporationRecord: () => ({ corporationName: "Aperture <Science>" }) });
  mail._testing.deps.registry = () => ({ resolveItemByTypeID: () => ({ name: "Tritanium" }) });
  assert.equal(mail.corporationLink(98000001), '<a href="showinfo:2//98000001">Aperture Science</a>');
  assert.equal(mail.corporationLink(98000001, "chat"), "<url=showinfo:2//98000001>Aperture Science</url>");
  assert.equal(mail.typeLink(34), '<a href="showinfo:34">Tritanium</a>');
  assert.equal(mail.body([{ heading: "Deals", lines: ["one", "two"] }, { heading: "Empty", lines: [] }, { lines: ["three"] }]), "<b>Deals</b><br>one<br>two<br><br>three");
});

test("hiring pauses the director and travel; deals reach trade runs, escorts, raids and rival wars", { skip: !ready }, () => {
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  assert.match(read("playerBotDirectorRuntime.js"), /playerBotHiringRuntime"\)\.isSeeding\(\)\) return true;/);
  assert.match(read("playerBotAutonomyRuntime.js"), /isOn\(\)\) \{\s+await scheduleNavigationTask\(taskID, Date\.now\(\) \+ 20_000\);/);
  assert.match(read("playerBotDirectorRuntime.js"), /playerBotTradeDealsRuntime"\)\.planDelivery\(bot, \{ balance \}\)/);
  assert.match(read("playerBotTradeRunRuntime.js"), /operation\.stage === "list" && operation\.deal\) \{[\s\S]{0,160}\.deliver\(operation, bot, kit\)/);
  assert.match(read("playerBotOperationRuntime.js"), /\.\.\.\(run\.deal \? \{ deal: \{ \.\.\.run\.deal \} \} : \{\}\)/);
  assert.match(read("playerBotFleetCommandRuntime.js"), /\(!isSuperHauler\(commanderID\) && !operation\.deal\)/);
  assert.match(read("playerBotGangRuntime.js"), /isPartner\(corporationID, other\)\) continue;/);
  assert.match(read("playerBotGrievanceRuntime.js"), /isPartner\(corporationID, target\)\) target = 0;/);
  assert.match(read("playerBotHqStewardRuntime.js"), /playerBotMoonMiningRuntime"\)\.tend\(target, now\)/);
});

test("override: pilots come back a few at a time after it is switched off", () => {
  const override = require(path.join(process.env.EVEJS_ROOT, "server/src/services/playerbots/playerBotOverrideRuntime"));
  const saved = {};
  override._testing.setRepo({ ensureTable() {}, read: () => ({ success: true, data: saved.value }), write: (_t, _p, value) => { saved.value = value; } });
  override.set(true);
  assert.equal(override.holdMs(140000001), 20_000);
  override.set(false);
  const at = override.status().at;
  const ids = Array.from({ length: 1000 }, (_, i) => 140000001 + i);
  const free = (ms) => ids.filter((id) => override.holdMs(id, at + ms) === 0).length;
  assert.ok(free(1_000) < 60);
  assert.ok(free(300_000) > 350 && free(300_000) < 650);
  assert.equal(free(600_000), 1000);
  override._testing.reset();
});
