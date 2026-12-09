"use strict";

// Every bot trains its skills the way a player does: through EveJS's own
// skill queue, at the normal SP-per-minute rate of its attributes and clone
// state, one queue per account, finishing while nobody is logged in.
//
// A pass every minute looks at a few bots (each at most every 30 minutes).
// When a bot's queue runs out within the next day, it is topped up from that
// bot's plan: what its job needs, in the order a player would train it, with
// prerequisites first. Skillbooks it does not have yet are bought from its own
// wallet at the skill catalogue's price (EveJS's direct skill purchase), and
// only while that leaves it a working reserve; a bot that cannot afford the
// next book waits until it can. Nothing is granted: no skill points, levels or
// items come from nowhere.
//
// Plans by job:
//   - security, piracy, sovereignty: the combat ship ladder's fits
//     (playerBotFitSkills curriculum, which follows the corporation's ship
//     style and doctrine) and the core fitting skills;
//   - industry: manufacturing and science, then mining and the core skills;
//   - planetary: planetary interaction, then mining and the core skills;
//   - trade: hauling and navigation, then the core skills;
//   - exploration: astrometrics, hacking, archaeology and survey, then the
//     core skills.
//
// EVEJS_PLAYER_BOTS_SKILL_TRAINING=0 turns it off. With the market skill
// injector setting also off, a bot's skills grow only by training.

const PASS_MS = 60_000;
const BOTS_PER_PASS = 25;
const RECHECK_MS = 30 * 60 * 1000;
// Top the queue up while less than this much training is left in it.
const QUEUE_HORIZON_MS = 24 * 60 * 60 * 1000;
// Levels added in one top-up; the next check adds more once these are under way.
const MAX_NEW_LEVELS = 12;
// EveJS's queue limit (SKILLQUEUE_MAX_NUM_SKILLS).
const MAX_QUEUE_LENGTH = 150;
const DEFAULT_RESERVE_ISK = 20_000_000;
const FILETIME_EPOCH_OFFSET_MS = 11_644_473_600_000n;

// Skill type IDs (EVE static data).
const SKILL = Object.freeze({
  industry: 3380, massProduction: 3387, advancedIndustry: 3388, advancedMassProduction: 24625,
  science: 3402, research: 3403, metallurgy: 3409, laboratoryOperation: 3406, supplyChainManagement: 24268,
  mining: 3386, astrogeology: 3410, miningUpgrades: 22578, miningFrigate: 32918, miningBarge: 17940,
  reprocessing: 3385, reprocessingEfficiency: 3389,
  planetology: 2406, advancedPlanetology: 2403, commandCenterUpgrades: 2505,
  interplanetaryConsolidation: 2495, remoteSensing: 13279, customsCodeExpertise: 33467,
  spaceshipCommand: 3327, navigation: 3449, evasiveManeuvering: 3453, warpDriveOperation: 3455,
  cpuManagement: 3426, powerGridManagement: 3413, mechanics: 3392, hullUpgrades: 3394,
  shieldOperation: 3416, capacitorManagement: 3418, capacitorSystemsOperation: 3417, drones: 3436,
  accounting: 16622, brokerRelations: 3446,
});
// Racial hauler skill by race ID (Caldari, Minmatar, Amarr, Gallente).
const HAULER_BY_RACE = Object.freeze({ 1: 3342, 2: 3341, 4: 3343, 8: 3340 });

// Goals as [skill, level], in training order. Early levels come first so a
// pilot is useful soon; the long fifth levels come last.
const CORE_GOALS = Object.freeze([
  [SKILL.cpuManagement, 3], [SKILL.powerGridManagement, 3], [SKILL.spaceshipCommand, 3],
  [SKILL.navigation, 3], [SKILL.warpDriveOperation, 3], [SKILL.evasiveManeuvering, 3],
  [SKILL.mechanics, 3], [SKILL.hullUpgrades, 3], [SKILL.capacitorManagement, 3],
  [SKILL.capacitorSystemsOperation, 3], [SKILL.shieldOperation, 3], [SKILL.drones, 3],
  [SKILL.cpuManagement, 4], [SKILL.powerGridManagement, 4], [SKILL.navigation, 4],
  [SKILL.warpDriveOperation, 4], [SKILL.mechanics, 4], [SKILL.hullUpgrades, 4], [SKILL.spaceshipCommand, 4],
  [SKILL.cpuManagement, 5], [SKILL.powerGridManagement, 5], [SKILL.hullUpgrades, 5],
]);
const MINING_GOALS = Object.freeze([
  [SKILL.mining, 3], [SKILL.miningFrigate, 2], [SKILL.reprocessing, 3], [SKILL.mining, 4],
  [SKILL.miningUpgrades, 3], [SKILL.astrogeology, 3], [SKILL.miningFrigate, 4],
  [SKILL.astrogeology, 4], [SKILL.miningBarge, 2], [SKILL.mining, 5], [SKILL.reprocessingEfficiency, 3],
]);
const INDUSTRY_GOALS = Object.freeze([
  [SKILL.industry, 3], [SKILL.massProduction, 1], [SKILL.science, 3], [SKILL.industry, 4],
  [SKILL.massProduction, 3], [SKILL.metallurgy, 1], [SKILL.research, 1], [SKILL.laboratoryOperation, 1],
  [SKILL.advancedIndustry, 1], [SKILL.industry, 5], [SKILL.massProduction, 4], [SKILL.advancedIndustry, 3],
  [SKILL.metallurgy, 3], [SKILL.research, 3], [SKILL.laboratoryOperation, 3], [SKILL.science, 4],
  [SKILL.advancedMassProduction, 1], [SKILL.supplyChainManagement, 1], [SKILL.massProduction, 5],
  [SKILL.advancedIndustry, 4], [SKILL.advancedMassProduction, 3], [SKILL.advancedIndustry, 5],
]);
const PLANETARY_GOALS = Object.freeze([
  [SKILL.commandCenterUpgrades, 1], [SKILL.interplanetaryConsolidation, 1], [SKILL.remoteSensing, 1],
  [SKILL.planetology, 1], [SKILL.commandCenterUpgrades, 3], [SKILL.interplanetaryConsolidation, 3],
  [SKILL.remoteSensing, 3], [SKILL.planetology, 3], [SKILL.commandCenterUpgrades, 4],
  [SKILL.interplanetaryConsolidation, 4], [SKILL.customsCodeExpertise, 2], [SKILL.advancedPlanetology, 1],
  [SKILL.commandCenterUpgrades, 5], [SKILL.interplanetaryConsolidation, 5], [SKILL.planetology, 4],
  [SKILL.advancedPlanetology, 3],
]);
function tradeGoals(raceID) {
  const hauler = HAULER_BY_RACE[positive(raceID)] || HAULER_BY_RACE[1];
  return [
    [SKILL.spaceshipCommand, 3], [SKILL.navigation, 3], [SKILL.warpDriveOperation, 3], [hauler, 1],
    [SKILL.evasiveManeuvering, 3], [hauler, 3], [SKILL.hullUpgrades, 3], [SKILL.mechanics, 3],
    [SKILL.navigation, 4], [SKILL.warpDriveOperation, 4], [hauler, 4], [SKILL.evasiveManeuvering, 4],
    [SKILL.accounting, 3], [SKILL.brokerRelations, 3], [hauler, 5],
  ];
}

// Exploration skills by name (resolved from static data): [name, level].
const EXPLORATION_GOALS = Object.freeze([
  ["Astrometrics", 1], ["Hacking", 1], ["Archaeology", 1], ["Survey", 1],
  ["Astrometrics", 3], ["Hacking", 3], ["Archaeology", 3], ["Survey", 3],
  ["Astrometric Rangefinding", 1], ["Astrometric Pinpointing", 1], ["Astrometric Acquisition", 1],
  ["Astrometrics", 4], ["Hacking", 4], ["Archaeology", 4],
  ["Astrometric Rangefinding", 3], ["Astrometric Pinpointing", 3], ["Astrometric Acquisition", 3],
  ["Astrometrics", 5], ["Hacking", 5], ["Archaeology", 5], ["Survey", 4],
  ["Astrometric Rangefinding", 4], ["Astrometric Pinpointing", 4], ["Astrometric Acquisition", 4],
]);

const RIGGING_SKILLS = [
  "Armor Rigging", "Shield Rigging", "Astronautics Rigging", "Drones Rigging",
  "Electronic Superiority Rigging", "Energy Weapon Rigging", "Hybrid Weapon Rigging",
  "Launcher Rigging", "Projectile Weapon Rigging",
];
const T2_SKILLS = [
  "Amarr Encryption Methods", "Caldari Encryption Methods", "Gallente Encryption Methods", "Minmatar Encryption Methods",
  "Electronic Engineering", "Mechanical Engineering", "Molecular Engineering", "Rocket Science",
  "Laser Physics", "Plasma Physics", "Electromagnetic Physics", "Graviton Physics",
  "High Energy Physics", "Hydromagnetic Physics", "Nuclear Physics", "Quantum Physics",
  "Amarr Starship Engineering", "Caldari Starship Engineering", "Gallentean Starship Engineering",
  "Minmatar Starship Engineering", "Advanced Small Ship Construction", "Advanced Medium Ship Construction",
  "Advanced Large Ship Construction",
];
const T3_SKILLS = [
  "Sleeper Encryption Methods", "Core Subsystem Technology", "Defensive Subsystem Technology",
  "Offensive Subsystem Technology", "Propulsion Subsystem Technology", "Reactions",
];

const INDUSTRY_RIGGING_PHASE1 = Object.freeze([
  ["Jury Rigging", 3],
  ...RIGGING_SKILLS.map((name) => [name, 1]),
]);
const INDUSTRY_T2_GOALS = Object.freeze([
  ["Advanced Laboratory Operation", 1], ["Advanced Laboratory Operation", 3], ["Jury Rigging", 4],
  ...[3, 4].flatMap((level) => RIGGING_SKILLS.map((name) => [name, level])),
  ...[1, 3, 4].flatMap((level) => T2_SKILLS.map((name) => [name, level])),
]);
const INDUSTRY_T3_GOALS = Object.freeze([
  ...[1, 3, 4].flatMap((level) => T3_SKILLS.map((name) => [name, level])),
  ["Sleeper Technology", 1], ["Takmahl Technology", 1], ["Talocan Technology", 1], ["Yan Jung Technology", 1],
]);

function resolveNamedGoals(entries) {
  const goals = [];
  for (const [name, level] of entries) {
    const typeID = deps.skillTypeID(name);
    if (typeID) goals.push([typeID, level]);
  }
  return goals;
}

const COMBAT_JOBS = new Set(["security", "piracy", "sovereignty"]);

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_SKILL_TRAINING ?? "1").trim() !== "0";
}

function reserveIsk() {
  const value = Number(process.env.EVEJS_PLAYER_BOTS_SKILL_BOOK_RESERVE_ISK);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_RESERVE_ISK;
}

function defaultDeps() {
  return {
    bots: () => require("./playerBotRuntime"),
    skillQueue: () => require("../skills/training/skillQueueRuntime"),
    skillState: () => require("../skills/skillState"),
    skillbooks: () => require("../skills/skillbooks/skillbookRuntime"),
    wallet: () => require("../account/walletState"),
    operations: () => require("./playerBotOperationRuntime"),
    industryChain: () => require("./playerBotIndustryChainRuntime"),
    industryStaticData: () => require("../industry/industryStaticData"),
    fitSkills: () => require("./playerBotFitSkills"),
    override: () => require("./playerBotOverrideRuntime"),
    log: () => require("../../utils/logger"),
    now: () => Date.now(),
    skillTypeID: (name) => {
      try {
        const found = require("../inventory/itemTypeRegistry").resolveItemByName(name, { exactOnly: true });
        return found && found.success ? Number(found.match && found.match.typeID) || 0 : 0;
      } catch (_) { return 0; }
    },
  };
}
let deps = defaultDeps();

function industryDemandGoals(bot) {
  const corporationID = positive(bot && bot.corporationID);
  if (!corporationID) return [];
  const goals = new Map();
  try {
    const priority = (reason) => (reason === "queue" ? 2 : reason === "stock" ? 1 : 0);
    const jobs = ((deps.industryChain().getPlan(corporationID) || {}).jobs || [])
      .filter((job) => job.status === "queued" || job.status === "claimed")
      .sort((a, b) => priority(b.reason) - priority(a.reason));
    if (!jobs.length) return [];
    const staticData = deps.industryStaticData();
    for (const job of jobs) {
      const blueprint = (staticData.getBlueprintByTypeID || staticData.getBlueprintDefinitionByTypeID)
        .call(staticData, job.blueprintTypeID);
      for (const skill of (blueprint && blueprint.activities && blueprint.activities[job.activity] && blueprint.activities[job.activity].skills) || []) {
        const typeID = positive(skill.typeID);
        const level = positive(skill.level);
        if (typeID && level) goals.set(typeID, Math.max(level, goals.get(typeID) || 0));
      }
    }
  } catch (_) { /* A plan or blueprint data may be unavailable. */ }
  return [...goals];
}

// The bot's plan: goals in training order, as [skillTypeID, level].
function planFor(bot) {
  const specialty = String(bot && bot.specialty || "");
  if (COMBAT_JOBS.has(specialty)) {
    let combat = [];
    try {
      // The fit curriculum knows security and piracy; sovereignty pilots fly security's ladder.
      const pilot = specialty === "sovereignty" ? { ...bot, specialty: "security" } : bot;
      combat = deps.fitSkills().getCurriculumForBot(pilot) || [];
    } catch (_) { combat = []; }
    return [...CORE_GOALS.slice(0, 12), ...combat, ...CORE_GOALS.slice(12)];
  }
  if (specialty === "industry") {
    return [
      ...industryDemandGoals(bot),
      ...INDUSTRY_GOALS.slice(0, 3),
      ...resolveNamedGoals(INDUSTRY_RIGGING_PHASE1),
      ...INDUSTRY_GOALS.slice(3, 9),
      ...CORE_GOALS.slice(0, 12),
      ...INDUSTRY_GOALS.slice(9),
      ...resolveNamedGoals(INDUSTRY_T2_GOALS),
      ...resolveNamedGoals(INDUSTRY_T3_GOALS),
      ...MINING_GOALS,
      ...CORE_GOALS.slice(12),
    ];
  }
  if (specialty === "planetary") return [...PLANETARY_GOALS.slice(0, 8), ...CORE_GOALS.slice(0, 12), ...PLANETARY_GOALS.slice(8), ...MINING_GOALS, ...CORE_GOALS.slice(12)];
  if (specialty === "trade") return [...tradeGoals(bot && bot.raceID), ...CORE_GOALS];
  if (specialty === "exploration") {
    const exploration = resolveNamedGoals(EXPLORATION_GOALS);
    const starter = require("./playerBotExplorationFits").starterForRace(bot && bot.raceID);
    return [...starter.requiredSkills, ...exploration.slice(0, 11), ...CORE_GOALS.slice(0, 12), ...exploration.slice(11), ...CORE_GOALS.slice(12)];
  }
  return [...MINING_GOALS, ...CORE_GOALS];
}

function levelOf(record) {
  return Math.max(0, Math.trunc(Number(record && (record.trainedSkillLevel ?? record.skillLevel)) || 0));
}

function knows(record) {
  return Boolean(record && record.trainedSkillLevel !== null && record.trainedSkillLevel !== undefined);
}

function readSkill(skillMap, typeID) {
  if (!skillMap) return null;
  return skillMap.get ? skillMap.get(Number(typeID)) : skillMap[Number(typeID)];
}

function filetimeToMs(value) {
  try {
    const filetime = BigInt(String(value ?? "0"));
    return filetime > 0n ? Number(filetime / 10_000n - FILETIME_EPOCH_OFFSET_MS) : 0;
  } catch (_) {
    return 0;
  }
}

// The queue's current entries as { typeID, toLevel }.
function queueEntriesOf(snapshot) {
  return (Array.isArray(snapshot && snapshot.queueEntries) ? snapshot.queueEntries : [])
    .map((entry) => ({ typeID: positive(entry.trainingTypeID ?? entry.typeID), toLevel: positive(entry.trainingToLevel ?? entry.toLevel) }))
    .filter((entry) => entry.typeID && entry.toLevel);
}

// Next levels to queue: each goal brings its prerequisites first, and every
// level is queued in order. Returns { additions, books } where books are the
// skills the bot still has to buy, in the order they are first needed.
function nextLevels(plan, skillMap, queued, limit) {
  const projected = new Map();
  if (skillMap) {
    for (const [typeID, record] of skillMap instanceof Map ? skillMap : Object.entries(skillMap)) projected.set(Number(typeID), levelOf(record));
  }
  for (const entry of queued) projected.set(entry.typeID, Math.max(projected.get(entry.typeID) || 0, entry.toLevel));
  const additions = [];
  const books = [];
  const operations = deps.operations();
  const skillbooks = deps.skillbooks();
  const visiting = new Set();
  const unavailable = new Set();
  // A skill the bot does not have and the catalogue does not sell can never
  // be trained; it and everything that needs it are left out of the plan.
  function obtainable(skillID) {
    if (knows(readSkill(skillMap, skillID))) return true;
    if (unavailable.has(skillID)) return false;
    let sold = false;
    try { sold = Boolean(skillbooks.isSkillAvailableForDirectPurchase(skillID)); } catch (_) { sold = false; }
    if (!sold) unavailable.add(skillID);
    return sold;
  }
  // True when the skill reaches the level (now or in the queue being built).
  function ensure(typeID, level) {
    const skillID = positive(typeID);
    const target = Math.min(5, positive(level));
    if (!skillID || !target) return true;
    if ((projected.get(skillID) || 0) >= target) return true;
    if (additions.length >= limit || visiting.has(skillID) || !obtainable(skillID)) return false;
    visiting.add(skillID);
    let ready = true;
    for (const [prerequisiteID, prerequisiteLevel] of operations.requiredSkillsForType(skillID) || []) {
      if (!ensure(prerequisiteID, prerequisiteLevel)) { ready = false; break; }
    }
    visiting.delete(skillID);
    if (!ready) return false;
    let current = projected.get(skillID) || 0;
    const before = current;
    while (current < target && additions.length < limit) {
      current += 1;
      additions.push({ typeID: skillID, toLevel: current });
    }
    projected.set(skillID, current);
    // A book is needed only for a skill that actually got a level queued.
    if (current > before && !knows(readSkill(skillMap, skillID)) && !books.includes(skillID)) books.push(skillID);
    return current >= target;
  }
  for (const [typeID, level] of plan) {
    if (additions.length >= limit) break;
    ensure(typeID, level);
  }
  return { additions, books };
}

// Buy the books the additions need, in order, while the bot can afford them
// and keep its reserve. Additions after the first book it cannot buy are
// dropped, so the queue never holds a skill the bot does not have.
async function buyBooks(bot, additions, books) {
  if (!books.length) return { additions, bought: [] };
  const skillbooks = deps.skillbooks();
  const characterID = positive(bot.characterID);
  let balance = Number(deps.wallet().getCharacterWallet(characterID)?.balance) || 0;
  const affordable = [];
  for (const typeID of books) {
    let price = Infinity;
    try {
      if (skillbooks.isSkillAvailableForDirectPurchase(typeID)) price = Number(skillbooks.getDirectPurchasePrice(typeID)) || Infinity;
    } catch (_) { price = Infinity; }
    if (!(balance - price >= reserveIsk())) break;
    affordable.push(typeID);
    balance -= price;
  }
  let bought = [];
  if (affordable.length) {
    await skillbooks.purchaseSkills(characterID, affordable);
    bought = affordable;
  }
  const missing = new Set(books.filter((typeID) => !bought.includes(typeID)));
  const cut = additions.findIndex((entry) => missing.has(entry.typeID));
  return { additions: cut < 0 ? additions : additions.slice(0, cut), bought };
}

const stats = { passes: 0, checked: 0, toppedUp: 0, levelsQueued: 0, booksBought: 0, failed: 0, lastError: "", lastPassAt: null };
const lastChecked = new Map();
const inFlight = new Set();
let cursor = 0;

// Top up one bot's queue. Returns what it did.
async function trainBot(bot) {
  const characterID = positive(bot && bot.characterID);
  if (!characterID) return { skipped: "no character" };
  const skillQueue = deps.skillQueue();
  const snapshot = skillQueue.getQueueSnapshot(characterID);
  const queued = queueEntriesOf(snapshot);
  const endMs = filetimeToMs(snapshot && snapshot.queueEndTime);
  const active = Boolean(snapshot && snapshot.active);
  if (active && queued.length && endMs - deps.now() >= QUEUE_HORIZON_MS) return { skipped: "queue full enough" };
  const room = Math.min(MAX_NEW_LEVELS, MAX_QUEUE_LENGTH - queued.length);
  if (room <= 0) return { skipped: "queue at its limit" };
  const skillMap = deps.skillState().getCharacterSkillMap(characterID);
  const planned = nextLevels(planFor(bot), skillMap, queued, room);
  const { additions, bought } = await buyBooks(bot, planned.additions, planned.books);
  if (!additions.length) {
    if (!active && queued.length) {
      skillQueue.saveQueue(characterID, queued, { activate: true, emitNotifications: false });
      return { resumed: true, added: 0, bought };
    }
    return { skipped: planned.additions.length ? "cannot afford the next skillbook" : "plan complete", bought };
  }
  skillQueue.saveQueue(characterID, [...queued, ...additions], { activate: true, emitNotifications: false });
  return { added: additions.length, bought };
}

function pass() {
  stats.passes += 1;
  stats.lastPassAt = new Date(deps.now()).toISOString();
  if (!enabled()) return { checked: 0, skipped: true };
  try { if (deps.override().isOn()) return { checked: 0, skipped: true }; } catch (_) { /* no override */ }
  const runtime = deps.bots();
  const roster = typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
  if (!roster || !roster.length) return { checked: 0 };
  const now = deps.now();
  const picked = [];
  for (let seen = 0; seen < roster.length && picked.length < BOTS_PER_PASS; seen += 1) {
    const bot = roster[cursor % roster.length];
    cursor = (cursor + 1) % Math.max(1, roster.length);
    const id = positive(bot && bot.characterID);
    if (!id || inFlight.has(id) || now - (lastChecked.get(id) || 0) < RECHECK_MS) continue;
    lastChecked.set(id, now);
    picked.push(bot);
  }
  const work = picked.map((bot) => {
    const id = positive(bot.characterID);
    inFlight.add(id);
    stats.checked += 1;
    return Promise.resolve()
      .then(() => trainBot(bot))
      .then((result) => {
        if (result && result.added) {
          stats.toppedUp += 1;
          stats.levelsQueued += result.added;
        }
        if (result && result.bought) stats.booksBought += result.bought.length;
        return result;
      })
      .catch((error) => {
        stats.failed += 1;
        stats.lastError = `${bot.characterName || id}: ${String(error && error.message || error).slice(0, 180)}`;
        return { failed: true };
      })
      .finally(() => inFlight.delete(id));
  });
  return { checked: picked.length, done: Promise.all(work) };
}

// What a bot is training now, for the dashboard.
function describeTraining(characterID) {
  const id = positive(characterID);
  if (!id) return null;
  try {
    const snapshot = deps.skillQueue().getQueueSnapshot(id);
    const entries = Array.isArray(snapshot && snapshot.queueEntries) ? snapshot.queueEntries : [];
    const current = entries[0] || null;
    let name = "";
    if (current) {
      try { name = String(require("../inventory/itemTypeRegistry").resolveItemByTypeID(positive(current.trainingTypeID))?.name || ""); } catch (_) { name = ""; }
    }
    const endMs = filetimeToMs(snapshot && snapshot.queueEndTime);
    const currentEndMs = filetimeToMs(current && current.trainingEndTime);
    return {
      active: Boolean(snapshot && snapshot.active && entries.length),
      skillTypeID: current ? positive(current.trainingTypeID) : 0,
      skillName: name,
      toLevel: current ? positive(current.trainingToLevel) : 0,
      endsAt: currentEndMs ? new Date(currentEndMs).toISOString() : "",
      queueLength: entries.length,
      queueEndsAt: endMs ? new Date(endMs).toISOString() : "",
    };
  } catch (_) {
    return null;
  }
}

let timer = null;

function start() {
  if (timer || !enabled()) return;
  timer = setInterval(() => {
    try { pass(); } catch (error) {
      stats.failed += 1;
      stats.lastError = String(error && error.message || error).slice(0, 200);
    }
  }, PASS_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

function getStats() {
  return { ...stats, enabled: enabled() };
}

module.exports = {
  SKILL,
  start,
  stop,
  pass,
  trainBot,
  planFor,
  describeTraining,
  getStats,
  _testing: {
    INDUSTRY_RIGGING_PHASE1,
    INDUSTRY_T2_GOALS,
    INDUSTRY_T3_GOALS,
    industryDemandGoals,
    nextLevels,
    buyBooks,
    filetimeToMs,
    setDeps(overrides) { deps = { ...defaultDeps(), ...overrides }; },
    resetDeps() { deps = defaultDeps(); },
    reset() { lastChecked.clear(); inFlight.clear(); cursor = 0; Object.assign(stats, { passes: 0, checked: 0, toppedUp: 0, levelsQueued: 0, booksBought: 0, failed: 0, lastError: "", lastPassAt: null }); },
  },
};
