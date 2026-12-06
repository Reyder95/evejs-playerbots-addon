"use strict";

// structureState.getStructureByID() runs a full structure tick (every
// structure's timers, fuel and fitted service modules, cloning their
// inventory) on every read unless the caller passes { refresh: false }.
// worldData.getStructureByID() always refreshes. Once thousands of pilots
// live and shop in Upwell structures, the director and operations read
// structures thousands of times a pass and the server stalls for minutes.
// This keeps reads refreshing, but runs the tick at most once per interval;
// the structure clock itself is unchanged.

const MIN_TICK_INTERVAL_MS = 2_000;
// Two more per-second costs that grow with pilots living in structures:
// - every space tick rebuilds each structure's scene entity in every active
//   system (cloning its inventory and dogma), even when nothing changed;
// - building that entity counts docked pilots by scanning every character.
// The tick's own projection sync runs at most every STRUCTURE_SYNC_INTERVAL_MS
// per system (other callers, e.g. after a state change, still sync at once),
// and docked counts come from one scan per DOCKED_COUNT_TTL_MS.
const STRUCTURE_SYNC_INTERVAL_MS = 4_000;
const DOCKED_COUNT_TTL_MS = 1_000;
let installed = false;
let sceneInstalled = false;

let gameStoreRef = undefined;
function readTableWriteGen(table) {
  if (gameStoreRef === undefined) {
    try { gameStoreRef = require("../../gameStore"); } catch (_) { gameStoreRef = null; }
  }
  return gameStoreRef && typeof gameStoreRef.getTableWriteGeneration === "function"
    ? gameStoreRef.getTableWriteGeneration(table)
    : null;
}

function install(options = {}) {
  if (installed) return false;
  const customStructureState = Boolean(options.structureState);
  const structureState = options.structureState || require("../structure/structureState");
  const original = structureState.getStructureByID;
  if (typeof original !== "function") return false;
  const now = options.now || Date.now;
  const readStructuresGen = customStructureState
    ? (typeof options.readStructuresGen === "function" ? options.readStructuresGen : () => null)
    : () => readTableWriteGen("structures");
  let lastTickAtMs = 0;
  let lastReadGen = null;
  structureState.getStructureByID = function throttledGetStructureByID(structureID, readOptions = {}) {
    const wantsRefresh = !readOptions || readOptions.refresh !== false;
    let refresh = false;
    if (wantsRefresh) {
      const at = now();
      const currentGen = readStructuresGen();
      const mutated = currentGen !== null && lastReadGen !== null && currentGen !== lastReadGen;
      if (mutated || at - lastTickAtMs >= MIN_TICK_INTERVAL_MS) {
        lastTickAtMs = at;
        refresh = true;
      }
    }
    const result = original.call(this, structureID, { ...(readOptions || {}), refresh });
    if (refresh) lastReadGen = readStructuresGen();
    return result;
  };
  installDockedCountCache(structureState, now, options.readCharacters);
  // Only the space tick uses tickStructuresForSpaceTick (see spaceRuntime/tick.js),
  // while tickStructures() stays unthrottled for marketProxyService and chat commands.
  // Structure write-generation bumps bypass the 2s space-tick throttle immediately.
  if (typeof structureState.tickStructures === "function" && !structureState.tickStructuresForSpaceTick) {
    let lastPassAtMs = 0;
    let lastTickGen = null;
    let lastResult = null;
    structureState.tickStructuresForSpaceTick = function throttledSpaceTick(...args) {
      const at = now();
      const currentGen = readStructuresGen();
      const mutated = currentGen !== null && lastTickGen !== null && currentGen !== lastTickGen;
      if (!mutated && lastPassAtMs > 0 && at - lastPassAtMs < MIN_TICK_INTERVAL_MS) {
        if (typeof structureState.peekStructures === "function") {
          return structureState.peekStructures({ includeDestroyed: true });
        }
        return Array.isArray(lastResult) ? lastResult : [];
      }
      lastPassAtMs = at;
      const result = structureState.tickStructures(...args);
      const postGen = readStructuresGen();
      lastTickGen = postGen;
      lastReadGen = postGen;
      lastTickAtMs = at;
      if (Array.isArray(result)) lastResult = result;
      return result;
    };
  }
  installed = true;
  installSceneSyncThrottle(options);
  return true;
}

function installDockedCountCache(structureState, now, readCharacters) {
  if (typeof structureState.countCharactersDockedInStructure !== "function") return;
  const customReader = Boolean(readCharacters);
  const read = readCharacters || (() => {
    const store = gameStoreRef !== undefined ? gameStoreRef : (gameStoreRef = require("../../gameStore"));
    const result = store.read("characters", "/");
    return result && result.success && result.data && typeof result.data === "object" ? result.data : {};
  });
  let counts = null;
  let countedAtMs = 0;
  let countedGen = null;
  structureState.countCharactersDockedInStructure = function cachedDockedCount(structureID) {
    const id = Math.trunc(Number(structureID) || 0);
    if (id <= 0) return 0;
    const currentGen = customReader ? null : readTableWriteGen("characters");
    if (counts && currentGen !== null && currentGen === countedGen) {
      return counts.get(id) || 0;
    }
    const at = now();
    if (!counts || at - countedAtMs >= DOCKED_COUNT_TTL_MS) {
      const nextCounts = new Map();
      const genBefore = customReader ? null : readTableWriteGen("characters");
      const raw = read();
      if (raw && typeof raw === "object") {
        for (const key in raw) {
          if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
          const record = raw[key];
          const docked = Math.trunc(Number(record && record.structureID) || 0);
          if (docked > 0) nextCounts.set(docked, (nextCounts.get(docked) || 0) + 1);
        }
      }
      counts = nextCounts;
      countedAtMs = at;
      countedGen = genBefore;
    }
    return counts.get(id) || 0;
  };
}

const STRUCTURE_SYNC_UNSEEN_MS = 30_000;
function sceneHasPlayer(scene) {
  const sessions = scene && scene.sessions;
  if (!sessions || typeof sessions.values !== "function") return true;
  for (const session of sessions.values()) {
    if (session && session._playerBotActor !== true) return true;
  }
  return false;
}

// The space runtime loads after bootstrap, so wait for its scene class.
function installSceneSyncThrottle(options = {}) {
  if (sceneInstalled) return;
  const attempt = () => {
    let proto = options.sceneProto || null;
    if (!proto) {
      const key = Object.keys(require.cache).find((file) => /[\\/]space[\\/]runtime[\\/]solarSystemScene\.js$/.test(file));
      const loaded = key && require.cache[key] && require.cache[key].exports;
      const Scene = loaded && (loaded.SolarSystemScene || loaded.default);
      proto = Scene && Scene.prototype;
    }
    if (!proto || typeof proto.syncStructureEntitiesFromState !== "function") return false;
    const original = proto.syncStructureEntitiesFromState;
    const now = options.now || Date.now;
    proto.syncStructureEntitiesFromState = function throttledStructureSync(syncOptions = {}) {
      // Only the runtime tick's call shape, { refresh: false }, is throttled.
      const tickCall = syncOptions && syncOptions.refresh === false && Object.keys(syncOptions).length === 1;
      if (tickCall) {
        const at = now();
        // A system with no player in it (only bots) syncs every
        // STRUCTURE_SYNC_UNSEEN_MS: rebuilding its structures' entities was
        // 8% of the server's time with ~100 bots in space and nobody looking.
        const interval = sceneHasPlayer(this) ? STRUCTURE_SYNC_INTERVAL_MS : STRUCTURE_SYNC_UNSEEN_MS;
        if (this._playerbotsStructureSyncAt && at - this._playerbotsStructureSyncAt < interval) {
          return { added: [], updated: [], throttled: true };
        }
        this._playerbotsStructureSyncAt = at;
      }
      return original.call(this, syncOptions);
    };
    sceneInstalled = true;
    return true;
  };
  if (attempt()) return;
  const timer = setInterval(() => { if (attempt()) clearInterval(timer); }, 1_000);
  if (timer.unref) timer.unref();
}

module.exports = { install, MIN_TICK_INTERVAL_MS, STRUCTURE_SYNC_INTERVAL_MS, STRUCTURE_SYNC_UNSEEN_MS, sceneHasPlayer, DOCKED_COUNT_TTL_MS, _testing: { reset: () => { installed = false; sceneInstalled = false; } } };
