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
// fighters) and then to all. Where no fit of the style exists, or a pilot
// cannot use one, the normal doctrine is used, so nobody is left shipless.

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
};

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

// The styles that apply to a catalog role for a corporation ([] = none).
function stylesFor(corporationID, role) {
  const entry = corporationStyles(corporationID);
  for (const job of ROLE_JOBS[role] || ["all"]) {
    const list = Array.isArray(entry[job]) ? entry[job].map(normalizeStyle).filter(Boolean) : [];
    if (list.length) return list;
  }
  return [];
}

function setStyles(corporationID, job, tokens) {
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
  all[String(id)] = { ...corporationStyles(id), [which]: list };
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
    if (Object.keys(entry).length) all[String(id)] = entry; else delete all[String(id)];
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

// For chat and the dashboard: [{ job, styles, text }].
function describe(corporationID) {
  const entry = corporationStyles(corporationID);
  return JOBS.filter((job) => Array.isArray(entry[job]) && entry[job].length)
    .map((job) => ({ job, styles: entry[job].map(normalizeStyle).filter(Boolean), text: `${jobLabel(job)}: ${describeList(entry[job].map(normalizeStyle).filter(Boolean))}` }));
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
  _testing: { deps, reset() { settings = null; }, set(value) { settings = value; } },
};
