"use strict";

// Corp help: when a bot is shot, by a pilot or by rats, its corporation's
// security and piracy pilots come.
//
//   in the system, in space, on any job   lock the attacker and fight (a
//                                          combat job takes it as its
//                                          defensive target)
//   docked in the system, armed           undock and go after the attacker
//   within 2 jumps, idle, armed           patrol the victim's system (they
//                                          arrive and fight what is there)
//
// At most `perIncident` (local defense setting, 4) responders per attacker,
// nearest first, one call per victim and attacker every 60 s. Only pilots of
// the victim's corporation answer. They shoot only where it is lawful
// (lawful(): no CONCORD for it); otherwise they stay out of it.
// EVEJS_PLAYER_BOTS_CORP_HELP=0 turns it off.

const CALL_COOLDOWN_MS = 60_000;
const NEARBY_JUMPS = 2;
const RETRY_ENGAGE_MS = [6_000, 15_000, 30_000];
const lastCall = new Map(); // `${victimID}:${attackerID}` -> ms

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  fightBack: lazy("./playerBotFightBackRuntime"),
  characters: lazy("../character/characterState"),
  worldData: lazy("../../space/worldData"),
  config: lazy("./playerBotLocalDefenseConfig"),
  logger: lazy("../../utils/logger"),
  policy: lazy("./playerBotCombatPolicy"),
  life: lazy("./playerBotLifeRuntime"),
  crimewatch: lazy("../security/crimewatchState"),
  wars: lazy("../corporation/warRuntimeState"),
  now: () => Date.now(),
  later: (fn, ms) => { const timer = setTimeout(fn, ms); if (timer.unref) timer.unref(); return timer; },
};

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_CORP_HELP || "1").trim() !== "0";
}

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function record(characterID) {
  const chars = deps.characters();
  const read = chars.peekCharacterRecord || chars.readSharedCharacterRecord || chars.getCharacterRecord;
  return (typeof read === "function" ? read(positive(characterID)) : null) || {};
}

function activeOperation(characterID) {
  const operations = deps.operations();
  const operation = typeof operations.peekOperation === "function" ? operations.peekOperation(characterID) : operations.getOperation(characterID);
  return operation && ["active", "holding"].includes(operation.status) ? operation : null;
}

function armed(bot) {
  try { return deps.operations().hasRoleShipFit(bot, bot.specialty) === true; } catch (_) { return false; }
}

function jumpsBetween(fromSystemID, toSystemID) {
  if (fromSystemID === toSystemID) return 0;
  try {
    const route = deps.space().findStargateRoute(fromSystemID, toSystemID);
    return route && route.success ? Math.max(0, route.systemIDs.length - 1) : Infinity;
  } catch (_) { return Infinity; }
}

// May this responder shoot the attacker without CONCORD coming for it?
// Rats, low and null security, criminals and suspects, and war targets.
// Loyal pilots answer; fickle ones sometimes do not (playerBotLifeRuntime).
function answers(bot) {
  try { return Math.random() < 0.35 + 0.65 * deps.life().loyalty(bot); } catch (_) { return true; }
}

function lawful(responder, attacker, scene) {
  try {
    const policy = deps.policy();
    if (policy.isPirateNpc(attacker)) return true;
    if (!attacker || !attacker.session) return false; // a navy, CONCORD or other NPC
    const system = deps.worldData().getSolarSystemByID(positive(scene && scene.systemID)) || {};
    if (Number.isFinite(Number(system.security)) && Number(system.security) < 0.45) return true;
    const targetID = positive(policy.resolveEntityCharacterID(attacker));
    if (!targetID) return false;
    const crimes = deps.crimewatch();
    if (crimes.isCharacterCriminal(targetID) === true || crimes.isCharacterSuspect(targetID) === true) return true;
    return deps.wars().areCharactersLegalWarOpponents(positive(responder && responder.characterID), targetID) === true;
  } catch (_) { return false; }
}

// Lock and fight now, and again a few times while the responder closes in
// (a docked one is still undocking on the first try).
function engageSoon(responder, attackerID) {
  const attempt = () => {
    try {
      const operation = activeOperation(responder.characterID);
      if (operation && operation.kind === "combat") deps.operations().setDefensiveCombatTarget(responder.characterID, attackerID, "answering a corp mate's call for help");
      return deps.fightBack().engage(responder, attackerID, { force: true }).engaged === true;
    } catch (_) { return false; }
  };
  const first = attempt();
  for (const ms of RETRY_ENGAGE_MS) deps.later(attempt, ms);
  return first;
}

// The victim (a bot in space) was shot by `attacker` (a ship or an NPC) in
// `scene`. Returns the responders sent, by how they come.
// options (a structure under attack): corporationIDs (who may answer, the
// victim's corporation by default), limit, nearbyJumps, patrolStructureID
// (where the nearby ones go), label (for the log).
function request(victim, attacker, scene, options = {}) {
  if (!enabled() || !victim || !attacker || !scene) return null;
  const victimID = positive(victim.characterID);
  const attackerID = positive(attacker.itemID);
  const systemID = positive(scene.systemID);
  const corporationID = positive(victim.corporationID);
  if (!victimID || !attackerID || !systemID || !corporationID) return null;
  const corporations = new Set([corporationID, ...(Array.isArray(options.corporationIDs) ? options.corporationIDs.map(positive).filter(Boolean) : [])]);
  const nearbyJumps = Math.max(0, Math.min(10, Number(options.nearbyJumps) || NEARBY_JUMPS));
  const key = `${victimID}:${attackerID}`;
  const now = deps.now();
  if (now - Number(lastCall.get(key) || 0) < CALL_COOLDOWN_MS) return null;
  lastCall.set(key, now);
  if (lastCall.size > 5_000) lastCall.delete(lastCall.keys().next().value);
  let settings = {};
  try { settings = deps.config().get() || {}; } catch (_) { settings = {}; }
  if (settings.enabled === false) return null;
  const limit = Math.max(1, Math.min(30, Number(options.limit) || Number(settings.perIncident) || 4));
  const runtime = deps.bots();
  const roster = typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
  const inSpace = [];
  const docked = [];
  const nearby = [];
  for (const bot of roster) {
    const id = positive(bot.characterID);
    if (!id || id === victimID || !corporations.has(positive(bot.corporationID))) continue;
    if (!["security", "piracy"].includes(bot.specialty) || bot.status === "paused" || bot.autonomyPaused === true) continue;
    const character = record(id);
    const here = positive(character.solarSystemID);
    if (!here) continue;
    const isDocked = positive(character.stationID || character.structureID) > 0;
    if (here === systemID) {
      (isDocked ? docked : inSpace).push(bot);
      continue;
    }
    nearby.push({ bot, here });
  }
  const sent = { inSpace: [], docked: [], nearby: [] };
  let left = limit;
  // Holding a grid (a structure timer): everyone flies in and patrols it;
  // nobody is told to shoot the "attacker" (the structure itself).
  if (options.holdOnly === true) {
    for (const bot of [...inSpace, ...docked]) nearby.unshift({ bot, here: systemID });
    inSpace.length = 0;
    docked.length = 0;
  }
  for (const bot of inSpace) {
    if (left <= 0) break;
    if (!armed(bot) || !lawful(bot, attacker, scene) || !answers(bot)) continue;
    if (engageSoon(bot, attackerID)) { sent.inSpace.push(positive(bot.characterID)); left -= 1; }
  }
  for (const bot of docked) {
    if (left <= 0) break;
    if (activeOperation(bot.characterID) || !armed(bot) || !lawful(bot, attacker, scene) || !answers(bot)) continue;
    try {
      const out = deps.space().undock(bot, { allowOverCapacityDeparture: true });
      if (!out || out.success === false) continue;
    } catch (_) { continue; }
    engageSoon(bot, attackerID);
    sent.docked.push(positive(bot.characterID));
    left -= 1;
  }
  if (left > 0 && nearby.length) {
    const station = (deps.worldData().getStationsForSystem(systemID) || [])[0];
    // A system with no NPC station: the attacked structure is the base.
    const baseID = positive(station && station.stationID) || positive(options.patrolStructureID);
    // Path-finding is the cost here: only the closest few candidates by a
    // cheap first cut are routed.
    const ranked = nearby.slice(0, 200).map((entry) => ({ ...entry, jumps: jumpsBetween(entry.here, systemID) }))
      .filter((entry) => entry.jumps <= nearbyJumps)
      .sort((a, b) => a.jumps - b.jumps);
    for (const { bot } of ranked) {
      if (left <= 0 || !baseID) break;
      if (activeOperation(bot.characterID) || !armed(bot)) continue;
      let started = null;
      try {
        started = deps.operations().startCombat(bot.characterName, bot.specialty === "piracy" ? "piracy" : "security", {
          autonomous: true, patrolSystemID: systemID, patrolStationID: baseID,
          ...(positive(options.patrolStructureID) ? { patrolStructureID: positive(options.patrolStructureID) } : {}),
        });
      } catch (_) { started = null; }
      if (started && started.success) { sent.nearby.push(positive(bot.characterID)); left -= 1; }
    }
  }
  const total = sent.inSpace.length + sent.docked.length + sent.nearby.length;
  if (total) {
    try {
      deps.logger().info(`[PlayerBots] ${options.label || "Corp help"} for ${victim.characterName || victimID} in ${systemID} against ${attackerID}: ` +
        `${sent.inSpace.length} in space, ${sent.docked.length} undocking, ${sent.nearby.length} coming from nearby.`);
    } catch (_) { /* log only */ }
  }
  return sent;
}

module.exports = { request, enabled, lawful, _testing: { deps, lastCall, jumpsBetween } };
