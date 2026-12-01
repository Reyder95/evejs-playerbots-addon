"use strict";

// Unified coordinator for multi-doctrine ship progression, honest market-driven
// Skill Injector consumption, and space tactical AI. Reads live dashboard
// settings (`smartAiEnabled`, `skillInjectorsEnabled`, `capitalShipsEnabled`)
// with a 1.5s TTL cache invalidated immediately on settings save.

const progression = require("./playerBotFitProgression");
const skills = require("./playerBotFitSkills");
const tactics = require("./playerBotFitTactics");

const ENV_SMART_AI = "EVEJS_PLAYER_BOTS_SMART_AI";
const ENV_SKILL_INJECTORS = "EVEJS_PLAYER_BOTS_SKILL_INJECTORS";
const ENV_CAPITAL_SHIPS = "EVEJS_PLAYER_BOTS_CAPITAL_SHIPS";
const SETTINGS_TTL_MS = 1_500;

let cachedSettings = null;
let cachedSettingsAt = 0;

function defaultSmartAiEnabled() {
  return String(process.env[ENV_SMART_AI] ?? "1").trim() !== "0";
}

function defaultSkillInjectorsEnabled() {
  return String(process.env[ENV_SKILL_INJECTORS] ?? "1").trim() !== "0";
}

function defaultCapitalShipsEnabled() {
  return String(process.env[ENV_CAPITAL_SHIPS] ?? "0").trim() === "1";
}

function invalidateSettingsCache() {
  cachedSettings = null;
  cachedSettingsAt = 0;
}

function readLiveFlags() {
  const now = Date.now();
  if (cachedSettings && now - cachedSettingsAt < SETTINGS_TTL_MS) {
    return cachedSettings;
  }
  let smartAiEnabled = defaultSmartAiEnabled();
  let skillInjectorsEnabled = defaultSkillInjectorsEnabled();
  let capitalShipsEnabled = defaultCapitalShipsEnabled();
  try {
    const cfg = require("./playerBotConfigurationRuntime");
    if (cfg && typeof cfg.getSettings === "function") {
      const s = cfg.getSettings();
      if (s && typeof s.smartAiEnabled === "boolean") smartAiEnabled = s.smartAiEnabled;
      if (s && typeof s.skillInjectorsEnabled === "boolean") skillInjectorsEnabled = s.skillInjectorsEnabled;
      if (s && typeof s.capitalShipsEnabled === "boolean") capitalShipsEnabled = s.capitalShipsEnabled;
    }
  } catch (_) { /* fallback to env defaults */ }
  cachedSettings = { smartAiEnabled, skillInjectorsEnabled, capitalShipsEnabled };
  cachedSettingsAt = now;
  return cachedSettings;
}

function isEnabled() {
  return readLiveFlags().smartAiEnabled === true;
}

function isSkillInjectorsEnabled() {
  const flags = readLiveFlags();
  return flags.smartAiEnabled === true && flags.skillInjectorsEnabled === true;
}

function isCapitalShipsEnabled() {
  const flags = readLiveFlags();
  return flags.smartAiEnabled === true && flags.capitalShipsEnabled === true;
}

function mergeRoleRungs(baseRungs, role) {
  return progression.mergeRoleRungs(baseRungs, role, readLiveFlags());
}

function getSubcapitalCombatRungs(role) {
  return progression.getSubcapitalCombatRungs(role);
}

function selectPilotLadder(resolvedLadder, bot, role, currentHullTypeID) {
  return progression.selectPilotLadder(resolvedLadder, bot, role, currentHullTypeID, readLiveFlags());
}

function filterStandardLadder(resolvedRungs) {
  if (!Array.isArray(resolvedRungs)) return resolvedRungs;
  return isEnabled() ? resolvedRungs : resolvedRungs.filter((r) => !r.smartAiRung);
}

function ammunitionTypeIDs(rung) {
  return progression.ammunitionTypeIDs(rung);
}

function needsReplenishment(bot, rung, shipID) {
  if (!isEnabled()) return false;
  return progression.needsAmmunitionOrFighters(bot, rung, shipID);
}

function trySubstituteModule(operation, typeID) {
  if (!isEnabled()) return 0;
  return progression.substituteUnavailableModule(operation, typeID);
}

function tickDirectorPilot(bot) {
  if (!isEnabled()) return null;
  const flags = readLiveFlags();
  return skills.tickPilotSkillEvolution(bot, {
    skillInjectorsEnabled: flags.skillInjectorsEnabled === true,
    capitalShipsEnabled: flags.capitalShipsEnabled === true,
  });
}

function enhanceCombatFit(bot, entity, fit, attributes) {
  if (!isEnabled()) return fit;
  return tactics.enhanceCombatFitSnapshot(bot, entity, fit, attributes);
}

function assessCombatSafety(bot, state, fit, baseSafety, entity) {
  if (!isEnabled()) return baseSafety;
  return tactics.assessSmartSafety(bot, state, fit, baseSafety, entity);
}

function engageCombatStep(bot, context) {
  if (!isEnabled()) return null;
  return tactics.engageTactical(bot, context);
}

function chooseCombatTarget(candidates, mode, context) {
  if (!isEnabled()) return null;
  return tactics.chooseSmartTarget(candidates, mode, context);
}

function isTackle(bot, entity, record) {
  if (!isEnabled()) return false;
  return tactics.isTackleRecord(bot, entity, record);
}

function prepareDockedAfterFit(bot, session, shipID) {
  if (!isEnabled()) return null;
  return tactics.prepareDockedShipAfterFit(bot, session, shipID);
}

function disengageCombat(bot, context) {
  if (!isEnabled()) return;
  tactics.disengageAndRecall(bot, context);
}

function pulseLootApproach(bot, session, entity, distanceMeters) {
  if (!isEnabled()) return false;
  return tactics.pulseLootingPropulsion(bot, session, entity, distanceMeters);
}

function isArmedOrCarrier(bot, entity) {
  if (!isEnabled() || !bot || !entity) return false;
  const shipID = Number(entity.itemID) || 0;
  if (!shipID) return false;
  const cap = tactics.getShipCapabilities(bot.characterID, shipID);
  return cap.weapons.length > 0 || cap.isCarrier;
}

module.exports = {
  ENV_CAPITAL_SHIPS,
  ENV_SKILL_INJECTORS,
  ENV_SMART_AI,
  ammunitionTypeIDs,
  assessCombatSafety,
  chooseCombatTarget,
  defaultCapitalShipsEnabled,
  defaultSkillInjectorsEnabled,
  defaultSmartAiEnabled,
  disengageCombat,
  engageCombatStep,
  enhanceCombatFit,
  filterStandardLadder,
  getSubcapitalCombatRungs,
  invalidateSettingsCache,
  isArmedOrCarrier,
  isCapitalShipsEnabled,
  isEnabled,
  isSkillInjectorsEnabled,
  isTackle,
  mergeRoleRungs,
  needsReplenishment,
  prepareDockedAfterFit,
  pulseLootApproach,
  readLiveFlags,
  selectPilotLadder,
  tickDirectorPilot,
  trySubstituteModule,
  progression,
  skills,
  tactics,
};
