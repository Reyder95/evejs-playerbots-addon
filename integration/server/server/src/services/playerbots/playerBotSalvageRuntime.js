"use strict";

// After a battle: a mobile tractor unit gathers the loot and a salvager
// salvages the wrecks (Luna, 2026-12-07).
//
// 1. A ratter carries a mobile tractor unit (any of the group: the Mobile
//    Tractor Unit, 'Packrat', 'Magpie', Consortium or Mobile Sanguine
//    Harvester), bought at its base before it undocks for an anomaly.
// 2. When the anomaly is cleared it drops the unit near the wrecks, waits
//    while the unit tractors every wreck in range and empties it, then flies
//    to the unit, takes its contents into the hold and scoops it back.
// 3. As the unit goes down it calls a corpmate to salvage: an idle pilot
//    docked within five jumps in a ship with salvagers. It warps to the unit,
//    tractors and salvages each wreck on grid, then takes the salvage home.
//    When nobody in the corporation has a salvage ship, one idle pilot buys
//    one (Settings > Ship fits: salvage), at most every six hours.
//
// Without a unit aboard (or when it cannot be dropped there) the ratter loots
// the wrecks itself, as before.

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  itemStore: lazy("../inventory/itemStore"),
  registry: lazy("../inventory/itemTypeRegistry"),
  fitting: lazy("../fitting/liveFittingState"),
  characters: lazy("../character/characterState"),
  wallet: lazy("../account/walletState"),
  economy: lazy("./playerBotEconomyRuntime"),
  inventory: lazy("./playerBotInventoryRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  bots: lazy("./playerBotRuntime"),
  homeBase: lazy("./playerBotHomeBaseRuntime"),
  nativeWrecks: lazy("../../space/npc/nativeNpcStore"),
  shipService: () => (shipService ||= new (require("../ship/shipService"))()),
  dogma: () => (dogmaService ||= new (require("../dogma/dogmaService"))()),
  logger: lazy("../../utils/logger"),
  effects: lazy("../../space/runtime/moduleActivationEffectRecord"),
  config: lazy("./playerBotConfigurationRuntime"),
};

// Settings > Work: "Tractor units and salvagers".
function enabled() {
  try { return deps.config().setting("salvageEnabled", true) !== false; } catch (_) { return true; }
}
let shipService = null;
let dogmaService = null;

const MTU_GROUP = 1250; // Mobile Tractor Unit
const MTU_NAMES = Object.freeze(["Mobile Tractor Unit", "'Packrat' Mobile Tractor Unit", "'Magpie' Mobile Tractor Unit", "Mobile Sanguine Harvester"]);
const MTU_RANGE = 125_000;
const MTU_REACH = 2_000; // to take its contents and scoop it
const MTU_WAIT_MAX_MS = 15 * 60_000;
const MIN_WRECKS_FOR_MTU = 2;
const MARKUP = 1.2;
const CARGO_FLAG = 5;
const SALVAGER = /Salvager/i;
const TRACTOR = /Tractor Beam/i;
const SALVAGE_JUMPS = 5;
const REQUEST_TTL_MS = 30 * 60_000;
const OUTFIT_EVERY_MS = 6 * 60 * 60_000;
const SALVAGE_MAX_MS = 40 * 60_000;
const DISPATCH_EVERY_MS = 30_000;

const requests = new Map(); // key -> { key, corporationID, systemID, anchorID, siteInstanceID, at, assignedID }
const outfittedAt = new Map(); // corporationID -> ms

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function typeInfo(typeID) {
  try { return deps.registry().resolveItemByTypeID(positive(typeID)) || {}; } catch (_) { return {}; }
}

function isTractorUnit(item) {
  const info = typeInfo(item && item.typeID);
  return positive(info.groupID) === MTU_GROUP || /Mobile Tractor Unit|Mobile Sanguine Harvester/i.test(String(info.name || ""));
}

function character(characterID) {
  try { return deps.characters().getCharacterRecord(positive(characterID)) || {}; } catch (_) { return {}; }
}

function shipCargo(bot, shipID) {
  try { return deps.itemStore().listCharacterItems(positive(bot.characterID), { locationID: positive(shipID), flagID: CARGO_FLAG }) || []; } catch (_) { return []; }
}

function tractorUnitAboard(bot, shipID) {
  return shipCargo(bot, shipID).find(isTractorUnit) || null;
}

// ------------------------------------------------------------- stocking

let unitTypes = null;
function tractorUnitTypes() {
  if (unitTypes) return unitTypes;
  unitTypes = [];
  for (const name of MTU_NAMES) {
    try {
      const hit = deps.registry().resolveItemByName(name, { exactOnly: true });
      if (hit && hit.success && positive(hit.match.typeID)) unitTypes.push({ typeID: positive(hit.match.typeID), name, volume: Number(hit.match.volume) || 100 });
    } catch (_) { /* not in this server's data */ }
  }
  return unitTypes;
}

// Docked before an anomaly: a pilot without a unit aboard buys one when it
// has the room and three times the price.
function stockTractorUnit(bot) {
  if (!enabled()) return null;
  const characterID = positive(bot && bot.characterID);
  const record = character(characterID);
  const shipID = positive(record.shipID);
  if (!shipID || !positive(record.stationID || record.structureID) || tractorUnitAboard(bot, shipID)) return null;
  const types = tractorUnitTypes();
  if (!types.length) return null;
  const pick = types[characterID % types.length];
  let free = 0;
  try { free = Number(deps.inventory().getCargoBayFree(bot)) || 0; } catch (_) { free = 0; }
  if (free < pick.volume + 1) return null;
  let price = 0;
  try { price = Number(deps.economy().getJitaReferencePrice(pick.typeID)) || 0; } catch (_) { price = 0; }
  price = Math.max(1_000_000, price) * MARKUP;
  let balance = 0;
  try { balance = Number((deps.wallet().getCharacterWallet(characterID) || {}).balance) || 0; } catch (_) { balance = 0; }
  if (balance < price * 3) return null;
  const store = deps.itemStore();
  const granted = store.grantItemsToOwnerLocation(characterID, shipID, store.ITEM_FLAGS.CARGO_HOLD, [{ itemType: pick.typeID, quantity: 1 }]);
  if (!granted || granted.success === false) return null;
  const cost = Math.round(price * 100) / 100;
  void Promise.resolve().then(() => deps.wallet().adjustCharacterBalanceAsync(characterID, -cost, { description: `Bought a ${pick.name}`.slice(0, 100) }, { source: "playerbot-salvage" })).catch(() => {});
  return { bought: pick.name, cost };
}

// ------------------------------------------------------------- the wrecks

function sceneEntities(scene) {
  const out = [];
  for (const map of [scene && scene.dynamicEntities, scene && scene.staticEntities]) {
    if (map instanceof Map) for (const entity of map.values()) out.push(entity);
  }
  return out;
}

function isWreck(entity) {
  return Boolean(entity && (entity.kind === "wreck" || entity.nativeNpcWreck === true));
}

function hasLoot(entity) {
  const id = positive(entity && entity.itemID);
  if (!id) return false;
  try { if ((deps.itemStore().listContainerItems(null, id) || []).length) return true; } catch (_) { /* native wreck below */ }
  try { return (deps.nativeWrecks().listNativeWreckItemsForWreck(id) || []).length > 0; } catch (_) { return false; }
}

function distance(left, right) {
  const a = left && left.position || {};
  const b = right && right.position || {};
  return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
}

function wrecksNear(scene, around, range) {
  return sceneEntities(scene).filter((entity) => isWreck(entity) && distance(entity, around) <= range);
}

// --------------------------------------------------------- the ratter's part

// Called each step of the anomaly's loot stage. Returns a step result while
// the unit works, or null when the ratter should loot by hand (no unit, the
// drop failed, or the unit is back aboard).
function siteLootStep(operation, bot, kit, context) {
  const { scene, entity, session, wrecks = [] } = context;
  if (!scene || !entity || !session) return null;
  // One unit per site: a new site starts over.
  if (operation.tractorUnit && positive(operation.tractorUnit.siteInstanceID) !== positive(operation.siteInstanceID)) delete operation.tractorUnit;
  if (!operation.tractorUnit && !enabled()) operation.tractorUnit = { skip: true, reason: "off in settings", siteInstanceID: positive(operation.siteInstanceID) };
  const unit = operation.tractorUnit || null;
  if (unit && (unit.skip || unit.done)) return null;
  const space = deps.space();
  const state = space.getSpaceState(bot);
  const now = Date.now();

  if (!unit) {
    const aboard = tractorUnitAboard(bot, positive(entity.itemID));
    const loaded = wrecks.filter(hasLoot);
    if (!aboard || loaded.length < MIN_WRECKS_FOR_MTU) {
      operation.tractorUnit = { skip: true, reason: aboard ? "few wrecks" : "no unit aboard", siteInstanceID: positive(operation.siteInstanceID) };
      return null;
    }
    // Next to the wrecks, then drop it.
    const nearest = loaded.slice().sort((a, b) => distance(entity, a) - distance(entity, b))[0];
    const far = distance(entity, nearest);
    if (far > 150_000) {
      const warped = space.warp(bot, positive(nearest.itemID));
      return { delayMs: warped && warped.success ? 15_000 : 20_000 };
    }
    if (far > 30_000) {
      space.approach(bot, positive(nearest.itemID), 10_000);
      return { delayMs: 10_000 };
    }
    let launched = 0;
    let error = "";
    try {
      const result = deps.shipService().Handle_LaunchFromShip([[Number(aboard.itemID)]], session, {});
      launched = positive(Array.isArray(result) && Array.isArray(result[0]) ? result[0][0] : 0);
      if (!launched) error = JSON.stringify(Array.isArray(result) ? result[1] : result).slice(0, 120);
    } catch (cause) { error = String(cause && cause.message || cause).slice(0, 120); }
    if (!launched) {
      operation.tractorUnit = { skip: true, reason: `drop refused: ${error || "unknown"}`, siteInstanceID: positive(operation.siteInstanceID) };
      kit.record(operation, `Could not drop the mobile tractor unit (${error || "refused"}); looting the wrecks by hand.`);
      return null;
    }
    operation.tractorUnit = { id: launched, typeID: positive(aboard.typeID), at: now, emptyChecks: 0, siteInstanceID: positive(operation.siteInstanceID) };
    kit.record(operation, `Dropped a mobile tractor unit by ${loaded.length} wreck(s); waiting for it to gather the loot.`);
    try { requestSalvager(bot, positive(scene.systemID), launched, positive(operation.siteInstanceID)); } catch (_) { /* salvage is a bonus */ }
    kit.save(operation);
    return { delayMs: 15_000 };
  }

  const unitEntity = scene.getEntityByID(positive(unit.id));
  if (!unitEntity) {
    unit.done = true;
    kit.record(operation, "The mobile tractor unit is gone; looting what is left by hand.");
    kit.save(operation);
    return null;
  }
  if (!unit.emptying) {
    const waiting = wrecksNear(scene, unitEntity, MTU_RANGE).filter(hasLoot).length;
    unit.emptyChecks = waiting ? 0 : (Number(unit.emptyChecks) || 0) + 1;
    if (unit.emptyChecks < 2 && now - Number(unit.at) < MTU_WAIT_MAX_MS) {
      // Wait by the unit.
      if ((state.distanceTo(positive(unit.id)) ?? Infinity) > 10_000) space.approach(bot, positive(unit.id), 2_000);
      kit.save(operation);
      return { delayMs: 15_000 };
    }
    unit.emptying = true;
    kit.record(operation, "The tractor unit has gathered the loot; emptying it.");
  }
  const reach = state.distanceTo(positive(unit.id));
  if (!Number.isFinite(reach) || reach > MTU_REACH) {
    space.approach(bot, positive(unit.id), 1_000);
    kit.save(operation);
    return { delayMs: 8_000 };
  }
  const taken = deps.inventory().loadFromContainer(bot, positive(unit.id));
  if (Number(taken.moved) > 0) {
    operation.unitsCollected = Number(operation.unitsCollected || 0) + Number(taken.moved);
    kit.record(operation, `Took ${taken.moved} item(s) out of the mobile tractor unit${Number(taken.remaining) > 0 ? `; ${taken.remaining} stack(s) did not fit` : ""}.`);
  }
  let scooped = false;
  let error = "";
  try {
    deps.shipService().Handle_Scoop([positive(unit.id)], session, {});
    scooped = !scene.getEntityByID(positive(unit.id));
  } catch (cause) { error = String(cause && cause.message || cause).slice(0, 120); }
  if (!scooped && (Number(unit.scoopTries) || 0) < 3) {
    unit.scoopTries = (Number(unit.scoopTries) || 0) + 1;
    kit.save(operation);
    return { delayMs: 5_000 };
  }
  unit.done = true;
  // Wrecks the unit emptied need no visit; the salvager takes them.
  const emptied = wrecks.filter((wreck) => !hasLoot(wreck)).map((wreck) => positive(wreck.itemID)).filter(Boolean);
  operation.siteLootWreckIDs = [...new Set([...(operation.siteLootWreckIDs || []), ...emptied])].slice(-500);
  kit.record(operation, scooped ? "Scooped the mobile tractor unit back into the hold." : `Could not scoop the mobile tractor unit (${error || "refused"}); leaving it.`);
  kit.save(operation);
  return null;
}

// ------------------------------------------------------- the salvager's part

function fittedWithSalvagers(characterID, shipID) {
  try {
    return (deps.fitting().getFittedModuleItems(positive(characterID), positive(shipID)) || [])
      .some((item) => SALVAGER.test(String(typeInfo(item.typeID).name || "")));
  } catch (_) { return false; }
}

function hasSalvageFit(bot) {
  return fittedWithSalvagers(bot.characterID, character(bot.characterID).shipID);
}

// A salvage ship the pilot keeps in the hangar where it is docked.
function salvageHullInHangar(bot) {
  const record = character(bot.characterID);
  const stationID = positive(record.stationID || record.structureID);
  if (!stationID) return null;
  let ships = [];
  try { ships = deps.inventory().listHangar(bot, stationID) || []; } catch (_) { ships = []; }
  return ships.find((item) => Number(item.categoryID ?? typeInfo(item.typeID).categoryID) === 6 && Number(item.singleton) > 0 &&
    positive(item.itemID) !== positive(record.shipID) && fittedWithSalvagers(bot.characterID, item.itemID)) || null;
}

function requestSalvager(bot, systemID, anchorID, siteInstanceID = 0) {
  if (!enabled()) return null;
  const corporationID = positive(bot && bot.corporationID);
  if (!corporationID || !positive(systemID)) return null;
  const key = `${corporationID}:${positive(systemID)}:${positive(anchorID)}`;
  if (!requests.has(key)) requests.set(key, { key, corporationID, systemID: positive(systemID), anchorID: positive(anchorID), siteInstanceID: positive(siteInstanceID), at: Date.now(), assignedID: 0, requesterID: positive(bot.characterID) });
  return requests.get(key);
}

function roster() {
  try { const runtime = deps.bots(); return (typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots()) || []; } catch (_) { return []; }
}

function jumps(from, to) {
  try { return Number(deps.homeBase().jumpsBetween(positive(from), positive(to))); } catch (_) { return Infinity; }
}

function idle(bot) {
  try {
    const ops = deps.operations();
    return !(typeof ops.hasActiveOperation === "function" ? ops.hasActiveOperation(bot.characterID) : ops.getOperation(bot.characterID));
  } catch (_) { return false; }
}

// Every 30 seconds: an open request gets the nearest idle corpmate in a
// salvage ship; with none, one idle pilot buys a salvage ship.
let lastDispatchAt = 0;
function dispatch(now = Date.now()) {
  if (now - lastDispatchAt < DISPATCH_EVERY_MS) return 0;
  lastDispatchAt = now;
  if (!enabled()) { requests.clear(); return 0; }
  let started = 0;
  for (const [key, request] of requests) {
    if (now - request.at > REQUEST_TTL_MS) { requests.delete(key); continue; }
    if (request.assignedID) continue;
    const nearby = roster().filter((bot) => positive(bot.corporationID) === request.corporationID && positive(bot.characterID) !== request.requesterID && idle(bot))
      .map((bot) => ({ bot, record: character(bot.characterID) }))
      .filter(({ record }) => positive(record.stationID || record.structureID) && jumps(record.solarSystemID, request.systemID) <= SALVAGE_JUMPS)
      .sort((a, b) => jumps(a.record.solarSystemID, request.systemID) - jumps(b.record.solarSystemID, request.systemID));
    const salvager = nearby.find(({ bot }) => hasSalvageFit(bot) || salvageHullInHangar(bot));
    if (salvager) {
      const result = deps.operations().startSalvage(salvager.bot.characterName, request);
      if (result && result.success) { request.assignedID = positive(salvager.bot.characterID); started += 1; }
      continue;
    }
    if (nearby.length && now - Number(outfittedAt.get(request.corporationID) || 0) > OUTFIT_EVERY_MS) {
      outfittedAt.set(request.corporationID, now);
      try { deps.operations().startShipUpgrade(nearby[0].bot.characterName, "salvage", { autonomous: true }); } catch (_) { /* next time */ }
    }
  }
  return started;
}

// The salvage job: to the system, undock, warp to the unit (or a wreck),
// tractor and salvage every wreck on grid, then home with the salvage.
async function advanceSalvage(operation, bot, kit) {
  const space = deps.space();
  const record = character(bot.characterID);
  operation.homeStationID ||= positive(record.stationID || record.structureID);
  // Docked in another ship with a salvage ship in the hangar: board it.
  if (positive(record.stationID || record.structureID) && !hasSalvageFit(bot) && !operation.boardedSalvageShip) {
    const hull = salvageHullInHangar(bot);
    operation.boardedSalvageShip = true;
    if (hull) {
      try { deps.operations().boardShip(bot, hull); kit.record(operation, "Boarded the salvage ship."); } catch (_) { /* goes as it is */ }
      kit.save(operation);
      return { delayMs: 3_000 };
    }
  }
  if (Date.now() - Date.parse(operation.createdAt || new Date().toISOString()) > SALVAGE_MAX_MS && operation.stage !== "return") {
    operation.stage = "return";
    kit.record(operation, "Salvaging ran long; going home.");
  }
  if (operation.stage === "return") {
    const step = await kit.travelToStation(operation, bot, positive(operation.homeStationID));
    if (step) return step;
    let units = 0;
    try { units = Object.values(deps.inventory().unloadCargo(bot).unloaded || {}).reduce((sum, value) => sum + (Number(value) || 0), 0); } catch (_) { units = 0; }
    return kit.finish(operation, `Salvaged ${Number(operation.salvaged) || 0} wreck(s); unloaded ${units} item(s) at home.`);
  }
  if (positive(record.solarSystemID) !== positive(operation.targetSystemID)) {
    const step = kit.travelToSystem(operation, bot, positive(operation.targetSystemID));
    return step || { delayMs: 10_000 };
  }
  const state = space.getSpaceState(bot);
  if (!state.inSpace) {
    const undocked = space.undock(bot, { allowOverCapacityDeparture: true });
    return { delayMs: undocked && undocked.success ? 8_000 : 20_000 };
  }
  if (state.busy) return { delayMs: 5_000 };
  const attached = space.getActorSpace(bot);
  if (!attached || !attached.scene || !attached.entity) return { delayMs: 5_000 };
  const { scene, entity, session } = attached;
  const anchor = scene.getEntityByID(positive(operation.anchorID));
  const wrecks = sceneEntities(scene).filter((other) => isWreck(other) && distance(entity, other) <= 200_000)
    .sort((a, b) => distance(entity, a) - distance(entity, b));
  if (!wrecks.length) {
    const target = anchor || null;
    if (target && distance(entity, target) > 150_000 && !operation.warpedToAnchor) {
      operation.warpedToAnchor = true;
      space.warp(bot, positive(target.itemID));
      kit.save(operation);
      return { delayMs: 15_000 };
    }
    operation.emptyChecks = (Number(operation.emptyChecks) || 0) + 1;
    if (operation.emptyChecks >= 3) {
      operation.stage = "return";
      kit.record(operation, "No wrecks left to salvage; going home.");
    }
    kit.save(operation);
    return { delayMs: 10_000 };
  }
  operation.emptyChecks = 0;
  const nearest = wrecks[0];
  const far = distance(entity, nearest);
  if (far > 150_000) {
    space.warp(bot, positive(nearest.itemID));
    return { delayMs: 15_000 };
  }
  let modules = [];
  try { modules = deps.fitting().getFittedModuleItems(positive(bot.characterID), positive(entity.itemID)) || []; } catch (_) { modules = []; }
  const salvagers = modules.filter((item) => SALVAGER.test(String(typeInfo(item.typeID).name || "")));
  const tractors = modules.filter((item) => TRACTOR.test(String(typeInfo(item.typeID).name || "")));
  if (!salvagers.length) {
    operation.stage = "return";
    kit.record(operation, "No salvager fitted; going home.");
    kit.save(operation);
    return { delayMs: 5_000 };
  }
  const active = entity.activeModuleEffects instanceof Map ? entity.activeModuleEffects : new Map();
  const salvageReach = Math.max(1_000, Number(deps.fitting().getTypeAttributeValue(positive(salvagers[0].typeID), "maxRange")) || 5_000);
  const tractorReach = tractors.length ? Math.max(1_000, Number(deps.fitting().getTypeAttributeValue(positive(tractors[0].typeID), "maxRange")) || 20_000) : 0;
  // Tractor wrecks in reach but beyond the salvagers' reach, one per beam.
  const busyTargets = new Set([...active.values()].map((effect) => positive(effect && effect.targetID)));
  const pullable = wrecks.filter((wreck) => distance(entity, wreck) > salvageReach && distance(entity, wreck) <= tractorReach && !busyTargets.has(positive(wreck.itemID)));
  for (const beam of tractors) {
    if (active.get(Number(beam.itemID)) || !pullable.length) continue;
    const wreck = pullable.shift();
    activate(bot, session, beam, positive(wreck.itemID));
  }
  // Salvage the wrecks in reach, each salvager on its own wreck.
  const inReach = wrecks.filter((wreck) => distance(entity, wreck) <= salvageReach);
  if (!inReach.length) {
    space.approach(bot, positive(nearest.itemID), Math.max(500, salvageReach * 0.6));
    return { delayMs: 6_000 };
  }
  let running = 0;
  const free = inReach.filter((wreck) => !busyTargets.has(positive(wreck.itemID)));
  for (const salvager of salvagers) {
    if (active.get(Number(salvager.itemID))) { running += 1; continue; }
    const wreck = free.shift() || inReach[0];
    if (activate(bot, session, salvager, positive(wreck.itemID))) running += 1;
  }
  const before = Number(operation.lastWreckCount) || 0;
  if (before && wrecks.length < before) operation.salvaged = (Number(operation.salvaged) || 0) + (before - wrecks.length);
  operation.lastWreckCount = wrecks.length;
  kit.save(operation);
  return { delayMs: running ? 6_000 : 4_000 };
}

function activate(bot, session, item, targetID) {
  try { deps.space().lockTarget(bot, targetID); } catch (_) { /* locking */ }
  try {
    const record = deps.effects().resolveDefaultActivationEffect(positive(item.typeID));
    deps.dogma().Handle_Activate([Number(item.itemID), String(record && record.name || ""), Number(targetID), null], session);
    return true;
  } catch (_) { return false; }
}

function status() {
  return [...requests.values()].map((request) => ({ ...request }));
}

module.exports = {
  advanceSalvage,
  dispatch,
  requestSalvager,
  siteLootStep,
  stockTractorUnit,
  status,
  isTractorUnit,
  _testing: { deps, requests, outfittedAt, hasLoot, wrecksNear, hasSalvageFit, reset() { requests.clear(); outfittedAt.clear(); unitTypes = null; lastDispatchAt = 0; shipService = null; dogmaService = null; } },
};
