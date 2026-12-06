"use strict";

// What players like to be called, corporation brain guides, tighter
// name-calling, and a bot that stays quiet rather than answering with a
// stock line that ignores what the player said.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const root = "../integration/server/server/src/services/playerbots/";
const names = require(`${root}playerBotPlayerNamesRuntime`);
const voices = require(`${root}playerBotCorpVoiceRuntime`);
const chatFilter = require(`${root}playerBotChatFilterRuntime`);
const chat = require(`${root}playerBotChatRuntime`);
const bridge = require(`${root}playerBotBrainBridge`);
const corpCommands = require(`${root}playerBotCorpCommands`);
const shipStyles = require(`${root}playerBotCorpShipStylesRuntime`);

function memoryRepo() {
  const rows = {};
  return () => ({ ensureTable() {}, read: (table, key) => ({ success: true, data: rows[key] }), write: (table, key, value) => { rows[key] = JSON.parse(JSON.stringify(value)); return { success: true }; } });
}

test("the slur filter is the brain add-on's own, found next to the server; without it nothing passes", () => {
  chatFilter._testing.reset();
  assert.equal(chatFilter.available(), true);
  assert.equal(chatFilter.allowed("Luna"), true);
  chatFilter._testing.set(null);
  assert.equal(chatFilter.allowed("Luna"), false, "fails closed");
  chatFilter._testing.reset();
});

test("players are called what they ask for, from local, corp chat or a private message", () => {
  names._testing.deps.repo = memoryRepo();
  names._testing.reset();
  assert.deepEqual(names.detect("call me Luna please"), { name: "Luna" });
  assert.deepEqual(names.detect("you can call me My Queen, thanks"), { name: "My Queen" });
  assert.deepEqual(names.detect("i go by Bjorn"), { name: "Bjorn" });
  assert.equal(names.detect("call me later"), null);
  assert.equal(names.detect("CALL ME MAYBE"), null);
  assert.equal(names.detect("my name is not important"), null);
  assert.equal(names.detect("call me www.example.com"), null);
  assert.deepEqual(names.detect("don't call me that"), { reset: true });
  assert.deepEqual(names.noteMessage(9001, "hey, call me Luna"), { changed: true, name: "Luna" });
  assert.deepEqual(names.noteMessage(9001, "call me Luna"), { changed: false, name: "Luna" });
  assert.equal(names.nameFor(9001, "Real Name"), "Luna");
  names._testing.reset();
  assert.equal(names.preferredName(9001), "Luna", "saved in the playerBots table");
  assert.deepEqual(names.noteMessage(9001, "call me by my name"), { changed: true, name: "" });
  assert.equal(names.nameFor(9001, "Real Name"), "Real Name");
});

test("a name the slur filter blocks is never used", () => {
  names._testing.deps.repo = memoryRepo();
  names._testing.reset();
  const filter = names._testing.deps.filter;
  names._testing.deps.filter = () => ({ allowed: () => false });
  try {
    assert.equal(names.noteMessage(9002, "call me Whatever"), null);
    assert.equal(names.preferredName(9002), "");
  } finally { names._testing.deps.filter = filter; }
});

test("bot lines use the name a player asked for", () => {
  names._testing.deps.repo = memoryRepo();
  names._testing.reset();
  names.noteMessage(7001, "call me Luna");
  const d = chat._testing.deps;
  const saved = { characters: d.characters, corporations: d.corporations, worldData: d.worldData };
  d.characters = () => ({ getCharacterRecord: (id) => (id === 7001 ? { characterName: "Ubermidas" } : { corporationID: 5 }) });
  d.corporations = () => ({ getCorporationRecord: () => ({ tickerName: "ABC" }) });
  d.worldData = () => ({ getSolarSystemByID: () => ({ solarSystemName: "Rens" }) });
  try {
    const values = chat._testing.context({ characterID: 1, characterName: "Bot" }, { attackerCharacterID: 7001 });
    assert.equal(values.attacker, "Luna");
    assert.equal(values.preferredName, "Luna");
    assert.equal(chat._testing.canned("mention", values, 0).includes("Luna"), true);
  } finally { Object.assign(d, saved); }
});

test("a bot chiming in on local stays quiet when the brain has no answer; called by name it still answers", async () => {
  const d = chat._testing.deps;
  const saved = { brain: d.brain, space: d.space, chatHub: d.chatHub, xmpp: d.xmpp, channelRules: d.channelRules };
  const spoken = [];
  d.brain = () => ({ paused: () => false, requestLine: async () => null });
  d.space = () => ({ getActorSession: () => ({ characterID: 1 }) });
  d.chatHub = () => ({ joinLocalChannel() {}, broadcastLocalMessage: (session, text) => spoken.push(text) });
  d.xmpp = () => ({ broadcastPlayerBotLocalMessage: () => 1 });
  d.channelRules = () => ({ getLocalChatRoomNameForSession: () => "local_1" });
  try {
    chat._testing.said.clear();
    assert.equal(await chat.say({ characterID: 41, characterName: "A" }, "reply", { attacker: "Luna" }), null);
    assert.equal(spoken.length, 0);
    const line = await chat.say({ characterID: 42, characterName: "B" }, "mention", { attacker: "Luna" });
    assert.ok(line && line.includes("Luna"), line);
    assert.equal(spoken.length, 1);
  } finally { Object.assign(d, saved); }
});

test("a corporation's guide is checked, saved, sent to the brain, and its lessons come back", () => {
  voices._testing.deps.repo = memoryRepo();
  voices._testing.reset();
  const sent = [];
  voices._testing.deps.bridge = () => ({ noteEvent: (type, payload) => { sent.push([type, payload]); return true; } });
  assert.equal(voices.setVoice(98000010, "").success, false);
  assert.equal(voices.setVoice(98000010, "x".repeat(voices.MAX_VOICE + 1)).success, false);
  const saved = voices.setVoice(98000010, "We are polite to strangers.\nCall for help at the first shot.");
  assert.equal(saved.success, true, saved.message);
  assert.deepEqual(sent.at(-1), ["corp-voice", { corporationID: 98000010, voice: "We are polite to strangers.\nCall for help at the first shot." }]);
  assert.deepEqual(Object.keys(voices.voicesFor([98000010, 98000011])), ["98000010"]);
  const filter = voices._testing.deps.filter;
  voices._testing.deps.filter = () => ({ available: () => true, allowed: () => false });
  try { assert.equal(voices.setVoice(98000010, "blocked words").success, false); } finally { voices._testing.deps.filter = filter; }
  voices.noteLessons([{ corporationID: 98000010, lessons: ["Leave when outnumbered."], revisedAt: 5 }]);
  assert.deepEqual(voices.describe(98000010), { voice: "We are polite to strangers.\nCall for help at the first shot.", lessons: ["Leave when outnumbered."], revisedAt: 5 });
  assert.equal(voices.forgetLessons(98000010).success, true);
  assert.deepEqual(sent.at(-1), ["corp-guide-forget", { corporationID: 98000010 }]);
  assert.deepEqual(voices.describe(98000010).lessons, []);
  assert.equal(voices.clearVoice(98000010).success, true);
  assert.equal(voices.voiceFor(98000010), "");
});

test("calling a bot by name: the full name, or a first or last name used as an address", () => {
  const local = bridge._testing.state;
  assert.ok(local, "bridge state");
  const { namesBot } = bridge._testing;
  const fold = (value) => String(value || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
  const iron = { characterName: "Iron Sun" };
  const kaelith = { characterName: "Kaelith Varr" };
  const said = (text, bot) => namesBot(bot, fold(text), fold);
  assert.equal(said("the iron price is high", iron), false, "a common word in a sentence");
  assert.equal(said("Iron Sun o7", iron), true);
  assert.equal(said("hey sun", iron), true);
  assert.equal(said("iron, are you there?", iron), true);
  assert.equal(said("kaelith is a weird name", kaelith), true, "a rare 5+ letter name anywhere");
  assert.equal(said("varr how are you", kaelith), true);
  assert.equal(said("fly safe", kaelith), false);
});

test("/bots corp ships and voice: CEO or staff change them; members may look", () => {
  shipStyles._testing.deps.repo = memoryRepo();
  shipStyles._testing.reset();
  voices._testing.deps.repo = memoryRepo();
  voices._testing.reset();
  voices._testing.deps.bridge = () => ({ noteEvent: () => true });
  const replies = [];
  corpCommands.configure({
    replies: () => ({ handledResult: (chatHub, session, options, message) => { replies.push(message); return { handled: true, message }; } }),
    corporations: () => ({ getCorporationRecord: () => ({ ceoID: 500 }) }),
    hasStaffRole: () => false,
  });
  try {
    const ceo = { characterID: 500, corporationID: 98000020 };
    const member = { characterID: 501, corporationID: 98000020 };
    corpCommands.handle(member, "ships set security concord", null, {});
    assert.match(replies.at(-1), /Only the CEO or staff/);
    corpCommands.handle(ceo, "ships set security concord", null, {});
    assert.match(replies.at(-1), /Security pilots now fly CONCORD ships/);
    corpCommands.handle(member, "ships", null, {});
    assert.match(replies.at(-1), /Security: CONCORD ships/);
    corpCommands.handle(ceo, "ships {98000020} set combat caldari missiles", null, {});
    assert.match(replies.at(-1), /Combat pilots now fly Caldari ships with missiles/);
    corpCommands.handle(ceo, "voice set Be polite, call for help at the first shot.", null, {});
    assert.match(replies.at(-1), /Guide saved/);
    assert.equal(voices.voiceFor(98000020), "Be polite, call for help at the first shot.");
    corpCommands.handle(member, "voice", null, {});
    assert.match(replies.at(-1), /Be polite, call for help/);
    corpCommands.handle({ characterID: 9, corporationID: 98000099 }, "voice 98000020 clear", null, {});
    assert.match(replies.at(-1), /only change your own corporation/);
    const result = corpCommands.runCorporationCommand(98000020, "ships-clear", { job: "security" });
    assert.equal(result.success, true);
    assert.deepEqual(shipStyles.stylesFor(98000020, "security"), ["caldari", "missiles"]);
  } finally { corpCommands.reset(); }
});

test("a late brain: the bot tells the player it is lagging, and the brain is noted late (brain-offline routine)", async () => {
  const d = chat._testing.deps;
  const saved = { brain: d.brain, space: d.space, chatHub: d.chatHub, xmpp: d.xmpp, channelRules: d.channelRules };
  const spoken = [];
  const late = [];
  d.brain = () => ({ paused: () => false, requestLine: async () => null, REPLY_KINDS: new Set(["reply", "mention", "pm"]),
    noteLate: (bot, kind) => late.push([bot.characterName, kind]), enabled: () => true, status: () => ({ online: true }) });
  d.space = () => ({ getActorSession: () => ({ characterID: 1 }) });
  d.chatHub = () => ({ joinLocalChannel() {}, broadcastLocalMessage: (session, text) => spoken.push(text) });
  d.xmpp = () => ({ broadcastPlayerBotLocalMessage: () => 1 });
  d.channelRules = () => ({ getLocalChatRoomNameForSession: () => "local_1" });
  try {
    chat._testing.said.clear();
    assert.equal(await chat.say({ characterID: 51, characterName: "A" }, "reply", { attacker: "Luna" }), null, "chatter it was not asked stays quiet");
    const line = await chat.say({ characterID: 52, characterName: "B" }, "mention", { attacker: "Luna" });
    assert.ok(chat.CANNED.late.includes(line), line);
    assert.deepEqual(late, [["B", "mention"]]);
  } finally { Object.assign(d, saved); }
});
