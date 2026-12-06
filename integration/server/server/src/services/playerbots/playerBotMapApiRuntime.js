"use strict";

// Read-only map data for the Territory Map add-on, served on the Playerbots
// private API: the static starmap (systems, positions, stargate links) and the
// live layer (bots in each system, sovereignty).

const worldData = require("../../space/worldData");

let staticMap = null;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function systemID(system) {
  return Math.trunc(num(system && (system.solarSystemID ?? system.itemID ?? system.id)));
}

function gateDestination(gate) {
  return Math.trunc(num(gate && (gate.destinationSolarSystemID ?? gate.destinationSystemID ??
    gate.destination?.solarSystemID ?? gate.destinationID)));
}

function readRegionNames() {
  try {
    const { TABLE, readStaticRows } = require("../_shared/referenceData");
    const names = {};
    for (const table of [TABLE.REGIONS, TABLE.CONSTELLATIONS].filter(Boolean)) {
      for (const row of readStaticRows(table) || []) {
        const id = Math.trunc(num(row.regionID ?? row.constellationID ?? row.itemID ?? row.id));
        const name = row.regionName ?? row.constellationName ?? row.itemName ?? row.name;
        if (id && name) names[id] = String(name);
      }
    }
    // Region names also ride along on solar system and station rows.
    for (const table of [TABLE.SOLAR_SYSTEMS, TABLE.STATIONS].filter(Boolean)) {
      for (const row of readStaticRows(table) || []) {
        const regionID = Math.trunc(num(row.regionID));
        if (regionID && row.regionName && !names[regionID]) names[regionID] = String(row.regionName);
      }
    }
    return names;
  } catch (_) {
    return {};
  }
}

// Main-sequence class (O, B, A, F, G, K or M) from the sun's type name, e.g.
// "Sun G5 (Yellow)" -> "G". Empty when unknown.
function starClass(system, cache) {
  const typeID = Math.trunc(num(system.sunTypeID));
  if (!typeID) return "";
  if (!cache.has(typeID)) {
    let letter = "";
    try {
      const type = require("../inventory/itemTypeRegistry").resolveItemByTypeID(typeID);
      const match = /\b([OBAFGKM])\d/i.exec(String(type && (type.name || type.typeName) || ""));
      letter = match ? match[1].toUpperCase() : "";
    } catch (_) { letter = ""; }
    cache.set(typeID, letter);
  }
  return cache.get(typeID);
}

// Systems as [id, name, x, y, z, security, regionID, constellationID, star
// class] and stargate links as [fromID, toID] with fromID < toID. Built once.
function buildStaticMap() {
  if (staticMap) return staticMap;
  const systems = [];
  const starTypes = new Map();
  const links = new Set();
  for (const system of worldData.getSolarSystems()) {
    const id = systemID(system);
    if (!id) continue;
    const position = system.position || system;
    systems.push([
      id,
      String(system.solarSystemName ?? system.itemName ?? system.name ?? id),
      num(position.x), num(position.y), num(position.z),
      Math.round(num(system.security ?? system.securityStatus) * 100) / 100,
      Math.trunc(num(system.regionID)), Math.trunc(num(system.constellationID)),
      starClass(system, starTypes),
    ]);
    for (const gate of worldData.getStargatesForSystem(id)) {
      const to = gateDestination(gate);
      if (to && to !== id) links.add(id < to ? `${id}:${to}` : `${to}:${id}`);
    }
  }
  staticMap = {
    systems,
    links: [...links].map((key) => key.split(":").map(Number)),
    names: readRegionNames(),
  };
  return staticMap;
}

function corporationName(id, cache) {
  if (!id) return "";
  if (!cache.has(id)) {
    let name = "";
    try { name = require("../corporation/corporationState").getCorporationRecord(id)?.corporationName || ""; } catch (_) { name = ""; }
    cache.set(id, name || `Corporation ${id}`);
  }
  return cache.get(id);
}

function allianceName(id, cache) {
  if (!id) return "";
  if (!cache.has(id)) {
    let name = "";
    try { name = require("../corporation/corporationState").getAllianceRecord?.(id)?.allianceName || ""; } catch (_) { name = ""; }
    cache.set(id, name || `Alliance ${id}`);
  }
  return cache.get(id);
}

const LIVE_MAP_BURST_TTL_MS = 1_000;
const LIVE_MAP_IDLE_TTL_MS = 5_000;
let liveMapCache = null;
let liveMapAtMs = 0;
let liveMapProfilesRef = null;
let liveMapCharReaderRef = null;
let liveMapStateKey = "";

function readLiveMapStateKey() {
  try {
    const store = require("../../gameStore");
    if (typeof store.getTableWriteGeneration !== "function") return null;
    const charGen = store.getTableWriteGeneration("characters");
    const botGen = store.getTableWriteGeneration("playerBots");
    const sovGen = store.getTableWriteGeneration("sovereignty");
    if (!charGen && !botGen && !sovGen) return null;
    return {
      exact: `${charGen}:${botGen}:${sovGen}`,
      coarse: `${botGen}:${sovGen}`,
    };
  } catch (_) {
    return null;
  }
}

// Bots by system and sovereignty by system, plus the names they refer to.
// Jobs done on paper out of sight, by system: how many, and up to 8 of them
// with the pilot, job, stage and when the simulated part ends.
// { [systemID]: { n, jobs: [[characterID, name, kind, stage, endsAtMs]] } }
function buildSimulatedLayer() {
  const out = {};
  let entries = [];
  try { entries = require("./playerBotDirectorRuntime").listActiveWorkEntries(); } catch (_) { return out; }
  const { readSharedCharacterRecord } = require("../character/characterState");
  for (const entry of entries) {
    const work = entry.work || {};
    const sim = work.simTrip || work.simSite || work.simCollect || work.simHop || null;
    const simulatedStage = String(entry.stage || work.stage || "").startsWith("sim-");
    if (!sim && !simulatedStage) continue;
    const characterID = Math.trunc(num(entry.characterID));
    const character = readSharedCharacterRecord(characterID) || {};
    const id = Math.trunc(num(work.targetSystemID || work.missionSystemID || character.solarSystemID));
    if (!id) continue;
    const row = (out[id] ||= { n: 0, jobs: [] });
    row.n += 1;
    if (row.jobs.length < 8) {
      row.jobs.push([characterID, String(character.characterName || work.characterName || characterID), String(entry.kind || work.kind || ""),
        String(work.stage || entry.stage || ""), Math.trunc(num(sim && (sim.endsAt || sim.arriveAt)))]);
    }
  }
  return out;
}

function buildLiveMap() {
  const playerBots = require("./playerBotRuntime");
  const { readSharedCharacterRecord } = require("../character/characterState");
  const profiles = playerBots.listBotProfiles();
  const now = Date.now();
  const stateKey = readLiveMapStateKey();
  if (
    liveMapCache &&
    stateKey &&
    profiles === liveMapProfilesRef &&
    readSharedCharacterRecord === liveMapCharReaderRef
  ) {
    const elapsed = now - liveMapAtMs;
    if (
      (stateKey.exact === liveMapStateKey.exact && elapsed < LIVE_MAP_IDLE_TTL_MS) ||
      (stateKey.coarse === liveMapStateKey.coarse && elapsed < LIVE_MAP_BURST_TTL_MS)
    ) {
      return { ...liveMapCache, at: new Date(now).toISOString() };
    }
  }
  const bots = {};
  const corporations = new Map();
  const alliances = new Map();
  for (const profile of profiles) {
    const characterID = Math.trunc(num(profile.characterID));
    const character = readSharedCharacterRecord(characterID) || {};
    const id = Math.trunc(num(character.solarSystemID ?? profile.solarSystemID));
    if (!id) continue;
    const corporationID = Math.trunc(num(character.corporationID ?? profile.corporationID));
    corporationName(corporationID, corporations);
    (bots[id] ||= []).push([characterID, String(character.characterName || profile.characterName || characterID),
      corporationID, character.stationID || character.structureID ? 1 : 0]);
  }
  const sovereignty = {};
  try {
    for (const system of require("../sovereignty/sovState").listAllSovereigntySystemStates() || []) {
      const id = systemID(system);
      const allianceID = Math.trunc(num(system.allianceID));
      const corporationID = Math.trunc(num(system.corporationID));
      if (!id || (!allianceID && !corporationID)) continue;
      allianceName(allianceID, alliances);
      corporationName(corporationID, corporations);
      sovereignty[id] = [allianceID, corporationID];
    }
  } catch (_) { /* sovereignty unavailable */ }
  let claims = {};
  let contested = {};
  let territoryWars = {};
  try {
    const territory = require("./playerBotTerritoryClaimsRuntime");
    claims = territory.getClaims();
    contested = territory.getContested();
    territoryWars = territory.getTerritoryWars();
    for (const id of Object.keys(claims)) corporationName(Number(id), corporations);
  } catch (_) { /* claims unavailable */ }
  const built = {
    at: new Date(now).toISOString(),
    bots,
    simulated: buildSimulatedLayer(),
    sovereignty,
    claims,
    contested,
    territoryWars,
    // Freight convoy routes (playerBotConvoyRuntime): posted, underway and
    // the last day's delivered or lost runs, for the Territory Map.
    tradeRoutes: (() => { try { return require("./playerBotConvoyRuntime").routes(); } catch (_) { return []; } })(),
    corporations: Object.fromEntries(corporations),
    alliances: Object.fromEntries(alliances),
  };
  if (stateKey) {
    liveMapCache = built;
    liveMapAtMs = now;
    liveMapProfilesRef = profiles;
    liveMapCharReaderRef = readSharedCharacterRecord;
    liveMapStateKey = stateKey;
  }
  return built;
}

// Corporations the operator can manage on the map: every corporation with a
// roster bot, online pilot or claim, with a name search for the rest.
function listMapCorporations(query = "") {
  const corporations = new Map();
  const botCounts = new Map();
  const { readSharedCharacterRecord } = require("../character/characterState");
  for (const profile of require("./playerBotRuntime").listBotProfiles()) {
    const character = readSharedCharacterRecord(Math.trunc(num(profile.characterID))) || {};
    const id = Math.trunc(num(character.corporationID ?? profile.corporationID));
    if (id) botCounts.set(id, (botCounts.get(id) || 0) + 1);
  }
  const ids = new Set(botCounts.keys());
  try {
    for (const session of require("../chat/sessionRegistry").getSessions()) {
      const id = Math.trunc(num(session && (session.corporationID || session.corpid)));
      if (id && !session._playerBotActor) ids.add(id);
    }
  } catch (_) { /* sessions unavailable */ }
  try { for (const id of Object.keys(require("./playerBotTerritoryClaimsRuntime").getClaims())) ids.add(Number(id)); } catch (_) { /* none */ }
  const text = String(query || "").trim();
  if (text) {
    try {
      const found = require("../corporation/corporationState").findCorporationByName(text);
      const id = Math.trunc(num(found && (found.corporationID || found)));
      if (id) ids.add(id);
    } catch (_) { /* not found */ }
    if (/^\d+$/.test(text)) ids.add(Number(text));
  }
  const state = require("../corporation/corporationState");
  let territory = null;
  try { territory = require("./playerBotTerritoryClaimsRuntime"); } catch (_) { territory = null; }
  const out = [];
  for (const id of ids) {
    if (state.isNpcCorporationID && state.isNpcCorporationID(id)) continue;
    const record = state.getCorporationRecord(id);
    if (!record) continue;
    let hq = []; // null-sec systems with its anchored Upwell stations
    if (territory) {
      try { hq = territory.anchorSystems(id); } catch (_) { hq = []; }
    }
    out.push([id, String(record.corporationName || `Corporation ${id}`), botCounts.get(id) || 0, hq]);
  }
  out.sort((a, b) => a[1].localeCompare(b[1]));
  return { corporations: out };
}

module.exports = { buildStaticMap, buildLiveMap, listMapCorporations };
