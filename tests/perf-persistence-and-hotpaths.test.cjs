"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const botsDir = path.join(root, "integration/server/server/src/services/playerbots");

function compileBotModule(name, mocks = {}) {
  const filename = path.join(botsDir, name);
  const source = fs.readFileSync(filename, "utf8");
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    __filename: filename,
    __dirname: botsDir,
    process,
    Buffer,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    setImmediate,
    Promise,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Symbol,
    URL,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Reflect,
    Error,
    TypeError,
    JSON,
    require(spec) {
      if (Object.prototype.hasOwnProperty.call(mocks, spec)) return mocks[spec];
      if (spec.startsWith("node:") || spec === "path" || spec === "fs" || spec === "crypto") return require(spec);
      if (spec.startsWith("./")) return require(path.join(botsDir, spec));
      throw new Error(`Unexpected require(${spec}) in ${name}`);
    },
  };
  sandbox.globalThis = sandbox;
  new vm.Script(source, { filename }).runInNewContext(sandbox);
  return mod.exports;
}

test("task queue maintains O(|changed|) incremental index, O(1) dedupe, and durable flushes", async () => {
  const storeData = { _tasks: { nextSequence: 1 }, _taskRecords: {} };
  let syncFlushes = 0;
  let durableFlushes = 0;
  const repo = {
    domain: "service:playerbots",
    ensureTable() {},
    read(_table, key) {
      if (key === "/_tasks") return { success: true, data: storeData._tasks };
      if (key === "/_taskRecords") return { success: true, data: storeData._taskRecords };
      const id = key.replace(/^\/_taskRecords\//, "");
      if (id in storeData._taskRecords) return { success: true, data: storeData._taskRecords[id] };
      return { success: false, errorMsg: "ENTRY_NOT_FOUND" };
    },
    write(_table, key, value) {
      if (key === "/_tasks") storeData._tasks = { ...value };
      else if (key === "/_taskRecords") storeData._taskRecords = { ...value };
      else {
        const id = key.replace(/^\/_taskRecords\//, "");
        storeData._taskRecords[id] = { ...value };
      }
      return { success: true };
    },
    remove(_table, key) {
      const id = key.replace(/^\/_taskRecords\//, "");
      delete storeData._taskRecords[id];
      return { success: true };
    },
    flushTableSync() {
      syncFlushes += 1;
      return { success: true };
    },
  };
  const tasks = compileBotModule("playerBotTaskRuntime.js", {
    "../../gameStore/tableRepository": { createTableRepository: () => repo },
    "../../gameStore/persistenceWorker": { isEnabled: () => true },
    "../../gameStore": {
      flushTableDurable: async () => {
        durableFlushes += 1;
        return { success: true };
      },
    },
    "./playerBotRuntime": {
      getBotByCharacterID: (id) => ({ characterID: id, specialty: "trade", status: "idle", currentTask: null }),
      setBotAutonomyState: () => ({ success: true }),
      listBots: () => [],
    },
    "./playerBotInterruptRuntime": { hasPending: () => false, isBusy: () => false },
    "./playerBotLocalDefenseAdapter": { hasLease: () => false },
    "./playerBotCorporationPriorities": { recordCompletedTask: () => {} },
  });

  const first = await tasks.enqueueTaskDurable({
    kind: "playerbot.space.route",
    capability: "trade",
    resourceOwnerCharacterID: 9001,
    dedupeKey: "route:9001:30000142",
    requestedBy: "system",
  });
  assert.equal(first.created, true);
  assert.equal(syncFlushes, 0);
  assert.equal(durableFlushes, 1);

  const duplicate = await tasks.enqueueTaskDurable({
    kind: "playerbot.space.route",
    capability: "trade",
    resourceOwnerCharacterID: 9001,
    dedupeKey: "route:9001:30000142",
    requestedBy: "system",
  });
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.task.taskID, first.task.taskID);

  assert.equal(tasks.listQueuedTasksOfKind("playerbot.space.route").length, 1);
  const stats = tasks._testingTaskIndex.getStats();
  assert.equal(stats.fullBuilds, 1);
  assert.ok(stats.incrementalUpdates >= 1);

  const claimed = await tasks.claimNextTaskDurable({ supportedKinds: ["playerbot.space.route"] });
  assert.ok(claimed);
  assert.equal(claimed.task.taskID, first.task.taskID);
  assert.equal(syncFlushes, 0);
  assert.equal(durableFlushes, 2);

  const completed = await tasks.completeTaskDurable(claimed.task.taskID, claimed.task.leaseToken, { hops: 3 });
  assert.equal(completed.success, true);
  assert.equal(syncFlushes, 0);
  assert.equal(durableFlushes, 3);
});

test("roster hydration prefers peekCharacterRecord and caches planning roster by write generation", () => {
  const botsTable = {
    101: { characterID: 101, characterName: "Old Name", specialty: "mining", corporationID: 1000 },
  };
  let peekCalls = 0;
  let sharedCalls = 0;
  let botsGen = 1;
  let charsGen = 1;
  const charsRoot = { 101: { characterID: 101, characterName: "Pilot Alpha", corporationID: 2001 } };

  const runtime = compileBotModule("playerBotRuntime.js", {
    "../../gameStore/tableRepository": {
      createTableRepository: () => ({
        ensureTable() {},
        read(_t, key) {
          return { success: true, data: key === "/" ? botsTable : botsTable[key.slice(1)] };
        },
        write(_t, key, val) {
          botsTable[key.slice(1)] = val;
          botsGen += 1;
          return { success: true };
        },
        flushTableSync: () => ({ success: true }),
      }),
    },
    "../../gameStore": {
      getTableWriteGeneration: (t) => (t === "playerBots" ? botsGen : charsGen),
      read: () => ({ success: true, data: charsRoot }),
    },
    "../character/characterState": {
      peekCharacterRecord(id) {
        peekCalls += 1;
        return charsRoot[id] || null;
      },
      readSharedCharacterRecord() {
        sharedCalls += 1;
        return null;
      },
      getCharacterRecord: () => null,
    },
    "../character/characterNameRuntime": { getValidRandomName: () => "Bot" },
    "../corporation/corporationState": {},
    "../corporation/corporationRuntimeState": {},
  });

  const roster1 = runtime.getPlanningRoster();
  assert.equal(roster1.length, 1);
  assert.equal(roster1[0].characterName, "Pilot Alpha");
  assert.equal(roster1[0].corporationID, 2001);
  assert.equal(peekCalls, 1);
  assert.equal(sharedCalls, 0);

  const roster2 = runtime.getPlanningRoster();
  assert.equal(roster2, roster1);
  assert.equal(peekCalls, 1, "unchanged write generations must reuse cached roster");

  const resolved = runtime.resolveBot("pilot alpha");
  assert.equal(resolved.characterID, 101);
});

test("stargate route cache deep-freezes routes, memoizes Bellman suffixes, and shapes gate-jump bursts", () => {
  const systems = new Map([
    [3001, { solarSystemID: 3001, security: 0.9 }],
    [3002, { solarSystemID: 3002, security: 0.8 }],
    [3003, { solarSystemID: 3003, security: 0.7 }],
    [3004, { solarSystemID: 3004, security: 0.6 }],
  ]);
  const gatesBySystem = new Map([
    [3001, [{ itemID: 50001, solarSystemID: 3001, destinationSolarSystemID: 3002, destinationID: 50002 }]],
    [3002, [{ itemID: 50003, solarSystemID: 3002, destinationSolarSystemID: 3003, destinationID: 50004 }]],
    [3003, [{ itemID: 50005, solarSystemID: 3003, destinationSolarSystemID: 3004, destinationID: 50006 }]],
    [3004, []],
  ]);

  const space = compileBotModule("playerBotSpaceRuntime.js", {
    "./playerBotRuntime": {},
    "./playerBotCombatPolicy": {},
    "../../space/runtime": { getSceneForSystem: () => null },
    "../structure/structureLocation": { isDockedSession: () => false },
    "../../common/machoErrors": { getMachoUserErrorMessage: () => "", isUserErrorMachoError: () => false },
    "../../utils/logger": { warn: () => {}, info: () => {}, error: () => {} },
    "../../common/vector": { distance: () => 0 },
    "../../gameStore/tableRepository": {
      createTableRepository: () => ({
        ensureTable() {},
        read: () => ({ success: false }),
        write: () => ({ success: true }),
        flushTableSync: () => ({ success: true }),
      }),
    },
    "../../space/worldData": {
      getSolarSystemByID: (id) => systems.get(Number(id)) || null,
      getStargatesForSystem: (id) => gatesBySystem.get(Number(id)) || [],
      getStargateByID: () => null,
      getStationByID: () => null,
      getStructureByID: () => null,
    },
    "../character/characterState": {
      getCharacterRecord: () => null,
      readSharedCharacterRecord: () => null,
      getActiveShipRecord: () => null,
    },
  });

  space._testingStargateRouteCache.clear();
  const route = space.findStargateRoute(3001, 3004);
  assert.equal(route.success, true);
  assert.deepEqual([...route.systemIDs], [3001, 3002, 3003, 3004]);
  assert.equal(Object.isFrozen(route), true);
  assert.equal(space._testingStargateRouteCache.has("3002:3004"), true, "intermediate hop 3002->3004 memoized");
  assert.equal(space._testingStargateRouteCache.has("3003:3004"), true, "intermediate hop 3003->3004 memoized");

  let clock = 50_000;
  space._testingGateJumpShaper.reset({ nowFn: () => clock });
  const stats0 = space._testingGateJumpShaper.getStats();
  assert.equal(stats0.enabled, true);
  assert.equal(stats0.maxSystemArrivalsPerWindow, 2);
});

test("inventory runtime cleans up ephemeral bound contexts after synchronous calls", () => {
  const boundContexts = new Map([["N=1:parent", { id: "parent" }]]);
  let nextId = 1;
  const liveBroker = {
    _boundContexts: boundContexts,
    Handle_GetInventoryFromId(_args, session) {
      const id = `N=1:temp-${nextId++}`;
      boundContexts.set(id, { id });
      session._boundObjectState = session._boundObjectState || {};
      session._boundObjectState[id] = { objectID: id };
      return { value: { value: [id, 1n] } };
    },
    Handle_GetCapacity() {
      return { args: { entries: [["capacity", 500], ["used", 120]] } };
    },
  };
  const session = {
    characterID: 77,
    shipID: 99001,
    currentBoundObjectID: "N=1:parent",
    _boundObjectState: { parentKey: { objectID: "N=1:parent" } },
  };
  const inv = compileBotModule("playerBotInventoryRuntime.js", {
    "../inventory/itemStore": { ITEM_FLAGS: { DRONE_BAY: 87, HANGAR: 4 } },
    "../inventory/corporationOfficeInventoryObservers": { getLiveInventoryBroker: () => liveBroker },
    "./playerBotSpaceRuntime": { getActorSession: () => session },
  });

  const free = inv.getCargoBayFree({ characterID: 77 });
  assert.equal(free, 380);
  assert.equal(boundContexts.size, 1, "ephemeral bound context must be deleted");
  assert.equal(session.currentBoundObjectID, "N=1:parent", "parent bound object ID must be restored");
  assert.deepEqual(Object.keys(session._boundObjectState), ["parentKey"]);
});
