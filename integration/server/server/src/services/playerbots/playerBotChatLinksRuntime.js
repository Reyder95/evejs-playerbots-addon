"use strict";

// A bot's chat line with EVE showinfo links: systems, pilots, corporations
// and alliances, stations and structures, ships and items, as a player would
// drag them into chat. Only whole names are linked, each once, and text
// already inside a link is left alone. Links never change what the line says.

const MAX_NGRAM = 4;
const LINKABLE_CATEGORIES = new Set([4, 6, 7, 8, 18, 25, 87]); // material, ship, module, charge, drone, asteroid, fighter

function lazy(file) {
  let value = null;
  return () => value || (value = require(file));
}
const deps = {
  world: lazy("../../space/worldData"),
  registry: lazy("../inventory/itemTypeRegistry"),
  characters: lazy("../character/characterState"),
  corporations: lazy("../corporation/corporationState"),
};

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}
function safe(fn, fallback = null) {
  try { return fn(); } catch (_) { return fallback; }
}

let systemsByName = null;
function systemIndex() {
  if (systemsByName) return systemsByName;
  systemsByName = new Map();
  for (const system of safe(() => deps.world().getSolarSystems(), []) || []) {
    const name = String(system.solarSystemName || system.name || "");
    if (name.length >= 3) systemsByName.set(name, positive(system.solarSystemID || system.itemID));
  }
  return systemsByName;
}

const typeCache = new Map();
function typeByName(name) {
  if (typeCache.has(name)) return typeCache.get(name);
  let found = 0;
  const result = safe(() => deps.registry().resolveItemByName(name, { exactOnly: true }), null);
  const id = result && result.success ? positive(result.match.typeID) : 0;
  if (id) {
    const type = safe(() => deps.registry().resolveItemByTypeID(id), null) || {};
    if (LINKABLE_CATEGORIES.has(positive(type.categoryID)) && String(type.name || "") === name) found = id;
  } else {
    // A name several types share (a ship and NPC ships): the linkable one.
    const all = safe(() => deps.registry().listExactItemMatchesByName(name), []) || [];
    const pick = all.filter((entry) => LINKABLE_CATEGORIES.has(positive(entry.categoryID)) && String(entry.name || "") === name)
      .sort((a, b) => Number(b.published !== false) - Number(a.published !== false))[0];
    if (pick) found = positive(pick.typeID);
  }
  if (typeCache.size > 20_000) typeCache.clear();
  typeCache.set(name, found);
  return found;
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TYPE_CHARACTER = 1377;
const TYPE_CORPORATION = 2;
const TYPE_ALLIANCE = 16159;
const TYPE_SOLAR_SYSTEM = 5;

// The link keeps the words exactly as the line has them.
function markup(row, label) {
  const text = String(label).replace(/[<>]/g, "");
  return row.itemID ? `<url=showinfo:${row.typeID}//${row.itemID}>${text}</url>` : `<url=showinfo:${row.typeID}>${text}</url>`;
}

// Systems whose names could be ordinary words ("Perimeter") are linked only
// when they are the pilot's own, its home or a trade hub; names with a digit
// or a dash (null-sec, wormholes) always.
const HUBS = ["Jita", "Amarr", "Dodixie", "Rens", "Hek"];
function systemAllowed(name, id, systemIDs) {
  return /[0-9-]/.test(name) || HUBS.includes(name) || systemIDs.has(id);
}

// known: [{ name, typeID, itemID }] around the pilot (pilots, corps, stations).
// options.systemIDs: systems that may be linked by name (here, home).
function linkify(text, known = [], options = {}) {
  const systemIDs = new Set([...(options.systemIDs || [])].map(positive));
  let line = String(text || "");
  if (!line || /<url=/.test(line)) return line;
  const candidates = [...known.filter((row) => row && row.name && positive(row.typeID))];
  // Systems and items named in the line: capitalised runs of up to four words.
  const words = line.split(/(\s+)/).filter((part) => !/^\s+$/.test(part)).map((word) => word.replace(/^[^\w'-]+|[^\w'-]+$/g, ""));
  const seen = new Set(candidates.map((row) => row.name));
  for (let start = 0; start < words.length; start += 1) {
    if (!/^[A-Z0-9]/.test(words[start] || "")) continue;
    for (let size = Math.min(MAX_NGRAM, words.length - start); size >= 1; size -= 1) {
      const name = words.slice(start, start + size).join(" ");
      if (name.length < 3 || seen.has(name)) continue;
      const systemID = systemIndex().get(name);
      if (systemID && systemAllowed(name, systemID, systemIDs)) { candidates.push({ name, typeID: TYPE_SOLAR_SYSTEM, itemID: systemID }); seen.add(name); break; }
      const typeID = size > 1 || name.length >= 4 ? typeByName(name) : 0;
      if (typeID) { candidates.push({ name, typeID }); seen.add(name); break; }
    }
  }
  // Longest first, so "Jita IV - Moon 4" wins over "Jita".
  candidates.sort((a, b) => b.name.length - a.name.length);
  const placed = [];
  for (const row of candidates) {
    const name = row.name;
    const pattern = new RegExp(`(^|[^\\w'-])(${escape(name)})(?=$|[^\\w'-])`);
    // Skip text already inside a link placed before.
    const parts = line.split(/(<url=[^>]*>.*?<\/url>)/);
    let done = false;
    line = parts.map((part) => {
      if (done || part.startsWith("<url=")) return part;
      const match = pattern.exec(part);
      if (!match) return part;
      done = true;
      return part.slice(0, match.index) + match[1] + markup(row, match[2]) + part.slice(match.index + match[0].length);
    }).join("");
    if (done) placed.push(name);
  }
  return line;
}

// The names a bot may mention around it: pilots and corporations in its
// system (players and bots), its own corporation, and stations/structures in
// the system, each with its link.
function knownAround(bot, systemID, pilots = []) {
  const rows = [];
  const corps = new Set([positive(bot && bot.corporationID)]);
  for (const id of pilots.slice(0, 60)) {
    const record = safe(() => (deps.characters().peekCharacterRecord || deps.characters().getCharacterRecord)(positive(id)), null) || {};
    if (record.characterName) rows.push({ name: String(record.characterName), typeID: TYPE_CHARACTER, itemID: positive(id) });
    if (positive(record.corporationID)) corps.add(positive(record.corporationID));
    if (positive(record.allianceID)) {
      const alliance = safe(() => require("../corporation/allianceState").getAllianceRecord(positive(record.allianceID)), null);
      if (alliance && alliance.allianceName) rows.push({ name: String(alliance.allianceName), typeID: TYPE_ALLIANCE, itemID: positive(record.allianceID) });
    }
  }
  for (const id of corps) {
    if (!id) continue;
    const corp = safe(() => deps.corporations().getCorporationRecord(id), null) || {};
    if (corp.corporationName) rows.push({ name: String(corp.corporationName), typeID: TYPE_CORPORATION, itemID: id });
  }
  const world = deps.world();
  for (const station of safe(() => world.getStationsForSystem(positive(systemID)), []) || []) {
    const id = positive(station.stationID || station.itemID);
    const name = String(station.stationName || station.itemName || "");
    const typeID = positive(station.stationTypeID || station.typeID);
    if (id && name && typeID) rows.push({ name, typeID, itemID: id });
  }
  for (const structure of safe(() => world.getStructuresForSystem(positive(systemID)), []) || []) {
    const id = positive(structure.structureID || structure.itemID);
    const name = String(structure.itemName || structure.name || "");
    const typeID = positive(structure.typeID);
    if (id && name && typeID) rows.push({ name, typeID, itemID: id });
  }
  return rows;
}

// What a line looks like to a reader: links count only by their label.
function visibleLength(text) {
  return String(text || "").replace(/<url=[^>]*>(.*?)<\/url>/g, "$1").length;
}

module.exports = { linkify, knownAround, visibleLength, _testing: { deps, reset() { systemsByName = null; typeCache.clear(); } } };
