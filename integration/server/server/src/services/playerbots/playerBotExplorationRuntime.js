"use strict";

// Exploration: pilots whose job is "exploration" scan down signatures and
// anomalies, hack data and relic sites, and chart wormholes into their
// corporation's wormhole map (served on /v1/map/wormholes and the dashboard's
// World > Wormholes tab).
//
// One trip:
//   1. buy Needlejack filaments for the hold (EVEJS_PLAYER_BOTS_EXPLORE_FILAMENTS,
//      default 2) and pick a system within range of the corporation's base
//      that has something to find: uncharted wormholes, data and relic sites
//      no bot has hacked recently, or a stale scan;
//   2. travel there (ordinary travel, docking at a station in the system);
//   3. in each system: scan every signature (each resolves per pass with a
//      chance set by astrometrics skills, up to SCAN_PASSES passes; anomalies
//      show at once), chart every hole found with its signature IDs, type,
//      where it leads, mass and life, then run every data and relic site
//      (up to MAX_HACKS_PER_SYSTEM), container by container, with a chance set
//      by Hacking or Archaeology and the site's difficulty; loot comes from
//      EveJS's own container loot tables (containerLootTables);
//   4. take the next hole into wormhole space, chosen as a mapper would (not
//      visited, not at critical mass or on its last hour, systems the
//      corporation has not scanned lately first), and repeat;
//   5. head home once the haul is worth EVEJS_PLAYER_BOTS_EXPLORE_RETURN_ISK
//      (default 25M, reference prices), or after
//      EVEJS_PLAYER_BOTS_EXPLORE_MAX_SYSTEMS systems (default 8), at the chain
//      depth (EVEJS_PLAYER_BOTS_EXPLORE_CHAIN_DEPTH, default 4), after
//      MAX_TRIP_MS, when no hole is worth taking, or when a hostile shows up;
//      the way home is back through the holes it came in by;
//   6. drop the haul off by the corporation's rules for mined ore: its
//      headquarters hangar when it takes deposits (playerBotCorpDepositRuntime,
//      the exploration division), its Industry hangar (division 3) when it is
//      building and invention wants datacores, decryptors and relic salvage,
//      and otherwise the market at base.
//
// Everything found is real game state: the sites are live dungeon instances
// (created for the systems it scans, the way a player's arrival creates them)
// and the wormholes are live pairs from the wormhole runtime. Like gathering
// (playerBotGatheringRuntime), the probing, the jumps and the hacking
// minigame are resolved on paper while no player is near; when a player
// comes into the wormhole system the explorer is working, it is put in space
// there and carries on in space through the rest of the chain. Sites stay open for players;
// a site a bot hacked is left alone by bots for HACK_COOLDOWN_MS.
//
// EVEJS_PLAYER_BOTS_EXPLORATION=0 turns the job's work off (explorers fall
// through to their corporation's other priorities).
// EVEJS_PLAYER_BOTS_EXPLORE_STRANDING=0 turns stranding off.

const TABLE = "playerBots";
const PATH = "/_exploration";
const CLAIM_MS = 90 * 60_000;
const STEP_MS = 5_000;
const HACK_COOLDOWN_MS = 6 * 60 * 60_000;
const RESCAN_MS = 4 * 60 * 60_000;
const CHART_STALE_MS = 24 * 60 * 60_000;
const COLLAPSED_KEEP_MS = 2 * 60 * 60_000;
const MAX_SYSTEMS_PER_CORP = 300;
const MAX_WORMHOLES_PER_CORP = 400;
const MAX_HACKS_PER_SYSTEM = 6;
const SCAN_PASSES = 3;
const MAX_TRIP_MS = 3 * 60 * 60_000;
const SCAN_MINUTES = 10;
const HACK_MINUTES = 4;
const SCOUT_MINUTES = 3;
const CANDIDATE_CACHE_MS = 2 * 60_000;
const WARM_GRACE_MS = 5 * 60_000;
const MAX_WARM_SYSTEMS = 10;
const HACKABLE_FAMILIES = Object.freeze({ data: "pirate_data_loot", relic: "pirate_relic_loot" });
const PRIVATE_KINDS = new Set(["mission"]);
const FILAMENT_NAME = "Noise-5 'Needlejack' Filament";
const FILAMENT_MARKUP = 1.2;
const FILAMENT_FALLBACK_PRICE = 250_000;
const STRANDED_SCAN_MINUTES = 12;
const STRANDED_RETRY_MS = 15 * 60_000;
const STRANDED_SCANS_BEFORE_FILAMENT = 2;
const STRANDED_MAX_MS = 6 * 60 * 60_000;
const SAFE_SPOT_METRES = Object.freeze([1_500_000, 6_000_000]);
const EXIT_STATION_HOPS = 10;
// Regions a Needlejack never drops a pilot in: Jove space and Pochven.
const FILAMENT_EXCLUDED_REGIONS = new Set([10000004, 10000017, 10000019, 10000070]);

const SKILL_NAMES = Object.freeze({
  astrometrics: "Astrometrics",
  rangefinding: "Astrometric Rangefinding",
  pinpointing: "Astrometric Pinpointing",
  acquisition: "Astrometric Acquisition",
  hacking: "Hacking",
  archaeology: "Archaeology",
  survey: "Survey",
});

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  worldData: lazy("../../space/worldData"),
  quiet: lazy("./playerBotQuietTravelRuntime"),
  homeBase: lazy("./playerBotHomeBaseRuntime"),
  chain: lazy("./playerBotIndustryChainRuntime"),
  itemStore: lazy("../inventory/itemStore"),
  itemTypes: lazy("../inventory/itemTypeRegistry"),
  character: lazy("../character/characterState"),
  skills: lazy("../skills/skillState"),
  dungeons: lazy("../dungeon/dungeonRuntime"),
  universe: lazy("../dungeon/dungeonUniverseRuntime"),
  dungeonAuthority: lazy("../dungeon/dungeonAuthority"),
  loot: lazy("../dungeon/containerLootTables"),
  wormholes: lazy("../exploration/wormholes/wormholeRuntime"),
  wormholeAuthority: lazy("../exploration/wormholes/wormholeAuthority"),
  targetIds: lazy("../exploration/signatures/targetIdRuntime"),
  bots: lazy("./playerBotRuntime"),
  wallet: lazy("../account/walletState"),
  economy: lazy("./playerBotEconomyRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  fidelity: lazy("./playerBotFidelityRuntime"),
  transitions: lazy("../../space/transitions"),
  deposit: lazy("./playerBotCorpDepositRuntime"),
  hangars: lazy("./playerBotCorpHangarRuntime"),
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  random: () => Math.random(),
  now: () => Date.now(),
};

const claims = new Map(); // systemID -> { characterID, corporationID, until }
const skillIDs = new Map(); // skill name -> typeID
const candidateCache = new Map(); // systemID -> { at, sites }
let repo = null;
let state = null;
let filamentType = null;
let filamentDestinations = null;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_EXPLORATION ?? "1").trim() !== "0";
}

function envInt(name, fallback, min, max) {
  const value = Math.trunc(Number(process.env[name]));
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function maxJumps() {
  try { return Math.max(1, Math.min(20, Number(require("./playerBotConfigurationRuntime").setting("explorationRangeJumps", 6)))); } catch (_) { return envInt("EVEJS_PLAYER_BOTS_EXPLORE_MAX_JUMPS", 6, 1, 20); }
}
function chainDepth() { return envInt("EVEJS_PLAYER_BOTS_EXPLORE_CHAIN_DEPTH", 4, 0, 8); }
function maxSystemsPerTrip() { return envInt("EVEJS_PLAYER_BOTS_EXPLORE_MAX_SYSTEMS", 8, 1, 20); }
function returnValue() { return envInt("EVEJS_PLAYER_BOTS_EXPLORE_RETURN_ISK", 25_000_000, 0, 10_000_000_000); }
function filamentsCarried() { return envInt("EVEJS_PLAYER_BOTS_EXPLORE_FILAMENTS", 2, 0, 5); }
function strandingEnabled() { return String(process.env.EVEJS_PLAYER_BOTS_EXPLORE_STRANDING ?? "1").trim() !== "0"; }

// ------------------------------------------------------------------ state

function getRepo() {
  if (!repo) repo = deps.repo();
  return repo;
}

function readState() {
  if (state) return state;
  try {
    const store = getRepo();
    store.ensureTable(TABLE);
    const result = store.read(TABLE, PATH);
    state = result.success && result.data && typeof result.data === "object" ? result.data : {};
  } catch (_) { state = {}; }
  if (!state.corporations || typeof state.corporations !== "object") state.corporations = {};
  if (!state.hacked || typeof state.hacked !== "object") state.hacked = {};
  return state;
}

function saveState() {
  const current = readState();
  try {
    const store = getRepo();
    store.ensureTable(TABLE);
    const result = store.write(TABLE, PATH, current);
    if (!result.success) throw new Error(result.errorMsg || "write failed");
  } catch (_) { /* kept in memory; written again on the next report */ }
}

function chartFor(corporationID) {
  const corps = readState().corporations;
  const key = String(positive(corporationID));
  if (!corps[key]) {
    corps[key] = { systems: {}, wormholes: {}, stats: { trips: 0, systemsScanned: 0, wormholesCharted: 0, sitesHacked: 0, containersOpened: 0, lootUnits: 0 } };
  }
  const chart = corps[key];
  chart.systems ||= {};
  chart.wormholes ||= {};
  chart.stats ||= {};
  chart.stranded ||= {};
  return chart;
}

// Oldest first out, so a chart never grows without bound.
function trim(map, limit, stampOf) {
  const keys = Object.keys(map);
  if (keys.length <= limit) return;
  keys.sort((left, right) => stampOf(map[left]) - stampOf(map[right]));
  for (const key of keys.slice(0, keys.length - limit)) delete map[key];
}

function pruneHacked(now = deps.now()) {
  const hacked = readState().hacked;
  for (const [instanceID, at] of Object.entries(hacked)) {
    if (now - Number(at) > HACK_COOLDOWN_MS) delete hacked[instanceID];
  }
}

// ------------------------------------------------------------------ world

function system(systemID) {
  try { return deps.worldData().getSolarSystemByID(positive(systemID)) || null; } catch (_) { return null; }
}

function systemName(systemID) {
  const record = system(systemID);
  return String(record && (record.solarSystemName || record.itemName || record.name) || `System ${positive(systemID)}`);
}

function systemSecurity(systemID) {
  const record = system(systemID);
  const value = Number(record && (record.security ?? record.securityStatus));
  return Number.isFinite(value) ? value : null;
}

function wormholeClass(systemID) {
  try { return positive(deps.wormholeAuthority().getSystemClassID(positive(systemID), systemSecurity(systemID))); } catch (_) { return 0; }
}

// Wormhole space proper (C1-C6, Thera, shattered, drifter): systems a bot
// cannot base from and only scouts on paper.
function isWormholeSpace(systemID) {
  const id = positive(systemID);
  return id >= 31_000_000 && id < 32_000_000;
}

// What a pilot calls a system's class: C1-C6, Thera, a drifter or shattered
// system, or the security band of known space.
const CLASS_LABELS = Object.freeze({
  7: "High-sec", 8: "Low-sec", 9: "Null-sec", 12: "Thera", 13: "Shattered",
  14: "Sentinel", 15: "Barbican", 16: "Vidette", 17: "Conflux", 18: "Redoubt", 25: "Pochven",
});

function classLabelOf(classID) {
  const id = positive(classID);
  if (id >= 1 && id <= 6) return `C${id}`;
  return CLASS_LABELS[id] || (id ? `Class ${id}` : "Unknown");
}

// The signature ID a pilot's probe scanner shows for this site or hole, from
// the same encoder the game's scanner uses.
function signatureID(family, systemID, seedID) {
  if (!positive(systemID) || !positive(seedID)) return "";
  try { return String(deps.targetIds().encodeTargetID(family, positive(systemID), positive(seedID)) || ""); } catch (_) { return ""; }
}

// A hole type's rules: lifetime, total mass and the largest ship it takes.
function holeType(code) {
  const key = String(code || "").trim().toUpperCase();
  if (!key || key === "K162") return null;
  try {
    const record = deps.wormholeAuthority().getCodeTypeRecord(key);
    return record ? {
      code: key,
      targetClassID: positive(record.targetClassID),
      lifetimeHours: Math.round(positive(record.lifetimeMinutes) / 6) / 10,
      totalMass: positive(record.maxStableMass),
      maxJumpMass: positive(record.maxJumpMass),
      massRegeneration: positive(record.massRegeneration),
    } : null;
  } catch (_) { return null; }
}

// The ship-size class the game shows for a hole's jump mass.
function shipSize(maxJumpMass) {
  const mass = Number(maxJumpMass) || 0;
  if (!mass) return "";
  if (mass <= 20_000_000) return "Frigate";
  if (mass <= 300_000_000) return "Medium";
  if (mass <= 1_500_000_000) return "Large";
  return "Capital";
}

function massStatus(remaining, total) {
  const all = Number(total) || 0;
  if (all <= 0) return "stable";
  const ratio = (Number(remaining) || 0) / all;
  return ratio < 0.1 ? "critical" : ratio < 0.5 ? "reduced" : "stable";
}

function lifeStatus(expiresAtMs, now) {
  const left = (Number(expiresAtMs) || 0) - now;
  if (!(Number(expiresAtMs) > 0)) return "stable";
  return left <= 60 * 60_000 ? "critical" : left <= 4 * 60 * 60_000 ? "eol" : "stable";
}

function regionName(systemID) {
  const record = system(systemID);
  return String(record && record.regionName || "");
}

// A wormhole system's statics (code and where each leads) and its effect.
function wormholeSystemInfo(systemID) {
  if (!isWormholeSpace(systemID)) return { statics: [], effect: "" };
  let slots = [];
  let authority = null;
  try { slots = deps.wormholeAuthority().listStaticSlotsForSystem(positive(systemID)) || []; } catch (_) { slots = []; }
  try { authority = deps.wormholeAuthority().getSystemAuthority(positive(systemID)); } catch (_) { authority = null; }
  return {
    statics: slots.map((slot) => ({
      code: String(slot.code || "").toUpperCase(),
      leadsTo: classLabelOf(slot.targetClassID),
      lifetimeHours: Math.round(positive(slot.lifetimeMinutes) / 6) / 10,
      shipSize: shipSize(slot.maxJumpMass),
    })).filter((slot) => slot.code),
    effect: String(authority && (authority.environmentName || authority.environmentEffectTypeName) || ""),
  };
}

const SITE_GROUPS = Object.freeze({ data: "Data site", relic: "Relic site", combat: "Combat site", gas: "Gas site", ore: "Ore site", ice: "Ice site", ghost: "Ghost site" });

function siteGroup(family) {
  const key = String(family || "").toLowerCase();
  const words = key.replace(/[_-]+/g, " ").trim();
  return SITE_GROUPS[key] || (words ? `${words[0].toUpperCase()}${words.slice(1)} site` : "Site");
}

function securityBand(systemID) {
  const sec = systemSecurity(systemID);
  if (sec === null) return "";
  if (sec >= 0.45) return "highsec";
  if (sec > 0) return "lowsec";
  return "nullsec";
}

function stationIn(systemID) {
  try {
    const station = (deps.worldData().getStationsForSystem(positive(systemID)) || [])[0];
    return positive(station && (station.stationID || station.itemID));
  } catch (_) { return 0; }
}

function stationSystem(stationID) {
  const world = deps.worldData();
  let station = null;
  try { station = world.getStationByID(stationID) || (typeof world.getStructureByID === "function" ? world.getStructureByID(stationID) : null); } catch (_) { station = null; }
  return positive(station && station.solarSystemID);
}

// Where the explorer starts from and brings its loot back to: the
// corporation's industry hub (its Industry hangar), else its home base, else
// the pilot's own hub or wherever it is docked.
function baseFor(bot) {
  const corporationID = positive(bot && bot.corporationID);
  let plan = null;
  try { plan = corporationID ? deps.chain().getPlan(corporationID) : null; } catch (_) { plan = null; }
  if (plan && positive(plan.hubStationID)) return { stationID: positive(plan.hubStationID), officeID: positive(plan.officeID) };
  let home = null;
  try { home = corporationID ? deps.homeBase().getHomeBase(corporationID) : null; } catch (_) { home = null; }
  if (home && positive(home.stationID)) return { stationID: positive(home.stationID), officeID: 0 };
  if (positive(bot && bot.hubStationID)) return { stationID: positive(bot.hubStationID), officeID: 0 };
  const character = deps.character().getCharacterRecord(positive(bot && bot.characterID)) || {};
  const docked = positive(character.stationID || character.structureID);
  return docked ? { stationID: docked, officeID: 0 } : null;
}

// ------------------------------------------------------------------ skills

function skillID(name) {
  if (skillIDs.has(name)) return skillIDs.get(name);
  let typeID = 0;
  try {
    const found = deps.itemTypes().resolveItemByName(name, { exactOnly: true });
    typeID = found && found.success ? positive(found.match && found.match.typeID) : 0;
  } catch (_) { typeID = 0; }
  skillIDs.set(name, typeID);
  return typeID;
}

function skillLevels(characterID) {
  let map = null;
  try { map = deps.skills().getCharacterSkillMap(positive(characterID)); } catch (_) { map = null; }
  const levels = {};
  for (const [key, name] of Object.entries(SKILL_NAMES)) {
    const typeID = skillID(name);
    const record = typeID && map ? (typeof map.get === "function" ? map.get(typeID) : map[typeID]) : null;
    levels[key] = Math.max(0, Math.min(5, Math.trunc(Number(record && (record.trainedSkillLevel ?? record.skillLevel)) || 0)));
  }
  return levels;
}

// Chance a signature resolves to a warpable result in one scan pass.
function resolveChance(levels) {
  return Math.min(0.97, 0.55 + 0.07 * levels.astrometrics + 0.02 * (levels.rangefinding + levels.pinpointing + levels.acquisition));
}

function scanMinutes(levels) {
  const factor = Math.max(0.4, 1 - 0.05 * levels.astrometrics - 0.03 * (levels.rangefinding + levels.pinpointing + levels.acquisition));
  return SCAN_MINUTES * factor;
}

// Chance one container opens. Untrained pilots can still try (an analyzer
// needs the skill at 1 in game; the paper version is just harder).
// A Sisters of EVE hull with relic and data analyzers fitted (the
// exploration ladder's fit) opens more; any other ship, fewer.
function hackChance(levels, family, difficulty, kitted = true) {
  const skill = family === "relic" ? levels.archaeology : levels.hacking;
  const value = 0.35 + 0.11 * skill + 0.02 * levels.survey - 0.06 * Math.max(0, positive(difficulty) - 1);
  const tooled = kitted ? value + 0.1 : value * 0.6;
  return Math.max(0.1, Math.min(0.95, tooled));
}

// Is this pilot flying an exploration fit (playerBotOperationRuntime's
// exploration ladder)?
function explorationKitted(bot) {
  try { return require("./playerBotOperationRuntime").hasRoleShipFit(bot, "exploration") === true; } catch (_) { return false; }
}

// ------------------------------------------------------------------ sites

function siteRecord(instance) {
  const metadata = instance && instance.metadata || {};
  let template = null;
  try { template = deps.dungeonAuthority().getTemplateByIDReadOnly(instance.templateID); } catch (_) { template = null; }
  return {
    instanceID: positive(instance.instanceID),
    family: String(instance.siteFamily || instance.spawnFamilyKey || "unknown").toLowerCase(),
    kind: String(instance.siteKind || "").toLowerCase() === "signature" ? "signature" : "anomaly",
    label: String(metadata.label || template && (template.resolvedName || template.name) || instance.templateID || "Unknown site").slice(0, 80),
    difficulty: Math.max(1, positive(instance.difficulty || template && template.difficulty) || 1),
  };
}

// Public signature and anomaly sites in a system, from the persistent dungeon
// index (no scene needs to be loaded).
function listSites(systemID, now = deps.now(), options = {}) {
  const id = positive(systemID);
  const cached = candidateCache.get(id);
  if (cached && options.fresh !== true && now - cached.at < CANDIDATE_CACHE_MS) return cached.sites;
  let instances = [];
  try { instances = deps.dungeons().listActiveInstancesBySystem(id) || []; } catch (_) { instances = []; }
  const sites = instances
    .filter((instance) => instance && String(instance.instanceScope || "").toLowerCase() !== "private" &&
      !PRIVATE_KINDS.has(String(instance.siteKind || "").toLowerCase()) &&
      ["signature", "anomaly"].includes(String(instance.siteKind || "").toLowerCase()))
    .map(siteRecord)
    .filter((site) => site.instanceID);
  candidateCache.set(id, { at: now, sites });
  return sites;
}

// A system's sites are created when someone first enters it. A scan on
// paper enters nothing, so the explorer asks for them the way a scene load
// does: the site reconcile, run in slices in the background. Returns the
// systems asked for.
function warmSystems(systemIDs) {
  const asked = [];
  let universe = null;
  try { universe = deps.universe(); } catch (_) { universe = null; }
  if (!universe || typeof universe.scheduleSystemUniversePersistentSitesReconcile !== "function") return asked;
  for (const id of [...new Set(systemIDs.map(positive))].filter(Boolean).slice(0, MAX_WARM_SYSTEMS)) {
    try {
      const result = universe.scheduleSystemUniversePersistentSitesReconcile(id, { reason: "playerbot-explore", includeRandomAllocatedUniverseFamilies: true });
      if (result && result.success !== false) asked.push(id);
    } catch (_) { /* that system is scanned as it is */ }
    candidateCache.delete(id);
  }
  return asked;
}

// Still creating sites in any of these systems?
function warming(systemIDs) {
  let universe = null;
  try { universe = deps.universe(); } catch (_) { return false; }
  if (!universe || typeof universe.getSystemUniverseReconcileJob !== "function") return false;
  return systemIDs.some((id) => {
    try { const job = universe.getSystemUniverseReconcileJob(positive(id)); return Boolean(job && job.completed !== true); } catch (_) { return false; }
  });
}

// The wormhole systems a scout from this system can reach within the chain
// depth over live holes.
function chainSystems(startSystemID) {
  const pairs = pairsBySystem();
  const found = [];
  const seen = new Set([positive(startSystemID)]);
  let frontier = [positive(startSystemID)];
  for (let depth = 0; depth < chainDepth() && frontier.length; depth += 1) {
    const next = [];
    for (const id of frontier) {
      for (const pair of pairs.get(id) || []) {
        const far = positive(pair.sourceSystemID) === id ? positive(pair.destinationSystemID) : positive(pair.sourceSystemID);
        if (!far || seen.has(far) || !isWormholeSpace(far)) continue;
        seen.add(far);
        found.push(far);
        next.push(far);
      }
    }
    frontier = next;
  }
  return found;
}

// Active wormhole pairs indexed by every system they touch.
// The wormhole index is read for every candidate system of every choice;
// built once per PAIRS_CACHE_MS (holes open and close over hours).
const PAIRS_CACHE_MS = 30_000;
let pairsCache = { at: -Infinity, index: null };
function cachedPairsBySystem(now = deps.now()) {
  if (pairsCache.index && now - pairsCache.at < PAIRS_CACHE_MS) return pairsCache.index;
  const index = pairsBySystem();
  pairsCache = { at: now, index };
  return index;
}

function pairsBySystem() {
  let pairs = [];
  try { pairs = deps.wormholes().listPairViews({ includeUndiscovered: true }) || []; } catch (_) { pairs = []; }
  const index = new Map();
  for (const pair of pairs) {
    for (const systemID of [positive(pair.sourceSystemID), positive(pair.destinationSystemID)]) {
      if (!systemID) continue;
      if (!index.has(systemID)) index.set(systemID, []);
      index.get(systemID).push(pair);
    }
  }
  return index;
}

// ------------------------------------------------------------------ choosing

function neighbours(systemID) {
  try { return deps.quiet()._testing.neighbours(systemID) || []; } catch (_) { return []; }
}

// How much a system is worth a trip for this corporation right now.
function scoreSystem(systemID, chart, pairs, now) {
  const hacked = readState().hacked;
  const holes = (pairs.get(systemID) || []).filter((pair) => {
    const known = chart.wormholes[String(pair.pairID)];
    return !known || now - Number(known.lastSeenAt || 0) > RESCAN_MS;
  }).length;
  const sites = listSites(systemID, now).filter((site) => HACKABLE_FAMILIES[site.family] && !hacked[String(site.instanceID)]).length;
  const scanned = chart.systems[String(systemID)];
  const stale = !scanned || now - Number(scanned.scannedAt || 0) > RESCAN_MS ? 1 : 0;
  return { holes, sites, stale, value: holes * 3 + Math.min(sites, MAX_HACKS_PER_SYSTEM) * 2 + stale };
}

// The best system within range (breadth-first over gates) from the base.
// The known-space systems with a station around a base, by jumps (gates do
// not change): built once per base.
const ringCache = new Map(); // baseSystemID:maxJumps -> [{ systemID, stationID, hops }]
function systemsAround(start, jumps) {
  const key = `${start}:${jumps}`;
  if (ringCache.has(key)) return ringCache.get(key);
  const ring = [];
  const seen = new Set([start]);
  let frontier = [start];
  for (let hop = 0; hop <= jumps && frontier.length; hop += 1) {
    for (const systemID of frontier) {
      if (isWormholeSpace(systemID)) continue;
      const stationID = stationIn(systemID);
      if (stationID) ring.push({ systemID, stationID, hops: hop });
    }
    const next = [];
    for (const systemID of frontier) {
      for (const other of neighbours(systemID)) {
        if (!seen.has(other)) { seen.add(other); next.push(other); }
      }
    }
    frontier = next;
  }
  if (ringCache.size > 2_000) ringCache.clear();
  ringCache.set(key, ring);
  return ring;
}

// The best system within range from the base. options.staleHops: how far a
// stale scan alone is worth flying for (2 for explorers by trade, who go
// where the finds are; the whole range for pilots given exploration as a made
// job, so each corporation has more than a handful of targets).
function findTarget(bot, base, now = deps.now(), options = {}) {
  const start = stationSystem(base.stationID);
  if (!start) return null;
  const corporationID = positive(bot.corporationID);
  const chart = chartFor(corporationID);
  const pairs = cachedPairsBySystem(now);
  const staleHops = Number.isFinite(options.staleHops) ? options.staleHops : 2;
  let best = null;
  for (const { systemID, stationID, hops: hop } of systemsAround(start, maxJumps())) {
    const claim = claims.get(systemID);
    if (claim && claim.until > now && claim.characterID !== positive(bot.characterID)) continue;
    const score = scoreSystem(systemID, chart, pairs, now);
    // Only worth flying for: a fresh hole, a site to hack, or (close enough) a stale scan.
    if (!score.holes && !score.sites && !(score.stale && hop <= staleHops)) continue;
    const weighted = score.value - hop * 0.35;
    if (!best || weighted > best.weighted) best = { systemID, stationID, hops: hop, weighted, ...score };
  }
  return best;
}

// Which exploration trip, if any, this pilot should take. The director asks
// for explorers only; an order from the dashboard or a corporation work order
// (options.ordered) sends any pilot, even with exploration work turned off.
function chooseExploration(bot, options = {}) {
  if (!bot) return null;
  if (options.ordered !== true && (!enabled() || String(bot.specialty || "") !== "exploration")) return null;
  const corporationID = positive(bot.corporationID);
  if (!corporationID) return null;
  const base = baseFor(bot);
  if (!base) return null;
  const now = deps.now();
  const target = findTarget(bot, base, now, options.ordered === true ? { staleHops: maxJumps() } : {});
  if (!target) return null;
  claims.set(target.systemID, { characterID: positive(bot.characterID), corporationID, until: now + CLAIM_MS });
  return {
    targetSystemID: target.systemID,
    siteStationID: target.stationID,
    baseStationID: base.stationID,
    officeID: base.officeID || 0,
    expected: { wormholes: target.holes, sites: target.sites },
  };
}

// ------------------------------------------------------------------ reporting

// One connection as a mapper records it: both signature IDs, the hole's type
// and where it leads from this side, the type's rules, and the mass and life
// the pilot saw. A later sighting updates it; when it was first seen and
// first seen at end of life are kept.
function chartWormhole(chart, pair, seenFromSystemID, depth, bot, now) {
  const key = String(pair.pairID);
  const existing = chart.wormholes[key];
  // Seen again from its far side (the hole the pilot came in by): it keeps the
  // direction and depth it was first charted with.
  const flipped = Boolean(existing && positive(existing.toSystemID) === positive(seenFromSystemID));
  const here = flipped ? positive(existing.fromSystemID) : positive(seenFromSystemID);
  if (flipped) depth = Number(existing.depth) || 0;
  const fromSource = positive(pair.sourceSystemID) === here;
  const toSystemID = fromSource ? positive(pair.destinationSystemID) : positive(pair.sourceSystemID);
  const code = String((fromSource ? pair.sourceCode : pair.destinationCode) || "").toUpperCase().slice(0, 8);
  const farCode = String((fromSource ? pair.destinationCode : pair.sourceCode) || "").toUpperCase().slice(0, 8);
  const type = holeType(code !== "K162" && code ? code : farCode);
  const remainingMass = Math.max(0, Number(pair.remainingMass) || 0);
  const totalMass = Math.max(0, Number(pair.totalMass) || 0);
  const expiresAtMs = Math.max(0, Number(pair.expiresAtMs) || 0);
  const life = lifeStatus(expiresAtMs, now);
  const leadsToClassID = wormholeClass(toSystemID);
  chart.wormholes[key] = {
    pairID: pair.pairID,
    kind: pair.kind || "",
    fromSystemID: here,
    toSystemID,
    code,
    farCode,
    typeCode: type ? type.code : (code || farCode),
    sigID: signatureID("wormhole", here, fromSource ? pair.sourceEndpointID : pair.destinationEndpointID),
    farSigID: signatureID("wormhole", toSystemID, fromSource ? pair.destinationEndpointID : pair.sourceEndpointID),
    leadsToClassID,
    leadsTo: classLabelOf(leadsToClassID),
    lifetimeHours: type ? type.lifetimeHours : 0,
    shipSize: shipSize(type ? type.maxJumpMass : pair.maxJumpMass),
    maxJumpMass: type ? type.maxJumpMass : 0,
    massStatus: massStatus(remainingMass, totalMass),
    lifeStatus: life,
    eolSeenAt: life !== "stable" ? (existing && existing.eolSeenAt) || now : 0,
    stability: String(pair.stabilityLabel || ""),
    age: String(pair.ageLabel || ""),
    maxShipMass: String(pair.maxShipJumpMassLabel || ""),
    remainingMass,
    totalMass,
    expiresAtMs,
    depth,
    firstSeenAt: existing ? existing.firstSeenAt : now,
    lastSeenAt: now,
    reportedBy: positive(bot.characterID),
    reportedByName: String(bot.characterName || ""),
  };
  return !existing;
}

function chartSystem(chart, systemID, sites, unresolved, bot, now, extra = {}) {
  const byFamily = {};
  for (const site of sites) byFamily[site.family] = (byFamily[site.family] || 0) + 1;
  chart.systems[String(systemID)] = {
    systemID: positive(systemID),
    scannedAt: now,
    scannedBy: positive(bot.characterID),
    scannedByName: String(bot.characterName || ""),
    sites: sites.slice(0, 40).map((site) => ({
      instanceID: site.instanceID,
      sigID: signatureID(site.kind === "signature" ? "scene-signature" : "scene-anomaly", systemID, site.instanceID),
      family: site.family,
      group: siteGroup(site.family),
      kind: site.kind,
      label: site.label,
      difficulty: site.difficulty,
    })),
    byFamily,
    unresolved,
    ...extra,
  };
}

// Scan one system as a prober does: every anomaly shows at once; each
// signature resolves per pass with a chance set by skills, up to SCAN_PASSES
// passes. Holes are signatures too. Returns what resolved, what did not and
// how many passes it took.
function scanHere(systemID, levels, random) {
  const chance = resolveChance(levels);
  const resolvedIn = () => {
    for (let pass = 1; pass <= SCAN_PASSES; pass += 1) if (random() < chance) return pass;
    return 0;
  };
  let passes = 1;
  const found = [];
  let unresolved = 0;
  for (const site of listSites(systemID)) {
    if (site.kind === "anomaly") { found.push(site); continue; }
    const pass = resolvedIn();
    if (pass) { found.push(site); passes = Math.max(passes, pass); } else unresolved += 1;
  }
  const holes = [];
  for (const pair of pairsBySystem().get(positive(systemID)) || []) {
    const pass = resolvedIn();
    if (pass) { holes.push(pair); passes = Math.max(passes, pass); } else unresolved += 1;
  }
  return { found, holes, unresolved, passes };
}

function farSide(pair, systemID) {
  return positive(pair.sourceSystemID) === positive(systemID) ? positive(pair.destinationSystemID) : positive(pair.sourceSystemID);
}

// The next hole to take, as a mapper would pick it: unvisited wormhole space
// within the chain depth, not on its last hour or critical mass, preferring
// systems this corporation has not scanned lately and healthy holes.
function chooseNextHole(operation, now) {
  const walk = operation.walk;
  if ((walk.path || []).length >= chainDepth()) return null;
  const chart = chartFor(operation.corporationID);
  const visited = new Set(walk.visited || []);
  const live = stillActivePairIDs();
  let best = null;
  for (const exit of walk.exits || []) {
    if (visited.has(exit.systemID) || !isWormholeSpace(exit.systemID)) continue;
    if (live && !live.has(String(exit.pairID))) continue;
    const hole = chart.wormholes[String(exit.pairID)] || {};
    if (hole.lifeStatus === "critical" || hole.massStatus === "critical") continue;
    const scanned = chart.systems[String(exit.systemID)];
    let score = !scanned || now - Number(scanned.scannedAt || 0) > RESCAN_MS ? 3 : 0;
    if (hole.lifeStatus === "eol") score -= 2;
    if (hole.massStatus === "reduced") score -= 1;
    if (!best || score > best.score) best = { ...exit, score };
  }
  return best;
}

// What the haul is worth: reference price, else the type's base price.
function unitPrice(typeID) {
  let price = 0;
  try { price = Number(deps.economy().getJitaReferencePrice(positive(typeID))) || 0; } catch (_) { price = 0; }
  if (price > 0) return price;
  try { return Number((deps.itemTypes().resolveItemByTypeID(positive(typeID)) || {}).basePrice) || 0; } catch (_) { return 0; }
}

function haulValue(haul) {
  return Object.entries(haul || {}).reduce((sum, [typeID, units]) => sum + unitPrice(typeID) * (Number(units) || 0), 0);
}

function isk(value) {
  const amount = Number(value) || 0;
  return amount >= 1e6 ? `${(amount / 1e6).toFixed(1)}M ISK` : `${Math.round(amount).toLocaleString("en-US")} ISK`;
}

// ------------------------------------------------------------------ hacking

function lootTypeID(entry) {
  const type = entry && entry.itemType;
  return positive(type && typeof type === "object" ? type.typeID : type);
}

// Hack the system's data and relic sites, container by container.
function hackSites(sites, systemID, levels, operationID, random, now, kitted = true) {
  const hacked = readState().hacked;
  const loot = deps.loot();
  const haul = {};
  const report = [];
  for (const site of sites.filter((entry) => HACKABLE_FAMILIES[entry.family] && !hacked[String(entry.instanceID)]).slice(0, MAX_HACKS_PER_SYSTEM)) {
    const containers = 3 + (site.difficulty > 2 ? 1 : 0);
    let opened = 0;
    for (let index = 0; index < containers; index += 1) {
      if (random() >= hackChance(levels, site.family, site.difficulty, kitted)) continue;
      opened += 1;
      let entries = null;
      try {
        entries = loot.rollTieredContainerLoot({
          profileKey: HACKABLE_FAMILIES[site.family],
          role: "container",
          siteLabel: site.label,
          securityBand: securityBand(systemID),
          seed: `playerbot-explore:${site.instanceID}:${operationID}:${index}`,
        });
      } catch (_) { entries = null; }
      for (const entry of Array.isArray(entries) ? entries : []) {
        const typeID = lootTypeID(entry);
        const quantity = Math.max(1, Math.trunc(Number(entry.quantity) || 1));
        if (typeID) haul[String(typeID)] = (haul[String(typeID)] || 0) + quantity;
      }
    }
    hacked[String(site.instanceID)] = now;
    report.push({ instanceID: site.instanceID, family: site.family, label: site.label, containers, opened });
  }
  return { haul, report };
}

// ------------------------------------------------------------------ filaments

function filament() {
  if (filamentType) return filamentType;
  try {
    const found = deps.itemTypes().resolveItemByName(FILAMENT_NAME, { exactOnly: true });
    const match = found && found.success && found.match;
    if (match && positive(match.typeID)) filamentType = { typeID: positive(match.typeID), volume: Number(match.volume) || 0.1 };
  } catch (_) { filamentType = null; }
  return filamentType;
}

function shipOf(bot) {
  const character = deps.character().getCharacterRecord(positive(bot && bot.characterID)) || {};
  return { character, shipID: positive(character.shipID) };
}

function filamentStacks(bot) {
  const type = filament();
  const { shipID } = shipOf(bot);
  if (!type || !shipID) return [];
  const store = deps.itemStore();
  let items = [];
  try { items = store.listCharacterItems(positive(bot.characterID), { locationID: shipID, flagID: store.ITEM_FLAGS.CARGO_HOLD }) || []; } catch (_) { items = []; }
  return items.filter((item) => positive(item.typeID) === type.typeID);
}

function filamentCount(bot) {
  return filamentStacks(bot).reduce((sum, item) => sum + Math.max(1, positive(item.stacksize ?? item.quantity) || 1), 0);
}

// Docked, before a trip: top the hold up to filamentsCarried() Needlejack
// filaments, paid from the pilot's wallet at the reference price plus
// FILAMENT_MARKUP (station stores, the same way rearming buys ammunition).
async function stockFilaments(bot) {
  const wanted = filamentsCarried();
  const type = filament();
  const have = type ? filamentCount(bot) : 0;
  if (!wanted || have >= wanted) return { have, bought: 0, cost: 0, short: "" };
  if (!type) return { have, bought: 0, cost: 0, short: "this server has no Needlejack filament type" };
  const { character, shipID } = shipOf(bot);
  if (!shipID || !positive(character.stationID || character.structureID)) return { have, bought: 0, cost: 0, short: "not docked" };
  let price = 0;
  try { price = Number(deps.economy().getJitaReferencePrice(type.typeID)) || 0; } catch (_) { price = 0; }
  price = (price > 0 ? price : FILAMENT_FALLBACK_PRICE) * FILAMENT_MARKUP;
  let budget = 0;
  try { budget = Number((deps.wallet().getCharacterWallet(positive(bot.characterID)) || {}).balance) || 0; } catch (_) { budget = 0; }
  const units = Math.min(wanted - have, Math.floor(budget / price));
  if (units < 1) return { have, bought: 0, cost: 0, short: "no ISK for more" };
  const store = deps.itemStore();
  const granted = store.grantItemsToOwnerLocation(positive(bot.characterID), shipID, store.ITEM_FLAGS.CARGO_HOLD, [{ itemType: type.typeID, quantity: units }]);
  if (!granted || granted.success === false) return { have, bought: 0, cost: 0, short: `could not load them (${granted && granted.errorMsg || "unknown"})` };
  const cost = Math.round(units * price * 100) / 100;
  try {
    await deps.wallet().adjustCharacterBalanceAsync(positive(bot.characterID), -cost, { description: `Exploration: ${units} ${FILAMENT_NAME}`.slice(0, 100) }, { source: "playerbot-explore-filament" });
  } catch (_) { /* stocked; the fee could not be booked */ }
  return { have: have + units, bought: units, cost, short: "" };
}

function useOneFilament(bot) {
  const stack = filamentStacks(bot)[0];
  if (!stack) return false;
  try {
    const result = deps.itemStore().consumeInventoryItemQuantity(positive(stack.itemID), 1);
    return Boolean(result && result.success !== false);
  } catch (_) { return false; }
}

// Null-sec systems with a station, outside Jove space and Pochven.
function filamentDestination(random) {
  if (!filamentDestinations) {
    filamentDestinations = [];
    let systems = [];
    try { systems = deps.worldData().getSolarSystems() || []; } catch (_) { systems = []; }
    for (const entry of systems) {
      const id = positive(entry.solarSystemID);
      if (!id || isWormholeSpace(id) || id >= 32_000_000 || FILAMENT_EXCLUDED_REGIONS.has(positive(entry.regionID))) continue;
      if (!(Number(entry.security) < 0)) continue;
      const stationID = stationIn(id);
      if (stationID) filamentDestinations.push({ systemID: id, stationID });
    }
  }
  if (!filamentDestinations.length) return null;
  return filamentDestinations[Math.min(filamentDestinations.length - 1, Math.floor(random() * filamentDestinations.length))];
}

// ------------------------------------------------------------------ stranding

// Chance the hole an explorer dived through is gone when it turns back: other
// traffic, mass and age. Critical mass and end of life weigh most.
function collapseRisk(hole, now = deps.now()) {
  if (!hole) return 0.03;
  let risk = 0.03;
  const total = Number(hole.totalMass) || 0;
  const left = total > 0 ? (Number(hole.remainingMass) || 0) / total : 1;
  if (left < 0.1) risk += 0.2;
  else if (left < 0.5) risk += 0.06;
  const expires = Number(hole.expiresAtMs) || 0;
  if (expires && expires - now < 4 * 60 * 60_000) risk += 0.15;
  return Math.min(0.5, risk);
}

function enterStranded(operation, bot, cutOff, kit, now) {
  const { shipID } = shipOf(bot);
  const levels = skillLevels(bot.characterID);
  const filaments = filamentCount(bot);
  operation.stage = "stranded";
  operation.stranded = {
    systemID: cutOff.systemID,
    pairID: cutOff.pairID,
    since: now,
    scans: 0,
    nextScanAt: now + Math.round(STRANDED_SCAN_MINUTES * (scanMinutes(levels) / SCAN_MINUTES) * 60_000),
    inSpace: Boolean(operation.walk && operation.walk.inSpace),
    shipID,
  };
  if (operation.walk) operation.walk.current = cutOff.systemID;
  const chart = chartFor(operation.corporationID);
  chart.stranded[String(positive(bot.characterID))] = {
    characterID: positive(bot.characterID),
    name: String(bot.characterName || ""),
    systemID: cutOff.systemID,
    since: now,
    filaments,
    inSpace: operation.stranded.inSpace,
  };
  chart.stats.strandings = (Number(chart.stats.strandings) || 0) + 1;
  saveState();
  warmSystems([cutOff.systemID]);
  kit.record(operation, `The wormhole${cutOff.code ? ` ${cutOff.code}` : ""} back to ${systemName(cutOff.fromSystemID)} collapsed behind ${bot.characterName || "the pilot"}: ` +
    `stranded in ${systemName(cutOff.systemID)} with ${filaments} filament(s); scanning for a way out.`);
}

function updateStrandedReport(operation, bot, fields) {
  const entry = chartFor(operation.corporationID).stranded[String(positive(bot.characterID))];
  if (!entry) return;
  Object.assign(entry, fields);
  saveState();
}

function clearStranded(operation, bot, outcome) {
  const chart = chartFor(operation.corporationID);
  delete chart.stranded[String(positive(bot.characterID))];
  if (outcome) chart.stats[outcome] = (Number(chart.stats[outcome]) || 0) + 1;
  saveState();
  operation.wasStranded = { ...operation.stranded, endedAt: deps.now(), outcome: outcome || "" };
  delete operation.stranded;
  delete operation.strandedThreat;
}

// A player came near: the pilot is put in space at a safe spot 1,500-6,000 km
// off a planet (or any celestial) in its wormhole system, where it can be
// probed down. Also how a pilot already in space moves on to the next system.
function putInSpace(bot, systemID, random) {
  let celestials = [];
  try { celestials = deps.worldData().getCelestialsForSystem(systemID) || []; } catch (_) { celestials = []; }
  const planets = celestials.filter((entry) => positive(entry.groupID) === 7 && entry.position);
  const pool = planets.length ? planets : celestials.filter((entry) => entry.position);
  if (!pool.length) return false;
  const anchor = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
  const angle = random() * Math.PI * 2;
  const offset = SAFE_SPOT_METRES[0] + random() * (SAFE_SPOT_METRES[1] - SAFE_SPOT_METRES[0]);
  const direction = { x: Math.cos(angle), y: (random() - 0.5) * 0.2, z: Math.sin(angle) };
  const at = anchor.position;
  const spawnState = {
    anchorType: "celestial",
    anchorID: positive(anchor.itemID),
    anchorName: String(anchor.itemName || `Celestial ${anchor.itemID}`),
    position: { x: Number(at.x) + direction.x * offset, y: Number(at.y) + direction.y * offset, z: Number(at.z) + direction.z * offset },
    direction,
  };
  try {
    const moved = deps.transitions().jumpSessionToSolarSystem(deps.space().getActorSession(bot), positive(systemID), { spawnStateOverride: spawnState, countsTowardJumpGoal: false });
    return Boolean(moved && moved.success !== false);
  } catch (_) { return false; }
}

function nearestStation(systemID, maxHops = EXIT_STATION_HOPS) {
  const seen = new Set([positive(systemID)]);
  let frontier = [positive(systemID)];
  for (let hop = 0; hop <= maxHops && frontier.length; hop += 1) {
    for (const id of frontier) {
      const stationID = stationIn(id);
      if (stationID) return { systemID: id, stationID };
    }
    const next = [];
    for (const id of frontier) for (const other of neighbours(id)) if (!seen.has(other)) { seen.add(other); next.push(other); }
    frontier = next;
  }
  return null;
}

// A hole out of the stranded system to known space with a station near its
// far side. Holes a corporation mate has charted are always found; others
// resolve like any signature.
function findExit(operation, bot, systemID, now, random) {
  const chart = chartFor(operation.corporationID);
  const levels = skillLevels(bot.characterID);
  const chance = resolveChance(levels);
  let best = null;
  for (const pair of pairsBySystem().get(positive(systemID)) || []) {
    const far = positive(pair.sourceSystemID) === positive(systemID) ? positive(pair.destinationSystemID) : positive(pair.sourceSystemID);
    const regionID = positive(deps.worldData().getSolarSystemByID(far)?.regionID);
    if (!far || isWormholeSpace(far) || far >= 32_000_000 || FILAMENT_EXCLUDED_REGIONS.has(regionID)) continue;
    const known = Boolean(chart.wormholes[String(pair.pairID)]);
    if (!known && random() >= chance) continue;
    chartWormhole(chart, pair, systemID, 1, bot, now);
    const dock = nearestStation(far);
    if (!dock || FILAMENT_EXCLUDED_REGIONS.has(positive(deps.worldData().getSolarSystemByID(dock.systemID)?.regionID))) continue;
    const route = deps.space().findStargateRoute;
    if (typeof route === "function" && !route(dock.systemID, stationSystem(operation.baseStationID))?.success) continue;
    const code = String((positive(pair.sourceSystemID) === positive(systemID) ? pair.sourceCode : pair.destinationCode) || "");
    if (!best || (known && !best.known)) best = { systemID: far, stationID: dock.stationID, dockSystemID: dock.systemID, code, known };
  }
  saveState();
  return best;
}

function leaveWormhole(operation, bot, kit, now, stationID, outcome, message) {
  let moved = null;
  try {
    moved = deps.transitions().jumpSessionToStation(deps.space().getActorSession(bot), positive(stationID));
  } catch (error) { moved = { success: false, errorMsg: error.message }; }
  if (!moved || moved.success === false) {
    operation.stranded.nextScanAt = now + 60_000;
    kit.record(operation, `Could not get out yet (${moved && moved.errorMsg || "unknown"}); trying again shortly.`);
    kit.save(operation);
    return { delayMs: 60_000 };
  }
  clearStranded(operation, bot, outcome);
  if (operation.walk) operation.walk.inSpace = false;
  operation.stage = "to-base";
  kit.record(operation, message);
  kit.save(operation);
  return { delayMs: STEP_MS };
}

function useFilamentOut(operation, bot, kit, now, random, why) {
  const destination = filamentDestination(random);
  if (!destination || !useOneFilament(bot)) return null;
  return leaveWormhole(operation, bot, kit, now, destination.stationID, "filamentEscapes",
    `${why} Activated a ${FILAMENT_NAME}: landed in ${systemName(destination.systemID)} (null-sec); heading home.`);
}

async function advanceStranded(operation, bot, kit, now, random) {
  const stranded = operation.stranded;
  if (!stranded) { operation.stage = "to-base"; kit.save(operation); return { delayMs: STEP_MS }; }
  const where = systemName(stranded.systemID);
  const { character, shipID } = shipOf(bot);
  if (stranded.inSpace) {
    if (stranded.shipID && shipID !== stranded.shipID) {
      clearStranded(operation, bot, "strandedLosses");
      claims.delete(positive(operation.targetSystemID));
      return kit.finish(operation, `Lost the ship while stranded in ${where}.`);
    }
    if (positive(character.stationID || character.structureID)) {
      clearStranded(operation, bot, "");
      operation.stage = "to-base";
      kit.record(operation, "Docked again (recalled); heading home.");
      kit.save(operation);
      return { delayMs: STEP_MS };
    }
  }
  if (operation.strandedThreat) {
    const step = useFilamentOut(operation, bot, kit, now, random, `Hostile in ${where}.`);
    if (step) return step;
  }
  if (!stranded.inSpace) {
    let seen = false;
    try { seen = !deps.fidelity().shouldSimulate(stranded.systemID, { characterID: bot.characterID }); } catch (_) { seen = false; }
    if (seen && putInSpace(bot, stranded.systemID, random)) {
      stranded.inSpace = true;
      updateStrandedReport(operation, bot, { inSpace: true });
      kit.record(operation, `A pilot is near ${where}: waiting at a safe spot, in space.`);
      kit.save(operation);
    }
  }
  if (now < Number(stranded.nextScanAt)) return { delayMs: Math.max(STEP_MS, Math.min(30_000, Number(stranded.nextScanAt) - now)) };
  stranded.scans = (Number(stranded.scans) || 0) + 1;
  const exit = findExit(operation, bot, stranded.systemID, now, random);
  if (exit) {
    return leaveWormhole(operation, bot, kit, now, exit.stationID, "strandedExits",
      `Found a way out of ${where}${exit.known ? " on the corporation's map" : ""}: ${exit.code || "a wormhole"} to ${systemName(exit.systemID)}` +
      `${exit.dockSystemID !== exit.systemID ? `, docked in ${systemName(exit.dockSystemID)}` : ""}; heading home.`);
  }
  const filaments = filamentCount(bot);
  if (stranded.scans >= STRANDED_SCANS_BEFORE_FILAMENT && filaments > 0) {
    const step = useFilamentOut(operation, bot, kit, now, random, `No way out of ${where} after ${stranded.scans} scans.`);
    if (step) return step;
  }
  if (now - Number(stranded.since) > STRANDED_MAX_MS) {
    return leaveWormhole(operation, bot, kit, now, operation.baseStationID, "strandedRescues",
      `Stranded in ${where} for ${Math.round((now - Number(stranded.since)) / 3_600_000)} hours: a corporation scout found a route out; heading home.`);
  }
  stranded.nextScanAt = now + STRANDED_RETRY_MS;
  updateStrandedReport(operation, bot, { filaments, scans: stranded.scans });
  kit.record(operation, `Scan ${stranded.scans} of ${where}: no way out yet${filaments ? "" : " and no filament"}; scanning again in ${Math.round(STRANDED_RETRY_MS / 60_000)} minutes.`);
  kit.save(operation);
  return { delayMs: 30_000 };
}

// A hostile near an explorer in wormhole space: a stranded one filaments out
// at its next step, one working the chain heads home.
function noteThreat(operation, reason = "") {
  if (!operation || operation.kind !== "explore") return false;
  if (operation.stage === "stranded") {
    operation.strandedThreat = { at: deps.now(), reason: String(reason).slice(0, 120) };
    if (operation.stranded) operation.stranded.nextScanAt = 0;
    return true;
  }
  if (["scan", "hack", "jump"].includes(operation.stage) && operation.walk && isWormholeSpace(operation.walk.current)) {
    operation.walkThreat = { at: deps.now(), reason: String(reason).slice(0, 120) };
    operation.workEndsAt = 0;
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ operation

const WALK_STAGES = new Set(["scan", "hack", "jump", "return", "exit"]);

function claimTarget(operation, now) {
  const id = positive(operation.targetSystemID);
  if (id) claims.set(id, { characterID: positive(operation.characterID), corporationID: positive(operation.corporationID), until: now + CLAIM_MS });
}

function startScan(operation, bot, kit, now, systemID) {
  const levels = skillLevels(bot.characterID);
  operation.workEndsAt = now + Math.round(scanMinutes(levels) * 60_000);
  operation.warmed = warmSystems([systemID]);
  operation.stage = "scan";
  kit.record(operation, `Launching probes in ${systemName(systemID)}${isWormholeSpace(systemID) ? ` (${classLabelOf(wormholeClass(systemID))})` : ""}.`);
  kit.save(operation);
  return { delayMs: Math.max(STEP_MS, Math.min(60_000, operation.workEndsAt - now)) };
}

// Where the haul goes, by the corporation's rules for mined ore: its
// headquarters hangar when it takes deposits, its industry office when it is
// building (invention wants datacores, decryptors and relic salvage), and
// otherwise the market at base.
function decideDropoff(operation) {
  const corporationID = positive(operation.corporationID);
  let deposit = null;
  try { deposit = deps.deposit(); } catch (_) { deposit = null; }
  try {
    if (deposit && deposit.isEnabled(corporationID)) {
      const depot = deposit.resolveDepot(corporationID);
      if (depot && positive(depot.stationID)) return { mode: "deposit", stationID: positive(depot.stationID) };
    }
  } catch (_) { /* fall through to the next rule */ }
  if (positive(operation.officeID)) return { mode: "industry", stationID: positive(operation.baseStationID), officeID: positive(operation.officeID) };
  return { mode: "sell", stationID: positive(operation.baseStationID) };
}

function lootStacks(bot, stationID, haul) {
  const store = deps.itemStore();
  let items = [];
  try { items = store.listCharacterItems(positive(bot.characterID), { locationID: positive(stationID), flagID: store.ITEM_FLAGS.HANGAR }) || []; } catch (_) { items = []; }
  return items.filter((item) => String(positive(item.typeID)) in (haul || {}));
}

function fileStacks(operation, stacks, target) {
  const store = deps.itemStore();
  const corporationID = positive(operation.corporationID);
  let filed = 0;
  for (const item of stacks) {
    let destination = target;
    for (let attempt = 0; attempt < 2 && destination; attempt += 1) {
      const result = store.transferItemToOwnerLocationIdempotent(Number(item.itemID), corporationID, destination.locationID, destination.flagID, null, {
        receiptKey: `playerbot-explore:${operation.operationID}:${item.itemID}`,
        fingerprint: { itemID: Number(item.itemID), corporationID, locationID: destination.locationID, flagID: destination.flagID },
      });
      if (result && result.success) { filed += 1; break; }
      destination = attempt === 0 ? destination.fallback : null;
    }
  }
  return filed;
}

async function dropOff(operation, bot, kit) {
  const plan = operation.dropoff;
  const stacks = lootStacks(bot, plan.stationID, operation.haul);
  const value = isk(operation.haulValue);
  if (!stacks.length) return kit.finish(operation, `Exploration done (${value} haul): nothing left to drop off.`);
  if (plan.mode === "deposit") {
    const deposit = deps.deposit();
    let prepared = null;
    try {
      if (deposit.getSettings(operation.corporationID).target === "hangar") {
        prepared = await deps.hangars().prepareDeposit(bot, positive(operation.corporationID), plan.stationID, "explore");
      }
    } catch (_) { prepared = null; }
    const target = deposit.describeTarget(positive(operation.corporationID), plan.stationID, prepared);
    const filed = fileStacks(operation, stacks, target);
    return kit.finish(operation, `Exploration done: deposited ${filed} stack(s) worth about ${value} in ${target.label}.`);
  }
  if (plan.mode === "industry") {
    const filed = fileStacks(operation, stacks, { locationID: plan.officeID, flagID: 117, label: "the Industry hangar", fallback: null });
    if (filed) return kit.finish(operation, `Exploration done: filed ${filed} stack(s) worth about ${value} in the corporation's Industry hangar.`);
  }
  if (typeof kit.sellLoot === "function") {
    const sale = await kit.sellLoot(operation, bot, plan.stationID, Object.keys(operation.haul || {}).map(Number));
    return kit.finish(operation, `Exploration done: haul worth about ${value} put on the market at base` +
      `${sale && Number(sale.proceeds) ? ` (${isk(sale.proceeds)} sold so far)` : ""}.`);
  }
  return kit.finish(operation, `Exploration done: haul worth about ${value} left in the pilot's hangar at base.`);
}

// Pilots in wormhole space appear in space when a player comes near, and
// once in space they stay there as they move on.
function keepPresence(operation, bot, kit, now, random) {
  const walk = operation.walk;
  if (!walk || !isWormholeSpace(walk.current)) return null;
  const { character, shipID } = shipOf(bot);
  if (walk.inSpace) {
    if (walk.shipID && shipID !== walk.shipID) {
      claims.delete(positive(operation.targetSystemID));
      return kit.finish(operation, `Lost the ship in ${systemName(walk.current)}.`);
    }
    if (positive(character.stationID || character.structureID)) {
      walk.inSpace = false;
      operation.stage = "to-base";
      kit.record(operation, "Docked again (recalled); taking the haul home.");
      kit.save(operation);
      return { delayMs: STEP_MS };
    }
    return null;
  }
  let seen = false;
  try { seen = !deps.fidelity().shouldSimulate(walk.current, { characterID: bot.characterID }); } catch (_) { seen = false; }
  if (seen && putInSpace(bot, walk.current, random)) {
    walk.inSpace = true;
    walk.shipID = shipID;
    kit.record(operation, `A pilot is near ${systemName(walk.current)}: working it in space.`);
    kit.save(operation);
  }
  return null;
}

// The way home is the path in. A hole on it that has collapsed (live state),
// or one lost to a roll weighted by mass and age, strands the pilot on the far
// side of the break.
function checkWayBack(operation, now, random) {
  const path = operation.walk.path || [];
  if (!path.length) return null;
  const live = stillActivePairIDs();
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (live && !live.has(String(path[index].pairID))) return { ...path[index], real: true, at: positive(path[index].to) };
  }
  if (!strandingEnabled()) return null;
  const chart = chartFor(operation.corporationID);
  let weakest = null;
  for (const hop of path) {
    const risk = collapseRisk(chart.wormholes[String(hop.pairID)] || null, now);
    if (!weakest || risk > weakest.risk) weakest = { hop, risk };
  }
  if (weakest && random() < weakest.risk) return { ...weakest.hop, real: false, at: positive(weakest.hop.to) };
  return null;
}

async function advance(operation, bot, kit) {
  const now = deps.now();
  const random = deps.random;
  if (operation.stage === "start") {
    const stock = await stockFilaments(bot);
    if (stock.bought) kit.record(operation, `Bought ${stock.bought} ${FILAMENT_NAME}(s) for ${Math.round(stock.cost).toLocaleString("en-US")} ISK; ${stock.have} in the hold.`);
    else if (stock.short) kit.record(operation, `Setting out with ${stock.have} filament(s): ${stock.short}.`);
    operation.stage = "to-site";
    kit.save(operation);
  }
  // A trip saved by an older version (no chain walk recorded) starts its walk
  // over from its target system.
  if (WALK_STAGES.has(operation.stage) && !operation.walk) operation.stage = "to-site";
  if (operation.stage === "to-site") {
    const { character } = shipOf(bot);
    const origin = positive(character.solarSystemID);
    const docked = positive(character.stationID || character.structureID);
    const region = positive(deps.worldData().getSolarSystemByID(origin)?.regionID);
    const baseSystem = stationSystem(operation.baseStationID);
    const route = deps.space().findStargateRoute;
    if (docked && FILAMENT_EXCLUDED_REGIONS.has(region) && baseSystem &&
        typeof route === "function" && !route(origin, baseSystem)?.success) {
      const transfer = deps.transitions().jumpSessionToStation(deps.space().getActorSession(bot), positive(operation.baseStationID));
      if (!transfer?.success) return { delayMs: 60_000 };
      kit.record(operation, `Recovered the explorer and its ship from inaccessible ${systemName(origin)} to its base.`);
      kit.save(operation);
      return { delayMs: STEP_MS };
    }
    const step = await kit.travelToStation(operation, bot, operation.siteStationID);
    if (step) return step;
    const target = positive(operation.targetSystemID);
    operation.walk = { current: target, path: [], visited: [target], exits: [], systems: 0, startedAt: now, inSpace: false };
    operation.haul ||= {};
    operation.hacks ||= [];
    claimTarget(operation, now);
    return startScan(operation, bot, kit, now, target);
  }
  if (operation.stage === "stranded") return advanceStranded(operation, bot, kit, now, random);
  if (WALK_STAGES.has(operation.stage) && operation.walk) {
    const presence = keepPresence(operation, bot, kit, now, random);
    if (presence) return presence;
    // A hostile in wormhole space: head home at once.
    if (operation.walkThreat && ["scan", "hack", "jump"].includes(operation.stage)) {
      kit.record(operation, `Hostile in ${systemName(operation.walk.current)}: heading home.`);
      delete operation.walkThreat;
      operation.stage = "return";
      operation.workEndsAt = 0;
    }
  }
  const walk = operation.walk;
  if (operation.stage === "scan") {
    if (now < Number(operation.workEndsAt)) return { delayMs: Math.min(60_000, Number(operation.workEndsAt) - now) };
    if (now < Number(operation.workEndsAt) + WARM_GRACE_MS && warming(operation.warmed || [])) return { delayMs: 30_000 };
    claimTarget(operation, now);
    const levels = skillLevels(bot.characterID);
    const chart = chartFor(operation.corporationID);
    const scan = scanHere(walk.current, levels, random);
    let newHoles = 0;
    for (const pair of scan.holes) if (chartWormhole(chart, pair, walk.current, walk.path.length, bot, now)) newHoles += 1;
    chartSystem(chart, walk.current, scan.found, scan.unresolved, bot, now, { wormholeClassID: wormholeClass(walk.current), scouted: walk.path.length > 0 });
    chart.stats.systemsScanned = (Number(chart.stats.systemsScanned) || 0) + 1;
    chart.stats.wormholesCharted = (Number(chart.stats.wormholesCharted) || 0) + newHoles;
    trim(chart.systems, MAX_SYSTEMS_PER_CORP, (entry) => Number(entry.scannedAt) || 0);
    trim(chart.wormholes, MAX_WORMHOLES_PER_CORP, (entry) => Number(entry.lastSeenAt) || 0);
    saveState();
    walk.systems = (Number(walk.systems) || 0) + 1;
    walk.exits = scan.holes.map((pair) => ({ pairID: String(pair.pairID), systemID: farSide(pair, walk.current), code: String((positive(pair.sourceSystemID) === walk.current ? pair.sourceCode : pair.destinationCode) || "") }));
    const hacked = readState().hacked;
    operation.hackable = scan.found.filter((site) => HACKABLE_FAMILIES[site.family] && !hacked[String(site.instanceID)]).slice(0, MAX_HACKS_PER_SYSTEM).map((site) => site.instanceID);
    operation.found = {
      sites: (Number(operation.found && operation.found.sites) || 0) + scan.found.length,
      unresolved: (Number(operation.found && operation.found.unresolved) || 0) + scan.unresolved,
      wormholes: (Number(operation.found && operation.found.wormholes) || 0) + scan.holes.length,
      newWormholes: (Number(operation.found && operation.found.newWormholes) || 0) + newHoles,
      systems: walk.systems,
    };
    operation.stage = "hack";
    const extraScanMinutes = (scan.passes - 1) * scanMinutes(levels);
    operation.workEndsAt = now + Math.round((extraScanMinutes + operation.hackable.length * HACK_MINUTES) * 60_000);
    kit.record(operation, `Scan of ${systemName(walk.current)} (${scan.passes} pass${scan.passes === 1 ? "" : "es"}): ${scan.found.length} site(s), ` +
      `${scan.holes.length} wormhole(s) (${newHoles} new), ${scan.unresolved} unresolved; ${operation.hackable.length} data/relic site(s) to run.`);
    kit.save(operation);
    return { delayMs: Math.max(STEP_MS, Math.min(60_000, operation.workEndsAt - now)) };
  }
  if (operation.stage === "hack") {
    if (now < Number(operation.workEndsAt)) return { delayMs: Math.min(60_000, Number(operation.workEndsAt) - now) };
    const levels = skillLevels(bot.characterID);
    const wanted = new Set((operation.hackable || []).map(Number));
    // Fresh read: a site that despawned meanwhile is not run.
    const sites = listSites(walk.current, now, { fresh: true }).filter((site) => wanted.has(site.instanceID));
    pruneHacked(now);
    const { haul, report } = hackSites(sites, walk.current, levels, operation.operationID, random, now, explorationKitted(bot));
    const grants = Object.entries(haul).map(([typeID, quantity]) => ({ itemType: Number(typeID), quantity }));
    const { shipID } = shipOf(bot);
    if (grants.length && shipID) {
      const result = deps.itemStore().grantItemsToCharacterLocation(bot.characterID, shipID, kit.inventory.FLAG_CARGO, grants);
      if (!result || result.success === false) kit.record(operation, `The loot could not be loaded (${result && result.errorMsg || "unknown"}).`);
    }
    for (const [typeID, units] of Object.entries(haul)) operation.haul[typeID] = (operation.haul[typeID] || 0) + units;
    operation.hacks.push(...report.map((entry) => ({ ...entry, systemID: walk.current })));
    operation.haulValue = haulValue(operation.haul);
    const chart = chartFor(operation.corporationID);
    chart.stats.sitesHacked = (Number(chart.stats.sitesHacked) || 0) + report.length;
    chart.stats.containersOpened = (Number(chart.stats.containersOpened) || 0) + report.reduce((sum, entry) => sum + entry.opened, 0);
    chart.stats.lootUnits = (Number(chart.stats.lootUnits) || 0) + Object.values(haul).reduce((sum, units) => sum + units, 0);
    saveState();
    if (report.length) kit.record(operation, `Ran ${report.length} site(s) in ${systemName(walk.current)}: ${report.map((entry) => `${entry.label} ${entry.opened}/${entry.containers}`).join(", ")}; haul now worth about ${isk(operation.haulValue)}.`);
    // Home once the haul is worth the trip, or when the chain runs out.
    let why = "";
    if (operation.haulValue >= returnValue()) why = `the haul is worth about ${isk(operation.haulValue)}`;
    else if (walk.systems >= maxSystemsPerTrip()) why = `${walk.systems} systems explored`;
    else if (now - Number(walk.startedAt) > MAX_TRIP_MS) why = "out of time";
    const next = why ? null : chooseNextHole(operation, now);
    if (!why && !next) why = "no further holes worth taking";
    if (why) {
      operation.stage = "return";
      operation.workEndsAt = 0;
      kit.record(operation, `Heading home: ${why}.`);
      kit.save(operation);
      return { delayMs: STEP_MS };
    }
    operation.next = next;
    warmSystems([next.systemID]);
    operation.stage = "jump";
    operation.workEndsAt = now + SCOUT_MINUTES * 60_000;
    kit.record(operation, `Taking ${next.code || "a wormhole"} to ${systemName(next.systemID)} (${classLabelOf(wormholeClass(next.systemID))}).`);
    kit.save(operation);
    return { delayMs: Math.min(60_000, operation.workEndsAt - now) };
  }
  if (operation.stage === "jump") {
    if (now < Number(operation.workEndsAt)) return { delayMs: Math.min(60_000, Number(operation.workEndsAt) - now) };
    const next = operation.next;
    const live = stillActivePairIDs();
    if (!next || (live && !live.has(String(next.pairID)))) {
      walk.exits = (walk.exits || []).filter((exit) => !next || exit.pairID !== next.pairID);
      delete operation.next;
      const other = chooseNextHole(operation, now);
      if (!other) {
        operation.stage = "return";
        operation.workEndsAt = 0;
        kit.record(operation, "The hole closed before the jump; heading home.");
        kit.save(operation);
        return { delayMs: STEP_MS };
      }
      operation.next = other;
      operation.workEndsAt = now + SCOUT_MINUTES * 60_000;
      kit.record(operation, `The hole closed before the jump; taking ${other.code || "another"} to ${systemName(other.systemID)} instead.`);
      kit.save(operation);
      return { delayMs: Math.min(60_000, operation.workEndsAt - now) };
    }
    walk.path.push({ pairID: next.pairID, from: walk.current, to: next.systemID, code: next.code || "" });
    walk.current = next.systemID;
    walk.visited.push(next.systemID);
    delete operation.next;
    if (walk.inSpace) putInSpace(bot, walk.current, random);
    return startScan(operation, bot, kit, now, walk.current);
  }
  if (operation.stage === "return") {
    if (!operation.workEndsAt) {
      const chart = chartFor(operation.corporationID);
      chart.stats.trips = (Number(chart.stats.trips) || 0) + 1;
      saveState();
      const broken = checkWayBack(operation, now, random);
      if (broken) {
        enterStranded(operation, bot, { systemID: broken.at, pairID: broken.pairID, fromSystemID: positive(broken.from), code: broken.code, real: broken.real }, kit, now);
        kit.save(operation);
        return { delayMs: STEP_MS };
      }
      operation.workEndsAt = now + SCOUT_MINUTES * walk.path.length * 60_000;
      kit.save(operation);
    }
    if (now < Number(operation.workEndsAt)) return { delayMs: Math.min(60_000, Number(operation.workEndsAt) - now) };
    operation.stage = "exit";
  }
  if (operation.stage === "exit") {
    if (walk && walk.inSpace) {
      let moved = null;
      try { moved = deps.transitions().jumpSessionToStation(deps.space().getActorSession(bot), positive(operation.siteStationID)); } catch (error) { moved = { success: false, errorMsg: error.message }; }
      if (!moved || moved.success === false) {
        kit.record(operation, `Could not dock back in known space yet (${moved && moved.errorMsg || "unknown"}).`);
        return { delayMs: 60_000 };
      }
      walk.inSpace = false;
    }
    if (walk && walk.path.length) kit.record(operation, `Back in ${systemName(operation.targetSystemID)} through ${walk.path[0].code || "the entry hole"}.`);
    operation.stage = "to-base";
  }
  if (operation.stage === "to-base") {
    claims.delete(positive(operation.targetSystemID));
    if (!Object.keys(operation.haul || {}).length) {
      const step = await kit.travelToStation(operation, bot, operation.baseStationID);
      if (step) return step;
      return kit.finish(operation, "Exploration done: chart reported, nothing to drop off.");
    }
    operation.haulValue = haulValue(operation.haul);
    if (!operation.dropoff) {
      operation.dropoff = decideDropoff(operation);
      kit.record(operation, `Haul worth about ${isk(operation.haulValue)}: ${operation.dropoff.mode === "deposit" ? "depositing it with the corporation" : operation.dropoff.mode === "industry" ? "filing it for the corporation's industry" : "selling it"} at ${operation.dropoff.stationID}.`);
      kit.save(operation);
    }
    const step = await kit.travelToStation(operation, bot, operation.dropoff.stationID);
    if (step) return step;
    kit.inventory.unloadCargo(bot);
    return dropOff(operation, bot, kit);
  }
  return kit.finish(operation, "Exploration ended.");
}

// ------------------------------------------------------------------ map

function stillActivePairIDs() {
  try { return new Set((deps.wormholes().listPairViews({ includeUndiscovered: true }) || []).map((pair) => String(pair.pairID))); } catch (_) { return null; }
}

function systemNode(systemID, scan) {
  const classID = scan && positive(scan.wormholeClassID) || wormholeClass(systemID);
  const info = wormholeSystemInfo(systemID);
  return {
    systemID: positive(systemID),
    name: systemName(systemID),
    region: regionName(systemID),
    security: systemSecurity(systemID),
    wormholeClassID: classID,
    classLabel: classLabelOf(classID),
    wormholeSpace: isWormholeSpace(systemID),
    statics: info.statics,
    effect: info.effect,
    scannedAt: scan ? new Date(Number(scan.scannedAt)).toISOString() : null,
    scannedByName: scan ? scan.scannedByName || "" : "",
    byFamily: scan ? scan.byFamily || {} : {},
    unresolved: scan ? Number(scan.unresolved) || 0 : 0,
    sites: scan ? scan.sites || [] : [],
  };
}

function withSignatures(node, holes) {
  const sites = (node.sites || []).map((site) => ({
    sigID: site.sigID || "",
    group: site.group || siteGroup(site.family),
    label: site.label || "",
    kind: site.kind || "",
  }));
  node.signatures = [...holes, ...sites].sort((left, right) => String(left.sigID).localeCompare(String(right.sigID)));
  return node;
}

// The wormhole network map: charted holes as links between systems, with
// every system's last scan and the corporation's stranded explorers. One
// corporation (what its members see), or every corporation merged for the
// API when no corporation is given.
function buildWormholeMap(corporationIDValue, now = deps.now()) {
  const corporationID = positive(corporationIDValue);
  const corps = readState().corporations;
  const keys = corporationID ? [String(corporationID)] : Object.keys(corps);
  const active = stillActivePairIDs();
  const links = new Map();
  const scans = new Map();
  const stranded = [];
  const stats = { trips: 0, systemsScanned: 0, wormholesCharted: 0, sitesHacked: 0, containersOpened: 0, lootUnits: 0, strandings: 0 };
  let pruned = false;
  for (const key of keys) {
    const chart = corps[key];
    if (!chart) continue;
    for (const [name, value] of Object.entries(chart.stats || {})) stats[name] = (stats[name] || 0) + (Number(value) || 0);
    for (const [pairKey, hole] of Object.entries(chart.wormholes || {})) {
      const alive = active ? active.has(pairKey) : true;
      const age = now - Number(hole.lastSeenAt || 0);
      if (age > CHART_STALE_MS || (!alive && age > COLLAPSED_KEEP_MS)) { delete chart.wormholes[pairKey]; pruned = true; continue; }
      const current = links.get(pairKey);
      if (!current || Number(hole.lastSeenAt) > Number(current.lastSeenAt)) links.set(pairKey, { ...hole, alive, corporationID: positive(key) });
    }
    for (const [systemKey, scan] of Object.entries(chart.systems || {})) {
      const current = scans.get(systemKey);
      if (!current || Number(scan.scannedAt) > Number(current.scannedAt)) scans.set(systemKey, scan);
    }
    for (const [characterKey, entry] of Object.entries(chart.stranded || {})) {
      // A report left behind by a restart mid-stranding ages out.
      if (now - Number(entry.since || 0) > STRANDED_MAX_MS + 60 * 60_000) { delete chart.stranded[characterKey]; pruned = true; continue; }
      stranded.push({
        characterID: positive(entry.characterID),
        name: String(entry.name || ""),
        corporationID: positive(key),
        systemID: positive(entry.systemID),
        systemName: systemName(entry.systemID),
        wormholeClassID: wormholeClass(entry.systemID),
        since: new Date(Number(entry.since)).toISOString(),
        filaments: Math.max(0, Number(entry.filaments) || 0),
        scans: Math.max(0, Number(entry.scans) || 0),
        inSpace: entry.inSpace === true,
      });
    }
  }
  if (pruned) saveState();
  const systemIDs = new Set([...scans.keys()].map(Number));
  for (const link of links.values()) { systemIDs.add(positive(link.fromSystemID)); systemIDs.add(positive(link.toSystemID)); }
  for (const entry of stranded) systemIDs.add(entry.systemID);
  // Each hole is a signature on both sides.
  const holeSignatures = new Map();
  const addHole = (systemID, sigID, code, leadsTo, link) => {
    if (!holeSignatures.has(systemID)) holeSignatures.set(systemID, []);
    holeSignatures.get(systemID).push({ sigID, group: "Wormhole", label: `${code || "Wormhole"} to ${leadsTo}`, kind: "signature", pairID: link.pairID, alive: link.alive });
  };
  for (const link of links.values()) {
    addHole(positive(link.fromSystemID), link.sigID || "", link.code, link.leadsTo || classLabelOf(wormholeClass(link.toSystemID)), link);
    addHole(positive(link.toSystemID), link.farSigID || "", link.farCode, classLabelOf(wormholeClass(link.fromSystemID)), link);
  }
  systemIDs.delete(0);
  let explorers = [];
  try {
    const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
    explorers = roster.filter((bot) => bot && bot.specialty === "exploration" && (!corporationID || positive(bot.corporationID) === corporationID))
      .map((bot) => ({ characterID: positive(bot.characterID), name: String(bot.characterName || ""), corporationID: positive(bot.corporationID), filaments: filamentCount(bot) }));
  } catch (_) { explorers = []; }
  return {
    corporationID: corporationID || null,
    generatedAt: new Date(now).toISOString(),
    stats,
    explorers,
    stranded: stranded.sort((left, right) => left.since.localeCompare(right.since)),
    systems: [...systemIDs].map((id) => withSignatures(systemNode(id, scans.get(String(id))), holeSignatures.get(id) || []))
      .sort((left, right) => left.name.localeCompare(right.name)),
    links: [...links.values()].map((hole) => ({
      pairID: hole.pairID,
      from: positive(hole.fromSystemID),
      to: positive(hole.toSystemID),
      code: hole.code,
      farCode: hole.farCode,
      typeCode: hole.typeCode || hole.code,
      sigID: hole.sigID || "",
      farSigID: hole.farSigID || "",
      kind: hole.kind,
      leadsTo: hole.leadsTo || classLabelOf(hole.leadsToClassID || wormholeClass(hole.toSystemID)),
      destinationClassID: positive(hole.leadsToClassID) || wormholeClass(hole.toSystemID),
      destinationClassLabel: hole.leadsTo || classLabelOf(wormholeClass(hole.toSystemID)),
      lifetimeHours: Number(hole.lifetimeHours) || 0,
      shipSize: hole.shipSize || "",
      maxJumpMass: Number(hole.maxJumpMass) || 0,
      massStatus: hole.massStatus || massStatus(hole.remainingMass, hole.totalMass),
      lifeStatus: hole.lifeStatus || "stable",
      eolSeenAt: hole.eolSeenAt ? new Date(Number(hole.eolSeenAt)).toISOString() : null,
      firstSeenAt: hole.firstSeenAt ? new Date(Number(hole.firstSeenAt)).toISOString() : null,
      stability: hole.stability,
      age: hole.age,
      maxShipMass: hole.maxShipMass,
      remainingMass: hole.remainingMass,
      totalMass: hole.totalMass,
      expiresAt: hole.expiresAtMs ? new Date(hole.expiresAtMs).toISOString() : null,
      alive: hole.alive,
      depth: hole.depth,
      corporationID: hole.corporationID,
      reportedByName: hole.reportedByName,
      lastSeenAt: new Date(Number(hole.lastSeenAt)).toISOString(),
    })).sort((left, right) => left.from - right.from || left.to - right.to),
  };
}

module.exports = {
  advance,
  buildWormholeMap,
  chooseExploration,
  releaseClaim: (systemID) => claims.delete(positive(systemID)),
  // Trips under way (each holds a claim on its target system).
  activeTrips: (now = deps.now()) => { let count = 0; for (const claim of claims.values()) if (claim.until > now) count += 1; return count; },
  maxJumps,
  enabled,
  noteThreat,
  FILAMENT_NAME,
  SKILL_NAMES,
  _testing: {
    claims,
    hackChance,
    checkWayBack,
    chooseNextHole,
    collapseRisk,
    decideDropoff,
    haulValue,
    scanHere,
    deps,
    filamentCount,
    findExit,
    findTarget,
    stockFilaments,
    hackChance,
    hackSites,
    listSites,
    resolveChance,
    scanMinutes,
    chainSystems,
    warmSystems,
    reset() {
      claims.clear();
      skillIDs.clear();
      candidateCache.clear();
      pairsCache = { at: -Infinity, index: null };
      ringCache.clear();
      filamentType = null;
      filamentDestinations = null;
      state = null;
      repo = null;
    },
  },
};
