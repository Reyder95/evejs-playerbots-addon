"use strict";

// Moon mining for bot corporations, on top of EveJS's own moon extraction
// (refinery bound to a moon, Standup Moon Drill, chunk, fracture, ore field).
//
// 1. Anchoring. A bot anchoring an Athanor or Tatara first looks for a free
//    moon mining point in the system, warps to it and anchors within range
//    of its beacon, so the server binds the refinery to that moon. With no
//    free moon it anchors where it would have before. The world seed places
//    its refineries the same way.
// 2. Extractions. Every 10 minutes a few bot-corporation refineries are
//    looked at. One that is bound to a moon, has its moon drill online and
//    has no pull running gets a pull of the shortest length the game allows
//    (6 days). With GM assistance on, a pull is brought forward to fracture
//    after EVEJS_PLAYER_BOTS_MOON_PULL_HOURS (default 6) so fields appear
//    the same day; with it off, pulls take their six days.
// 3. Mining. A miner whose corporation or alliance has an ore field in its
//    home system mines the field before any asteroid belt: it warps to a
//    rock of the field and mines as in a belt. Out of sight the trip is on
//    paper and pays the field's ores, until the field's volume has been
//    taken or the field decays.
//
// Every ore laser mines moon ore on this server (a crystal only changes the
// yield), so the mining fits pilots already fly work on a moon field.
// EVEJS_PLAYER_BOTS_MOON_MINING=0 turns all of it off.

const PASS_MS = 10 * 60_000;
const PER_PASS = 8;
const MIN_PULL_SECONDS = 518_460; // the shortest pull the server accepts
const NEAR_POINT_METERS = 150_000;
const CACHE_MS = 60_000;
const PULLS_PATH = "/_moonPulls";
const TABLE = "playerBots";

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  world: lazy("../../space/worldData"),
  placement: lazy("../structure/structureDeploymentPlacement"),
  structures: lazy("../structure/structureState"),
  database: lazy("../../gameStore"),
  extractions: lazy("../structure/moonExtractionsService"),
  fields: lazy("../structure/moonMiningSpaceRuntime"),
  registry: lazy("../inventory/itemTypeRegistry"),
  serviceModules: lazy("../structure/structureServiceModules"),
  itemStore: lazy("../inventory/itemStore"),
  corporations: lazy("../corporation/corporationState"),
  orders: lazy("./playerBotCorpOrdersRuntime"),
  gmOutfit: lazy("./playerBotGmOutfitRuntime"),
  repo: () => {
    const repo = require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
    repo.ensureTable(TABLE);
    return repo;
  },
  logger: lazy("../../utils/logger"),
};

let timer = null;
let cursor = 0;
let refineryCache = { at: 0, rows: [] };
let fieldCache = { at: 0, rows: [] };
let pulls = null; // structureID -> ms the pull was first seen
let repo = null;
const paperTaken = new Map(); // extractionID -> m3 taken on paper
const noted = new Map();
const stats = { passes: 0, drills: 0, started: 0, advanced: 0, refused: 0, anchoredAtMoon: 0, fieldTrips: 0, lastNote: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_MOON_MINING || "1").trim() !== "0";
}

function pullHours() {
  const hours = Number(process.env.EVEJS_PLAYER_BOTS_MOON_PULL_HOURS);
  return Number.isFinite(hours) && hours >= 0 ? hours : 6;
}

function note(key, text) {
  stats.lastNote = text;
  if (Date.now() - Number(noted.get(key) || 0) < 6 * 60 * 60_000) return;
  noted.set(key, Date.now());
  if (noted.size > 500) noted.delete(noted.keys().next().value);
  try { deps.logger().info(`[PlayerBots] Moon mining: ${text}`); } catch (_) { /* logging is a bonus */ }
}

function distance(a, b) {
  return Math.hypot(Number(a.x || 0) - Number(b.x || 0), Number(a.y || 0) - Number(b.y || 0), Number(a.z || 0) - Number(b.z || 0));
}

function isRefinery(typeID) {
  try { return /^(Athanor|Tatara)$/i.test(String((deps.registry().resolveItemByTypeID(positive(typeID)) || {}).name || "")); } catch (_) { return false; }
}

function refineries(now = Date.now()) {
  if (now - refineryCache.at < CACHE_MS) return refineryCache.rows;
  let rows = [];
  try {
    rows = deps.structures().listStructures({ includeDestroyed: false, refresh: false }).filter((row) => row && isRefinery(row.typeID));
  } catch (_) { rows = []; }
  refineryCache = { at: now, rows };
  return rows;
}

const ownerOf = (structure) => positive(structure && (structure.ownerCorpID || structure.ownerID));
const bindingOf = (structure) => (structure && structure.moonMiningBinding && positive(structure.moonMiningBinding.moonID) ? structure.moonMiningBinding : null);

// Does this corporation hold a refinery bound to a moon?
function corpHasMoon(corporationID) {
  const id = positive(corporationID);
  return Boolean(id) && refineries().some((row) => ownerOf(row) === id && bindingOf(row));
}

// Moon mining points in the system no refinery has taken or is anchoring at.
function freePoints(systemID) {
  let points = [];
  try { points = deps.world().getMoonMiningPointsForSystem(positive(systemID)) || []; } catch (_) { points = []; }
  if (!points.length) return [];
  const here = refineries().filter((row) => positive(row.solarSystemID) === positive(systemID));
  return points.filter((point) => !here.some((row) => {
    const binding = bindingOf(row);
    if (binding && (positive(binding.beaconID) === positive(point.beaconID) || positive(binding.moonID) === positive(point.moonID))) return true;
    return Boolean(row.position && point.position && distance(row.position, point.position) < 400_000);
  }));
}

// A legal anchor position within range of a moon beacon, around `center`.
function spotAround(systemID, typeID, center, options = {}) {
  const radii = options.radii || [20_000, 45_000, 90_000, 150_000];
  const directions = options.directions || 8;
  for (const radius of radii) {
    for (let index = 0; index < directions; index += 1) {
      const angle = Math.PI * 2 * index / directions;
      const offset = { x: Math.round(Math.cos(angle) * radius), y: 0, z: Math.round(Math.sin(angle) * radius) };
      const position = { x: Number(center.x || 0) + offset.x, y: Number(center.y || 0), z: Number(center.z || 0) + offset.z };
      let validation = null;
      try {
        validation = deps.placement().validateDeploymentPlacement({
          solarSystemID: positive(systemID), typeID: positive(typeID), position,
          ...(options.withOffset ? { offset } : {}), ...(options.scene ? { scene: options.scene } : {}),
        });
      } catch (_) { validation = null; }
      if (validation && validation.success && validation.data && positive(validation.data.moonMiningBeaconID)) {
        return { offset, position, beaconID: positive(validation.data.moonMiningBeaconID) };
      }
    }
  }
  return null;
}

// World seed: a position for a refinery at a free moon, or null.
function seedSpot(systemID, typeID) {
  if (!enabled() || !isRefinery(typeID)) return null;
  for (const point of freePoints(systemID).slice(0, 2)) {
    const spot = spotAround(systemID, typeID, point.position, { radii: [30_000, 90_000, 160_000], directions: 3 });
    if (spot) { stats.anchoredAtMoon += 1; refineryCache.at = 0; return spot.position; }
  }
  return null;
}

// A bot about to anchor a refinery. Returns null (anchor as usual),
// { wait } (warping to a moon) or { selected } (a spot at a moon, in the
// shape the structure runtime's own offset search returns).
function deploymentStep(operation, bot, kit) {
  if (!enabled() || !operation || !isRefinery(operation.typeID) || operation.moonSiteGaveUp === true) return null;
  const attached = kit.space.getActorSpace(bot);
  const ship = attached && attached.scene && attached.scene.getShipEntityForSession(attached.session);
  if (!ship || !ship.position) return null;
  if (ship.mode === "WARP") return { wait: { delayMs: 10_000 } };
  const systemID = positive(attached.session.solarsystemid || attached.session.solarsystemid2);
  const tried = new Set((operation.moonSitesTried || []).map(positive));
  const points = freePoints(systemID).filter((point) => !tried.has(positive(point.beaconID)))
    .sort((a, b) => distance(ship.position, a.position) - distance(ship.position, b.position));
  const giveUp = (why) => {
    operation.moonSiteGaveUp = true;
    operation.moonSite = null;
    kit.record(operation, `${why}; anchoring the refinery away from a moon.`);
    kit.save(operation);
    return null;
  };
  if (!points.length) return giveUp(tried.size ? "No moon mining point in this system had a legal anchor spot" : "This system has no free moon mining point");
  const point = points[0];
  const skip = (why) => {
    operation.moonSitesTried = [...tried, positive(point.beaconID)].slice(-12);
    operation.moonSite = null;
    kit.record(operation, why);
    kit.save(operation);
    return { wait: { delayMs: 3_000 } };
  };
  if (distance(ship.position, point.position) > NEAR_POINT_METERS) {
    // Asked to go there twice and still not there: the point cannot be reached.
    if (operation.moonSite && positive(operation.moonSite.beaconID) === positive(point.beaconID) && Number(operation.moonSite.orders) >= 3) {
      return skip(`Could not reach the moon mining point at moon ${point.moonID}; trying another.`);
    }
    const warp = kit.space.warpToPoint(bot, point.position);
    if (!warp || !warp.success) return skip(`Could not warp to the moon mining point at moon ${point.moonID} (${(warp && warp.message) || "refused"}); trying another.`);
    const orders = operation.moonSite && positive(operation.moonSite.beaconID) === positive(point.beaconID) ? Number(operation.moonSite.orders) + 1 : 1;
    operation.moonSite = { beaconID: positive(point.beaconID), moonID: positive(point.moonID), orders };
    if (orders === 1) kit.record(operation, `Warping to the moon mining point at moon ${point.moonID} to anchor the refinery where it can pull moon ore.`);
    kit.save(operation);
    return { wait: { delayMs: 15_000 } };
  }
  const spot = spotAround(systemID, operation.typeID, ship.position, { withOffset: true, scene: attached.scene });
  if (!spot) return skip(`No legal anchor spot within range of the beacon at moon ${point.moonID}; trying another moon.`);
  stats.anchoredAtMoon += 1;
  refineryCache.at = 0;
  kit.record(operation, `Anchoring within range of the mining beacon at moon ${point.moonID}.`);
  return { selected: { success: true, offset: spot.offset, position: spot.position, scene: attached.scene, session: attached.session } };
}

// ------------------------------------------------------------ extractions

function loadPulls() {
  if (pulls) return pulls;
  pulls = {};
  try {
    repo ||= deps.repo();
    const result = repo.read(TABLE, PULLS_PATH);
    if (result && result.success && result.data && typeof result.data === "object") pulls = result.data;
  } catch (_) { pulls = {}; }
  return pulls;
}

function savePulls() {
  try { repo ||= deps.repo(); repo.write(TABLE, PULLS_PATH, pulls || {}); } catch (_) { /* kept in memory */ }
}

function managerSession(structure) {
  const corporationID = ownerOf(structure);
  const record = deps.corporations().getCorporationRecord(corporationID) || {};
  const characterID = positive(record.ceoID);
  if (!characterID) return null;
  const structureID = positive(structure.structureID);
  const roles = 0xFFFFFFFFFFFFn; // the CEO holds every role
  return {
    characterID, charid: characterID, userid: characterID, corporationID, corpid: corporationID,
    allianceID: positive(record.allianceID), allianceid: positive(record.allianceID),
    corprole: roles, rolesAtAll: roles, rolesAtBase: roles, rolesAtHQ: roles, rolesAtOther: roles,
    structureID, structureid: structureID, shipID: structureID, shipid: structureID,
    locationID: structureID, locationid: structureID,
    solarsystemid: positive(structure.solarSystemID), solarsystemid2: positive(structure.solarSystemID),
    sendNotification() {}, sendSessionChange() {},
  };
}

// The moon drill a refinery pulls with. With GM assistance on, a bound
// refinery without one is given a Standup Moon Drill I in a free service
// slot and fuel, and the drill is brought online; with it off the refinery
// waits for its corporation to fit one (the HQ steward does, at headquarters).
const MOON_DRILL_TYPE_ID = 45009;
const DRILL_FUEL_BLOCKS = 5_000;
function ensureDrill(structure) {
  const structureID = positive(structure.structureID);
  const modules = deps.serviceModules();
  const fitted = modules.listFittedStructureServiceModules(structureID) || [];
  let drill = fitted.find((item) => positive(item.typeID) === MOON_DRILL_TYPE_ID) || null;
  if (!drill) {
    if (!gmAssist()) return false;
    const used = new Set(fitted.map((item) => Number(item.flagID)));
    const flag = (modules.STRUCTURE_SERVICE_SLOT_FLAGS || []).find((candidate) => !used.has(Number(candidate)));
    if (flag === undefined) { note(`slot:${structureID}`, `refinery ${structureID} has no free service slot for a moon drill.`); return false; }
    const itemStore = deps.itemStore();
    const owner = ownerOf(structure);
    const give = (flagID, typeID, quantity, options, key) => (typeof itemStore.grantItemsToOwnerLocationIdempotent === "function"
      ? itemStore.grantItemsToOwnerLocationIdempotent(owner, structureID, flagID, [{ itemType: typeID, quantity, options }], { receiptKey: key })
      : itemStore.grantItemsToOwnerLocation(owner, structureID, flagID, [{ itemType: typeID, quantity, options }]));
    const placed = give(flag, MOON_DRILL_TYPE_ID, 1, { singleton: 1 }, `moon-drill:${structureID}`);
    if (!placed || placed.success === false) { note(`grant:${structureID}`, `could not place a moon drill in refinery ${structureID} (${placed && placed.errorMsg || "refused"}).`); return false; }
    try {
      const found = deps.registry().resolveItemByName("Nitrogen Fuel Block");
      const fuel = positive(found && found.success && found.match && found.match.typeID) || 4051;
      give(modules.STRUCTURE_FUEL_BAY_FLAG, fuel, DRILL_FUEL_BLOCKS, {}, `moon-drill-fuel:${structureID}`);
    } catch (_) { /* fuelled by the corporation */ }
    stats.drills += 1;
    note(`drill:${structureID}`, `fitted a Standup Moon Drill I to refinery ${structureID} (GM assistance).`);
    drill = (modules.listFittedStructureServiceModules(structureID) || []).find((item) => positive(item.typeID) === MOON_DRILL_TYPE_ID) || null;
  }
  if (drill) { try { modules.tryAutoOnlineFittedStructureServiceModule(structureID, drill); } catch (_) { /* needs fuel */ } }
  return Boolean(drill);
}

function activeExtraction(service, structureID) {
  const state = service._getState();
  return Object.values((state && state.extractions) || {})
    .find((entry) => entry && positive(entry.structureID) === structureID && ["active", "fracturing"].includes(String(entry.state))) || null;
}

function botCorporation(corporationID) {
  try { return Boolean(deps.orders().managedSpecialty(corporationID)); } catch (_) { return false; }
}

function gmAssist() {
  try { return deps.gmOutfit().gmAssist() === true; } catch (_) { return false; }
}

// One refinery: its drill, its pull, and (GM assistance) bringing the pull
// forward. Returns true when the pull record changed.
function tendOne(structure, Service, service, seen, now) {
  let changed = false;
  const structureID = positive(structure.structureID);
  try {
    const running = activeExtraction(service, structureID);
    if (running) {
      const key = String(structureID);
      if (!seen[key] || positive(seen[key].extractionID) !== positive(running.extractionID)) { seen[key] = { extractionID: positive(running.extractionID), at: now }; changed = true; }
      // GM assistance: fields the same day, not in six days.
      if (gmAssist() && !seen[key].advanced && now - Number(seen[key].at) >= pullHours() * 3_600_000) {
        const result = Service.gmAdvanceExtraction(structureID, "decay", {});
        if (result && result.success !== false) { seen[key].advanced = true; changed = true; stats.advanced += 1; note(`adv:${structureID}`, `brought the pull at refinery ${structureID} forward to fracture (GM assistance).`); }
      }
      return changed;
    }
    try { ensureDrill(structure); } catch (error) { note(`drillerr:${structureID}`, `moon drill check failed at refinery ${structureID} (${String(error && error.message || error).slice(0, 100)}).`); }
    const session = managerSession(structure);
    if (!session) { note(`ceo:${structureID}`, `refinery ${structureID} has no CEO to start a pull.`); return changed; }
    const started = service.Handle_StartNewExtraction([structureID, MIN_PULL_SECONDS, false], session);
    if (started) { stats.started += 1; seen[String(structureID)] = { extractionID: 0, at: now }; changed = true; note(`start:${structureID}:${now}`, `started a moon pull at refinery ${structureID} (moon ${bindingOf(structure).moonID}).`); }
    else { stats.refused += 1; note(`none:${structureID}`, `refinery ${structureID} could not start a pull (no moon resources seeded for it).`); }
  } catch (error) {
    stats.refused += 1;
    // The usual reasons: the moon drill is not fitted, fuelled or online yet.
    note(`err:${structureID}`, `refinery ${structureID} cannot pull yet (${String((error && (error.reason || error.message)) || error).slice(0, 120)}).`);
  }
  return changed;
}

// The HQ steward on its rounds, docked at one of the corporation's
// refineries: queue its moon pull now instead of waiting for the next pass.
function tend(structureID, now = Date.now()) {
  if (!enabled()) return false;
  refineryCache.at = 0;
  const structure = refineries(now).find((row) => positive(row.structureID) === positive(structureID));
  if (!structure || !bindingOf(structure)) return false;
  let Service = null;
  let service = null;
  try { Service = deps.extractions(); service = new Service(); } catch (_) { return false; }
  const seen = loadPulls();
  if (tendOne(structure, Service, service, seen, now)) savePulls();
  return true;
}

function pass(now = Date.now()) {
  stats.passes += 1;
  if (!enabled()) return { skipped: true };
  refineryCache.at = 0;
  const rows = refineries(now).filter((row) => bindingOf(row) && botCorporation(ownerOf(row)));
  if (!rows.length) return { refineries: 0 };
  if (cursor >= rows.length) cursor = 0;
  const slice = rows.slice(cursor, cursor + PER_PASS);
  cursor += slice.length;
  const seen = loadPulls();
  let changed = false;
  let Service = null;
  let service = null;
  try { Service = deps.extractions(); service = new Service(); } catch (error) { note("service", `the extraction service is unavailable (${error.message})`); return { refineries: rows.length }; }
  for (const structure of slice) if (tendOne(structure, Service, service, seen, now)) changed = true;
  if (changed) savePulls();
  return { refineries: rows.length, looked: slice.length };
}

// ----------------------------------------------------------------- mining

function liveFields(now = Date.now()) {
  if (now - fieldCache.at < CACHE_MS) return fieldCache.rows;
  let rows = [];
  try {
    const result = deps.database().read(deps.fields().FIELD_TABLE, "/");
    const data = result && result.success && result.data && typeof result.data === "object" ? result.data : {};
    rows = Object.values(data).filter((field) => field && Number(field.decayAtMs) > now && Array.isArray(field.rocks) && field.rocks.length);
  } catch (_) { rows = []; }
  fieldCache = { at: now, rows };
  return rows;
}

function allianceOf(corporationID) {
  try { return positive((deps.corporations().getCorporationRecord(positive(corporationID)) || {}).allianceID); } catch (_) { return 0; }
}

function oreVolume(typeID) {
  try { return Number((deps.registry().resolveItemByTypeID(positive(typeID)) || {}).volume) || 10; } catch (_) { return 10; }
}

function fieldVolume(field) {
  return field.rocks.reduce((sum, rock) => sum + Number(rock.quantity || 0) * oreVolume(rock.typeID), 0);
}

// The ore field a miner should work in its home system: its corporation's
// or alliance's, with ore left. { extractionID, structureID, rockID, ores }.
function fieldFor(bot, systemID) {
  if (!enabled() || !bot) return null;
  const corporationID = positive(bot.corporationID);
  const allianceID = allianceOf(corporationID);
  for (const field of liveFields()) {
    if (positive(field.solarSystemID) !== positive(systemID)) continue;
    const owner = positive(field.ownerID);
    if (owner !== corporationID && !(allianceID && allianceOf(owner) === allianceID)) continue;
    const total = fieldVolume(field);
    if (Number(paperTaken.get(positive(field.extractionID)) || 0) >= total) continue;
    const byType = new Map();
    for (const rock of field.rocks) {
      const entry = byType.get(positive(rock.typeID)) || { typeID: positive(rock.typeID), volume: oreVolume(rock.typeID), weight: 0 };
      entry.weight += Number(rock.quantity) || 0;
      byType.set(entry.typeID, entry);
    }
    return { extractionID: positive(field.extractionID), structureID: positive(field.structureID), rockID: positive(field.rocks[0].itemID), ores: [...byType.values()] };
  }
  return null;
}

// The corporation's (or alliance's) live moon field with ore left that is
// nearest a system, within maxJumps: { ...fieldFor(), solarSystemID, jumps }
// or null. A work order mines here before any belt.
function nearestField(bot, systemID, maxJumps = 3) {
  if (!enabled() || !bot || !positive(systemID)) return null;
  let best = null;
  const seen = new Set();
  for (const field of liveFields()) {
    const fieldSystemID = positive(field.solarSystemID);
    if (seen.has(fieldSystemID)) continue;
    seen.add(fieldSystemID);
    const usable = fieldFor(bot, fieldSystemID);
    if (!usable) continue;
    let hops = Infinity;
    if (fieldSystemID === positive(systemID)) hops = 0;
    else {
      try {
        const route = require("./playerBotSpaceRuntime").findStargateRoute(positive(systemID), fieldSystemID);
        hops = route && route.success ? Math.max(0, route.systemIDs.length - 1) : Infinity;
      } catch (_) { hops = Infinity; }
    }
    if (hops > maxJumps) continue;
    if (!best || hops < best.jumps) best = { ...usable, solarSystemID: fieldSystemID, jumps: hops };
  }
  return best;
}

// A rock of the field that is still in space (present(id) tells), or 0.
function nextRock(extractionID, present) {
  const field = liveFields().find((entry) => positive(entry.extractionID) === positive(extractionID));
  if (!field) return 0;
  for (const rock of field.rocks) if (present(positive(rock.itemID))) return positive(rock.itemID);
  return 0;
}

// A paper trip took this much of a field.
function notePaperTrip(extractionID, m3) {
  const id = positive(extractionID);
  if (!id) return;
  paperTaken.set(id, Number(paperTaken.get(id) || 0) + Math.max(0, Number(m3) || 0));
  if (paperTaken.size > 500) paperTaken.delete(paperTaken.keys().next().value);
  stats.fieldTrips += 1;
}

function start() {
  if (timer || !enabled()) return;
  timer = setInterval(() => { if (require("./playerBotOverrideRuntime").isOn()) return; try { pass(); } catch (error) { stats.lastNote = String(error && error.message || error).slice(0, 160); } }, PASS_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  corpHasMoon, deploymentStep, enabled, fieldFor, nearestField, freePoints, isRefinery, nextRock, notePaperTrip, pass, seedSpot, start, stop, tend,
  status: () => ({ enabled: enabled(), ...stats, refineries: refineries().length, bound: refineries().filter(bindingOf).length, fields: liveFields().length }),
  _testing: { deps, stats, paperTaken, spotAround, reset() { refineryCache = { at: 0, rows: [] }; fieldCache = { at: 0, rows: [] }; pulls = null; repo = null; cursor = 0; paperTaken.clear(); noted.clear(); } },
};
