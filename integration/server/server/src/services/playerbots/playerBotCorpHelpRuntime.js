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
// the victim's corporation answer. EVEJS_PLAYER_BOTS_CORP_HELP=0 turns it off.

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
function request(victim, attacker, scene) {
  if (!enabled() || !victim || !attacker || !scene) return null;
  const victimID = positive(victim.characterID);
  const attackerID = positive(attacker.itemID);
  const systemID = positive(scene.systemID);
  const corporationID = positive(victim.corporationID);
  if (!victimID || !attackerID || !systemID || !corporationID) return null;
  const key = `${victimID}:${attackerID}`;
  const now = deps.now();
  if (now - Number(lastCall.get(key) || 0) < CALL_COOLDOWN_MS) return null;
  lastCall.set(key, now);
  if (lastCall.size > 5_000) lastCall.delete(lastCall.keys().next().value);
  let settings = {};
  try { settings = deps.config().get() || {}; } catch (_) { settings = {}; }
  if (settings.enabled === false) return null;
  const limit = Math.max(1, Math.min(10, Number(settings.perIncident) || 4));
  const runtime = deps.bots();
  const roster = typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
  const inSpace = [];
  const docked = [];
  const nearby = [];
  for (const bot of roster) {
    const id = positive(bot.characterID);
    if (!id || id === victimID || positive(bot.corporationID) !== corporationID) continue;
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
  for (const bot of inSpace) {
    if (left <= 0) break;
    if (!armed(bot)) continue;
    if (engageSoon(bot, attackerID)) { sent.inSpace.push(positive(bot.characterID)); left -= 1; }
  }
  for (const bot of docked) {
    if (left <= 0) break;
    if (activeOperation(bot.characterID) || !armed(bot)) continue;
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
    const ranked = nearby.map((entry) => ({ ...entry, jumps: jumpsBetween(entry.here, systemID) }))
      .filter((entry) => entry.jumps <= NEARBY_JUMPS)
      .sort((a, b) => a.jumps - b.jumps);
    for (const { bot } of ranked) {
      if (left <= 0 || !station) break;
      if (activeOperation(bot.characterID) || !armed(bot)) continue;
      let started = null;
      try {
        started = deps.operations().startCombat(bot.characterName, bot.specialty === "piracy" ? "piracy" : "security", {
          autonomous: true, patrolSystemID: systemID, patrolStationID: positive(station.stationID),
        });
      } catch (_) { started = null; }
      if (started && started.success) { sent.nearby.push(positive(bot.characterID)); left -= 1; }
    }
  }
  const total = sent.inSpace.length + sent.docked.length + sent.nearby.length;
  if (total) {
    try {
      deps.logger().info(`[PlayerBots] Corp help for ${victim.characterName || victimID} in ${systemID} against ${attackerID}: ` +
        `${sent.inSpace.length} in space, ${sent.docked.length} undocking, ${sent.nearby.length} coming from nearby.`);
    } catch (_) { /* log only */ }
  }
  return sent;
}

module.exports = { request, enabled, _testing: { deps, lastCall, jumpsBetween } };
