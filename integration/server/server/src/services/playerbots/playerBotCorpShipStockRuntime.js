"use strict";

// Combat ships in stock at a bot corporation's headquarters, so a security
// or piracy pilot without a working ship gets one there instead of a trip to
// a market:
//
//   what      the corporation's own ship style (playerBotFitCatalogRuntime
//             styledRungs): its best fit at tier 3 and at tier 2 (or the
//             nearest tiers it has), hull, modules, drones and charges
//   how many  one ship for every PILOTS_PER_SHIP security and piracy
//             pilots, split between the two fits
//   from      the corporation's industry chain (playerBotIndustryChainRuntime):
//             it builds what it can and buys the rest at its hub, into the
//             corporation hangar at headquarters
//   hauled    what headquarters is short of is hauled in by the
//             corporation's own trade pilots, Jump Freighters first (plain
//             Freighters, with their escort, only when it has no Jump
//             Freighter pilot): from its hangars at other stations, else
//             bought (with corporation money) at the trade hub that stocks
//             most of it, nearest headquarters
//   issued    a pilot rearming at headquarters takes a whole package (the
//             fit it can fly) from any division of the corporation hangar
//             into its own hangar there, then boards and fits it
//
// Player corporations are left alone. EVEJS_PLAYER_BOTS_CORP_STOCK=0 turns it
// off.

const PILOTS_PER_SHIP = 3;
const AMMO_PER_SHIP_MAX = 2_000;
const FLAG_CORP_HANGAR_1 = 115;
const HANGAR_FLAG = 4;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  catalog: lazy("./playerBotFitCatalogRuntime"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  itemStore: lazy("../inventory/itemStore"),
  corpRuntime: lazy("../corporation/corporationRuntimeState"),
  economy: lazy("./playerBotEconomyRuntime"),
  corpWallet: lazy("../corporation/corpWalletState"),
  wallet: lazy("../account/walletState"),
  space: lazy("./playerBotSpaceRuntime"),
  worldData: lazy("../../space/worldData"),
  registry: lazy("../inventory/itemTypeRegistry"),
  characters: lazy("../character/characterState"),
  bots: lazy("./playerBotRuntime"),
  depot: lazy("./playerBotCorpDepositRuntime"),
  corporations: lazy("../corporation/corporationState"),
  operations: lazy("./playerBotOperationRuntime"),
  logger: lazy("../../utils/logger"),
};
const stats = { issued: 0, short: 0, hauls: 0, last: "", lastHaul: "" };
const HAUL_EVERY_MS = 2 * 60 * 60_000; // one stock haul per corporation at a time, at most this often
const HAUL_SPEND_SHARE = 0.3; // of the corporation's master wallet
const HAUL_SPEND_MAX = 5_000_000_000;
const MAX_HAUL_TYPES = 20;
const haulStartedAt = new Map(); // corporationID -> ms
const jfCache = new Map(); // corporationID -> { at, has }

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_CORP_STOCK || "1").trim() !== "0";
}

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function isBotCorporation(corporationID) {
  try { return deps.styles().isBotCorporation(corporationID); } catch (_) { return false; }
}

// The two fits a corporation stocks: its best at tier 3 and at tier 2.
function stockRungs(corporationID) {
  let rungs = [];
  try { rungs = deps.catalog().styledRungs(positive(corporationID), "security") || []; } catch (_) { rungs = []; }
  if (!rungs.length) return [];
  const pick = (tier) => rungs.find((rung) => rung.tier === tier) || rungs.filter((rung) => rung.tier < tier).sort((a, b) => b.tier - a.tier)[0];
  return [...new Set([pick(3), pick(2)].filter(Boolean))];
}

// The parts of one ship of a fit: typeID -> units.
function packageOf(rung) {
  const parts = new Map();
  const add = (typeID, units) => { const id = positive(typeID); if (id && units > 0) parts.set(id, (parts.get(id) || 0) + units); };
  add(rung.hullTypeID, 1);
  for (const typeID of rung.moduleTypeIDs || []) add(typeID, 1);
  for (const typeID of rung.droneTypeIDs || []) add(typeID, 1);
  for (const row of rung.fitCargoPlan || []) add(row.typeID, Math.min(AMMO_PER_SHIP_MAX, positive(row.quantity)));
  return parts;
}

// For the industry chain: what to keep in stock (reason "stock").
function stockTargets(corporationID, members = []) {
  if (!enabled() || !isBotCorporation(corporationID)) return [];
  const fighters = members.filter((bot) => bot && (bot.specialty === "security" || bot.specialty === "piracy")).length;
  if (!fighters) return [];
  const rungs = stockRungs(corporationID);
  if (!rungs.length) return [];
  const perShip = (() => { try { return Number(require("./playerBotConfigurationRuntime").setting("hqShipPilotsPerShip", PILOTS_PER_SHIP)); } catch (_) { return PILOTS_PER_SHIP; } })();
  const ships = Math.max(1, Math.ceil(fighters / Math.max(1, perShip)));
  const totals = new Map();
  rungs.forEach((rung, index) => {
    const count = index === 0 ? Math.ceil(ships / rungs.length) : Math.floor(ships / rungs.length);
    if (!count) return;
    for (const [typeID, units] of packageOf(rung)) totals.set(typeID, (totals.get(typeID) || 0) + units * count);
  });
  return [...totals].map(([typeID, units]) => ({ typeID, units, reason: "stock" }));
}

function officeAt(corporationID, stationID) {
  try {
    const offices = deps.corpRuntime().getCorporationOffices(positive(corporationID)) || [];
    const list = Array.isArray(offices) ? offices : Object.values(offices);
    const office = list.find((entry) => entry && positive(entry.stationID) === positive(stationID) && !entry.impounded);
    return office ? positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID) : 0;
  } catch (_) { return 0; }
}

function corpItems(corporationID, officeID) {
  if (!officeID) return [];
  return deps.itemStore().listContainerItems(null, officeID, null)
    .filter((item) => positive(item.ownerID) === positive(corporationID) &&
      Number(item.flagID) >= FLAG_CORP_HANGAR_1 && Number(item.flagID) <= FLAG_CORP_HANGAR_1 + 6 &&
      !(Number(item.singleton) > 0 && Number(item.categoryID) === 9)); // never blueprints
}

function units(item) {
  return Math.max(1, Number(item && (item.stacksize ?? item.quantity)) || 1);
}

// A pilot at headquarters takes a ship of the corporation's stock: the
// biggest stocked fit it can fly whose hull, modules and drones are all
// there (charges as far as they go). Returns { rung, stationID } or null.
// A pilot issued a ship whose job did not take (live 2026-12-06: 1,201
// issues in ten minutes) is not issued again for ISSUE_RETRY_MS; it gets a
// ship from GM outfitting or a purchase meanwhile.
function issueRetryMs() { try { return 60_000 * Number(require("./playerBotConfigurationRuntime").setting("corpShipReissueMinutes", 20)); } catch (_) { return 20 * 60_000; } }
const lastIssued = new Map(); // characterID -> ms
function issue(bot, role, stationID) {
  if (!enabled() || !bot || !positive(stationID)) return null;
  const pilotID = positive(bot.characterID);
  if (Date.now() - (lastIssued.get(pilotID) || 0) < issueRetryMs()) return null;
  if (lastIssued.size > 20_000) lastIssued.clear();
  const corporationID = positive(bot.corporationID);
  if (!isBotCorporation(corporationID)) return null;
  const officeID = officeAt(corporationID, stationID);
  if (!officeID) return null;
  const items = corpItems(corporationID, officeID);
  if (!items.length) return null;
  const stock = new Map();
  for (const item of items) stock.set(positive(item.typeID), (stock.get(positive(item.typeID)) || 0) + units(item));
  const operations = deps.operations();
  const rungs = stockRungs(corporationID).sort((a, b) => b.tier - a.tier);
  // Issued before but never fitted (the job did not start): fit that one.
  try {
    const own = deps.itemStore().listCharacterItems(positive(bot.characterID), { locationID: positive(stationID), flagID: HANGAR_FLAG }) || [];
    const kept = rungs.find((rung) => own.some((item) => positive(item.typeID) === positive(rung.hullTypeID)) &&
      (typeof operations.canUseRung !== "function" || operations.canUseRung(bot, rung)));
    if (kept) { lastIssued.set(pilotID, Date.now()); return { rung: kept, stationID: positive(stationID) }; }
  } catch (_) { /* take from stock */ }
  for (const rung of rungs) {
    if (typeof operations.canUseRung === "function" && !operations.canUseRung(bot, rung)) continue;
    const parts = packageOf(rung);
    const charges = new Set((rung.fitCargoPlan || []).map((row) => positive(row.typeID)));
    const whole = [...parts].every(([typeID, wanted]) => charges.has(typeID) || (stock.get(typeID) || 0) >= wanted);
    if (!whole) continue;
    const receipt = `playerbot-corp-issue:${positive(bot.characterID)}:${Date.now()}`;
    for (const [typeID, wanted] of parts) {
      let left = Math.min(wanted, stock.get(typeID) || 0);
      for (const item of items.filter((entry) => positive(entry.typeID) === typeID)) {
        if (left <= 0) break;
        const take = Math.min(left, units(item));
        try {
          const moved = deps.itemStore().transferItemToOwnerLocationIdempotent(Number(item.itemID), positive(bot.characterID), positive(stationID), HANGAR_FLAG,
            take < units(item) ? take : null, { receiptKey: `${receipt}:${item.itemID}`, fingerprint: { itemID: Number(item.itemID), characterID: positive(bot.characterID), stationID: positive(stationID) } });
          if (moved && moved.success !== false) left -= take;
        } catch (_) { /* the fit step buys what is still missing */ }
      }
    }
    stats.issued += 1;
    lastIssued.set(pilotID, Date.now());
    stats.last = `${bot.characterName}: ${rung.name}`;
    try { deps.logger().info(`[PlayerBots] ${bot.characterName} was issued ${rung.name} from corporation ${corporationID}'s stock at ${stationID}.`); } catch (_) { /* log only */ }
    return { rung, stationID: positive(stationID) };
  }
  stats.short += 1;
  return null;
}

// ------------------------------------------------------------------ hauling

function readCharacter(characterID) {
  const characters = deps.characters();
  const read = characters.peekCharacterRecord || characters.getCharacterRecord;
  return (typeof read === "function" ? read(positive(characterID)) : null) || {};
}

function hullGroup(characterID) {
  try { return positive((deps.registry().resolveItemByTypeID(positive(readCharacter(characterID).shipTypeID)) || {}).groupID); } catch (_) { return 0; }
}

// Jump Freighters first: a Freighter pilot hauls only when its corporation
// has no trade pilot in a Jump Freighter.
function corpHasJumpFreighter(corporationID) {
  const cached = jfCache.get(corporationID);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.has;
  let has = false;
  try {
    const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
    has = roster.some((bot) => positive(bot.corporationID) === corporationID && bot.specialty === "trade" && hullGroup(bot.characterID) === 902);
  } catch (_) { has = false; }
  jfCache.set(corporationID, { at: Date.now(), has });
  return has;
}

function headquartersOf(corporationID) {
  try {
    const depot = deps.depot().resolveDepot(corporationID);
    if (depot && positive(depot.stationID)) return positive(depot.stationID);
  } catch (_) { /* the corporation record */ }
  try { return positive((deps.corporations().getCorporationRecord(corporationID) || {}).stationID); } catch (_) { return 0; }
}

function stockAt(corporationID, officeID) {
  const stock = new Map();
  for (const item of corpItems(corporationID, officeID)) stock.set(positive(item.typeID), (stock.get(positive(item.typeID)) || 0) + units(item));
  return stock;
}

// What headquarters is short of: typeID -> units.
function shortfall(corporationID, members, officeID) {
  const stock = stockAt(corporationID, officeID);
  const short = new Map();
  for (const target of stockTargets(corporationID, members)) {
    const missing = target.units - (stock.get(target.typeID) || 0);
    if (missing > 0) short.set(target.typeID, missing);
  }
  return short;
}

function jumps(fromStationID, toStationID) {
  try {
    const world = deps.worldData();
    const from = positive((world.getStationByID(fromStationID) || world.getStructureByID(fromStationID) || {}).solarSystemID);
    const to = positive((world.getStationByID(toStationID) || world.getStructureByID(toStationID) || {}).solarSystemID);
    if (!from || !to) return Infinity;
    if (from === to) return 0;
    const route = deps.space().findStargateRoute(from, to);
    return route && route.success ? Math.max(0, route.systemIDs.length - 1) : Infinity;
  } catch (_) { return Infinity; }
}

// The corporation's own goods at another of its offices: the office that
// holds the most of what headquarters lacks.
function pickupPlan(corporationID, short, hqStationID) {
  let offices = [];
  try {
    const list = deps.corpRuntime().getCorporationOffices(corporationID) || [];
    offices = (Array.isArray(list) ? list : Object.values(list)).filter((office) => office && !office.impounded && positive(office.stationID) !== hqStationID);
  } catch (_) { offices = []; }
  let best = null;
  for (const office of offices.slice(0, 20)) {
    const officeID = positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID);
    const items = corpItems(corporationID, officeID).filter((item) => short.has(positive(item.typeID)));
    if (!items.length) continue;
    const covered = items.reduce((total, item) => total + Math.min(units(item), short.get(positive(item.typeID)) || 0), 0);
    if (!best || covered > best.covered) best = { stationID: positive(office.stationID), officeID, items, covered };
  }
  if (!best) return null;
  const take = new Map();
  for (const item of best.items) {
    const typeID = positive(item.typeID);
    const left = (short.get(typeID) || 0) - (take.get(typeID) || 0);
    if (left > 0) take.set(typeID, (take.get(typeID) || 0) + Math.min(left, units(item)));
  }
  return { stationID: best.stationID, items: [...take].slice(0, MAX_HAUL_TYPES).map(([typeID, quantity]) => ({ typeID, quantity, referencePrice: 0 })) };
}

// The trade hub (Jita or a regional hub) that sells most of what
// headquarters lacks; the nearest of those that do about as well.
function purchasePlan(short, hqStationID) {
  const economy = deps.economy();
  const hubs = [...new Set([positive(economy.JITA_BUY_STATION_ID), ...Object.values(economy.REGIONAL_HUB_STATION_IDS || {}).map(positive)].filter(Boolean))];
  const rows = [];
  for (const hubID of hubs) {
    const items = [];
    let value = 0;
    for (const [typeID, quantity] of short) {
      let offers = [];
      try { offers = (economy.listSellOffers(typeID) || []).filter((offer) => positive(offer.stationID) === hubID && Number(offer.quantity) > 0 && Number(offer.price) > 0); } catch (_) { offers = []; }
      if (!offers.length) continue;
      const cheapest = offers.sort((a, b) => Number(a.price) - Number(b.price))[0];
      const available = offers.reduce((total, offer) => total + Number(offer.quantity), 0);
      const take = Math.min(quantity, available);
      items.push({ typeID, quantity: take, referencePrice: Number(cheapest.price) });
      value += take * Number(cheapest.price);
    }
    if (items.length) rows.push({ hubID, items: items.slice(0, MAX_HAUL_TYPES), coverage: items.length / short.size, value });
  }
  if (!rows.length) return null;
  const bestCoverage = Math.max(...rows.map((row) => row.coverage));
  const good = rows.filter((row) => row.coverage >= bestCoverage * 0.8)
    .map((row) => ({ ...row, jumps: jumps(row.hubID, hqStationID) }))
    .sort((a, b) => a.jumps - b.jumps || b.coverage - a.coverage);
  const pick = good[0];
  return pick ? { stationID: pick.hubID, items: pick.items, value: pick.value } : null;
}

// Corporation money for the purchase, paid to the hauler.
function fund(bot, corporationID, amount) {
  const want = Math.ceil(amount);
  if (!(want > 0)) return 0;
  try {
    const balance = Number(deps.corpWallet().getCorporationWalletBalance(corporationID, 1000)) || 0;
    const give = Math.min(want, Math.floor(balance * HAUL_SPEND_SHARE), HAUL_SPEND_MAX);
    if (give < Math.min(want, 1_000_000)) return 0;
    const taken = deps.corpWallet().adjustCorporationWalletDivisionBalance(corporationID, 1000, -give, { description: `Ship stock haul by ${bot.characterName}`.slice(0, 100) });
    if (!taken || taken.success === false) return 0;
    const paid = deps.wallet().adjustCharacterBalance(positive(bot.characterID), give, { description: "Corporation ship stock purchase" });
    if (paid && paid.success === false) {
      try { deps.corpWallet().adjustCorporationWalletDivisionBalance(corporationID, 1000, give, { description: "Ship stock haul refunded" }); } catch (_) { /* booked */ }
      return 0;
    }
    return give;
  } catch (_) { return 0; }
}

// A trade pilot's stock haul for its corporation, as a trade-run plan, or
// null. Jump Freighter pilots always; Freighter pilots when the corporation
// has no Jump Freighter pilot.
function planHaul(bot) {
  if (!enabled() || !bot || bot.specialty !== "trade") return null;
  const corporationID = positive(bot.corporationID);
  if (!isBotCorporation(corporationID)) return null;
  const group = hullGroup(bot.characterID);
  if (group !== 902 && !(group === 513 && !corpHasJumpFreighter(corporationID))) return null;
  if (Date.now() - Number(haulStartedAt.get(corporationID) || 0) < HAUL_EVERY_MS) return null;
  const hqStationID = headquartersOf(corporationID);
  const officeID = hqStationID ? officeAt(corporationID, hqStationID) : 0;
  if (!officeID) return null;
  let members = [];
  try { members = (typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots()).filter((entry) => positive(entry.corporationID) === corporationID); } catch (_) { members = []; }
  const short = shortfall(corporationID, members, officeID);
  if (!short.size) return null;
  haulStartedAt.set(corporationID, Date.now());
  const pickup = pickupPlan(corporationID, short, hqStationID);
  if (pickup) {
    stats.hauls += 1;
    stats.lastHaul = `${bot.characterName}: ${pickup.items.length} kinds from corp hangar ${pickup.stationID} to ${hqStationID}`;
    return { sourceStationID: pickup.stationID, hubStationID: hqStationID, maxSpend: 0, items: pickup.items,
      stock: { corporationID, pickupOfficeStationID: pickup.stationID } };
  }
  const purchase = purchasePlan(short, hqStationID);
  if (!purchase) return null;
  const funded = fund(bot, corporationID, purchase.value * 1.1);
  if (!funded) return null;
  stats.hauls += 1;
  stats.lastHaul = `${bot.characterName}: ${purchase.items.length} kinds bought at ${purchase.stationID} for ${hqStationID}`;
  return { sourceStationID: purchase.stationID, hubStationID: hqStationID, maxSpend: funded, items: purchase.items, stock: { corporationID } };
}

// Trade-run hooks for a stock haul.
// At the source: the corporation's own goods there go into the hauler's
// hangar (a pickup), so the normal load step takes them.
function pickUp(operation, bot) {
  const corporationID = positive(operation.stock && operation.stock.corporationID);
  const stationID = positive(operation.sourceStationID);
  const officeID = officeAt(corporationID, stationID);
  let moved = 0;
  for (const want of operation.items || []) {
    let left = positive(want.quantity) - positive(want.bought);
    for (const item of corpItems(corporationID, officeID).filter((entry) => positive(entry.typeID) === positive(want.typeID))) {
      if (left <= 0) break;
      const take = Math.min(left, units(item));
      try {
        const result = deps.itemStore().transferItemToOwnerLocationIdempotent(Number(item.itemID), positive(bot.characterID), stationID, HANGAR_FLAG,
          take < units(item) ? take : null, { receiptKey: `playerbot-stock-pickup:${operation.operationID}:${item.itemID}`, fingerprint: { itemID: Number(item.itemID), characterID: positive(bot.characterID), stationID } });
        if (result && result.success !== false) { left -= take; want.bought = positive(want.bought) + take; moved += take; }
      } catch (_) { /* next stack */ }
    }
    want.done = true;
  }
  return moved;
}

// At headquarters: everything hauled goes into the corporation hangar
// (Combat division).
function deposit(operation, bot) {
  const corporationID = positive(operation.stock && operation.stock.corporationID);
  const stationID = positive(operation.hubStationID);
  const officeID = officeAt(corporationID, stationID);
  const combatFlag = FLAG_CORP_HANGAR_1 + 4;
  let moved = 0;
  for (const want of operation.items || []) {
    if (!(positive(want.bought) > 0)) continue;
    let stacks = [];
    try { stacks = deps.itemStore().listCharacterItems(positive(bot.characterID), { locationID: stationID, flagID: HANGAR_FLAG }).filter((item) => positive(item.typeID) === positive(want.typeID)); } catch (_) { stacks = []; }
    for (const stack of stacks) {
      try {
        const result = deps.itemStore().transferItemToOwnerLocationIdempotent(Number(stack.itemID), corporationID, officeID || stationID, officeID ? combatFlag : 62,
          null, { receiptKey: `playerbot-stock-deposit:${operation.operationID}:${stack.itemID}`, fingerprint: { itemID: Number(stack.itemID), corporationID, stationID } });
        if (result && result.success !== false) moved += units(stack);
      } catch (_) { /* stays with the hauler */ }
    }
  }
  return moved;
}

// The director's "corp-issue" assignment: board and fit the issued ship.
function start(bot, assignment) {
  const issued = assignment && assignment.issued;
  if (!issued || !issued.rung) return { success: false, message: "Nothing was issued." };
  const role = assignment.role === "piracy" ? "piracy" : "security";
  return deps.operations().startSeededShipUpgrade(bot.characterName, role, { ...issued.rung, name: String(issued.rung.name || "corporation ship") }, issued.stationID);
}

function status() {
  return { enabled: enabled(), ...stats };
}

module.exports = { issue, start, stockTargets, stockRungs, packageOf, planHaul, pickUp, deposit, status, PILOTS_PER_SHIP,
  _testing: { deps, stats, shortfall, pickupPlan, purchasePlan, haulStartedAt, jfCache, lastIssued, reset() { haulStartedAt.clear(); jfCache.clear(); lastIssued.clear(); } } };
