"use strict";

// A bot's line must reach players. Players read chat over the XMPP chat
// server: recording a line in the chat runtime alone shows it to nobody, so
// every bot line in local, corp chat or a private room is also pushed to the
// room's XMPP members, as a player's own message is.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const BOTS = path.join(__dirname, "../integration/server/server/src/services/playerbots");

function load() {
  const file = path.join(BOTS, "playerBotChatRuntime.js");
  delete require.cache[require.resolve(file)];
  const chat = require(file);
  const pushed = [];
  const recorded = [];
  const session = { characterID: 140000001, corporationID: 98000001, _playerBotLocalRoom: "local_30003210" };
  const d = chat._testing.deps;
  d.space = () => ({ getActorSession: () => session });
  d.chatHub = () => ({ joinLocalChannel() {}, broadcastLocalMessage: (s, m) => recorded.push(["local", m]) });
  d.xmpp = () => ({ broadcastPlayerBotLocalMessage: (room, id, m) => { pushed.push([room, id, m]); return 2; } });
  d.channelRules = () => ({ getLocalChatRoomNameForSession: () => "local_30003210" });
  return { chat, pushed, recorded, session };
}

const bot = { characterID: 140000001, characterName: "Kari Bjornsson", corporationID: 98000001 };

test("a bot's local line is recorded and pushed to the players in local", () => {
  const { chat, pushed, recorded } = load();
  const result = chat._testing.speak(bot, "o7, busy with ore.", {});
  assert.deepEqual(recorded, [["local", "o7, busy with ore."]]);
  assert.deepEqual(pushed, [["local_30003210", 140000001, "o7, busy with ore."]]);
  assert.equal(result.heardBy, 2);
});

test("a call for help goes to local and corp chat; a private room gets its own push", () => {
  const { chat, pushed } = load();
  // Stub the chat runtime the speaker requires for corp and private rooms.
  const Module = require("node:module");
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (String(request).endsWith("_secondary/chat/chatRuntime")) return { ensureCorpChannel() {}, joinChannel() {}, sendChannelMessage() {} };
    return realLoad.call(this, request, parent, isMain);
  };
  try {
    chat._testing.speak(bot, "Hostile on me, need help!", { corp: true });
    chat._testing.speak(bot, "What do you want?", { room: "private_42" });
  } finally { Module._load = realLoad; }
  assert.deepEqual(pushed.map((row) => row[0]), ["local_30003210", "corp_98000001", "private_42"]);
});

test("the line comes from the bot's own character, as a player's message does, never as a system message", () => {
  const fs = require("node:fs");
  const xmpp = fs.readFileSync(path.join(__dirname, "../integration/server/server/src/services/chat/xmppStubServer.js"), "utf8");
  const push = xmpp.slice(xmpp.indexOf("function broadcastPlayerBotLocalMessage"), xmpp.indexOf("function broadcastPlayerBotScopedPresence"));
  assert.match(push, /deliverRoomMessage\(roomJid, String\(normalizedCharacterID\), text, members\)/);
  assert.doesNotMatch(push, /sendSystemMessageToClient|sendAdminCommand/);
  assert.match(xmpp, /`<message from='\$\{escapeXml\(roomJid\)\}\/\$\{escapeXml\(sender\)\}'`/);
  const { chat, pushed } = load();
  chat._testing.speak(bot, "o7", {});
  assert.equal(pushed[0][1], bot.characterID);
});

test("without a local room name the line is still recorded, and nothing throws", () => {
  const { chat, pushed, recorded, session } = load();
  session._playerBotLocalRoom = "";
  chat._testing.deps.channelRules = () => { throw new Error("no rules"); };
  const result = chat._testing.speak(bot, "Fly safe.", {});
  assert.equal(recorded.length, 1);
  assert.equal(pushed.length, 0);
  assert.equal(result.heardBy, 0);
});
