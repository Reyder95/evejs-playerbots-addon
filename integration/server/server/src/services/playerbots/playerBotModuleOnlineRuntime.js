"use strict";

// Fitted modules that are offline in space. A pilot whose guns or mining
// lasers are offline brings them online, as a player would; combat code that
// skipped offline weapons left security pilots fighting with drones only, and
// miners kept firing lasers the server refused (MODULE_NOT_ONLINE).
//
// Onlining in space needs a nearly full capacitor (and an undamaged module
// with its skills, CPU and powergrid), so a refusal is retried a minute later
// and logged at most once per module every half hour with the server's
// reason. A miner whose lasers stay offline goes home, where the next trip's
// fit check brings them online docked; a fighter keeps its drones in the
// fight and is refitted when it docks.

const RETRY_MS = 60_000;
const LOG_EVERY_MS = 30 * 60_000;
const SHIP_CHECK_MS = 15_000;
const MAX_TRACKED = 20_000;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  fitting: lazy("../fitting/liveFittingState"),
  items: lazy("../inventory/itemStore"),
  dogma: () => new (require("../dogma/dogmaService"))(),
  logger: lazy("../../utils/logger"),
};

const tries = new Map(); // itemID -> { at, reason }
const logged = new Map(); // itemID -> ms
const shipChecks = new Map(); // shipID -> ms
let dogmaService = null;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function remember(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_TRACKED) map.delete(map.keys().next().value);
}

function reasonOf(error) {
  const response = error && error.machoErrorResponse;
  const fromResponse = (() => {
    try { return JSON.stringify(response && (response.payload || response)).match(/[A-Z][A-Z_]{5,}|[A-Z][a-zA-Z]{8,}/)?.[0] || ""; } catch (_) { return ""; }
  })();
  return String(error && (error.errorMsg || error.code || fromResponse || error.message) || error || "refused").slice(0, 120);
}

function isOnline(item) {
  try { return deps.fitting().isEffectivelyOnlineModule(item); } catch (_) { return false; }
}

function fresh(item) {
  try { return deps.items().findItemById(positive(item && item.itemID)) || item; } catch (_) { return item; }
}

function typeName(typeID) {
  try {
    const type = require("../inventory/itemTypeRegistry").resolveItemByTypeID(positive(typeID));
    return String(type && type.name || `type ${positive(typeID)}`);
  } catch (_) { return `type ${positive(typeID)}`; }
}

function note(bot, shipID, item, reason, what, now) {
  const id = positive(item && item.itemID);
  if (logged.has(id) && now - Number(logged.get(id)) < LOG_EVERY_MS) return;
  remember(logged, id, now);
  try {
    deps.logger().warn(`[PlayerBots] ${what} offline char=${positive(bot && bot.characterID)} ship=${positive(shipID)} ` +
      `item=${id} (${typeName(item && item.typeID)}): the server refused to bring it online (${reason}).`);
  } catch (_) { /* logging is a bonus */ }
}

// Brings the given fitted modules online where it can. Returns the modules
// that are online now and the ones still offline with the server's reason.
function ensureOnline(bot, session, shipID, modules, options = {}) {
  const what = String(options.what || "Module");
  const now = Number(options.now) || Date.now();
  const online = [];
  const offline = [];
  for (const raw of Array.isArray(modules) ? modules : []) {
    let item = fresh(raw);
    if (isOnline(item)) { online.push(item); continue; }
    const id = positive(item && item.itemID);
    const last = tries.get(id);
    if (!id || !session || (last && now - last.at < RETRY_MS)) {
      offline.push({ item, reason: last ? last.reason : "offline" });
      continue;
    }
    let reason = "";
    try {
      if (!dogmaService) dogmaService = deps.dogma();
      dogmaService.Handle_SetModuleOnline([positive(shipID), id], session);
    } catch (error) { reason = reasonOf(error); }
    item = fresh(item);
    if (isOnline(item)) {
      tries.delete(id);
      online.push(item);
      continue;
    }
    reason ||= "still offline";
    remember(tries, id, { at: now, reason });
    note(bot, shipID, item, reason, what, now);
    offline.push({ item, reason });
  }
  return { online, offline };
}

// Every offline module fitted to the ship, at most every 15 s per ship: the
// combat step calls this before it reads the ship's weapons.
function ensureShipModulesOnline(bot, session, shipID, options = {}) {
  const ship = positive(shipID);
  const now = Number(options.now) || Date.now();
  if (!ship || !bot || (shipChecks.has(ship) && now - Number(shipChecks.get(ship)) < SHIP_CHECK_MS)) return { online: [], offline: [], skipped: true };
  remember(shipChecks, ship, now);
  let modules = [];
  try { modules = deps.fitting().getFittedModuleItems(positive(bot.characterID), ship) || []; } catch (_) { modules = []; }
  const offline = modules.filter((item) => item && !isOnline(item));
  if (!offline.length) return { online: [], offline: [] };
  return ensureOnline(bot, session, ship, offline, { what: options.what || "Combat module", now });
}

module.exports = {
  ensureOnline,
  ensureShipModulesOnline,
  RETRY_MS,
  LOG_EVERY_MS,
  _testing: { deps, tries, logged, shipChecks, reasonOf, reset() { tries.clear(); logged.clear(); shipChecks.clear(); dogmaService = null; } },
};
