"use strict";

// Convoys: hauling as public courier contracts (Luna, 2026-12-06). The goal
// is trackable, gank-able freighter and jump freighter runs players can hunt
// for real loot.
//
//   - Bot-run corporations post PUBLIC courier contracts for their hauling;
//     their own (and their alliance's) bot haulers in freighters take them
//     (playerBotAllianceLogisticsRuntime). Players can read the board.
//   - Routes: finished goods from the engineering complex to headquarters
//     (sold there on arrival), the headquarters industry stock to the
//     complex, and stockpile hauls even when nothing is short.
//   - Real cargo; a lost freighter drops by the game's rules.
//   - Escort scaled to the cargo value (playerBotFleetCommandRuntime).
//   - A few convoys per region at a time.
//   - Players learn of them from the contract board, leaks (a mail-style
//     news item or a word in Local now and then), departure sightings, and
//     the Territory Map's trade routes (playerBotMapApiRuntime).

const TABLE = "playerBots";
const ROW = "/convoys";
const TICK_MS = 5 * 60_000;
// Settings > Freight.
function freightSetting(key, fallback) {
  try { return require("./playerBotConfigurationRuntime").setting(key, fallback); } catch (_) { return fallback; }
}
function maxPerRegion() { return Math.max(0, Number(freightSetting("convoysPerRegion", 3))); }
const MIN_VALUE_ISK = 25_000_000;
const MAX_ITEMS = 40;
const MAX_VOLUME_M3 = 300_000;
const leakChance = () => Number(freightSetting("convoyLeakPercent", 35)) / 100;
const FLAG_HANGAR = 4;
const FLAG_CORP_HANGAR_1 = 115;
const INDUSTRY_DIVISION = 3;
const DONE = new Set([2, 3, 4]); // finished
const LOST = new Set([5, 6, 7, 8]); // cancelled, rejected, failed, deleted

function lazy(path) {
  let value = null;
  return () => value || (value = require(path));
}

const deps = {
  repo: lazy("../../gameStore/tableRepository"),
  bots: lazy("./playerBotRuntime"),
  corporations: lazy("../corporation/corporationState"),
  corpRuntime: lazy("../corporation/corporationRuntimeState"),
  itemStore: lazy("../inventory/itemStore"),
  contracts: lazy("../contracts/contractRuntimeState"),
  engineering: lazy("./playerBotEngineeringRuntime"),
  chain: lazy("./playerBotIndustryChainRuntime"),
  hangars: lazy("./playerBotCorpHangarRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  inventory: lazy("./playerBotInventoryRuntime"),
  economy: lazy("./playerBotEconomyRuntime"),
  trade: lazy("./playerBotTradeRuntime"),
  story: lazy("./playerBotStoryRuntime"),
  world: lazy("../../space/worldData"),
  characters: lazy("../character/characterState"),
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
  random: () => Math.random(),
};

let repository = null;
let state = null;
let lastTickAt = 0;
const stats = { posted: 0, delivered: 0, lost: 0, leaks: 0, sold: 0 };

function positive(value) {
  const number = Math.trunc(Number(value));
  return Number.isFinite(number) && number > 0 ? number : 0;
}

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
  state = data && typeof data === "object" ? { convoys: data.convoys || {} } : { convoys: {} };
  return state;
}

function save() {
  try { repo().write(TABLE, ROW, load()); } catch (_) { /* in memory */ }
}

function place(locationID) {
  const world = deps.world();
  const row = (world.getStationByID && world.getStationByID(locationID)) || (world.getStructureByID && world.getStructureByID(locationID)) || null;
  const systemID = positive(row && (row.solarSystemID || row.systemID));
  const system = systemID && world.getSolarSystemByID ? world.getSolarSystemByID(systemID) : null;
  return {
    systemID,
    regionID: positive((row && row.regionID) || (system && system.regionID)),
    name: String((row && (row.stationName || row.itemName || row.name)) || `#${locationID}`),
    systemName: String((system && (system.solarSystemName || system.name)) || `system ${systemID}`),
  };
}

function priceOf(typeID) {
  try { return Number(deps.economy().getJitaReferencePrice(typeID)) || 0; } catch (_) { return 0; }
}

function officeOf(corporationID, locationID) {
  try {
    const office = deps.hangars().officeAt(corporationID, locationID);
    return office ? positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID) : 0;
  } catch (_) { return 0; }
}

function headquarters(corporationID) {
  try { return deps.engineering().headquartersStationID(corporationID); } catch (_) { return 0; }
}

function isBotRun(corporationID) {
  try { return deps.hangars()._isBotRun(corporationID); } catch (_) { return false; }
}

function corpName(corporationID) {
  const record = deps.corporations().getCorporationRecord(corporationID) || {};
  return String(record.corporationName || record.tickerName || `corporation ${corporationID}`);
}

// ---------------------------------------------------------------- board

function activeByRegion() {
  const counts = new Map();
  for (const convoy of Object.values(load().convoys)) {
    if (convoy.closedAt) continue;
    counts.set(convoy.regionID, (counts.get(convoy.regionID) || 0) + 1);
  }
  return counts;
}

function activeFor(corporationID) {
  return Object.values(load().convoys).some((convoy) => !convoy.closedAt && convoy.corporationID === corporationID);
}

// The corporation's stacks to haul from one office to another: finished goods
// from the complex to headquarters, the industry stock from headquarters to
// the complex (stockpiled there even when nothing is short).
function cargoFor(corporationID, from, to) {
  const store = deps.itemStore();
  const inventory = deps.inventory();
  let stacks = [];
  if (from.kind === "complex") {
    const forSale = new Set((deps.chain().finishedForSale(corporationID) || []).map((row) => row.itemID));
    stacks = store.listContainerItems(null, from.officeID, FLAG_CORP_HANGAR_1 + INDUSTRY_DIVISION - 1)
      .filter((item) => forSale.has(positive(item.itemID)));
  } else if (from.kind === "hq-fuel") {
    stacks = store.listContainerItems(null, from.officeID, null)
      .filter((item) => positive(item.ownerID) === corporationID && FUEL_BLOCK_TYPE_IDS.has(positive(item.typeID)));
  } else {
    stacks = store.listContainerItems(null, from.officeID, FLAG_CORP_HANGAR_1 + INDUSTRY_DIVISION - 1)
      .filter((item) => positive(item.ownerID) === corporationID && !(item.singleton && Number(item.categoryID) === 9));
  }
  const picked = [];
  let volume = 0;
  let value = 0;
  for (const item of stacks) {
    if (picked.length >= MAX_ITEMS) break;
    const quantity = Math.max(1, Number(item.stacksize ?? item.quantity) || 1);
    const m3 = (Number(inventory.getUnitVolume(item)) || 0) * quantity;
    if (volume + m3 > MAX_VOLUME_M3) continue;
    picked.push({ itemID: positive(item.itemID), typeID: positive(item.typeID), quantity });
    volume += m3;
    value += priceOf(item.typeID) * quantity;
  }
  return { items: picked, volume, value };
}

// A bot of the corporation to issue the contract: docked at the start, else
// any member (contracts are issued from the start station either way).
function dispatcherFor(corporationID, startID) {
  let roster = [];
  try { roster = deps.bots().getPlanningRoster ? deps.bots().getPlanningRoster() : deps.bots().listBots(); } catch (_) { roster = []; }
  const members = roster.filter((bot) => positive(bot.corporationID) === corporationID);
  const read = deps.characters();
  const peek = read.peekCharacterRecord || read.getCharacterRecord;
  return members.find((bot) => {
    const record = peek(bot.characterID) || {};
    return positive(record.stationID || record.structureID) === startID;
  }) || null;
}

async function post(corporationID, from, to, cargo, route) {
  const issuer = dispatcherFor(corporationID, from.locationID);
  if (!issuer) return null;
  const store = deps.itemStore();
  const moved = [];
  for (const item of cargo.items) {
    const result = store.transferItemToOwnerLocationIdempotent(item.itemID, positive(issuer.characterID), from.locationID, FLAG_HANGAR, null, {
      receiptKey: `playerbot-convoy:${corporationID}:${item.itemID}:${from.locationID}`,
      fingerprint: { itemID: item.itemID, ownerID: positive(issuer.characterID), locationID: from.locationID, flagID: FLAG_HANGAR },
      reownContents: true,
    });
    if (result && result.success) moved.push(item);
  }
  if (!moved.length) return null;
  const m = 1_000_000;
  const reward = Math.min(Number(freightSetting("convoyRewardMaxMillions", 50)) * m,
    Math.max(Number(freightSetting("convoyRewardMinMillions", 1)) * m, Math.round(cargo.value * Number(freightSetting("convoyRewardPercent", 1)) / 100)));
  const collateral = Math.round(Math.max(cargo.value, 1_000_000));
  const fromPlace = place(from.locationID);
  const toPlace = place(to.locationID);
  let created = null;
  try {
    created = await deps.contracts().createContract({
      contractType: 3,
      isPrivate: false,
      minutesExpire: 3 * 24 * 60,
      numDays: 3,
      startStationID: from.locationID,
      destinationID: to.locationID,
      reward,
      collateral,
      title: `${corpName(corporationID)} freight: ${fromPlace.systemName} to ${toPlace.systemName}`.slice(0, 200),
      description: `Corporation freight (${route}). ${Math.round(cargo.volume).toLocaleString("en-US")} m3.`,
      itemList: moved.map((item) => [item.itemID, item.quantity]),
      forCorp: false,
      startStationDivision: FLAG_HANGAR,
    }, deps.space().getActorSession(issuer));
  } catch (error) {
    deps.logger().warn(`[PlayerBots] Convoy contract refused for corporation ${corporationID}: ${String(error && (error.message || error)).slice(0, 160)}`);
    return null;
  }
  const contractID = positive(created && (created.contractIDs && created.contractIDs[0] || created.data && created.data.contractID || created.contractID));
  if (!created || created.success !== true || !contractID) return null;
  const convoy = {
    contractID, corporationID, issuerID: positive(issuer.characterID), route,
    fromID: from.locationID, toID: to.locationID, toKind: to.kind, toCorporationID: positive(to.corporationID) || 0,
    fromSystemID: fromPlace.systemID, toSystemID: toPlace.systemID, regionID: fromPlace.regionID,
    fromName: fromPlace.systemName, toName: toPlace.systemName,
    value: Math.round(cargo.value), volume: Math.round(cargo.volume),
    items: moved.map((item) => ({ typeID: item.typeID, quantity: item.quantity })),
    postedAt: deps.now(), closedAt: 0,
  };
  load().convoys[String(contractID)] = convoy;
  save();
  stats.posted += 1;
  leak(convoy, "posted");
  return convoy;
}

// ---------------------------------------------------------------- tracking

function money(isk) {
  const value = Number(isk) || 0;
  return value >= 1e9 ? `${(value / 1e9).toFixed(1)} billion ISK` : `${Math.round(value / 1e6)} million ISK`;
}

function leak(convoy, phase) {
  if (phase === "posted" && deps.random() > leakChance()) return;
  const story = deps.story();
  const who = corpName(convoy.corporationID);
  const lines = {
    posted: [`Word on the docks: ${who} freight is moving ${convoy.fromName} to ${convoy.toName} soon, about ${money(convoy.value)} in the hold.`,
      `Overheard in a ${convoy.fromName} bar: a ${who} hauler is loading for ${convoy.toName}. Cargo worth ${money(convoy.value)}, they say.`],
    departed: [`Sighting: a ${who} freighter undocked in ${convoy.fromName}, heading for ${convoy.toName}.`,
      `Gate watchers report a ${who} freight run leaving ${convoy.fromName} for ${convoy.toName}.`],
    lost: [`A ${who} freight run between ${convoy.fromName} and ${convoy.toName} never arrived. Wreck hunters, take note.`],
    delivered: [],
  }[phase] || [];
  if (!lines.length) return;
  try {
    story.record({ kind: "convoy", text: lines[Math.floor(deps.random() * lines.length)], corporationIDs: [convoy.corporationID], importance: phase === "lost" ? 3 : 2 });
    stats.leaks += 1;
  } catch (_) { /* news is optional */ }
}

// Delivered goods are the issuer's at the destination: file them in the
// corporation office there, and list finished goods for sale at headquarters.
async function settleDelivered(convoy) {
  const store = deps.itemStore();
  const owner = positive(convoy.toCorporationID) || convoy.corporationID;
  const officeID = officeOf(owner, convoy.toID);
  if (!officeID) return false;
  const types = new Set(convoy.items.map((item) => item.typeID));
  const delivered = store.listContainerItems(convoy.issuerID, convoy.toID, FLAG_HANGAR)
    .filter((item) => types.has(positive(item.typeID)));
  const flagID = FLAG_CORP_HANGAR_1 + INDUSTRY_DIVISION - 1;
  for (const item of delivered) {
    store.transferItemToOwnerLocationIdempotent(positive(item.itemID), owner, officeID, flagID, null, {
      receiptKey: `playerbot-convoy-in:${convoy.contractID}:${item.itemID}`,
      fingerprint: { itemID: positive(item.itemID), ownerID: owner, locationID: officeID, flagID },
      reownContents: true,
    });
  }
  if (convoy.toKind === "hq") {
    const issuer = deps.bots().getBotByCharacterID(convoy.issuerID);
    for (const stack of store.listContainerItems(null, officeID, flagID).filter((item) => types.has(positive(item.typeID)))) {
      const reference = priceOf(stack.typeID);
      if (!issuer || reference <= 0) continue;
      const result = await deps.trade().listSellOrder(issuer.characterName, positive(stack.itemID), Math.max(1, Number(stack.stacksize ?? stack.quantity) || 1),
        Math.max(0.01, Math.round(reference * 0.97 * 100) / 100), 90,
        { corporationID: convoy.corporationID, hangarDivision: INDUSTRY_DIVISION, walletDivision: 1 }).catch(() => null);
      if (result && result.success) stats.sold += 1;
    }
  }
  return true;
}

async function reconcile() {
  const contracts = deps.contracts();
  for (const convoy of Object.values(load().convoys)) {
    if (convoy.closedAt) continue;
    const contract = contracts.getContractRecord(convoy.contractID);
    const status = contract ? Number(contract.status) : 8;
    if (status === 1 && !convoy.departedAt) {
      convoy.departedAt = deps.now();
      convoy.carrierID = positive(contract.acceptorID);
      leak(convoy, "departed");
    } else if (DONE.has(status)) {
      if (await settleDelivered(convoy)) {
        convoy.closedAt = deps.now();
        convoy.outcome = "delivered";
        stats.delivered += 1;
      }
    } else if (LOST.has(status) || (!convoy.departedAt && deps.now() - convoy.postedAt > 3 * 86_400_000)) {
      convoy.closedAt = deps.now();
      convoy.outcome = status === 7 ? "lost" : "expired";
      if (status === 7) { stats.lost += 1; leak(convoy, "lost"); }
    }
  }
  // Keep a day of closed runs for the map and the news.
  for (const [key, convoy] of Object.entries(load().convoys)) {
    if (convoy.closedAt && deps.now() - convoy.closedAt > 86_400_000) delete load().convoys[key];
  }
  save();
}

function cynoSighted(corporationID, systemID) {
  if (deps.random() > 0.6) return;
  const world = deps.world();
  const system = world.getSolarSystemByID ? world.getSolarSystemByID(positive(systemID)) : null;
  const name = String((system && (system.solarSystemName || system.name)) || `system ${systemID}`);
  try {
    deps.story().record({ kind: "convoy", text: `Cynosural field sighted in ${name}: ${corpName(corporationID)} heavy traffic is jumping in.`,
      corporationIDs: [positive(corporationID)], importance: 2 });
    stats.leaks += 1;
  } catch (_) { /* news is optional */ }
}

const FUEL_BLOCK_TYPE_IDS = new Set([4051, 4246, 4247, 4312]);

function securityOf(systemID) {
  const world = deps.world();
  const system = world.getSolarSystemByID ? world.getSolarSystemByID(positive(systemID)) : null;
  const security = Number(system && (system.security ?? system.securityStatus));
  return Number.isFinite(security) ? security : 1;
}

// Fuel for the corporation's structures in low and null security: its fuel
// blocks at headquarters go to the structure that has an office.
function supplyLeg(corporationID, hqID, hqOffice) {
  let owned = [];
  try { owned = require("../structure/structureState").listOwnedStructures(corporationID, { refresh: false }) || []; } catch (_) { owned = []; }
  const outpost = owned.find((structure) => structure && !structure.destroyedAt && securityOf(structure.solarSystemID) < 0.45 &&
    officeOf(corporationID, positive(structure.structureID)));
  if (!outpost) return null;
  return { from: { kind: "hq-fuel", locationID: hqID, officeID: hqOffice }, to: { kind: "outpost", locationID: positive(outpost.structureID) }, route: "fuel for low/null-sec structures" };
}

// An alliance mate without an engineering complex sends its industry stock
// to one that has one (its surplus to the other's projects).
function alliedLeg(corporationID, hqID, hqOffice) {
  const record = deps.corporations().getCorporationRecord(corporationID) || {};
  const allianceID = positive(record.allianceID);
  if (!allianceID) return null;
  let mates = [];
  try { mates = deps.corporations().getAllianceCorporationIDs(allianceID) || []; } catch (_) { mates = []; }
  for (const mateID of mates.map(positive).filter((id) => id && id !== corporationID)) {
    if (!isBotRun(mateID)) continue;
    const complex = deps.engineering().complexFor(mateID);
    if (!complex || !officeOf(mateID, positive(complex.structureID))) continue;
    return { from: { kind: "hq", locationID: hqID, officeID: hqOffice }, to: { kind: "ally", locationID: positive(complex.structureID), corporationID: mateID }, route: `surplus for ${corpName(mateID)}` };
  }
  return null;
}

// ---------------------------------------------------------------- tick

async function dispatch() {
  const regions = activeByRegion();
  const seen = new Set();
  let roster = [];
  try { roster = deps.bots().getPlanningRoster ? deps.bots().getPlanningRoster() : deps.bots().listBots(); } catch (_) { roster = []; }
  const corps = [...new Set(roster.map((bot) => positive(bot.corporationID)).filter(Boolean))]
    .sort(() => deps.random() - 0.5);
  for (const corporationID of corps) {
    if (seen.has(corporationID) || activeFor(corporationID) || !isBotRun(corporationID)) continue;
    seen.add(corporationID);
    const complex = deps.engineering().complexFor(corporationID);
    const hqID = headquarters(corporationID);
    const hqOffice = hqID ? officeOf(corporationID, hqID) : 0;
    if (!hqOffice) continue;
    const complexID = complex ? positive(complex.structureID) : 0;
    const complexOffice = complexID && complexID !== hqID ? officeOf(corporationID, complexID) : 0;
    const legs = [];
    if (complexOffice) {
      legs.push({ from: { kind: "complex", locationID: complexID, officeID: complexOffice }, to: { kind: "hq", locationID: hqID }, route: "finished goods to market" });
      legs.push({ from: { kind: "hq", locationID: hqID, officeID: hqOffice }, to: { kind: "complex", locationID: complexID }, route: "industry stock to the engineering complex" });
    } else {
      const allied = alliedLeg(corporationID, hqID, hqOffice);
      if (allied) legs.push(allied);
    }
    const supply = supplyLeg(corporationID, hqID, hqOffice);
    if (supply) legs.push(supply);
    for (const leg of legs) {
      const regionID = place(leg.from.locationID).regionID;
      if ((regions.get(regionID) || 0) >= maxPerRegion()) continue;
      const cargo = cargoFor(corporationID, leg.from, leg.to);
      if (!cargo.items.length || cargo.value < MIN_VALUE_ISK) continue;
      const convoy = await post(corporationID, leg.from, leg.to, cargo, leg.route);
      if (convoy) { regions.set(regionID, (regions.get(regionID) || 0) + 1); break; }
    }
  }
}

async function tick(now = deps.now()) {
  if (freightSetting("convoysEnabled", String(process.env.EVEJS_PLAYER_BOTS_CONVOYS || "1").trim() !== "0") === false) return;
  if (now - lastTickAt < TICK_MS) return;
  lastTickAt = now;
  try { await reconcile(); } catch (error) { deps.logger().warn(`[PlayerBots] Convoy reconcile: ${String(error && error.message || error).slice(0, 160)}`); }
  try { await dispatch(); } catch (error) { deps.logger().warn(`[PlayerBots] Convoy dispatch: ${String(error && error.message || error).slice(0, 160)}`); }
}

// ---------------------------------------------------------------- readers

// Bot haulers take convoy contracts of their own corporation or alliance.
function isConvoyFor(contract, identity = {}) {
  const convoy = contract && load().convoys[String(positive(contract.contractID))];
  if (!convoy || convoy.closedAt || Number(contract.status) !== 0) return false;
  if (positive(identity.characterID) === convoy.issuerID) return false;
  if (convoy.corporationID === positive(identity.corporationID)) return true;
  const record = deps.corporations().getCorporationRecord(convoy.corporationID) || {};
  return positive(record.allianceID) > 0 && positive(record.allianceID) === positive(identity.allianceID);
}

function valueOf(contractID) {
  const convoy = load().convoys[String(positive(contractID))];
  return convoy ? Number(convoy.value) || 0 : 0;
}

// Trade routes for the Territory Map: open runs and the last day's.
function routes() {
  return Object.values(load().convoys).map((convoy) => ({
    contractID: convoy.contractID, corporationID: convoy.corporationID,
    fromSystemID: convoy.fromSystemID, toSystemID: convoy.toSystemID,
    route: convoy.route, value: convoy.value, volume: convoy.volume,
    status: convoy.closedAt ? convoy.outcome : convoy.departedAt ? "underway" : "posted",
    postedAt: new Date(convoy.postedAt).toISOString(),
  }));
}

function status() {
  const open = Object.values(load().convoys).filter((convoy) => !convoy.closedAt).length;
  return { ...stats, open };
}

module.exports = {
  tick, isConvoyFor, valueOf, routes, status, cynoSighted,
  _testing: { deps, stats, load, reset() { state = null; repository = null; lastTickAt = 0; }, setState(value) { state = value; }, cargoFor, reconcile, dispatch, post, supplyLeg, alliedLeg },
};
