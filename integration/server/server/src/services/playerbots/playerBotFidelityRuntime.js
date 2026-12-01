"use strict";

// Offline simulation: bots work at full detail only where a real player could
// see them.
//
// A real player "watches" their own system and the systems within the quiet
// travel buffer (EVEJS_PLAYER_BOTS_QUIET_BUFFER_JUMPS, default 3). Anywhere
// else, a bot that is about to undock for in-space work stays docked and the
// work is resolved on paper: it takes the time a live trip takes and returns
// what a live trip returns, on average. The operation then rejoins its normal
// pipeline at the docked stage (unload, refine, sell, share), so everything
// after the trip is the same code a live bot runs.
//
// When a player arrives, a trip in progress ends early with its share of the
// result and the bot's next trip is flown live. Bots already in space when a
// system goes quiet finish a work trip live and simulate the next one; their
// travel (routes, and hops to a station in the system) leaves space at once.
//
// Mining yield is kept honest by calibration: every live trip reports its
// real ore volume and duration, and the running ratio of real to estimated
// rate scales the simulated trips.
//
// EVEJS_PLAYER_BOTS_OFFLINE_SIM=0 turns it off.

const quiet = require("./playerBotQuietTravelRuntime");

const DEFAULTS = Object.freeze({
  overheadSeconds: 120, // undock, warp to belt, warp back, dock
  rateRatio: 1.25, // skills and implants over raw module stats, until calibrated
  moduleRateM3s: 0.5, // when a module's static attributes are missing
  maxOreTypes: 3,
});
const RATIO_ALPHA = 0.1;
const RATIO_LIMITS = [0.2, 5];
const ORE_CACHE_MS = 10 * 60_000;

const calibration = { ratio: DEFAULTS.rateRatio, samples: 0 };
const oreCache = new Map();

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_OFFLINE_SIM || "1").trim() !== "0";
}

const positiveID = (value) => {
  const id = Math.trunc(Number(value) || 0);
  return id > 0 ? id : 0;
};

// True when work in this system should be resolved on paper.
function shouldSimulate(systemID, { watched = null, characterID = 0 } = {}) {
  const id = positiveID(systemID);
  if (!enabled() || !id) return false;
  if (characterID && inFleet(characterID)) return false;
  return !(watched || quiet.watchedSystems()).has(id);
}

// Pilots in a fleet a person leads always fly live; bot-led fleets work on
// paper out of sight (EVEJS_PLAYER_BOTS_FLEETS_ON_PAPER=0: every fleet flies).
function inFleet(characterID) {
  try {
    const fleets = require("./playerBotFleetCommandRuntime");
    if (String(process.env.EVEJS_PLAYER_BOTS_FLEETS_ON_PAPER || "1").trim() !== "0" && typeof fleets.isEnrolledInPersonFleet === "function") {
      return fleets.isEnrolledInPersonFleet(characterID) === true;
    }
    return fleets.isEnrolled(characterID) === true;
  } catch (_) {
    return false;
  }
}

function attribute(typeID, ...names) {
  try {
    return Number(require("../fitting/liveFittingState").getTypeAttributeValue(typeID, ...names)) || 0;
  } catch (_) {
    return 0;
  }
}

// Raw mining rate of the fitted modules, m³ per second, from static stats.
function estimateMiningRate(modules, readAttribute = attribute) {
  let rate = 0;
  for (const module of modules || []) {
    const amount = readAttribute(Number(module.typeID), "miningAmount");
    const durationMs = readAttribute(Number(module.typeID), "duration", "speed");
    rate += amount > 0 && durationMs > 0 ? amount / (durationMs / 1000) : DEFAULTS.moduleRateM3s;
  }
  return rate;
}

// A live trip reports what it delivered so simulated trips match it.
function observeLiveMiningTrip({ m3, seconds, estimatedRate }) {
  const volume = Number(m3);
  const duration = Number(seconds);
  const estimate = Number(estimatedRate);
  if (!(volume > 0 && duration > 30 && estimate > 0)) return calibration.ratio;
  const observed = Math.min(RATIO_LIMITS[1], Math.max(RATIO_LIMITS[0], volume / duration / estimate));
  calibration.ratio = calibration.samples === 0
    ? observed
    : calibration.ratio * (1 - RATIO_ALPHA) + observed * RATIO_ALPHA;
  calibration.samples += 1;
  return calibration.ratio;
}

// Ore the system's belts carry, with spawn weights and unit volumes.
function oreCandidates(systemID, nowMs = Date.now()) {
  const cached = oreCache.get(systemID);
  if (cached && nowMs - cached.at < ORE_CACHE_MS) return cached.ores;
  let ores = [];
  try {
    const records = require("../mining/miningVisuals").getSolarSystemOreTypeRecords(systemID) || [];
    const { classifyMiningMaterialType } = require("../mining/miningInventory");
    const byType = new Map();
    for (const record of records) {
      const typeID = positiveID(record && record.typeID);
      const kind = typeID && classifyMiningMaterialType(record);
      const volume = Number(record && record.volume) || 0;
      if (!typeID || !kind || kind.kind !== "ore" || volume <= 0) continue;
      const weight = Math.max(0.000001, Number(record.weight || record.spawnWeight || 1) || 1);
      const entry = byType.get(typeID) || { typeID, volume, weight: 0 };
      entry.weight += weight;
      byType.set(typeID, entry);
    }
    ores = [...byType.values()];
  } catch (_) {
    ores = [];
  }
  oreCache.set(systemID, { at: nowMs, ores });
  return ores;
}

function pickWeighted(entries, random) {
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
  let roll = random() * total;
  for (const entry of entries) {
    roll -= entry.weight;
    if (roll <= 0) return entry;
  }
  return entries[entries.length - 1];
}

// One mining trip on paper: how long it takes and the ore it brings home.
function planMiningTrip({ ores, capacityM3, rawRateM3s, maxTripMs, ratio = calibration.ratio, random = Math.random }) {
  const rate = Math.max(0, Number(rawRateM3s) || 0) * Math.max(0, Number(ratio) || 0);
  const capacity = Math.max(0, Number(capacityM3) || 0);
  if (!ores || !ores.length || rate <= 0 || capacity <= 0) return null;
  const cappedSeconds = Math.max(60, (Number(maxTripMs) || 30 * 60_000) / 1000) + DEFAULTS.overheadSeconds;
  const seconds = Math.min(cappedSeconds, capacity / rate);
  const m3 = Math.min(capacity, rate * seconds);
  const pool = [...ores];
  const chosen = [];
  while (pool.length && chosen.length < DEFAULTS.maxOreTypes) {
    const pick = pickWeighted(pool, random);
    chosen.push(pick);
    pool.splice(pool.indexOf(pick), 1);
  }
  const shares = chosen.map(() => 0.5 + random());
  const shareTotal = shares.reduce((a, b) => a + b, 0);
  const ore = {};
  chosen.forEach((entry, index) => {
    const units = Math.floor((m3 * shares[index] / shareTotal) / entry.volume);
    if (units > 0) ore[String(entry.typeID)] = units;
  });
  if (!Object.keys(ore).length) return null;
  return { durationMs: Math.round(seconds * 1000), m3, ore };
}

// Scale a planned result to the part of the trip that actually ran.
function portion(ore, fraction) {
  const share = Math.min(1, Math.max(0, Number(fraction) || 0));
  const out = {};
  for (const [typeID, units] of Object.entries(ore || {})) {
    const value = Math.floor(Number(units) * share);
    if (value > 0) out[typeID] = value;
  }
  return out;
}

// ---------------------------------------------------------------- combat
//
// A simulated PvE patrol replays a recent live patrol of the same kind (the
// same security band): its length, kills, bounty and loot. Until live patrols
// have been seen, a modest prior stands in for them, with no loot.

const COMBAT_SAMPLES = 30;
const combatSamples = new Map();
// Live combat trips are kept in the playerBots table, so simulated trips keep
// replaying what was learned after a restart.
const COMBAT_ROW = "_playerBotCombatSamples";
let combatLoaded = false;
let combatSaveTimer = null;
function combatRepo() {
  return require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
}
function loadCombatSamples() {
  if (combatLoaded) return;
  combatLoaded = true;
  try {
    const repo = combatRepo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", COMBAT_ROW);
    if (result && result.success && result.data && typeof result.data === "object") {
      for (const [key, samples] of Object.entries(result.data)) if (Array.isArray(samples)) combatSamples.set(key, samples.slice(-COMBAT_SAMPLES));
    }
  } catch (_) { /* start empty */ }
}
function saveCombatSamples() {
  if (combatSaveTimer || typeof setTimeout !== "function") return;
  combatSaveTimer = setTimeout(() => {
    combatSaveTimer = null;
    try { combatRepo().write("playerBots", COMBAT_ROW, Object.fromEntries(combatSamples)); } catch (_) { /* next trip saves */ }
  }, 60_000);
  if (combatSaveTimer.unref) combatSaveTimer.unref();
}
const COMBAT_PRIOR = Object.freeze({
  seconds: 15 * 60,
  kills: 3,
  bountyPerKill: { high: 30_000, low: 120_000, null: 400_000 },
});

function securityBand(security) {
  const value = Number(security);
  if (!Number.isFinite(value) || value <= 0) return "null";
  return value < 0.45 ? "low" : "high";
}

function combatKey(mode, security) {
  return `${mode}:${securityBand(security)}`;
}

function observeCombatTrip(key, { seconds, kills, isk, loot }) {
  const duration = Number(seconds);
  if (!(duration > 30)) return false;
  loadCombatSamples();
  const samples = combatSamples.get(key) || [];
  samples.push({
    seconds: duration,
    kills: Math.max(0, Math.trunc(Number(kills) || 0)),
    isk: Math.max(0, Number(isk) || 0),
    loot: { ...(loot || {}) },
  });
  while (samples.length > COMBAT_SAMPLES) samples.shift();
  combatSamples.set(key, samples);
  saveCombatSamples();
  return true;
}

function planCombatTrip(key, { random = Math.random } = {}) {
  loadCombatSamples();
  const samples = combatSamples.get(key) || [];
  if (samples.length) {
    const sample = samples[Math.min(samples.length - 1, Math.floor(random() * samples.length))];
    return { durationMs: Math.round(sample.seconds * 1000), kills: sample.kills, isk: sample.isk, loot: { ...sample.loot }, prior: false };
  }
  const band = String(key).split(":").pop();
  const perKill = COMBAT_PRIOR.bountyPerKill[band] || COMBAT_PRIOR.bountyPerKill.high;
  return {
    durationMs: COMBAT_PRIOR.seconds * 1000,
    kills: COMBAT_PRIOR.kills,
    // Conservative until live trips teach it: 70% of the listed bounties.
    isk: Math.round(COMBAT_PRIOR.kills * perKill * 0.7),
    loot: {},
    prior: true,
  };
}

module.exports = {
  combatKey,
  observeCombatTrip,
  planCombatTrip,
  enabled,
  shouldSimulate,
  estimateMiningRate,
  observeLiveMiningTrip,
  oreCandidates,
  planMiningTrip,
  portion,
  calibration: () => ({ ...calibration }),
  _testing: {
    reset() {
      calibration.ratio = DEFAULTS.rateRatio;
      calibration.samples = 0;
      oreCache.clear();
      combatSamples.clear();
    },
  },
};
