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
  corpWallet: lazy("../corporation/corpWalletState"),
  wallet: lazy("../account/walletState"),
  corpEconomy: lazy("./playerBotCorpEconomyRuntime"),
  corpRuntime: lazy("../corporation/corporationRuntimeState"),
  industry: lazy("./playerBotIndustryChainRuntime"),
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
// Phase 2: restock runs every RESTOCK_MS, a type restocked when under a third
// of its stock; buy orders for ore and ice at 95% of the hub price, funded by
// the corporation (at most BID_SHARE of its wallet per run).
const RESTOCK_MS = 6 * 60 * 60_000;
const RESTOCK_TYPES = 15;
const BID_SHARE = 0.05;
const CORP_RESERVE = 0.2;
const ORE_BIDS = Object.freeze([[1230, 400_000], [1228, 300_000], [1224, 150_000], [18, 150_000], [1227, 100_000], [20, 80_000], [1226, 50_000],
  [1231, 40_000], [21, 40_000], [1229, 30_000], [1232, 30_000], [19, 20_000], [1225, 20_000], [1223, 20_000], [22, 20_000], [11396, 5_000],
  [16262, 3_000], [16264, 3_000], [16265, 3_000], [16263, 3_000],
  // Planetary goods (tier 1), so planetary pilots can sell at home too.
  [3645, 20_000], [3683, 20_000], [2393, 20_000], [2396, 20_000], [2395, 20_000], [2399, 20_000], [2400, 20_000], [2398, 20_000],
  [2401, 20_000], [2390, 20_000], [2397, 20_000], [2392, 20_000], [2389, 20_000], [9828, 20_000], [3779, 20_000]]);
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
        if (Number(system.security) < 0.45 || jumps > HUB_JUMPS) {
          // Phase 4: its own structure with an online market hub, when it
          // has one, is the market.
          const structureID = marketStructureOf(corp);
          value = { stationID: structureID || stationID, systemID, jumps: Number.isFinite(jumps) ? jumps : 99, structure: Boolean(structureID) };
        }
      }
    }
  } catch (_) { value = null; }
  if (eligibleCache.size > 5_000) eligibleCache.clear();
  eligibleCache.set(corp, { at: deps.now(), value });
  return value;
}

// The corporation's own structure with an online market service, or 0.
function marketStructureOf(corporationID) {
  try {
    const structureState = require("../structure/structureState");
    const constants = require("../structure/structureConstants");
    const owned = structureState.listOwnedStructures(corporationID, { refresh: false }) || [];
    const market = owned.find((structure) => structure && !structure.destroyedAt && !structure.unanchoring &&
      Number(structure.serviceStates && structure.serviceStates[constants.STRUCTURE_SERVICE_ID.MARKET]) === Number(constants.STRUCTURE_SERVICE_STATE.ONLINE));
    return positive(market && (market.structureID || market.itemID));
  } catch (_) { return 0; }
}

// The home market station a pilot should buy at first, or 0.
function stationFor(bot) {
  const market = marketFor(bot && bot.corporationID);
  const entry = market ? load().corps[String(positive(bot.corporationID))] : null;
  if (entry && entry.listedAt && positive(entry.stationID) === market.stationID) return market.stationID;
  return allianceMarketFor(bot);
}

// Alliance markets (phase 4): a pilot whose corporation has no open market
// uses the nearest open market of its alliance within ALLIANCE_JUMPS.
const ALLIANCE_JUMPS = 10;
function allianceMarketFor(bot) {
  try {
    const corp = positive(bot && bot.corporationID);
    const corps = deps.corporations();
    const allianceID = positive((corps.getCorporationRecord(corp) || {}).allianceID);
    if (!allianceID) return 0;
    const home = positive((corps.getCorporationRecord(corp) || {}).stationID);
    const homeSystem = positive((deps.world().getStationByID(home) || {}).solarSystemID);
    let best = 0;
    let bestJumps = ALLIANCE_JUMPS + 1;
    for (const memberID of corps.getAllianceCorporationIDs(allianceID) || []) {
      const entry = load().corps[String(positive(memberID))];
      if (!entry || !entry.listedAt || positive(memberID) === corp) continue;
      const market = marketFor(memberID);
      if (!market || positive(entry.stationID) !== market.stationID) continue;
      const jumps = homeSystem ? deps.home().jumpsBetween(homeSystem, market.systemID) : Infinity;
      if (jumps < bestJumps) { best = market.stationID; bestJumps = jumps; }
    }
    return best;
  } catch (_) { return 0; }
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
  const entry = load().corps[String(corp)];
  // Opened already: a restock run (phase 2) when it is due, or at once when
  // the market moved to the corporation's market structure (phase 4).
  const restock = Boolean(entry && entry.seededAt);
  const moved = restock && positive(entry.stationID) !== market.stationID;
  if (restock && !moved && (!entry.listedAt || deps.now() - Math.max(Number(entry.restockAt) || 0, Number(entry.listedAt) || 0) < RESTOCK_MS)) return null;
  const keeper = keeperOf(corp);
  if (keeper && keeper !== positive(bot.characterID)) return null;
  keepers.set(corp, { characterID: positive(bot.characterID), until: deps.now() + KEEPER_MS });
  return { kind: "corp-market", stationID: market.stationID, restock };
}

// What is left on the home market's shelves, per type.
function onShelf(stationID, typeID) {
  try {
    return (deps.economy().listSellOffers(typeID) || []).filter((offer) => positive(offer.stationID) === stationID)
      .reduce((total, offer) => total + (Number(offer.quantity) || 0), 0);
  } catch (_) { return 0; }
}

// The corporation pays the market pilot (the payment is the pilot's debt,
// repaid from its sales like any corp-funded purchase).
async function fundFromCorporation(bot, amount, reason) {
  const corp = positive(bot.corporationID);
  const id = positive(bot.characterID);
  if (!corp || !(amount >= 1)) return 0;
  try {
    const corpWallet = deps.corpWallet();
    const balance = Number(corpWallet.getCorporationWalletBalance(corp, 1000)) || 0;
    const take = Math.round(Math.min(amount, Math.max(0, balance * (1 - CORP_RESERVE))) * 100) / 100;
    if (!(take >= 1)) return 0;
    const key = `${corp}:${id}:${deps.now()}`;
    const debit = typeof corpWallet.adjustCorporationWalletDivisionBalanceAsync === "function"
      ? await corpWallet.adjustCorporationWalletDivisionBalanceAsync(corp, 1000, -take, { description: reason.slice(0, 100) },
        { source: "playerbot-corp-market", idempotencyKey: `playerbots.corp-market-corp:${key}` })
      : corpWallet.adjustCorporationWalletDivisionBalance(corp, 1000, -take, { description: reason.slice(0, 100) });
    if (!debit || debit.success === false) return 0;
    const wallet = deps.wallet();
    const credit = typeof wallet.adjustCharacterBalanceAsync === "function"
      ? await wallet.adjustCharacterBalanceAsync(id, take, { description: reason.slice(0, 100) },
        { source: "playerbot-corp-market", idempotencyKey: `playerbots.corp-market:${key}` })
      : wallet.adjustCharacterBalance(id, take, { description: reason.slice(0, 100) });
    if (!credit || credit.success === false) return 0;
    try { deps.corpEconomy().addPilotDebt(corp, id, take, reason); } catch (_) { /* tracking */ }
    return take;
  } catch (_) { return 0; }
}

// Stacks of the wanted types in the corporation's office at the market
// station move to the market pilot's hangar; needs are reduced in place.
function takeFromOffice(corporationID, stationID, bot, needs) {
  let taken = 0;
  try {
    const offices = deps.corpRuntime().getCorporationOffices(corporationID) || [];
    const list = Array.isArray(offices) ? offices : Object.values(offices);
    const itemStore = deps.itemStore();
    const flag = Number(itemStore.ITEM_FLAGS && itemStore.ITEM_FLAGS.HANGAR) || 4;
    for (const office of list) {
      if (positive(office.stationID) !== stationID) continue;
      const location = positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID);
      if (!location) continue;
      for (const stack of itemStore.listContainerItems(corporationID, location, null) || []) {
        const need = needs.find((row) => row.typeID === positive(stack.typeID) && row.quantity > 0);
        if (!need) continue;
        const moved = itemStore.transferItemToOwnerLocationIdempotent(positive(stack.itemID), positive(bot.characterID), stationID, flag, null, {
          receiptKey: `playerbot-corp-market:${positive(stack.itemID)}:${positive(bot.characterID)}`,
          fingerprint: { itemID: positive(stack.itemID), characterID: positive(bot.characterID), locationID: stationID, flagID: flag },
        });
        if (!moved || moved.success === false) continue;
        need.quantity -= Math.max(1, Number(stack.stacksize ?? stack.quantity) || 1);
        taken += 1;
      }
    }
  } catch (_) { /* bought instead */ }
  return taken;
}

// Ships and modules still short go on the corporation's build queue, once a
// day per type, at most BUILDS_PER_RUN a run.
const BUILDS_PER_RUN = 5;
function queueBuilds(corporationID, entry, needs) {
  entry.queued ||= {};
  let queued = 0;
  for (const need of needs) {
    if (queued >= BUILDS_PER_RUN) break;
    const last = Number(entry.queued[String(need.typeID)]) || 0;
    if (need.quantity <= 0 || (last && deps.now() - last < 24 * 60 * 60_000)) continue;
    let category = 0;
    try { category = Number((deps.registry().resolveItemByTypeID(need.typeID) || {}).categoryID) || 0; } catch (_) { category = 0; }
    if (![6, 7, 8, 18].includes(category)) continue;
    try {
      const result = deps.industry().queueAdd(corporationID, String(need.typeID), need.quantity, { setBy: "market", why: "Corporation market stock" });
      if (result && result.success) { entry.queued[String(need.typeID)] = deps.now(); queued += 1; }
    } catch (_) { /* bought instead */ }
  }
  return queued;
}

function hubPrice(typeID) {
  try { return Number(deps.outfit().priceOf(typeID)) || 0; } catch (_) { return 0; }
}

// The home market's buy orders take this pilot's goods: its station, or 0.
function buysAt(bot, typeIDs = []) {
  const stationID = stationFor(bot);
  if (!stationID) return 0;
  const entry = load().corps[String(positive(bot.corporationID))] || {};
  const bids = entry.bids || {};
  return (Array.isArray(typeIDs) ? typeIDs : []).some((typeID) => bids[String(positive(typeID))]) ? stationID : 0;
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
  if (positive(entry.stationID) !== stationID) {
    // The market moved (to the corporation's market structure): the old
    // shelves stay as they are; the restock fills the new ones.
    entry.stationID = stationID;
    entry.bids = {};
    entry.movedAt = deps.now();
    save();
    require("./playerBotFeatureLog").note("corp-market", "moved", `corporation ${corp} to ${stationID}`);
  }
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
      require("./playerBotFeatureLog").note("corp-market", "seeded", `corporation ${corp} at ${stationID}: ${granted} kind(s)`);
    }
    operation.stage = "list";
    operation.listed = 0;
    kit.save(operation);
    return { delayMs: 2_000 };
  }
  // Phase 2, a restock run: what is short, bought at the pilot's hub with
  // the corporation's money, flown home and listed.
  if (operation.stage === "check") {
    const short = [];
    let volume = 0;
    let cost = 0;
    let free = Infinity;
    try { free = Number(kit.inventory.getCargoBayFree(bot)); } catch (_) { free = Infinity; }
    if (!(free > 0)) free = Infinity;
    const stock = new Map(stockList(corp));
    for (const typeID of (entry.types || []).map(positive)) {
      if (short.length >= RESTOCK_TYPES) break;
      const target = stock.get(typeID) || 0;
      if (!target || MINERALS.some(([id]) => id === typeID)) continue;
      const left = onShelf(stationID, typeID);
      if (left >= target / 3) continue;
      const quantity = target - left;
      let unit = 0;
      try { unit = Number(kit.inventory.getUnitVolume({ typeID })) || 0; } catch (_) { unit = 0; }
      if (volume + unit * quantity > free) continue;
      volume += unit * quantity;
      cost += hubPrice(typeID) * quantity;
      short.push({ typeID, quantity });
    }
    // The corporation's own stock first: what its builders made, in its
    // office at the market station, goes on the shelves; what is still
    // short is put on the builders' queue, then bought at the hub.
    const fromOffice = takeFromOffice(corp, stationID, bot, short);
    if (fromOffice) kit.record(operation, `Took ${fromOffice} stack(s) from the corporation hangar for the market.`);
    if (fromOffice) require("./playerBotFeatureLog").note("corp-market", "office-stock", `corporation ${corp}: ${fromOffice} stack(s)`);
    const builds = queueBuilds(corp, entry, short);
    if (builds) require("./playerBotFeatureLog").note("corp-market", "builds-queued", `corporation ${corp}: ${builds} item(s)`);
    for (let index = short.length - 1; index >= 0; index -= 1) if (short[index].quantity <= 0) short.splice(index, 1);
    cost = short.reduce((total, need) => total + hubPrice(need.typeID) * need.quantity, 0);
    operation.restockList = short;
    if (!short.length) { operation.stage = fromOffice ? "home" : "bids"; kit.save(operation); return { delayMs: 2_000 }; }
    const funded = await fundFromCorporation(bot, cost * 1.1, "Corporation market restock");
    if (!(funded > 0)) { operation.stage = "bids"; kit.record(operation, "The corporation cannot pay for a restock right now."); kit.save(operation); return { delayMs: 2_000 }; }
    operation.spent = Number(operation.spent) || 0;
    operation.maxSpend = operation.spent + funded;
    operation.hubStationID = positive(deps.economy().getHubStationIDForBot(bot));
    operation.stage = "to-hub";
    kit.record(operation, `Restocking ${short.length} kind(s) of goods for the corporation market (the corporation put in ${Math.round(funded).toLocaleString("en-US")} ISK).`);
    require("./playerBotFeatureLog").note("corp-market", "restock", `corporation ${corp}: ${short.length} kind(s), ${Math.round(funded)} ISK`);
    kit.save(operation);
    return { delayMs: 2_000 };
  }
  if (operation.stage === "to-hub") {
    const step = await kit.travelToStation(operation, bot, positive(operation.hubStationID));
    if (step) return step;
    operation.stage = "buy";
    kit.save(operation);
    return { delayMs: 2_000 };
  }
  if (operation.stage === "buy") {
    const next = (operation.restockList || []).shift();
    if (next) {
      try {
        const bought = await kit.buyMarketUnits(operation, bot, next.typeID, next.quantity, positive(operation.hubStationID));
        if (bought && bought.bought > 0) {
          for (const stack of kit.inventory.listHangar(bot, positive(operation.hubStationID), next.typeID)) kit.inventory.loadToCargo(bot, stack.itemID);
        }
      } catch (_) { /* that item is skipped this run */ }
      kit.save(operation);
      return { delayMs: 3_000 };
    }
    operation.stage = "home";
    kit.save(operation);
    return { delayMs: 2_000 };
  }
  if (operation.stage === "home") {
    const step = await kit.travelToStation(operation, bot, stationID);
    if (step) return step;
    try { kit.inventory.unloadCargo(bot); } catch (_) { /* listed from the hangar */ }
    operation.stage = "list";
    operation.listed = 0;
    operation.afterList = "bids";
    kit.save(operation);
    return { delayMs: 2_000 };
  }
  if (operation.stage === "bids") {
    const step = await kit.travelToStation(operation, bot, stationID);
    if (step) return step;
    entry.bids ||= {};
    const wanted = ORE_BIDS.filter(([typeID]) => !entry.bids[String(typeID)]).slice(0, 10);
    let budget = 0;
    try { budget = (Number(deps.corpWallet().getCorporationWalletBalance(corp, 1000)) || 0) * BID_SHARE; } catch (_) { budget = 0; }
    const plan = [];
    let total = 0;
    for (const [typeID, quantity] of wanted) {
      const price = Math.round(hubPrice(typeID) * 0.95 * 100) / 100;
      if (!(price > 0)) continue;
      const units = Math.min(quantity, Math.floor((budget - total) / price));
      if (units < 100) continue;
      plan.push({ typeID, units, price });
      total += units * price;
    }
    const funded = plan.length ? await fundFromCorporation(bot, total, "Corporation market buy orders") : 0;
    let placed = 0;
    let left = funded;
    {
      // As many orders as the money covers (the corporation may pay less
      // than asked when it keeps its reserve).
      for (const bid of plan) {
        if (bid.units * bid.price > left) bid.units = Math.floor(left / bid.price);
        if (bid.units < 100) continue;
        left -= bid.units * bid.price;
        try {
          const result = await deps.trade().placeBuyOrder(bot.characterName, bid.typeID, bid.units, bid.price, 30);
          if (result && result.success) { entry.bids[String(bid.typeID)] = deps.now(); placed += 1; }
        } catch (_) { /* placed next run */ }
      }
    }
    entry.restockAt = deps.now();
    save();
    require("./playerBotFeatureLog").note("corp-market", "open", `corporation ${corp} at ${stationID}: ${operation.listed || 0} sell order(s), ${placed} buy order(s)`);
    return done(`Corporation market at ${stationID}: ${operation.listed || 0} sell order(s) listed${placed ? `, ${placed} buy order(s) for ore and ice` : ""}.`);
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
    if (operation.afterList === "bids" || !entry.bids) {
      operation.stage = "bids";
      operation.afterList = "done-bids";
      kit.save(operation);
      return { delayMs: 2_000 };
    }
    return done(`The corporation market at ${stationID} is open: ${operation.listed} sell order(s) at the hub price plus ${Math.round(Math.min(15, 5 + 0.5 * market.jumps))}%.`);
  }
  return done("Corporation market work finished.");
}

function summary() {
  const all = load();
  return Object.entries(all.corps).map(([corporationID, entry]) => ({ corporationID: Number(corporationID), ...entry, types: (entry.types || []).length }));
}

module.exports = { enabled, marketFor, stationFor, stocks, buysAt, planFor, advance, summary, _testing: { deps, stockList, askPrice, reset() { state = null; repository = null; eligibleCache.clear(); keepers.clear(); } } };
