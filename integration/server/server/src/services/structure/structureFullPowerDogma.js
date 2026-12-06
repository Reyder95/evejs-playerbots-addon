"use strict";

const {
  round6,
  toFiniteNumber,
} = require("../../common/numbers");

const path = require("path");

const {
  listContainerItems,
} = require(path.join(__dirname, "../inventory/itemStore"));
const {
  buildShipResourceState,
  getTypeAttributeValue,
  isEffectivelyOnlineModule,
  isShipFittingFlag,
  typeHasEffectName,
} = require(path.join(__dirname, "../fitting/liveFittingState"));
const {
  resolveItemByTypeID,
} = require(path.join(__dirname, "../inventory/itemTypeRegistry"));
const {
  STRUCTURE_UPKEEP_STATE,
} = require(path.join(__dirname, "./structureConstants"));
const {
  isStructureServiceModuleType,
} = require(path.join(__dirname, "./structureServiceAuthority"));

const ATTRIBUTE_STRUCTURE_FULL_POWER_HP_MULTIPLIER =
  "structureFullPowerStateHitpointMultiplier";
const ATTRIBUTE_SERVICE_MODULE_FULL_POWER_HP_MULTIPLIER =
  "serviceModuleFullPowerStateHitpointMultiplier";
const ATTRIBUTE_SERVICE_MODULE_FULL_POWER_ARMOR_PLATING_MULTIPLIER =
  "serviceModuleFullPowerStateArmorPlatingMultiplier";
const EFFECT_STRUCTURE_ARMOR_HP_BONUS = "structureArmorHPBonus";
const STRUCTURE_SERVICE_SLOT_FLAGS = Object.freeze([164, 165, 166, 167, 168, 169, 170, 171]);

function toInt(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.trunc(numeric) : fallback;
}

function toPositiveInt(value, fallback = 0) {
  const numeric = toInt(value, fallback);
  return numeric > 0 ? numeric : fallback;
}

function getBaseStructureHitpoints(structure = {}) {
  const typeID = toPositiveInt(structure.typeID, 0);
  return {
    shieldCapacity: Math.max(0, toFiniteNumber(
      structure.shieldCapacity,
      getTypeAttributeValue(typeID, "shieldCapacity"),
    )),
    armorHP: Math.max(0, toFiniteNumber(
      structure.armorHP,
      getTypeAttributeValue(typeID, "armorHP"),
    )),
    structureHP: Math.max(0, toFiniteNumber(
      structure.hullHP ?? structure.structureHP,
      getTypeAttributeValue(typeID, "hp", "structureHP"),
    )),
  };
}

function isOnlineStructureServiceModule(item) {
  return Boolean(
    item &&
    STRUCTURE_SERVICE_SLOT_FLAGS.includes(toInt(item.flagID, 0)) &&
    isShipFittingFlag(item.flagID) &&
    isStructureServiceModuleType(item.typeID) &&
    isEffectivelyOnlineModule(item),
  );
}

function listOnlineStructureServiceModuleItems(structureID) {
  const numericStructureID = toPositiveInt(structureID, 0);
  if (!numericStructureID) {
    return [];
  }
  return listContainerItems(null, numericStructureID, null, null, { where: (entry) => entry && isShipFittingFlag(entry.flagID) })
    .filter(isOnlineStructureServiceModule)
    .sort((left, right) => (
      toInt(left.flagID, 0) - toInt(right.flagID, 0) ||
      toInt(left.itemID, 0) - toInt(right.itemID, 0)
    ));
}

function isOnlineStructureArmorPlatingModule(item) {
  return Boolean(
    item &&
    isShipFittingFlag(item.flagID) &&
    typeHasEffectName(item.typeID, EFFECT_STRUCTURE_ARMOR_HP_BONUS) &&
    isEffectivelyOnlineModule(item),
  );
}

function listOnlineStructureArmorPlatingItems(structureID) {
  const numericStructureID = toPositiveInt(structureID, 0);
  if (!numericStructureID) {
    return [];
  }
  return listContainerItems(null, numericStructureID, null, null, { where: (entry) => entry && isShipFittingFlag(entry.flagID) })
    .filter(isOnlineStructureArmorPlatingModule)
    .sort((left, right) => (
      toInt(left.flagID, 0) - toInt(right.flagID, 0) ||
      toInt(left.itemID, 0) - toInt(right.itemID, 0)
    ));
}

function resolveAssignedMultiplier(onlineServiceModules, attributeName, fallback = 1) {
  const values = (Array.isArray(onlineServiceModules) ? onlineServiceModules : [])
    .map((item) => toFiniteNumber(getTypeAttributeValue(item.typeID, attributeName), NaN))
    .filter((value) => Number.isFinite(value) && value > 0);
  if (values.length === 0) {
    return fallback;
  }
  // TQ's effect is a post-assignment from the online service module to the
  // structure. Current data authors all service modules with the same value,
  // but max keeps mixed future data deterministic without weakening HP.
  return Math.max(...values);
}

function resolveStructureFullPowerDogma(structure = {}, options = {}) {
  const structureID = toPositiveInt(
    structure.structureID || structure.itemID || options.structureID,
    0,
  );
  const typeID = toPositiveInt(structure.typeID, 0);
  const onlineServiceModules = Array.isArray(options.onlineServiceModules)
    ? options.onlineServiceModules.filter(isOnlineStructureServiceModule)
    : listOnlineStructureServiceModuleItems(structureID);
  const hasOnlineServiceModule = onlineServiceModules.length > 0;
  const baseHitpointMultiplier = Math.max(0, toFiniteNumber(
    getTypeAttributeValue(typeID, ATTRIBUTE_STRUCTURE_FULL_POWER_HP_MULTIPLIER),
    1,
  ));
  const hitpointMultiplier = hasOnlineServiceModule
    ? resolveAssignedMultiplier(
        onlineServiceModules,
        ATTRIBUTE_SERVICE_MODULE_FULL_POWER_HP_MULTIPLIER,
        baseHitpointMultiplier || 1,
      )
    : (baseHitpointMultiplier || 1);
  const armorPlatingMultiplier = hasOnlineServiceModule
    ? resolveAssignedMultiplier(
        onlineServiceModules,
        ATTRIBUTE_SERVICE_MODULE_FULL_POWER_ARMOR_PLATING_MULTIPLIER,
        0,
      )
    : 0;

  return {
    isFullPower: hasOnlineServiceModule,
    upkeepState: hasOnlineServiceModule
      ? STRUCTURE_UPKEEP_STATE.FULL_POWER
      : STRUCTURE_UPKEEP_STATE.LOW_POWER,
    onlineServiceModuleCount: onlineServiceModules.length,
    hitpointMultiplier: Math.max(1, hitpointMultiplier),
    armorPlatingMultiplier: Math.max(0, armorPlatingMultiplier),
    onlineServiceModuleTypeIDs: onlineServiceModules
      .map((item) => toPositiveInt(item && item.typeID, 0))
      .filter(Boolean),
  };
}

const ATTRIBUTE_ID_SHIELD_CAPACITY = 263;
const ATTRIBUTE_ID_ARMOR_HP = 265;
const ATTRIBUTE_ID_STRUCTURE_HP = 9;
const ATTRIBUTE_ID_HIDDEN_ARMOR_HP_MULTIPLIER = 2751;

function listFittedStructureItems(structureID, options = {}) {
  const items = Array.isArray(options.fittedItems)
    ? options.fittedItems
    : (structureID ? listContainerItems(null, structureID, null, null, { where: (entry) => entry && isShipFittingFlag(entry.flagID) }) : []);
  return items.filter((item) => item && isShipFittingFlag(item.flagID));
}

// The structure's hitpoints are its Dogma: the graph for its whole fit
// (fitted rigs and modules, online service modules and armor platings) with
// the record's own hitpoints as the base. A service module PostAssigns the
// full-power multiplier (effect 7009) that the structure lays on its shield
// and armor (7008); platings raise hiddenArmorHPMultiplier (7029), which the
// structure lays on its armor (7040); a rig adds its own rows (7098).
function resolveStructureEffectiveHitpoints(structure = {}, options = {}) {
  const base = getBaseStructureHitpoints(structure);
  const fullPowerDogma = resolveStructureFullPowerDogma(structure, options);
  const structureID = toPositiveInt(
    structure.structureID || structure.itemID || options.structureID,
    0,
  );
  const typeID = toPositiveInt(structure.typeID, 0);
  const onlineArmorPlatingModules = Array.isArray(options.onlineArmorPlatingModules)
    ? options.onlineArmorPlatingModules.filter(isOnlineStructureArmorPlatingModule)
    : listOnlineStructureArmorPlatingItems(structureID);
  const onlineServiceModules = Array.isArray(options.onlineServiceModules)
    ? options.onlineServiceModules.filter(isOnlineStructureServiceModule)
    : [];
  const fittedItems = listFittedStructureItems(structureID, options);
  const fittedItemIDs = new Set(fittedItems.map((item) => toInt(item.itemID, 0)));
  for (const item of [...onlineServiceModules, ...onlineArmorPlatingModules]) {
    if (!fittedItemIDs.has(toInt(item.itemID, 0))) {
      fittedItems.push(item);
      fittedItemIDs.add(toInt(item.itemID, 0));
    }
  }
  const attributes = typeID > 0
    ? (buildShipResourceState(0, {
      ...(resolveItemByTypeID(typeID) || {}),
      typeID,
      itemID: structureID,
      locationID: 0,
      flagID: 0,
    }, {
      fittedItems,
      skillMap: new Map(),
      hiddenModifierItems: [],
      includeActiveImplantModifiers: false,
      baseAttributeOverrides: {
        [ATTRIBUTE_ID_SHIELD_CAPACITY]: base.shieldCapacity,
        [ATTRIBUTE_ID_ARMOR_HP]: base.armorHP,
        [ATTRIBUTE_ID_STRUCTURE_HP]: base.structureHP,
      },
    }) || {}).attributes || {}
    : {};
  const read = (attributeID, fallback) => {
    const value = toFiniteNumber(attributes[attributeID], NaN);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  return {
    ...base,
    effectiveShieldCapacity: round6(read(ATTRIBUTE_ID_SHIELD_CAPACITY, base.shieldCapacity)),
    effectiveArmorHP: round6(read(ATTRIBUTE_ID_ARMOR_HP, base.armorHP)),
    effectiveStructureHP: round6(read(ATTRIBUTE_ID_STRUCTURE_HP, base.structureHP)),
    fullPowerDogma: {
      ...fullPowerDogma,
      hiddenArmorHPMultiplier: read(ATTRIBUTE_ID_HIDDEN_ARMOR_HP_MULTIPLIER, 1),
      onlineArmorPlatingModuleCount: onlineArmorPlatingModules.length,
      onlineArmorPlatingModuleTypeIDs: onlineArmorPlatingModules
        .map((item) => toPositiveInt(item && item.typeID, 0))
        .filter(Boolean),
    },
  };
}

module.exports = {
  ATTRIBUTE_SERVICE_MODULE_FULL_POWER_ARMOR_PLATING_MULTIPLIER,
  ATTRIBUTE_SERVICE_MODULE_FULL_POWER_HP_MULTIPLIER,
  ATTRIBUTE_STRUCTURE_FULL_POWER_HP_MULTIPLIER,
  getBaseStructureHitpoints,
  isOnlineStructureArmorPlatingModule,
  isOnlineStructureServiceModule,
  listOnlineStructureArmorPlatingItems,
  listOnlineStructureServiceModuleItems,
  resolveStructureEffectiveHitpoints,
  resolveStructureFullPowerDogma,
};
