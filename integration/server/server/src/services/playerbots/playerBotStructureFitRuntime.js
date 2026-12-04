"use strict";

// A fit for the corporation's headquarters structure, kept by its HQ steward
// (playerBotHqStewardRuntime), tailored to the kind of structure:
//   weapons and defence  missile and guided-bomb launchers, point defence,
//                        an anti-capital launcher on large structures, a web,
//                        a scrambler and a target painter, damage upgrades,
//                        and ammunition for each launcher;
//   services             citadels: market and cloning; engineering complexes:
//                        manufacturing, research and invention (a capital
//                        shipyard on a Sotiyo); refineries: reprocessing, a
//                        moon drill and a reactor.
// As many of each as the structure has slots for. One part a pass:
//   1. a part in the steward's cargo is fitted through the inventory broker,
//      as a player docked in the structure would fit it;
//   2. a part in the steward's hangar there, or in the corporation's hangars
//      at the structure, is loaded into its cargo;
//   3. a part nobody has: with GM assistance on it is issued to the steward;
//      otherwise it goes on the corporation's Industry queue (built, or
//      bought when it cannot be built), and is fitted once it arrives.
// Service modules are brought online through the structure's own service
// authority (they need fuel in the fuel bay). Every refusal is logged once
// an hour with the server's reason. EVEJS_PLAYER_BOTS_STRUCTURE_FIT=0 turns
// it off.

const EVERY_MS = 2 * 60_000;
const LOG_EVERY_MS = 60 * 60_000;
const HI = [27, 28, 29, 30, 31, 32, 33, 34];
const MED = [19, 20, 21, 22, 23, 24, 25, 26];
const LOW = [11, 12, 13, 14, 15, 16, 17, 18];
const SERVICE = [164, 165, 166, 167, 168, 169, 170, 171];
const CARETAKER_ROLE = 2048n;

const WEAPONS = ["Standup Multirole Missile Launcher I", "Standup Guided Bomb Launcher I", "Standup Point Defense Battery I"];
const LARGE_WEAPONS = ["Standup Anticapital Missile Launcher I"];
const MIDS = ["Standup Stasis Webifier I", "Standup Warp Scrambler I", "Standup Target Painter I"];
const LOWS = ["Standup Ballistic Control System I", "Standup Missile Guidance Enhancer I"];
const AMMO = Object.freeze({
  "Standup Multirole Missile Launcher I": ["Standup Cruise Missile", "Standup Heavy Missile", "Standup Light Missile"],
  "Standup Guided Bomb Launcher I": ["Standup Heavy Guided Bomb", "Standup Light Guided Bomb"],
  "Standup Anticapital Missile Launcher I": ["Standup Super-heavy Torpedo", "Standup XL Cruise Missile"],
});
const AMMO_UNITS = 200;
const SERVICES = Object.freeze({
  citadel: ["Standup Market Hub I", "Standup Cloning Center I"],
  engineering: ["Standup Manufacturing Plant I", "Standup Research Lab I", "Standup Invention Lab I"],
  refinery: ["Standup Reprocessing Facility I", "Standup Moon Drill I", "Standup Composite Reactor I"],
});

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  registry: lazy("../inventory/itemTypeRegistry"),
  itemStore: lazy("../inventory/itemStore"),
  fitting: lazy("../fitting/liveFittingState"),
  structures: lazy("../structure/structureState"),
  serviceModules: lazy("../structure/structureServiceModules"),
  inventory: lazy("./playerBotInventoryRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  characters: lazy("../character/characterState"),
  corpRuntime: lazy("../corporation/corporationRuntimeState"),
  chains: lazy("./playerBotIndustryChainRuntime"),
  settings: lazy("./playerBotConfigurationRuntime"),
  logger: lazy("../../utils/logger"),
};
const lastPass = new Map(); // structureID -> ms
const logged = new Map(); // key -> ms
const stats = { passes: 0, fitted: 0, loaded: 0, issued: 0, queued: 0, onlined: 0, refused: 0, lastNote: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_STRUCTURE_FIT || "1").trim() !== "0";
}

function gmAssist() {
  try { return deps.settings().getSettings().gmAssistEnabled === true; } catch (_) { return false; }
}

function note(key, line) {
  stats.lastNote = String(line).slice(0, 240);
  const now = Date.now();
  if (now - Number(logged.get(key) || 0) < LOG_EVERY_MS) return;
  logged.set(key, now);
  if (logged.size > 2_000) logged.delete(logged.keys().next().value);
  try { deps.logger().info(`[PlayerBots] Structure fit: ${line}`); } catch (_) { /* logging is a bonus */ }
}

function typeByName(name) {
  try {
    const found = deps.registry().resolveItemByName(name);
    return found && found.success && found.match ? found.match : null;
  } catch (_) { return null; }
}

function typeName(typeID) {
  try { return String((deps.registry().resolveItemByTypeID(positive(typeID)) || {}).name || `type ${typeID}`); } catch (_) { return `type ${typeID}`; }
}

function kindOf(structureName) {
  if (/Astrahus|Fortizar|Keepstar/i.test(structureName)) return "citadel";
  if (/Raitaru|Azbel|Sotiyo/i.test(structureName)) return "engineering";
  if (/Athanor|Tatara/i.test(structureName)) return "refinery";
  return "";
}

function slotCount(typeID, attribute, fallback) {
  try {
    const value = Math.trunc(Number(deps.fitting().getTypeAttributeValue(positive(typeID), attribute)) || 0);
    return value > 0 ? Math.min(8, value) : fallback;
  } catch (_) { return fallback; }
}

// The fit this kind of structure wants: [{ typeID, name, rack, ammoFor? }].
function desiredFit(structureTypeID) {
  const name = typeName(structureTypeID);
  const kind = kindOf(name);
  if (!kind) return [];
  const large = /Fortizar|Keepstar|Azbel|Sotiyo|Tatara/i.test(name);
  const parts = [];
  const add = (names, rack, slots) => {
    let used = 0;
    for (const partName of names) {
      if (used >= slots) break;
      const type = typeByName(partName);
      if (!type) continue;
      parts.push({ typeID: positive(type.typeID), name: partName, rack });
      used += 1;
    }
  };
  add([...(large ? LARGE_WEAPONS : []), ...WEAPONS], "hi", slotCount(structureTypeID, "hiSlots", 3));
  add(MIDS, "med", slotCount(structureTypeID, "medSlots", 3));
  add(LOWS, "low", slotCount(structureTypeID, "lowSlots", 2));
  const services = [...SERVICES[kind], ...(/Sotiyo/i.test(name) ? ["Standup Capital Shipyard I"] : [])];
  add(services, "service", slotCount(structureTypeID, "serviceSlots", kind === "citadel" ? 3 : 3));
  // Ammunition for each launcher in the fit: the first kind this server has.
  for (const part of parts.filter((entry) => AMMO[entry.name])) {
    for (const ammoName of AMMO[part.name]) {
      const ammo = typeByName(ammoName);
      if (!ammo) continue;
      parts.push({ typeID: positive(ammo.typeID), name: ammoName, rack: "ammo", ammoFor: part.typeID, quantity: AMMO_UNITS });
      break;
    }
  }
  return parts;
}

function fittedItems(structureID) {
  const flags = new Set([...HI, ...MED, ...LOW, ...SERVICE]);
  try { return (deps.itemStore().listContainerItems(null, positive(structureID), null) || []).filter((item) => item && flags.has(Number(item.flagID))); } catch (_) { return []; }
}

function unitsOf(item) {
  try { return Number(deps.inventory().unitsOf(item)) || 0; } catch (_) { return Number(item && (item.quantity || item.stacksize)) || 1; }
}

function stewardSession(bot) {
  const session = deps.space().getActorSession(bot);
  // The steward keeps the station: it holds the Station Manager role while it does.
  for (const field of ["corprole", "rolesAtAll", "rolesAtBase", "rolesAtHQ", "rolesAtOther"]) {
    try { session[field] = BigInt(session[field] || 0) | CARETAKER_ROLE; } catch (_) { session[field] = CARETAKER_ROLE; }
  }
  return session;
}

function officeID(corporationID, structureID) {
  try {
    const offices = deps.corpRuntime().getCorporationOffices(positive(corporationID)) || [];
    const office = (Array.isArray(offices) ? offices : Object.values(offices)).find((entry) => entry && positive(entry.stationID) === positive(structureID) && !entry.impounded);
    return office ? positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID) : 0;
  } catch (_) { return 0; }
}

// Bring one missing part a step closer. Returns a short word for what happened.
function advancePart(bot, structure, part, fitted) {
  const store = deps.itemStore();
  const inventory = deps.inventory();
  const structureID = positive(structure.structureID || structure.itemID);
  const session = stewardSession(bot);
  const shipID = positive(session.shipID);
  const botID = positive(bot.characterID);
  const wanted = part.quantity || 1;
  // 1. In the cargo: fit it (ammunition goes into its launcher's slot).
  const cargo = (store.listCharacterItems(botID, { locationID: shipID, flagID: store.ITEM_FLAGS.CARGO_HOLD }) || [])
    .find((item) => positive(item.typeID) === part.typeID);
  if (cargo) {
    let flagID = 0;
    if (part.rack === "ammo") {
      const launcher = fitted.find((item) => positive(item.typeID) === part.ammoFor);
      if (!launcher) return "waiting-for-launcher";
      flagID = Number(launcher.flagID);
    } else {
      const rack = part.rack === "hi" ? HI : part.rack === "med" ? MED : part.rack === "low" ? LOW : SERVICE;
      const taken = new Set(fitted.map((item) => Number(item.flagID)));
      flagID = rack.find((flag) => !taken.has(flag)) || 0;
      if (!flagID) return "no-free-slot";
    }
    const moved = inventory.moveCargoToStructure(bot, positive(cargo.itemID), structureID, flagID, part.rack === "ammo" ? Math.min(unitsOf(cargo), wanted) : 1, { fittingSlots: true });
    if (moved && moved.success) {
      stats.fitted += 1;
      note(`${structureID}:fit:${part.typeID}`, `${bot.characterName} fitted ${part.name} to ${structure.itemName || structure.name || structureID}.`);
      if (part.rack === "service") {
        try {
          const module = store.findItemById(positive(cargo.itemID));
          const online = deps.serviceModules().tryAutoOnlineFittedStructureServiceModule(structureID, module);
          if (online && online.success) stats.onlined += 1;
          else note(`${structureID}:online:${part.typeID}`, `${part.name} is fitted but not online yet (${online && online.errorMsg || "needs fuel"}).`);
        } catch (_) { /* onlined by the structure's own service pass */ }
      }
      return "fitted";
    }
    stats.refused += 1;
    note(`${structureID}:refused:${part.typeID}`, `${part.name} could not be fitted to ${structureID}: ${moved && moved.message || "refused"}`);
    return "refused";
  }
  // 2. In the steward's hangar here, or the corporation's hangars here: into the cargo.
  const hangar = (inventory.listHangar(bot, structureID, part.typeID) || [])[0];
  if (hangar) {
    const loaded = inventory.loadToCargo(bot, positive(hangar.itemID), Math.min(unitsOf(hangar), wanted));
    if (loaded && loaded.success) { stats.loaded += 1; return "loaded"; }
    note(`${structureID}:load:${part.typeID}`, `${part.name} could not be loaded into the steward's cargo: ${loaded && loaded.message || "refused"}`);
    return "refused";
  }
  const office = officeID(bot.corporationID, structureID);
  if (office) {
    let corpItem = null;
    for (let flag = 115; flag <= 121 && !corpItem; flag += 1) {
      corpItem = (store.listContainerItems(positive(bot.corporationID), office, flag) || []).find((item) => positive(item.typeID) === part.typeID) || null;
    }
    if (corpItem) {
      const take = Math.min(unitsOf(corpItem), wanted);
      const moved = store.transferItemToOwnerLocationIdempotent(positive(corpItem.itemID), botID, shipID, store.ITEM_FLAGS.CARGO_HOLD,
        take < unitsOf(corpItem) ? take : null,
        { receiptKey: `playerbot-structure-fit:${structureID}:${corpItem.itemID}:${Date.now()}`, fingerprint: { itemID: positive(corpItem.itemID), to: botID, shipID } });
      if (moved && moved.success) { stats.loaded += 1; return "loaded"; }
      note(`${structureID}:take:${part.typeID}`, `${part.name} could not be taken from the corporation hangar: ${moved && (moved.errorMsg || moved.message) || "refused"}`);
      return "refused";
    }
  }
  // 3. Nobody has it: issue it with GM assistance, else build or buy it.
  if (gmAssist()) {
    const granted = store.grantItemsToCharacterLocation(botID, structureID, store.ITEM_FLAGS.HANGAR, [{ typeID: part.typeID, quantity: wanted }]);
    if (granted && granted.success !== false) { stats.issued += 1; return "issued"; }
  }
  try {
    const chains = deps.chains();
    const open = chains.getQueue(positive(bot.corporationID)).some((entry) => entry.typeID === part.typeID && entry.status !== "done");
    if (!open) {
      const queued = chains.queueAdd(positive(bot.corporationID), String(part.typeID), wanted, { setBy: "steward", fit: "HQ structure fit" });
      if (queued && queued.success) { stats.queued += 1; return "queued"; }
      note(`${structureID}:queue:${part.typeID}`, `${part.name} could not be queued for building: ${queued && queued.message || "refused"}`);
      return "refused";
    }
  } catch (_) { /* tried again next pass */ }
  return "waiting-for-build";
}

// One pass for a steward docked in its corporation's headquarters structure.
function pass(bot, depot, now = Date.now()) {
  if (!enabled() || !bot || !depot || depot.kind !== "structure") return null;
  const structureID = positive(depot.stationID);
  if (now - Number(lastPass.get(structureID) || 0) < EVERY_MS) return null;
  lastPass.set(structureID, now);
  if (lastPass.size > 2_000) lastPass.delete(lastPass.keys().next().value);
  stats.passes += 1;
  const character = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
  if (positive(character.structureID || character.stationID) !== structureID) return null;
  let structure = null;
  try { structure = deps.structures().getStructureByID(structureID, { refresh: false }); } catch (_) { structure = null; }
  if (!structure || positive(structure.ownerCorpID || structure.corporationID || structure.ownerID) !== positive(bot.corporationID)) return null;
  const plan = desiredFit(positive(structure.typeID));
  if (!plan.length) return { structureID, missing: 0 };
  const fitted = fittedItems(structureID);
  const have = new Map();
  for (const item of fitted) have.set(positive(item.typeID), (have.get(positive(item.typeID)) || 0) + 1);
  // Ammunition counts as present once any of it sits in the launcher's slot.
  const missing = plan.filter((part) => {
    if (part.rack === "ammo") {
      const launcher = fitted.find((item) => positive(item.typeID) === part.ammoFor);
      if (!launcher) return true;
      try { return !deps.fitting().getLoadedChargeByFlag(positive(structure.ownerID || bot.corporationID), structureID, launcher.flagID) &&
        !(deps.itemStore().listContainerItems(null, structureID, Number(launcher.flagID)) || []).some((item) => positive(item.typeID) === part.typeID); } catch (_) { return true; }
    }
    const count = have.get(part.typeID) || 0;
    if (count > 0) { have.set(part.typeID, count - 1); return false; }
    return true;
  });
  let result = "complete";
  // One part a pass; a part that is waiting lets the next one move.
  for (const part of missing) {
    try { result = advancePart(bot, structure, part, fitted); } catch (error) {
      result = "refused";
      note(`${structureID}:error:${part.typeID}`, `${part.name}: ${String(error && error.message || error).slice(0, 160)}`);
    }
    if (!["waiting-for-build", "waiting-for-launcher", "no-free-slot"].includes(result)) break;
  }
  return { structureID, wanted: plan.length, missing: missing.length, result };
}

module.exports = { desiredFit, kindOf, pass, status: () => ({ enabled: enabled(), ...stats }), _testing: { deps, lastPass, advancePart, fittedItems } };
