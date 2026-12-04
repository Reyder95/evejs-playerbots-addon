"use strict";

// A player calls for security in chat. "security", "under attack", "tackled"
// or "need backup" in local or corp chat brings the security pilots of the
// player's own corporation and alliance:
//   - those in space in the system shoot what is attacking the player (pirate
//     NPCs near the player's ship, and ships that have it locked and may
//     legally be shot), or warp to the player when nothing hostile is in
//     sight yet;
//   - one of them answers in chat;
//   - the corporation forms a defence gang from pilots nearby
//     (playerBotGangRuntime), for the ones docked or a few jumps out.
// A player gets one response a minute. EVEJS_PLAYER_BOTS_SECURITY_CALL=0
// turns it off.

const CALL = /\bsecurity\b|under\s+attack|\btackled\b|need(?:s|ing)?\s+(?:back\s?up|help)|\bbackup\b.*\b(?:now|please|here)\b/i;
const EVERY_MS = 60_000;
const MAX_RESPONDERS = 8;
const NEAR_METERS = 150_000;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  characters: lazy("../character/characterState"),
  sessions: lazy("../chat/sessionRegistry"),
  spaceRuntime: lazy("../../space/runtime"),
  space: lazy("./playerBotSpaceRuntime"),
  policy: lazy("./playerBotCombatPolicy"),
  combat: lazy("./playerBotCombatRuntime"),
  fightBack: lazy("./playerBotFightBackRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  gangs: lazy("./playerBotGangRuntime"),
  chat: lazy("./playerBotChatRuntime"),
  corporations: lazy("../corporation/corporationState"),
  logger: lazy("../../utils/logger"),
};
const lastCall = new Map(); // player characterID -> ms
const stats = { calls: 0, responders: 0, engaged: 0, warped: 0, gangs: 0 };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_SECURITY_CALL || "1").trim() !== "0";
}

function isCall(message) {
  return CALL.test(String(message || ""));
}

function allianceOf(corporationID) {
  try { return positive((deps.corporations().getCorporationRecord(positive(corporationID)) || {}).allianceID); } catch (_) { return 0; }
}

function distance(a, b) {
  const p = (a && a.position) || {};
  const q = (b && b.position) || {};
  return Math.hypot((p.x || 0) - (q.x || 0), (p.y || 0) - (q.y || 0), (p.z || 0) - (q.z || 0));
}

// What is attacking the player: pirate NPCs near its ship, then ships that
// have it locked.
function hostilesOn(scene, ship, playerCorporationID) {
  const out = [];
  if (!scene || !ship) return out;
  const entities = scene.dynamicEntities instanceof Map ? scene.dynamicEntities.values() : [];
  for (const entity of entities) {
    if (!entity || positive(entity.itemID) === positive(ship.itemID)) continue;
    const away = distance(entity, ship);
    if (away > NEAR_METERS) continue;
    let pirate = false;
    try { pirate = deps.policy().isPirateNpc(entity); } catch (_) { pirate = false; }
    if (pirate) { out.push({ entity, away, npc: true }); continue; }
    if (String(entity.kind || "").toLowerCase() !== "ship" || !entity.session) continue;
    if (positive(entity.session.corporationID || entity.session.corpid) === playerCorporationID) continue;
    let locked = false;
    try { locked = typeof scene.getTargetsForEntity === "function" && scene.getTargetsForEntity(entity).map(Number).includes(positive(ship.itemID)); } catch (_) { locked = false; }
    if (locked) out.push({ entity, away, npc: false });
  }
  return out.sort((left, right) => Number(right.npc) - Number(left.npc) || left.away - right.away);
}

// Returns { answered, responders, engaged, warped } or null when it was not a call.
function onPlayerMessage(details = {}) {
  if (!enabled() || !isCall(details.message)) return null;
  const playerID = positive(details.authorCharacterID);
  const now = Date.now();
  if (!playerID || now - Number(lastCall.get(playerID) || 0) < EVERY_MS) return null;
  lastCall.set(playerID, now);
  if (lastCall.size > 2_000) lastCall.delete(lastCall.keys().next().value);
  stats.calls += 1;

  const session = deps.sessions().findSessionByCharacterID(playerID);
  const player = deps.characters().getCharacterRecord(playerID) || {};
  const systemID = positive(details.systemID || (session && (session.solarsystemid2 || session.solarsystemid)) || player.solarSystemID);
  const corporationID = positive((session && (session.corporationID || session.corpid)) || player.corporationID);
  const allianceID = allianceOf(corporationID);
  if (!systemID || !corporationID) return { answered: false, responders: 0 };

  let scene = null;
  let ship = null;
  try {
    scene = session && session._space ? deps.spaceRuntime().getSceneForSession(session) : null;
    ship = scene ? scene.getShipEntityForSession(session) : null;
  } catch (_) { scene = null; ship = null; }
  const hostiles = hostilesOn(scene, ship, corporationID);

  const friendly = (bot) => positive(bot.corporationID) === corporationID || (allianceID && allianceOf(bot.corporationID) === allianceID);
  const here = (typeof details.botsInSystem === "function" ? details.botsInSystem(systemID) : [])
    .filter((bot) => ["security", "sovereignty"].includes(bot.specialty) && friendly(bot) && bot.status !== "paused" && bot.autonomyPaused !== true)
    .slice(0, MAX_RESPONDERS * 3);
  let responders = 0;
  let engaged = 0;
  let warped = 0;
  let speaker = null;
  for (const bot of here) {
    if (responders >= MAX_RESPONDERS) break;
    let attached = null;
    try { attached = deps.space().getActorSpace(bot); } catch (_) { attached = null; }
    if (!attached || !attached.entity || !attached.scene) continue; // docked: the gang below brings them
    responders += 1;
    speaker ||= bot;
    let fought = false;
    for (const hostile of hostiles.slice(0, 3)) {
      const targetID = positive(hostile.entity.itemID);
      if (!hostile.npc) {
        let allowed = null;
        try { allowed = deps.combat().authorizeFleetAttackTarget(bot, hostile.entity, attached.scene); } catch (_) { allowed = null; }
        if (!allowed || !allowed.success) continue;
      }
      try { deps.operations().setDefensiveCombatTarget(positive(bot.characterID), targetID, "answering a call for security"); } catch (_) { /* not on a patrol */ }
      let result = null;
      try { result = deps.fightBack().engage(bot, targetID, { force: true }); } catch (_) { result = null; }
      if (result && result.engaged) { fought = true; break; }
      // Not on its grid yet: warp to the fight.
      try { deps.space().warp(bot, targetID); fought = true; break; } catch (_) { /* next hostile */ }
    }
    if (fought) { engaged += 1; continue; }
    if (ship) {
      try { deps.space().warp(bot, positive(ship.itemID)); warped += 1; } catch (_) { /* busy or in warp */ }
    }
  }
  // Pilots docked or a few jumps out come as a defence gang.
  let gang = null;
  try { gang = deps.gangs().defend(corporationID, systemID, hostiles.find((row) => !row.npc) ? positive((hostiles.find((row) => !row.npc).entity.session || {}).characterID) : 0); } catch (_) { gang = null; }
  if (gang) stats.gangs += 1;
  speaker ||= here[0] || null;
  if (speaker) {
    try {
      deps.chat().onMentioned(speaker, { authorCharacterID: playerID, message: String(details.message || ""), local: details.local || [] }).catch(() => {});
    } catch (_) { /* chat never blocks the response */ }
  }
  stats.responders += responders;
  stats.engaged += engaged;
  stats.warped += warped;
  try {
    deps.logger().info(`[PlayerBots] Security call by ${playerID} in system ${systemID}: ${responders} responder(s), ${engaged} engaging, ${warped} warping to the caller, ${hostiles.length} hostile(s) seen${gang ? ", defence gang formed" : ""}.`);
  } catch (_) { /* logging is a bonus */ }
  return { answered: Boolean(speaker), responders, engaged, warped, gang: Boolean(gang) };
}

module.exports = { isCall, onPlayerMessage, status: () => ({ enabled: enabled(), ...stats }), _testing: { deps, lastCall, hostilesOn, stats } };
