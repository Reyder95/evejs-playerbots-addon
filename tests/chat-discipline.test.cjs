"use strict";

// Chat discipline: fewer o7s, fewer tears, nobody writes lines nobody can
// read, no stock lines while the brain is live, corp speech standards come
// last in the prompt, and help calls carry a location link.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const root = "../integration/server/server/src/services/playerbots/";
const chat = require(`${root}playerBotChatRuntime`);
const prompts = require("../addons/playerbots/brain/prompts");

function stub(overrides = {}) {
  const d = chat._testing.deps;
  const saved = { ...d };
  const spoken = [];
  d.brain = () => ({ enabled: () => true, paused: () => false, status: () => ({ online: true }), requestLine: async () => null, ...(overrides.brain || {}) });
  d.space = () => ({ getActorSession: () => ({ characterID: 1, corporationID: 5 }), getActorSpace: () => null });
  d.chatHub = () => ({ joinLocalChannel() {}, broadcastLocalMessage: (session, text) => spoken.push(text) });
  d.xmpp = () => ({ broadcastPlayerBotLocalMessage: () => 1 });
  d.channelRules = () => ({ getLocalChatRoomNameForSession: () => "local_1" });
  d.characters = () => ({ getCharacterRecord: () => ({ solarSystemID: overrides.systemID || 30000142, corporationID: 5 }) });
  d.corporations = () => ({ getCorporationRecord: () => ({ tickerName: "ABC" }) });
  d.worldData = () => ({ getSolarSystemByID: () => ({ solarSystemName: "Jita" }) });
  chat._testing.said.clear();
  chat._testing.lastSalute.clear();
  chat._testing.resetAudience();
  return { spoken, restore: () => Object.assign(d, saved) };
}

test("o7 once per system per quarter hour; a bare o7 after that is not said", () => {
  chat._testing.lastSalute.clear();
  assert.equal(chat._testing.trimSalute("o7 fly safe", "system:1"), "o7 fly safe");
  assert.equal(chat._testing.trimSalute("o7 fly safe", "system:1"), "fly safe");
  assert.equal(chat._testing.trimSalute("o7", "system:1"), "");
  assert.equal(chat._testing.trimSalute("o7", "system:2"), "o7");
});

test("one loss in three is mourned in corp chat, half are salted in local", () => {
  const mourned = [0, 1, 2, 3, 4, 5].filter((seed) => chat._testing.cries("mourn", seed)).length;
  const salted = [0, 1, 2, 3].filter((seed) => chat._testing.cries("salt", seed)).length;
  assert.equal(mourned, 2);
  assert.equal(salted, 2);
  assert.equal(chat._testing.cries("aid", 1), true);
});

test("a line nobody can read is never asked of the brain", async () => {
  const { spoken, restore } = stub({ brain: { requestLine: async () => { throw new Error("must not be asked"); } } });
  try {
    // No player sessions anywhere: no local reader, no corp reader.
    assert.equal(await chat.say({ characterID: 51, characterName: "A", corporationID: 5 }, "taunt", { attacker: "X" }), null);
    assert.equal(spoken.length, 0);
  } finally { restore(); }
});

test("with the brain live and no answer, a bot says nothing instead of a stock line", async () => {
  const { spoken, restore } = stub();
  try {
    // Called by name (a player is reading) but the live brain had no words.
    assert.equal(await chat.say({ characterID: 52, characterName: "B" }, "mention", { attacker: "Luna" }), null);
    assert.equal(spoken.length, 0);
  } finally { restore(); }
});

test("corp speech standards are repeated last and override the tone", () => {
  const line = prompts.chatPrompt({ kind: "reply", voice: "Formal and respectful at all times.", context: { attacker: "Luna", heard: "hi" }, persona: {} }, {});
  const index = line.indexOf("speech standards");
  assert.ok(index > line.indexOf("Answer them"), "after the request");
  assert.match(line, /no "noob", "scrub"/);
  assert.match(prompts.systemPrompt({ voice: "Formal." }), /override every tone/);
  assert.doesNotMatch(prompts.BASE_SYSTEM, /\(o7,/);
});
