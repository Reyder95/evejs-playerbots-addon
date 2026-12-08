"use strict";

// What a pilot knows when it speaks: its ship, fit and hold, its job, its
// money and its corporation's wars, where it is, and its immediate grid
// (ships, NPCs, wrecks, the place it is at, asteroids). Only pilots in sight
// (with a session) have any: bots on paper write no brain lines.
//
// situation(bot) -> { text, grid, fight } for the brain; cached 10 s a pilot.

const CACHE_MS = 10_000;
const GRID_SHIPS = 8;
const PLACE_RANGE_M = 300_000;

function lazy(file) {
  let value = null;
  return () => value || (value = require(file));
}

const deps = {
  space: lazy("./playerBotSpaceRuntime"),
  spaceRuntime: lazy("../../space/runtime"),
  world: lazy("../../space/worldData"),
  characters: lazy("../character/characterState"),
  corporations: lazy("../corporation/corporationState"),
  items: lazy("../inventory/itemStore"),
  registry: lazy("../inventory/itemTypeRegistry"),
  economy: lazy("./playerBotEconomyRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  corpEconomy: lazy("./playerBotCorpEconomyRuntime"),
  grievance: lazy("./playerBotGrievanceRuntime"),
  corpCommands: lazy("./playerBotCorpCommands"),
  wallet: lazy("../account/walletState"),
};

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}
function safe(fn, fallback = null) {
  try { return fn(); } catch (_) { return fallback; }
}
function character(id) {
  const chars = deps.characters();
  const read = chars.peekCharacterRecord || chars.getCharacterRecord;
  return safe(() => read(positive(id)), null) || {};
}
const typeNames = new Map();
function typeName(id) {
  const key = positive(id);
  if (!key) return "";
  if (typeNames.has(key)) return typeNames.get(key);
  const type = safe(() => deps.registry().resolveItemByTypeID(key), null) || {};
  const name = String(type.name || type.typeName || "");
  if (typeNames.size > 20_000) typeNames.clear();
  typeNames.set(key, name);
  return name;
}
function price(typeID) {
  return safe(() => Number(deps.economy().getJitaReferencePrice(positive(typeID))) || 0, 0);
}
function units(item) {
  if (Number(item && item.singleton) > 0) return 1;
  return Math.max(1, Math.trunc(Number(item && (item.stacksize ?? item.quantity)) || 1));
}
function isk(value) {
  const n = Number(value) || 0;
  if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(1)}B ISK`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M ISK`;
  if (Math.abs(n) >= 1e3) return `${Math.round(n / 1e3)}k ISK`;
  return `${Math.round(n)} ISK`;
}
function counted(names) {
  const counts = new Map();
  for (const name of names) if (name) counts.set(name, (counts.get(name) || 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${n}x ${name}` : name));
}
function corpName(id) {
  const corp = safe(() => deps.corporations().getCorporationRecord(positive(id)), null) || {};
  return String(corp.corporationName || "");
}
function systemOf(id) {
  return safe(() => deps.world().getSolarSystemByID(positive(id)), null) || {};
}

// Items in the pilot's ship: fitted modules, drones and the hold.
function shipText(bot, record) {
  const shipID = positive(record.shipID);
  const hull = typeName(record.shipTypeID);
  if (!hull) return "";
  let items = [];
  try {
    const store = deps.items();
    items = typeof store.listContainerItems === "function" ? store.listContainerItems(positive(bot.characterID), shipID) : [];
  } catch (_) { items = []; }
  const fitted = counted(items.filter((item) => Number(item.flagID) >= 11 && Number(item.flagID) <= 34).map((item) => typeName(item.typeID)));
  const drones = counted(items.filter((item) => Number(item.flagID) === 87).flatMap((item) => Array(Math.min(10, units(item))).fill(typeName(item.typeID))));
  const hold = items.filter((item) => Number(item.flagID) === 5);
  let value = 0;
  const rows = new Map();
  for (const item of hold) {
    const name = typeName(item.typeID);
    const n = units(item);
    value += n * price(item.typeID);
    rows.set(name, (rows.get(name) || 0) + n);
  }
  const holdText = rows.size
    ? ` Hold: ${[...rows].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => `${n.toLocaleString("en-US")} ${name}`).join(", ")}${value ? ` (about ${isk(value)})` : ""}.`
    : " Hold: empty.";
  return `Ship: ${hull}${fitted.length ? ` fitted with ${fitted.join(", ")}` : ", nothing fitted"}${drones.length ? `; drones ${drones.join(", ")}` : ""}.${holdText}`;
}

function jobText(bot) {
  const operation = safe(() => deps.operations().peekOperation(positive(bot.characterID)), null);
  if (!operation) return "Job: none right now, between jobs.";
  const stage = safe(() => deps.operations().describeOperationStage(operation), "") || String(operation.stage || "");
  const minutes = Date.parse(operation.createdAt || "") ? Math.max(0, Math.round((Date.now() - Date.parse(operation.createdAt)) / 60_000)) : 0;
  return `Job: ${operation.kind}${stage ? `, ${stage}` : ""}${minutes ? `, started ${minutes} min ago` : ""}${operation.status && operation.status !== "active" ? ` (${operation.status})` : ""}.`;
}

function moneyText(bot, corporationID) {
  const wallet = safe(() => Number(deps.wallet().getCharacterWallet(positive(bot.characterID))?.balance) || 0, 0);
  const profit = safe(() => Number(deps.corpEconomy().getCumulativeNetProfit(bot).netProfit) || 0, 0);
  const enemies = safe(() => deps.grievance().hostilesOf(corporationID, 3), []).map(corpName).filter(Boolean);
  return `Money: ${isk(wallet)} in the wallet${profit ? `, ${profit >= 0 ? "made" : "lost"} ${isk(Math.abs(profit))} overall` : ""}.${enemies.length ? ` Your corporation's enemies: ${enemies.join(", ")}.` : ""}`;
}

function whereText(record, corporationID) {
  const system = systemOf(record.solarSystemID);
  const name = String(system.solarSystemName || system.name || "an unknown system");
  const sec = Number(system.security);
  const band = Number.isFinite(sec) ? (sec >= 0.45 ? "high-sec" : sec > 0 ? "low-sec" : "null-sec") : "";
  const dockedID = positive(record.stationID || record.structureID);
  const docked = dockedID ? safe(() => deps.world().getStationByID(dockedID) || deps.world().getStructureByID(dockedID), null) : null;
  const home = safe(() => deps.corpCommands().getHeadquarters(corporationID), null);
  const homeSystem = home && !home.error ? String(systemOf(home.systemID).solarSystemName || "") : "";
  const homeText = homeSystem ? (positive(home.systemID) === positive(record.solarSystemID) ? " This is your corporation's home system." : ` Your corporation's home is ${homeSystem}.`) : "";
  return `Where: ${dockedID ? `docked at ${(docked && (docked.stationName || docked.itemName || docked.name)) || "a station"} in` : "in space in"} ${name}${band ? ` (${band}${Number.isFinite(sec) ? ` ${sec.toFixed(1)}` : ""})` : ""}.${homeText}`;
}

function distance(a, b) {
  const p = a && a.position;
  const q = b && b.position;
  if (!p || !q) return null;
  const d = Math.hypot(Number(p.x) - Number(q.x), Number(p.y) - Number(q.y), Number(p.z) - Number(q.z));
  return Number.isFinite(d) ? Math.max(0, d - (Number(a.radius) || 0) - (Number(b.radius) || 0)) : null;
}
function km(meters) {
  return meters == null ? "" : meters >= 1000 ? `${Math.round(meters / 1000)} km` : `${Math.round(meters)} m`;
}

// The grid around a pilot in space: [text lines], fight (a hostile is near).
function gridOf(bot, corporationID) {
  const session = safe(() => deps.space().peekSightSession(bot.characterID), null);
  if (!session || !session._space) return { lines: [], fight: false };
  const scene = safe(() => deps.spaceRuntime().getSceneForSession(session), null);
  const ego = scene && safe(() => scene.getShipEntityForSession(session), null);
  if (!scene || !ego) return { lines: [], fight: false };
  const entities = safe(() => (typeof scene.getSessionGridEntities === "function" ? scene.getSessionGridEntities(session) : scene.getVisibleEntitiesForSession(session)), []) || [];
  const lines = [];
  // The place on grid: the nearest station, gate, structure, belt or planet.
  let place = null;
  let placeDistance = PLACE_RANGE_M;
  const statics = scene.staticEntitiesByID instanceof Map ? scene.staticEntitiesByID.values() : [];
  for (const entity of statics) {
    if (!entity || !["station", "stargate", "structure", "asteroidBelt", "planet", "moon"].includes(String(entity.kind))) continue;
    const d = distance(ego, entity);
    if (d != null && d < placeDistance) { placeDistance = d; place = entity; }
  }
  if (place) lines.push(`On grid at: ${place.itemName || place.name || typeName(place.typeID)} (${place.kind === "asteroidBelt" ? "asteroid belt" : place.kind}, ${km(placeDistance)}).`);
  else if (positive(ego.dungeonSiteInstanceID)) lines.push("On grid at: a site.");
  else lines.push("On grid at: open space, nothing nearby.");
  const ships = [];
  const npcs = [];
  let concord = 0;
  let wrecks = [];
  let containers = 0;
  const rocks = [];
  let fight = false;
  const hostile = new Set(safe(() => deps.grievance().hostilesOf(corporationID, 20), []).map(positive));
  for (const entity of entities) {
    if (!entity || entity === ego) continue;
    const kind = String(entity.kind || "");
    if (kind === "ship") {
      const npcType = String(entity.npcEntityType || "").toLowerCase();
      if (npcType === "concord") { concord += 1; continue; }
      if (npcType === "npc") { npcs.push(entity.itemName || entity.name || typeName(entity.typeID)); fight = true; continue; }
      const pilotID = positive((entity.session && entity.session.characterID) || entity.pilotCharacterID || entity.characterID);
      if (!pilotID) continue;
      const other = character(pilotID);
      const otherCorp = positive(other.corporationID || entity.corporationID);
      const isBot = Boolean(entity.session && entity.session._playerBotActor === true);
      let standing = "neutral";
      if (otherCorp && otherCorp === corporationID) standing = "corpmate";
      else if (otherCorp && safe(() => deps.grievance().atWar(corporationID, otherCorp), false)) { standing = "war target"; fight = true; }
      else if (otherCorp && hostile.has(otherCorp)) { standing = "enemy"; fight = true; }
      ships.push({ d: distance(ego, entity), text: `${other.characterName || "a pilot"} (${isBot ? "pilot" : "player"}, ${typeName(entity.typeID) || "a ship"}${otherCorp && otherCorp !== corporationID ? `, ${corpName(otherCorp) || "another corporation"}` : ""}, ${standing}, ${km(distance(ego, entity))})` });
    } else if (kind === "wreck") wrecks.push(entity);
    else if (kind === "container") containers += 1;
    else if (kind === "asteroid" || kind === "icechunk" || kind === "gascloud") rocks.push(typeName(entity.typeID));
  }
  if (ships.length) lines.push(`Ships here: ${ships.sort((a, b) => (a.d ?? 1e12) - (b.d ?? 1e12)).slice(0, GRID_SHIPS).map((row) => row.text).join("; ")}${ships.length > GRID_SHIPS ? `; and ${ships.length - GRID_SHIPS} more` : ""}.`);
  else lines.push("No other pilots on grid.");
  if (npcs.length) lines.push(`NPCs: ${counted(npcs).slice(0, 4).join(", ")}.`);
  if (concord) lines.push(`CONCORD on grid: ${concord}.`);
  if (wrecks.length || containers) {
    wrecks = wrecks.sort((a, b) => (distance(ego, a) ?? 1e12) - (distance(ego, b) ?? 1e12));
    let loot = [];
    try {
      const store = deps.items();
      loot = typeof store.listContainerItems === "function" ? store.listContainerItems(null, positive(wrecks[0] && wrecks[0].itemID)) : [];
    } catch (_) { loot = []; }
    const best = loot.map((item) => ({ name: typeName(item.typeID), value: units(item) * price(item.typeID) })).sort((a, b) => b.value - a.value).slice(0, 3).map((row) => row.name);
    lines.push(`Wrecks: ${wrecks.length}${containers ? `, containers: ${containers}` : ""}${best.length ? `; the nearest holds ${best.join(", ")}` : wrecks.length ? "; the nearest is empty" : ""}.`);
  }
  if (rocks.length) lines.push(`Asteroids left: ${rocks.length} (${counted(rocks).slice(0, 3).join(", ")}).`);
  return { lines, fight };
}

const cache = new Map();
function inSight(bot) {
  return Boolean(safe(() => deps.space().peekSightSession(bot && bot.characterID), null));
}

// The pilot's alliance and its member corporations, so it can speak for its
// side ("our alliance", allies by name, its enemies' alliances).
function allianceText(corporationID) {
  return safe(() => {
    const corps = deps.corporations();
    const allianceID = positive((corps.getCorporationRecord(positive(corporationID)) || {}).allianceID);
    if (!allianceID) return "";
    const alliance = (typeof corps.getAllianceRecord === "function" && corps.getAllianceRecord(allianceID)) || {};
    const name = String(alliance.allianceName || alliance.name || "");
    const members = (corps.getAllianceCorporationIDs(allianceID) || []).map(Number).filter((id) => id !== positive(corporationID)).slice(0, 5).map(corpName).filter(Boolean);
    return name ? `Your alliance: ${name}${alliance.shortName ? ` [${alliance.shortName}]` : ""}${members.length ? `, with ${members.join(", ")}` : ""}.` : "";
  }, "");
}

function situation(bot) {
  const id = positive(bot && bot.characterID);
  if (!id || !inSight(bot)) return null;
  const known = cache.get(id);
  if (known && Date.now() - known.at < CACHE_MS) return known.value;
  const record = character(id);
  const corporationID = positive(record.corporationID || bot.corporationID);
  const grid = gridOf(bot, corporationID);
  const value = {
    text: [whereText(record, corporationID), allianceText(corporationID), shipText(bot, record), jobText(bot), moneyText(bot, corporationID)].filter(Boolean).join("\n"),
    grid: grid.lines.join("\n"),
    fight: grid.fight,
  };
  if (cache.size > 2_000) cache.clear();
  cache.set(id, { at: Date.now(), value });
  return value;
}

module.exports = { situation, inSight, _testing: { deps, gridOf, shipText, isk, counted, reset() { cache.clear(); typeNames.clear(); } } };
