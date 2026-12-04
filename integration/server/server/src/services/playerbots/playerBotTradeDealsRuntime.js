"use strict";

// Trade deals: how corporations earn each other's good opinion.
//
// A trade deal joins two corporations (player and bot, bot and bot, or a
// bot corporation proposing to a player one). While it is open each side
// may place orders for goods it needs; the other side's haulers buy them,
// fly them to the buyer's headquarters with an escort from their own
// security pilots, hand them to the buyer corporation and are paid from its
// wallet (the reference price plus MARKUP). Every delivery raises the
// standing between the two (0 to 100).
//
// Deals run themselves unless a side switches automation off: a bot
// corporation orders what its industry plan is short of, and a player
// corporation's side orders from its Industry tab's needs. Bot
// corporations open deals with each other and propose them to player
// corporations on their own.
//
// Standing does things:
//   - a deal (open or proposed) keeps raids and rival wars off the partner;
//   - at ALLY_AT the two are brought into one alliance: a bot corporation
//     applies to its partner's alliance (a bot-led alliance accepts at once,
//     a player-led one gets the application and a mail), and a player
//     corporation is invited to a bot partner's alliance by mail.
//
// Once a day the leaders of every corporation with deals get a mail: deals,
// orders and deliveries, who is hostile and at war, standings, and a
// talking point from the brain when it is on.
//
// EVEJS_PLAYER_BOTS_TRADE_DEALS=0 turns it off.

const TABLE = "playerBots";
const PATH = "/_tradeDeals";
const MAX_DEALS = 3;
const MAX_OPEN_ORDERS = 5; // per side of a deal
const MARKUP = 1.15;
const STANDING_PER_DELIVERY = 2;
const STANDING_PER_ISK = 1 / 50_000_000;
const STANDING_MAX_PER_DELIVERY = 8;
const ALLY_AT = 60;
const ALLY_EVERY_MS = 3 * 24 * 60 * 60_000;
const PROPOSAL_DAYS = 3;
const ASSIGNMENT_MS = 6 * 60 * 60_000;
const PASS_MS = 30 * 60_000;
const BRIEF_HOUR = 8;
const FLAG_CORP_DELIVERIES = 62;
const FLAG_CORP_HANGAR_1 = 115;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  corporations: lazy("../corporation/corporationState"),
  characters: lazy("../character/characterState"),
  grievance: lazy("./playerBotGrievanceRuntime"),
  orders: lazy("./playerBotCorpOrdersRuntime"),
  chains: lazy("./playerBotIndustryChainRuntime"),
  economy: lazy("./playerBotEconomyRuntime"),
  depot: lazy("./playerBotCorpDepositRuntime"),
  itemStore: lazy("../inventory/itemStore"),
  registry: lazy("../inventory/itemTypeRegistry"),
  inventory: lazy("./playerBotInventoryRuntime"),
  corpWallet: lazy("../corporation/corpWalletState"),
  wallet: lazy("../account/walletState"),
  offices: lazy("../corporation/corporationRuntimeState"),
  mail: lazy("./playerBotCorpMailRuntime"),
  bridge: lazy("./playerBotBrainBridge"),
  space: lazy("./playerBotSpaceRuntime"),
  corpRegistry: () => new (require("../corporation/corpRegistryRuntime"))(),
  allianceRegistry: () => new (require("../corporation/allianceRegistryRuntime"))(),
  applications: lazy("../corporation/allianceApplicationState"),
  logger: lazy("../../utils/logger"),
  repo: () => {
    const repo = require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
    repo.ensureTable(TABLE);
    return repo;
  },
  now: () => Date.now(),
  random: Math.random,
};

let state = null;
let repo = null;
let timer = null;
const stats = { opened: 0, proposed: 0, orders: 0, deliveries: 0, allianceMoves: 0, briefs: 0, lastNote: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_TRADE_DEALS || "1").trim() !== "0";
}

function load() {
  if (state) return state;
  state = { deals: {}, nextDealID: 1, nextOrderID: 1, standing: {}, lastBrief: {}, allianceAt: {}, proposedAt: {} };
  try {
    repo ||= deps.repo();
    const result = repo.read(TABLE, PATH);
    if (result && result.success && result.data && typeof result.data === "object") state = { ...state, ...result.data };
  } catch (_) { /* a fresh book */ }
  for (const key of ["deals", "standing", "lastBrief", "allianceAt", "proposedAt"]) if (!state[key] || typeof state[key] !== "object") state[key] = {};
  return state;
}

function save() {
  try { repo ||= deps.repo(); repo.write(TABLE, PATH, state); } catch (_) { /* kept in memory */ }
}

function note(text) {
  stats.lastNote = text;
  try { deps.logger().info(`[PlayerBots] Trade deals: ${text}`); } catch (_) { /* logging is a bonus */ }
}

const pairKey = (a, b) => [positive(a), positive(b)].sort((x, y) => x - y).join(":");

function corporation(corporationID) {
  try { return deps.corporations().getCorporationRecord(positive(corporationID)) || null; } catch (_) { return null; }
}

function corpName(corporationID) {
  const record = corporation(corporationID) || {};
  return String(record.corporationName || `Corporation ${corporationID}`);
}

function isBotCorporation(corporationID) {
  try { return Boolean(deps.orders().managedSpecialty(corporationID)); } catch (_) { return false; }
}

function validCorporation(corporationID) {
  const record = corporation(corporationID);
  return Boolean(record && !record.deleted && record.isNPC !== true && !deps.corporations().isNpcCorporationID(positive(corporationID)));
}

function hostile(a, b) {
  try {
    const grievance = deps.grievance();
    return grievance.atWar(a, b) || grievance.isHostileCorporation(a, b) || grievance.isHostileCorporation(b, a);
  } catch (_) { return false; }
}

function standingOf(a, b) {
  return Math.max(0, Math.min(100, Number(load().standing[pairKey(a, b)]) || 0));
}

function addStanding(a, b, points) {
  const key = pairKey(a, b);
  const data = load();
  data.standing[key] = Math.max(0, Math.min(100, Math.round(((Number(data.standing[key]) || 0) + Number(points || 0)) * 10) / 10));
  return data.standing[key];
}

function dealsOf(corporationID, statuses = ["active", "proposed"]) {
  const id = positive(corporationID);
  return Object.values(load().deals).filter((deal) => statuses.includes(deal.status) && (deal.a === id || deal.b === id));
}

function dealBetween(a, b, statuses = ["active", "proposed"]) {
  const key = pairKey(a, b);
  return Object.values(load().deals).find((deal) => statuses.includes(deal.status) && pairKey(deal.a, deal.b) === key) || null;
}

// Raids and rival wars leave these alone: an open or proposed deal.
function isPartner(a, b) {
  if (!enabled() || !positive(a) || !positive(b) || positive(a) === positive(b)) return false;
  return Boolean(dealBetween(a, b));
}

const otherSide = (deal, corporationID) => (deal.a === positive(corporationID) ? deal.b : deal.a);

// Open a deal from one corporation to another. A bot corporation accepts at
// once unless it holds a grudge; a player corporation gets a proposal.
function open(fromCorporationID, toCorporationID, options = {}) {
  if (!enabled()) return { success: false, message: "Trade deals are switched off on this server." };
  const a = positive(fromCorporationID);
  const b = positive(toCorporationID);
  if (!a || !b || a === b) return { success: false, message: "Choose two different corporations." };
  if (!validCorporation(a) || !validCorporation(b)) return { success: false, message: "Trade deals are between player or bot corporations, not NPC ones." };
  const existing = dealBetween(a, b);
  if (existing) return { success: false, message: existing.status === "active" ? "These two already have a trade deal." : "A proposal between these two is already waiting for an answer." };
  if (hostile(a, b)) return { success: false, message: `${corpName(b)} and ${corpName(a)} are hostile or at war; settle that on the Reputation page first.` };
  if (dealsOf(a, ["active"]).length >= MAX_DEALS) return { success: false, message: `${corpName(a)} already has ${MAX_DEALS} trade deals.` };
  if (dealsOf(b, ["active"]).length >= MAX_DEALS) return { success: false, message: `${corpName(b)} already has ${MAX_DEALS} trade deals.` };
  const data = load();
  const accepts = isBotCorporation(b);
  const deal = {
    id: data.nextDealID, a, b, status: accepts ? "active" : "proposed", proposedBy: a, by: String(options.by || "dashboard"),
    openedAt: deps.now(), auto: { [a]: true, [b]: true }, orders: [], deliveries: 0, value: 0,
  };
  data.nextDealID += 1;
  data.deals[String(deal.id)] = deal;
  save();
  if (accepts) {
    stats.opened += 1;
    note(`${corpName(a)} and ${corpName(b)} opened a trade deal.`);
    notifyOpened(deal);
    return { success: true, deal, message: `Trade deal opened with ${corpName(b)}. Both sides can now place orders; their haulers deliver to your headquarters with an escort. Raids between you stop.` };
  }
  stats.proposed += 1;
  note(`${corpName(a)} proposed a trade deal to ${corpName(b)}.`);
  notifyProposal(deal);
  return { success: true, deal, message: `Proposal sent to ${corpName(b)}. Its leaders accept or decline it on the Reputation page (or by mail notice); it lapses after ${PROPOSAL_DAYS} days.` };
}

function findDeal(dealID) {
  return load().deals[String(positive(dealID))] || null;
}

function answer(dealID, corporationID, accept) {
  const deal = findDeal(dealID);
  const id = positive(corporationID);
  if (!deal || deal.status !== "proposed") return { success: false, message: "No such proposal is waiting." };
  if (id !== deal.b) return { success: false, message: "Only the corporation that was asked can answer." };
  if (accept && (dealsOf(deal.a, ["active"]).length >= MAX_DEALS || dealsOf(deal.b, ["active"]).length >= MAX_DEALS)) return { success: false, message: `One side already has ${MAX_DEALS} trade deals.` };
  deal.status = accept ? "active" : "declined";
  deal.answeredAt = deps.now();
  if (accept) { deal.openedAt = deps.now(); stats.opened += 1; notifyOpened(deal); }
  save();
  return { success: true, deal, message: accept ? `Trade deal with ${corpName(deal.a)} is open.` : `Proposal from ${corpName(deal.a)} declined.` };
}

function end(dealID, corporationID) {
  const deal = findDeal(dealID);
  const id = positive(corporationID);
  if (!deal || !["active", "proposed"].includes(deal.status) || (deal.a !== id && deal.b !== id)) return { success: false, message: "This corporation has no such deal." };
  deal.status = "ended";
  deal.endedAt = deps.now();
  deal.endedBy = id;
  for (const order of deal.orders) if (["open", "assigned"].includes(order.status)) order.status = "cancelled";
  save();
  return { success: true, message: `Trade deal with ${corpName(otherSide(deal, id))} ended. Standing is kept; open orders were cancelled.` };
}

function setAuto(dealID, corporationID, on) {
  const deal = findDeal(dealID);
  const id = positive(corporationID);
  if (!deal || (deal.a !== id && deal.b !== id)) return { success: false, message: "This corporation has no such deal." };
  deal.auto[id] = on !== false;
  save();
  return { success: true, message: deal.auto[id] ? "This side's orders are placed automatically from what it needs." : "Automation off for this side: it orders only what is placed by hand." };
}

function resolveType(item) {
  const registry = deps.registry();
  const asNumber = positive(item);
  if (asNumber) { const type = registry.resolveItemByTypeID(asNumber); return type && type.name ? { typeID: asNumber, name: String(type.name), volume: Number(type.volume) || 1 } : null; }
  try {
    const found = registry.resolveItemByName(String(item || "").trim());
    const match = found && found.success && found.match;
    return match ? { typeID: positive(match.typeID), name: String(match.name), volume: Number(match.volume) || 1 } : null;
  } catch (_) { return null; }
}

function referencePrice(typeID) {
  try { return Number(deps.economy().getJitaReferencePrice(positive(typeID))) || 0; } catch (_) { return 0; }
}

function openOrdersOf(deal, buyerCorporationID) {
  return deal.orders.filter((order) => ["open", "assigned"].includes(order.status) && order.buyer === positive(buyerCorporationID));
}

// The buyer side orders goods from the other side of the deal.
function placeOrder(dealID, buyerCorporationID, item, quantity, options = {}) {
  const deal = findDeal(dealID);
  const buyer = positive(buyerCorporationID);
  if (!deal || deal.status !== "active" || (deal.a !== buyer && deal.b !== buyer)) return { success: false, message: "This corporation has no open deal with that number." };
  const type = resolveType(item);
  if (!type) return { success: false, message: "Choose an item that exists (by name or type ID)." };
  const units = Math.trunc(Number(quantity) || 0);
  if (units < 1 || units > 100_000_000) return { success: false, message: "Order at least 1 unit." };
  const reference = referencePrice(type.typeID);
  if (!(reference > 0)) return { success: false, message: `${type.name} is not sold on the market the haulers buy from, so it cannot be ordered.` };
  if (openOrdersOf(deal, buyer).length >= MAX_OPEN_ORDERS) return { success: false, message: `This side already has ${MAX_OPEN_ORDERS} orders open in this deal.` };
  const data = load();
  const order = {
    id: data.nextOrderID, buyer, seller: otherSide(deal, buyer), typeID: type.typeID, name: type.name, quantity: units, delivered: 0,
    unitPrice: Math.round(reference * MARKUP * 100) / 100, status: "open", by: String(options.by || "dashboard"), placedAt: deps.now(),
  };
  data.nextOrderID += 1;
  deal.orders.push(order);
  if (deal.orders.length > 60) deal.orders = deal.orders.filter((entry) => ["open", "assigned"].includes(entry.status)).concat(deal.orders.filter((entry) => !["open", "assigned"].includes(entry.status)).slice(-20));
  stats.orders += 1;
  save();
  return { success: true, order, message: `Ordered ${units.toLocaleString("en-US")} ${type.name} from ${corpName(order.seller)} at ${deps.mail().isk(order.unitPrice)} each. Their haulers deliver to the headquarters of ${corpName(buyer)}.` };
}

function cancelOrder(dealID, corporationID, orderID) {
  const deal = findDeal(dealID);
  const order = deal && deal.orders.find((entry) => entry.id === positive(orderID));
  if (!order || order.buyer !== positive(corporationID) || !["open", "assigned"].includes(order.status)) return { success: false, message: "No such open order of this corporation." };
  order.status = "cancelled";
  save();
  return { success: true, message: "Order cancelled. Goods already on their way are still delivered and paid for." };
}

function headquartersStation(corporationID) {
  try {
    const depot = deps.depot().resolveDepot(positive(corporationID));
    if (depot && positive(depot.stationID)) return positive(depot.stationID);
  } catch (_) { /* fall back to the corporation record */ }
  return positive((corporation(corporationID) || {}).stationID);
}

// A delivery run for a hauler of the selling side, as a trade-run plan, or
// null when no order waits for its corporation.
function planDelivery(bot, options = {}) {
  if (!enabled() || !bot) return null;
  const seller = positive(bot.corporationID);
  const now = deps.now();
  for (const deal of dealsOf(seller, ["active"])) {
    for (const order of deal.orders) {
      if (order.seller !== seller) continue;
      const stale = order.status === "assigned" && now - Number(order.assignedAt || 0) > ASSIGNMENT_MS;
      if (order.status !== "open" && !stale) continue;
      const hubStationID = headquartersStation(order.buyer);
      if (!hubStationID) continue;
      const reference = referencePrice(order.typeID);
      if (!(reference > 0)) continue;
      const need = order.quantity - order.delivered;
      const budget = Math.max(0, Number(options.balance) || 0) * 0.8;
      if (need < 1 || budget < reference) continue;
      let sourceStationID = 0;
      try { sourceStationID = positive(deps.economy().findBestJitaSeedStation([{ typeID: order.typeID, quantity: need }])) || positive(deps.economy().JITA_BUY_STATION_ID); } catch (_) { sourceStationID = 0; }
      if (!sourceStationID) continue;
      order.status = "assigned";
      order.assignedTo = positive(bot.characterID);
      order.assignedAt = now;
      save();
      return {
        hubStationID, sourceStationID, maxSpend: Math.round(Math.min(budget, need * reference * 1.2) * 100) / 100,
        items: [{ typeID: order.typeID, quantity: need, referencePrice: reference }],
        deal: { dealID: deal.id, orderID: order.id, buyer: order.buyer, seller },
      };
    }
  }
  return null;
}

function releaseOrder(dealRef) {
  const deal = dealRef && findDeal(dealRef.dealID);
  const order = deal && deal.orders.find((entry) => entry.id === positive(dealRef.orderID));
  if (order && order.status === "assigned") { order.status = "open"; order.assignedTo = 0; save(); }
}

// Where the buyer corporation takes goods at a station: its office hangar
// there, or Corporation Deliveries.
function receivingBay(buyerCorporationID, stationID) {
  try {
    const offices = deps.offices().getCorporationOffices(positive(buyerCorporationID)) || [];
    const office = offices.find((entry) => positive(entry && entry.stationID) === positive(stationID));
    const locationID = office && (positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID));
    if (locationID) return { locationID, flagID: FLAG_CORP_HANGAR_1, label: "corporation hangar", fallback: { locationID: positive(stationID), flagID: FLAG_CORP_DELIVERIES, label: "Corporation Deliveries" } };
  } catch (_) { /* deliveries */ }
  return { locationID: positive(stationID), flagID: FLAG_CORP_DELIVERIES, label: "Corporation Deliveries", fallback: null };
}

// The last stage of a deal's trade run: hand the goods to the buyer, get
// paid, raise the standing. Called by playerBotTradeRunRuntime.
async function deliver(operation, bot, kit) {
  const ref = operation.deal || {};
  const deal = findDeal(ref.dealID);
  const order = deal && deal.orders.find((entry) => entry.id === positive(ref.orderID));
  const inventory = deps.inventory();
  const itemStore = deps.itemStore();
  const stationID = positive(operation.hubStationID);
  if (!deal || !order) return kit.finish(operation, "Trade deal delivery: the order no longer exists; the goods stay with the hauler.");
  const buyer = positive(order.buyer);
  const bay = receivingBay(buyer, stationID);
  let units = 0;
  for (const stack of inventory.listHangar(bot, stationID, order.typeID)) {
    let target = bay;
    let result = null;
    for (let attempt = 0; attempt < 2 && target; attempt += 1) {
      result = itemStore.transferItemToOwnerLocationIdempotent(Number(stack.itemID), buyer, target.locationID, target.flagID, null, {
        receiptKey: `playerbot-trade-deal:${operation.operationID}:${stack.itemID}`,
        fingerprint: { itemID: Number(stack.itemID), corporationID: buyer, locationID: target.locationID, flagID: target.flagID },
      });
      if (result && result.success) break;
      target = attempt === 0 ? target.fallback : null;
    }
    if (result && result.success) units += inventory.unitsOf(stack);
  }
  if (units < 1) { releaseOrder(ref); return kit.finish(operation, "Trade deal delivery: nothing could be handed over; the order is open again."); }
  const due = Math.round(units * Number(order.unitPrice) * 100) / 100;
  let paid = 0;
  try {
    const available = Number(deps.corpWallet().getCorporationWalletBalance(buyer, 1000)) || 0;
    paid = Math.round(Math.min(available, due) * 100) / 100;
    if (paid >= 1) {
      await deps.corpWallet().adjustCorporationWalletDivisionBalance(buyer, 1000, -paid, { description: `Trade deal: ${units} ${order.name} from ${corpName(order.seller)}`.slice(0, 100) });
      await deps.wallet().adjustCharacterBalanceAsync(positive(bot.characterID), paid, { description: `Trade deal delivery to ${corpName(buyer)}`.slice(0, 100) },
        { source: "playerbot-trade-deal", idempotencyKey: `trade-deal:${operation.operationID}` });
    }
  } catch (_) { /* delivered; payment could not be booked */ }
  order.delivered += units;
  order.assignedTo = 0;
  order.status = order.delivered >= order.quantity ? "delivered" : "open";
  order.lastDeliveryAt = deps.now();
  deal.deliveries = Number(deal.deliveries || 0) + 1;
  deal.value = Math.round((Number(deal.value || 0) + paid) * 100) / 100;
  // An unpaid delivery earns little; a paid one earns by its size.
  const gain = paid >= due * 0.99 ? Math.min(STANDING_MAX_PER_DELIVERY, STANDING_PER_DELIVERY + paid * STANDING_PER_ISK) : 0.5;
  const standing = addStanding(deal.a, deal.b, gain);
  stats.deliveries += 1;
  save();
  try {
    const mail = deps.mail();
    mail.sendToLeaders(buyer, `Trade deal delivery from ${corpName(order.seller)}`, [
      { heading: "Delivered", lines: [
        `${units.toLocaleString("en-US")} x ${mail.typeLink(order.typeID)} from ${mail.corporationLink(order.seller)}`,
        `Handed over at ${mail.stationLink(stationID)} (${bay.label}) by ${mail.characterLink(bot.characterID)}.`,
        `Charged to the corporation wallet: <b>${mail.isk(paid)}</b>${paid < due * 0.99 ? ` of ${mail.isk(due)} due (the wallet was short)` : ""}.`,
        `Order: ${order.delivered.toLocaleString("en-US")} of ${order.quantity.toLocaleString("en-US")} delivered.`,
      ] },
      { heading: "Standing", lines: [`${mail.corporationLink(deal.a)} and ${mail.corporationLink(deal.b)}: <b>${standing}</b> of 100.`] },
    ], { senderID: positive(bot.characterID) });
  } catch (_) { /* mail is a bonus */ }
  try { allianceStep(deal); } catch (_) { /* next pass */ }
  return kit.finish(operation, `Trade deal delivery done: ${units} ${order.name} handed to ${corpName(buyer)} at ${stationID}; paid ${paid.toFixed(2)} ISK of ${due.toFixed(2)}; standing ${standing}.`);
}

// ---------------------------------------------------------------- alliance

function allianceOf(corporationID) {
  return positive((corporation(corporationID) || {}).allianceID);
}

function allianceInfo(allianceID) {
  try {
    const record = typeof deps.corporations().getAllianceRecord === "function" ? deps.corporations().getAllianceRecord(positive(allianceID)) : null;
    return record ? { name: String(record.allianceName || record.name || `Alliance ${allianceID}`), executor: positive(record.executorCorporationID || record.executorCorpID) } : { name: `Alliance ${allianceID}`, executor: 0 };
  } catch (_) { return { name: `Alliance ${allianceID}`, executor: 0 }; }
}

function botOf(characterID) {
  try { return deps.bots().getBotByCharacterID(positive(characterID)) || null; } catch (_) { return null; }
}

// At ALLY_AT the two corporations are brought into one alliance.
function allianceStep(deal) {
  if (standingOf(deal.a, deal.b) < ALLY_AT) return null;
  const key = pairKey(deal.a, deal.b);
  const data = load();
  const now = deps.now();
  const allianceA = allianceOf(deal.a);
  const allianceB = allianceOf(deal.b);
  if (allianceA && allianceA === allianceB) return null;
  if (now - Number(data.allianceAt[key] || 0) < ALLY_EVERY_MS) return null;
  data.allianceAt[key] = now;
  save();
  const mail = deps.mail();
  if (allianceA && allianceB) return null; // both sworn elsewhere
  if (!allianceA && !allianceB) {
    // Nobody has an alliance: a player side is asked to found one.
    for (const [mine, theirs] of [[deal.a, deal.b], [deal.b, deal.a]]) {
      if (isBotCorporation(mine)) continue;
      mail.sendToLeaders(mine, `${corpName(theirs)} would join an alliance with you`, [
        { heading: "An offer", lines: [
          `Our standing with ${mail.corporationLink(mine)} has reached ${standingOf(deal.a, deal.b)} of 100.`,
          `Found an alliance and ${mail.corporationLink(theirs)} will apply to join it at once.`,
        ] },
      ], { senderID: mail.senderFor(theirs) });
      stats.allianceMoves += 1;
    }
    return "offered";
  }
  const allianceID = allianceA || allianceB;
  const member = allianceA ? deal.a : deal.b;
  const joiner = allianceA ? deal.b : deal.a;
  const info = allianceInfo(allianceID);
  if (isBotCorporation(joiner)) {
    // The bot corporation applies to its partner's alliance.
    const ceo = botOf((corporation(joiner) || {}).ceoID);
    if (!ceo) return null;
    try {
      if (!deps.applications().getAllianceApplication(allianceID, joiner)) {
        deps.corpRegistry().Handle_ApplyToJoinAlliance([allianceID, `${corpName(joiner)} asks to join its trade partner's alliance.`], deps.space().getActorSession(ceo));
      }
      const executorCeo = botOf((corporation(info.executor) || {}).ceoID);
      if (executorCeo) {
        // A bot-led alliance accepts at once.
        deps.allianceRegistry().Handle_UpdateApplication([joiner, "Accepted: a trusted trade partner.", 2], deps.space().getActorSession(executorCeo));
      } else {
        mail.sendToLeaders(info.executor || member, `${corpName(joiner)} has applied to join ${info.name}`, [
          { heading: "Alliance application", lines: [
            `${mail.corporationLink(joiner)} and ${mail.corporationLink(member)} have reached a standing of ${standingOf(deal.a, deal.b)} of 100 through their trade deal.`,
            `It has applied to join ${mail.allianceLink(allianceID, info.name)}. Accept it in the alliance's Applications tab.`,
          ] },
        ], { senderID: positive(ceo.characterID) });
      }
      stats.allianceMoves += 1;
      note(`${corpName(joiner)} applied to join ${info.name}.`);
      return "applied";
    } catch (error) { note(`alliance application of ${joiner} failed: ${String(error && error.message || error).slice(0, 120)}`); return null; }
  }
  // A player corporation is invited to a bot partner's alliance.
  mail.sendToLeaders(joiner, `You are invited to join ${info.name}`, [
    { heading: "An invitation", lines: [
      `Our standing with ${mail.corporationLink(joiner)} has reached ${standingOf(deal.a, deal.b)} of 100.`,
      `${mail.corporationLink(member)} invites you to apply to ${mail.allianceLink(allianceID, info.name)}; the application will be accepted.`,
    ] },
  ], { senderID: mail.senderFor(member) });
  stats.allianceMoves += 1;
  return "invited";
}

// Applications from trusted partners to bot-led alliances are accepted.
function acceptPartnerApplications() {
  for (const deal of Object.values(load().deals)) {
    if (deal.status !== "active" || standingOf(deal.a, deal.b) < ALLY_AT) continue;
    for (const [member, joiner] of [[deal.a, deal.b], [deal.b, deal.a]]) {
      const allianceID = allianceOf(member);
      if (!allianceID || allianceOf(joiner)) continue;
      try {
        const application = deps.applications().getAllianceApplication(allianceID, joiner);
        if (!application || Number(application.state) !== 1) continue;
        const executorCeo = botOf((corporation(allianceInfo(allianceID).executor) || {}).ceoID);
        if (executorCeo) deps.allianceRegistry().Handle_UpdateApplication([joiner, "Accepted: a trusted trade partner.", 2], deps.space().getActorSession(executorCeo));
      } catch (_) { /* next pass */ }
    }
  }
}

// ------------------------------------------------------------------- mail

function notifyOpened(deal) {
  const mail = deps.mail();
  for (const [mine, theirs] of [[deal.a, deal.b], [deal.b, deal.a]]) {
    try {
      mail.sendToLeaders(mine, `Trade deal opened with ${corpName(theirs)}`, [
        { heading: "Trade deal", lines: [
          `${mail.corporationLink(mine)} and ${mail.corporationLink(theirs)} now trade with each other.`,
          "Each side orders what it needs; the other side's haulers bring it to the buyer's headquarters and are paid from the buyer's corporation wallet.",
          "Haulers fly with an escort from their own security pilots, and raids between the two corporations stop while the deal stands.",
        ] },
        { heading: "Running it", lines: ["Orders are placed automatically from what each side needs. Place your own, or switch automation off, on the dashboard's Reputation page."] },
      ], { senderID: mail.senderFor(theirs) });
    } catch (_) { /* mail is a bonus */ }
  }
}

function notifyProposal(deal) {
  const mail = deps.mail();
  try {
    mail.sendToLeaders(deal.b, `${corpName(deal.a)} proposes a trade deal`, [
      { heading: "A proposal", lines: [
        `${mail.corporationLink(deal.a)} proposes a trade deal with ${mail.corporationLink(deal.b)}.`,
        "Both sides could order goods from each other, delivered to headquarters by escorted haulers and paid from the buyer's wallet. Every delivery raises the standing between you, and raids between you stop.",
        `Accept or decline it on the dashboard's Reputation page. The proposal lapses in ${PROPOSAL_DAYS} days.`,
      ] },
    ], { senderID: mail.senderFor(deal.a) });
  } catch (_) { /* mail is a bonus */ }
}

function securityLines(corporationID, mail) {
  const lines = [];
  try {
    const overview = deps.grievance().getOverview();
    for (const row of overview.grievances || []) {
      if (positive(row.victim.corporationID) !== corporationID && positive(row.aggressor.corporationID) !== corporationID) continue;
      if (!row.hostile && !row.atWar) continue;
      const other = positive(row.victim.corporationID) === corporationID ? row.aggressor.corporationID : row.victim.corporationID;
      lines.push(`${mail.corporationLink(other)}: ${row.atWar ? "<b>at war</b>" : "hostile"}, ${row.incidentsToday} incident(s) today, ${row.total} in all.`);
      if (lines.length >= 8) break;
    }
  } catch (_) { /* nothing to report */ }
  return lines.length ? lines : ["No corporation is hostile to you and no war is open."];
}

// The daily mail to a corporation's leaders.
async function brief(corporationID) {
  const id = positive(corporationID);
  const mail = deps.mail();
  if (!mail.humanLeaders(id).length) return null;
  const mine = dealsOf(id);
  const dealLines = [];
  for (const deal of mine) {
    const other = otherSide(deal, id);
    if (deal.status === "proposed") { dealLines.push(`${mail.corporationLink(other)}: ${deal.b === id ? "has proposed a deal; answer it on the Reputation page" : "has not answered your proposal yet"}.`); continue; }
    dealLines.push(`${mail.corporationLink(other)}: standing <b>${standingOf(deal.a, deal.b)}</b> of 100, ${deal.deliveries || 0} deliver${deal.deliveries === 1 ? "y" : "ies"}, ${mail.isk(deal.value || 0)} traded.`);
    for (const order of deal.orders.filter((entry) => ["open", "assigned"].includes(entry.status)).slice(0, 6)) {
      dealLines.push(`&nbsp;&nbsp;${order.buyer === id ? "We ordered" : "They ordered"} ${order.quantity.toLocaleString("en-US")} x ${mail.typeLink(order.typeID)}: ${order.delivered.toLocaleString("en-US")} delivered${order.status === "assigned" ? ", a hauler is on the way" : ""}.`);
    }
  }
  const standings = Object.entries(load().standing).filter(([key, value]) => key.split(":").map(Number).includes(id) && Number(value) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 8)
    .map(([key, value]) => `${mail.corporationLink(key.split(":").map(Number).find((other) => other !== id))}: ${value} of 100${Number(value) >= ALLY_AT ? " (alliance partner)" : ""}`);
  const sections = [
    { heading: "Trade deals", lines: dealLines.length ? dealLines : ["No trade deal is open. Open one on the dashboard's Reputation page, or tell a pilot of the corporation you want to trade with."] },
    { heading: "Security", lines: securityLines(id, mail) },
    { heading: "Standing with other corporations", lines: standings.length ? standings : ["No standing earned yet: it rises with every delivery under a trade deal."] },
  ];
  // A talking point from the brain, in the corporation's own voice.
  let speakerID = mail.senderFor(id);
  try {
    const speaker = botOf(speakerID);
    if (speaker && positive(speaker.corporationID) === id) {
      const line = await deps.bridge().requestLine(speaker, "briefing", {
        corpName: corpName(id), events: [dealLines[0], securityLines(id, mail)[0]].filter(Boolean).map((text) => mail.plain(String(text).replace(/<[^>]+>/g, ""))).join(" ").slice(0, 300),
      });
      if (line) sections.push({ heading: "From the bridge", lines: [mail.plain(line)] });
    }
  } catch (_) { /* the brain is optional */ }
  const result = mail.sendToLeaders(id, `${corpName(id)}: daily report`, sections, { senderID: speakerID });
  if (result && result.success) stats.briefs += 1;
  return result;
}

// ------------------------------------------------------------- automation

function needsOf(corporationID) {
  try {
    const view = deps.chains().brainView(positive(corporationID));
    return ((view && view.needs) || []).filter((row) => positive(row.typeID) && Number(row.units) > 0);
  } catch (_) { return []; }
}

function autoOrders(deal) {
  let placed = 0;
  for (const buyer of [deal.a, deal.b]) {
    if (deal.auto[buyer] === false || openOrdersOf(deal, buyer).length >= 2) continue;
    const ordered = new Set(deal.orders.filter((order) => ["open", "assigned"].includes(order.status)).map((order) => order.typeID));
    const need = needsOf(buyer).find((row) => !ordered.has(positive(row.typeID)) && referencePrice(row.typeID) > 0);
    if (!need) continue;
    // What its wallet could pay for, at most.
    let balance = 0;
    try { balance = Number(deps.corpWallet().getCorporationWalletBalance(buyer, 1000)) || 0; } catch (_) { balance = 0; }
    const price = referencePrice(need.typeID) * MARKUP;
    const units = Math.min(Math.trunc(Number(need.units)), Math.floor(balance * 0.2 / price));
    if (units < 1) continue;
    if (placeOrder(deal.id, buyer, need.typeID, units, { by: "auto" }).success) placed += 1;
  }
  return placed;
}

function botCorporationIDs() {
  const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
  return [...new Set(roster.map((bot) => positive(bot.corporationID)).filter(Boolean))].filter(isBotCorporation);
}

function playerCorporationIDs() {
  const out = new Set();
  try {
    for (const session of require("../chat/sessionRegistry").getSessions()) {
      if (!session || session._playerBotActor === true) continue;
      const corporationID = positive(session.corporationID || session.corpid);
      if (corporationID && validCorporation(corporationID) && !isBotCorporation(corporationID)) out.add(corporationID);
    }
  } catch (_) { /* nobody online */ }
  for (const deal of Object.values(load().deals)) for (const id of [deal.a, deal.b]) if (!isBotCorporation(id) && validCorporation(id)) out.add(id);
  return [...out];
}

async function pass(now = deps.now()) {
  if (!enabled()) return { skipped: true };
  const data = load();
  let changed = false;
  // Proposals lapse.
  for (const deal of Object.values(data.deals)) {
    if (deal.status === "proposed" && now - Number(deal.openedAt) > PROPOSAL_DAYS * 86_400_000) { deal.status = "lapsed"; changed = true; }
  }
  // A couple of bot corporations look for a partner each pass.
  const bots = botCorporationIDs();
  const seekers = bots.filter((id) => dealsOf(id).length < 2).sort(() => deps.random() - 0.5).slice(0, 2);
  const players = playerCorporationIDs();
  for (const seeker of seekers) {
    // A player corporation first, at most one proposal a day to each.
    const day = new Date(now).toISOString().slice(0, 10);
    const player = players.find((id) => !dealBetween(seeker, id) && !hostile(seeker, id) && dealsOf(id, ["active"]).length < MAX_DEALS && data.proposedAt[String(id)] !== day);
    if (player && deps.random() < 0.5) {
      const result = open(seeker, player, { by: "bot" });
      if (result.success) { data.proposedAt[String(player)] = day; changed = true; continue; }
    }
    const partner = bots.filter((id) => id !== seeker && !dealBetween(seeker, id) && !hostile(seeker, id) && dealsOf(id, ["active"]).length < MAX_DEALS)
      .sort(() => deps.random() - 0.5)[0];
    if (partner && open(seeker, partner, { by: "bot" }).success) changed = true;
  }
  let placed = 0;
  for (const deal of Object.values(data.deals)) {
    if (deal.status !== "active") continue;
    try { placed += autoOrders(deal); } catch (_) { /* next pass */ }
    try { if (allianceStep(deal)) changed = true; } catch (_) { /* next pass */ }
  }
  try { acceptPartnerApplications(); } catch (_) { /* next pass */ }
  // The daily mail, from BRIEF_HOUR.
  if (new Date(now).getHours() >= BRIEF_HOUR) {
    const day = new Date(now).toISOString().slice(0, 10);
    for (const corporationID of new Set([...players, ...bots.filter((id) => dealsOf(id).length)])) {
      if (data.lastBrief[String(corporationID)] === day) continue;
      data.lastBrief[String(corporationID)] = day;
      changed = true;
      try { await brief(corporationID); } catch (_) { /* tomorrow */ }
    }
  }
  if (changed || placed) save();
  return { deals: Object.values(data.deals).filter((deal) => deal.status === "active").length, placed };
}

// A player tells a pilot of a bot corporation they want to trade.
function openFromChat(bot, playerCharacterID) {
  const player = deps.characters().getCharacterRecord(positive(playerCharacterID)) || {};
  const playerCorporation = positive(player.corporationID);
  const botCorporation = positive(bot && bot.corporationID);
  if (!playerCorporation || !validCorporation(playerCorporation)) return { success: false, message: "You need to be in a player corporation to open a trade deal." };
  return open(playerCorporation, botCorporation, { by: "chat" });
}

function describeDeal(deal, corporationID = 0) {
  const view = (id) => ({ corporationID: id, name: corpName(id), bot: isBotCorporation(id), auto: deal.auto[id] !== false });
  return {
    id: deal.id, status: deal.status, a: view(deal.a), b: view(deal.b), proposedBy: deal.proposedBy, openedAt: deal.openedAt,
    standing: standingOf(deal.a, deal.b), deliveries: deal.deliveries || 0, value: deal.value || 0,
    ...(corporationID ? { partner: view(otherSide(deal, corporationID)) } : {}),
    orders: deal.orders.slice(-20).map((order) => ({ id: order.id, buyer: order.buyer, seller: order.seller, typeID: order.typeID, name: order.name, quantity: order.quantity, delivered: order.delivered, unitPrice: order.unitPrice, status: order.status, by: order.by })),
  };
}

// For one corporation (the Corporations and Reputation pages).
function describe(corporationID) {
  const id = positive(corporationID);
  return {
    enabled: enabled(), maxDeals: MAX_DEALS, allyAt: ALLY_AT,
    deals: dealsOf(id).map((deal) => describeDeal(deal, id)),
    standings: Object.entries(load().standing).filter(([key, value]) => key.split(":").map(Number).includes(id) && Number(value) > 0)
      .map(([key, value]) => { const other = key.split(":").map(Number).find((entry) => entry !== id); return { corporationID: other, name: corpName(other), standing: Number(value) }; })
      .sort((a, b) => b.standing - a.standing).slice(0, 20),
  };
}

// Everything, for the Reputation page.
function overview() {
  const data = load();
  return {
    enabled: enabled(), maxDeals: MAX_DEALS, allyAt: ALLY_AT, markup: MARKUP,
    deals: Object.values(data.deals).filter((deal) => ["active", "proposed"].includes(deal.status)).slice(-200).map((deal) => describeDeal(deal)),
    standings: Object.entries(data.standing).filter(([, value]) => Number(value) > 0).map(([key, value]) => {
      const [a, b] = key.split(":").map(Number);
      return { a: { corporationID: a, name: corpName(a) }, b: { corporationID: b, name: corpName(b) }, standing: Number(value) };
    }).sort((x, y) => y.standing - x.standing).slice(0, 100),
    stats: { ...stats },
  };
}

function start() {
  if (timer || !enabled()) return;
  timer = setInterval(() => { if (require("./playerBotOverrideRuntime").isOn()) return; pass().catch((error) => { stats.lastNote = String(error && error.message || error).slice(0, 160); }); }, PASS_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  ALLY_AT, answer, brief, cancelOrder, deliver, describe, end, isPartner, open,
  partnersOf: (corporationID) => (enabled() ? dealsOf(corporationID, ["active"]).map((deal) => otherSide(deal, corporationID)) : []), openFromChat, overview, pass, placeOrder, planDelivery, releaseOrder, setAuto, standingOf, start, stop,
  status: () => ({ enabled: enabled(), ...stats, deals: Object.values(load().deals).filter((deal) => deal.status === "active").length }),
  _testing: { deps, stats, addStanding, allianceStep, autoOrders, reset() { state = null; repo = null; }, state: () => load() },
};
