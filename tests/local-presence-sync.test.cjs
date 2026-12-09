"use strict";

// Local, corp and alliance channels list playerbots as players see them
// (issue #58): a bot leaving Local is dropped by the client (the admin
// "leave" command, as for players), offline bots are not listed, and corp
// and alliance channels list members online out of sight too.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const SERVICES = "../integration/server/server/src/services";
const xmppSource = fs.readFileSync(require.resolve(`${SERVICES}/chat/xmppStubServer`), "utf8");
const spaceSource = fs.readFileSync(require.resolve(`${SERVICES}/playerbots/playerBotSpaceRuntime`), "utf8");

function slice(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `missing ${from}`);
  return source.slice(start, end);
}

function xmppFixture(kind) {
  const sent = [];
  const member = { socket: { destroyed: false }, boundJid: "player@evejs/1" };
  const context = {
    sent,
    roomMembers: new Map([["room@conference", new Set([member])]]),
    buildConferenceRoomJid: () => "room@conference",
    getRoomDescriptor: () => ({ kind, suppressPresenceBroadcast: false }),
    sendAdminCommand: (client, roomJid, payload) => sent.push(["admin", payload.cmd, payload.charid]),
    sendXml: (client, xml) => sent.push(["xml", xml]),
    buildRoomPresenceXml: (roomJid, characterID, client, options) => `presence ${characterID} ${options.available ? "available" : "unavailable"}`,
    Number,
    String,
  };
  vm.runInNewContext(`${slice(xmppSource, "function broadcastPlayerBotLocalPresence(", "// A line said by a playerbot")}; this.broadcast = broadcastPlayerBotLocalPresence;`, context);
  return context;
}

test("a bot leaving Local is dropped from the client's list, like a player", () => {
  const local = xmppFixture("local");
  assert.equal(local.broadcast("solarsystemid2_30000142", 140000001, false), 1);
  assert.deepEqual(local.sent, [["admin", "leave", 140000001], ["xml", "presence 140000001 unavailable"]]);
  const arrival = xmppFixture("local");
  arrival.broadcast("solarsystemid2_30000142", 140000001, true);
  assert.deepEqual(arrival.sent, [["xml", "presence 140000001 available"]], "an arrival is presence only");
});

function spaceFixture({ working, records, registered = new Map(), occupied = new Set() }) {
  const broadcasts = [];
  const xmpp = {
    getOccupiedScopedRoomNames: () => occupied,
    broadcastPlayerBotScopedPresence: (room, id, available) => broadcasts.push([room, id, available]),
  };
  const context = {
    broadcasts,
    registeredActors: registered,
    workingIDs: () => working,
    readCharacterRecord: (id) => records.get(id) || null,
    normalizePositiveID: (value) => (Number(value) > 0 ? Math.trunc(Number(value)) : 0),
    directorProcessOwnsWork: () => true,
    require: (id) => {
      if (id === "../chat/xmppStubServer") return xmpp;
      throw new Error(`Unexpected dependency: ${id}`);
    },
    Map, Set, Number, String, Math,
  };
  vm.runInNewContext(`${slice(spaceSource, "const listedScopedByRoom", "function syncScopedChannelPresence")};
    this.sync = syncListedScopedPresence; this.listed = listedScopedPilots;`, context);
  return context;
}

test("corp and alliance channels list members at work out of sight; offline ones are not listed", () => {
  const records = new Map([
    [1, { corporationID: 98000003, allianceID: 99000002 }],
    [2, { corporationID: 98000003, allianceID: 99000002 }],
    [3, { corporationID: 98000004 }],
    [4, { corporationID: 98000003, allianceID: 99000002 }],
  ]);
  const working = new Set([1, 2, 3]); // 4 is offline
  const occupied = new Set(["corp_98000003", "alliance_99000002"]);
  const registered = new Map([[2, {}]]); // 2 has a session: announced elsewhere
  const space = spaceFixture({ working, records, registered, occupied });
  assert.deepEqual([...space.listed("alliance_99000002")], [1], "a player joining gets the members at once");
  space.sync();
  assert.deepEqual([...space.listed("corp_98000003")], [1]);
  assert.deepEqual(space.broadcasts.map((row) => [...row]), [["corp_98000003", 1, true]],
    "the alliance room was listed at the join, so only the corp room announces");
  space.broadcasts.length = 0;
  working.delete(1);
  space.sync();
  assert.deepEqual(space.broadcasts.map((row) => [...row]), [["corp_98000003", 1, false], ["alliance_99000002", 1, false]],
    "a member going offline leaves both channels");
});

test("Local and station guest lists skip pilots who are offline", () => {
  const listed = slice(spaceSource, "function syncListedPresence(", "// Docked data pilots in station and structure guest lists");
  assert.match(listed, /!working\.has\(id\)/);
  const guests = slice(spaceSource, "function buildDockedGuestIndex(", "function dockedDataGuests(");
  assert.match(guests, /!working\.has\(id\)/);
});
