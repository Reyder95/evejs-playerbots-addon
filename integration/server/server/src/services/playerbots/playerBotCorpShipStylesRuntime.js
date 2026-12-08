"use strict";

// What kind of ships a corporation flies. A corporation's CEO (or staff, or
// the dashboard) can name, per job, the ship makers and weapon systems its
// pilots fly: "The Foundation flies CONCORD hulls for security", "Caldari
// missile boats", "Gallente drone ships for piracy". Pilots then get real
// community fits (playerBotFitCatalogRuntime, with the charges they were
// flown with) on those hulls, and train the skills those exact fits need.
//
// Settings are saved per corporation and job in the playerBots table:
//   { [corporationID]: { [job]: ["concord"], ... } }
// Jobs: all, combat (security, piracy and sovereignty), security, piracy,
// mining, hauling. A job without its own setting falls back to combat (for
// fighters) and then to all.
//
// Who sets it: player corporations set their own (dashboard or chat). Bot
// corporations get one from the brain once (kept; changed only when the
// corporation keeps losing ships), and until then fly their corporation's
// race. A user setting is never overwritten. entry._source: { [job]: "user" |
// "brain" }; a list without a source was set by a user.
//
// Security and piracy pilots only fly hulls of the makers their style names;
// a style naming only weapons is a preference.

const STORE_ROW = "/_playerBotCorpShipStyles";
const MAX_STYLES = 4;

const MAKERS = Object.freeze({
  amarr: { label: "Amarr", raceID: 4 },
  caldari: { label: "Caldari", raceID: 1 },
  gallente: { label: "Gallente", raceID: 8 },
  minmatar: { label: "Minmatar", raceID: 2 },
  concord: { label: "CONCORD", names: ["Pacifier", "Enforcer", "Marshal", "Police Pursuit Comet", "CONCORD"] },
  navy: { label: "Empire navy", pattern: /Navy Issue|Fleet Issue|^Imperial Navy|^Federation Navy|^Republic Fleet|^Caldari Navy/ },
  guristas: { label: "Guristas", names: ["Worm", "Gila", "Rattlesnake"] },
  serpentis: { label: "Serpentis", names: ["Daredevil", "Vigilant", "Vindicator"] },
  angel: { label: "Angel Cartel", names: ["Dramiel", "Cynabal", "Machariel"] },
  "blood-raider": { label: "Blood Raiders", names: ["Cruor", "Ashimmu", "Bhaalgorn"] },
  sansha: { label: "Sansha's Nation", names: ["Succubus", "Phantasm", "Nightmare"] },
  mordus: { label: "Mordu's Legion", names: ["Garmur", "Orthrus", "Barghest"] },
  soe: { label: "Sisters of EVE", names: ["Astero", "Stratios", "Nestor"] },
  triglavian: { label: "Triglavian", names: ["Damavik", "Nergal", "Kikimora", "Draugur", "Vedmak", "Rodiva", "Ikitursa", "Drekavac", "Zarmazd", "Leshak"] },
  edencom: { label: "EDENCOM", names: ["Skybreaker", "Stormbringer", "Thunderchild"] },
  ore: { label: "ORE", names: ["Venture", "Prospect", "Endurance", "Procurer", "Retriever", "Covetor", "Skiff", "Mackinaw", "Hulk", "Porpoise", "Orca", "Rorqual", "Noctis", "Primae", "Bowhead"] },
});
// Weapon systems, as the catalog names a fit's weapons (weaponFamily).
const WEAPONS = Object.freeze({
  drones: { label: "drones", families: ["drone"] },
  missiles: { label: "missiles", families: ["missile"] },
  projectiles: { label: "projectile turrets", families: ["autocannon", "artillery"] },
  hybrids: { label: "hybrid turrets", families: ["blaster", "rail"] },
  lasers: { label: "lasers", families: ["pulse", "beam"] },
  autocannons: { label: "autocannons", families: ["autocannon"] },
  artillery: { label: "artillery", families: ["artillery"] },
  blasters: { label: "blasters", families: ["blaster"] },
  railguns: { label: "railguns", families: ["rail"] },
  pulse: { label: "pulse lasers", families: ["pulse"] },
  beams: { label: "beam lasers", families: ["beam"] },
});
const ALIASES = Object.freeze({
  "blood": "blood-raider", "bloodraider": "blood-raider", "blood-raiders": "blood-raider", "angels": "angel",
  "sisters": "soe", "sisters-of-eve": "soe", "mordu": "mordus", "mordus-legion": "mordus", "trig": "triglavian",
  "trigs": "triglavian", "eden": "edencom", "police": "concord", "drone": "drones", "missile": "missiles",
  "projectile": "projectiles", "hybrid": "hybrids", "laser": "lasers", "faction-navy": "navy", "empire-navy": "navy",
});
const JOBS = Object.freeze(["all", "combat", "security", "piracy", "mining", "hauling"]);
const JOB_ALIASES = Object.freeze({ trade: "hauling", haul: "hauling", hauler: "hauling", sovereignty: "combat", sov: "combat", fighters: "combat", war: "combat" });
// The catalog roles each job covers.
// Sovereignty pilots fly the entosis hull; logistics their repair ships.
const FIGHTER_ROLES = new Set(["security", "piracy"]);
// What the brain may choose from: hulls bot pilots can afford and buy.
const BRAIN_MAKERS = Object.freeze(["amarr", "caldari", "gallente", "minmatar", "navy"]);
const RACE_MAKERS = Object.freeze({ 1: "caldari", 2: "minmatar", 4: "amarr", 8: "gallente" });
const RACE_CACHE_MS = 10 * 60_000;
// The brain may replace its own pick when the corporation keeps losing ships:
// at least LOSING_MIN losses over the last days, more than twice its kills.
const LOSING_MIN = 10;
const ROLE_JOBS = Object.freeze({
  security: ["security", "combat", "all"],
  piracy: ["piracy", "combat", "all"],
  sovereignty: ["combat", "all"],
  logistics: ["security", "combat", "all"],
  mining: ["mining", "all"],
  "mining-command": ["mining", "all"],
  trade: ["hauling", "all"],
});

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  registry: lazy("../inventory/itemTypeRegistry"),
  orders: lazy("./playerBotCorpOrdersRuntime"),
  corporations: lazy("../corporation/corporationState"),
  characters: lazy("../character/characterState"),
  economy: lazy("./playerBotWarEconomyRuntime"),
};
const raceCache = new Map(); // corporationID -> { at, list }

let settings = null;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function normalizeStyle(token) {
  const key = String(token || "").trim().toLowerCase().replace(/['’]/g, "").replace(/[\s_]+/g, "-");
  const id = ALIASES[key] || key;
  return MAKERS[id] || WEAPONS[id] ? id : "";
}

function normalizeJob(token) {
  const key = String(token || "").trim().toLowerCase();
  const id = JOB_ALIASES[key] || key;
  return JOBS.includes(id) ? id : "";
}

function load() {
  if (settings) return settings;
  settings = {};
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", STORE_ROW);
    if (result && result.success && result.data && typeof result.data === "object") settings = result.data;
  } catch (_) { settings = {}; }
  return settings;
}

function save() {
  try { deps.repo().write("playerBots", STORE_ROW, settings || {}); } catch (_) { /* kept in memory until the next write */ }
}

function corporationStyles(corporationID) {
  const entry = load()[String(positive(corporationID))];
  return entry && typeof entry === "object" ? entry : {};
}

// A bot corporation (founded by the add-on), not a player's.
function isBotCorporation(corporationID) {
  try { return Boolean(deps.orders().managedSpecialty(positive(corporationID))); } catch (_) { return false; }
}

// A bot corporation's race: its own, else its CEO's.
function corporationRace(corporationID) {
  try {
    const record = deps.corporations().getCorporationRecord(positive(corporationID)) || {};
    const own = positive(record.raceID);
    if (RACE_MAKERS[own]) return own;
    const characters = deps.characters();
    const read = characters.peekCharacterRecord || characters.getCharacterRecord;
    return positive(((typeof read === "function" ? read(positive(record.ceoID)) : null) || {}).raceID);
  } catch (_) { return 0; }
}

// The interim style of a bot corporation's fighters: its race's hulls.
// Deterministic; [] for player and NPC corporations.
function raceDefault(corporationID) {
  const id = positive(corporationID);
  if (!id) return [];
  const cached = raceCache.get(id);
  if (cached && Date.now() - cached.at < RACE_CACHE_MS) return cached.list;
  const maker = isBotCorporation(id) ? RACE_MAKERS[corporationRace(id)] : "";
  const list = maker ? [maker] : [];
  raceCache.set(id, { at: Date.now(), list });
  if (raceCache.size > 5_000) raceCache.delete(raceCache.keys().next().value);
  return list;
}

// The styles that apply to a catalog role for a corporation ([] = none).
function stylesFor(corporationID, role) {
  const entry = corporationStyles(corporationID);
  for (const job of ROLE_JOBS[role] || ["all"]) {
    const list = Array.isArray(entry[job]) ? entry[job].map(normalizeStyle).filter(Boolean) : [];
    if (list.length) return list;
  }
  return FIGHTER_ROLES.has(role) ? raceDefault(corporationID) : [];
}

// The hull makers a fighter of this corporation must fly ([] = any).
function makersFor(corporationID, role) {
  if (!FIGHTER_ROLES.has(role)) return [];
  return stylesFor(corporationID, role).filter((style) => MAKERS[style]);
}

// Whether a fighter of this corporation may fly this hull.
function hullAllowed(corporationID, role, typeID) {
  const makers = makersFor(corporationID, role);
  return !makers.length || hullMatches(makers, typeID);
}

// Pilots already flying another maker's hull switch a few at a time: each
// gets a slot within SWITCH_SPREAD_MS of the day the strict rule first ran
// (kept across restarts), by its ID. A pilot that needs a ship anyway (a
// loss, a rearm, an upgrade) takes the style at once.
const SWITCH_SPREAD_MS = 24 * 60 * 60_000;
function rolloutStart() {
  const all = load();
  if (!positive(all._strictSince)) { all._strictSince = Date.now(); save(); }
  return positive(all._strictSince);
}

function switchDue(characterID, now = Date.now()) {
  const id = positive(characterID);
  let hash = 2166136261;
  for (const char of String(id)) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619) >>> 0; }
  let spread = SWITCH_SPREAD_MS;
  try { spread = 60 * 60_000 * Number(require("./playerBotConfigurationRuntime").setting("makerSwitchSpreadHours", 24)); } catch (_) { spread = SWITCH_SPREAD_MS; }
  return now - rolloutStart() >= (hash % 1000) / 1000 * spread;
}

// Who set a job's style: "user", "brain", "race" (the interim default) or "".
function sourceOf(corporationID, job = "combat") {
  const entry = corporationStyles(corporationID);
  const which = normalizeJob(job) || "combat";
  if (Array.isArray(entry[which]) && entry[which].length) return (entry._source && entry._source[which]) || "user";
  return which === "combat" && raceDefault(corporationID).length ? "race" : "";
}

// Ships lost and kills over the last days (the war economy's ledger).
function recentLosses(corporationID, days = 3) {
  try { return deps.economy().corpTotals(corporationID, days); } catch (_) { return { lost: 0, kills: 0 }; }
}

function keepsLosing(corporationID) {
  const { lost, kills } = recentLosses(corporationID);
  return lost >= LOSING_MIN && lost > kills * 2;
}

// May the brain set this bot corporation's combat style now?
function brainMayChoose(corporationID) {
  if (!isBotCorporation(corporationID)) return false;
  const source = sourceOf(corporationID, "combat");
  if (source === "user") return false;
  if (source === "brain") return keepsLosing(corporationID);
  return true;
}

// The brain's pick for a bot corporation's fighters: once, then kept.
// Never a player corporation's and never over a user's setting.
function applyBrainStyle(corporationID, tokens) {
  const id = positive(corporationID);
  if (!brainMayChoose(id)) return { success: false, message: "The corporation's ship style is kept." };
  const list = [];
  for (const token of Array.isArray(tokens) ? tokens : String(tokens || "").split(/[\s,]+/)) {
    const style = normalizeStyle(token);
    if (!style || list.includes(style)) continue;
    if (MAKERS[style] && !BRAIN_MAKERS.includes(style)) continue;
    list.push(style);
  }
  const makers = list.filter((style) => MAKERS[style]).slice(0, 2);
  const weapons = list.filter((style) => WEAPONS[style]).slice(0, 1);
  if (!makers.length) return { success: false, message: "The brain must name a ship maker." };
  const current = corporationStyles(id);
  const next = [...makers, ...weapons];
  if (Array.isArray(current.combat) && current.combat.join("+") === next.join("+")) return { success: true, message: "Unchanged.", unchanged: true };
  return setStyles(id, "combat", next, { source: "brain" });
}

function setStyles(corporationID, job, tokens, options = {}) {
  const id = positive(corporationID);
  const which = normalizeJob(job);
  if (!id) return { success: false, message: "A corporation is required." };
  if (!which) return { success: false, message: `Unknown job "${job}". Use one of: ${JOBS.join(", ")}.` };
  const list = [];
  const unknown = [];
  for (const token of Array.isArray(tokens) ? tokens : String(tokens || "").split(/[\s,]+/)) {
    if (!String(token || "").trim()) continue;
    const style = normalizeStyle(token);
    if (!style) unknown.push(String(token));
    else if (!list.includes(style)) list.push(style);
  }
  if (unknown.length) return { success: false, message: `Unknown ship style: ${unknown.join(", ")}. ${describeChoices()}` };
  if (!list.length) return { success: false, message: `Name at least one ship style. ${describeChoices()}` };
  if (list.length > MAX_STYLES) return { success: false, message: `At most ${MAX_STYLES} styles per job.` };
  const all = load();
  const entry = { ...corporationStyles(id), [which]: list };
  entry._source = { ...(entry._source || {}), [which]: options.source === "brain" ? "brain" : "user" };
  all[String(id)] = entry;
  save();
  return { success: true, message: `${jobLabel(which)} pilots now fly ${describeList(list)}. They switch at their next refit, as their skills and wallets allow.`, styles: describe(id) };
}

function clearStyles(corporationID, job = "") {
  const id = positive(corporationID);
  if (!id) return { success: false, message: "A corporation is required." };
  const all = load();
  if (!job || String(job).toLowerCase() === "everything") delete all[String(id)];
  else {
    const which = normalizeJob(job);
    if (!which) return { success: false, message: `Unknown job "${job}". Use one of: ${JOBS.join(", ")}.` };
    const entry = { ...corporationStyles(id) };
    delete entry[which];
    if (entry._source) { entry._source = { ...entry._source }; delete entry._source[which]; if (!Object.keys(entry._source).length) delete entry._source; }
    if (Object.keys(entry).some((key) => key !== "_source")) all[String(id)] = entry; else delete all[String(id)];
  }
  save();
  return { success: true, message: job ? `${jobLabel(normalizeJob(job))} pilots fly the usual doctrine again.` : "Every pilot flies the usual doctrine again.", styles: describe(id) };
}

function labelOf(style) {
  return (MAKERS[style] || WEAPONS[style] || {}).label || style;
}

function describeList(list) {
  const makers = list.filter((style) => MAKERS[style]).map(labelOf);
  const weapons = list.filter((style) => WEAPONS[style]).map(labelOf);
  const hulls = makers.length ? `${makers.join(" or ")} ships` : "ships";
  return weapons.length ? `${hulls} with ${weapons.join(" or ")}` : hulls;
}

function jobLabel(job) {
  return { all: "All", combat: "Combat", security: "Security", piracy: "Piracy", mining: "Mining", hauling: "Hauling" }[job] || job;
}

function describeChoices() {
  return `Ship makers: ${Object.keys(MAKERS).join(", ")}. Weapons: ${Object.keys(WEAPONS).join(", ")}.`;
}

// For chat and the dashboard: [{ job, styles, text, source }]. A bot
// corporation without a combat setting shows its race default.
function describe(corporationID) {
  const entry = corporationStyles(corporationID);
  const out = JOBS.filter((job) => Array.isArray(entry[job]) && entry[job].length)
    .map((job) => {
      const styles = entry[job].map(normalizeStyle).filter(Boolean);
      const source = (entry._source && entry._source[job]) || "user";
      return { job, styles, source, text: `${jobLabel(job)}: ${describeList(styles)}${source === "brain" ? " (chosen by the corporation)" : ""}` };
    });
  if (!out.some((row) => row.job === "combat" || row.job === "all")) {
    const race = raceDefault(corporationID);
    if (race.length) out.push({ job: "combat", styles: race, source: "race", text: `Combat: ${describeList(race)} (corporation race, until it chooses)` });
  }
  return out;
}

function hullInfo(typeID) {
  try {
    const type = deps.registry().resolveItemByTypeID(positive(typeID)) || {};
    return { name: String(type.name || ""), raceID: positive(type.raceID) };
  } catch (_) { return { name: "", raceID: 0 }; }
}

function namedMaker(name) {
  for (const [id, maker] of Object.entries(MAKERS)) {
    if (maker.names && maker.names.some((entry) => name === entry || name.startsWith(`${entry} `))) return id;
  }
  return "";
}

// Whether a hull is built by one of the makers.
function hullMatches(makers, typeID) {
  if (!makers.length) return true;
  const { name, raceID } = hullInfo(typeID);
  if (!name) return false;
  const special = namedMaker(name);
  const navy = MAKERS.navy.pattern.test(name);
  return makers.some((id) => {
    const maker = MAKERS[id];
    if (!maker) return false;
    if (id === "navy") return navy;
    if (maker.names) return special === id;
    // An empire race: its own line and navy hulls, not pirate or CONCORD ones.
    return maker.raceID === raceID && !special;
  });
}

// Whether a catalog fit (a rung with hullTypeID and its weapon family) fits
// the styles. family: the catalog's weaponFamily() name for the fit.
function fitMatches(styles, rung, family = "") {
  if (!styles.length) return true;
  if (!rung || !positive(rung.hullTypeID)) return false;
  const makers = styles.filter((style) => MAKERS[style]);
  const weapons = styles.filter((style) => WEAPONS[style]);
  if (!hullMatches(makers, rung.hullTypeID)) return false;
  if (!weapons.length) return true;
  const fitFamily = String(family || rung.family || "");
  return weapons.some((style) => WEAPONS[style].families.includes(fitFamily));
}

// A short key for caches: the styles that apply to this corporation and role.
function signature(corporationID, role) {
  return stylesFor(corporationID, role).slice().sort().join("+");
}

module.exports = {
  ALIASES,
  BRAIN_MAKERS,
  applyBrainStyle,
  brainMayChoose,
  hullAllowed,
  isBotCorporation,
  makersFor,
  raceDefault,
  recentLosses,
  sourceOf,
  switchDue,
  JOBS,
  MAKERS,
  WEAPONS,
  clearStyles,
  describe,
  describeChoices,
  describeList,
  fitMatches,
  hullMatches,
  normalizeJob,
  normalizeStyle,
  setStyles,
  signature,
  stylesFor,
  _testing: { deps, reset() { settings = null; raceCache.clear(); }, set(value) { settings = value; raceCache.clear(); } },
};
