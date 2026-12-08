"use strict";

// Corporation ship fits by role: each corporation can replace a role's hull
// ladder (what its pilots climb through) with its own fits, entered by hand,
// imported from EVE (an EFT block or ship DNA), or suggested by the brain from
// the corporation's ship style, race and wallet. Pilots of that corporation
// then buy, fit and fly those (playerBotOperationRuntime.roleLadder); every
// fit is still bought on the market and needs the skills, as before.
//
// A rung: { hull, modules: [names], drones: [names, repeated per drone],
//   minBalance (ISK), source: "manual" | "import" | "brain", name }.

const TABLE = "playerBots";
const ROW = "/_corpDoctrines";
const ROLES = Object.freeze(["mining", "trade", "exploration", "security", "piracy", "sovereignty", "logistics", "mining-command", "ore-hauler", "salvage"]);
const MAX_RUNGS = 8;
const MAX_MODULES = 30;
// The brain may take minutes on a big model; the request waits this long.
const SUGGEST_WAIT_MS = 240_000;

function lazy(file) {
  let value = null;
  return () => value || (value = require(file));
}

const deps = {
  repo: lazy("../../gameStore/tableRepository"),
  registry: lazy("../inventory/itemTypeRegistry"),
  operations: lazy("./playerBotOperationRuntime"),
  fitResources: lazy("./playerBotFitResources"),
  playerBots: lazy("./playerBotRuntime"),
  brain: lazy("./playerBotBrainBridge"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  corporations: lazy("../corporation/corporationState"),
  economy: lazy("./playerBotEconomyRuntime"),
  catalog: lazy("./playerBotFitCatalogRuntime"),
  capitals: lazy("./playerBotCapitalRuntime"),
};

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
}

let state = null;
let repository = null;
function repo() {
  if (!repository) {
    repository = deps.repo().createTableRepository("service:playerbots", { strict: true });
    try { repository.ensureTable(TABLE); } catch (_) { /* in memory */ }
  }
  return repository;
}
function load() {
  if (state) return state;
  let data = null;
  try { const read = repo().read(TABLE, ROW); data = read && read.success ? read.data : null; } catch (_) { data = null; }
  state = data && typeof data === "object" && data.corps ? data : { corps: {} };
  state.suggestions = {};
  return state;
}
function save() {
  const { suggestions, ...stored } = load();
  try { repo().write(TABLE, ROW, stored); } catch (_) { /* in memory */ }
  resolvedCache.clear();
}

// A type by exact name, or by ID; 0 when unknown.
// A type by exact name, or by ID; 0 when unknown. Some names belong to more
// than one type ("Enforcer" is the CONCORD ship and NPC ships too): the one
// of the kind wanted (a ship for a hull, a module, a drone), published first.
const KIND_CATEGORIES = Object.freeze({ hull: [6], module: [7], drone: [18, 87], charge: [8], any: [6, 7, 18, 87, 8] });
function typeID(value, kind = "any") {
  const found = exactTypeID(value, kind);
  if (found) return found;
  const bare = withoutGroup(value);
  return bare ? exactTypeID(bare, kind) : 0;
}
// The brain is shown names as "Name (group)" and sometimes copies the
// bracket back: "Porpoise (Industrial Command Ship)" is the Porpoise.
function withoutGroup(value) {
  const match = /^(.+?)\s*\([^()]*\)$/.exec(String(value || "").trim());
  return match ? match[1].trim() : "";
}
function plainName(value, kind = "any") {
  const name = String(value || "").trim();
  const bare = withoutGroup(name);
  if (!bare || exactTypeID(name, kind)) return name;
  return exactTypeID(bare, kind) ? bare : name;
}
function exactTypeID(value, kind = "any") {
  const numeric = positive(value);
  if (numeric && String(value).trim() === String(numeric)) return numeric;
  const name = String(value || "").trim();
  if (!name) return 0;
  const categories = KIND_CATEGORIES[kind] || KIND_CATEGORIES.any;
  try {
    const found = deps.registry().resolveItemByName(name, { exactOnly: true });
    if (found && found.success) {
      const id = positive(found.match.typeID);
      const category = positive(found.match.categoryID) || categoryOf(id);
      if (kind === "any" || !category || categories.includes(category)) return id;
    }
    const registry = deps.registry();
    const all = typeof registry.listExactItemMatchesByName === "function" ? registry.listExactItemMatchesByName(name) || [] : [];
    const fitting = all.filter((entry) => categories.includes(positive(entry.categoryID)));
    const pick = fitting.find((entry) => entry.published !== false) || fitting[0] || null;
    return pick ? positive(pick.typeID) : 0;
  } catch (_) { return 0; }
}
function typeName(id) {
  try { const type = deps.registry().resolveItemByTypeID(positive(id)); return String((type && (type.name || type.typeName)) || id); } catch (_) { return String(id); }
}

// A rung checked against the static data: names that do not resolve are
// listed, not dropped silently.
// What kind of item a name is, for a clear message ("Prospector is a ship").
function kindOf(name) {
  const id = typeID(name, "any");
  if (!id) return "";
  const category = categoryOf(id);
  return { 6: "a ship", 7: "a module", 8: "a charge", 18: "a drone", 87: "a fighter" }[category] || "";
}

function check(rung) {
  const unknown = [];
  const label = (name, want) => {
    const kind = kindOf(name);
    return kind && kind !== want ? `${name} (${kind}, not ${want})` : name;
  };
  const hullTypeID = typeID(rung.hull, "hull");
  if (!hullTypeID) unknown.push(label(rung.hull, "a ship"));
  for (const name of rung.modules || []) if (!typeID(name, "module")) unknown.push(label(name, "a module"));
  for (const name of rung.drones || []) if (!typeID(name, "drone")) unknown.push(label(name, "a drone"));
  for (const name of rung.charges || []) if (!typeID(name, "charge")) unknown.push(label(name, "a charge"));
  return { ok: Boolean(hullTypeID) && !unknown.length, unknown: [...new Set(unknown)] };
}

// A brain fit keeps its hull and every module, drone and charge that exists;
// a name that is not in the game data ("Medium Moon Ore Compressor I": there
// is no medium moon compressor) is left out and listed, so the fit can still
// be used (Luna, 2026-12-07: no more unknowns on brain fits). A hull that
// does not exist still makes the fit unusable.
function leaveOutUnknown(rung) {
  const leftOut = [];
  const keep = (names, kind) => (names || []).filter((name) => {
    if (typeID(name, kind)) return true;
    leftOut.push(name);
    return false;
  });
  const kept = { ...rung, modules: keep(rung.modules, "module"), drones: keep(rung.drones, "drone"), charges: keep(rung.charges, "charge") };
  return { rung: kept, leftOut: [...new Set([...(rung.leftOut || []), ...leftOut])] };
}

// A brain fit checked: names left out, then the game data, a pilot's CPU and
// powergrid and the style.
function checkBrainFit(rung, pilot, styles) {
  const { rung: kept, leftOut } = leaveOutUnknown(rung);
  const checked = check(kept);
  let fits = null;
  if (checked.ok && pilot) {
    try {
      fits = deps.fitResources().fitsResources(pilot, { hullTypeID: typeID(kept.hull, "hull"), moduleTypeIDs: kept.modules.map((name) => typeID(name, "module")) }) === true;
    } catch (_) { fits = null; }
  }
  if (leftOut.length) require("./playerBotFeatureLog").note("brain-fits", "left-out", `${kept.hull}: ${leftOut.join(", ")}`);
  return { ...kept, leftOut, unknown: checked.unknown, fitsCpuPg: fits, matchesStyle: checked.ok ? matchesStyle(styles || [], kept) : null };
}

// Suggestions stored before names were left out are brought up to date once.
function refreshSuggestion(corporationID, role, suggestion) {
  if (!suggestion || suggestion.status !== "ready" || !Array.isArray(suggestion.fits)) return suggestion;
  if (!suggestion.fits.some((fit) => (fit.unknown || []).length)) return suggestion;
  const pilot = pilotOf(corporationID, role);
  suggestion.fits = suggestion.fits.map((fit) => {
    const next = checkBrainFit(fit, pilot, suggestion.styles);
    if (next.fitsCpuPg == null && fit.fitsCpuPg != null && !next.unknown.length) next.fitsCpuPg = fit.fitsCpuPg;
    return next;
  });
  return suggestion;
}

function clean(rung, source) {
  const list = (value, kind) => (Array.isArray(value) ? value : []).map((entry) => plainName(entry, kind)).filter(Boolean).slice(0, MAX_MODULES);
  return {
    name: String(rung.name || "").trim().slice(0, 80),
    hull: plainName(rung.hull, "hull").slice(0, 80),
    modules: list(rung.modules, "module"),
    drones: list(rung.drones, "drone").slice(0, 10),
    // Charges carried in the hold (burst charges for mining command), one
    // name per unit.
    charges: (Array.isArray(rung.charges) ? rung.charges : []).map((entry) => plainName(entry, "charge")).filter(Boolean).slice(0, 60),
    minBalance: Math.max(0, Math.round(Number(rung.minBalance) || 0)),
    source: ["manual", "import", "brain"].includes(rung.source) ? rung.source : (source || "manual"),
  };
}

// ------------------------------------------------------------ EVE fits

// An EFT block ([Hull, Name] then modules, "Item xN" for drones and cargo)
// or ship DNA (hull:type;n:type;n::). Charges after a comma are dropped:
// pilots load their own ammunition.
function parseFit(text) {
  const raw = String(text || "").trim();
  const dna = /(?:fitting:)?(\d+)((?::\d+(?:_\d+)?;\d+)+):*/.exec(raw);
  if (dna && !/^\[/.test(raw)) {
    const modules = [];
    const drones = [];
    for (const part of dna[2].split(":").filter(Boolean)) {
      const [type, count] = part.split(";");
      const id = positive(String(type).split("_")[0]);
      const quantity = Math.min(30, positive(count) || 1);
      if (!id) continue;
      const category = categoryOf(id);
      if (category === 18) for (let i = 0; i < quantity; i += 1) drones.push(typeName(id));
      else if (category === 7) for (let i = 0; i < quantity; i += 1) modules.push(typeName(id));
    }
    return { hull: typeName(positive(dna[1])), name: "Imported DNA fit", modules, drones };
  }
  const lines = raw.split(/\r?\n/).map((line) => line.trim());
  const head = /^\[([^,\]]+)(?:,\s*([^\]]*))?\]/.exec(lines[0] || "");
  if (!head) return null;
  const modules = [];
  const drones = [];
  const charges = [];
  for (const line of lines.slice(1)) {
    if (!line || /^\[empty/i.test(line)) continue;
    const counted = /^(.+?)\s+x(\d+)$/i.exec(line);
    if (counted) {
      const id = typeID(counted[1], "drone");
      if (id && categoryOf(id) === 18) for (let i = 0; i < Math.min(10, positive(counted[2])); i += 1) drones.push(counted[1].trim());
      else if (typeID(counted[1], "charge") && /Burst|Charge/i.test(counted[1])) for (let i = 0; i < Math.min(20, positive(counted[2])); i += 1) charges.push(counted[1].trim());
      continue;
    }
    modules.push(line.split(",")[0].trim());
  }
  return { hull: head[1].trim(), name: String(head[2] || "Imported fit").trim(), modules, drones, charges };
}

function categoryOf(id) {
  try { return positive((deps.registry().resolveItemByTypeID(id) || {}).categoryID); } catch (_) { return 0; }
}

// ------------------------------------------------------------ the ladders

function corpRow(corporationID) {
  const all = load();
  const key = String(positive(corporationID));
  if (!all.corps[key]) all.corps[key] = { roles: {} };
  return all.corps[key];
}

// What a corporation's pilots fly for a role, resolved for the operation
// runtime (type IDs, minBalance): its own fits added to the usual ladder,
// cheapest first (Luna, 2026-12-07: Add adds, only Replace drops the usual
// ladder), or [] when it has none (the usual ladder as it is).
const resolvedCache = new Map(); // "corp:role[:race]" -> rungs
function usualRungs(role, bot) {
  try { return (deps.operations().roleLadder(role, bot) || []).filter((rung) => rung && positive(rung.hullTypeID)); } catch (_) { return []; }
}
function requiredBalance(rung) {
  try { return Number(deps.operations().getRequiredUpgradeBalance(rung)) || Number(rung.minBalance) || 0; } catch (_) { return Number(rung.minBalance) || 0; }
}
function ladderFor(bot, role) {
  const corporationID = positive(bot && bot.corporationID);
  if (!corporationID) return [];
  const row = (load().corps[String(corporationID)] || {});
  const own = ownRungs(corporationID, role);
  if (!own.length) return [];
  if ((row.replace || {})[role] === true) return own;
  const key = `${corporationID}:${role}:${role === "trade" ? positive(bot.raceID || bot.characterID) : ""}`;
  if (resolvedCache.has(key)) return resolvedCache.get(key);
  const hulls = new Set(own.map((rung) => rung.hullTypeID));
  const merged = [...own, ...usualRungs(role, bot).filter((rung) => !hulls.has(positive(rung.hullTypeID)))]
    .map((rung) => ({ rung, cost: requiredBalance(rung) }))
    .sort((a, b) => a.cost - b.cost || Number(Boolean(b.rung.corpDoctrine)) - Number(Boolean(a.rung.corpDoctrine)))
    .map((row, index) => ({ ...row.rung, tier: index + 1 }));
  if (resolvedCache.size > 5_000) resolvedCache.clear();
  resolvedCache.set(key, merged);
  return merged;
}

function ownRungs(corporationID, role) {
  const key = `${corporationID}:${role}:own`;
  if (resolvedCache.has(key)) return resolvedCache.get(key);
  const rungs = ((load().corps[String(corporationID)] || {}).roles || {})[role] || [];
  const resolved = rungs.map((rung, index) => {
    const hullTypeID = typeID(rung.hull, "hull");
    const moduleTypeIDs = rung.modules.map((name) => typeID(name, "module"));
    const droneTypeIDs = rung.drones.map((name) => typeID(name, "drone"));
    const cargoTypeIDs = (rung.charges || []).map((name) => typeID(name, "charge"));
    if (!hullTypeID || moduleTypeIDs.includes(0) || droneTypeIDs.includes(0) || cargoTypeIDs.includes(0)) return null;
    return { name: rung.name || `${rung.hull} (corporation fit)`, hullTypeID, moduleTypeIDs, droneTypeIDs, cargoTypeIDs,
      minBalance: rung.minBalance, tier: index + 1, corpDoctrine: true };
  }).filter(Boolean);
  if (resolvedCache.size > 5_000) resolvedCache.clear();
  resolvedCache.set(key, resolved);
  return resolved;
}

// Replace: the corporation's own fits only, without the usual ladder.
function setReplace(corporationID, role, replace) {
  const row = corpRow(corporationID);
  row.replace ||= {};
  if (replace) row.replace[role] = true;
  else delete row.replace[role];
  save();
}

function setLadder(corporationID, role, rungs, source = "manual") {
  if (!positive(corporationID)) return { success: false, message: "Choose a corporation." };
  if (!ROLES.includes(role)) return { success: false, message: `Unknown role: ${role}.` };
  const cleaned = (Array.isArray(rungs) ? rungs : []).slice(0, MAX_RUNGS).map((rung) => clean(rung, source)).filter((rung) => rung.hull);
  const problems = cleaned.map(check).flatMap((result) => result.unknown);
  if (problems.length) return { success: false, message: `Not found in the game data: ${[...new Set(problems)].slice(0, 8).join(", ")}.` };
  const row = corpRow(corporationID);
  if (cleaned.length) row.roles[role] = cleaned;
  else { delete row.roles[role]; if (row.replace) delete row.replace[role]; }
  save();
  return { success: true, message: cleaned.length ? `${role}: ${cleaned.length} corporation fit(s)${(row.replace || {})[role] ? " (replacing the usual ladder)" : " added to the usual ladder"}; pilots switch at their next refit.` : `${role}: back to the usual ladder.` };
}

function addFit(corporationID, role, fit, source) {
  const row = corpRow(corporationID);
  const current = (row.roles[role] || []).slice();
  if (current.length >= MAX_RUNGS) return { success: false, message: `A role holds at most ${MAX_RUNGS} fits.` };
  current.push({ ...fit, source });
  return setLadder(corporationID, role, current, source);
}

function importFit(corporationID, role, text, minBalance = 0) {
  const fit = parseFit(text);
  if (!fit || !fit.hull) return { success: false, message: "Paste an EFT fit (starting with [Hull, Name]) or ship DNA." };
  return addFit(corporationID, role, { ...fit, minBalance }, "import");
}

// ------------------------------------------------------------ the brain

// Items the brain may build a role's fits from, found in the game data by
// group (Luna, 2026-12-07: feed it what exists, bursts and compressors
// included), with the group as what each does.
const ROLE_ITEMS = Object.freeze({
  mining: { hulls: /^(Mining Barge|Exhumer|Expedition Frigate)$/, modules: /^(Mining Laser|Strip Miner|Frequency Mining Laser|Mining Upgrade|Ice Harvester|Ice Harvester Upgrade|Gas Cloud (Harvester|Scoop)s?|Survey Scanner)\b/i, drones: /^(Mining Drone|Combat Drone)$/i },
  "mining-command": { hulls: /^(Industrial Command Ship|Capital Industrial Ship)$/, modules: /(Command Burst|Compressor|Compression|Industrial Core|Mining Foreman|Shield (Extender|Hardener|Booster)|Remote Shield)/i, drones: /^(Mining Drone|Combat Drone|Excavator Drone)$/i, charges: /(Mining Foreman Burst|Command Burst) Charges?|Optimization Charge|Field Enhancement Charge|Preservation Charge/i },
  "ore-hauler": { hulls: /^Freighter$/, skipHulls: /^Bowhead/, extraHulls: /^Miasmos$/, modules: /^(Expanded Cargohold|Shield Extender|Shield Hardener|Damage Control|Reinforced Bulkheads|Warp Core Stabilizer|Propulsion Module)\b/i },
  salvage: { hulls: /^(Destroyer|Expedition Frigate)$/, extraHulls: /^Noctis$/, modules: /^(Salvager|Tractor Beam|Propulsion Module|Damage Control|Shield Extender|Salvage Drone)\b/i },
  trade: { hulls: /^(Hauler|Industrial|Deep Space Transport|Blockade Runner|Freighter|Jump Freighter)$/, modules: /^(Expanded Cargohold|Inertial Stabilizer|Nanofiber Internal Structure|Shield Extender|Cloaking Device|Propulsion Module|Warp Core Stabilizer)\b/i },
  exploration: { hulls: /^(Frigate|Covert Ops|Expedition Frigate|Strategic Cruiser)$/, modules: /^(Scan Probe Launcher|Data Miners|Cloaking Device|Scanning Upgrade|Propulsion Module|Shield Extender)\b/i },
});
const REFERENCE_MS = 60 * 60_000;
const referenceCache = new Map();

// { fits: [{ hull, modules, drones }], hulls: ["Name (group)"], items: [...] }
function fitReference(role, bot) {
  const key = `${role}:${positive(bot && bot.corporationID)}`;
  const known = referenceCache.get(key);
  if (known && Date.now() - known.at < REFERENCE_MS) return known.value;
  const fits = [];
  const seen = new Set();
  const addFit = (rung) => {
    if (!rung || !positive(rung.hullTypeID) || fits.length >= 8) return;
    const fit = { hull: typeName(rung.hullTypeID), modules: (rung.moduleTypeIDs || []).map(typeName).filter(Boolean), drones: (rung.droneTypeIDs || []).map(typeName).filter(Boolean) };
    const signature = `${fit.hull}|${fit.modules.join(",")}`;
    if (seen.has(signature) || !fit.hull || /^\d+$/.test(fit.hull)) return;
    seen.add(signature);
    fits.push(fit);
  };
  // The usual ladder, then real community fits of the role's ship classes.
  for (const rung of usualRungs(role, bot || {})) addFit(rung);
  try {
    const catalog = deps.catalog();
    const classes = new Set(((catalog.CLASSES || {})[role] || []).map((row) => row[0]));
    for (const group of catalog.listFits(2)) {
      if (!classes.has(group.name)) continue;
      for (const hull of group.hulls.slice(0, 3)) {
        const first = hull.fits[0];
        const parts = first && catalog.fitParts(Number(String(first.key).split(":")[1]));
        if (parts) addFit(parts);
      }
    }
  } catch (_) { /* the ladder's fits */ }
  const hulls = [];
  const items = [];
  const spec = ROLE_ITEMS[role];
  if (spec) {
    let types = [];
    try { types = deps.registry().listItemTypes() || []; } catch (_) { types = []; }
    for (const type of types) {
      if (type.published === false || !type.name || /Blueprint|SKIN/.test(type.name)) continue;
      const group = String(type.groupName || "");
      const label = `${type.name} (${group})`;
      if (type.categoryID === 6 && !(spec.skipHulls && spec.skipHulls.test(type.name)) && (spec.hulls.test(group) || (spec.extraHulls && spec.extraHulls.test(type.name)))) hulls.push(label);
      else if (type.categoryID === 7 && spec.modules.test(`${group} ${type.name}`)) items.push(label);
      else if (type.categoryID === 18 && spec.drones && spec.drones.test(group)) items.push(label);
      else if (type.categoryID === 8 && spec.charges && spec.charges.test(`${group} ${type.name}`)) items.push(label);
    }
  }
  // Tech I first: what new pilots can fly.
  const tech = (label) => Number(/ II \(/.test(label)) + Number(/ (III|IV)\b/.test(label)) * 2;
  const value = { fits, hulls: hulls.sort().slice(0, 40), items: items.sort((a, b) => tech(a) - tech(b) || a.localeCompare(b)).slice(0, 90) };
  if (referenceCache.size > 200) referenceCache.clear();
  referenceCache.set(key, { at: Date.now(), value });
  return value;
}

// A representative pilot of the corporation for skill and CPU/PG checks.
function pilotOf(corporationID, role) {
  try {
    const bots = deps.playerBots().listBots().filter((bot) => positive(bot.corporationID) === positive(corporationID));
    const wanted = { mining: "mining", trade: "trade", exploration: "exploration", security: "security", piracy: "piracy", sovereignty: "sovereignty" }[role];
    return bots.find((bot) => bot.specialty === wanted) || bots[0] || null;
  } catch (_) { return null; }
}

function corpBalance(corporationID) {
  try { return Number(deps.corporations().getCorporationRecord(positive(corporationID)).walletBalance) || 0; } catch (_) { return 0; }
}

function styleText(corporationID) {
  try {
    const rows = deps.styles().describe(positive(corporationID));
    return (Array.isArray(rows) ? rows.map((row) => row.text).join("; ") : "") || "";
  } catch (_) { return ""; }
}

// ------------------------------------------------------------ requests

// The ship style a role should fly: from the operator's own words ("concord
// ships with autocannons for security") or what the corporation is set to fly
// (Ship style, playerBotCorpShipStylesRuntime).
// Checked in this order: "mining command" before "mining".
const ROLE_WORDS = Object.freeze({
  "ore-hauler": /\b(ore[ -]haul(er|ers|ing)|miasmos|ore holds?)\b/i,
  salvage: /\b(salvag(e|er|ers|ing)|noctis|tractor beams?)\b/i,
  "mining-command": /\b(mining[ -]command|command ships?|boosts?|boosters?|bursts?|orcas?|rorquals?|porpoises?|compress(ion|ors?)?)\b/i,
  security: /\b(security|ratting|ratters?|anomal(y|ies)|pve)\b/i, piracy: /\b(piracy|pirates?|ganking|gankers?)\b/i,
  mining: /\b(mining|miners?|ore)\b/i, trade: /\b(hauling|haulers?|trade|traders?|freight)\b/i,
  exploration: /\b(exploration|explorers?|relic|data sites?)\b/i, logistics: /\b(logistics|logi|repair)\b/i,
  sovereignty: /\b(sovereignty|sov|entosis)\b/i,
});
const STYLE_JOB = Object.freeze({ security: "security", piracy: "piracy", mining: "mining", "mining-command": "mining", "ore-hauler": "mining", salvage: "hauling", trade: "hauling", sovereignty: "combat", logistics: "combat" });
// Weapon families, by module name (the same split the fit catalog uses), and
// example modules the brain is pointed at.
const FAMILY_NAMES = Object.freeze({
  autocannon: { test: /AutoCannon/i, examples: ["125mm Gatling AutoCannon I", "200mm AutoCannon I", "220mm Vulcan AutoCannon I", "425mm AutoCannon I"] },
  artillery: { test: /Artillery|Howitzer/i, examples: ["280mm Howitzer Artillery I", "720mm Howitzer Artillery I"] },
  blaster: { test: /Blaster/i, examples: ["Light Neutron Blaster I", "Heavy Neutron Blaster I"] },
  rail: { test: /Railgun|Rail Gun/i, examples: ["150mm Railgun I", "250mm Railgun I"] },
  pulse: { test: /Pulse Laser/i, examples: ["Small Focused Pulse Laser I", "Focused Medium Pulse Laser I"] },
  beam: { test: /Beam Laser/i, examples: ["Small Focused Beam Laser I", "Focused Medium Beam Laser I"] },
  missile: { test: /Launcher/i, examples: ["Light Missile Launcher I", "Rapid Light Missile Launcher I", "Heavy Missile Launcher I"] },
  drone: { test: null, examples: ["Hobgoblin I", "Hammerhead I", "Warrior I"] },
});

function parseRequest(text, fallbackRole) {
  const words = String(text || "").toLowerCase().replace(/['’]/g, "").split(/[^a-z-]+/).filter(Boolean);
  const styles = [];
  try {
    const shipStyles = deps.styles();
    for (let i = 0; i < words.length; i += 1) {
      for (const token of [`${words[i]}-${words[i + 1] || ""}`, words[i]]) {
        const id = shipStyles.normalizeStyle(token);
        if (id && !styles.includes(id)) { styles.push(id); break; }
      }
    }
  } catch (_) { /* no styles */ }
  const role = Object.keys(ROLE_WORDS).find((key) => ROLE_WORDS[key].test(String(text || ""))) || fallbackRole;
  return { role, styles };
}

function stylesFor(corporationID, role) {
  try { return deps.styles().stylesFor(positive(corporationID), role) || []; } catch (_) { return []; }
}

// What a style asks for, in words the brain can follow: hull names for the
// named makers, races for the empire ones, and example weapons.
function styleBrief(styles) {
  const out = { hulls: [], races: [], navy: false, weapons: [], families: [] };
  try {
    const { MAKERS, WEAPONS } = deps.styles();
    for (const style of styles) {
      const maker = MAKERS[style];
      if (maker && maker.names) out.hulls.push(...maker.names.filter((name) => name !== "CONCORD"));
      else if (maker && style === "navy") out.navy = true;
      else if (maker) out.races.push(maker.label);
      const weapon = WEAPONS[style];
      if (weapon) {
        out.weapons.push(weapon.label);
        for (const family of weapon.families) if (!out.families.includes(family)) out.families.push(family);
      }
    }
  } catch (_) { /* no brief */ }
  return out;
}

function familyOf(rung) {
  const names = rung.modules.join("|");
  for (const [family, row] of Object.entries(FAMILY_NAMES)) if (row.test && row.test.test(names)) return family;
  return rung.drones.length ? "drone" : "";
}

// Whether a fit is the style: the makers' hulls and one of its weapons.
function matchesStyle(styles, rung) {
  if (!styles.length) return true;
  try {
    const { MAKERS, WEAPONS, hullMatches } = deps.styles();
    const makers = styles.filter((style) => MAKERS[style]);
    const weapons = styles.filter((style) => WEAPONS[style]);
    if (makers.length && !hullMatches(makers, typeID(rung.hull, "hull"))) return false;
    if (!weapons.length) return true;
    const family = familyOf(rung);
    return weapons.some((style) => WEAPONS[style].families.includes(family));
  } catch (_) { return true; }
}

// ------------------------------------------------------------ the brain

// Ask the brain for up to 3 fits for a role (cheapest first), from the
// operator's request or the corporation's ship style. Each is checked against
// the game data, a pilot's CPU and powergrid, and the style; it waits as a
// suggestion until accepted. options: { request, reroll }.
function suggest(corporationID, role, options = {}) {
  const corp = positive(corporationID);
  const request = String(options.request || "").trim().slice(0, 300);
  const parsed = request ? parseRequest(request, role) : { role, styles: [] };
  role = parsed.role;
  if (!corp || !ROLES.includes(role)) return { success: false, message: "Choose a corporation and a role." };
  const pilot = pilotOf(corp, role);
  if (!pilot) return { success: false, message: "The corporation has no pilots to fit." };
  const all = load();
  const key = `${corp}:${role}`;
  const previous = all.suggestions[key];
  if (previous && previous.status === "thinking") return { success: true, role, message: "The brain is still thinking." };
  const styles = parsed.styles.length ? parsed.styles : stylesFor(corp, role);
  const brief = styleBrief(styles);
  const avoid = [...new Set([...(options.reroll && previous && previous.fits ? previous.fits.map((fit) => fit.hull) : []),
    ...(options.reroll ? (corpRow(corp).roles[role] || []).map((rung) => rung.hull) : [])])];
  all.suggestions[key] = { status: "thinking", at: Date.now(), request, styles };
  const current = (corpRow(corp).roles[role] || []).map((rung) => `${rung.hull}: ${rung.modules.join(", ")}`);
  const values = {
    role, style: styleText(corp), race: String(pilot.raceName || pilot.race || ""), budgetIsk: Math.round(corpBalance(corp)),
    current, request, hulls: brief.hulls, races: brief.races, navy: brief.navy, weapons: brief.weapons,
    weaponExamples: brief.families.flatMap((family) => (FAMILY_NAMES[family] || {}).examples || []), avoid,
    reference: fitReference(role, pilot),
  };
  Promise.resolve()
    .then(() => deps.brain().suggestFits(pilot, values, SUGGEST_WAIT_MS))
    .then((raw) => {
      let answer = null;
      try { answer = JSON.parse(String(raw || "").replace(/^[^{]*/, "").replace(/[^}]*$/, "")); } catch (_) { answer = null; }
      const fits = (answer && Array.isArray(answer.fits) ? answer.fits : []).slice(0, 3).map((fit) => {
        const charges = (Array.isArray(fit.charges) ? fit.charges : []).flatMap((name) => Array(4).fill(name));
        const rung = clean({ name: fit.name, hull: fit.hull, modules: fit.modules, drones: fit.drones, charges, minBalance: Number(fit.minBalanceM || 0) * 1_000_000 }, "brain");
        return checkBrainFit(rung, pilot, styles);
      });
      all.suggestions[key] = fits.length
        ? { status: "ready", at: Date.now(), fits, request, styles, note: String((answer && answer.note) || "").slice(0, 300) }
        : { status: "failed", at: Date.now(), request, styles, error: raw ? "The brain's answer had no usable fits." : "The brain did not answer in time (is it set up and online?)." };
    })
    .catch((error) => { all.suggestions[key] = { status: "failed", at: Date.now(), error: String(error && error.message || error).slice(0, 200) }; })
    .finally(() => nextQueued(corp));
  return { success: true, role, message: request ? `Asked the brain for ${role} fits: "${request}". They appear here in a minute or two.` : "Asked the brain; suggestions appear here in a minute or two." };
}

// Reroll every role from the corporation's ship style, one role at a time
// (the brain answers one long question at a time).
const queues = new Map(); // corporationID -> [role]
function suggestAll(corporationID) {
  const corp = positive(corporationID);
  if (!corp) return { success: false, message: "Choose a corporation." };
  const roles = ROLES.filter((role) => !["mining-command", "ore-hauler", "salvage"].includes(role));
  const all = load();
  for (const role of roles) {
    const key = `${corp}:${role}`;
    if (!all.suggestions[key] || all.suggestions[key].status !== "thinking") all.suggestions[key] = { status: "queued", at: Date.now() };
  }
  queues.set(corp, roles.slice());
  nextQueued(corp);
  return { success: true, message: `Rerolling ${roles.length} roles from the ship style, one at a time.` };
}
function nextQueued(corp) {
  const queue = queues.get(corp);
  if (!queue) return;
  const all = load();
  if (Object.entries(all.suggestions).some(([key, row]) => key.startsWith(`${corp}:`) && row.status === "thinking")) return;
  while (queue.length) {
    const role = queue.shift();
    const result = suggest(corp, role, { reroll: true });
    if (result.success) return;
    all.suggestions[`${corp}:${role}`] = { status: "failed", at: Date.now(), error: result.message };
  }
  queues.delete(corp);
}

// The ticked fits join the role's ladder (or replace it). A request that
// named makers or weapons also becomes the role's ship style, so every other
// part of the game (community fits, hull checks) follows it.
function acceptSuggestion(corporationID, role, indexes = null, replace = false) {
  const key = `${positive(corporationID)}:${role}`;
  const suggestion = load().suggestions[key];
  if (!suggestion || suggestion.status !== "ready") return { success: false, message: "No suggestion to accept." };
  // Names are checked again: a fit marked unknown earlier may resolve now,
  // and names not in the game are left out.
  refreshSuggestion(positive(corporationID), role, suggestion);
  const chosen = suggestion.fits.filter((fit, index) => (!indexes || indexes.includes(index)) && !fit.unknown.length && fit.fitsCpuPg !== false && fit.matchesStyle !== false)
    .map(({ unknown, leftOut, fitsCpuPg, matchesStyle: styled, ...rung }) => rung);
  if (!chosen.length) return { success: false, message: "None of the suggested fits can be used (unknown items, over CPU/powergrid, or not the style asked for)." };
  const base = replace ? [] : (corpRow(corporationID).roles[role] || []);
  if (replace) setReplace(corporationID, role, true);
  const result = setLadder(corporationID, role, [...base, ...chosen].slice(0, MAX_RUNGS), "brain");
  if (!result.success) return result;
  delete load().suggestions[key];
  if (suggestion.request && (suggestion.styles || []).length && STYLE_JOB[role]) {
    try {
      const styled = deps.styles().setStyles(positive(corporationID), STYLE_JOB[role], suggestion.styles);
      if (styled && styled.success) result.message += ` Ship style for ${STYLE_JOB[role]}: ${suggestion.styles.join(" ")}.`;
    } catch (_) { /* the fits are saved */ }
  }
  return result;
}

// ------------------------------------------------------------ the dashboard

// The roles, the usual ladder for each, the corporation's own fits and any
// suggestion waiting.
function describe(corporationID) {
  const corp = positive(corporationID);
  const row = load().corps[String(corp)] || { roles: {} };
  const roles = ROLES.map((role) => {
    let usual = [];
    try {
      usual = (deps.operations().roleLadder(role, { corporationID: 0 }) || []).map((rung) => ({
        name: String(rung.name || ""), hull: typeName(rung.hullTypeID), modules: (rung.moduleTypeIDs || []).map(typeName), minBalance: Number(rung.minBalance) || 0,
      }));
    } catch (_) { usual = []; }
    const suggestion = refreshSuggestion(corp, role, (load().suggestions || {})[`${corp}:${role}`] || null);
    const styles = stylesFor(corp, role);
    let styleWords = "";
    try { styleWords = styles.length ? deps.styles().describeList(styles) : ""; } catch (_) { styleWords = ""; }
    return { role, corp: row.roles[role] || [], replaceUsual: (row.replace || {})[role] === true, usual: usual.slice(0, 16), suggestion, styles, styleText: styleWords };
  });
  let shipStyles = null;
  try {
    const styles = deps.styles();
    shipStyles = { current: styles.describe(corp), jobs: styles.JOBS.slice(),
      makers: Object.entries(styles.MAKERS).map(([key, value]) => ({ id: key, label: value.label })),
      weapons: Object.entries(styles.WEAPONS).map(([key, value]) => ({ id: key, label: value.label })) };
  } catch (_) { shipStyles = null; }
  let capitals = null;
  try { capitals = deps.capitals().summary(corp); } catch (_) { capitals = null; }
  return { corporationID: corp, roles, maxRungs: MAX_RUNGS, shipStyles, capitals };
}

function command(body = {}) {
  const corp = positive(body.corporationID);
  const role = String(body.role || "");
  switch (String(body.action || "")) {
    case "set": return setLadder(corp, role, body.rungs, "manual");
    case "import": return importFit(corp, role, body.text, Number(body.minBalanceM || 0) * 1_000_000);
    case "suggest": return suggest(corp, role, { request: body.request, reroll: body.reroll === true });
    case "reroll-all": return suggestAll(corp);
    case "accept": return acceptSuggestion(corp, role, Array.isArray(body.indexes) ? body.indexes.map(Number) : null, body.replace === true);
    case "dismiss": delete load().suggestions[`${corp}:${role}`]; return { success: true, message: "Suggestion dismissed." };
    case "clear": return setLadder(corp, role, [], "manual");
    case "capital-limit": return deps.capitals().setLimit(corp, body.limit);
    case "replace-usual": setReplace(corp, role, body.replace === true); return { success: true, message: body.replace === true ? `${role}: only the corporation's fits.` : `${role}: the corporation's fits are added to the usual ladder.` };
    default: return { success: false, message: `Unknown action: ${body.action}.` };
  }
}

module.exports = { ROLES, ladderFor, describe, command, parseFit, _testing: { deps, check, clean, leaveOutUnknown, checkBrainFit, refreshSuggestion, load, parseRequest, matchesStyle, familyOf, fitReference, kindOf, reset() { state = null; repository = null; resolvedCache.clear(); queues.clear(); referenceCache.clear(); } } };
