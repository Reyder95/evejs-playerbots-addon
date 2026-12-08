"use strict";

// Quiet travel: bots crossing space that no real player can see do not fly it.
//
// A live route undocks the bot, puts its ship in the space simulation and
// warps, approaches and jumps gate by gate, about six steps per jump, in every
// system it passes. On a large world that is most of the server's work, spent
// in systems nobody is looking at.
//
// When a docked bot starts a route and no real player is on the route (or
// within QUIET_BUFFER_JUMPS of it), the bot stays docked for the time the trip
// would take and is then moved, docked, to a station or one of its
// corporation's structures as close to the destination as possible. When
// that is in the destination system the route ends there, docked (the job's
// own in-system hop is simulated too); otherwise the live route finishes the
// remaining jumps. A player
// appearing near the route before the bot "arrives" cancels the quiet trip and
// the bot flies the route normally from where it is.
//
// EVEJS_PLAYER_BOTS_QUIET_TRAVEL=0 turns this off.

const worldData = require("../../space/worldData");

const DEFAULTS = Object.freeze({ secondsPerJump: 45, bufferJumps: 3, recheckMs: 30_000 });

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_QUIET_TRAVEL || "1").trim() !== "0";
}

function setting(name, fallback, min, max) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function secondsPerJump() {
  return setting("EVEJS_PLAYER_BOTS_QUIET_SECONDS_PER_JUMP", DEFAULTS.secondsPerJump, 5, 600);
}

function bufferJumps() {
  return Math.trunc(setting("EVEJS_PLAYER_BOTS_QUIET_BUFFER_JUMPS", DEFAULTS.bufferJumps, 0, 5));
}

const positiveID = (value) => {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
};

function neighbours(systemID) {
  const out = [];
  for (const gate of worldData.getStargatesForSystem(systemID) || []) {
    const destination = worldData.getStargateByID(gate.destinationID);
    const next = positiveID(gate.destinationSolarSystemID) || positiveID(destination && destination.solarSystemID);
    if (next) out.push(next);
  }
  return out;
}

// Systems a real (non-bot) player is in, widened by bufferJumps. Cached for a
// few seconds: every navigation step asks.
let watchedCache = null;
function playerSystems(sessions = null, buffer = bufferJumps()) {
  if (!sessions && watchedCache && Date.now() - watchedCache.at < 5_000 && watchedCache.buffer === buffer) {
    return watchedCache.systems;
  }
  const systems = computeWatched(sessions || require("../chat/sessionRegistry").getSessions(), buffer);
  if (!sessions) watchedCache = { at: Date.now(), buffer, systems };
  return systems;
}

// Systems where bots work live: a player's area, plus the live budget's
// systems (playerBotLiveBudgetRuntime), where bots fly and stay connected
// even with nobody watching, as far as the server has headroom.
let liveCache = null;
function watchedSystems(sessions = null, buffer = bufferJumps()) {
  const players = playerSystems(sessions, buffer);
  if (sessions) return players;
  let budget = new Set();
  try { budget = require("./playerBotLiveBudgetRuntime").systems(); } catch (_) { budget = new Set(); }
  if (!budget.size) return players;
  if (liveCache && liveCache.players === players && liveCache.budget === budget) return liveCache.systems;
  const systems = new Set(players);
  for (const systemID of budget) systems.add(systemID);
  liveCache = { players, budget, systems };
  return systems;
}

function computeWatched(sessions, buffer) {
  const watched = new Set();
  for (const session of sessions) {
    if (!session || session._playerBotActor === true || !positiveID(session.characterID || session.charid)) continue;
    const systemID = positiveID(session.solarsystemid2 || session.solarsystemid);
    if (systemID) watched.add(systemID);
  }
  let frontier = [...watched];
  for (let hop = 0; hop < buffer && frontier.length; hop += 1) {
    const next = [];
    for (const systemID of frontier) {
      for (const other of neighbours(systemID)) {
        if (!watched.has(other)) { watched.add(other); next.push(other); }
      }
    }
    frontier = next;
  }
  return watched;
}

// A place the bot can be moved to, docked, in this system: an NPC station, or
// an online structure of its own corporation.
function dockableIn(systemID, corporationID) {
  const station = (worldData.getStationsForSystem(systemID) || [])[0];
  if (station && positiveID(station.stationID || station.itemID)) return positiveID(station.stationID || station.itemID);
  if (!corporationID) return 0;
  try {
    const structureState = require("../structure/structureState");
    const online = (structureState.peekStructuresForSystem(systemID) || []).find((structure) =>
      positiveID(structure.ownerCorpID) === corporationID && Number(structure.state) >= 100 &&
      structure.dockable !== false && !structure.destroyedAt);
    return online ? positiveID(online.structureID) : 0;
  } catch (_) {
    return 0;
  }
}

// Plans a quiet trip along `path` (current system first). Returns null when
// the route is watched or no system ahead has somewhere to dock.
function planQuietTrip(path, { watched, corporationID, nowMs = Date.now() }) {
  if (!Array.isArray(path) || path.length < 2) return null;
  if (path.some((systemID) => watched.has(Number(systemID)))) return null;
  for (let index = path.length - 1; index >= 1; index -= 1) {
    const dockableID = dockableIn(Number(path[index]), corporationID);
    if (dockableID) {
      return {
        systemID: Number(path[index]),
        dockableID,
        hops: index,
        arriveAtMs: nowMs + index * secondsPerJump() * 1000,
        path: path.slice(0, index + 1).map(Number),
      };
    }
  }
  return null;
}

// Jump drives on paper (corporation markets phase 3; Luna, 2026-12-07): a
// jump freighter or a black ops ship out of sight jumps to a corporation
// cyno instead of taking the gates. The cyno is a corpmate already in the
// destination system (its cyno alt; a covert cyno for black ops). One jump
// within the hull's range; the spool-up and the jump take JUMP_TRIP_MS.
const JUMP_HULLS = Object.freeze({ 902: 10, 898: 8 }); // groupID -> light years
const JUMP_TRIP_MS = 3 * 60_000;
const cynoCache = new Map();
function hasCynoIn(systemID, corporationID, characterID) {
  const key = `${systemID}:${corporationID}`;
  const cached = cynoCache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.yes;
  let yes = false;
  try {
    const characters = require("../character/characterState");
    const reader = characters.peekCharacterRecord || characters.getCharacterRecord;
    for (const other of require("./playerBotRuntime").listBots() || []) {
      if (positiveID(other.corporationID) !== corporationID || positiveID(other.characterID) === characterID) continue;
      const record = reader(positiveID(other.characterID)) || {};
      if (positiveID(record.solarSystemID) === systemID) { yes = true; break; }
    }
  } catch (_) { yes = false; }
  if (cynoCache.size > 5_000) cynoCache.clear();
  cynoCache.set(key, { at: Date.now(), yes });
  return yes;
}
// Black ops bridges: a pilot in a covert-capable hull is bridged by a
// corpmate's black ops ship in the same system (8 ly, to a covert cyno).
const BRIDGEABLE_GROUPS = new Set([834, 830, 833, 898, 963, 1202]); // bombers, covert ops, force recon, black ops, T3 cruisers, blockade runners
const BRIDGE_RANGE_LY = 8;
const blackOpsCache = new Map();
function hasBlackOpsIn(systemID, corporationID, characterID) {
  const key = `${systemID}:${corporationID}`;
  const cached = blackOpsCache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.yes;
  let yes = false;
  try {
    // Character records only: no actor sessions are made for the scan.
    const characters = require("../character/characterState");
    const reader = characters.peekCharacterRecord || characters.getCharacterRecord;
    const registry = require("../inventory/itemTypeRegistry");
    for (const other of require("./playerBotRuntime").listBots() || []) {
      if (positiveID(other.corporationID) !== corporationID || positiveID(other.characterID) === characterID) continue;
      const record = reader(positiveID(other.characterID)) || {};
      if (positiveID(record.solarSystemID) !== systemID) continue;
      const type = registry.resolveItemByTypeID(positiveID(record.shipTypeID)) || {};
      if (positiveID(type.groupID) === 898) { yes = true; break; }
    }
  } catch (_) { yes = false; }
  if (blackOpsCache.size > 5_000) blackOpsCache.clear();
  blackOpsCache.set(key, { at: Date.now(), yes });
  return yes;
}

// Docked at both ends, a jump is never seen (the pilot leaves one station
// and is docked at the other), so it is allowed where players are too.
function planJumpTrip(session, currentID, destinationID, corporationID, characterID, watched, nowMs) {
  let range = 0;
  let bridged = false;
  try {
    const type = require("../inventory/itemTypeRegistry").resolveItemByTypeID(positiveID(session.shipTypeID)) || {};
    range = JUMP_HULLS[positiveID(type.groupID)] || 0;
    if (!range && BRIDGEABLE_GROUPS.has(positiveID(type.groupID)) && corporationID && hasBlackOpsIn(currentID, corporationID, characterID)) {
      range = BRIDGE_RANGE_LY;
      bridged = true;
    }
  } catch (_) { range = 0; }
  if (!range || !corporationID) return null;
  let ly = Infinity;
  try {
    const distance = require("../structure/structureJumpBridgeCapacitor").getClientLightYearDistance(currentID, destinationID);
    ly = distance === null || distance === undefined ? Infinity : Number(distance);
  } catch (_) { ly = Infinity; }
  if (!(ly <= range)) return null;
  const dockableID = dockableIn(destinationID, corporationID);
  if (!dockableID || !hasCynoIn(destinationID, corporationID, characterID)) return null;
  return { systemID: destinationID, dockableID, hops: 1, jump: true, bridged, arriveAtMs: nowMs + JUMP_TRIP_MS, path: [currentID, destinationID] };
}

// One navigation step. Returns null to let the live route handle it, or a
// result in advanceSystemRoute's shape (always deferred: the live route
// undocks the bot at the end and completes the task itself).
function step(bot, task, deps = {}) {
  if (!enabled() || !bot || !task) return null;
  const space = deps.space || require("./playerBotSpaceRuntime");
  const progress = task.progress && typeof task.progress === "object" ? task.progress : {};
  const quiet = progress.quiet && typeof progress.quiet === "object" ? progress.quiet : null;
  const session = space.getActorSession(bot);
  const docked = Boolean(session && (session.stationid || session.stationID || session.structureid || session.structureID));
  const watched = deps.watched || watchedSystems();
  const nowMs = deps.nowMs || Date.now();

  if (quiet) {
    // A jump is made docked at both ends, so players nearby do not cancel it.
    const stillQuiet = docked && (quiet.jump === true || !(quiet.path || []).some((systemID) => watched.has(Number(systemID))));
    if (!stillQuiet) {
      return { success: true, deferred: true, delayMs: 1000, progress: { quiet: null, stage: "quiet-cancelled" },
        message: `${bot.characterName} will fly the rest of the route: a player is nearby.` };
    }
    if (nowMs < Number(quiet.arriveAtMs)) {
      return { success: true, deferred: true, delayMs: Math.min(DEFAULTS.recheckMs, Number(quiet.arriveAtMs) - nowMs),
        progress: { quiet, stage: "quiet-transit" },
        message: `${bot.characterName} is travelling to system ${quiet.systemID} (${quiet.hops} jumps, no players on the route).` };
    }
    const transitions = deps.transitions || require("../../space/transitions");
    const moved = transitions.jumpSessionToDockableLocation(session, quiet.dockableID);
    if (moved && moved.success === false) {
      return { success: true, deferred: true, delayMs: 1000, progress: { quiet: null, stage: "quiet-cancelled" },
        message: `${bot.characterName} will fly the route: the quiet arrival was refused (${moved.errorMsg || "unknown"}).` };
    }
    // Docked in the destination system: the route is done. Undocking here
    // only to re-dock at the job's station would fly that hop for nobody.
    if (Number(quiet.systemID) === positiveID(task.payload && task.payload.destinationSystemID)) {
      return { success: true, completed: true,
        result: { destinationSystemID: Number(quiet.systemID), systemIDs: quiet.path || [], hops: Number(quiet.hops) || 0 },
        message: `${bot.characterName} arrived, docked, in system ${quiet.systemID}.` };
    }
    return { success: true, deferred: true, delayMs: 2000, progress: { quiet: null, stage: "quiet-arrived" },
      message: `${bot.characterName} arrived, docked, in system ${quiet.systemID}.` };
  }

  const destinationID = positiveID(task.payload && task.payload.destinationSystemID);
  const currentID = positiveID(session.solarsystemid2 || session.solarsystemid);
  if (!destinationID || !currentID) return null;
  if (currentID === destinationID) {
    // Already docked where the route ends, out of sight: done without undocking.
    if (docked && !watched.has(currentID)) {
      return { success: true, completed: true, result: { destinationSystemID: destinationID, systemIDs: [destinationID], hops: 0 },
        message: `${bot.characterName} is already docked in system ${destinationID}.` };
    }
    return null;
  }
  const corporationID = positiveID(session.corporationID || session.corpid || bot.corporationID);
  // The alliance's Ansiblex bridges shorten the trip on paper too.
  const routeOptions = typeof space.routeOptionsFor === "function" ? space.routeOptionsFor(bot, corporationID) : {};
  const route = space.findStargateRoute(currentID, destinationID, routeOptions);
  if (!route || !route.success) return null;
  // A jump ship in space where players can see it docks in its system first
  // (in plain view), then jumps docked.
  if (!docked && watched.has(currentID)) {
    const jumpPlan = planJumpTrip(session, currentID, destinationID, corporationID, positiveID(bot.characterID), watched, nowMs);
    // Live first: a lit corporation cyno and the jump drive (or a black ops
    // bridge), in plain view (playerBotLiveJumpRuntime); docking and jumping
    // out of sight when that is refused or the cyno does not come.
    if (jumpPlan && !dronesOut(bot, space)) {
      let live = null;
      try { live = (deps.liveJump || require("./playerBotLiveJumpRuntime")).step(bot, session, currentID, destinationID, corporationID, jumpPlan.bridged ? "bridge" : "jump"); } catch (_) { live = null; }
      if (live) return live;
    }
    const hereID = jumpPlan ? dockableIn(currentID, corporationID) : 0;
    if (hereID && !dronesOut(bot, space) && typeof space.dock === "function") {
      const result = space.dock(bot, hereID);
      if (result && result.success) {
        require("./playerBotFeatureLog").note("jumps", "dock-to-jump", `${bot.characterName} in ${currentID}`);
        return { success: true, deferred: true, delayMs: 10_000, progress: { stage: "docking-to-jump" },
          message: `${bot.characterName} is docking to ${jumpPlan.bridged ? "take a black ops bridge" : "jump to a corporation cyno"}.` };
      }
    }
  }
  const trip = (docked && planJumpTrip(session, currentID, destinationID, corporationID, positiveID(bot.characterID), watched, nowMs)) ||
    planQuietTrip(route.systemIDs, { watched, corporationID, nowMs });
  if (!trip) return null;
  if (trip.jump) require("./playerBotFeatureLog").note("jumps", trip.bridged ? "bridge-trip" : "jump-trip", `${bot.characterName} ${currentID} -> ${trip.systemID}`);
  // A ship already in space where no player can see it leaves space at once
  // (docked in its current system, unseen) and makes the trip on paper, so
  // nobody flies gates out of sight. Drones out keep it flying until they
  // are home.
  if (!docked) {
    if (deps.allowFromSpace === false || process.env.EVEJS_PLAYER_BOTS_QUIET_FROM_SPACE === "0") return null;
    const hereID = dockableIn(currentID, corporationID);
    if (!hereID || dronesOut(bot, space)) return null;
    const transitions = deps.transitions || require("../../space/transitions");
    const left = transitions.jumpSessionToDockableLocation(session, hereID);
    if (!left || left.success === false) return null;
  }
  return { success: true, deferred: true, delayMs: Math.min(DEFAULTS.recheckMs, trip.arriveAtMs - nowMs),
    progress: { quiet: trip, stage: "quiet-transit" },
    message: trip.jump
      ? trip.bridged
        ? `${bot.characterName} is bridged by a corporation black ops ship to a covert cyno in system ${trip.systemID}.`
        : `${bot.characterName} is jumping to a corporation cyno in system ${trip.systemID}.`
      : `${bot.characterName} is travelling to system ${trip.systemID} (${trip.hops} jumps, no players on the route)${docked ? "" : "; left space out of sight"}.` };
}

function dronesOut(bot, space) {
  try {
    const attached = space.getActorSpace(bot);
    if (!attached || !attached.scene || !attached.entity) return false;
    return require("./playerBotCombatRuntime").getControlledDrones(attached.scene, attached.entity.itemID).length > 0;
  } catch (_) { return false; }
}

module.exports = { step, planQuietTrip, watchedSystems, playerSystems, enabled, _testing: { dockableIn, neighbours, computeWatched, reset: () => { watchedCache = null; liveCache = null; } } };
