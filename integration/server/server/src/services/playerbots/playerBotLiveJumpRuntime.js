"use strict";

// Live jumps where players can see them (Luna, 2026-12-07): a jump freighter
// or black ops ship in space in a watched system asks its corporation for a
// cyno in the destination (the capital runtime's cyno pilots light it: a
// cheap frigate with a Cynosural Field Generator, in a fleet), then jumps to
// it with the game's own jump drive. A pilot in a covert-capable hull with a
// corporation black ops ship in space in the same system is bridged: the
// black ops pilot opens its jump portal to the cyno and the passenger warps
// to it and jumps through.
//
// Every step is the game's own command (CmdJumpToFleetModuleBeacon,
// CmdBridgeToFleetModuleBeacon, CmdJumpThroughFleet); a refusal is logged and
// the pilot falls back to docking and jumping out of sight (quiet travel).
// Waiting for a cyno is capped at CYNO_WAIT_MS.

const lazy = (path) => () => require(path);
const deps = {
  capital: lazy("./playerBotCapitalRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  bots: lazy("./playerBotRuntime"),
  characters: lazy("../character/characterState"),
  registry: lazy("../inventory/itemTypeRegistry"),
  logger: lazy("../../utils/logger"),
  beyonce: () => new (require("../ship/beyonceService"))(),
  now: () => Date.now(),
};

const CYNO_WAIT_MS = 5 * 60_000;
const PORTAL_RANGE_METERS = 5_000;
const BLACK_OPS_GROUP = 898;
const JUMP_FREIGHTER_GROUP = 902;
const waits = new Map(); // characterID -> { destinationID, since }
const stats = { cynoJumps: 0, bridges: 0, refusals: 0, timeouts: 0, last: "" };

const positive = (value) => { const n = Math.trunc(Number(value)); return Number.isSafeInteger(n) && n > 0 ? n : 0; };

function log(level, text) {
  stats.last = text;
  require("./playerBotFeatureLog").note("live-jumps", level === "warn" ? "refused" : "event", text, level);
  try { deps.logger()[level](`[PlayerBots] Live jump: ${text}`); } catch (_) { /* quiet */ }
}

function groupOf(typeID) {
  try { return positive((deps.registry().resolveItemByTypeID(positive(typeID)) || {}).groupID); } catch (_) { return 0; }
}

function readRecord(characterID) {
  try {
    const characters = deps.characters();
    const reader = characters.peekCharacterRecord || characters.getCharacterRecord;
    return reader(positive(characterID)) || {};
  } catch (_) { return {}; }
}

function surfaceDistance(left, right) {
  const a = (left && left.position) || {};
  const b = (right && right.position) || {};
  const centre = Math.hypot((Number(a.x) || 0) - (Number(b.x) || 0), (Number(a.y) || 0) - (Number(b.y) || 0), (Number(a.z) || 0) - (Number(b.z) || 0));
  return Math.max(0, centre - (Number(left && left.radius) || 0) - (Number(right && right.radius) || 0));
}

// A corporation black ops ship in space in this system: { bot, record } or null.
function blackOpsInSpace(corporationID, systemID, exceptID) {
  try {
    for (const other of deps.bots().listBots() || []) {
      if (positive(other.corporationID) !== corporationID || positive(other.characterID) === exceptID) continue;
      const record = readRecord(other.characterID);
      if (positive(record.solarSystemID) !== systemID || positive(record.stationID) || positive(record.structureID)) continue;
      if (groupOf(record.shipTypeID) === BLACK_OPS_GROUP) return { bot: other, record };
    }
  } catch (_) { /* none */ }
  return null;
}

// The lit cyno of the corporation in the destination, or null (and asks for one).
function litCyno(corporationID, destinationID) {
  const capital = deps.capital();
  const cyno = capital._testing && capital._testing.cynos ? capital._testing.cynos.get(corporationID) : null;
  if (cyno && positive(cyno.systemID) === destinationID && cyno.litAt) return cyno;
  if (!cyno || positive(cyno.systemID) !== destinationID) {
    try { capital.requestCyno(corporationID, destinationID); } catch (_) { /* no cyno pilot */ }
  }
  return null;
}

// One step. Returns a route result (deferred), or null to fall back.
// kind: "jump" (jump freighter or black ops) or "bridge" (covert hull).
function step(bot, session, currentID, destinationID, corporationID, kind) {
  const id = positive(bot && bot.characterID);
  if (!id || !corporationID) return null;
  const now = deps.now();
  const wait = waits.get(id);
  if (!wait || wait.destinationID !== destinationID) waits.set(id, { destinationID, since: now });
  else if (now - wait.since > CYNO_WAIT_MS) {
    waits.delete(id);
    stats.timeouts += 1;
    log("info", `${bot.characterName} waited too long for a cyno in ${destinationID}; jumping docked instead.`);
    return null;
  }
  if (waits.size > 5_000) waits.clear();
  const cyno = litCyno(corporationID, destinationID);
  if (!cyno) {
    return { success: true, deferred: true, delayMs: 15_000, progress: { stage: "waiting-for-cyno", destinationSystemID: destinationID },
      message: `${bot.characterName} is waiting for a corporation cyno in system ${destinationID}.` };
  }
  const capital = deps.capital();
  const beyonce = deps.beyonce();
  try {
    if (kind === "jump") {
      const cynoBot = deps.bots().getBotByCharacterID(positive(cyno.pilotID));
      capital.ensureFleet(cynoBot || bot, cynoBot ? id : positive(cyno.pilotID));
      beyonce.Handle_CmdJumpToFleetModuleBeacon([positive(cyno.pilotID), 0, destinationID], session);
      waits.delete(id);
      stats.cynoJumps += 1;
      log("info", `${bot.characterName} jumped to the corporation cyno in ${destinationID} (in view).`);
      return { success: true, deferred: true, delayMs: 10_000, progress: { stage: "cyno-jump", destinationSystemID: destinationID },
        message: `${bot.characterName} jumped to the corporation cyno in system ${destinationID}.` };
    }
    // Bridge: the black ops pilot opens the portal; the passenger warps to
    // the black ops ship and jumps through.
    const blackOps = blackOpsInSpace(corporationID, currentID, id);
    if (!blackOps) return null;
    const blackOpsID = positive(blackOps.bot.characterID);
    const blackOpsShipID = positive(blackOps.record.shipID);
    const blackOpsSession = deps.space().getActorSession(blackOps.bot);
    capital.ensureFleet(blackOps.bot, id);
    capital.ensureFleet(blackOps.bot, positive(cyno.pilotID));
    const attached = deps.space().getActorSpace(bot);
    const portal = attached && attached.scene && attached.scene.getEntityByID(blackOpsShipID);
    if (!portal) return null;
    const distance = surfaceDistance(attached.entity, portal);
    if (distance > PORTAL_RANGE_METERS) {
      const warped = deps.space().warp(bot, blackOpsShipID);
      return { success: true, deferred: true, delayMs: 10_000, progress: { stage: "to-bridge", destinationSystemID: destinationID },
        message: warped && warped.success ? `${bot.characterName} is warping to the corporation black ops ship for a bridge.` : `${bot.characterName} is waiting to reach the black ops ship.` };
    }
    try { beyonce.Handle_CmdBridgeToFleetModuleBeacon([positive(cyno.pilotID), 0, destinationID], blackOpsSession); } catch (error) {
      // Already open is fine; anything else is a refusal.
      if (!/already active/i.test(String(error && error.message || error))) throw error;
    }
    beyonce.Handle_CmdJumpThroughFleet([blackOpsID, blackOpsShipID, 0, destinationID], session);
    waits.delete(id);
    stats.bridges += 1;
    log("info", `${bot.characterName} was bridged by ${blackOps.bot.characterName}'s black ops ship to ${destinationID} (in view).`);
    return { success: true, deferred: true, delayMs: 10_000, progress: { stage: "bridged", destinationSystemID: destinationID },
      message: `${bot.characterName} was bridged to system ${destinationID} by a corporation black ops ship.` };
  } catch (error) {
    waits.delete(id);
    stats.refusals += 1;
    log("warn", `${kind} for ${bot.characterName} to ${destinationID} refused: ${String(error && error.message || error).slice(0, 160)}; jumping docked instead.`);
    return null;
  }
}

function summary() { return { ...stats, waiting: waits.size }; }

module.exports = { step, summary, JUMP_FREIGHTER_GROUP, BLACK_OPS_GROUP, _testing: { deps, waits, reset() { waits.clear(); Object.assign(stats, { cynoJumps: 0, bridges: 0, refusals: 0, timeouts: 0, last: "" }); } } };
