"use strict";

// Space tactical controller for Playerbots.
// Runs only on the bot's existing combat step cadence (zero physics-tick cost),
// caching per-(shipID, fitSignature) module capabilities and executing:
//   - Capacitor watermark discipline across propulsion, tank, weapons and EWAR
//   - Active Propulsion (AB / MWD) closing and anti-scram fallback
//   - Pulsed Shield Boosters, Armor Repairers, and Active Hardeners
//   - Electronic Warfare (Warp Scrambler, Warp Disruptor, Stasis Webifier)
//   - 3D tangential angular-velocity anti-orbit maneuvering for turrets
//   - Laser frequency crystal range/damage selection (1s crystal swap)
//   - Turret + drone split-fire against close fast tacklers
//   - Carrier Fighter Squadron tube loading, launch, orbit, attack, and recall
//   - Armor-tank readiness and incoming-DPS Time-To-Die (TTD) retreat

const WEAPON_EFFECTS = Object.freeze(["useMissiles", "projectileFired", "targetAttack", "targetDisintegratorAttack"]);
// Other turrets (vorton projectors) fire with their own activation effect.
function turretActivationEffect(fitting, typeID) {
  if (!fitting.typeHasEffectName(typeID, "turretFitted") && !fitting.typeHasEffectName(typeID, "launcherFitted")) return "";
  try {
    const record = require("../../space/runtime/moduleActivationEffectRecord").resolveDefaultActivationEffect(typeID);
    return String(record && record.name || "");
  } catch (_) { return ""; }
}
const PROP_EFFECTS = Object.freeze(["moduleBonusMicrowarpdrive", "moduleBonusAfterburner"]);
const SHIELD_REP_EFFECTS = Object.freeze(["shieldBoosting", "fueledShieldBoosting"]);
const ARMOR_REP_EFFECTS = Object.freeze(["armorRepair", "fueledArmorRepair"]);
const TACKLE_FAMILIES = new Set(["warpScrambler", "warpDisruptor", "fighterTackle", "scram", "disrupt"]);
const DAMAGE_TYPES = Object.freeze(["em", "explosive", "kinetic", "thermal"]);

const MIN_HOLD_RANGE_METERS = 1_000;
const MAX_HOLD_RANGE_METERS = 28_000;
const RESERVE_MINUTES = 5;
const DEFAULT_RELOAD_MS = 10_000;
const CAPABILITY_TTL_MS = 60_000;
const SHIP_STATE_TTL_MS = 60 * 60 * 1000;
const CARGO_FLAG = 5;

const capabilityCache = new Map();
const weaponProfileCache = new Map();
const shipStates = new Map();
const healthTrendCache = new Map();
const serviceInstances = new WeakMap();

function serviceInstance(ServiceClass) {
  let inst = serviceInstances.get(ServiceClass);
  if (!inst) {
    inst = new ServiceClass();
    serviceInstances.set(ServiceClass, inst);
  }
  return inst;
}

function fittingState() {
  return require("../fitting/liveFittingState");
}

function weaponDogma() {
  return require("../../space/combat/weaponDogma");
}

function unitsOf(item) {
  if (!item) return 0;
  if (Number(item.singleton) > 0) return 1;
  const units = Number(item.stacksize ?? item.quantity);
  return Number.isFinite(units) && units > 0 ? Math.trunc(units) : 0;
}

function clamp01(value, fallback = 1) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
}

function surfaceDistance(left, right) {
  const from = left && left.position || {};
  const to = right && right.position || {};
  const centers = Math.hypot(
    (Number(from.x) || 0) - (Number(to.x) || 0),
    (Number(from.y) || 0) - (Number(to.y) || 0),
    (Number(from.z) || 0) - (Number(to.z) || 0),
  );
  return Math.max(0, centers - (Number(left && left.radius) || 0) - (Number(right && right.radius) || 0));
}

function angularVelocityRadPerSec(source, target) {
  const sp = source && source.position || {};
  const tp = target && target.position || {};
  const rx = (Number(tp.x) || 0) - (Number(sp.x) || 0);
  const ry = (Number(tp.y) || 0) - (Number(sp.y) || 0);
  const rz = (Number(tp.z) || 0) - (Number(sp.z) || 0);
  const distSq = rx * rx + ry * ry + rz * rz;
  if (distSq < 1) return 0;
  const dist = Math.sqrt(distSq);
  const sv = source && source.velocity || {};
  const tv = target && target.velocity || {};
  const vx = (Number(tv.x) || 0) - (Number(sv.x) || 0);
  const vy = (Number(tv.y) || 0) - (Number(sv.y) || 0);
  const vz = (Number(tv.z) || 0) - (Number(sv.z) || 0);
  const ux = rx / dist;
  const uy = ry / dist;
  const uz = rz / dist;
  const radial = vx * ux + vy * uy + vz * uz;
  const tx = vx - ux * radial;
  const ty = vy - uy * radial;
  const tz = vz - uz * radial;
  return Math.hypot(tx, ty, tz) / dist;
}

function activeEffects(entity) {
  return entity && entity.activeModuleEffects instanceof Map ? entity.activeModuleEffects : new Map();
}

function shipRuntimeState(shipID) {
  const now = Date.now();
  let st = shipStates.get(shipID);
  if (!st) {
    if (shipStates.size > 4096) {
      for (const [id, entry] of shipStates) {
        if (now - entry.touchedAt > SHIP_STATE_TTL_MS) shipStates.delete(id);
      }
    }
    st = { reloadUntil: new Map(), lastChargeTypeID: new Map(), changing: new Map(), fighterTargetID: 0, touchedAt: now };
    shipStates.set(shipID, st);
  }
  st.touchedAt = now;
  return st;
}

function readCargoItems(characterID, shipID) {
  const ownerID = Number(characterID) || 0;
  const locationID = Number(shipID) || 0;
  if (!ownerID || !locationID) return [];
  const itemStore = require("../inventory/itemStore");
  if (typeof itemStore.listContainerItems === "function" && typeof itemStore.getItemMutationVersion === "function") {
    return (itemStore.listContainerItems(ownerID, locationID, CARGO_FLAG, null) || [])
      .filter((item) => item && Number(item.ownerID) === ownerID);
  }
  return itemStore.listCharacterItems(ownerID, { locationID, flagID: CARGO_FLAG }) || [];
}

function resolveShipItem(shipID) {
  const id = Number(shipID) || 0;
  if (!id) return null;
  const itemStore = require("../inventory/itemStore");
  return (itemStore.peekItemById || itemStore.findItemById)(id) || null;
}

function moduleCapPerSec(fitting, typeID) {
  const capNeed = Math.max(0, Number(fitting.getTypeAttributeValue(typeID, "capacitorNeed")) || 0);
  const durationMs = Math.max(1, Number(fitting.getTypeAttributeValue(typeID, "duration", "speed")) || 0);
  return capNeed > 0 && durationMs > 0 ? capNeed / (durationMs / 1000) : 0;
}

function getShipCapabilities(characterID, shipID) {
  const fitting = fittingState();
  const dogma = weaponDogma();
  const modules = fitting.getFittedModuleItems(characterID, shipID) || [];
  const shipItem = resolveShipItem(shipID);
  const shipTypeID = Number(shipItem && shipItem.typeID) || 0;
  const sigParts = [characterID, shipID, shipTypeID];
  for (const m of modules) {
    if (m) sigParts.push(`${m.itemID}:${m.typeID}:${m.flagID}:${fitting.isEffectivelyOnlineModule(m) ? 1 : 0}`);
  }
  const sig = sigParts.join("|");
  const now = Date.now();
  const hit = capabilityCache.get(shipID);
  if (hit && hit.sig === sig && now - hit.at < CAPABILITY_TTL_MS) {
    refreshWeaponCharges(characterID, shipID, hit.cap.weapons, fitting);
    return hit.cap;
  }
  if (capabilityCache.size > 2048) capabilityCache.clear();

  const weapons = [];
  let propulsion = null;
  const shieldBoosters = [];
  const armorRepairers = [];
  const activeHardeners = [];
  const ewar = [];
  let hasArmorTankModules = false;
  let hasShieldTankModules = false;

  for (const mod of modules) {
    if (!mod || !fitting.isEffectivelyOnlineModule(mod)) continue;
    const typeID = Number(mod.typeID) || 0;
    const moduleID = Number(mod.itemID) || 0;
    if (!typeID || !moduleID) continue;

    const weaponEffect = WEAPON_EFFECTS.find((name) => fitting.typeHasEffectName(typeID, name)) || turretActivationEffect(fitting, typeID);
    if (weaponEffect) {
      const charge = fitting.getLoadedChargeByFlag(characterID, shipID, mod.flagID) || null;
      const family = dogma.resolveWeaponFamily(mod, charge);
      if (family && (family === "missileLauncher" || dogma.isTurretCycleWeaponFamily(family))) {
        weapons.push({
          module: mod,
          moduleID,
          typeID,
          flagID: Number(mod.flagID),
          family,
          effectName: weaponEffect,
          charge,
          chargeOptional: dogma.isChargeOptionalTurretWeapon(mod, charge),
        });
        continue;
      }
    }

    const propEffect = PROP_EFFECTS.find((name) => fitting.typeHasEffectName(typeID, name));
    if (propEffect && !propulsion) {
      propulsion = {
        module: mod,
        moduleID,
        typeID,
        effectName: propEffect,
        isMwd: propEffect === "moduleBonusMicrowarpdrive",
        capPerSec: moduleCapPerSec(fitting, typeID),
      };
      continue;
    }

    const shieldRepEffect = SHIELD_REP_EFFECTS.find((name) => fitting.typeHasEffectName(typeID, name));
    if (shieldRepEffect) {
      hasShieldTankModules = true;
      shieldBoosters.push({
        module: mod,
        moduleID,
        typeID,
        effectName: shieldRepEffect,
        capPerSec: moduleCapPerSec(fitting, typeID),
      });
      continue;
    }

    const armorRepEffect = ARMOR_REP_EFFECTS.find((name) => fitting.typeHasEffectName(typeID, name));
    if (armorRepEffect) {
      hasArmorTankModules = true;
      armorRepairers.push({
        module: mod,
        moduleID,
        typeID,
        effectName: armorRepEffect,
        capPerSec: moduleCapPerSec(fitting, typeID),
      });
      continue;
    }

    const effectRecords = fitting.getTypeEffectRecords(typeID) || [];
    let classified = false;
    for (const eff of effectRecords) {
      const effName = String(eff && (eff.name || eff.effectName) || "");
      const cat = Number(eff && eff.effectCategoryID);
      if (!effName || effName === "online") continue;
      if (cat === 2) {
        const lower = effName.toLowerCase();
        const maxRange = Math.max(
          Number(fitting.getTypeAttributeValue(typeID, "maxRange")) || 0,
          (Number(fitting.getTypeAttributeValue(typeID, "maxRange")) || 0) +
            (Number(fitting.getTypeAttributeValue(typeID, "falloffEffectiveness", "falloff")) || 0),
        ) || 10_000;
        if (lower.includes("warpscram")) {
          ewar.push({ module: mod, moduleID, typeID, kind: "scram", effectName: effName, range: maxRange, capPerSec: moduleCapPerSec(fitting, typeID) });
          classified = true;
          break;
        }
        if (lower.includes("warpdisrupt")) {
          ewar.push({ module: mod, moduleID, typeID, kind: "disrupt", effectName: effName, range: maxRange, capPerSec: moduleCapPerSec(fitting, typeID) });
          classified = true;
          break;
        }
        if (lower.includes("webifier") || lower.includes("decreasetargetspeed")) {
          ewar.push({ module: mod, moduleID, typeID, kind: "web", effectName: effName, range: maxRange, capPerSec: moduleCapPerSec(fitting, typeID) });
          classified = true;
          break;
        }
      }
      if (cat === 1 && (effName.toLowerCase().includes("resonance") || effName.toLowerCase().includes("hardener"))) {
        if (effName.toLowerCase().includes("armor")) hasArmorTankModules = true;
        if (effName.toLowerCase().includes("shield")) hasShieldTankModules = true;
        activeHardeners.push({
          module: mod,
          moduleID,
          typeID,
          effectName: effName,
          capPerSec: moduleCapPerSec(fitting, typeID),
        });
        classified = true;
        break;
      }
    }
    if (classified) continue;

    if (Number(fitting.getTypeAttributeValue(typeID, "armorHPBonusAdd")) > 0 ||
        [11267, 11269, 1304, 1306].includes(typeID)) {
      hasArmorTankModules = true;
    } else if (Number(fitting.getTypeAttributeValue(typeID, "capacityBonus")) > 0) {
      hasShieldTankModules = true;
    }
  }

  const fighterTubes = shipTypeID > 0
    ? Math.max(0, Math.trunc(Number(fitting.getTypeAttributeValue(shipTypeID, "fighterTubes")) || 0))
    : 0;
  const tankProfile = hasArmorTankModules && !hasShieldTankModules ? "armor" : "shield";

  const cap = {
    shipID,
    shipTypeID,
    shipItem,
    weapons,
    propulsion,
    shieldBoosters,
    armorRepairers,
    activeHardeners,
    ewar,
    fighterTubes,
    isCarrier: fighterTubes > 0,
    tankProfile,
  };
  refreshWeaponCharges(characterID, shipID, weapons, fitting);
  capabilityCache.set(shipID, { sig, at: now, cap });
  return cap;
}

function refreshWeaponCharges(characterID, shipID, weapons, fitting) {
  if (!weapons.length) return;
  let byFlag = null;
  if (typeof fitting.getLoadedChargeItems === "function") {
    byFlag = new Map();
    for (const item of fitting.getLoadedChargeItems(characterID, shipID) || []) {
      if (item && !byFlag.has(Number(item.flagID))) byFlag.set(Number(item.flagID), item);
    }
  }
  for (const w of weapons) {
    w.charge = byFlag ? (byFlag.get(w.flagID) || null) : (fitting.getLoadedChargeByFlag(characterID, shipID, w.flagID) || null);
  }
}

function getWeaponProfile(characterID, shipID, weapon, chargeItem, shipItem) {
  const shipTypeID = Number(shipItem && shipItem.typeID) || 0;
  const chargeTypeID = Number(chargeItem && chargeItem.typeID) || 0;
  const key = `${characterID}:${shipTypeID || shipID}:${weapon.typeID}:${chargeTypeID}`;
  const now = Date.now();
  const cached = weaponProfileCache.get(key);
  if (cached && now - cached.at < CAPABILITY_TTL_MS) return cached.profile;
  if (weaponProfileCache.size > 4096) weaponProfileCache.clear();

  let profile = null;
  const snapshot = shipItem ? weaponDogma().buildWeaponModuleSnapshot({
    characterID,
    shipItem,
    moduleItem: weapon.module,
    chargeItem: chargeItem || null,
  }) : null;
  if (snapshot) {
    const cycleMs = Math.max(1, Number(snapshot.durationMs) || 0);
    const missile = weapon.family === "missileLauncher";
    const optimal = missile ? Math.max(0, Number(snapshot.approxRange) || 0) : Math.max(0, Number(snapshot.optimalRange) || 0);
    const falloff = missile ? 0 : Math.max(0, Number(snapshot.falloff) || 0);
    const reach = missile ? optimal : optimal + falloff;
    const hold = missile ? reach * 0.72 : Math.max(MIN_HOLD_RANGE_METERS, optimal + falloff * 0.35);
    const raw = snapshot.rawShotDamage || {};
    const damage = {};
    let shotDamage = 0;
    for (const dt of DAMAGE_TYPES) {
      damage[dt] = Math.max(0, Number(raw[dt]) || 0);
      shotDamage += damage[dt];
    }
    profile = {
      family: weapon.family,
      cycleMs,
      optimal,
      falloff,
      reach,
      hold,
      trackingSpeed: missile ? 0 : Math.max(0, Number(snapshot.trackingSpeed) || 0),
      optimalSigRadius: missile ? 0 : Math.max(1, Number(snapshot.optimalSigRadius) || 40),
      damage,
      capacitorPerSecond: (Number(snapshot.capNeed) || 0) / (cycleMs / 1000),
      damagePerSecond: shotDamage / (cycleMs / 1000),
    };
  }
  weaponProfileCache.set(key, { at: now, profile });
  return profile;
}

function compatibleCargo(characterID, shipID, moduleTypeID, cargoItems) {
  const fitting = fittingState();
  return (cargoItems || []).filter((item) => item && unitsOf(item) > 0 &&
    fitting.isChargeCompatibleWithModule(moduleTypeID, Number(item.typeID)))
    .sort((a, b) => unitsOf(b) - unitsOf(a) || Number(a.itemID) - Number(b.itemID));
}

function countCarrierFighters(characterID, shipID) {
  const itemStore = require("../inventory/itemStore");
  const items = itemStore.listCharacterItems(characterID, { locationID: Number(shipID) }) || [];
  let aboard = 0;
  for (const item of items) {
    if (item && Number(item.categoryID) === 87) aboard += unitsOf(item);
  }
  let inSpace = 0;
  try {
    const charState = require("../character/characterState");
    const readChar = charState.peekCharacterRecord || charState.readSharedCharacterRecord || charState.getCharacterRecord;
    const rec = readChar(characterID) || {};
    if (!rec.stationID && !rec.structureID && Number(rec.solarSystemID) > 0) {
      const scene = require("../../space/runtime").scenes.get(Number(rec.solarSystemID));
      if (scene && scene.dynamicEntities instanceof Map) {
        for (const ent of scene.dynamicEntities.values()) {
          if (ent && Number(ent.categoryID) === 87 && Number(ent.controllerID) === Number(shipID)) {
            inSpace += Math.max(1, Number(ent.squadronSize) || 1);
          }
        }
      }
    }
  } catch (_) {}
  return { aboard, inSpace, total: aboard + inSpace };
}

function enhanceCombatFitSnapshot(bot, entity, fit, rawAttributes = null) {
  if (!fit || !bot) return fit;
  const characterID = Number(bot.characterID) || 0;
  const shipID = Number(fit.shipID) || Number(entity && entity.itemID) || 0;
  if (!characterID || !shipID) return fit;

  const cap = getShipCapabilities(characterID, shipID);
  const fitting = fittingState();

  let shipAttrs = rawAttributes;
  if (!shipAttrs) {
    try {
      const snap = require("../../_secondary/fitting/fittingRuntime").getShipFittingSnapshot(characterID, shipID, {
        assumeActiveShipModules: true,
        reason: "playerbot.smart-readiness",
      });
      shipAttrs = snap && snap.shipAttributes;
    } catch (_) { shipAttrs = null; }
  }
  if (shipAttrs) {
    const armorRes = {};
    const armorAttrFallback = { em: 267, explosive: 268, kinetic: 269, thermal: 270 };
    for (const dt of DAMAGE_TYPES) {
      const attrName = `armor${dt[0].toUpperCase()}${dt.slice(1)}DamageResonance`;
      const attrID = fitting.getAttributeIDByNames(attrName) || armorAttrFallback[dt];
      const resonance = Number(shipAttrs[String(attrID)]);
      if (Number.isFinite(resonance)) armorRes[dt] = Math.max(0, Math.min(1, 1 - resonance));
    }
    if (Object.keys(armorRes).length === 4) {
      fit.armorResistances = armorRes;
    }
  }
  fit.tankProfile = cap.tankProfile;
  if (cap.tankProfile === "armor" && fit.armorResistances && Object.keys(fit.armorResistances).length === 4) {
    fit.unmodifiedShieldResistances = fit.shieldResistances;
    fit.shieldResistances = fit.armorResistances;
  }

  const peakPerSec = fit.capacitorCapacity > 0 && fit.capacitorRechargeRate > 0
    ? (2.5 * fit.capacitorCapacity) / (fit.capacitorRechargeRate / 1000)
    : 0;

  let sustainedCapPerSec = 0;
  for (const h of cap.activeHardeners) sustainedCapPerSec += h.capPerSec;
  let pulsedCapPerSec = 0;
  if (cap.propulsion) pulsedCapPerSec += cap.propulsion.capPerSec * 0.25;
  for (const rep of [...cap.shieldBoosters, ...cap.armorRepairers]) pulsedCapPerSec += rep.capPerSec * 0.35;
  for (const ew of cap.ewar) pulsedCapPerSec += ew.capPerSec * 0.25;

  if (cap.isCarrier) {
    const fighters = countCarrierFighters(characterID, shipID);
    fit.isCarrier = true;
    fit.weaponDoctrine = fit.weaponDoctrine || "carrier";
    fit.weaponCount = cap.fighterTubes;
    fit.weaponRange = 60_000;
    fit.weaponHoldRange = 20_000;
    fit.ammunitionProblems = fighters.total >= 6 ? [] : [`carrier ${shipID} needs at least 1 fighter squadron (6 units), found ${fighters.total}`];
    fit.ammunitionReady = fit.ammunitionProblems.length === 0;
    const totalCapDemand = sustainedCapPerSec + pulsedCapPerSec;
    fit.capacitorUsePerSecond = totalCapDemand;
    fit.capacitorStable = totalCapDemand <= 0 || peakPerSec >= totalCapDemand * 1.1;
    const resistancesKnown = Object.keys(fit.shieldResistances || {}).length === 4;
    fit.ready = fit.ammunitionReady && fit.capacitorStable && resistancesKnown;
    fit.readinessProblems = [
      ...fit.ammunitionProblems,
      ...(!fit.capacitorStable ? ["carrier capacitor demand exceeds peak recharge"] : []),
      ...(!resistancesKnown ? ["carrier resistances are incomplete in Dogma"] : []),
    ];
    return fit;
  }

  const cargoItems = cap.weapons.length ? readCargoItems(characterID, shipID) : [];
  let weaponCapPerSec = 0;
  let weaponDps = 0;
  let reach = Number.POSITIVE_INFINITY;
  let hold = Number.POSITIVE_INFINITY;
  let rangedWeapons = 0;
  const ammoProblems = [];

  if (cap.weapons.length) {
    const byType = new Map();
    for (const w of cap.weapons) {
      const entry = byType.get(w.typeID) || {
        weapons: [],
        cargo: compatibleCargo(characterID, shipID, w.typeID, cargoItems),
      };
      entry.weapons.push(w);
      byType.set(w.typeID, entry);
      const chargeItem = w.charge || entry.cargo[0] || null;
      const prof = getWeaponProfile(characterID, shipID, w, chargeItem, cap.shipItem);
      if (prof && prof.reach > 0) {
        rangedWeapons += 1;
        reach = Math.min(reach, prof.reach);
        hold = Math.min(hold, prof.hold);
        weaponCapPerSec += prof.capacitorPerSecond;
        weaponDps += prof.damagePerSecond;
      }
    }
    for (const [typeID, entry] of byType) {
      const consuming = entry.weapons.filter((w) => !w.chargeOptional);
      if (!consuming.length) continue;
      const loadedUnits = consuming.reduce((sum, w) => sum + unitsOf(w.charge), 0);
      const cargoUnits = entry.cargo.reduce((sum, item) => sum + unitsOf(item), 0);
      const isLaser = consuming[0].family === "laserTurret";
      const cycleMs = Math.max(1, Number(fitting.getTypeAttributeValue(typeID, "speed")) || 1_000);
      const needed = isLaser
        ? consuming.length
        : consuming.length * Math.ceil((RESERVE_MINUTES * 60_000) / cycleMs);
      if (loadedUnits + cargoUnits < needed) {
        ammoProblems.push(`${consuming.length} weapon(s) of type ${typeID} have ${loadedUnits + cargoUnits}/${needed} charges aboard`);
      }
    }
    fit.weaponDoctrine = fit.weaponDoctrine || cap.weapons[0].family;
    fit.weaponCount = cap.weapons.length;
    fit.weaponRange = rangedWeapons ? reach : 0;
    fit.weaponHoldRange = rangedWeapons ? Math.max(MIN_HOLD_RANGE_METERS, Math.min(MAX_HOLD_RANGE_METERS, hold)) : 0;
    fit.weaponDamagePerSecond = weaponDps;
    fit.ammunitionProblems = ammoProblems;
    fit.ammunitionReady = ammoProblems.length === 0;
  }

  const effectiveCapDemand = sustainedCapPerSec + weaponCapPerSec + pulsedCapPerSec;
  fit.capacitorUsePerSecond = effectiveCapDemand;
  fit.capacitorStable = effectiveCapDemand <= 0 || peakPerSec >= effectiveCapDemand * 1.1;

  const wantsDrones = Number(fit.requiredDrones) > 0;
  const dronesReady = !wantsDrones || (fit.droneSetReady === true && fit.droneCapacityReady === true && fit.droneAttackRange > 0 && fit.droneControlRange > 0);
  const weaponsReady = cap.weapons.length > 0 ? (rangedWeapons === cap.weapons.length && fit.ammunitionReady) : fit.ammunitionReady;
  const hasOffense = cap.weapons.length > 0 || (fit.droneAttackRange > 0 && fit.totalDrones > 0);
  const resistancesKnown = Object.keys(fit.shieldResistances || {}).length === 4;

  fit.ready = dronesReady && weaponsReady && hasOffense && fit.capacitorStable && resistancesKnown;
  const problems = [];
  if (!dronesReady) {
    if (!fit.droneSetReady) problems.push("required combat drones are missing from the drone bay");
    if (!fit.droneCapacityReady) problems.push("drone bandwidth, bay volume or active-drone skill is insufficient");
    if (!fit.droneAttackRange || !fit.droneControlRange) problems.push("Dogma has no attack/control range for combat drones");
  }
  if (!weaponsReady) problems.push(...(fit.ammunitionProblems || ["fitted weapons have no valid Dogma range"]));
  if (!hasOffense) problems.push("ship has neither ready weapons nor combat drones");
  if (!fit.capacitorStable) problems.push("active module capacitor demand exceeds peak recharge");
  if (!resistancesKnown) problems.push("ship resistances are incomplete in Dogma");
  fit.readinessProblems = problems;
  return fit;
}

function assessSmartSafety(bot, state, fit, baseSafety, entity) {
  if (!state || !fit || state.inSpace !== true || state.isCapsule === true) return baseSafety;
  if (baseSafety && baseSafety.action === "withdraw" &&
      !["armor-or-hull-damage", "shield-reserve-low", "scrambled-under-pressure"].includes(baseSafety.reason)) {
    return baseSafety;
  }

  const shipID = Number(fit.shipID || (entity && entity.itemID)) || 0;
  const now = Date.now();
  const shieldRatio = clamp01(state.shield ?? fit.liveShield, 1);
  const armorRatio = 1 - clamp01(state.armorDamage ?? fit.armorDamage, 0);
  const hullDamage = clamp01(state.hullDamage ?? fit.hullDamage, 0);
  const capRatio = clamp01(state.capacitorRatio ?? fit.capacitorRatio, 1);
  const isArmorTank = fit.tankProfile === "armor";
  const primaryRatio = isArmorTank ? armorRatio : shieldRatio;

  let secondsToBreach = Number.POSITIVE_INFINITY;
  if (shipID > 0) {
    const prev = healthTrendCache.get(shipID);
    if (prev && now > prev.at && now - prev.at <= 30_000) {
      const dtSec = (now - prev.at) / 1000;
      const drop = prev.primaryRatio - primaryRatio;
      if (drop > 0.015 && dtSec >= 0.5) {
        const drainPerSec = drop / dtSec;
        secondsToBreach = Math.max(0, (primaryRatio - 0.20) / drainPerSec);
      }
    }
    if (healthTrendCache.size > 4096) healthTrendCache.clear();
    healthTrendCache.set(shipID, { at: now, primaryRatio });
  }

  const scrambled = Number(state.warpScrambleStatus) > 0;
  const withdrawAction = scrambled ? "clear-tackle-and-withdraw" : "withdraw";

  if (hullDamage > 0.03) {
    return { safe: false, action: withdrawAction, reason: "hull-damage-breach" };
  }
  if (secondsToBreach < 12 && primaryRatio < 0.72) {
    return { safe: false, action: withdrawAction, reason: "ttd-incoming-dps-spike" };
  }

  if (isArmorTank) {
    const minArmor = capRatio < 0.25 ? 0.55 : 0.42;
    if (armorRatio < minArmor) {
      return { safe: false, action: withdrawAction, reason: "armor-reserve-low" };
    }
    return { safe: true, action: "continue", reason: "armor-tank-healthy" };
  }

  if ((1 - armorRatio) > 0.12) {
    return { safe: false, action: withdrawAction, reason: "armor-or-hull-damage" };
  }
  const minShield = capRatio < 0.25 ? 0.60 : 0.45;
  if (shieldRatio < minShield) {
    return { safe: false, action: withdrawAction, reason: "shield-reserve-low" };
  }
  return { safe: true, action: "continue", reason: "shield-tank-healthy" };
}

function manageActiveDefense(session, entity, cap) {
  const effects = activeEffects(entity);
  const spaceRuntime = require("../../space/runtime");
  const cond = entity && entity.conditionState || {};
  const shieldRatio = clamp01(cond.shieldCharge ?? 1, 1);
  const armorDamage = clamp01(cond.armorDamage ?? 0, 0);
  const capRatio = clamp01(entity && entity.capacitorChargeRatio, 1);

  for (const h of cap.activeHardeners) {
    const isOn = effects.has(h.moduleID);
    if (capRatio >= 0.20 && !isOn) {
      spaceRuntime.activateGenericModule(session, h.module, h.effectName, { repeat: null });
    } else if (capRatio < 0.12 && isOn) {
      spaceRuntime.deactivateGenericModule(session, h.moduleID, { reason: "manual" });
    }
  }

  for (const sb of cap.shieldBoosters) {
    const isOn = effects.has(sb.moduleID);
    if (shieldRatio < 0.78 && capRatio >= 0.18 && !isOn) {
      spaceRuntime.activateGenericModule(session, sb.module, sb.effectName, { repeat: null });
    } else if ((shieldRatio >= 0.93 || capRatio < 0.12) && isOn) {
      spaceRuntime.deactivateGenericModule(session, sb.moduleID, { reason: "manual" });
    }
  }

  for (const ar of cap.armorRepairers) {
    const isOn = effects.has(ar.moduleID);
    if (armorDamage > 0.10 && capRatio >= 0.18 && !isOn) {
      spaceRuntime.activateGenericModule(session, ar.module, ar.effectName, { repeat: null });
    } else if ((armorDamage <= 0.02 || capRatio < 0.12) && isOn) {
      spaceRuntime.deactivateGenericModule(session, ar.moduleID, { reason: "manual" });
    }
  }
}

function managePropulsion(session, entity, cap, shouldBurn, scrambled = false) {
  if (!cap.propulsion) return false;
  const prop = cap.propulsion;
  const effects = activeEffects(entity);
  const isOn = effects.has(prop.moduleID) || Boolean(entity && entity.speedBoostFactor > 0);
  const capRatio = clamp01(entity && entity.capacitorChargeRatio, 1);
  const spaceRuntime = require("../../space/runtime");

  const blocked = (prop.isMwd && scrambled) || capRatio < (prop.isMwd ? 0.42 : 0.32);
  if (shouldBurn && !blocked) {
    if (!isOn && typeof spaceRuntime.activatePropulsionModule === "function") {
      const res = spaceRuntime.activatePropulsionModule(session, prop.module, prop.effectName, { repeat: null });
      return Boolean(res && res.success);
    }
    return isOn;
  }
  if (isOn && (!shouldBurn || blocked) && typeof spaceRuntime.deactivatePropulsionModule === "function") {
    spaceRuntime.deactivatePropulsionModule(session, prop.moduleID, { reason: "manual" });
  }
  return false;
}

function manageEwar(session, entity, cap, target, distance, angularVel, mode = "security") {
  if (!cap.ewar.length || !target) return;
  const effects = activeEffects(entity);
  const capRatio = clamp01(entity && entity.capacitorChargeRatio, 1);
  const spaceRuntime = require("../../space/runtime");
  const targetID = Number(target.itemID) || 0;
  const isPlayerOrPvp = Boolean(target.session) || ["piracy", "war", "gate-camp", "nullsec-conflict"].includes(mode);

  for (const ew of cap.ewar) {
    const active = effects.get(ew.moduleID);
    if (active && Number(active.targetID) && Number(active.targetID) !== targetID) {
      spaceRuntime.deactivateGenericModule(session, ew.moduleID, { reason: "manual" });
      continue;
    }
    if (capRatio < 0.28 || distance > ew.range) {
      if (active) spaceRuntime.deactivateGenericModule(session, ew.moduleID, { reason: "manual" });
      continue;
    }
    const wantPoint = (ew.kind === "scram" || ew.kind === "disrupt") && (isPlayerOrPvp || Number(target.warpScrambleStatus) === 0);
    const wantWeb = ew.kind === "web" && (isPlayerOrPvp || angularVel > 0.015 || distance < ew.range * 0.9);
    if ((wantPoint || wantWeb) && !active) {
      spaceRuntime.activateGenericModule(session, ew.module, ew.effectName, { targetID, repeat: null });
    }
  }
}

function selectOptimalChargeByType(characterID, shipID, weapons, target, distance, cargoItems, shipItem) {
  const wanted = new Map();
  for (const w of weapons) {
    if (wanted.has(w.typeID) || w.chargeOptional) continue;
    wanted.set(w.typeID, 0);
    const candidates = new Map();
    if (w.charge) candidates.set(Number(w.charge.typeID), w.charge);
    for (const item of compatibleCargo(characterID, shipID, w.typeID, cargoItems)) {
      if (!candidates.has(Number(item.typeID))) candidates.set(Number(item.typeID), item);
    }
    if (candidates.size < 2) continue;

    let bestTypeID = 0;
    let bestEffectiveDps = -1;
    for (const [cTypeID, cItem] of candidates.entries()) {
      const prof = getWeaponProfile(characterID, shipID, w, cItem, shipItem);
      if (!prof || !(prof.reach > 0)) continue;
      let rangeFactor = 1;
      if (prof.family !== "missileLauncher") {
        const beyond = Math.max(0, distance - prof.optimal);
        rangeFactor = prof.falloff > 0 ? Math.pow(0.5, Math.pow(beyond / prof.falloff, 2)) : (beyond > 0 ? 0.05 : 1);
      } else if (distance > prof.reach) {
        rangeFactor = 0.05;
      }
      const loadedBonus = w.charge && Number(w.charge.typeID) === cTypeID ? 1.08 : 1.0;
      const score = prof.damagePerSecond * rangeFactor * loadedBonus;
      if (score > bestEffectiveDps) {
        bestEffectiveDps = score;
        bestTypeID = cTypeID;
      }
    }
    if (bestTypeID > 0) wanted.set(w.typeID, bestTypeID);
  }
  for (const [k, v] of wanted) {
    if (!v) wanted.delete(k);
  }
  return wanted.size ? wanted : null;
}

function reloadWeapons(bot, session, shipID, weaponsToReload, state, now, wantedMap, cargoItems) {
  const fitting = fittingState();
  const byType = new Map();
  for (const w of weaponsToReload) {
    if (Number(state.reloadUntil.get(w.moduleID)) > now) continue;
    const list = byType.get(w.typeID) || [];
    list.push(w);
    byType.set(w.typeID, list);
  }
  const requested = [];
  for (const [typeID, group] of byType) {
    const compat = compatibleCargo(bot.characterID, shipID, typeID, cargoItems);
    if (!compat.length) continue;
    const preferredID = (wantedMap && wantedMap.get(typeID)) || (group[0].charge && Number(group[0].charge.typeID)) || state.lastChargeTypeID.get(typeID) || 0;
    let stacks = preferredID ? compat.filter((i) => Number(i.typeID) === Number(preferredID)) : [];
    if (!stacks.length) {
      const topType = Number(compat[0].typeID);
      stacks = compat.filter((i) => Number(i.typeID) === topType);
    }
    const reloadMs = Math.max(500, Number(fitting.getTypeAttributeValue(typeID, "reloadTime")) || DEFAULT_RELOAD_MS);
    try {
      const DogmaService = require("../dogma/dogmaService");
      serviceInstance(DogmaService).Handle_LoadAmmo([
        shipID,
        group.map((w) => w.moduleID),
        stacks.map((i) => Number(i.itemID)),
        shipID,
      ], session);
      for (const w of group) {
        state.reloadUntil.set(w.moduleID, now + reloadMs + 1_200);
        requested.push(w.moduleID);
      }
    } catch (_) {
      for (const w of group) state.reloadUntil.set(w.moduleID, now + 5_000);
    }
  }
  return requested;
}

function loadFighterTubes(bot, session, shipID) {
  const itemStore = require("../inventory/itemStore");
  const fighterInv = require("../fighter/fighterInventory");
  const FighterMgrService = require("../fighter/fighterMgrService");
  const mgr = serviceInstance(FighterMgrService);
  const shipItem = resolveShipItem(shipID);
  const shipTypeID = Number(shipItem && shipItem.typeID) || 0;
  const maxTubes = Math.max(0, Math.trunc(Number(fittingState().getTypeAttributeValue(shipTypeID, "fighterTubes")) || 0));
  if (!maxTubes) return [];

  const tubeFlags = (itemStore.FIGHTER_TUBE_FLAGS || fighterInv.FIGHTER_TUBE_FLAGS || []).slice(0, maxTubes);
  const bayStacks = (itemStore.listContainerItems(bot.characterID, shipID, itemStore.ITEM_FLAGS.FIGHTER_BAY, null) || [])
    .filter((item) => item && fighterInv.isFighterItemRecord(item) && unitsOf(item) > 0);

  const readyTubes = [];
  let bayIdx = 0;
  for (const tubeFlag of tubeFlags) {
    const existing = (itemStore.listContainerItems(bot.characterID, shipID, tubeFlag, null) || [])[0];
    if (existing) {
      readyTubes.push(tubeFlag);
      continue;
    }
    while (bayIdx < bayStacks.length) {
      const candidate = bayStacks[bayIdx++];
      try {
        if (mgr.Handle_LoadFightersToTube([Number(candidate.itemID), tubeFlag], session, {})) {
          readyTubes.push(tubeFlag);
          break;
        }
      } catch (_) { /* tube restriction, try next stack */ }
    }
  }
  return readyTubes;
}

function engageCarrierFighters(bot, context, cap) {
  const { session, scene, entity, target, space } = context;
  const shipID = Number(entity.itemID) || 0;
  const targetID = Number(target.itemID) || 0;
  const FighterMgrService = require("../fighter/fighterMgrService");
  const fighterRuntime = require("../fighter/fighterRuntime");
  const mgr = serviceInstance(FighterMgrService);
  const state = shipRuntimeState(shipID);

  manageActiveDefense(session, entity, cap);

  let inSpaceRows = fighterRuntime.buildFightersInSpaceRowsForShip(scene, shipID) || [];
  if (inSpaceRows.length < cap.fighterTubes) {
    const readyTubes = loadFighterTubes(bot, session, shipID);
    if (readyTubes.length > 0) {
      try {
        mgr.Handle_LaunchFightersFromTubes([readyTubes], session, {});
        inSpaceRows = fighterRuntime.buildFightersInSpaceRowsForShip(scene, shipID) || [];
        state.fighterTargetID = 0;
      } catch (_) {}
    }
  }

  const lockedTargets = typeof scene.getTargetsForEntity === "function"
    ? scene.getTargetsForEntity(entity).map(Number)
    : [];
  let locked = lockedTargets.includes(targetID);
  if (!locked && space && typeof space.lockTarget === "function") {
    const lockRes = space.lockTarget(bot, targetID);
    if (lockRes && lockRes.success && !(lockRes.data && lockRes.data.pending)) locked = true;
  }

  const squadronIDs = inSpaceRows.map((row) => Number(Array.isArray(row) ? row[1] : row.fighterID || row.itemID)).filter((id) => id > 0);
  let firing = 0;
  if (squadronIDs.length > 0 && locked) {
    try {
      if (state.fighterTargetID !== targetID) {
        mgr.Handle_ExecuteMovementCommandOnFighters([squadronIDs, "ORBIT", targetID, 4_500], session, {});
        state.fighterTargetID = targetID;
      }
      mgr.Handle_CmdActivateAbilitySlots([squadronIDs, 0, targetID], session, {});
      firing = squadronIDs.length;
    } catch (_) {}
  }

  const destroyed = !scene.getEntityByID(targetID);
  return {
    weapons: cap.fighterTubes,
    firing,
    reloading: 0,
    locked,
    moving: false,
    destroyed,
    refusals: [],
    delayMs: destroyed ? 1_000 : (!locked ? 3_000 : 8_000),
  };
}

function manageSplitFireDrones(session, scene, entity, primaryTarget) {
  if (!(scene && scene.dynamicEntities instanceof Map)) return;
  const shipID = Number(entity.itemID) || 0;
  const drones = [];
  const sourceSet = scene.droneEntityIDs instanceof Set ? scene.droneEntityIDs : scene.dynamicEntities.keys();
  for (const id of sourceSet) {
    const d = scene.dynamicEntities.get(id) ?? scene.dynamicEntities.get(Number(id));
    if (d && d.kind === "drone" && Number(d.controllerID) === shipID) drones.push(d);
  }
  if (!drones.length) return;

  const primaryRadius = Number(primaryTarget && primaryTarget.radius) || 0;
  if (primaryRadius < 90) return;

  let bestSecondary = null;
  let bestDist = 18_000;
  for (const ent of scene.dynamicEntities.values()) {
    if (!ent || ent.itemID === shipID || ent.itemID === primaryTarget.itemID) continue;
    if (ent.destroying || ent.destroyed || !ent.nativeNpc) continue;
    if ((Number(ent.radius) || 999) > 85) continue;
    const d = surfaceDistance(entity, ent);
    if (d < bestDist) {
      bestDist = d;
      bestSecondary = ent;
    }
  }
  const desiredTargetID = bestSecondary ? Number(bestSecondary.itemID) : Number(primaryTarget.itemID);
  if (drones.some((d) => Number(d.targetID) !== desiredTargetID)) {
    try {
      require("../drone/droneRuntime").commandEngage(
        session,
        drones.map((d) => Number(d.itemID)),
        desiredTargetID,
      );
    } catch (_) {}
  }
}

function engageTactical(bot, context = {}) {
  const { session, scene, entity, target, space, noManeuver = false, mode = "security" } = context;
  const shipID = Number(entity && entity.itemID) || 0;
  const targetID = Number(target && target.itemID) || 0;
  if (!bot || !session || !scene || !shipID || !targetID) return null;

  // Offline guns are skipped below, so bring them online first
  // (playerBotModuleOnlineRuntime): offline weapons left pilots on drones only.
  try { require("./playerBotModuleOnlineRuntime").ensureShipModulesOnline(bot, session, shipID); } catch (_) { /* skipped while offline */ }
  const cap = getShipCapabilities(bot.characterID, shipID);
  const scrambled = Number(entity.warpScrambleStatus) > 0;

  manageActiveDefense(session, entity, cap);
  // EWAR, boosts, capacitor, siege and bastion, smartbombs and the rest
  // (playerBotModuleUseRuntime; throttled when the combat step ran it).
  try { require("./playerBotModuleUseRuntime").useModules(bot, { scene, entity, session }, { target, mode }); } catch (_) { /* modules */ }

  if (cap.isCarrier) {
    return engageCarrierFighters(bot, context, cap);
  }

  const dist = surfaceDistance(entity, target);
  const angVel = angularVelocityRadPerSec(entity, target);

  if (!cap.weapons.length) {
    if (!noManeuver && cap.propulsion) {
      managePropulsion(session, entity, cap, dist > 16_000, scrambled);
    }
    const lockedNow = typeof scene.getTargetsForEntity === "function" &&
      scene.getTargetsForEntity(entity).map(Number).includes(targetID);
    if (lockedNow && cap.ewar.length) {
      manageEwar(session, entity, cap, target, dist, angVel, mode);
    } else if (cap.ewar.length && dist <= 24_000 && space && typeof space.lockTarget === "function") {
      space.lockTarget(bot, targetID);
    }
    return null;
  }

  const cargoItems = readCargoItems(bot.characterID, shipID);
  const state = shipRuntimeState(shipID);
  const now = Date.now();
  const effects = activeEffects(entity);

  let reach = Number.POSITIVE_INFINITY;
  let hold = Number.POSITIVE_INFINITY;
  let minTracking = Number.POSITIVE_INFINITY;
  let isTurretHull = false;

  for (const w of cap.weapons) {
    if (w.charge) state.lastChargeTypeID.set(w.typeID, Number(w.charge.typeID));
    const compat = w.charge ? null : compatibleCargo(bot.characterID, shipID, w.typeID, cargoItems);
    const prof = getWeaponProfile(bot.characterID, shipID, w, w.charge || (compat && compat[0]) || null, cap.shipItem);
    if (prof && prof.reach > 0) {
      reach = Math.min(reach, prof.reach);
      hold = Math.min(hold, prof.hold);
      if (prof.family !== "missileLauncher" && prof.trackingSpeed > 0) {
        isTurretHull = true;
        minTracking = Math.min(minTracking, prof.trackingSpeed);
      }
    }
  }
  if (!Number.isFinite(reach)) reach = 10_000;
  hold = Number.isFinite(hold) ? Math.max(MIN_HOLD_RANGE_METERS, Math.min(MAX_HOLD_RANGE_METERS, hold)) : 5_000;

  const idle = (w) => !effects.has(w.moduleID);
  const wanted = selectOptimalChargeByType(bot.characterID, shipID, cap.weapons, target, dist, cargoItems, cap.shipItem);
  const empty = cap.weapons.filter((w) => !w.charge && !w.chargeOptional && idle(w));
  const changing = wanted
    ? cap.weapons.filter((w) => {
      if (!w.charge || !idle(w)) return false;
      const wantID = wanted.get(w.typeID);
      if (!wantID || Number(w.charge.typeID) === wantID) {
        state.changing.delete(w.moduleID);
        return false;
      }
      const prevAsk = state.changing.get(w.moduleID);
      return !prevAsk || prevAsk.typeID !== wantID || now > prevAsk.until + 60_000;
    })
    : [];
  const spaceRuntime = require("../../space/runtime");
  if (wanted) {
    for (const w of cap.weapons) {
      if (w.family === "laserTurret" && w.charge && !idle(w)) {
        const wantID = wanted.get(w.typeID);
        const curProf = getWeaponProfile(bot.characterID, shipID, w, w.charge, cap.shipItem);
        if (wantID && Number(w.charge.typeID) !== wantID && curProf && dist > curProf.reach) {
          spaceRuntime.deactivateGenericModule(session, w.moduleID, { reason: "manual" });
        }
      }
    }
  }

  let reloadingCount = 0;
  if (empty.length || changing.length) {
    const requested = reloadWeapons(bot, session, shipID, [...empty, ...changing], state, now, wanted, cargoItems);
    for (const w of changing) {
      if (requested.includes(w.moduleID)) {
        state.changing.set(w.moduleID, {
          typeID: wanted.get(w.typeID),
          until: Number(state.reloadUntil.get(w.moduleID)) || now,
        });
      }
    }
    reloadingCount = [...empty, ...changing].filter((w) => Number(state.reloadUntil.get(w.moduleID)) > now).length;
  }

  let moving = false;
  const refusals = [];
  const trackingStarved = isTurretHull && Number.isFinite(minTracking) && dist < 6_500 && angVel > minTracking * 0.58;
  if (!noManeuver) {
    if (trackingStarved && space && typeof space.approach === "function") {
      const pullRange = Math.min(MAX_HOLD_RANGE_METERS, Math.max(hold, 9_000));
      space.approach(bot, targetID, pullRange);
      managePropulsion(session, entity, cap, true, scrambled);
      moving = true;
    } else if (dist > hold * (entity.mode === "ORBIT" ? 1.45 : 1.15)) {
      if (space && typeof space.approach === "function") {
        const moved = space.approach(bot, targetID, hold);
        if (!moved || moved.success !== true) refusals.push("approach-refused");
      }
      managePropulsion(session, entity, cap, dist > hold * 1.35, scrambled);
      moving = true;
    } else {
      managePropulsion(session, entity, cap, !cap.propulsion?.isMwd && hold <= 6_000, scrambled);
      if (hold <= 12_000 && entity.mode !== "ORBIT") {
        try {
          const BeyonceService = require("../ship/beyonceService");
          serviceInstance(BeyonceService).Handle_CmdOrbit([targetID, Math.round(hold)], session);
        } catch (_) {}
      }
    }
  }

  const lockedTargets = typeof scene.getTargetsForEntity === "function"
    ? scene.getTargetsForEntity(entity).map(Number)
    : [];
  let locked = lockedTargets.includes(targetID);
  if (!locked) {
    const lockRes = space && typeof space.lockTarget === "function"
      ? space.lockTarget(bot, targetID)
      : { success: false, errorMsg: "NO_TARGETING" };
    if (!lockRes || lockRes.success !== true) {
      const code = String(lockRes && (lockRes.errorMsg || lockRes.message) || "rejected");
      if (code === "TARGET_OUT_OF_RANGE" && !noManeuver && space && typeof space.approach === "function") {
        space.approach(bot, targetID, MIN_HOLD_RANGE_METERS);
        managePropulsion(session, entity, cap, true, scrambled);
        moving = true;
      } else {
        refusals.push(`lock: ${code}`);
      }
    } else if (!(lockRes.data && lockRes.data.pending)) {
      locked = true;
    }
    if (!locked) {
      return { weapons: cap.weapons.length, firing: 0, reloading: reloadingCount, locked: false, moving, destroyed: false, refusals, delayMs: 3_000 };
    }
  }

  manageEwar(session, entity, cap, target, dist, angVel, mode);
  manageSplitFireDrones(session, scene, entity, target);

  let firing = 0;
  for (const w of cap.weapons) {
    const active = effects.get(w.moduleID);
    if (active) {
      if (Number(active.targetID) === targetID) {
        firing += 1;
      } else {
        spaceRuntime.deactivateGenericModule(session, w.moduleID, { reason: "manual" });
      }
      continue;
    }
    if (!w.charge && !w.chargeOptional) continue;
    if (Number(state.reloadUntil.get(w.moduleID)) > now && !w.charge) continue;
    const chg = state.changing.get(w.moduleID);
    if (chg && chg.until > now) continue;
    const prof = getWeaponProfile(bot.characterID, shipID, w, w.charge, cap.shipItem);
    const wReach = prof && prof.reach > 0 ? prof.reach : reach;
    if (wReach > 0 && dist > wReach * 1.05) continue;

    const act = spaceRuntime.activateGenericModule(session, w.module, w.effectName, {
      targetID,
      repeat: null,
    });
    if (act && act.success) {
      firing += 1;
    } else {
      if (!scene.getEntityByID(targetID)) break;
      const code = String(act && act.errorMsg || "rejected");
      if (!refusals.includes(code)) refusals.push(code);
    }
  }

  const destroyed = !scene.getEntityByID(targetID);
  return {
    weapons: cap.weapons.length,
    firing,
    reloading: reloadingCount,
    locked: true,
    moving,
    destroyed,
    refusals,
    delayMs: destroyed ? 1_000 : (firing === cap.weapons.length && !moving ? 10_000 : 5_000),
  };
}

function chooseSmartTarget(candidates, mode, context) {
  if (!Array.isArray(candidates) || candidates.length <= 1 || !context || !context.entity) return null;
  const self = context.entity;
  const tacklerIDs = new Set();
  const ewarIDs = new Set();
  if (Array.isArray(self.incomingEffects)) {
    for (const rec of self.incomingEffects) {
      const fam = String(rec && rec.family || "");
      const src = Number(rec && (rec.sourceID || rec.attackerID || rec.entityID)) || 0;
      if (!src) continue;
      if (TACKLE_FAMILIES.has(fam)) tacklerIDs.add(src);
      else ewarIDs.add(src);
    }
  }
  const scored = candidates.map((cand) => {
    const id = Number(cand && cand.itemID) || 0;
    const dist = surfaceDistance(self, cand);
    const cond = cand.conditionState || {};
    const hpLeftRatio = Math.max(0.1, (clamp01(cond.shieldCharge ?? 1, 1) + (1 - clamp01(cond.armorDamage, 0))) * 0.5);
    let score = 0;
    if (tacklerIDs.has(id)) score += 500;
    else if (ewarIDs.has(id)) score += 220;
    if (cand.session) score += 160;
    score += (1 - hpLeftRatio) * 140;
    score -= Math.min(200, dist / 250);
    return { cand, score, id };
  });
  scored.sort((a, b) => b.score - a.score || a.id - b.id);
  return scored[0] ? scored[0].cand : null;
}

function isTackleRecord(bot, entity, record) {
  if (!record || !TACKLE_FAMILIES.has(String(record.family || ""))) return false;
  const shipID = Number(entity && entity.itemID) || 0;
  if (!bot || !shipID) return false;
  const cap = getShipCapabilities(bot.characterID, shipID);
  return cap.weapons.length > 0 || cap.isCarrier;
}

function prepareDockedShipAfterFit(bot, session, shipID) {
  const id = Number(shipID) || 0;
  if (!bot || !session || !id) return { loadedWeapons: 0, loadedTubes: 0 };
  const cap = getShipCapabilities(bot.characterID, id);
  let loadedWeapons = 0;
  const empty = cap.weapons.filter((w) => !w.charge && !w.chargeOptional);
  if (empty.length) {
    const cargo = readCargoItems(bot.characterID, id);
    loadedWeapons = reloadWeapons(bot, session, id, empty, shipRuntimeState(id), Date.now(), null, cargo).length;
  }
  const loadedTubes = cap.isCarrier ? loadFighterTubes(bot, session, id).length : 0;
  return { loadedWeapons, loadedTubes };
}

function disengageAndRecall(bot, context = {}) {
  const { session, scene, entity } = context;
  const shipID = Number(entity && entity.itemID) || 0;
  if (!bot || !session || !shipID) return;
  const cap = getShipCapabilities(bot.characterID, shipID);
  const effects = activeEffects(entity);
  const spaceRuntime = require("../../space/runtime");

  for (const w of cap.weapons) {
    if (effects.has(w.moduleID)) {
      spaceRuntime.deactivateGenericModule(session, w.moduleID, { reason: "manual" });
    }
  }
  for (const ew of cap.ewar) {
    if (effects.has(ew.moduleID)) {
      spaceRuntime.deactivateGenericModule(session, ew.moduleID, { reason: "manual" });
    }
  }
  if (cap.propulsion) {
    managePropulsion(session, entity, cap, false, false);
  }
  if (cap.isCarrier && scene) {
    shipRuntimeState(shipID).fighterTargetID = 0;
    try {
      const fighterRuntime = require("../fighter/fighterRuntime");
      if (typeof fighterRuntime.queueControlledFightersReturnToTubes === "function") {
        fighterRuntime.queueControlledFightersReturnToTubes(scene, entity);
      } else {
        const rows = fighterRuntime.buildFightersInSpaceRowsForShip(scene, shipID) || [];
        const ids = rows.map((r) => Number(Array.isArray(r) ? r[1] : r.fighterID || r.itemID)).filter((x) => x > 0);
        if (ids.length) serviceInstance(require("../fighter/fighterMgrService")).Handle_RecallFightersToTubes([ids], session, {});
      }
    } catch (_) {}
  }
}

function pulseLootingPropulsion(bot, session, entity, distanceMeters) {
  const shipID = Number(entity && entity.itemID) || 0;
  if (!bot || !session || !shipID) return false;
  const cap = getShipCapabilities(bot.characterID, shipID);
  if (!cap.propulsion) return false;
  return managePropulsion(session, entity, cap, distanceMeters > 3_500 && distanceMeters <= 50_000, Number(entity.warpScrambleStatus) > 0);
}

module.exports = {
  angularVelocityRadPerSec,
  assessSmartSafety,
  chooseSmartTarget,
  disengageAndRecall,
  engageTactical,
  enhanceCombatFitSnapshot,
  getShipCapabilities,
  isTackleRecord,
  loadFighterTubes,
  manageActiveDefense,
  manageEwar,
  managePropulsion,
  prepareDockedShipAfterFit,
  pulseLootingPropulsion,
  selectOptimalChargeByType,
};
