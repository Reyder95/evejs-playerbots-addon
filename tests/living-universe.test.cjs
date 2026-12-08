"use strict";

// The living universe (docs/living-universe.md): pilots with their own
// traits, loyalty and feelings; a story with news and events; social acts
// with real effects; and the brain's life loop that drives them.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const pb = (name) => require(path.join(root, name));

function memoryRepo() {
  const rows = {};
  return { ensureTable() {}, read: (table, key) => (key in rows ? { success: true, data: rows[key] } : { success: false }), write: (table, key, data) => { rows[key] = data; return { success: true }; }, rows };
}

test("traits are born from the pilot, drift with events, and losses never become a caution loop", () => {
  const life = pb("playerBotLifeRuntime.js");
  const d = life._testing.deps;
  d.repo = () => memoryRepo();
  let now = 1_800_000_000_000;
  d.now = () => now;
  life._testing.reset();
  const a = life.traits(140000001);
  assert.deepEqual(life.traits(140000001), a, "the same pilot, the same nature");
  assert.notDeepEqual(life.traits(140000002), a, "another pilot, another nature");
  for (const key of life.TRAITS) assert.ok(a[key] >= 0 && a[key] <= 1);
  for (let i = 0; i < 40; i += 1) life.onLoss(140000001);
  const after = life.traits(140000001);
  assert.ok(after.risk >= 0.2, "risk has a floor");
  assert.ok(after.cunning > a.cunning || after.risk < a.risk, "losses change the pilot");
  // Risk recovers toward the pilot's nature by itself.
  const low = life.traits(140000001).risk;
  now += 20 * 86_400_000;
  assert.ok(life.traits(140000001).risk > low || low >= a.risk, "time heals");
});

test("relations: big things stay, small ones fade; friends and enemies", () => {
  const life = pb("playerBotLifeRuntime.js");
  const d = life._testing.deps;
  d.repo = () => memoryRepo();
  let now = 1_800_000_000_000;
  d.now = () => now;
  d.characters = () => ({ getCharacterRecord: () => ({ corporationID: 0 }) });
  life._testing.reset();
  life.relate(1, 900, 0.1);
  life.relate(2, 900, -0.6, true);
  life.relate(3, 900, 0.7, true);
  now += 10 * 86_400_000;
  assert.equal(Math.round(life.regard(1, 900) * 100) / 100, 0, "small talk fades");
  assert.equal(life.regard(2, 900), -0.6, "a big wrong is remembered");
  assert.equal(life.isEnemy(2, 900), true);
  assert.equal(life.isFriend(3, 900), true);
});

test("loyalty: 0.95 in a player's corporation, none corp-less, mixed in a bot corporation", () => {
  const life = pb("playerBotLifeRuntime.js");
  const d = life._testing.deps;
  life._testing.reset();
  d.characters = () => ({ getCharacterRecord: (id) => ({ corporationID: { 1: 98000001, 2: 1000044, 3: 98000003 }[id] }) });
  d.corporations = () => ({ isNpcCorporationID: (id) => id < 2_000_000, getCharacterIDsInCorporation: () => new Array(20).fill(1) });
  d.styles = () => ({ isBotCorporation: (id) => id === 98000003 });
  d.corpWallet = () => ({ getCorporationWalletBalance: () => 1e9 });
  d.economy = () => ({ corpTotals: () => ({ lost: 1, kills: 9 }) });
  assert.equal(life.loyalty({ characterID: 1 }), 0.95);
  assert.equal(life.loyalty({ characterID: 2 }), 0);
  const botCorp = life.loyalty({ characterID: 3 });
  assert.ok(botCorp > 0.3 && botCorp < 1, `bot corp loyalty ${botCorp}`);
});

test("the brain's life commands: mood, traits, feelings; quitting needs low loyalty; careers are rare", async () => {
  const life = pb("playerBotLifeRuntime.js");
  const d = life._testing.deps;
  d.repo = () => memoryRepo();
  life._testing.reset();
  const bot = { characterID: 140000010, characterName: "Ava", specialty: "mining", corporationID: 98000003 };
  d.bots = () => ({ getBotByCharacterID: () => bot, setBotSpecialty: () => ({ success: true }), createBotSession: () => ({}) });
  d.characters = () => ({ getCharacterRecord: () => ({ corporationID: 98000003 }) });
  d.corporations = () => ({ isNpcCorporationID: () => false, getCharacterIDsInCorporation: () => new Array(40).fill(1), getCorporationRecord: () => ({ ceoID: 1 }) });
  d.styles = () => ({ isBotCorporation: () => true });
  d.corpWallet = () => ({ getCorporationWalletBalance: () => 1e11 });
  d.economy = () => ({ corpTotals: () => ({ lost: 0, kills: 20 }) });
  d.story = () => ({ record() {} });
  await life.applyLife({ characterID: bot.characterID, mood: "restless", thought: "Belts are thin.", traits: { greed: 0.05, risk: 0.9 }, feelings: [{ playerID: 900, score: 0.8, big: true }] });
  assert.equal(life.moodOf(bot.characterID).mood, "restless");
  assert.ok(life.regard(bot.characterID, 900) >= 0.79);
  const quit = await life.applyLife({ characterID: bot.characterID, intent: { kind: "quit" } });
  assert.equal(quit.success, false, "a thriving corporation keeps its pilots");
  const first = await life.applyLife({ characterID: bot.characterID, intent: { kind: "career", specialty: "trade" } });
  assert.equal(first.success, true);
  const second = await life.changeCareer({ ...bot, specialty: "trade" }, "security");
  assert.equal(second.success, false, "once a month at most");
});

test("the story log feeds news, mail to the players involved, and the brain", () => {
  const story = pb("playerBotStoryRuntime.js");
  const d = story._testing.deps;
  d.repo = () => memoryRepo();
  story._testing.reset();
  const mails = [];
  const notes = [];
  const said = [];
  d.bots = () => ({ getBotByCharacterID: (id) => (id === 7 ? { characterID: 7, characterName: "Desk", specialty: "trade" } : null), listBots: () => [{ characterID: 7, characterName: "Desk", specialty: "trade" }] });
  d.mail = () => ({ send: (payload) => { mails.push(payload); return { success: true }; } });
  d.brain = () => ({ noteEvent: (type, payload) => notes.push({ type, payload }) });
  d.chatRuntime = () => ({ findDiscoverablePlayerChannelsByDisplayName: () => [], createPlayerChannel: () => ({ roomName: "player_42" }) });
  d.chat = () => ({ speak: (bot, text, options) => said.push({ text, room: options.room }) });
  d.space = () => ({ getActorSession: () => ({}) });
  const entry = story.record({ kind: "kill", text: "A Titan died.", characterIDs: [7, 90000123], importance: 3 });
  assert.equal(entry.id, 1);
  assert.deepEqual(mails[0].toCharacterIDs, [90000123], "only players are mailed");
  assert.equal(notes[0].type, "story");
  story.noteHeadline(1, "Titan falls in a blaze of glory");
  story.publishNews(Date.now() + 1);
  // Read as a news report: the desk's opener, then the brain's report.
  assert.equal(said[0].room, "player_42");
  assert.match(said[0].text, /^(This is )?Galactic News.*Titan falls in a blaze of glory$/);
  assert.equal(story.recent(5)[0].text, "A Titan died.");
});

test("market shocks change what traders stock; coalitions spread wars", () => {
  const story = pb("playerBotStoryRuntime.js");
  const d = story._testing.deps;
  d.repo = () => memoryRepo();
  story._testing.reset();
  d.brain = () => ({ noteEvent() {} });
  d.mail = () => ({ send() {} });
  d.styles = () => ({ isBotCorporation: () => true });
  d.corporations = () => ({ getCorporationRecord: (id) => ({ corporationName: `Corp ${id}` }) });
  const shock = story._testing.startShock(Date.now());
  assert.equal(story.demandFactor(shock.typeID), shock.kind === "shortage" ? 2 : 0.4);
  assert.equal(story.demandFactor(999999), 1);
  story._testing.joinCoalition(1, [2, 3], "Pact");
  assert.deepEqual(story.coalitionOf(3).members.sort(), [1, 2, 3]);
  const wars = [];
  d.grievance = () => ({ hostilesOf: (id) => (id === 1 ? [50] : []), markRivalWar: (a, b) => { wars.push([a, b]); return true; } });
  story._testing.spreadWars();
  assert.deepEqual(wars.sort(), [[2, 50], [3, 50]]);
});

test("social: ads only when backed; a player's recruitment ad brings a trickle; commands follow relations", () => {
  const social = pb("playerBotSocialRuntime.js");
  const d = social._testing.deps;
  social._testing.reset();
  const lines = [];
  d.chat = () => ({ _testing: { said: new Map() }, say: (bot, kind, values) => { lines.push(values.text); return Promise.resolve(); } });
  d.economy = () => ({ listOpenOrdersForOwner: () => [] });
  d.industry = () => ({ brainView: () => ({ needs: [] }) });
  d.characters = () => ({ getCharacterRecord: (id) => ({ corporationID: id === 900 ? 98000900 : 1000044, solarSystemID: 30000142, characterName: "Pat" }) });
  d.life = () => ({ corporationKind: (id) => (id === 98000900 ? "player" : "npc"), regard: () => 0.6, traits: () => ({ social: 1 }), loyalty: () => 0, relate() {}, shift() {} });
  const bot = { characterID: 5, characterName: "Ava", corporationID: 1000044 };
  assert.equal(social.act(bot, { kind: "ad", ad: "wts", text: "WTS stuff" }).then ? true : true, true);
  return social.act(bot, { kind: "ad", ad: "wts", text: "WTS stuff" }).then((result) => {
    assert.equal(result.success, false, "nothing to sell, no ad");
    const roster = [{ characterID: 5, characterName: "Ava" }, { characterID: 6, characterName: "Bo" }, { characterID: 8, characterName: "Cy" }];
    d.bots = () => ({ getBotByCharacterID: (id) => roster.find((b) => b.characterID === id) || null, listBots: () => roster, acceptBotCorporationInvitation: () => ({ success: true }) });
    d.sessions = () => ({ findSessionByCharacterID: () => ({ characterID: 900 }) });
    d.corpRegistry = () => ({ canManageRecruitment: () => true });
    d.story = () => ({ record() {} });
    const out = social.onPlayerChat({ authorCharacterID: 900, message: "Corp recruiting, x up for our corp", systemID: 30000142 });
    assert.ok(out.joined >= 1 && out.joined <= 2, `a trickle: ${out && out.joined}`);
    assert.equal(social.onPlayerChat({ authorCharacterID: 900, message: "recruiting again", systemID: 30000142 }), null, "one ad an hour counts");
    // Commands and relations.
    d.life = () => ({ regard: (b) => (b.characterID === 1 ? 0.8 : b.characterID === 2 ? -0.8 : 0), shift() {} });
    assert.deepEqual(social.mayCommand({ characterID: 1 }, 900, { sameCorpOrAlliance: false }), { allowed: true, grudging: false }, "a friend from outside obeys");
    assert.equal(social.mayCommand({ characterID: 2 }, 900, { sameCorpOrAlliance: false }).allowed, false, "an enemy refuses");
    assert.deepEqual(social.mayCommand({ characterID: 2 }, 900, { sameCorpOrAlliance: true }), { allowed: true, grudging: true }, "a corp-mate obeys, resenting it");
    assert.equal(social.mayCommand({ characterID: 3 }, 900, { sameCorpOrAlliance: false }).allowed, false, "a stranger does not");
  });
});

test("a pilot never leaves a player's corporation for another player", () => {
  const social = pb("playerBotSocialRuntime.js");
  const d = social._testing.deps;
  d.characters = () => ({ getCharacterRecord: (id) => ({ corporationID: id === 900 ? 98000900 : 98000800 }) });
  d.life = () => ({ corporationKind: () => "player" });
  const result = social.joinPlayerCorp({ characterID: 5 }, 900);
  assert.equal(result.success, false);
});

test("the brain's life loop: checks the model's answers before anything reaches the game", async () => {
  const { createLife } = require(path.join(__dirname, "../addons/playerbots/brain/life.js"));
  const state = { pending: [], recentDecisions: [] };
  const logs = [];
  const answer = { pilots: [
    { id: 1, mood: "angry", thought: "They will pay.", traits: { risk: 0.5 }, feelings: [{ playerID: 9, score: -0.9, big: true }, { playerID: 77, score: 1 }], intent: { kind: "grudge", playerID: 9, text: "You're done." } },
    { id: 2, mood: "fine", intent: { kind: "say", text: "o7" } },
    { id: 3, intent: { kind: "career", specialty: "astronaut" } },
  ] };
  const life = createLife({
    askJSON: async () => answer, chatIdle: async () => {}, memory: { corpGuide: () => ({ log: [] }), corpLog: (id, text) => logs.push(text) },
    prompts: { lifePrompt: () => "p", newsPrompt: () => "n" }, filter: { allowed: () => true }, clean: (t) => String(t || "").trim(), state,
    remember: (list, entry) => list.push(entry), isPaused: () => false,
  });
  await life.run({ lives: [
    { characterID: 1, name: "A", corporationID: 5, heard: false, feelings: [{ playerID: 9, score: -0.4 }] },
    { characterID: 2, name: "B", corporationID: 5, heard: false, feelings: [] },
    { characterID: 3, name: "C", corporationID: 5, heard: true, feelings: [] },
  ] });
  const [a, b, c] = state.pending;
  assert.equal(a.traits.risk, 0.05, "trait shifts are small");
  assert.deepEqual(a.feelings, [{ playerID: 9, score: -0.9, big: true }], "only players it knows");
  assert.equal(a.intent.kind, "grudge");
  assert.equal(b.intent, undefined, "nobody can hear: nothing said");
  assert.equal(c.intent, undefined, "no such career");
  assert.equal(life.stats.lives, 3);
});

test("the brain never pauses for gemma4 any more", () => {
  const brain = require(path.join(__dirname, "../addons/playerbots/brain/index.js"));
  const settings = brain.settings.normalizeSettings({ pauseWhenLoaded: "gemma4" }, brain.settings.defaults());
  assert.equal(settings.pauseWhenLoaded, "");
});

test("news: a six-hourly kill report without ISK, no two stories of a kind in a row, ISK stories left out", () => {
  const story = pb("playerBotStoryRuntime.js");
  const d = story._testing.deps;
  d.repo = () => memoryRepo();
  story._testing.reset();
  const said = [];
  d.bots = () => ({ getBotByCharacterID: () => null, listBots: () => [{ characterID: 7, characterName: "Desk", specialty: "trade" }] });
  d.mail = () => ({ send() {} });
  d.brain = () => ({ noteEvent() {} });
  d.chatRuntime = () => ({ findDiscoverablePlayerChannelsByDisplayName: () => [{ roomName: "player_42" }] });
  d.chat = () => ({ speak: (bot, text) => said.push(text) });
  d.space = () => ({ getActorSession: () => ({}) });
  d.corporations = () => ({ getCorporationRecord: (id) => ({ corporationName: `Corp ${id}` }) });
  d.worldData = () => ({ getSolarSystemByID: () => ({ solarSystemName: "Jita" }) });
  let now = 1_800_000_000_000;
  d.now = () => now;
  story.killReport(now); // starts the six-hour window
  now += 1_000;
  for (let i = 0; i < 5; i += 1) story.noteKill({ victimCharacterID: 1, killerCharacterID: 2, shipTypeID: 0 });
  now += 6 * 60 * 60_000 + 1;
  const report = story.killReport(now);
  assert.ok(report && /Kill report/.test(report.text) && /5 ships destroyed/.test(report.text), report && report.text);
  assert.doesNotMatch(report.text, /ISK/);
  story.record({ kind: "rich", text: "Somebody made a fortune.", importance: 3 });
  story.record({ kind: "war", text: "War one.", importance: 3 });
  story.record({ kind: "war", text: "War two.", importance: 3 });
  story.record({ kind: "market", text: "A shortage.", importance: 2 });
  const posted = [];
  for (let i = 0; i < 5; i += 1) { now += 5 * 60_000; const entry = story.publishNews(now); if (entry) posted.push(entry.kind); }
  assert.ok(!posted.includes("rich"), "ISK stories are not news");
  for (let i = 1; i < posted.length; i += 1) if (posted[i] === posted[i - 1]) assert.fail(`same kind twice: ${posted}`);
  assert.equal(posted.length, 4, posted.join(","));
});

test("an absorbed corporation is fully wound up: pilots, every wallet, hangars, structures, then the game's liquidation", async () => {
  const story = pb("playerBotStoryRuntime.js");
  const d = story._testing.deps;
  d.repo = () => memoryRepo();
  story._testing.reset();
  d.brain = () => ({ noteEvent() {} });
  d.mail = () => ({ send() {} });
  d.styles = () => ({ isBotCorporation: () => true });
  d.logger = () => ({ info() {}, warn() {} });
  const corps = { 10: { corporationName: "Old", ceoID: 1, stationID: 60003760 }, 20: { corporationName: "Big", ceoID: 5, allianceID: 99 } };
  const members = { 10: [1, 2], 20: [5, 6, 7, 8] };
  d.corporations = () => ({
    getCorporationRecord: (id) => corps[id] || null,
    getCharacterIDsInCorporation: (id) => members[id] || [],
    getAllianceCorporationIDs: () => [],
  });
  d.grievance = () => ({ hostilesOf: () => [] });
  story._testing.joinCoalition(10, [20], "Pact");
  const wallets = { "10:1000": 1e6, "10:1003": 2e6, "20:1000": 1e9 };
  d.corpWallet = () => ({
    getCorporationWalletBalance: (id, div = 1000) => wallets[`${id}:${div}`] || 0,
    adjustCorporationWalletDivisionBalance: (id, div, delta) => { wallets[`${id}:${div}`] = (wallets[`${id}:${div}`] || 0) + delta; return { success: true }; },
  });
  const roster = [1, 2, 5].map((characterID) => ({ characterID, characterName: `P${characterID}` }));
  const joined = [];
  d.bots = () => ({
    getBotByCharacterID: (id) => roster.find((b) => b.characterID === id) || null,
    createBotSession: (bot) => ({ characterID: bot.characterID }),
    acceptBotCorporationInvitation: (reg, session, bot, to) => {
      members[10] = members[10].filter((id) => id !== bot.characterID); members[to].push(bot.characterID); joined.push(bot.characterID); return { success: true };
    },
  });
  let resigned = null;
  d.registry = () => ({ Handle_ResignFromCEO: (args, session) => {
    resigned = { args, by: session.characterID };
    corps[10].deleted = 1; members[10] = [];
    return Promise.resolve(null);
  } });
  d.corpRuntime = () => ({ getCorporationOffices: (id) => (id === 10 ? [{ stationID: 60003760, officeID: 700 }, { stationID: 60008494, officeID: 701 }] : [{ stationID: 60003760, officeID: 800 }]) });
  const stacks = { "700": [{ itemID: 1, flagID: 116 }], "701": [{ itemID: 2, flagID: 115 }], "60003760:62": [{ itemID: 3, flagID: 62 }] };
  const transfers = [];
  d.itemStore = () => ({
    listContainerItems: (owner, loc, flag) => (owner === 10 ? stacks[flag === null ? String(loc) : `${loc}:${flag}`] || [] : []),
    transferItemToOwnerLocationIdempotent: (itemID, owner, loc, flag) => { transfers.push([itemID, owner, loc, flag]); return { success: true }; },
  });
  const structureMoves = [];
  d.structures = () => ({
    listOwnedStructures: (id) => (id === 10 ? [{ structureID: 1035000000001, ownerCorpID: 10 }] : []),
    updateStructureRecord: (sid, fn) => { structureMoves.push(fn({ structureID: sid, ownerCorpID: 10, ownerID: 10, allianceID: null })); return { success: true }; },
  });
  const out = story._testing.absorb(10);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(out.into, 20);
  assert.equal(out.closed, true);
  assert.deepEqual(resigned, { args: [], by: 1 }, "the old CEO resigns alone: the game liquidates the corporation");
  assert.deepEqual(joined.sort(), [1, 2], "every pilot, the old CEO last, ends up in the absorber");
  assert.equal(wallets["10:1000"] + wallets["10:1003"], 0, "every wallet division is emptied");
  assert.equal(wallets["20:1000"], 1e9 + 3e6);
  assert.deepEqual(transfers.sort((a, b) => a[0] - b[0]), [
    [1, 20, 800, 116], // same station, the absorber's office, same division
    [2, 20, 60008494, 62], // no office there: the absorber's deliveries
    [3, 20, 60003760, 62],
  ]);
  assert.deepEqual(structureMoves.map((s) => [s.ownerCorpID, s.ownerID, s.allianceID]), [[20, 20, 99]]);
  assert.equal(corps[10].deleted, 1);
});

test("an absorption whose hangars cannot move leaves the corporation open and tells no story", () => {
  const story = pb("playerBotStoryRuntime.js");
  const d = story._testing.deps;
  const items = d.itemStore;
  d.itemStore = () => ({ listContainerItems: (owner, loc, flag) => (owner === 10 && flag === null ? [{ itemID: 9, flagID: 115 }] : []), transferItemToOwnerLocationIdempotent: () => ({ success: false }) });
  const before = story._testing.stats.absorbed;
  d.corporations = () => ({ getCorporationRecord: (id) => ({ 10: { corporationName: "Old", ceoID: 1 }, 20: { corporationName: "Big", ceoID: 5 } }[id]), getCharacterIDsInCorporation: (id) => (id === 10 ? [1] : [5, 6, 7]), getAllianceCorporationIDs: () => [] });
  d.registry = () => ({ Handle_ResignFromCEO: () => { throw new Error("must not resign"); } });
  d.corpRuntime = () => ({ getCorporationOffices: (id) => (id === 10 ? [{ stationID: 1, officeID: 700 }] : []) });
  d.structures = () => ({ listOwnedStructures: () => [] });
  const out = story._testing.absorb(10);
  assert.equal(out, null);
  assert.equal(story._testing.stats.absorbed, before);
  d.itemStore = items;
});

test("absorbing is queued and moves pilots a few at a time, only with no player online, then closes the corporation", async () => {
  const story = pb("playerBotStoryRuntime.js");
  const d = story._testing.deps;
  const saved = { ...d };
  d.repo = () => memoryRepo();
  story._testing.reset();
  d.brain = () => ({ noteEvent() {} });
  d.mail = () => ({ send() {} });
  d.styles = () => ({ isBotCorporation: () => true });
  const warnings = [];
  d.logger = () => ({ info() {}, warn: (line) => warnings.push(line) });
  const corps = { 10: { corporationName: "Old", ceoID: 1 }, 20: { corporationName: "Big", ceoID: 5 } };
  const members = { 10: [1, 2, 3, 4], 20: [5, 6, 7] };
  d.corporations = () => ({ getCorporationRecord: (id) => corps[id] || null, getCharacterIDsInCorporation: (id) => members[id] || [], getAllianceCorporationIDs: () => [] });
  d.grievance = () => ({ hostilesOf: () => [] });
  d.corpWallet = () => ({ getCorporationWalletBalance: (id) => (id === 20 ? 1e9 : 0), adjustCorporationWalletDivisionBalance: () => ({ success: true }) });
  const roster = [1, 2, 3, 4, 5].map((characterID) => ({ characterID, characterName: `P${characterID}` }));
  const joined = [];
  d.bots = () => ({
    getBotByCharacterID: (id) => roster.find((b) => b.characterID === id) || null,
    createBotSession: (bot) => ({ characterID: bot.characterID }),
    acceptBotCorporationInvitation: (reg, session, bot, to) => {
      members[10] = members[10].filter((id) => id !== bot.characterID); members[to].push(bot.characterID); joined.push(bot.characterID); return { success: true };
    },
  });
  d.registry = () => ({ Handle_ResignFromCEO: () => { corps[10].deleted = 1; members[10] = []; return Promise.resolve(null); } });
  d.corpRuntime = () => ({ getCorporationOffices: () => [] });
  d.itemStore = () => ({ listContainerItems: () => [], transferItemToOwnerLocationIdempotent: () => ({ success: true }) });
  d.structures = () => ({ listOwnedStructures: () => [] });

  // A budget of 0 moves one pilot and leaves the rest for later.
  const step = story._testing.absorb(10, { into: 20, budgetMs: 0 });
  assert.deepEqual(step, { into: 20, moved: 1, closed: false, pending: true });
  assert.deepEqual(joined, [2]);

  // politics queues; nothing moves until a step runs in a quiet window.
  story._testing.absorbQueue().push({ fromID: 10, into: 20, at: 0, idle: 0 });
  let players = 1;
  d.sessions = () => ({ getSessions: () => Array.from({ length: players }, (_, i) => ({ characterID: 900 + i })) });
  d.lag = () => 0;
  d.uptimeMs = () => 60 * 60_000;
  let now = 1_800_000_000_000;
  assert.equal(story._testing.continueAbsorbing(now), null);
  assert.match(story._testing.stats.absorbWaiting, /1 player\(s\) online/);
  assert.deepEqual(joined, [2], "nobody moves while a player is online");
  players = 0;
  assert.equal(story._testing.continueAbsorbing(now + 1_000), null, "steps are spaced out");
  now += 20_000;
  const out = story._testing.continueAbsorbing(now);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(out.closed, true);
  assert.deepEqual(joined.sort(), [1, 2, 3, 4], "the rest move, the old CEO last");
  assert.equal(story._testing.absorbQueue().length, 0, "a finished absorption leaves the queue");
  assert.deepEqual(warnings, []);
  Object.assign(d, saved);
});

test("absorbing waits after a restart and drops an absorption whose absorber is gone", () => {
  const story = pb("playerBotStoryRuntime.js");
  const d = story._testing.deps;
  const saved = { ...d };
  d.repo = () => memoryRepo();
  story._testing.reset();
  d.styles = () => ({ isBotCorporation: () => true });
  const warnings = [];
  d.logger = () => ({ info() {}, warn: (line) => warnings.push(line) });
  d.sessions = () => ({ getSessions: () => [] });
  d.lag = () => 0;
  d.corporations = () => ({ getCorporationRecord: (id) => (id === 10 ? { ceoID: 1 } : id === 20 ? { deleted: 1 } : null), getCharacterIDsInCorporation: (id) => (id === 10 ? [1, 2] : []) });
  story._testing.absorbQueue().push({ fromID: 10, into: 20, at: 0, idle: 0 });
  d.uptimeMs = () => 60_000;
  assert.equal(story._testing.continueAbsorbing(1_000), null);
  assert.match(story._testing.stats.absorbWaiting, /still starting/);
  d.uptimeMs = () => 60 * 60_000;
  const out = story._testing.continueAbsorbing(1_000 + 20_000);
  assert.equal(out.dropped, true);
  assert.equal(story._testing.absorbQueue().length, 0);
  assert.match(warnings[0], /absorber is gone/);
  Object.assign(d, saved);
});

test("news reach: the daily mail goes to each player account's first character; bulletins only when the CEO opts in; Local mentions 5 to 40 minutes apart", () => {
  const story = pb("playerBotStoryRuntime.js");
  const d = story._testing.deps;
  d.repo = () => memoryRepo();
  story._testing.reset();
  d.logger = () => ({ info() {}, warn() {} });
  d.brain = () => ({ noteEvent() {} });
  d.styles = () => ({ isBotCorporation: (id) => id === 50 });
  const chars = {
    1: { accountId: 900, createDateTime: "133000000000000000" },
    2: { accountId: 900, createDateTime: "132000000000000000" }, // older: the account's first
    3: { accountId: 901, createDateTime: "133500000000000000" },
    4: { accountId: 902, createDateTime: "131000000000000000", deletedAt: "2026-01-01" },
    5: { accountId: 903, createDateTime: "130000000000000000" }, // a bot
  };
  d.characters = () => ({ listCharacterIDs: () => Object.keys(chars).map(Number), readSharedCharacterRecord: (id) => chars[id] || null });
  d.bots = () => ({ getBotByCharacterID: (id) => (id === 5 ? { characterID: 5 } : null), listBots: () => [], createBotSession: (bot) => ({ characterID: bot.characterID }) });
  assert.deepEqual(story._testing.digestReaders().sort(), [2, 3]);

  // Bulletins: nothing until the CEO opts in.
  const posted = [];
  d.registry = () => ({ Handle_AddBulletin: (args) => { posted.push(args[0]); return 77; } });
  d.bots = () => ({ getBotByCharacterID: () => null, listBots: () => [{ characterID: 8, corporationID: 98000001 }], getPlanningRoster: () => [{ characterID: 8, corporationID: 98000001 }], createBotSession: () => ({ characterID: 8 }) });
  story.record({ kind: "war", text: "A war.", importance: 3 });
  const players = [{ characterID: 2, corporationID: 98000001 }];
  assert.equal(story._testing.publishPlayerBulletins(Date.now(), players), 0, "off by default");
  assert.equal(story.setBulletins(50, true).success, false, "not for bot corporations");
  assert.equal(story.setBulletins(98000001, true).success, true);
  assert.equal(story.bulletinsOn(98000001), true);
  assert.equal(story._testing.publishPlayerBulletins(Date.now(), players), 1);
  assert.deepEqual(posted, ["Galactic News"]);
  story.setBulletins(98000001, false);
  assert.equal(story.bulletinsOn(98000001), false);
  const source = require("node:fs").readFileSync(path.join(root, "playerBotStoryRuntime.js"), "utf8");
  assert.match(source, /setting\("newsMentionMinMinutes", 5\)/);
  assert.match(source, /setting\("newsMentionMaxMinutes", 40\)/);
  assert.match(source, /all\.nextMentionAt = now \+ mentionWindow\(\)\.min \+ Math\.random\(\) \* \(mentionWindow\(\)\.max - mentionWindow\(\)\.min\)/);
});
