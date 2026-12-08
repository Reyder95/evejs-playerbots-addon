"use strict";

// Which pilots are real and which are data (decided with Luna, 2026-12-05).
//
// A pilot is real (a registered session, a ship in space) only where a
// player could see it fly:
//   - in space in a system with a player, or in space one jump away (so a
//     pilot jumping in arrives as a real ship, no pop-in);
//   - for a while after a player talked to it in private or traded with it,
//     wherever it is.
// Everything else is data: a docked pilot is always data, even in a
// player's system, and steps its job without a registered session. Docked
// data pilots in a player's system are still listed in that system's Local
// (playerBotSpaceRuntime.syncListedPresence) and can still answer chat.
// A data pilot that undocks where a player can see becomes real at once
// (playerBotSpaceRuntime.undock).
//
// Data pilots step in coarse time: at least DATA_STEP_MIN_MS apart while
// the server keeps up, stretching to DATA_STEP_MAX_MS as it falls behind.
//
// EVEJS_PLAYER_BOTS_DOCKED_DATA=0 brings back the old rule (docked pilots
// with work, near players or in a player's corporation keep a session).

const PLAYERS_TTL_MS = 5_000;
const PIN_MS = 30 * 60_000;
const DATA_STEP_MIN_MS = 60_000;
const DATA_STEP_MAX_MS = 10 * 60_000;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  sessions: lazy("../chat/sessionRegistry"),
  capacity: lazy("./playerBotCapacityRuntime"),
  quiet: lazy("./playerBotQuietTravelRuntime"),
  characters: lazy("../character/characterState"),
  load: () => require("./playerBotLoadController").getPlayerBotLoadController().getStatus() || {},
  fleets: lazy("../fleets/fleetRuntime"),
  bots: lazy("./playerBotRuntime"),
  settings: () => require("./playerBotConfigurationRuntime").getSettings() || {},
};

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_DOCKED_DATA || "1").trim() !== "0";
}

let playersCache = null;
// Systems with a player (any non-bot session), and the systems one jump away.
function playerArea(now = Date.now()) {
  if (playersCache && now - playersCache.at < PLAYERS_TTL_MS && now >= playersCache.at) return playersCache;
  const own = new Set();
  try {
    const capacity = deps.capacity();
    for (const session of deps.sessions().getSessions()) {
      if (!session || session._playerBotActor === true) continue;
      if (typeof capacity.isPlayerBotSession === "function" && capacity.isPlayerBotSession(session)) continue;
      const systemID = positive(session.solarsystemid2 || session.solarsystemid);
      if (systemID) own.add(systemID);
    }
  } catch (_) { /* nobody */ }
  // Settings > Sight: systems within this many jumps of a player are live.
  const near = new Set(own);
  let frontier = [...own];
  const jumps = Math.max(0, Math.min(3, Number(cfgSetting("sightJumps", 1))));
  for (let hop = 0; hop < jumps && frontier.length; hop += 1) {
    const next = [];
    for (const systemID of frontier) {
      let around = [];
      try { around = deps.quiet()._testing ? deps.quiet()._testing.neighbours(systemID) : []; } catch (_) { around = []; }
      for (const id of around) { const sid = positive(id); if (sid && !near.has(sid)) { near.add(sid); next.push(sid); } }
    }
    frontier = next;
  }
  playersCache = { at: now, own, near };
  return playersCache;
}

// Pilots a player talked to in private or traded with: real for PIN_MS.
const pins = new Map(); // characterID -> until (ms)
function cfgSetting(key, fallback) {
  try { return require("./playerBotConfigurationRuntime").setting(key, fallback); } catch (_) { return fallback; }
}
function pinMs() { return 60_000 * Number(cfgSetting("sightPinMinutes", 30)); }
function pin(characterID, ms = pinMs(), now = Date.now()) {
  const id = positive(characterID);
  if (!id) return false;
  pins.set(id, now + Math.max(1_000, Number(ms) || pinMs()));
  if (pins.size > 10_000) pins.delete(pins.keys().next().value);
  return true;
}
// Pinned pilots (a player talked or traded with them lately) and bots in a
// fleet with a player: real wherever they are.
function pinnedIDs(now = Date.now()) {
  const out = new Set();
  for (const [id, until] of pins) {
    if (until <= now) pins.delete(id);
    else out.add(id);
  }
  for (const id of playerFleetBotIDs(now)) out.add(id);
  return [...out];
}
function isPinned(characterID, now = Date.now()) {
  const id = positive(characterID);
  const until = Number(pins.get(id)) || 0;
  return until > now || playerFleetBotIDs(now).has(id);
}

function readRecord(characterID) {
  const chars = deps.characters();
  const read = chars.peekCharacterRecord || chars.readSharedCharacterRecord || chars.getCharacterRecord;
  return (typeof read === "function" ? read(positive(characterID)) : null) || {};
}

function isDocked(record) {
  return Boolean(positive(record && (record.stationID || record.structureID)));
}

// Bots in a fleet with a player are real wherever they are, docked too: the
// player's fleet window, fleet chat orders ("undock and follow"), warps and
// broadcasts treat them as connected pilots.
const FLEET_TTL_MS = 5_000;
let fleetCache = null;
function playerFleetBotIDs(now = Date.now()) {
  if (fleetCache && now - fleetCache.at < FLEET_TTL_MS && now >= fleetCache.at) return fleetCache.ids;
  const ids = new Set();
  try {
    const fleets = deps.fleets();
    const bots = deps.bots();
    for (const fleet of (fleets.runtimeState && fleets.runtimeState.fleets ? fleets.runtimeState.fleets.values() : [])) {
      const members = fleet && fleet.members ? [...fleet.members.keys()].map(positive).filter(Boolean) : [];
      const isBot = (id) => Boolean(bots.getBotByCharacterID(id));
      if (!members.some((id) => !isBot(id))) continue;
      for (const id of members) if (isBot(id)) ids.add(id);
    }
  } catch (_) { /* no fleets */ }
  fleetCache = { at: now, ids };
  return ids;
}

// Whether this pilot should hold a registered session now.
function needsSession(characterID, record = null, now = Date.now()) {
  const id = positive(characterID);
  if (!id) return false;
  if (isPinned(id, now) || playerFleetBotIDs(now).has(id)) return true;
  const row = record || readRecord(id);
  if (isDocked(row)) return false;
  return playerArea(now).near.has(positive(row.solarSystemID));
}

// Of these pilots, the ones that are docked (data: they step without a
// registered session).
function isDockedPilot(characterID, record = null) {
  return isDocked(record || readRecord(characterID));
}

// How far apart a data pilot's steps are: DATA_STEP_MIN_MS while the event
// loop is well under the lag limit, DATA_STEP_MAX_MS at or over it.
function dataStepMs() {
  let lag = 0;
  let limit = 1_000;
  try { lag = Number(deps.load().eventLoopP95Ms) || 0; } catch (_) { lag = 0; }
  try { limit = positive(deps.settings().directorLagLimitMs) || 1_000; } catch (_) { limit = 1_000; }
  const low = limit / 4;
  if (lag <= low) return DATA_STEP_MIN_MS;
  if (lag >= limit) return DATA_STEP_MAX_MS;
  const share = (lag - low) / (limit - low);
  return Math.round(DATA_STEP_MIN_MS + share * (DATA_STEP_MAX_MS - DATA_STEP_MIN_MS));
}

// A pilot working on paper in space (out of sight): a mining trip, a
// security patrol, a mission site, a gathering run, a PI pickup or a sov
// capture. Its record still says docked, but it is out at its work site:
// station guest lists leave it out (Luna, 2026-12-06: working means
// undocked for the trades that work in space). Local still lists it.
const PAPER_STAGES = new Set(["sim-mining", "sim-patrol", "paper-collect", "paper-scoring"]);
// An explorer scanning, hacking or walking a wormhole chain is in space.
const EXPLORE_SPACE_STAGES = new Set(["scan", "hack", "jump", "stranded", "exit"]);
function onPaperInSpace(operation) {
  if (!operation || typeof operation !== "object") return false;
  if (operation.simTrip || operation.simSite || operation.simCollect || operation.paperInSpace === true) return true;
  if (PAPER_STAGES.has(String(operation.stage || ""))) return true;
  if (operation.kind === "explore" && EXPLORE_SPACE_STAGES.has(String(operation.stage || ""))) return true;
  return operation.kind === "gather" && operation.stage === "work";
}

function reset() { playersCache = null; fleetCache = null; pins.clear(); }

module.exports = {
  onPaperInSpace,
  enabled, playerArea, pin, pinnedIDs, isPinned, needsSession, isDockedPilot, dataStepMs, playerFleetBotIDs,
  PIN_MS, DATA_STEP_MIN_MS, DATA_STEP_MAX_MS,
  _testing: { deps, pins, reset },
};
