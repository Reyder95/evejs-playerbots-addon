"use strict";

// A bot corporation's structure under attack: the owners answer the way a
// player corporation would.
//
//   alarm      corp chat ("our Astrahus in X is being shot by Y, form up"),
//              and a word for the attacker in local from a pilot on grid
//   defense    security and piracy pilots of the owners, their alliance and
//              their trade-deal partners: in space in the system they lock
//              and shoot the attacker, docked in the system they undock and
//              come, idle within NEARBY_JUMPS they fly in and hold the
//              structure's grid (up to DEFENDERS pilots per alarm)
//   grudge     the attacker's corporation is marked hostile (hunted in low
//              and null security space)
//   war        a player corporation that keeps at it gets a war declaration
//              through the normal war authority (bill and 24 h timer)
//   the timer  a structure knocked into reinforcement gets a defense fleet
//              at its grid shortly before the timer comes out (TIMER_LEAD_MS),
//              owners, alliance and partners, from further away; they hold
//              the grid and fight what comes (proactive engagement)
//
// Only bot corporations' structures; a structure owned by a player
// corporation is the player's to defend. NPC rats shooting a structure bring
// the defense too, without grudges or wars. One alarm per structure every
// ALARM_EVERY_MS. EVEJS_PLAYER_BOTS_STRUCTURE_DEFENSE=0 turns it off.

const ALARM_EVERY_MS = 45_000;
const DEFENDERS = 12;
const NEARBY_JUMPS = 5;
const TIMER_DEFENDERS = 24;
const TIMER_JUMPS = 10;
const TIMER_LEAD_MS = 15 * 60_000;
const TIMER_KEEP_MS = 2 * 60 * 60_000;
const WAR_AFTER_ALARMS = 3;
const PLAYER_CORPORATION_MIN_ID = 98_000_000;
const STORE_PATH = "/_playerBotStructureDefense";
const REINFORCE_STATES = new Set([111, 113]); // armor and hull reinforcement

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  structures: lazy("../structure/structureState"),
  corporations: lazy("../corporation/corporationState"),
  characters: lazy("../character/characterState"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  deals: lazy("./playerBotTradeDealsRuntime"),
  corpHelp: lazy("./playerBotCorpHelpRuntime"),
  grievance: lazy("./playerBotGrievanceRuntime"),
  chat: lazy("./playerBotChatRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  brain: lazy("./playerBotBrainBridge"),
  worldData: lazy("../../space/worldData"),
  logger: lazy("../../utils/logger"),
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  now: () => Date.now(),
};

const lastAlarm = new Map(); // structureID -> ms
let store = null; // { timers: { [structureID]: timer }, alarms: { [`${owner}:${attackerCorp}`]: [ms] } }
const stats = { alarms: 0, defenders: 0, timersDefended: 0, lastAlarm: "" };

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_STRUCTURE_DEFENSE || "1").trim() !== "0";
}

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function load() {
  if (store) return store;
  store = { timers: {}, alarms: {} };
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", STORE_PATH);
    if (result && result.success && result.data && typeof result.data === "object") store = { timers: {}, alarms: {}, ...result.data };
  } catch (_) { /* fresh */ }
  return store;
}

function save() {
  try { deps.repo().write("playerBots", STORE_PATH, store || {}); } catch (_) { /* kept in memory */ }
}

function readCharacter(characterID) {
  const characters = deps.characters();
  const read = characters.peekCharacterRecord || characters.readSharedCharacterRecord || characters.getCharacterRecord;
  return (typeof read === "function" ? read(positive(characterID)) : null) || {};
}

function roster() {
  const runtime = deps.bots();
  return typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
}

// Who shot: a pilot (person or bot) or an NPC.
function attackerOf(entity) {
  const session = entity && entity.session;
  const characterID = positive(entity && (entity.pilotCharacterID || entity.characterID || (session && (session.characterID || session.charid))));
  const record = characterID ? readCharacter(characterID) : {};
  return {
    entityID: positive(entity && entity.itemID),
    characterID,
    corporationID: positive((session && (session.corporationID || session.corpid)) || record.corporationID || (entity && entity.corporationID)),
    allianceID: positive((session && (session.allianceID || session.allianceid)) || record.allianceID || (entity && entity.allianceID)),
    name: String((session && session.characterName) || record.characterName || (entity && (entity.itemName || entity.name)) || "hostile"),
    npc: !characterID,
  };
}

function structureRecord(structureID) {
  try { return deps.structures().getStructureByID(positive(structureID), { refresh: false }) || null; } catch (_) { return null; }
}

function allianceOf(corporationID) {
  try { return positive((deps.corporations().getCorporationRecord(positive(corporationID)) || {}).allianceID); } catch (_) { return 0; }
}

// The owners, their alliance's corporations and their trade-deal partners.
function defendingCorporations(ownerCorporationID) {
  const out = new Set([positive(ownerCorporationID)]);
  const allianceID = allianceOf(ownerCorporationID);
  if (allianceID) {
    try { for (const id of deps.corporations().getAllianceCorporationIDs(allianceID) || []) if (positive(id)) out.add(positive(id)); } catch (_) { /* no alliance list */ }
  }
  try { for (const id of deps.deals().partnersOf(ownerCorporationID) || []) if (positive(id)) out.add(positive(id)); } catch (_) { /* no deals */ }
  return [...out];
}

// A member of the corporation to speak or stand as the victim: one in the
// system first (in space, then docked), else anyone.
function memberOf(corporationID, systemID) {
  let docked = null;
  let any = null;
  for (const bot of roster()) {
    if (positive(bot.corporationID) !== positive(corporationID) || bot.status === "paused") continue;
    any ||= bot;
    const record = readCharacter(bot.characterID);
    if (positive(record.solarSystemID) !== positive(systemID)) continue;
    if (positive(record.stationID || record.structureID)) docked ||= bot;
    else return bot;
  }
  return docked || any;
}

function friendly(owner, attacker) {
  if (!attacker.corporationID) return false;
  if (attacker.corporationID === owner) return true;
  const ownerAlliance = allianceOf(owner);
  return Boolean(ownerAlliance && attacker.allianceID && ownerAlliance === attacker.allianceID);
}

function alarmChat(speaker, attacker, structure, systemID) {
  const values = { structure: String(structure.itemName || "our structure"), attackerName: attacker.name, systemID,
    attackerCharacterID: attacker.characterID || 0 };
  try { deps.chat().onStructureAttacked(speaker, values); } catch (_) { /* chat is best effort */ }
}

function sendDefense(victim, attackerEntity, scene, owner, structureID, limit, jumps, label, extra = {}) {
  try {
    const sent = deps.corpHelp().request(victim, attackerEntity, scene, {
      corporationIDs: defendingCorporations(owner), limit, nearbyJumps: jumps, patrolStructureID: structureID, label, ...extra,
    });
    return sent ? sent.inSpace.length + sent.docked.length + sent.nearby.length : 0;
  } catch (_) { return 0; }
}

// A player corporation that keeps shooting the structure gets a war; every
// attack marks it hostile.
function escalate(owner, attacker, victim, systemID, now) {
  if (attacker.npc || !attacker.corporationID || attacker.corporationID < PLAYER_CORPORATION_MIN_ID) return { hostile: false, war: false };
  let hostile = false;
  try {
    hostile = Boolean(deps.grievance().recordAggression({ victimCharacterID: victim.characterID, attackerCharacterID: attacker.characterID, systemID, whenMs: now }));
  } catch (_) { hostile = false; }
  const data = load();
  const key = `${owner}:${attacker.corporationID}`;
  const recent = (data.alarms[key] || []).filter((at) => now - at < 24 * 60 * 60_000);
  recent.push(now);
  data.alarms[key] = recent.slice(-10);
  let war = false;
  if (recent.length >= WAR_AFTER_ALARMS) {
    try { war = deps.grievance().markRivalWar(owner, attacker.corporationID, "structure attacked") === true; } catch (_) { war = false; }
  }
  save();
  return { hostile, war };
}

// From the damage hook: a structure took damage from `attackerEntity`.
function onStructureDamaged(scene, attackerEntity, structureEntity, whenMs = Date.now()) {
  if (!enabled() || !scene || !structureEntity) return null;
  const structureID = positive(structureEntity.itemID);
  if (!structureID) return null;
  const now = Number(whenMs) || deps.now();
  if (now - Number(lastAlarm.get(structureID) || 0) < ALARM_EVERY_MS) {
    noteTimer(structureEntity, null, now);
    return null;
  }
  const structure = structureRecord(structureID) || {};
  const owner = positive(structure.ownerCorpID || structure.ownerID || structureEntity.ownerID || structureEntity.corporationID);
  let botOwned = false;
  try { botOwned = owner && deps.styles().isBotCorporation(owner); } catch (_) { botOwned = false; }
  if (!botOwned) return null;
  const attacker = attackerOf(attackerEntity);
  if (!attacker.entityID || friendly(owner, attacker)) return null;
  lastAlarm.set(structureID, now);
  if (lastAlarm.size > 5_000) lastAlarm.delete(lastAlarm.keys().next().value);
  const systemID = positive(scene.systemID || structure.solarSystemID);
  const victim = memberOf(owner, systemID);
  if (!victim) return null;
  const name = String(structure.itemName || structureEntity.itemName || `structure ${structureID}`);
  const sent = sendDefense(victim, attackerEntity, scene, owner, structureID, DEFENDERS, NEARBY_JUMPS, `Structure defense (${name})`);
  const escalation = escalate(owner, attacker, victim, systemID, now);
  alarmChat(victim, attacker, { ...structure, itemName: name }, systemID);
  try {
    deps.brain().noteEvent("structure-attacked", { corporationID: owner, structureID, structureName: name, systemID,
      attackerCharacterID: attacker.characterID, attackerCorporationID: attacker.corporationID, attackerName: attacker.name,
      npc: attacker.npc, defenders: sent, war: escalation.war });
  } catch (_) { /* the brain is optional */ }
  noteTimer(structureEntity, { owner, attacker, systemID, name }, now);
  stats.alarms += 1;
  stats.defenders += sent;
  stats.lastAlarm = `${name} in ${systemID} by ${attacker.name}: ${sent} defenders${escalation.war ? ", war queued" : ""}`;
  try { deps.logger().info(`[PlayerBots] Structure ${name} (${structureID}) of corporation ${owner} attacked by ${attacker.name} in ${systemID}: ${sent} defenders sent${escalation.war ? ", war queued" : ""}.`); } catch (_) { /* log only */ }
  return { sent, ...escalation };
}

// A structure knocked into reinforcement: remember its timer.
function noteTimer(structureEntity, info, now) {
  const state = positive(structureEntity.state);
  const endsAt = Number(structureEntity.stateEndsAt) || 0;
  if (!REINFORCE_STATES.has(state) || !(endsAt > now)) return;
  const id = String(positive(structureEntity.itemID));
  const data = load();
  const existing = data.timers[id];
  if (existing && Number(existing.endsAt) === endsAt) return;
  const structure = structureRecord(id) || {};
  data.timers[id] = {
    structureID: positive(id),
    endsAt,
    owner: positive((info && info.owner) || (existing && existing.owner) || structure.ownerCorpID),
    systemID: positive((info && info.systemID) || (existing && existing.systemID) || structure.solarSystemID),
    name: String((info && info.name) || (existing && existing.name) || structure.itemName || `structure ${id}`),
    attackerCorporationID: positive(info && info.attacker && info.attacker.corporationID) || positive(existing && existing.attackerCorporationID),
    dispatched: false,
  };
  save();
}

// Each reaction beat (cheap): defense fleets for timers coming out soon.
function tickTimers(now = Date.now()) {
  if (!enabled()) return 0;
  const data = load();
  let dispatched = 0;
  let changed = false;
  for (const [id, timer] of Object.entries(data.timers)) {
    if (now > Number(timer.endsAt) + TIMER_KEEP_MS) { delete data.timers[id]; changed = true; continue; }
    if (timer.dispatched || now < Number(timer.endsAt) - TIMER_LEAD_MS) continue;
    timer.dispatched = true;
    changed = true;
    const victim = memberOf(timer.owner, timer.systemID);
    if (!victim) continue;
    // The defense forms on the structure's grid: the structure stands in as
    // the "attacker" the responders head for.
    const marker = { itemID: positive(timer.structureID) };
    const sent = sendDefense(victim, marker, { systemID: timer.systemID }, timer.owner, positive(timer.structureID), TIMER_DEFENDERS, TIMER_JUMPS,
      `Timer defense (${timer.name})`, { holdOnly: true });
    dispatched += sent;
    stats.timersDefended += 1;
    try { deps.chat().onStructureTimer(victim, { structure: timer.name, systemID: timer.systemID }); } catch (_) { /* chat is best effort */ }
    try { deps.brain().noteEvent("structure-timer", { corporationID: timer.owner, structureID: timer.structureID, structureName: timer.name, systemID: timer.systemID, endsAt: timer.endsAt, defenders: sent }); } catch (_) { /* optional */ }
  }
  if (changed) save();
  return dispatched;
}

function status() {
  return { enabled: enabled(), ...stats, timers: Object.keys(load().timers).length };
}

module.exports = {
  onStructureDamaged,
  tickTimers,
  status,
  _testing: { deps, stats, lastAlarm, attackerOf, defendingCorporations, memberOf, reset() { lastAlarm.clear(); store = { timers: {}, alarms: {} }; Object.assign(stats, { alarms: 0, defenders: 0, timersDefended: 0, lastAlarm: "" }); } },
};
