"use strict";

// Every active module a bot fits, switched on and off as the fight needs
// (Luna, 2026-12-07). Guns, launchers, entropic disintegrators and vorton
// projectors fire through the combat step and the tactical engine; shield
// boosters, armor and hull repairers, hardeners and propulsion run in the
// tactical engine (playerBotFitTactics), or here when it is switched off.
// This runtime runs the rest, each step of a fight:
//
//   target painter      on the target
//   neutralizer         on a player's ship or a capital
//   nosferatu           on the target while the capacitor is under 90%
//   damp, tracking and guidance disruptor, ECM
//                       on the target
//   sensor booster, tracking and missile guidance computer, ECCM
//                       on while fighting
//   command bursts      loaded and running while fleet mates are on grid
//                       (mining bursts: playerBotFleetCommandRuntime)
//   capacitor booster   injects under 35% capacitor, loading a charge first
//   assault damage control
//                       under 30% armor or once the hull is hit
//   hull repairer       while the hull is damaged
//   remote repairers    off once the friendly is repaired (the combat step's
//                       logistics routine turns them on); remote capacitor
//                       transmitters onto a friendly under 40% capacitor
//   smartbombs          outside high security, two or more rats in range,
//                       no friendly ship or own drone inside the blast
//   bastion             on while the target is within weapon reach
//   siege, triage, doomsday
//                       outside a capital operation (playerBotCapitalRuntime
//                       runs those): siege on a structure or capital, triage
//                       with two friendlies under half tank, doomsday at a
//                       capital
//   micro jump drive, ECM burst
//                       when the pilot withdraws
//   interdiction sphere launcher, warp disruption field generator
//                       in null security space, in a fight with a player's
//                       ship within 20 km (a field generator with a focused
//                       script loaded points the target instead)
//   overheating         against players only: hardeners, boosters and
//                       repairers under 40% tank; points and webs when the
//                       target nears the edge of their range; propulsion when
//                       chasing. Heat comes off after 40 seconds or when the
//                       fight ends.
//
// A pilot that has not fought for 45 seconds switches its combat modules off
// (they used to run after the fight: hardeners, propulsion, points, boosters).
// Mining lasers, mining bursts, industrial cores and compressors, cloaks,
// cynos, entosis links, salvagers, tractor beams and scanners belong to their
// own jobs and are left alone here (salvage: playerBotSalvageRuntime).

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  fitting: lazy("../fitting/liveFittingState"),
  registry: lazy("../inventory/itemTypeRegistry"),
  itemStore: lazy("../inventory/itemStore"),
  space: lazy("./playerBotSpaceRuntime"),
  effects: lazy("../../space/runtime/moduleActivationEffectRecord"),
  hostile: lazy("../../space/modules/hostileModuleRuntime"),
  assistance: lazy("../../space/modules/assistanceModuleRuntime"),
  jammer: lazy("../../space/modules/jammerModuleRuntime"),
  weaponDogma: lazy("../../space/combat/weaponDogma"),
  tactics: lazy("./playerBotFitTactics"),
  policy: lazy("./playerBotCombatPolicy"),
  operations: lazy("./playerBotOperationRuntime"),
  capitals: lazy("./playerBotCapitalRuntime"),
  bots: lazy("./playerBotRuntime"),
  fleets: lazy("../fleets/fleetRuntime"),
  world: lazy("../../space/worldData"),
  dogma: () => (dogmaService ||= new (require("../dogma/dogmaService"))()),
  heat: lazy("../../space/runtime/moduleHeat"),
  config: lazy("./playerBotConfigurationRuntime"),
};
let dogmaService = null;

const CARGO_FLAG = 5;
const IDLE_AFTER_MS = 45_000;
const MIN_STEP_MS = 1_500;
const WEAPON_FAMILIES = new Set(["missileLauncher", "laserTurret", "hybridTurret", "projectileTurret", "precursorTurret", "vortonProjector", "breacherPodLauncher"]);
// Kinds switched off once a fight is over.
const COMBAT_KINDS = new Set(["weapon", "ewar", "tackle", "selfBuff", "burst", "capBooster", "adc", "hullRep", "tank", "hardener", "prop",
  "assist", "smartbomb", "bastion", "siege", "triage", "bubbleField"]);
const HEAT_MS = 40_000;
const BUBBLE_RANGE = 20_000;
const overheated = new Map(); // moduleID -> { since, characterID }

const kinds = new Map(); // typeID -> { kind, family, effect, category }
const lastCombat = new Map(); // characterID -> ms
const lastStep = new Map(); // characterID -> ms

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function typeInfo(typeID) {
  try { return deps.registry().resolveItemByTypeID(positive(typeID)) || {}; } catch (_) { return {}; }
}

function attr(typeID, ...names) {
  try { return Number(deps.fitting().getTypeAttributeValue(positive(typeID), ...names)) || 0; } catch (_) { return 0; }
}

// What a module is, from its activation effect and group (cached per type).
function kindOf(item) {
  const typeID = positive(item && item.typeID);
  if (!typeID) return null;
  if (kinds.has(typeID)) return kinds.get(typeID);
  let result = null;
  try { result = classify(item, typeID); } catch (_) { result = null; }
  if (kinds.size > 20_000) kinds.clear();
  kinds.set(typeID, result);
  return result;
}

function classify(item, typeID) {
  let record = null;
  try { record = deps.effects().resolveDefaultActivationEffect(typeID); } catch (_) { record = null; }
  if (!record) return null; // passive
  const effect = String(record.name || "");
  const lower = effect.toLowerCase();
  const info = typeInfo(typeID);
  const name = String(info.name || "");
  const group = String(info.groupName || "");
  const out = (kind, family = "") => ({ kind, family, effect });
  let family = null;
  try { family = deps.weaponDogma().resolveWeaponFamily({ ...item, typeID, groupID: info.groupID, categoryID: info.categoryID }, null); } catch (_) { family = null; }
  if (family && WEAPON_FAMILIES.has(family)) return out("weapon", family);
  if (/mining|harvest|gascloud|icecore|industrialcore|compression/.test(lower) || /Mining Foreman|Industrial Core|Compressor/.test(name)) return null;
  if (/Interdiction Sphere Launcher/i.test(group)) return out("bubbleLauncher");
  if (/Warp Disrupt Field Generator/i.test(group)) return out("bubbleField");
  if (/Cloak|Cynosural|Entosis|Salvager|Tractor|Scanner|Probe Launcher|Survey|Data Miner|Analyzer/i.test(`${group} ${name}`)) return null;
  let hostile = null;
  try { hostile = deps.hostile().resolveHostileDefinition(record); } catch (_) { hostile = null; }
  if (hostile) {
    const fam = String(hostile.family || "");
    return ["stasisWebifier", "warpScrambler", "warpDisruptor"].includes(fam) ? out("tackle", fam) : out("ewar", fam);
  }
  let jam = null;
  try { jam = deps.jammer().resolveJammerDefinition(record); } catch (_) { jam = null; }
  if (jam) return out(/burst/i.test(String(jam.family || lower)) ? "ecmBurst" : "ewar", /burst/i.test(String(jam.family || lower)) ? "ecmBurst" : "ecm");
  let assist = null;
  try { assist = deps.assistance().resolveAssistanceDefinition(record); } catch (_) { assist = null; }
  if (assist) return out("assist", String(assist.family || ""));
  if (lower === "empwave") return out("smartbomb");
  if (lower.includes("microjump")) return out("mjd");
  if (lower === "powerbooster") return out("capBooster");
  if (/Super ?Weapon/i.test(group) || /doomsday|superweapon|lightningweapon/.test(lower)) return out("doomsday");
  if (/Siege Module/i.test(group)) return out(/Bastion/i.test(name) ? "bastion" : /Triage/i.test(name) ? "triage" : "siege");
  if (/Command Burst/i.test(group)) return out("burst");
  if (/moduleBonus(Afterburner|Microwarpdrive)/i.test(effect)) return out("prop");
  if (/shieldboosting|armorrepair|fueledshieldboosting|fueledarmorrepair/.test(lower)) return out("tank");
  if (/structurerepair|hullrepair/.test(lower) || /Hull Repair/i.test(group)) return out("hullRep");
  if (/Assault Damage Control/i.test(name) || /assaultdamagecontrol/.test(lower)) return out("adc");
  if (/hardener|resonance/.test(lower) || /Hardener/i.test(group)) return out("hardener");
  if (/Sensor Booster|Tracking Computer|Missile Guidance Computer|ECCM|Signal Amplifier/i.test(group)) return out("selfBuff");
  return null;
}

function activeState(entity, item) {
  const active = entity && entity.activeModuleEffects instanceof Map ? entity.activeModuleEffects : null;
  const state = active && active.get(Number(item.itemID));
  return state && !(Number(state.deactivatedAtMs) > 0) ? state : null;
}

function on(attached, item, info, targetID = null) {
  if (activeState(attached.entity, item)) return true;
  try {
    deps.dogma().Handle_Activate([Number(item.itemID), info.effect, targetID ? Number(targetID) : null, null], attached.session);
    return true;
  } catch (_) { return false; }
}

function off(attached, item, info) {
  const state = activeState(attached.entity, item);
  if (!state) return false;
  try {
    deps.dogma().Handle_Deactivate([Number(item.itemID), state.effectName || info.effect], attached.session);
    return true;
  } catch (_) { return false; }
}

function reach(typeID) {
  return attr(typeID, "maxRange") + attr(typeID, "falloffEffectiveness", "falloff");
}

function distanceBetween(left, right) {
  const a = left && left.position || {};
  const b = right && right.position || {};
  return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0)) -
    Math.max(0, Number(left && left.radius) || 0) - Math.max(0, Number(right && right.radius) || 0);
}

function shipsOnGrid(attached) {
  const out = [];
  for (const entity of attached.scene && attached.scene.dynamicEntities ? attached.scene.dynamicEntities.values() : []) {
    if (entity && String(entity.kind || "").toLowerCase() === "ship" && positive(entity.itemID) !== positive(attached.entity.itemID)) out.push(entity);
  }
  return out;
}

function fleetIDOf(characterID) {
  try { return positive((deps.fleets().getFleetForCharacter(positive(characterID)) || {}).fleetID); } catch (_) { return 0; }
}

function isFriendly(bot, ship, fleetID) {
  const session = ship && ship.session;
  if (!session) return false;
  if (positive(session.corporationID || session.corpid) === positive(bot.corporationID)) return true;
  return Boolean(fleetID && positive(session.fleetid || session.fleetID) === fleetID);
}

function tankOf(entity) {
  const state = entity && entity.conditionState || {};
  return Math.min(Number(state.shieldCharge ?? 1), 1 - Number(state.armorDamage || 0));
}

function isCapitalHull(typeID) {
  try { return deps.capitals().isCapitalType(positive(typeID)); } catch (_) { return false; }
}

function security(attached) {
  try { return Number(deps.world().getSolarSystemByID(positive(attached.scene.systemID))?.security ?? 1); } catch (_) { return 1; }
}

function cargo(bot, shipID) {
  const store = deps.itemStore();
  try {
    return (store.listCharacterItems(positive(bot.characterID), { locationID: positive(shipID), flagID: CARGO_FLAG }) || []);
  } catch (_) { return []; }
}

// A charge for a module that takes one (capacitor booster, command burst):
// loaded from the hold when the module is empty. Returns true when loaded.
function ensureCharge(bot, attached, item, prefer = new Set()) {
  const shipID = positive(attached.entity.itemID);
  let loaded = null;
  try { loaded = deps.fitting().getLoadedChargeByFlag(positive(bot.characterID), shipID, item.flagID); } catch (_) { loaded = null; }
  if (loaded) { prefer.add(positive(loaded.typeID)); return true; }
  const fitting = deps.fitting();
  const fits = cargo(bot, shipID).filter((stack) => {
    try { return fitting.isChargeCompatibleWithModule(positive(item.typeID), positive(stack.typeID)); } catch (_) { return false; }
  });
  if (!fits.length) return false;
  const stack = fits.find((entry) => !prefer.has(positive(entry.typeID))) || fits[0];
  prefer.add(positive(stack.typeID));
  try { deps.dogma().Handle_LoadAmmo([shipID, [Number(item.itemID)], [Number(stack.itemID)], shipID], attached.session); } catch (_) { /* next step */ }
  return false; // the load takes a moment
}

function setting(key, fallback) {
  try { return deps.config().setting(key, fallback) !== false; } catch (_) { return fallback; }
}

function inCapitalOperation(bot) {
  try {
    const job = deps.operations().getOperation(positive(bot.characterID));
    return Boolean(job && job.kind === "capital");
  } catch (_) { return false; }
}

// One step of a fight. ctx: { target, distance, mode, withdrawing, weaponReach }.
function useModules(bot, attached, ctx = {}) {
  if (!bot || !attached || !attached.entity || !attached.session || !attached.scene) return null;
  const id = positive(bot.characterID);
  const now = Date.now();
  lastCombat.set(id, now);
  if (lastCombat.size > 20_000) lastCombat.delete(lastCombat.keys().next().value);
  if (!ctx.force && now - Number(lastStep.get(id) || 0) < MIN_STEP_MS) return null;
  lastStep.set(id, now);
  if (lastStep.size > 20_000) lastStep.delete(lastStep.keys().next().value);

  const entity = attached.entity;
  const shipID = positive(entity.itemID);
  let modules = [];
  try { modules = deps.fitting().getFittedModuleItems(id, shipID) || []; } catch (_) { modules = []; }
  try { modules = modules.filter((item) => deps.fitting().isEffectivelyOnlineModule(item)); } catch (_) { /* as fitted */ }
  const target = ctx.target || null;
  const targetID = positive(target && target.itemID);
  const distance = Number.isFinite(ctx.distance) ? ctx.distance : (target ? distanceBetween(entity, target) : Infinity);
  const capacitor = Math.max(0, Math.min(1, Number(entity.capacitorChargeRatio ?? 1)));
  let state = null;
  try { state = deps.space().getSpaceState(bot); } catch (_) { state = null; }
  const armor = state ? 1 - Number(state.armorDamage || 0) : 1 - Number((entity.conditionState || {}).armorDamage || 0);
  const hullDamage = state ? Number(state.hullDamage || 0) : Number((entity.conditionState || {}).damage || 0);
  const pvp = Boolean(target && target.session) || ["piracy", "war", "gate-camp", "nullsec-conflict"].includes(String(ctx.mode || ""));
  const fleetID = fleetIDOf(id);
  const ships = shipsOnGrid(attached);
  const done = { on: [], off: [] };
  const turnOn = (item, info, to = null) => { if (on(attached, item, info, to)) done.on.push(info.kind); };
  const turnOff = (item, info) => { if (off(attached, item, info)) done.off.push(info.kind); };

  // Tank: shield boosters, armor repairers and hardeners by the tactical
  // engine's thresholds (it runs them too while it drives the fight; the same
  // rules, so they agree). Here they also run when it is off, and while a
  // pilot withdraws or is shot at outside a fight.
  try { deps.tactics().manageActiveDefense(attached.session, entity, deps.tactics().getShipCapabilities(id, shipID)); } catch (_) { /* next step */ }

  const burstCharges = new Set();
  const capitalJob = inCapitalOperation(bot);
  for (const item of modules) {
    const info = kindOf(item);
    if (!info) continue;
    const running = activeState(entity, item);
    switch (info.kind) {
      case "ewar": {
        if (ctx.withdrawing || !targetID) { if (running) turnOff(item, info); break; }
        if (running && positive(running.targetID) && positive(running.targetID) !== targetID) { turnOff(item, info); break; }
        const range = reach(item.typeID) || 10_000;
        let want = distance <= range;
        if (info.family === "energyNeutralizer") want = want && (pvp || isCapitalHull(target.typeID)) && capacitor >= 0.25;
        else if (info.family === "energyNosferatu") want = want && capacitor < 0.9;
        else want = want && capacitor >= 0.2;
        if (want && !running) turnOn(item, info, targetID);
        else if (!want && running) turnOff(item, info);
        break;
      }
      case "tackle":
        // Points and webs go on in the combat step and the tactical engine;
        // here they come off a target that is gone, or when withdrawing.
        if (running && (ctx.withdrawing || !targetID || (positive(running.targetID) && positive(running.targetID) !== targetID))) turnOff(item, info);
        break;
      case "selfBuff":
        if (ctx.withdrawing || capacitor < 0.15) { if (running) turnOff(item, info); } else if (!running) turnOn(item, info);
        break;
      case "burst": {
        const mates = fleetID && ships.some((ship) => ship.session && positive(ship.session.fleetid || ship.session.fleetID) === fleetID);
        if (!mates) { if (running) turnOff(item, info); break; }
        if (ensureCharge(bot, attached, item, burstCharges) && !running) turnOn(item, info);
        break;
      }
      case "capBooster":
        if (capacitor < 0.35 && !running && ensureCharge(bot, attached, item)) turnOn(item, info);
        else if (capacitor >= 0.35 && !running) ensureCharge(bot, attached, item);
        break;
      case "adc":
        if (!running && (armor < 0.3 || hullDamage > 0.01)) turnOn(item, info);
        break;
      case "hullRep":
        if (hullDamage > 0.02 && capacitor >= 0.2) { if (!running) turnOn(item, info); } else if (running && hullDamage <= 0.005) turnOff(item, info);
        break;
      case "assist": {
        // Repairs: off once the friendly is whole; capacitor: to the emptiest
        // friendly; tracking and sensor links: on the nearest fleet mate.
        const link = info.family === "remoteTracking" || info.family === "remoteSensorBoost";
        if (running && positive(running.targetID)) {
          const friend = attached.scene.getEntityByID(positive(running.targetID));
          const full = link ? !friend || ctx.withdrawing
            : info.family === "remoteCapacitor" ? !friend || Number(friend.capacitorChargeRatio ?? 1) > 0.8
              : !friend || tankOf(friend) > 0.97;
          if (full) turnOff(item, info);
          break;
        }
        if (link && fleetID && !ctx.withdrawing && capacitor >= 0.3) {
          const range = reach(item.typeID) || 10_000;
          const mate = ships.filter((ship) => ship.session && positive(ship.session.fleetid || ship.session.fleetID) === fleetID && distanceBetween(entity, ship) <= range)
            .sort((a, b) => distanceBetween(entity, a) - distanceBetween(entity, b))[0];
          if (mate) {
            try { deps.space().lockTarget(bot, positive(mate.itemID)); } catch (_) { /* locking */ }
            turnOn(item, info, positive(mate.itemID));
          }
          break;
        }
        if (info.family === "remoteCapacitor" && capacitor >= 0.5) {
          const range = reach(item.typeID) || 10_000;
          const friend = ships.filter((ship) => isFriendly(bot, ship, fleetID) && Number(ship.capacitorChargeRatio ?? 1) < 0.4 && distanceBetween(entity, ship) <= range)
            .sort((a, b) => Number(a.capacitorChargeRatio) - Number(b.capacitorChargeRatio))[0];
          if (friend) {
            try { deps.space().lockTarget(bot, positive(friend.itemID)); } catch (_) { /* locking */ }
            turnOn(item, info, positive(friend.itemID));
          }
        }
        break;
      }
      case "smartbomb": {
        const radius = attr(item.typeID, "empFieldRange") || 5_000;
        const near = (ship) => distanceBetween(entity, ship) <= radius + 2_500;
        let rats = 0;
        let friends = 0;
        let ownDrones = 0;
        for (const other of attached.scene.dynamicEntities ? attached.scene.dynamicEntities.values() : []) {
          if (!other || positive(other.itemID) === shipID || !near(other)) continue;
          let rat = false;
          try { rat = deps.policy().isPirateNpc(other); } catch (_) { rat = false; }
          if (rat) { rats += 1; continue; }
          const kind = String(other.kind || "").toLowerCase();
          // Any drone or fighter, and any ship that is not a rat, stops it.
          if (kind === "drone" || kind === "fighter") ownDrones += 1;
          else if (kind === "ship") friends += 1;
        }
        const want = !ctx.withdrawing && security(attached) < 0.45 && rats >= 2 && friends === 0 && ownDrones === 0 && capacitor >= 0.3;
        if (want && !running) turnOn(item, info);
        else if (!want && running) turnOff(item, info);
        break;
      }
      case "bastion": {
        const inReach = targetID && Number.isFinite(distance) && distance <= Math.max(10_000, Number(ctx.weaponReach) || 60_000);
        if (!ctx.withdrawing && inReach) { if (!running) turnOn(item, info); } else if (running) turnOff(item, info);
        break;
      }
      case "siege": {
        if (capitalJob) break;
        const structure = target && /structure/i.test(String(target.kind || ""));
        const otherCapital = ships.some((ship) => !isFriendly(bot, ship, fleetID) && positive(ship.itemID) !== targetID && isCapitalHull(ship.typeID));
        const want = !ctx.withdrawing && targetID && (structure || isCapitalHull(target.typeID)) && !otherCapital;
        if (want && !running) turnOn(item, info);
        else if (!want && running) turnOff(item, info);
        break;
      }
      case "triage": {
        if (capitalJob) break;
        const hurt = ships.filter((ship) => isFriendly(bot, ship, fleetID) && tankOf(ship) < 0.5).length;
        const want = !ctx.withdrawing && hurt >= 2 && tankOf(entity) > 0.3;
        if (want && !running) turnOn(item, info);
        else if (!want && running && hurt === 0) turnOff(item, info);
        break;
      }
      case "doomsday":
        if (!capitalJob && !running && targetID && !ctx.withdrawing && isCapitalHull(target.typeID) && distance <= (reach(item.typeID) || 250_000)) turnOn(item, info, targetID);
        break;
      case "mjd":
        if (ctx.withdrawing && !running) turnOn(item, info);
        break;
      case "bubbleLauncher":
      case "bubbleField": {
        const hostilePlayer = ships.some((ship) => ship.session && !ship.session._playerBotActor && !isFriendly(bot, ship, fleetID) && distanceBetween(entity, ship) <= BUBBLE_RANGE);
        const want = !ctx.withdrawing && pvp && security(attached) <= 0 && hostilePlayer && setting("bubblesEnabled", true);
        if (info.kind === "bubbleLauncher") {
          if (want && !running && ensureCharge(bot, attached, item)) turnOn(item, info);
          break;
        }
        let script = null;
        try { script = deps.fitting().getLoadedChargeByFlag(id, shipID, item.flagID); } catch (_) { script = null; }
        if (script && /Focused/i.test(String(typeInfo(script.typeID).name || ""))) {
          // A focused script makes it a long point on the target.
          const inRange = targetID && distance <= (reach(item.typeID) || 24_000);
          if (!ctx.withdrawing && inRange && !running) turnOn(item, info, targetID);
          else if (running && (ctx.withdrawing || !inRange)) turnOff(item, info);
          break;
        }
        if (want && !running) turnOn(item, info);
        else if (!want && running) turnOff(item, info);
        break;
      }
      case "ecmBurst":
        if (ctx.withdrawing && !running && ships.some((ship) => !isFriendly(bot, ship, fleetID) && distanceBetween(entity, ship) <= (attr(item.typeID, "ecmBurstRange") || 6_000))) turnOn(item, info);
        break;
      default:
        break;
    }
  }
  if (pvp && !ctx.withdrawing && setting("overheatEnabled", true)) overheat(bot, attached, modules, { target, distance, armor, capacitor });
  coolDown(attached, now);
  return done;
}

function isOverheated(entity, item) {
  return Boolean(entity && entity.overloadModuleEffects instanceof Map && entity.overloadModuleEffects.get(Number(item.itemID)));
}

function heatOn(attached, item) {
  const entry = overheated.get(Number(item.itemID));
  // Running hot, or resting for as long as it ran.
  if (isOverheated(attached.entity, item) || (entry && (!entry.restUntil || entry.restUntil > Date.now()))) return false;
  let record = null;
  try { record = deps.heat().getModuleOverloadEffectRecord(item); } catch (_) { record = null; }
  if (!record || !record.effectID) return false;
  try {
    deps.dogma().Handle_Overload([Number(item.itemID), Number(record.effectID)], attached.session);
    overheated.set(Number(item.itemID), { since: Date.now(), item });
    if (overheated.size > 5_000) overheated.delete(overheated.keys().next().value);
    return true;
  } catch (_) { return false; }
}

function heatOff(attached, item) {
  overheated.delete(Number(item.itemID));
  if (!isOverheated(attached.entity, item)) return false;
  let record = null;
  try { record = deps.heat().getModuleOverloadEffectRecord(item); } catch (_) { record = null; }
  try { deps.dogma().Handle_StopOverload([Number(item.itemID), Number(record && record.effectID) || 0], attached.session); return true; } catch (_) { return false; }
}

// Against players: the tank layer the ship relies on under 40%, tackle near
// the edge of its range, the propulsion module while chasing.
function overheat(bot, attached, modules, { target, distance, armor }) {
  let layer = "shield";
  try { layer = deps.tactics().getShipCapabilities(positive(bot.characterID), positive(attached.entity.itemID)).tankProfile || "shield"; } catch (_) { layer = "shield"; }
  const shield = Number((attached.entity.conditionState || {}).shieldCharge ?? 1);
  const tank = layer === "armor" ? armor : shield;
  for (const item of modules) {
    const info = kindOf(item);
    if (!info || !activeState(attached.entity, item)) continue;
    if ((info.kind === "hardener" || info.kind === "tank") && tank < 0.4) heatOn(attached, item);
    else if (info.kind === "tackle" && target && Number.isFinite(distance) && distance > (reach(item.typeID) || 10_000) * 0.8) heatOn(attached, item);
    else if (info.kind === "prop" && target && Number.isFinite(distance) && distance > 15_000) heatOn(attached, item);
  }
}

// Heat comes off after HEAT_MS: burning a module out helps nobody.
function coolDown(attached, now = Date.now()) {
  for (const [moduleID, entry] of overheated) {
    if (entry.restUntil) { if (entry.restUntil <= now) overheated.delete(moduleID); continue; }
    if (now - entry.since < HEAT_MS) continue;
    if (positive(entry.item && entry.item.locationID) && positive(entry.item.locationID) !== positive(attached.entity.itemID)) continue;
    heatOff(attached, entry.item);
    overheated.set(moduleID, { ...entry, restUntil: now + HEAT_MS });
  }
}

// Combat modules off once a pilot has not fought for a while; repairers
// keep running until the ship is whole. Returns { stopped, repairing }.
function standDown(bot, attached) {
  if (!attached || !attached.entity || !attached.session) return { stopped: 0, repairing: false };
  let modules = [];
  try { modules = deps.fitting().getFittedModuleItems(positive(bot.characterID), positive(attached.entity.itemID)) || []; } catch (_) { modules = []; }
  const hurt = tankOf(attached.entity) < 0.93 || Number((attached.entity.conditionState || {}).damage || 0) > 0.005;
  let stopped = 0;
  let repairing = false;
  for (const item of modules) {
    const info = kindOf(item);
    if (!info || !COMBAT_KINDS.has(info.kind)) continue;
    heatOff(attached, item);
    if ((info.kind === "tank" || info.kind === "hullRep") && hurt) { repairing = repairing || Boolean(activeState(attached.entity, item)); continue; }
    if (off(attached, item, info)) stopped += 1;
  }
  return { stopped, repairing };
}

let lastSweepAt = 0;
function sweep(now = Date.now()) {
  if (now - lastSweepAt < 10_000) return 0;
  lastSweepAt = now;
  let stopped = 0;
  for (const [id, at] of lastCombat) {
    if (now - at < IDLE_AFTER_MS) continue;
    lastCombat.delete(id);
    lastStep.delete(id);
    try {
      const bot = deps.bots().getBotByCharacterID(id);
      if (!bot) continue;
      const attached = deps.space().getActorSpace(bot);
      const result = standDown(bot, attached);
      stopped += result.stopped;
      // Still repairing: looked at again in a while.
      if (result.repairing) lastCombat.set(id, now - IDLE_AFTER_MS + 20_000);
    } catch (_) { /* docked or gone */ }
  }
  return stopped;
}

module.exports = {
  useModules,
  standDown,
  sweep,
  kindOf,
  WEAPON_FAMILIES,
  _testing: { deps, kinds, lastCombat, lastStep, classify, overheated, reset() { kinds.clear(); lastCombat.clear(); lastStep.clear(); overheated.clear(); lastSweepAt = 0; dogmaService = null; } },
};
