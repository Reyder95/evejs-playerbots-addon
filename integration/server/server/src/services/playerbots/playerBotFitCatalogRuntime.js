"use strict";

// Real fits for bots: the FitALL community fittings (assets/fittings/
// fitall.json, about 5,300 fits taken from killmails, ammunition included)
// grouped by ship class. GM outfitting gives security and piracy pilots one of
// these instead of a drone-only ladder fit, so bots fly gun, missile and drone
// ships that were actually flown, with the charges they flew with.
//
// A bot's catalog fit is remembered (row _playerBotCatalogFits) so the rest of
// the add-on recognises its hull as a fit for its role (ladderRungFor).

const STORE_ROW = "/_playerBotCatalogFits";

// Ship classes per role, best first, with the anomaly tier each can run.
const CLASSES = {
  security: [
    ["Marauder", 5], ["Battleship", 5], ["Command Ship", 4], ["Heavy Assault Cruiser", 4],
    ["Strategic Cruiser", 4], ["Combat Battlecruiser", 4], ["Heavy Interdiction Cruiser", 4],
    ["Combat Recon Ship", 3], ["Attack Battlecruiser", 3], ["Cruiser", 3],
  ],
  piracy: [
    ["Heavy Assault Cruiser", 4], ["Strategic Cruiser", 4], ["Combat Recon Ship", 3],
    ["Tactical Destroyer", 3], ["Command Destroyer", 3], ["Assault Frigate", 2],
    ["Interceptor", 2], ["Attack Battlecruiser", 3], ["Destroyer", 2], ["Frigate", 1],
  ],
  // Work ships: the tier is unused.
  mining: [["Exhumer", 0], ["Mining Barge", 0]],
  "mining-command": [["Industrial Command Ship", 0], ["Capital Industrial Ship", 0]],
  trade: [["Deep Space Transport", 0], ["Blockade Runner", 0], ["Hauler", 0]],
};
const WORK_ROLES = new Set(["mining", "mining-command", "trade"]);
const MIN_WEAPONS = 2;
const MIN_COMBAT_DRONES = 4;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  fitall: () => require("../../../assets/fittings/fitall.json"),
  planner: lazy("./playerBotFitPlanner"),
  fitting: lazy("../fitting/liveFittingState"),
  registry: lazy("../inventory/itemTypeRegistry"),
  fittingRuntime: lazy("../../_secondary/fitting/fittingRuntime"),
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
};

let byClass = null; // class name -> [{ index, score, shipTypeID }]
let assignments = null; // characterID -> { index, hullTypeID, role }
const planCache = new Map(); // index -> rung | null

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function hash(value) {
  let h = 2166136261;
  for (const char of String(value)) {
    h ^= char.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function index() {
  if (byClass) return byClass;
  byClass = new Map();
  let list = [];
  try { list = deps.fitall() || []; } catch (_) { list = []; }
  list.forEach((record, position) => {
    const description = String(record && record.description || "");
    const group = (/group=(.+?) provider=/.exec(description) || [])[1];
    if (!group) return;
    const score = Number((/score=(\d+)/.exec(description) || [])[1]) || 0;
    if (!byClass.has(group)) byClass.set(group, []);
    byClass.get(group).push({ index: position, score, shipTypeID: positive(record.shipTypeID) });
  });
  for (const entries of byClass.values()) entries.sort((a, b) => b.score - a.score);
  return byClass;
}

function isWeapon(typeID) {
  const fitting = deps.fitting();
  return fitting.typeHasEffectName(typeID, "turretFitted") || fitting.typeHasEffectName(typeID, "launcherFitted");
}

function isCombatDrone(typeID) {
  const type = deps.registry().resolveItemByTypeID(typeID) || {};
  // Combat drones are category 18; mining, salvage and logistics drones are
  // excluded by their groups (101 mining, 1159 salvage, 640/639 logistics, EW 544/545/549).
  return Number(type.categoryID) === 18 && ![101, 1159, 640, 639, 544, 545, 549].includes(Number(type.groupID));
}

// Each combat drone's main damage type, as the anomaly picker wants it.
function droneDamageTypes(droneTypeIDs) {
  const fitting = deps.fitting();
  const out = {};
  for (const typeID of new Set(droneTypeIDs)) {
    if (!isCombatDrone(typeID)) continue;
    let best = null;
    let bestValue = 0;
    for (const kind of ["em", "thermal", "kinetic", "explosive"]) {
      const value = Number(fitting.getTypeAttributeValue(typeID, `${kind}Damage`)) || 0;
      if (value > bestValue) { best = kind; bestValue = value; }
    }
    if (best) out[typeID] = best;
  }
  return out;
}

// A catalog fit as an upgrade rung, or null when it is not a usable combat fit.
function isMiner(typeID) {
  return /Miner|Mining Laser|Ice Harvester|Gas Cloud/.test(String((deps.registry().resolveItemByTypeID(typeID) || {}).name || ""));
}

// Fits whose modules would not go online even with every skill and the
// fitting implants (CPU or powergrid short). Kept, and never picked again.
const REJECT_ROW = "_playerBotFitRejects";
let rejects = null;
function fitSignature(hullTypeID, moduleTypeIDs) {
  return `${positive(hullTypeID)}:${[...(moduleTypeIDs || [])].map(positive).sort((a, b) => a - b).join(",")}`;
}
function loadRejects() {
  if (rejects) return rejects;
  rejects = {};
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", REJECT_ROW);
    if (result.success && result.data && typeof result.data === "object") rejects = result.data;
  } catch (_) { rejects = {}; }
  return rejects;
}
function isRejected(rung) {
  return Boolean(rung && loadRejects()[fitSignature(rung.hullTypeID, rung.moduleTypeIDs)]);
}
function rejectFit(hullTypeID, moduleTypeIDs, reason = "") {
  const all = loadRejects();
  all[fitSignature(hullTypeID, moduleTypeIDs)] = { at: new Date().toISOString(), reason: String(reason).slice(0, 160) };
  try { deps.repo().write("playerBots", REJECT_ROW, all); } catch (_) { /* in memory */ }
  doctrineCache.clear();
  styleCache.clear();
}

function rungFor(position, tier, role = "security", options = {}) {
  const cacheKey = `${position}:${role}${options.plain ? ":plain" : ""}`;
  if (planCache.has(cacheKey)) { const cached = planCache.get(cacheKey); return isRejected(cached) ? null : cached; }
  let rung = null;
  try {
    const original = deps.fitall()[position];
    const record = options.plain ? plainRecord(original) : original;
    const planned = record && deps.planner().buildFitPlan(record);
    if (planned && planned.success) {
      const plan = planned.plan;
      const weapons = plan.moduleTypeIDs.filter(isWeapon).length;
      const drones = plan.droneTypeIDs.filter(isCombatDrone).length;
      const charged = plan.cargoPlan.length > 0;
      const usable = role === "mining" ? plan.moduleTypeIDs.some(isMiner)
        : WORK_ROLES.has(role) ? true
          : (weapons >= MIN_WEAPONS && charged) || drones >= MIN_COMBAT_DRONES;
      if (usable) {
        rung = Object.freeze({
          name: `${plan.shipName} (${String(record.name || "").replace(/^FitALL \| /, "")}, community fit${record.plain ? ", plain modules" : ""})`,
          hullTypeID: plan.shipTypeID,
          moduleTypeIDs: plan.moduleTypeIDs,
          droneTypeIDs: plan.droneTypeIDs,
          fighterTypeIDs: plan.fighterTypeIDs,
          fitSlotPlan: plan.fitSlotPlan,
          fitCargoPlan: plan.cargoPlan,
          cargoTypeIDs: [],
          droneDamageByName: {},
          droneDamageTypeByID: droneDamageTypes(plan.droneTypeIDs),
          maxSiteDifficulty: tier,
          maxWaveHostiles: tier * 4,
          maxWaveThreatScore: tier * 12,
          maxSiteWaves: 4 + tier * 2,
          catalogIndex: position,
          ...(record.plain ? { plain: true } : {}),
          tier: 2,
          weapons: WORK_ROLES.has(role) ? 0 : weapons,
        });
      }
    }
  } catch (_) { rung = null; }
  planCache.set(cacheKey, rung);
  if (planCache.size > 4_000) planCache.delete(planCache.keys().next().value);
  return isRejected(rung) ? null : rung;
}

// A fit for a bot's role: the class is drawn by the bot's ID (best classes
// most often), the fit from the top-scored usable fits of that class.
function pick(bot, role, options = {}) {
  const accept = typeof options.accept === "function" ? options.accept : () => true;
  const classes = CLASSES[role];
  if (!bot || !classes) return null;
  // The corporation's ship style first; the usual classes when none fits.
  // Fighters of a corporation that names hull makers fly nothing else.
  const styled = styledPick(bot, role, { accept });
  if (styled) return styled;
  if (strictMakers(bot, role).length) return null;
  const catalog = index();
  const roll = hash(`${bot.characterID}:catalog-class`) % 100;
  // Weighted toward the front of the list: half the first class, a quarter
  // the second, and so on.
  const start = Math.min(classes.length - 1, roll < 50 ? 0 : roll < 75 ? 1 : roll < 88 ? 2 : roll < 94 ? 3 : 4 + (roll % Math.max(1, classes.length - 4)));
  for (let offset = 0; offset < classes.length; offset += 1) {
    const [group, tier] = classes[(start + offset) % classes.length];
    const entries = (catalog.get(group) || []).slice(0, 40);
    if (!entries.length) continue;
    const first = hash(`${bot.characterID}:catalog-fit:${group}`) % entries.length;
    for (let tries = 0; tries < Math.min(entries.length, 12); tries += 1) {
      const entry = entries[(first + tries) % entries.length];
      const rung = rungFor(entry.index, tier, role);
      if (rung && accept(rung)) return rung;
      // The pilot cannot take this fit as it is (too dear, or parts it can
      // not use): the same fit with plain modules, so it can still fight.
      const plain = rung && plainOf(rung, role);
      if (plain && accept(plain)) return plain;
    }
  }
  return null;
}

function load() {
  if (assignments) return assignments;
  assignments = {};
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", STORE_ROW);
    if (result.success && result.data && typeof result.data === "object") assignments = result.data;
  } catch (_) { assignments = {}; }
  return assignments;
}

// Each pilot remembers the catalog fit of every hull it owns (up to
// MAX_HULLS, newest first), so a ship kept in the hangar is still recognised
// when the pilot boards it again for a job that wants that size. The newest
// is the pilot's main fit.
const MAX_HULLS = 6;
function hullRecord(rung, role) {
  return { index: rung.catalogIndex, hullTypeID: positive(rung.hullTypeID), role, tier: rung.maxSiteDifficulty,
    ...(rung.doctrine ? { doctrine: rung.doctrine, family: rung.family } : {}), ...(rung.styled ? { styled: true } : {}),
    ...(rung.plain ? { plain: true } : {}) };
}

function hullsOf(entry) {
  const hulls = entry && entry.hulls && typeof entry.hulls === "object" ? { ...entry.hulls } : {};
  if (entry && positive(entry.hullTypeID) && !hulls[String(positive(entry.hullTypeID))]) {
    const { hulls: _ignored, ...main } = entry;
    hulls[String(positive(entry.hullTypeID))] = main;
  }
  return hulls;
}

function remember(bot, role, rung) {
  const all = load();
  const key = String(positive(bot.characterID));
  const record = hullRecord(rung, role);
  const previous = hullsOf(all[key]);
  delete previous[String(record.hullTypeID)];
  const kept = Object.entries(previous).slice(-(MAX_HULLS - 1));
  all[key] = { ...record, hulls: Object.fromEntries([...kept, [String(record.hullTypeID), record]]) };
  try { deps.repo().write("playerBots", STORE_ROW, all); } catch (_) { /* kept in memory until the next write */ }
}

// The catalog rung a bot was given: for the hull it flies now when that hull
// has one, else its main fit.
function assignment(bot, shipTypeID = 0) {
  const entry = load()[String(positive(bot && bot.characterID))] || null;
  if (!entry) return null;
  let hull = positive(shipTypeID);
  if (!hull) {
    try {
      const cs = require("../character/characterState");
      const readRec = cs.peekCharacterRecord || cs.readSharedCharacterRecord || cs.getCharacterRecord;
      hull = positive(((typeof readRec === "function" ? readRec(positive(bot.characterID)) : null) || {}).shipTypeID);
    } catch (_) { hull = 0; }
  }
  const forHull = hull ? hullsOf(entry)[String(hull)] : null;
  return forHull || entry;
}

function ladderRungFor(bot, role, shipTypeID) {
  const stored = load()[String(positive(bot && bot.characterID))];
  const entry = stored ? hullsOf(stored)[String(positive(shipTypeID))] : null;
  if (!entry || positive(entry.hullTypeID) !== positive(shipTypeID)) return null;
  // A logistics doctrine ship serves its security pilot's role.
  if (entry.role !== role && !(entry.doctrine === "logistics" && role === "security")) return null;
  if (entry.styled) {
    // A corporation-style fit: the same catalog fit, still tagged as styled.
    const rung = rungFor(positive(entry.index), Number(entry.tier) || 0, role === "sovereignty" ? "security" : role, { plain: entry.plain === true });
    if (rung) return Object.freeze({ ...rung, doctrine: entry.doctrine || role, family: entry.family, styled: true,
      ...(entry.plain ? { plain: true } : {}),
      tier: Number(entry.tier) || rung.maxSiteDifficulty, maxSiteDifficulty: Number(entry.tier) || rung.maxSiteDifficulty });
  }
  if (entry.doctrine) {
    const row = doctrine(entry.doctrine)[Math.max(0, (Number(entry.tier) || 1) - 1)] || {};
    if (row[entry.family] && positive(row[entry.family].hullTypeID) === positive(shipTypeID)) return row[entry.family];
  }
  // A pilot given the plain-module twin keeps being restocked with it.
  const rung = rungFor(positive(entry.index), Number(entry.tier) || 0, role, { plain: entry.plain === true });
  return rung && entry.plain ? Object.freeze({ ...rung, plain: true }) : rung;
}

// A pilot whose catalog fit does not go online (CPU or powergrid) on its hull
// keeps the hull and takes the fit's plain-module twin. Returns the twin, or
// null when the fit has none (or is already plain).
function usePlain(bot, hullTypeID) {
  const all = load();
  const key = String(positive(bot && bot.characterID));
  const hull = String(positive(hullTypeID));
  const hulls = hullsOf(all[key]);
  const entry = hulls[hull];
  if (!entry || entry.plain === true || !Number.isInteger(Number(entry.index))) return null;
  const role = entry.role === "sovereignty" ? "security" : entry.role || "security";
  const original = rungFor(positive(entry.index), Number(entry.tier) || 0, role);
  const twin = original && plainOf(entry.styled ? { ...original, styled: true, doctrine: entry.doctrine || role, family: entry.family,
    tier: Number(entry.tier) || original.maxSiteDifficulty } : original, role);
  if (!twin) return null;
  hulls[hull] = { ...entry, plain: true };
  const main = positive(all[key].hullTypeID) === positive(hullTypeID) ? { ...all[key], plain: true } : all[key];
  all[key] = { ...main, hulls };
  try { deps.repo().write("playerBots", STORE_ROW, all); } catch (_) { /* in memory */ }
  return twin;
}

// Drop a pilot's catalog fit (it could not be restocked); the next GM pass
// picks a fresh one.
function forget(bot, shipTypeID = 0) {
  const all = load();
  const key = String(positive(bot && bot.characterID));
  const hull = positive(shipTypeID);
  if (hull && all[key]) {
    // Only that hull's fit: the pilot's other ships keep theirs.
    const hulls = hullsOf(all[key]);
    delete hulls[String(hull)];
    const rest = Object.values(hulls);
    if (rest.length) all[key] = { ...rest[rest.length - 1], hulls };
    else delete all[key];
  } else {
    delete all[key];
  }
  try { deps.repo().write("playerBots", STORE_ROW, all); } catch (_) { /* in memory */ }
}

// ---------------------------------------------------------------- doctrine
// A short doctrine per role: for each tier, the best-scored fit of each weapon
// family whose modules and drones are plain Tech I or Tech II (names ending
// " I" or " II", so the market sells them), carrying two charge types per
// weapon: one close-range, hard-hitting, and one long-range.
const DOCTRINE_TIERS = {
  security: [["Destroyer", "Frigate"], ["Cruiser"], ["Combat Battlecruiser", "Attack Battlecruiser"], ["Heavy Assault Cruiser", "Command Ship"], ["Battleship", "Marauder"]],
  piracy: [["Frigate"], ["Assault Frigate", "Destroyer"], ["Tactical Destroyer", "Cruiser", "Command Destroyer"], ["Heavy Assault Cruiser", "Combat Recon Ship"], ["Attack Battlecruiser", "Combat Battlecruiser"]],
  logistics: [["Logistics Frigate"], ["Logistics Frigate"], ["Logistics"], ["Logistics"], ["Logistics"]],
};
const FAMILIES = ["blaster", "rail", "autocannon", "artillery", "pulse", "beam", "missile", "drone"];
const doctrineCache = new Map(); // role -> [tier][family] -> rung

function typeName(typeID) {
  return String((deps.registry().resolveItemByTypeID(typeID) || {}).name || "");
}

// Doctrine fits may use tech 1, tech 2 and meta (compact, enduring...) items.
// Faction, storyline, officer, deadspace and abyssal items stay out: markets
// rarely stock them and their price breaks the corp's replacement budget.
const PLAIN_META_GROUPS = new Set([0, 1, 2, 14]);
const SPECIAL_NAME = /^(Imperial Navy|Federation Navy|Republic Fleet|Caldari Navy|Ammatar Navy|Khanid Navy|Syndicate|Thukker|Sisters|Guristas|Serpentis|Sansha|True Sansha|Blood|Dark Blood|Angel|Domination|Shadow|Dread Guristas|Mordu|CONCORD|Corpii|Centii|Pithi|Gisti|Coreli)\b|\b[A-Z]-Type\b|Abyssal|Mutated/;
function metaGroupOf(typeID) {
  try {
    const value = Number(deps.fittingRuntime().getTypeAttributeValue(positive(typeID), "metaGroupID"));
    if (Number.isFinite(value) && value > 0) return value;
  } catch (_) { /* no dogma */ }
  return Number((deps.registry().resolveItemByTypeID(typeID) || {}).metaGroupID) || 0;
}
function plainTech(typeID) {
  const name = typeName(typeID);
  if (!name || SPECIAL_NAME.test(name)) return false;
  return PLAIN_META_GROUPS.has(metaGroupOf(typeID));
}

// A killmail fit's faction, deadspace and officer modules swapped for the
// plain module of the same kind (Tech II where there is one, else Tech I):
// "Pithum A-Type Medium Shield Booster" -> "Medium Shield Booster II". A
// module with no plain match of the same group stays as it is. Used for the
// CONCORD ship style (Indra, 2026-12-05): plain fits a corporation can
// replace, with fewer skills.
const plainTypeCache = new Map();
function plainTypeOf(typeID) {
  const id = positive(typeID);
  if (!id) return id;
  if (plainTypeCache.has(id)) return plainTypeCache.get(id);
  let out = id;
  try {
    if (!plainTech(id)) {
      const registry = deps.registry();
      const item = registry.resolveItemByTypeID(id) || {};
      const groupID = Number(item.groupID) || 0;
      const base = String(item.name || "")
        .replace(/^[A-Z][\w-]*'s Modified\s+/, "")
        .replace(/^(Imperial Navy|Federation Navy|Republic Fleet|Caldari Navy|Ammatar Navy|Khanid Navy|Syndicate|Thukker|Sisters|Guristas|Serpentis|Sansha|True Sansha|Blood|Dark Blood|Angel|Domination|Shadow|Dread Guristas|Mordu's|CONCORD|Corpii|Centii|Pithi|Gisti|Coreli|Corelum|Centum|Pithum|Gistum|Corpum|Centus|Pith|Gist|Corpus|Core)\s+/, "")
        .replace(/^[A-E]-Type\s+/, "")
        .replace(/\s+(I|II)$/, "")
        .trim();
      for (const name of base ? [`${base} II`, `${base} I`, base] : []) {
        const found = registry.resolveItemByName(name, { exactOnly: true });
        const candidate = found && found.success === true ? positive(found.match && found.match.typeID) : 0;
        if (!candidate || candidate === id) continue;
        if (Number((registry.resolveItemByTypeID(candidate) || {}).groupID) !== groupID || !plainTech(candidate)) continue;
        out = candidate;
        break;
      }
    }
  } catch (_) { out = id; }
  plainTypeCache.set(id, out);
  if (plainTypeCache.size > 20_000) plainTypeCache.delete(plainTypeCache.keys().next().value);
  return out;
}
// The plain-module twin of a catalog rung (null when it has none, or no
// module changes), keeping a styled rung's style marks.
function plainOf(rung, role = "security") {
  if (!rung || rung.plain === true || !Number.isInteger(rung.catalogIndex)) return null;
  const twin = rungFor(rung.catalogIndex, rung.maxSiteDifficulty || 1, role, { plain: true });
  if (!twin || twin.plain !== true) return null;
  if (!rung.styled) return Object.freeze({ ...twin, plain: true });
  return Object.freeze({ ...twin, plain: true, doctrine: rung.doctrine, family: rung.family, styled: true, score: rung.score,
    tier: rung.tier, maxSiteDifficulty: rung.maxSiteDifficulty, name: `${rung.name.replace(/\)$/, "")}, plain modules)` });
}

function plainRecord(record) {
  if (!record || !Array.isArray(record.fitData)) return record;
  let changed = false;
  const fitData = record.fitData.map((row) => {
    // Fitted modules (slot flags 11-34) only; drones, charges and cargo stay.
    const flag = Number(row[1]);
    if (!(flag >= 11 && flag <= 34)) return row;
    const plain = plainTypeOf(Number(row[0]));
    if (plain === Number(row[0])) return row;
    changed = true;
    return [plain, ...row.slice(1)];
  });
  return changed ? { ...record, fitData, plain: true } : record;
}

function weaponFamily(rung) {
  const names = rung.moduleTypeIDs.filter(isWeapon).map(typeName).join("|");
  if (/Blaster/.test(names)) return "blaster";
  if (/Railgun|Rail Gun/.test(names)) return "rail";
  if (/AutoCannon|Autocannon/i.test(names)) return "autocannon";
  if (/Artillery/.test(names)) return "artillery";
  if (/Pulse Laser/.test(names)) return "pulse";
  if (/Beam Laser/.test(names)) return "beam";
  if (rung.weapons > 0) return "missile";
  return "drone";
}

function isRemoteRepair(typeID) {
  return /Remote (Armor Repairer|Shield Booster)|Remote Capacitor Transmitter/.test(typeName(typeID));
}

function chargeRange(typeID) {
  const fitting = deps.fitting();
  const multiplier = Number(fitting.getTypeAttributeValue(typeID, "weaponRangeMultiplier")) || 0;
  if (multiplier > 0) return multiplier;
  return (Number(fitting.getTypeAttributeValue(typeID, "maxVelocity")) || 0) * (Number(fitting.getTypeAttributeValue(typeID, "explosionDelay")) || 0);
}

let chargePool = null; // every charge type any catalog fit carried
function allCharges() {
  if (chargePool) return chargePool;
  chargePool = new Set();
  for (const record of deps.fitall() || []) {
    for (const row of record.fitData || []) {
      if (Number(row[1]) === 5 && Number((deps.registry().resolveItemByTypeID(Number(row[0])) || {}).categoryID) === 8) chargePool.add(Number(row[0]));
    }
  }
  return chargePool;
}

// Two charge types per weapon (close and long), splitting the fit's ammo.
function twoAmmo(rung) {
  const fitting = deps.fitting();
  const weaponTypes = [...new Set(rung.moduleTypeIDs.filter(isWeapon))];
  if (!weaponTypes.length) return rung.fitCargoPlan;
  const others = rung.fitCargoPlan.filter((entry) => !weaponTypes.some((w) => fitting.isChargeCompatibleWithModule(w, entry.typeID)));
  const out = [...others];
  for (const weapon of weaponTypes) {
    const carried = rung.fitCargoPlan.filter((entry) => fitting.isChargeCompatibleWithModule(weapon, entry.typeID));
    const total = carried.reduce((sum, entry) => sum + Number(entry.quantity || 0), 0) || 1000;
    let pool = carried.map((entry) => entry.typeID);
    if (pool.length < 2) pool = [...new Set([...pool, ...[...allCharges()].filter((typeID) => fitting.isChargeCompatibleWithModule(weapon, typeID) && plainCharge(typeID))])];
    if (!pool.length) continue;
    const sorted = [...pool].sort((a, b) => chargeRange(a) - chargeRange(b));
    const close = sorted[0];
    const long = sorted[sorted.length - 1];
    // Enough for three fights: what the fit carried plus three full reloads
    // of every gun of this type, kept inside 80% of the hold.
    const guns = rung.moduleTypeIDs.filter((typeID) => typeID === weapon).length;
    const perLoad = (() => {
      const capacity = Number(fitting.getTypeAttributeValue(weapon, "capacity")) || Number((deps.registry().resolveItemByTypeID(weapon) || {}).capacity) || 0;
      const volume = Number((deps.registry().resolveItemByTypeID(close) || {}).volume) || 0;
      return capacity > 0 && volume > 0 ? Math.floor(capacity / volume) : 0;
    })();
    let want = total + 3 * guns * perLoad;
    const hold = Number(fitting.getTypeAttributeValue(rung.hullTypeID, "capacity")) || Number((deps.registry().resolveItemByTypeID(rung.hullTypeID) || {}).capacity) || 0;
    const unitVolume = Number((deps.registry().resolveItemByTypeID(close) || {}).volume) || 0;
    if (hold > 0 && unitVolume > 0) want = Math.max(total, Math.min(want, Math.floor(hold * 0.8 / unitVolume / Math.max(1, weaponTypes.length))));
    if (close === long) out.push({ typeID: close, quantity: want });
    else out.push({ typeID: close, quantity: Math.ceil(want / 2) }, { typeID: long, quantity: Math.ceil(want / 2) });
  }
  // Merge duplicates (two weapon types sharing a charge).
  const merged = new Map();
  for (const entry of out) merged.set(entry.typeID, (merged.get(entry.typeID) || 0) + entry.quantity);
  return [...merged].map(([typeID, quantity]) => ({ typeID, quantity }));
}

function plainCharge(typeID) {
  // Faction and officer charges cost a fortune and few markets carry them.
  return !/Navy|Fleet|Guristas|Serpentis|Sansha|Blood|Domination|Shadow|Dread|True|Dark|Arch Angel|Imperial|Federation|Republic|Caldari/.test(typeName(typeID));
}

function doctrine(role) {
  if (doctrineCache.has(role)) return doctrineCache.get(role);
  const tiers = DOCTRINE_TIERS[role] || [];
  const catalog = index();
  const table = tiers.map((groups, tierIndex) => {
    const byFamily = {};
    for (const group of groups) {
      for (const entry of (catalog.get(group) || []).slice(0, 120)) {
        const rung = rungFor(entry.index, tierIndex + 1, role === "logistics" ? "trade" : role);
        if (!rung) continue;
        if (![rung.hullTypeID, ...rung.moduleTypeIDs, ...rung.droneTypeIDs].every(plainTech)) continue;
        if (role === "logistics" && !rung.moduleTypeIDs.some(isRemoteRepair)) continue;
        const family = role === "logistics" ? "logistics" : weaponFamily(rung);
        if (byFamily[family]) continue;
        byFamily[family] = Object.freeze({ ...rung, fitCargoPlan: twoAmmo(rung), doctrine: role, family,
          maxSiteDifficulty: tierIndex + 1, tier: tierIndex + 1, name: `${rung.name.split(" (")[0]} (${role} doctrine T${tierIndex + 1}, ${family})` });
      }
    }
    return byFamily;
  });
  doctrineCache.set(role, table);
  return table;
}

// A pilot's doctrine family: kept across tiers, drawn by its ID.
function familyFor(bot, role) {
  if (role === "logistics") return "logistics";
  return FAMILIES[hash(`${bot.characterID}:doctrine-family`) % FAMILIES.length];
}

// The doctrine rung for a tier, in the pilot's family when the tier has one.
// With `canUse` (the pilot's skills), a family fit the pilot cannot fly gives
// way to another family's fit at the same tier that it can: skills come from
// experience, and the catalog picks from what the pilot already flies.
function doctrineRung(bot, role, tier, canUse = null) {
  // The corporation's ship style comes first: its real fits at this tier.
  const styled = styledPick(bot, role, { tier, canUse });
  if (styled) return styled;
  // Hull makers named: only their fits, the nearest tier below when this
  // tier has none; never another maker's doctrine ship.
  if (strictMakers(bot, role).length) {
    for (let lower = tier - 1; lower >= 1; lower -= 1) {
      const rung = styledPick(bot, role, { tier: lower, canUse });
      if (rung) return rung;
    }
    return null;
  }
  const table = doctrine(role);
  const row = table[Math.max(0, Math.min(table.length - 1, tier - 1))] || {};
  const family = familyFor(bot, role);
  const families = Object.keys(row).sort();
  const start = families.length ? hash(`${bot.characterID}:doctrine-alt:${tier}`) % families.length : 0;
  const ordered = [...(row[family] ? [family] : []),
    ...families.slice(start), ...families.slice(0, start)].filter((name, index, list) => list.indexOf(name) === index);
  if (typeof canUse === "function") {
    for (const name of ordered) {
      try { if (canUse(row[name])) return row[name]; } catch (_) { /* next family */ }
    }
  }
  return ordered.length ? row[ordered[0]] : null;
}

// ------------------------------------------------------------ ship styles
// A corporation's ship style (playerBotCorpShipStylesRuntime): real
// community fits on the hulls it names, with the charges they were flown
// with. Any ship class counts (CONCORD's Marshal is a Black Ops hull, the
// Pacifier a Covert Ops frigate), sized into the doctrine's five tiers.
const STYLE_TIERS = {
  combat: {
    Frigate: 1, "Assault Frigate": 1, Interceptor: 1, "Covert Ops": 1, "Electronic Attack Ship": 1, "Stealth Bomber": 1,
    Destroyer: 1, "Command Destroyer": 1, "Tactical Destroyer": 1, Interdictor: 1,
    Cruiser: 2, "Force Recon Ship": 3, "Combat Recon Ship": 3, "Heavy Interdiction Cruiser": 3, "Strategic Cruiser": 3,
    "Combat Battlecruiser": 3, "Attack Battlecruiser": 3, "Heavy Assault Cruiser": 4, "Flag Cruiser": 4, "Command Ship": 4,
    Battleship: 5, "Black Ops": 5, Marauder: 5,
  },
  logistics: { "Logistics Frigate": 1, Logistics: 3 },
  mining: { "Expedition Frigate": 1, "Mining Barge": 1, Exhumer: 2 },
  "mining-command": { "Industrial Command Ship": 3, "Capital Industrial Ship": 4 },
  trade: { Hauler: 1, "Deep Space Transport": 2, "Blockade Runner": 2, Freighter: 3, "Jump Freighter": 4 },
};
const STYLE_FITS_PER_HULL = 4;
// Bounded per tier, so a whole race's frigates never crowd out its
// battleships.
const STYLE_FITS_PER_TIER = 24;
const STYLE_PLANS_PER_TIER = 72;
const styleCache = new Map(); // `${signature}|${role}` -> [rung]

function shipStyles() {
  try { return require("./playerBotCorpShipStylesRuntime"); } catch (_) { return null; }
}

function styleTiersFor(role) {
  if (role === "security" || role === "piracy" || role === "sovereignty") return STYLE_TIERS.combat;
  return STYLE_TIERS[role] || null;
}

// Every catalog fit of the corporation's style for a role, biggest tier
// first, best scored first. Empty when the corporation has no style. When no
// fit has both the named makers and weapons, the makers' fits with any
// weapon.
function styledRungs(corporationID, role) {
  const styles = shipStyles();
  const tiers = styleTiersFor(role);
  if (!styles || !tiers) return [];
  const list = styles.stylesFor(corporationID, role);
  if (!list.length) return [];
  const key = `${list.slice().sort().join("+")}|${role}`;
  if (styleCache.has(key)) return styleCache.get(key);
  let found = styleSearch(styles, tiers, list, role);
  const makers = list.filter((style) => styles.MAKERS[style]);
  if (!found.length && makers.length && makers.length < list.length) found = styleSearch(styles, tiers, makers, role);
  styleCache.set(key, found);
  if (styleCache.size > 200) styleCache.delete(styleCache.keys().next().value);
  return found;
}

function styleSearch(styles, tiers, list, role) {
  const catalog = index();
  const found = [];
  const perHull = new Map();
  const perTier = new Map();
  const plannedPerTier = new Map();
  const makers = list.filter((style) => styles.MAKERS[style]);
  const fitRole = role === "logistics" ? "trade" : role === "sovereignty" ? "security" : role;
  // Fit plans are built on the game thread: a style naming only a weapon
  // system matches many hulls, so the search is bounded.
  for (const [group, tier] of Object.entries(tiers)) {
    for (const entry of catalog.get(group) || []) {
      if ((perTier.get(tier) || 0) >= STYLE_FITS_PER_TIER || (plannedPerTier.get(tier) || 0) >= STYLE_PLANS_PER_TIER) break;
      if ((perHull.get(entry.shipTypeID) || 0) >= STYLE_FITS_PER_HULL) continue;
      if (!styles.hullMatches(makers, entry.shipTypeID)) continue;
      plannedPerTier.set(tier, (plannedPerTier.get(tier) || 0) + 1);
      const rung = rungFor(entry.index, tier, fitRole);
      if (!rung) continue;
      if (role === "logistics" && !rung.moduleTypeIDs.some(isRemoteRepair)) continue;
      const family = role === "logistics" ? "logistics" : WORK_ROLES.has(fitRole) ? "work" : weaponFamily(rung);
      if (!styles.fitMatches(list, rung, family)) continue;
      perHull.set(entry.shipTypeID, (perHull.get(entry.shipTypeID) || 0) + 1);
      perTier.set(tier, (perTier.get(tier) || 0) + 1);
      found.push(Object.freeze({ ...rung, doctrine: role === "logistics" ? "logistics" : role, family, styled: true, score: entry.score,
        tier, maxSiteDifficulty: tier, name: `${rung.name.split(" (")[0]} (corporation style, T${tier}, ${family})` }));
    }
  }
  found.sort((a, b) => b.tier - a.tier || b.score - a.score);
  return found;
}

// The hull makers a fighter's corporation names for its role ([] = any).
function strictMakers(bot, role) {
  const styles = shipStyles();
  if (!styles || !bot || typeof styles.makersFor !== "function") return [];
  try { return styles.makersFor(positive(bot.corporationID), role); } catch (_) { return []; }
}

// Whether a fighter may fly this hull under its corporation's style.
function hullAllowed(bot, role, typeID) {
  const makers = strictMakers(bot, role);
  if (!makers.length) return true;
  try { return shipStyles().hullMatches(makers, positive(typeID)); } catch (_) { return true; }
}

// The corporation-style fit for a pilot: options.tier keeps one tier,
// options.accept and options.canUse filter (price, skills). Pilots of a
// corporation spread over the style's hulls by their ID.
// A style's doctrine mix (Indra, 2026-12-05): which share of a corporation's
// fighters flies which hull. CONCORD: half in Marshals, 35% in Enforcers,
// 15% in Pacifiers. Each pilot's share is fixed by its ID.
const STYLE_MIX = Object.freeze({ concord: [["Marshal", 50], ["Enforcer", 35], ["Pacifier", 15]] });
function mixHull(bot, role) {
  if (!bot || !["security", "piracy", "sovereignty"].includes(role)) return "";
  const styles = shipStyles();
  if (!styles) return "";
  const list = styles.stylesFor(positive(bot.corporationID), role);
  const mix = list.map((style) => STYLE_MIX[style]).find(Boolean);
  if (!mix) return "";
  let roll = hash(`${bot.characterID}:style-mix`) % 100;
  for (const [hull, share] of mix) {
    if (roll < share) return hull;
    roll -= share;
  }
  return mix[mix.length - 1][0];
}
function hullName(rung) {
  return typeName(positive(rung && rung.hullTypeID));
}

function styledPick(bot, role, options = {}) {
  if (!bot) return null;
  let list = styledRungs(positive(bot.corporationID), role);
  const wanted = options.tier ? "" : mixHull(bot, role);
  if (wanted && list.some((rung) => hullName(rung) === wanted)) {
    // Its share of the mix first; a pilot that cannot fly it yet (skills
    // still training) flies the biggest it can meanwhile.
    const mine = pickFrom(list.filter((rung) => hullName(rung) === wanted), bot, options);
    if (mine) return mine;
  }
  if (options.tier) list = list.filter((rung) => rung.tier === Number(options.tier));
  if (!list.length) return null;
  return pickFrom(list, bot, options);
}

function pickFrom(list, bot, options) {
  const start = hash(`${bot.characterID}:style-fit`) % list.length;
  const tierOrder = [...new Set(list.map((rung) => rung.tier))];
  for (const tier of tierOrder) {
    const row = list.filter((rung) => rung.tier === tier);
    for (let offset = 0; offset < row.length; offset += 1) {
      const original = row[(start + offset) % row.length];
      // As it is when the pilot can take it; otherwise the same fit with
      // plain modules (Indra, 2026-12-05: plain fits unless the bot can fit
      // the original, so every bot can shoot and fight).
      for (const rung of [original, plainOf(original, original.doctrine || "security")]) {
        if (!rung) continue;
        try {
          if (typeof options.accept === "function" && !options.accept(rung)) continue;
          if (typeof options.canUse === "function" && !options.canUse(rung)) continue;
        } catch (_) { continue; }
        return rung;
      }
    }
  }
  return null;
}

// Whether a fit breaks its pilot's corporation style for the role (false when
// the corporation has none).
function offStyle(bot, role, rung) {
  const styles = shipStyles();
  if (!styles || !bot) return false;
  const list = styles.stylesFor(positive(bot.corporationID), role);
  if (!list.length) return false;
  if (rung && rung.styled) return false;
  if (!rung) return true;
  const family = rung.family || (rung.moduleTypeIDs ? weaponFamily(rung) : "");
  return !styles.fitMatches(list, rung, family);
}

// Every community fit, for the Industry tab's fit picker: ship class > hull >
// fit, best-scored first, at most `perHull` fits a hull. Built once.
let fitList = null;
function listFits(perHull = 6) {
  if (fitList) return fitList;
  const groups = [];
  let records = [];
  try { records = deps.fitall() || []; } catch (_) { records = []; }
  for (const [group, entries] of index()) {
    const hulls = new Map();
    for (const entry of entries) {
      if (!hulls.has(entry.shipTypeID)) hulls.set(entry.shipTypeID, []);
      const list = hulls.get(entry.shipTypeID);
      if (list.length >= perHull) continue;
      const record = records[entry.index] || {};
      list.push({ key: `catalog:${entry.index}`, name: String(record.name || "").replace(/^FitALL \| /, "") || `fit ${entry.index}` });
    }
    // The hull's name from the type data, else from its first fit's name.
    const hullName = (typeID, fits) => {
      const named = typeName(typeID);
      return named && !/^type \d+$/.test(named) ? named : String(fits[0] && fits[0].name || `type ${typeID}`).replace(/ #\d+$/, "");
    };
    groups.push({ name: group, hulls: [...hulls].map(([typeID, fits]) => ({ typeID, name: hullName(typeID, fits), fits }))
      .sort((a, b) => a.name.localeCompare(b.name)) });
  }
  fitList = groups.sort((a, b) => a.name.localeCompare(b.name));
  return fitList;
}

// One community fit's parts: hull, modules, drones, fighters and charges.
function fitParts(position) {
  try {
    const record = deps.fitall()[Math.trunc(Number(position))];
    const planned = record && deps.planner().buildFitPlan(record);
    if (!planned || !planned.success) return null;
    const plan = planned.plan;
    return {
      name: `${plan.shipName} (${String(record.name || "").replace(/^FitALL \| /, "")})`,
      hullTypeID: positive(plan.shipTypeID),
      moduleTypeIDs: (plan.moduleTypeIDs || []).map(positive).filter(Boolean),
      droneTypeIDs: [...(plan.droneTypeIDs || []), ...(plan.fighterTypeIDs || [])].map(positive).filter(Boolean),
      charges: (plan.cargoPlan || []).map((row) => ({ typeID: positive(row.typeID), quantity: Math.max(1, Math.trunc(Number(row.quantity) || 1)) })).filter((row) => row.typeID),
    };
  } catch (_) { return null; }
}

module.exports = {
  mixHull,
  plainOf,
  usePlain,
  plainTypeOf,
  plainRecord,
  listFits,
  fitParts,
  rejectFit,
  isRejected,
  styledRungs,
  styledPick,
  offStyle,
  strictMakers,
  hullAllowed,
  CLASSES,
  DOCTRINE_TIERS,
  doctrine,
  doctrineRung,
  familyFor,
  assignment,
  forget,
  ladderRungFor,
  pick,
  remember,
  _testing: { deps, index, rungFor, plainTech, twoAmmo, weaponFamily, STYLE_TIERS, reset() { byClass = null; assignments = {}; planCache.clear(); doctrineCache.clear(); styleCache.clear(); chargePool = null; } },
};
