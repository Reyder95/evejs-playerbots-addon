"use strict";

// Corporation markets, phase 1 (Luna, 2026-12-07; project doc
// corp-markets-decisions): a bot corporation far from a trade hub (its
// headquarters station in low or null-sec, or more than HUB_JUMPS jumps from
// its empire's hub) gets a market at that NPC station. One of its trade
// pilots flies home, takes the one-time stock (GM assistance) and lists it:
// the corporation's own ladder hulls, modules, drones and ammo, and the
// minerals its builders use, at the hub price plus a markup for distance.
// Pilots of the corporation then buy upgrades and industry materials at home
// before flying to a hub.
//
// Bounded work: the eligibility of a corporation is worked out once an hour,
// one market pilot per corporation at a time, at most LIST_PER_STEP orders a
// step. Switch: EVEJS_PLAYER_BOTS_CORP_MARKETS=0.

const lazy = (path) => () => require(path);
const deps = {
  corporations: lazy("../corporation/corporationState"),
  world: lazy("../../space/worldData"),
  economy: lazy("./playerBotEconomyRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  outfit: lazy("./playerBotGmOutfitRuntime"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  home: lazy("./playerBotHomeBaseRuntime"),
  itemStore: lazy("../inventory/itemStore"),
  registry: lazy("../inventory/itemTypeRegistry"),
  trade: lazy("./playerBotTradeRuntime"),
  inventory: lazy("./playerBotInventoryRuntime"),
  repo: lazy("../../gameStore/tableRepository"),
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
};

const TABLE = "playerBots";
const ROW = "/_corpMarkets";
const HUB_JUMPS = 8;
const ELIGIBLE_CACHE_MS = 60 * 60_000;
const KEEPER_MS = 3 * 60 * 60_000;
const LIST_PER_STEP = 20;
const MAX_TYPES = 160;
const RUNGS_PER_ROLE = 4;
const ROLES = Object.freeze(["mining", "security", "piracy", "trade", "exploration", "sovereignty", "logistics", "salvage"]);
// Minerals for the corporation's builders, and how many units to stock.
const MINERALS = Object.freeze([[34, 400_000], [35, 150_000], [36, 40_000], [37, 10_000], [38, 3_000], [39, 1_200], [40, 500], [11399, 100]]);

const positive = (value) => { const n = Math.trunc(Number(value)); return Number.isSafeInteger(n) && n > 0 ? n : 0; };
let state = null;
let repository = null;
const eligibleCache = new Map();
const keepers = new Map(); // corporationID -> { characterID, until }

function enabled() {
  return String((typeof process !== "undefined" && process.env && process.env.EVEJS_PLAYER_BOTS_CORP_MARKETS) || "1").trim() !== "0";
}
function repo() {
  repository ||= deps.repo().createTableRepository("service:playerbots", { strict: true });
  return repository;
}
function load() {
  if (state) return state;
  try { const read = repo().read(TABLE, ROW); state = read && read.success ? read.data : null; } catch (_) { state = null; }
  if (!state || typeof state !== "object") state = { corps: {} };
  state.corps ||= {};
  return state;
}
function save() {
  try { repo().write(TABLE, ROW, load()); } catch (_) { /* in memory */ }
}

// The corporation's headquarters NPC station and how far it is from a hub:
// { stationID, systemID, jumps } or null when it is not far off.
function marketFor(corporationID) {
  const corp = positive(corporationID);
  if (!corp || !enabled()) return null;
  const cached = eligibleCache.get(corp);
  if (cached && deps.now() - cached.at < ELIGIBLE_CACHE_MS) return cached.value;
  let value = null;
  try {
    if (deps.styles().isBotCorporation(corp)) {
      const record = deps.corporations().getCorporationRecord(corp) || {};
      const stationID = positive(record.stationID);
      const station = stationID && stationID < 1_000_000_000 ? deps.world().getStationByID(stationID) : null;
      const systemID = positive(station && station.solarSystemID);
      if (systemID) {
        const system = deps.world().getSolarSystemByID(systemID) || {};
        const hubs = Object.values(deps.economy().REGIONAL_HUB_STATION_IDS || {})
          .map((id) => positive((deps.world().getStationByID(id) || {}).solarSystemID)).filter(Boolean);
        const jumps = Math.min(...hubs.map((hub) => deps.home().jumpsBetween(systemID, hub)), Infinity);
        if (Number(system.security) < 0.45 || jumps > HUB_JUMPS) value = { stationID, systemID, jumps: Number.isFinite(jumps) ? jumps : 99 };
      }
    }
  } catch (_) { value = null; }
  if (eligibleCache.size > 5_000) eligibleCache.clear();
  eligibleCache.set(corp, { at: deps.now(), value });
  return value;
}

// The home market station a pilot should buy at first, or 0.
function stationFor(bot) {
  const market = marketFor(bot && bot.corporationID);
  const entry = market ? load().corps[String(positive(bot.corporationID))] : null;
  return entry && entry.listedAt ? market.stationID : 0;
}

// Whether the home market has the whole package (typeID/quantity needs).
function stocks(bot, needs) {
  const stationID = stationFor(bot);
  if (!stationID || !Array.isArray(needs) || !needs.length) return 0;
  try {
    const candidates = deps.economy().findSellStationsForPackage(needs) || [];
    return candidates.some((candidate) => positive(candidate.stationID) === stationID && candidate.complete) ? stationID : 0;
  } catch (_) { return 0; }
}

// What the market stocks: the corporation's ladders (the first rungs of each
// role, what most pilots fly), then minerals. [[typeID, quantity]]
function stockList(corporationID) {
  const counts = new Map();
  const operations = deps.operations();
  for (const role of ROLES) {
    let rungs = [];
    try { rungs = operations.roleLadder(role, { corporationID: positive(corporationID) }) || []; } catch (_) { rungs = []; }
    for (const rung of rungs.slice(0, RUNGS_PER_ROLE)) {
      for (const need of operations.getUpgradePackageNeeds(rung) || []) {
        const typeID = positive(need.typeID);
        if (!typeID) continue;
        const isHull = typeID === positive(rung.hullTypeID);
        counts.set(typeID, Math.max(counts.get(typeID) || 0, isHull ? 3 : Math.max(4, positive(need.quantity) * 3)));
      }
    }
  }
  for (const [typeID, quantity] of MINERALS) counts.set(typeID, quantity);
  return [...counts].slice(0, MAX_TYPES);
}

// Hub price plus 5% and half a percent a jump, up to 15%.
function askPrice(typeID, jumps) {
  let price = 0;
  try { price = Number(deps.outfit().priceOf(typeID)) || 0; } catch (_) { price = 0; }
  if (!(price > 0)) return 0;
  const markup = Math.min(0.15, 0.05 + 0.005 * Math.max(0, Number(jumps) || 0));
  return Math.max(0.01, Math.round(price * (1 + markup) * 100) / 100);
}

function keeperOf(corporationID) {
  const entry = keepers.get(positive(corporationID));
  if (!entry || entry.until <= deps.now()) { keepers.delete(positive(corporationID)); return 0; }
  return entry.characterID;
}

// A trade pilot of a far-off corporation whose market is not stocked yet
// sets it up. { kind: "corp-market", stationID } or null.
function planFor(bot) {
  if (!bot || !enabled()) return null;
  const corp = positive(bot.corporationID);
  const market = marketFor(corp);
  if (!market) return null;
  if (load().corps[String(corp)] && load().corps[String(corp)].seededAt) return null;
  const keeper = keeperOf(corp);
  if (keeper && keeper !== positive(bot.characterID)) return null;
  keepers.set(corp, { characterID: positive(bot.characterID), until: deps.now() + KEEPER_MS });
  return { kind: "corp-market", stationID: market.stationID };
}

// Stages: to-home, seed, list. kit: travelToStation, record, save, block, finish.
async function advance(operation, bot, kit) {
  const corp = positive(operation.corporationID || bot.corporationID);
  const market = marketFor(corp);
  const done = (text) => { keepers.delete(corp); return kit.finish(operation, text); };
  if (!market) return done("The corporation's home is close to a trade hub; it needs no market of its own.");
  keepers.set(corp, { characterID: positive(bot.characterID), until: deps.now() + KEEPER_MS });
  const stationID = market.stationID;
  const all = load();
  const entry = all.corps[String(corp)] ||= { stationID };
  if (operation.stage === "to-home") {
    const step = await kit.travelToStation(operation, bot, stationID);
    if (step) return step;
    operation.stage = entry.seededAt ? "list" : "seed";
    kit.save(operation);
    return { delayMs: 2_000 };
  }
  if (operation.stage === "seed") {
    if (!entry.seededAt) {
      const stock = stockList(corp);
      const itemStore = deps.itemStore();
      const flag = Number(itemStore.ITEM_FLAGS && itemStore.ITEM_FLAGS.HANGAR) || 4;
      let granted = 0;
      for (const [typeID, quantity] of stock) {
        try {
          const result = itemStore.grantItemsToOwnerLocation(positive(bot.characterID), stationID, flag, [{ itemType: typeID, quantity }]);
          if (result && result.success !== false) granted += 1;
        } catch (_) { /* that item is left out */ }
      }
      entry.seededAt = deps.now();
      entry.keeperID = positive(bot.characterID);
      entry.types = stock.map(([typeID]) => typeID);
      save();
      kit.record(operation, `Stocked the corporation market at ${stationID} with ${granted} kind(s) of goods (one-time stock).`);
    }
    operation.stage = "list";
    operation.listed = 0;
    kit.save(operation);
    return { delayMs: 2_000 };
  }
  if (operation.stage === "list") {
    const types = new Set((entry.types || []).map(positive));
    let stacks = [];
    try { stacks = deps.inventory().listHangar(bot, stationID).filter((stack) => types.has(positive(stack.typeID))); } catch (_) { stacks = []; }
    const trade = deps.trade();
    let listed = 0;
    for (const stack of stacks.slice(0, LIST_PER_STEP)) {
      const price = askPrice(stack.typeID, market.jumps);
      if (!price) continue;
      try {
        const result = await trade.listSellOrder(bot.characterName, positive(stack.itemID), 0, price);
        if (result && result.success) listed += 1;
      } catch (_) { /* tried again next step */ }
    }
    operation.listed = (Number(operation.listed) || 0) + listed;
    if (listed && stacks.length > LIST_PER_STEP) { kit.save(operation); return { delayMs: 5_000 }; }
    entry.listedAt = deps.now();
    entry.orders = (Number(entry.orders) || 0) + operation.listed;
    save();
    return done(`The corporation market at ${stationID} is open: ${operation.listed} sell order(s) at the hub price plus ${Math.round(Math.min(15, 5 + 0.5 * market.jumps))}%.`);
  }
  return done("Corporation market work finished.");
}

function summary() {
  const all = load();
  return Object.entries(all.corps).map(([corporationID, entry]) => ({ corporationID: Number(corporationID), ...entry, types: (entry.types || []).length }));
}

module.exports = { enabled, marketFor, stationFor, stocks, planFor, advance, summary, _testing: { deps, stockList, askPrice, reset() { state = null; repository = null; eligibleCache.clear(); keepers.clear(); } } };
