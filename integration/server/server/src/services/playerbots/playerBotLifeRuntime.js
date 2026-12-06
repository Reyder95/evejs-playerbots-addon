"use strict";

// A pilot's own life: who it is, how it feels about people, and what it
// does about it (docs/living-universe.md).
//
//   traits      risk, social, greed, loyalty, cunning, each 0..1: born from
//               the pilot's ID, then drifting slowly with what happens to it
//               (and with the brain's reading of its life). A loss makes a
//               pilot more careful OR more cunning and prepared, never a
//               caution loop: risk has a floor and recovers toward the
//               pilot's nature by itself.
//   loyalty     to its corporation: in a real player's corporation 0.95; in a
//               bot corporation its nature mixed with how the corporation is
//               doing (money, fights won and lost, members)
//   relations   to players: -1 (enemy) .. 1 (friend), from what happened
//               between them and from gossip the brain passes on. Big things
//               stay; small ones fade
//   decisions   the brain's life loop sends a pilot's mood, trait shifts and
//               what it means to do (playerBotSocialRuntime carries out the
//               social ones). Here: quitting a corporation, a career change
//               (rare, after big events), retiring (a rookie takes the seat)
//
// Player corporations are never touched: their pilots are not poached and
// only quit by their own choice (the 5% of a 95% loyalty).

const STORE_PATH = "/_playerBotLife";
const TRAITS = Object.freeze(["risk", "social", "greed", "loyalty", "cunning"]);
const DRIFT_MAX = 0.35;
const RISK_FLOOR = 0.2;
const RECOVERY_PER_DAY = 0.02;
const RELATIONS_PER_BOT = 24;
const SMALL_FADE_PER_DAY = 0.03;
const BIG = 0.6;
const PLAYER_CORP_LOYALTY = 0.95;
const CAREER_EVERY_MS = 30 * 24 * 60 * 60_000;
const CAREERS_PER_DAY = 10;
const RETIRE_PER_DAY = 12;
const QUITS_PER_DAY = 40;
const CAREERS = Object.freeze(["mining", "industry", "trade", "security", "piracy", "planetary"]);

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  bots: lazy("./playerBotRuntime"),
  characters: lazy("../character/characterState"),
  corporations: lazy("../corporation/corporationState"),
  corpWallet: lazy("../corporation/corpWalletState"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  economy: lazy("./playerBotWarEconomyRuntime"),
  story: lazy("./playerBotStoryRuntime"),
  registry: () => new (require("../corporation/corpRegistryRuntime"))(),
  reset: lazy("./playerBotRosterResetRuntime"),
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
};

let store = null; // { drift: {id: {trait: d}}, mood: {id: {mood, thought, at}}, relations: {id: {playerID: {score, big, at}}}, careers: {id: at}, day: {key, careers, retired, quits} }
let dirty = false;
let saveTimer = null;
const stats = { lifeCommands: 0, quits: 0, careers: 0, retired: 0, relations: 0, lastEvent: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function clamp(value, low = 0, high = 1) {
  return Math.max(low, Math.min(high, Number(value) || 0));
}

function load() {
  if (store) return store;
  store = { drift: {}, mood: {}, relations: {}, careers: {}, day: {} };
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", STORE_PATH);
    if (result && result.success && result.data && typeof result.data === "object") store = { ...store, ...result.data };
  } catch (_) { /* fresh */ }
  return store;
}

function save() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!dirty) return;
    dirty = false;
    try { deps.repo().write("playerBots", STORE_PATH, store); } catch (_) { dirty = true; }
  }, 5_000);
  if (saveTimer.unref) saveTimer.unref();
}

// A stable number in [0, 1) for a pilot and a salt.
function unit(id, salt) {
  let h = (Math.imul(positive(id) | 0, 0x9e3779b1) ^ Math.imul((salt | 0) + 0x632be5ab, 0x85ebca77)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function nature(characterID) {
  const out = {};
  TRAITS.forEach((trait, index) => { out[trait] = 0.15 + unit(characterID, 7_100 + index) * 0.7; });
  return out;
}

// Who the pilot is now.
function traits(characterID) {
  const id = positive(characterID);
  const base = nature(id);
  const drift = load().drift[String(id)] || {};
  const days = Math.max(0, (deps.now() - Number(drift.at || deps.now())) / 86_400_000);
  const out = {};
  for (const trait of TRAITS) {
    let shift = Number(drift[trait]) || 0;
    // Risk drifts back toward the pilot's nature by itself: no caution loop.
    if (trait === "risk" && shift < 0) shift = Math.min(0, shift + RECOVERY_PER_DAY * days);
    out[trait] = clamp(base[trait] + shift, trait === "risk" ? RISK_FLOOR : 0, 1);
  }
  return out;
}

function describeTraits(characterID) {
  const t = traits(characterID);
  const words = [
    t.risk > 0.65 ? "bold" : t.risk < 0.35 ? "careful" : "",
    t.cunning > 0.65 ? "cunning" : "",
    t.social > 0.65 ? "sociable" : t.social < 0.35 ? "a loner" : "",
    t.greed > 0.65 ? "greedy" : t.greed < 0.3 ? "generous" : "",
    t.loyalty > 0.7 ? "loyal" : t.loyalty < 0.35 ? "fickle" : "",
  ].filter(Boolean);
  return words.join(", ") || "steady";
}

// Move traits a little (from the brain or from events).
function shift(characterID, deltas = {}, reason = "") {
  const id = String(positive(characterID));
  if (!positive(id)) return null;
  const all = load();
  const drift = { ...(all.drift[id] || {}) };
  const current = traits(id);
  for (const trait of TRAITS) {
    const delta = clamp(Number(deltas[trait]) || 0, -0.06, 0.06);
    if (!delta) continue;
    // Settle the risk recovery so far before moving it again.
    const base = nature(id)[trait];
    const settled = current[trait] - base;
    drift[trait] = clamp(settled + delta, -DRIFT_MAX, DRIFT_MAX);
  }
  drift.at = deps.now();
  if (reason) drift.why = String(reason).slice(0, 80);
  all.drift[id] = drift;
  save();
  return traits(id);
}

// A lost ship: careful, or cunning and better prepared (a pilot's nature
// decides, with some dice), never both at once.
function onLoss(characterID) {
  const t = traits(characterID);
  if (t.cunning + Math.random() * 0.4 > t.risk * 0.8 + 0.3) return shift(characterID, { cunning: 0.04 }, "learned from a loss");
  return shift(characterID, { risk: -0.04 }, "shaken by a loss");
}

function onWin(characterID) {
  return shift(characterID, { risk: 0.02, cunning: 0.01 }, "a win");
}

function setMood(characterID, mood, thought) {
  const id = String(positive(characterID));
  if (!positive(id)) return;
  load().mood[id] = { mood: String(mood || "").slice(0, 40), thought: String(thought || "").slice(0, 200), at: deps.now() };
  const keys = Object.keys(store.mood);
  if (keys.length > 6_000) delete store.mood[keys[0]];
  save();
}

function moodOf(characterID) {
  return load().mood[String(positive(characterID))] || null;
}

// ---------------------------------------------------------------- loyalty

function isBotCorporation(corporationID) {
  try { return deps.styles().isBotCorporation(corporationID); } catch (_) { return false; }
}

function corporationKind(corporationID) {
  const id = positive(corporationID);
  try { if (deps.corporations().isNpcCorporationID(id)) return "npc"; } catch (_) { /* below */ }
  return isBotCorporation(id) ? "bot" : "player";
}

// How the corporation is doing, 0..1: money, fights, members.
const healthCache = new Map();
function corporationHealth(corporationID) {
  const id = positive(corporationID);
  const cached = healthCache.get(id);
  if (cached && deps.now() - cached.at < 10 * 60_000) return cached.value;
  let money = 0.5;
  let fights = 0.5;
  let size = 0.5;
  try { money = clamp(Math.log10(Math.max(1, Number(deps.corpWallet().getCorporationWalletBalance(id, 1000)) || 0)) / 11); } catch (_) { /* unknown */ }
  try {
    const { lost, kills } = deps.economy().corpTotals(id, 7);
    fights = lost + kills ? clamp(0.5 + (kills - lost) / (2 * (lost + kills))) : 0.5;
  } catch (_) { /* no record */ }
  try { size = clamp((deps.corporations().getCharacterIDsInCorporation(id) || []).length / 40); } catch (_) { /* unknown */ }
  const value = money * 0.45 + fights * 0.35 + size * 0.2;
  healthCache.set(id, { at: deps.now(), value });
  if (healthCache.size > 3_000) healthCache.delete(healthCache.keys().next().value);
  return value;
}

function readCharacter(characterID) {
  const characters = deps.characters();
  const read = characters.peekCharacterRecord || characters.readSharedCharacterRecord || characters.getCharacterRecord;
  return (typeof read === "function" ? read(positive(characterID)) : null) || {};
}

function loyalty(bot) {
  const record = readCharacter(bot && bot.characterID);
  const corporationID = positive(record.corporationID || (bot && bot.corporationID));
  const kind = corporationKind(corporationID);
  if (kind === "player") return PLAYER_CORP_LOYALTY;
  if (kind === "npc") return 0;
  return clamp(traits(bot.characterID).loyalty * 0.5 + corporationHealth(corporationID) * 0.5);
}

// -------------------------------------------------------------- relations

function relationRow(botID, playerID) {
  const all = load();
  const rows = all.relations[String(positive(botID))];
  return rows ? rows[String(positive(playerID))] || null : null;
}

// What this pilot thinks of a player, -1..1. Small things fade; big ones
// stay. Its corp-mates' opinions count for half (gossip), when it has none.
function regard(botOrID, playerID) {
  const botID = positive(typeof botOrID === "object" ? botOrID.characterID : botOrID);
  const row = relationRow(botID, playerID);
  if (row) {
    const days = Math.max(0, (deps.now() - Number(row.at || 0)) / 86_400_000);
    if (Math.abs(row.score) >= BIG || row.big) return row.score;
    const faded = Math.max(0, Math.abs(row.score) - SMALL_FADE_PER_DAY * days);
    return Math.sign(row.score) * faded;
  }
  return gossip(botID, playerID) * 0.5;
}

const gossipCache = new Map();
function gossip(botID, playerID) {
  const record = readCharacter(botID);
  const corporationID = positive(record.corporationID);
  if (!corporationID) return 0;
  const key = `${corporationID}:${positive(playerID)}`;
  const cached = gossipCache.get(key);
  if (cached && deps.now() - cached.at < 5 * 60_000) return cached.value;
  let sum = 0;
  let count = 0;
  try {
    for (const memberID of (deps.corporations().getCharacterIDsInCorporation(corporationID) || []).slice(0, 200)) {
      const row = relationRow(memberID, playerID);
      if (row) { sum += row.score; count += 1; }
    }
  } catch (_) { /* no members */ }
  const value = count ? sum / count : 0;
  gossipCache.set(key, { at: deps.now(), value });
  if (gossipCache.size > 5_000) gossipCache.delete(gossipCache.keys().next().value);
  return value;
}

// Something happened between a pilot and a player.
function relate(botID, playerID, delta, big = false) {
  const bot = String(positive(botID));
  const player = String(positive(playerID));
  if (!positive(bot) || !positive(player)) return 0;
  const all = load();
  const rows = all.relations[bot] || (all.relations[bot] = {});
  const current = regard(positive(bot), positive(player));
  const score = clamp(current + clamp(delta, -1, 1), -1, 1);
  rows[player] = { score: Math.round(score * 1000) / 1000, big: Boolean(big || (rows[player] && rows[player].big) || Math.abs(delta) >= 0.3), at: deps.now() };
  const keys = Object.keys(rows);
  if (keys.length > RELATIONS_PER_BOT) {
    const weakest = keys.filter((key) => !rows[key].big).sort((a, b) => Math.abs(rows[a].score) - Math.abs(rows[b].score))[0] || keys[0];
    delete rows[weakest];
  }
  gossipCache.clear();
  stats.relations += 1;
  save();
  return score;
}

// The brain's reading (absolute score) of a pilot's feeling for a player.
function setRegard(botID, playerID, score, big = false) {
  const current = regard(botID, playerID);
  return relate(botID, playerID, clamp(score, -1, 1) - current, big);
}

function isFriend(botOrID, playerID) { return regard(botOrID, playerID) >= 0.5; }
function isEnemy(botOrID, playerID) { return regard(botOrID, playerID) <= -0.5; }

// -------------------------------------------------------------- decisions

function dayCounters() {
  const all = load();
  const key = new Date(deps.now()).toISOString().slice(0, 10);
  if (all.day.key !== key) all.day = { key, careers: 0, retired: 0, quits: 0 };
  return all.day;
}

function botSession(bot) {
  return deps.bots().createBotSession(bot);
}

// Leave the corporation for an NPC corporation (it becomes corp-less and
// can be recruited). Never a CEO; in a player's corporation only by its own
// choice, which the 0.95 loyalty makes rare.
function quitCorporation(bot, reason = "") {
  const record = readCharacter(bot.characterID);
  const corporationID = positive(record.corporationID);
  const kind = corporationKind(corporationID);
  if (kind === "npc") return { success: false, message: "Already corp-less." };
  const day = dayCounters();
  if (day.quits >= QUITS_PER_DAY) return { success: false, message: "Enough pilots moved today." };
  try {
    const corp = deps.corporations().getCorporationRecord(corporationID) || {};
    if (positive(corp.ceoID) === positive(bot.characterID)) return { success: false, message: "A CEO does not walk out." };
  } catch (_) { /* below */ }
  if (kind === "player" && Math.random() > 1 - PLAYER_CORP_LOYALTY) return { success: false, message: "Stays (loyal to a player corporation)." };
  try {
    const session = botSession(bot);
    const registry = deps.registry();
    const [canLeave] = registry.Handle_CanLeaveCurrentCorporation([], session);
    if (!canLeave) return { success: false, message: "Cannot leave the corporation now." };
    registry.Handle_KickOutMember([positive(bot.characterID)], session);
  } catch (error) { return { success: false, message: String(error && error.message || error) }; }
  if (positive(readCharacter(bot.characterID).corporationID) === corporationID) return { success: false, message: "Still a member." };
  day.quits += 1;
  stats.quits += 1;
  save();
  try { deps.story().record({ kind: "quit", text: `${bot.characterName} quit ${corpName(corporationID)}${reason ? `: ${reason}` : ""}.`, corporationIDs: [corporationID], characterIDs: [positive(bot.characterID)], importance: 1 }); } catch (_) { /* optional */ }
  return { success: true };
}

function corpName(corporationID) {
  try { return String((deps.corporations().getCorporationRecord(positive(corporationID)) || {}).corporationName || "their corporation"); } catch (_) { return "their corporation"; }
}

// A new trade after big events only: at most once a month per pilot, a few
// a day over the server.
function changeCareer(bot, specialty, reason = "") {
  const next = String(specialty || "").toLowerCase();
  if (!CAREERS.includes(next) || next === bot.specialty) return { success: false, message: "Not a new career." };
  const all = load();
  const last = Number(all.careers[String(positive(bot.characterID))] || 0);
  if (deps.now() - last < CAREER_EVERY_MS) return { success: false, message: "Changed career recently." };
  const day = dayCounters();
  if (day.careers >= CAREERS_PER_DAY) return { success: false, message: "Enough career changes today." };
  const result = deps.bots().setBotSpecialty(bot.characterID, next);
  if (!result || result.success === false) return result || { success: false };
  all.careers[String(positive(bot.characterID))] = deps.now();
  day.careers += 1;
  stats.careers += 1;
  save();
  try { require("./playerBotProvisioningRuntime").reprofileForSpecialty({ ...bot, specialty: next }); } catch (_) { /* skills later */ }
  try { deps.story().record({ kind: "career", text: `${bot.characterName} gave up ${bot.specialty} for ${next}${reason ? `: ${reason}` : ""}.`, characterIDs: [positive(bot.characterID)], corporationIDs: [positive(bot.corporationID)], importance: 1 }); } catch (_) { /* optional */ }
  return { success: true };
}

// Retire from the game: the pilot leaves the roster (its character stays,
// like a player who stopped playing) and the roster seeding brings a rookie.
async function retire(bot, reason = "") {
  const day = dayCounters();
  if (day.retired >= RETIRE_PER_DAY) return { success: false, message: "Enough retirements today." };
  const record = readCharacter(bot.characterID);
  const corporationID = positive(record.corporationID);
  try {
    const corp = deps.corporations().getCorporationRecord(corporationID) || {};
    if (positive(corp.ceoID) === positive(bot.characterID)) return { success: false, message: "A CEO hands over first." };
  } catch (_) { /* below */ }
  if (corporationKind(corporationID) === "player") return { success: false, message: "Pilots in player corporations stay." };
  try {
    const space = require("./playerBotSpaceRuntime");
    if (typeof space.releaseActor === "function") space.releaseActor(positive(bot.characterID));
  } catch (_) { /* not in space */ }
  try { await deps.reset()._testing.removePilot(positive(bot.characterID)); } catch (error) { return { success: false, message: String(error && error.message || error) }; }
  day.retired += 1;
  stats.retired += 1;
  save();
  try {
    deps.story().record({ kind: "retire", text: `${bot.characterName} of ${corpName(corporationID)} hung up the pod${reason ? `: ${reason}` : ""}.`, corporationIDs: [corporationID], characterIDs: [positive(bot.characterID)], importance: 1 });
  } catch (_) { /* optional */ }
  try {
    const provisioning = require("./playerBotRuntime");
    if (typeof provisioning.seedRosterBatch === "function") provisioning.seedRosterBatch(undefined, 1).catch(() => {});
  } catch (_) { /* the roster seeding catches up */ }
  return { success: true };
}

// The brain's life loop decided something about a pilot.
async function applyLife(command = {}) {
  const bot = deps.bots().getBotByCharacterID(positive(command.characterID));
  if (!bot) return { success: false };
  stats.lifeCommands += 1;
  if (command.mood || command.thought) setMood(bot.characterID, command.mood, command.thought);
  if (command.traits && typeof command.traits === "object") shift(bot.characterID, command.traits, "the brain's reading");
  for (const row of Array.isArray(command.feelings) ? command.feelings.slice(0, 4) : []) {
    if (positive(row.playerID)) setRegard(bot.characterID, positive(row.playerID), Number(row.score) || 0, row.big === true);
  }
  const intent = command.intent && typeof command.intent === "object" ? command.intent : null;
  if (!intent) return { success: true };
  const kind = String(intent.kind || "");
  if (kind === "quit") {
    // Only a pilot whose loyalty is low acts on it.
    if (loyalty(bot) > 0.45) return { success: false, message: "Not unhappy enough." };
    return quitCorporation(bot, intent.why);
  }
  if (kind === "career") return changeCareer(bot, intent.specialty, intent.why);
  if (kind === "retire") return retire(bot, intent.why);
  try { return await require("./playerBotSocialRuntime").act(bot, intent); } catch (error) { return { success: false, message: String(error && error.message || error) }; }
}

// For the brain's snapshot: a pilot's self.
function selfOf(bot) {
  const t = traits(bot.characterID);
  const mood = moodOf(bot.characterID);
  return {
    traits: Object.fromEntries(TRAITS.map((trait) => [trait, Math.round(t[trait] * 100) / 100])),
    nature: describeTraits(bot.characterID),
    loyalty: Math.round(loyalty(bot) * 100) / 100,
    ...(mood ? { mood: mood.mood, thought: mood.thought } : {}),
  };
}

// The players a pilot has feelings about, strongest first (for the brain).
function feelingsOf(botID, limit = 5) {
  const rows = load().relations[String(positive(botID))] || {};
  return Object.entries(rows).map(([playerID]) => ({ playerID: positive(playerID), score: Math.round(regard(botID, playerID) * 100) / 100 }))
    .filter((row) => Math.abs(row.score) >= 0.15).sort((a, b) => Math.abs(b.score) - Math.abs(a.score)).slice(0, limit);
}

function status() {
  const all = load();
  return { ...stats, pilotsWithHistory: Object.keys(all.relations).length, drifted: Object.keys(all.drift).length, today: all.day };
}

module.exports = {
  TRAITS,
  applyLife,
  changeCareer,
  describeTraits,
  feelingsOf,
  isEnemy,
  isFriend,
  loyalty,
  moodOf,
  onLoss,
  onWin,
  quitCorporation,
  regard,
  relate,
  retire,
  selfOf,
  setMood,
  setRegard,
  shift,
  status,
  traits,
  corporationKind,
  corporationHealth,
  _testing: { deps, nature, unit, reset() { store = { drift: {}, mood: {}, relations: {}, careers: {}, day: {} }; healthCache.clear(); gossipCache.clear(); }, stats },
};
