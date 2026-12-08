"use strict";

// What is being moved and what is stored, for the dashboard: the Freight board
// (pilots carrying goods on a job, and corporation convoys) and a
// corporation's hangars. Everything is read from the game's own items; values
// use the same Jita reference price the bots trade by.

const FLAG_CARGO = 5;
const FLAG_ORE_HOLD = 134;
const FLAG_DELIVERIES = 62;
const FLAG_CORP_HANGAR_1 = 115;
const HOLD_FLAGS = new Set([FLAG_CARGO, FLAG_ORE_HOLD]);
const CACHE_MS = 15_000;
const MAX_CARRIERS = 400;
const MAX_ITEMS_PER_ROW = 8;
const MAX_OFFICES = 12;

// Jobs that carry goods somewhere: a pilot on one of these with anything in
// its hold is freight.
const CARRYING_KINDS = new Set([
  "trade-run", "courier", "alliance-courier", "convoy", "haul", "deliver", "sell", "industry", "industry-chain",
  "pi-collect", "colony", "gather", "mine", "explore", "upgrade", "relocate",
]);

function lazy(path) {
  let value = null;
  return () => value || (value = require(path));
}

const deps = {
  playerBots: lazy("./playerBotRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  characters: lazy("../character/characterState"),
  itemStore: lazy("../inventory/itemStore"),
  registry: lazy("../inventory/itemTypeRegistry"),
  economy: lazy("./playerBotEconomyRuntime"),
  world: lazy("../../space/worldData"),
  corpRuntime: lazy("../corporation/corporationRuntimeState"),
  convoys: lazy("./playerBotConvoyRuntime"),
};

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
}

function safe(fn, fallback = null) {
  try { return fn(); } catch (_) { return fallback; }
}

function units(item) {
  if (Number(item && item.singleton) > 0) return 1;
  return Math.max(1, Math.trunc(Number(item && (item.stacksize ?? item.quantity)) || 1));
}

const typeCache = new Map();
function typeOf(typeID) {
  const id = positive(typeID);
  if (typeCache.has(id)) return typeCache.get(id);
  const type = safe(() => deps.registry().resolveItemByTypeID(id), null) || {};
  const row = { name: String(type.name || type.typeName || `Type ${id}`), volume: Number(type.volume ?? type.packagedVolume) || 0 };
  if (typeCache.size > 20_000) typeCache.clear();
  typeCache.set(id, row);
  return row;
}

function price(typeID) {
  return safe(() => Number(deps.economy().getJitaReferencePrice(positive(typeID))) || 0, 0);
}

function systemName(systemID) {
  const system = safe(() => deps.world().getSolarSystemByID(positive(systemID)), null) || {};
  return String(system.solarSystemName || system.name || (positive(systemID) ? `System ${positive(systemID)}` : ""));
}

function placeSystem(locationID) {
  const id = positive(locationID);
  if (!id) return 0;
  const station = safe(() => deps.world().getStationByID(id), null);
  if (station) return positive(station.solarSystemID);
  const structure = safe(() => deps.world().getStructureByID(id), null);
  if (structure) return positive(structure.solarSystemID);
  return safe(() => (deps.world().getSolarSystemByID(id) ? id : 0), 0);
}

function placeName(locationID) {
  const id = positive(locationID);
  if (!id) return "";
  const station = safe(() => deps.world().getStationByID(id), null);
  if (station) return String(station.stationName || station.itemName || `Station ${id}`);
  const structure = safe(() => deps.world().getStructureByID(id), null);
  if (structure) return String(structure.itemName || structure.name || `Structure ${id}`);
  return "";
}

// Items grouped by type: [{ typeID, name, quantity, volume, value }], most valuable first.
function group(items) {
  const byType = new Map();
  for (const item of items) {
    const typeID = positive(item.typeID);
    if (!typeID) continue;
    const row = byType.get(typeID) || { typeID, quantity: 0 };
    row.quantity += units(item);
    byType.set(typeID, row);
  }
  const rows = [...byType.values()].map((row) => {
    const type = typeOf(row.typeID);
    return { ...row, name: type.name, volume: Math.round(type.volume * row.quantity * 10) / 10, value: Math.round(price(row.typeID) * row.quantity) };
  });
  return rows.sort((left, right) => right.value - left.value || right.quantity - left.quantity);
}

function totals(rows) {
  return rows.reduce((sum, row) => ({ quantity: sum.quantity + row.quantity, volume: sum.volume + row.volume, value: sum.value + row.value }),
    { quantity: 0, volume: 0, value: 0 });
}

// Where a job is taking its goods, as far as the operation says.
function destinationOf(operation) {
  const locationID = positive(operation.destinationStationID) || positive(operation.marketStationID) ||
    positive(operation.targetStationID) || positive(operation.homeStationID) || positive(operation.hubStationID);
  const systemID = positive(operation.destinationSystemID) || positive(operation.targetSystemID) || placeSystem(locationID);
  return { locationID, locationName: placeName(locationID), systemID, systemName: systemID ? systemName(systemID) : "" };
}

let freightCache = { at: 0, value: null };
function freight(now = Date.now()) {
  if (freightCache.value && now - freightCache.at < CACHE_MS) return freightCache.value;
  const roster = safe(() => {
    const bots = deps.playerBots();
    return typeof bots.getPlanningRoster === "function" ? bots.getPlanningRoster() : bots.listBots();
  }, []) || [];
  const carriers = [];
  for (const bot of roster) {
    const characterID = positive(bot && bot.characterID);
    if (!characterID) continue;
    const operation = safe(() => deps.operations().peekOperation(characterID), null);
    if (!operation || !["active", "holding"].includes(String(operation.status || "active")) || !CARRYING_KINDS.has(String(operation.kind))) continue;
    const character = safe(() => deps.characters().getCharacterRecord(characterID), null) || {};
    const shipID = positive(character.shipID);
    if (!shipID) continue;
    const held = safe(() => deps.itemStore().listContainerItems(characterID, shipID, null), []) || [];
    const items = group(held.filter((item) => positive(item.ownerID) === characterID && HOLD_FLAGS.has(Number(item.flagID))));
    if (!items.length) continue;
    const sum = totals(items);
    const shipType = typeOf(character.shipTypeID);
    carriers.push({
      characterID,
      name: String(bot.characterName || character.characterName || characterID),
      corporationID: positive(character.corporationID || bot.corporationID),
      job: String(operation.kind),
      stage: String(operation.stage || ""),
      status: String(operation.status || "active"),
      ship: shipType.name,
      shipTypeID: positive(character.shipTypeID),
      docked: Boolean(positive(character.stationID || character.structureID)),
      systemID: positive(character.solarSystemID),
      systemName: systemName(character.solarSystemID),
      to: destinationOf(operation),
      items: items.slice(0, MAX_ITEMS_PER_ROW),
      moreItems: Math.max(0, items.length - MAX_ITEMS_PER_ROW),
      ...sum,
    });
  }
  carriers.sort((left, right) => right.value - left.value);
  const convoys = (safe(() => deps.convoys().routes(), []) || []).map((convoy) => ({
    ...convoy,
    fromSystemName: systemName(convoy.fromSystemID),
    toSystemName: systemName(convoy.toSystemID),
  })).sort((left, right) => (left.status === "underway" ? 0 : 1) - (right.status === "underway" ? 0 : 1) || right.value - left.value);
  const byJob = {};
  for (const row of carriers) {
    const entry = byJob[row.job] || (byJob[row.job] = { pilots: 0, value: 0, volume: 0 });
    entry.pilots += 1;
    entry.value += row.value;
    entry.volume += row.volume;
  }
  const value = {
    generatedAt: new Date(now).toISOString(),
    carriers: carriers.slice(0, MAX_CARRIERS),
    moreCarriers: Math.max(0, carriers.length - MAX_CARRIERS),
    totals: { pilots: carriers.length, ...totals(carriers) },
    byJob,
    convoys,
  };
  freightCache = { at: now, value };
  return value;
}

// A corporation's offices and their hangars, by division, with deliveries.
function corpHangars(corporationID) {
  const corp = positive(corporationID);
  if (!corp) return { offices: [] };
  const offices = safe(() => {
    const list = deps.corpRuntime().getCorporationOffices(corp) || [];
    return (Array.isArray(list) ? list : Object.values(list)).filter((office) => office && !office.impounded);
  }, []) || [];
  const names = safe(() => deps.corpRuntime().getCorporationDivisionNames(corp), {}) || {};
  const rows = [];
  for (const office of offices.slice(0, MAX_OFFICES)) {
    const stationID = positive(office.stationID);
    const officeID = positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID);
    const stored = officeID ? (safe(() => deps.itemStore().listContainerItems(null, officeID, null), []) || [])
      .filter((item) => positive(item.ownerID) === corp) : [];
    const divisions = [];
    for (let index = 0; index < 7; index += 1) {
      const flagID = FLAG_CORP_HANGAR_1 + index;
      const items = group(stored.filter((item) => Number(item.flagID) === flagID));
      divisions.push({ division: index + 1, name: String(names[index + 1] || names[String(index + 1)] || `Division ${index + 1}`), items, ...totals(items) });
    }
    const deliveries = group((safe(() => deps.itemStore().listContainerItems(null, stationID, FLAG_DELIVERIES), []) || [])
      .filter((item) => positive(item.ownerID) === corp));
    const all = [...divisions.flatMap((division) => division.items), ...deliveries];
    rows.push({
      stationID,
      stationName: placeName(stationID),
      systemName: systemName(placeSystem(stationID)),
      divisions,
      deliveries: { items: deliveries, ...totals(deliveries) },
      ...totals(all),
    });
  }
  rows.sort((left, right) => right.value - left.value);
  return { offices: rows, moreOffices: Math.max(0, offices.length - MAX_OFFICES) };
}

module.exports = { freight, corpHangars, CARRYING_KINDS, _testing: { deps, group, reset() { freightCache = { at: 0, value: null }; typeCache.clear(); } } };
