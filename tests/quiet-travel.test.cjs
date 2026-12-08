"use strict";

// Quiet travel: a docked bot with no real player on or near its route waits
// the trip time and is then moved, docked, near the destination.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const file = require.resolve("../integration/server/server/src/services/playerbots/playerBotQuietTravelRuntime");
// Line of systems 1-2-3-4-5; stations only in 3 and 5.
const gates = { 1: [2], 2: [1, 3], 3: [2, 4], 4: [3, 5], 5: [4] };
const worldData = {
  getStargatesForSystem: (id) => (gates[id] || []).map((to) => ({ destinationSolarSystemID: to })),
  getStargateByID: () => null,
  getStationsForSystem: (id) => (id === 3 || id === 5 ? [{ stationID: 60000000 + id }] : []),
};

function load(env = {}) {
  const module = { exports: {} };
  const context = {
    module, exports: module.exports, Date, Math, Number, String, Set, Array, Object,
    process: { env },
    require: (id) => {
      if (id === "../../space/worldData") return worldData;
      if (id === "../structure/structureState") return { peekStructuresForSystem: () => [] };
      if (id === "./playerBotFeatureLog") return { note() {} };
      throw new Error(`unexpected require ${id}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
  return module.exports;
}

const bot = { characterID: 7, characterName: "Pilot", corporationID: 98000001 };
const task = { payload: { destinationSystemID: 5 }, progress: {} };
const space = (session) => ({
  getActorSession: () => session,
  findStargateRoute: (a, b) => ({ success: true, systemIDs: [1, 2, 3, 4, 5].slice(a - 1, b) }),
});

test("watched systems are where real players are, plus the buffer, never bots", () => {
  const quiet = load();
  const watched = quiet._testing.computeWatched([
    { characterID: 1, solarsystemid2: 3 },
    { characterID: 2, solarsystemid2: 1, _playerBotActor: true },
  ], 1);
  assert.deepEqual([...watched].sort(), [2, 3, 4]);
});

test("an unwatched route from a dock becomes a quiet trip to the farthest dockable system", () => {
  const quiet = load({ EVEJS_PLAYER_BOTS_QUIET_SECONDS_PER_JUMP: "10" });
  const now = 1_000_000;
  const result = quiet.step(bot, task, { space: space({ stationid: 60000001, solarsystemid2: 1 }), watched: new Set(), nowMs: now });
  assert.equal(result.deferred, true);
  assert.equal(result.progress.quiet.systemID, 5);
  assert.equal(result.progress.quiet.dockableID, 60000005);
  assert.equal(result.progress.quiet.arriveAtMs, now + 4 * 10_000);
});

test("a player on the route flies the route normally; a ship in space with nowhere to dock here keeps flying", () => {
  const quiet = load();
  assert.equal(quiet.step(bot, task, { space: space({ stationid: 60000001, solarsystemid2: 1 }), watched: new Set([4]) }), null);
  assert.equal(quiet.step(bot, task, { space: space({ solarsystemid2: 1 }), watched: new Set() }), null);
  assert.equal(load({ EVEJS_PLAYER_BOTS_QUIET_TRAVEL: "0" }).step(bot, task, { space: space({ stationid: 1, solarsystemid2: 1 }), watched: new Set() }), null);
});

test("on arrival the bot is moved docked; a player appearing cancels the trip", () => {
  const quiet = load();
  const trip = { systemID: 5, dockableID: 60000005, hops: 4, arriveAtMs: 2_000, path: [1, 2, 3, 4, 5] };
  const moved = [];
  const transitions = { jumpSessionToDockableLocation: (session, id) => { moved.push(id); return { success: true }; } };
  const docked = space({ stationid: 60000001, solarsystemid2: 1 });
  const waiting = quiet.step(bot, { ...task, progress: { quiet: trip } }, { space: docked, watched: new Set(), nowMs: 1_000, transitions });
  assert.equal(waiting.progress.stage, "quiet-transit");
  const arrived = quiet.step(bot, { ...task, progress: { quiet: trip } }, { space: docked, watched: new Set(), nowMs: 2_500, transitions });
  // Docked in the destination system: the route is done, no undock.
  assert.equal(arrived.completed, true);
  assert.equal(arrived.result.destinationSystemID, 5);
  assert.deepEqual(moved, [60000005]);
  // Arrival short of the destination hands the rest to the live route.
  const short = { systemID: 3, dockableID: 60000003, hops: 2, arriveAtMs: 2_000, path: [1, 2, 3] };
  const partial = quiet.step(bot, { ...task, progress: { quiet: short } }, { space: docked, watched: new Set(), nowMs: 2_500, transitions });
  assert.equal(partial.progress.stage, "quiet-arrived");
  const cancelled = quiet.step(bot, { ...task, progress: { quiet: trip } }, { space: docked, watched: new Set([3]), nowMs: 1_500, transitions });
  assert.equal(cancelled.progress.stage, "quiet-cancelled");
  assert.equal(cancelled.progress.quiet, null);
});

test("a ship in space out of sight leaves space unseen and makes the trip on paper", () => {
  const quiet = load();
  const moved = [];
  const transitions = { jumpSessionToDockableLocation: (session, id) => { moved.push(id); return { success: true }; } };
  const inSpace = { ...space({ solarsystemid2: 3 }), getActorSpace: () => null };
  const result = quiet.step(bot, { ...task, progress: {} }, { space: inSpace, watched: new Set(), nowMs: 1_000, transitions });
  assert.equal(result.progress.stage, "quiet-transit");
  assert.equal(result.progress.quiet.systemID, 5);
  assert.deepEqual(moved, [60000003]);
  assert.equal(quiet.step(bot, { ...task, progress: {} }, { space: inSpace, watched: new Set([4]), nowMs: 1_000, transitions }), null);
  assert.equal(quiet.step(bot, { ...task, progress: {} }, { space: inSpace, watched: new Set(), nowMs: 1_000, transitions, allowFromSpace: false }), null);
});

test("a bot already docked in the destination system out of sight completes without undocking", () => {
  const quiet = load();
  const here = space({ stationid: 60000005, solarsystemid2: 5 });
  const done = quiet.step(bot, task, { space: here, watched: new Set(), nowMs: 1_000 });
  assert.equal(done.completed, true);
  assert.equal(quiet.step(bot, task, { space: here, watched: new Set([5]), nowMs: 1_000 }), null);
});

test("a docked jump freighter jumps to a corpmate's cyno even where players are; a bomber is bridged by a corp black ops", () => {
  const groupOf = { 28848: 902, 12038: 834, 22430: 898, 587: 25 };
  const records = { 8: { solarSystemID: 5 }, 9: { solarSystemID: 1, shipTypeID: 22430 } };
  const loadWith = () => {
    const module = { exports: {} };
    const context = {
      module, exports: module.exports, Date, Math, Number, String, Set, Array, Object, Map,
      process: { env: {} },
      require: (id) => {
        if (id === "../../space/worldData") return worldData;
        if (id === "../structure/structureState") return { peekStructuresForSystem: () => [] };
        if (id === "./playerBotFeatureLog") return { note() {} };
      if (id === "./playerBotFeatureLog") return { note() {} };
        if (id === "../inventory/itemTypeRegistry") return { resolveItemByTypeID: (typeID) => ({ groupID: groupOf[typeID] || 0 }) };
        if (id === "../structure/structureJumpBridgeCapacitor") return { getClientLightYearDistance: () => 6 };
        if (id === "../character/characterState") return { getCharacterRecord: (cid) => records[cid] || {} };
        if (id === "./playerBotRuntime") return { listBots: () => [{ characterID: 8, corporationID: 98000001 }, { characterID: 9, corporationID: 98000001 }] };
        throw new Error(`unexpected require ${id}`);
      },
    };
    vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
    return module.exports;
  };
  let quiet = loadWith();
  const jf = quiet.step(bot, task, { space: space({ stationid: 60000001, solarsystemid2: 1, shipTypeID: 28848 }), watched: new Set([1, 2]), nowMs: 1_000 });
  assert.equal(jf.progress.quiet.jump, true);
  assert.equal(jf.progress.quiet.systemID, 5);
  assert.match(jf.message, /jumping to a corporation cyno/);
  quiet = loadWith();
  const bomber = quiet.step(bot, task, { space: space({ stationid: 60000001, solarsystemid2: 1, shipTypeID: 12038 }), watched: new Set(), nowMs: 1_000 });
  assert.equal(bomber.progress.quiet.bridged, true);
  quiet = loadWith();
  const cruiser = quiet.step(bot, task, { space: space({ stationid: 60000001, solarsystemid2: 1, shipTypeID: 587 }), watched: new Set(), nowMs: 1_000 });
  assert.notEqual(cruiser.progress.quiet.jump, true, "a plain hull takes the gates");
});
