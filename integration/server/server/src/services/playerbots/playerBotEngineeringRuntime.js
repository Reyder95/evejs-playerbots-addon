"use strict";

// Where a bot corporation's builders work (Indra, 2026-12-06): the
// corporation's own engineering complex (Raitaru, Azbel, Sotiyo) nearest its
// headquarters, with a manufacturing service module online. The complex is
// the industry hub: blueprints, materials and deliveries go to the
// corporation's office there. A corporation without one builds a Raitaru
// first (playerBotStructureRuntime) and its builders wait; the floor calls
// in other pilots meanwhile.

const ENGINEERING_TYPE_IDS = Object.freeze([35825, 35826, 35827]); // Raitaru, Azbel, Sotiyo
const RAITARU_TYPE_ID = 35825;
const MANUFACTURING_MODULE_TYPE_ID = 35878; // Standup Manufacturing Plant I
const CACHE_MS = 60_000;

function lazy(path) {
  let value = null;
  return () => value || (value = require(path));
}

const deps = {
  structures: lazy("../structure/structureState"),
  modules: lazy("../structure/structureServiceModules"),
  constants: lazy("../structure/structureConstants"),
  space: lazy("./playerBotSpaceRuntime"),
  deposit: lazy("./playerBotCorpDepositRuntime"),
  world: lazy("../../space/worldData"),
  now: () => Date.now(),
};

const cache = new Map(); // corporationID -> { at, complex }

function positive(value) {
  const number = Math.trunc(Number(value));
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function headquartersStationID(corporationID) {
  try {
    const depot = deps.deposit().resolveDepot(corporationID);
    return depot ? positive(depot.stationID) : 0;
  } catch (_) { return 0; }
}

function systemOf(locationID) {
  const world = deps.world();
  const place = (world.getStationByID && world.getStationByID(locationID)) ||
    (world.getStructureByID && world.getStructureByID(locationID)) || null;
  return positive(place && (place.solarSystemID || place.systemID));
}

function jumps(fromSystemID, toSystemID) {
  if (!fromSystemID || !toSystemID) return Infinity;
  if (fromSystemID === toSystemID) return 0;
  try {
    const route = deps.space().findStargateRoute(fromSystemID, toSystemID);
    return route && route.success ? Math.max(0, route.systemIDs.length - 1) : Infinity;
  } catch (_) { return Infinity; }
}

// The manufacturing service is online: the service state says so and an
// online module provides it (the same test the structure runtime uses).
function manufacturingOnline(structure) {
  const modules = deps.modules();
  const online = deps.constants().STRUCTURE_SERVICE_STATE.ONLINE;
  const serviceIDs = modules.getStructureServiceIDsForModuleType(MANUFACTURING_MODULE_TYPE_ID) || [];
  return serviceIDs.some((serviceID) =>
    Number(structure.serviceStates && structure.serviceStates[String(serviceID)]) === Number(online) &&
    (modules.listOnlineStructureServiceModules(structure.structureID) || []).some((module) =>
      (modules.getStructureServiceIDsForModuleType(module.typeID) || []).includes(Number(serviceID))));
}

function ownedComplexes(corporationID) {
  const structures = deps.structures();
  let owned = [];
  try { owned = structures.listOwnedStructures(corporationID, { refresh: false }) || []; } catch (_) { owned = []; }
  return owned.filter((structure) => structure && ENGINEERING_TYPE_IDS.includes(positive(structure.typeID)) &&
    !structure.destroyedAt && !structure.unanchoring);
}

// The corporation's working engineering complex nearest its headquarters,
// or null. { structureID, solarSystemID, typeID, jumps }.
function complexFor(corporationID, { refresh = false } = {}) {
  const id = positive(corporationID);
  if (!id) return null;
  const now = deps.now();
  const known = cache.get(id);
  if (!refresh && known && now - known.at < CACHE_MS) return known.complex;
  const structures = deps.structures();
  const hqSystemID = systemOf(headquartersStationID(id));
  const working = ownedComplexes(id).filter((structure) => {
    try {
      return structure.hasQuantumCore === true && structures.isDockingServiceOnline(structure) && manufacturingOnline(structure);
    } catch (_) { return false; }
  }).map((structure) => ({
    structureID: positive(structure.structureID),
    solarSystemID: positive(structure.solarSystemID),
    typeID: positive(structure.typeID),
    jumps: jumps(hqSystemID, positive(structure.solarSystemID)),
  })).sort((left, right) => left.jumps - right.jumps || left.structureID - right.structureID);
  const complex = working[0] || null;
  cache.set(id, { at: now, complex });
  return complex;
}

// Whether the corporation owns an engineering complex at all (online or
// still being built, cored or fitted): a second one is not bought.
function hasComplex(corporationID) {
  return ownedComplexes(positive(corporationID)).length > 0;
}

function forget(corporationID) {
  if (corporationID === undefined) cache.clear();
  else cache.delete(positive(corporationID));
}

module.exports = {
  ENGINEERING_TYPE_IDS,
  RAITARU_TYPE_ID,
  MANUFACTURING_MODULE_TYPE_ID,
  complexFor,
  hasComplex,
  headquartersStationID,
  forget,
  _testing: { deps, cache },
};
