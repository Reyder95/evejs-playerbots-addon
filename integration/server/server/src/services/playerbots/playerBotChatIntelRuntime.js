"use strict";

// Intel and threats in players' chat (local, corp, private, fleet), acted on
// like a player corporation would:
//
//   "reds in Jita", "gang +10 in 4-07MU", "camp on the Rancer gate"
//        the bot corporations that heard it (local: those with pilots in the
//        system; corp chat, a private chat or fleet chat: the bots'
//        corporations) log the sighting for the brain; within HOME_JUMPS of
//        home their miners in that system leave it, and up to PATROLLERS
//        idle security pilots go and patrol it
//   "coming for your Astrahus", "we'll hit your Fortizar tonight"
//        the threatened corporation (the one whose bots heard it, or whose
//        structure's name was said) moves up to GUARDS pilots onto the grid
//        of its structures (those in the named system, else its nearest
//        ones) to hold them
//
// One reaction per corporation and system every COOLDOWN_MS. Trade talk
// (WTS/WTB) is the brain's: its trade_deal tool answers it.
// EVEJS_PLAYER_BOTS_CHAT_INTEL=0 turns it off.

const COOLDOWN_MS = 5 * 60_000;
const HOME_JUMPS = 5;
const PATROLLERS = 4;
const GUARDS = 6;
const HOSTILE_WORDS = /\b(reds?|neuts?|neutrals?|hostiles?|enemy|enemies|gang|fleet|camp(?:ed|ing|ers?)?|hot ?drop|cyno|bombers?|blops|dreads?|titans?|supers?|carriers?|hunters?|gankers?|pirates?|spike|\+\s?\d{1,3})\b/i;
const STRUCTURE_THREAT = /\b(coming for|gonna|going to|will|we'?ll|about to|incoming to|bash(?:ing)?|hit(?:ting)?|attack(?:ing)?|reinforc(?:e|ing)|ref(?:fing)?|shoot(?:ing)?|kill(?:ing)?|take down|siege)\b[^.!?]{0,40}\b(your|ur|their|the|ya)\b[^.!?]{0,20}\b(astrahus|fortizar|keepstar|raitaru|azbel|sotiyo|athanor|tatara|citadel|structure|station|ihub|tcu|hub|refinery|ec)\b/i;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  worldData: lazy("../../space/worldData"),
  characters: lazy("../character/characterState"),
  operations: lazy("./playerBotOperationRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  structures: lazy("../structure/structureState"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  fightBack: lazy("./playerBotFightBackRuntime"),
  corpHelp: lazy("./playerBotCorpHelpRuntime"),
  brain: lazy("./playerBotBrainBridge"),
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
};

let systemIndex = null; // lowercased name -> systemID
const lastReaction = new Map(); // `${corporationID}:${systemID}:${kind}` -> ms
const stats = { heard: 0, intel: 0, threats: 0, patrols: 0, guards: 0, minersOut: 0, last: "" };

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_CHAT_INTEL || "1").trim() !== "0";
}

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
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

function index() {
  if (systemIndex) return systemIndex;
  systemIndex = new Map();
  try {
    for (const system of deps.worldData().getSolarSystems() || []) {
      const name = String(system.solarSystemName || system.name || "").toLowerCase();
      if (name.length >= 3) systemIndex.set(name, positive(system.solarSystemID));
    }
  } catch (_) { /* no systems: only "here" works */ }
  return systemIndex;
}

// Solar systems named in a message (one or two words, e.g. "New Caldari").
function systemsNamed(text) {
  const words = String(text || "").toLowerCase().replace(/<[^>]*>/g, " ").split(/[^a-z0-9-]+/).filter(Boolean);
  const out = new Set();
  const map = index();
  for (let i = 0; i < words.length; i += 1) {
    const one = map.get(words[i]);
    if (one) out.add(one);
    const two = words[i + 1] ? map.get(`${words[i]} ${words[i + 1]}`) : 0;
    if (two) out.add(two);
  }
  return [...out].slice(0, 3);
}

function cool(corporationID, systemID, kind) {
  const key = `${corporationID}:${systemID}:${kind}`;
  const now = deps.now();
  if (now - Number(lastReaction.get(key) || 0) < COOLDOWN_MS) return false;
  lastReaction.set(key, now);
  if (lastReaction.size > 10_000) lastReaction.delete(lastReaction.keys().next().value);
  return true;
}

function isBotCorporation(corporationID) {
  try { return deps.styles().isBotCorporation(corporationID); } catch (_) { return false; }
}

function activeOperation(characterID) {
  const operations = deps.operations();
  const operation = typeof operations.peekOperation === "function" ? operations.peekOperation(characterID) : operations.getOperation(characterID);
  return operation && ["active", "holding"].includes(operation.status) ? operation : null;
}

// Hostiles reported in a system: patrol it, and miners there leave.
function reactToIntel(corporationID, systemID, reporterID, text) {
  if (!cool(corporationID, systemID, "intel")) return { patrols: 0, miners: 0 };
  try {
    deps.brain().noteEvent("sighting", { corporationID, playerCharacterID: positive(reporterID), playerName: "reported in chat", systemID, report: String(text).slice(0, 160) });
  } catch (_) { /* memory is optional */ }
  let home = false;
  try { home = deps.fightBack().nearHome(corporationID, systemID, HOME_JUMPS); } catch (_) { home = false; }
  if (!home) return { patrols: 0, miners: 0 };
  let patrols = 0;
  let miners = 0;
  const station = ((deps.worldData().getStationsForSystem(systemID) || [])[0] || {});
  for (const bot of roster()) {
    if (positive(bot.corporationID) !== corporationID || bot.status === "paused") continue;
    const operation = activeOperation(bot.characterID);
    if (operation && operation.kind === "mine" && positive(readCharacter(bot.characterID).solarSystemID) === systemID) {
      try { if (deps.operations().stopOperation(bot.characterName).success) miners += 1; } catch (_) { /* keeps mining */ }
      continue;
    }
    if (patrols >= PATROLLERS || operation || !["security", "piracy"].includes(bot.specialty) || !positive(station.stationID)) continue;
    let fit = false;
    try { fit = deps.operations().hasRoleShipFit(bot, bot.specialty) === true; } catch (_) { fit = false; }
    if (!fit) continue;
    try {
      const started = deps.operations().startCombat(bot.characterName, bot.specialty === "piracy" ? "piracy" : "security",
        { autonomous: true, patrolSystemID: systemID, patrolStationID: positive(station.stationID) });
      if (started && started.success) patrols += 1;
    } catch (_) { /* next pilot */ }
  }
  stats.patrols += patrols;
  stats.minersOut += miners;
  return { patrols, miners };
}

// A threat to a corporation's structures: guards hold their grids.
function reactToStructureThreat(corporationID, systems, text) {
  let owned = [];
  try { owned = deps.structures().listOwnedStructures(corporationID) || []; } catch (_) { owned = []; }
  if (!owned.length) return 0;
  const lower = String(text).toLowerCase();
  const named = owned.filter((entry) => String(entry.itemName || "").length >= 4 && lower.includes(String(entry.itemName).toLowerCase()));
  const inSystems = owned.filter((entry) => systems.includes(positive(entry.solarSystemID)));
  const targets = (named.length ? named : inSystems.length ? inSystems : owned).slice(0, 2);
  let guards = 0;
  for (const structure of targets) {
    const systemID = positive(structure.solarSystemID);
    if (!systemID || !cool(corporationID, systemID, "structure")) continue;
    const victim = roster().find((bot) => positive(bot.corporationID) === corporationID);
    if (!victim) break;
    try {
      const sent = deps.corpHelp().request(victim, { itemID: positive(structure.structureID) }, { systemID },
        { limit: GUARDS, nearbyJumps: HOME_JUMPS + 3, patrolStructureID: positive(structure.structureID), holdOnly: true, label: `Structure guard (${structure.itemName || structure.structureID})` });
      guards += sent ? sent.nearby.length : 0;
    } catch (_) { /* next structure */ }
    try { deps.brain().noteEvent("structure-threat", { corporationID, structureID: positive(structure.structureID), structureName: String(structure.itemName || ""), systemID, report: String(text).slice(0, 160) }); } catch (_) { /* optional */ }
  }
  stats.guards += guards;
  return guards;
}

// What a player said. channel: local | corp | pm | fleet. hearers: the bot
// corporations that heard it (computed for local from systemID).
function onPlayerMessage({ authorCharacterID, message, channel = "local", systemID = 0, corporationIDs = [] } = {}) {
  if (!enabled()) return null;
  const text = String(message || "").trim();
  if (!text || text.startsWith("/") || deps.bots().getBotByCharacterID(positive(authorCharacterID))) return null;
  stats.heard += 1;
  const hostile = HOSTILE_WORDS.test(text);
  const threat = STRUCTURE_THREAT.test(text);
  if (!hostile && !threat) return null;
  let systems = systemsNamed(text);
  if (!systems.length && positive(systemID) && /\b(here|local|this system|in system|on grid|gate)\b/i.test(text)) systems = [positive(systemID)];
  const hearers = new Set(corporationIDs.map(positive).filter(Boolean));
  if (channel === "local" && positive(systemID) && !hearers.size) {
    for (const bot of roster()) {
      if (positive(readCharacter(bot.characterID).solarSystemID) === positive(systemID)) hearers.add(positive(bot.corporationID));
    }
  }
  // The author's own corporation is not threatened by its own words.
  hearers.delete(positive(readCharacter(authorCharacterID).corporationID));
  const corps = [...hearers].filter(isBotCorporation).slice(0, 8);
  if (!corps.length) return null;
  const out = { intel: [], guards: 0 };
  if (threat) {
    stats.threats += 1;
    for (const corporationID of corps) out.guards += reactToStructureThreat(corporationID, systems, text);
  }
  if (hostile && systems.length) {
    stats.intel += 1;
    for (const corporationID of corps) for (const id of systems) out.intel.push({ corporationID, systemID: id, ...reactToIntel(corporationID, id, authorCharacterID, text) });
  }
  stats.last = `${channel}: "${text.slice(0, 60)}" -> ${out.intel.length} intel, ${out.guards} guards`;
  if (out.guards || out.intel.some((row) => row.patrols || row.miners)) {
    try { deps.logger().info(`[PlayerBots] Chat intel ${stats.last}.`); } catch (_) { /* log only */ }
  }
  return out;
}

function status() {
  return { enabled: enabled(), ...stats };
}

module.exports = {
  onPlayerMessage,
  systemsNamed,
  status,
  HOSTILE_WORDS,
  STRUCTURE_THREAT,
  _testing: { deps, stats, lastReaction, reset() { lastReaction.clear(); systemIndex = null; } },
};
