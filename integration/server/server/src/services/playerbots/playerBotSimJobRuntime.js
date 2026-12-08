"use strict";

// Out-of-sight jobs on paper: how long a job of a kind takes, what it pays and
// how often the ship is lost, per job kind and security band. Each starts at
// a conservative prior (70% of the job's listed pay) and is calibrated from
// the same job done live near players; after CALIBRATED_AFTER live runs the
// learned numbers are used as they are. Kept in the playerBots table, so a
// restart keeps what was learned.
//
// A simulated loss is reported like a real one: a killmail (which feeds
// grudges, chat and the war economy), and the pilot pays for the ship it
// "rebuys" (the corporation refunds doctrine and capital hulls as usual).
// The ship itself stays in the hangar: that is the replacement.

const ROW = "_playerBotSimCalibration";
const CALIBRATED_AFTER = 5;
const PRIOR_SHARE = 0.7;
const ALPHA = 0.2;
const SAVE_MS = 60_000;
// Learned loss rates stay near the prior: at most LOSS_CAP_FACTOR times it
// (never below LOSS_CAP_FLOOR) and never above LOSS_CAP_HARD. One unlucky
// live run used to set a 100% loss rate, and a 30% loss on every null-sec
// patrol (2026-12-08: about 100 ships lost to NPCs overnight).
const LOSS_CAP_FACTOR = 3;
const LOSS_CAP_FLOOR = 0.08;
const LOSS_CAP_HARD = 0.15;
// A live run longer than this many times its job's prior (and at least
// LIVE_MINUTES_FLOOR minutes) was not timed as one trip (a pilot stranded in
// space or waiting hours for a step) and is not learned from.
const LIVE_MINUTES_FACTOR = 6;
const LIVE_MINUTES_FLOOR = 120;

// Priors: minutes, ISK and loss rate per job kind (before any live run).
const PRIORS = Object.freeze({
  // Bounties only; the agent's reward is paid at the real turn-in.
  "mission-security": { minutes: 25, isk: 150_000, lossRate: 0.005 },
  "mission-security-l1": { minutes: 15, isk: 150_000, lossRate: 0.005 },
  "mission-security-l2": { minutes: 20, isk: 500_000, lossRate: 0.01 },
  "mission-security-l3": { minutes: 30, isk: 1_500_000, lossRate: 0.015 },
  "mission-security-l4": { minutes: 45, isk: 6_000_000, lossRate: 0.02 },
  "pi-collect": { minutes: 4, isk: 0, lossRate: 0.002 },
  "combat-gate-camp": { minutes: 30, isk: 0, lossRate: 0.01 },
  "combat-escort": { minutes: 20, isk: 200_000, lossRate: 0.005 },
  "combat-war": { minutes: 25, isk: 0, lossRate: 0.03 },
  "combat-nullsec-conflict": { minutes: 25, isk: 0, lossRate: 0.03 },
  "combat-piracy": { minutes: 25, isk: 400_000, lossRate: 0.02 },
  "fleet-follow": { minutes: 10, isk: 0, lossRate: 0.002 },
  // Mining fleets fly with a security guard (and fight back), so a barge is
  // rarely lost on one trip (was 2% low-sec, 4% null-sec).
  mining: { minutes: 15, isk: 0, lossRate: 0.002, lossByBand: { low: 0.005, null: 0.01 } },
  default: { minutes: 15, isk: 0, lossRate: 0.005 },
});

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  repo: (() => { let cached; return () => (cached ||= require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true })); })(),
  world: lazy("../../space/worldData"),
  wallet: lazy("../account/walletState"),
  killmails: lazy("../killmail/killmailState"),
  characters: lazy("../character/characterState"),
  random: () => Math.random(),
};

let data = null;
let dirtyAt = 0;
let saveTimer = null;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function load() {
  if (data) return data;
  data = {};
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", ROW);
    if (result && result.success && result.data && typeof result.data === "object") data = result.data;
  } catch (_) { data = {}; }
  if (sanitize(data)) save();
  return data;
}

function priorFor(kind, securityBand) {
  const base = PRIORS[kind] || PRIORS.default;
  const lossRate = base.lossByBand && base.lossByBand[securityBand] !== undefined ? base.lossByBand[securityBand] : base.lossRate;
  return { ...base, lossRate };
}

// The most a learned loss rate may be for a job whose prior is `priorLoss`.
function lossCap(priorLoss) {
  return Math.min(LOSS_CAP_HARD, Math.max(LOSS_CAP_FACTOR * Math.max(0, Number(priorLoss) || 0), LOSS_CAP_FLOOR));
}

function clampLoss(rate, priorLoss) {
  const value = Number(rate);
  return Math.max(0, Math.min(lossCap(priorLoss), Number.isFinite(value) ? value : 0));
}

function maxLiveMinutes(kind) {
  return Math.max(LIVE_MINUTES_FLOOR, (PRIORS[kind] || PRIORS.default).minutes * LIVE_MINUTES_FACTOR);
}

// Rows saved before the caps (or timed badly): a live part with an
// implausible trip length is forgotten, and loss rates are held under the cap.
// Returns true when a row changed.
function sanitize(all) {
  let changed = false;
  for (const [key, entry] of Object.entries(all || {})) {
    if (!entry || typeof entry !== "object") continue;
    const cut = key.lastIndexOf(":");
    const kind = cut > 0 ? key.slice(0, cut) : key;
    const securityBand = cut > 0 ? key.slice(cut + 1) : "high";
    const prior = priorFor(kind, securityBand);
    if ((Number(entry.liveRuns) || 0) > 0 && !(Number(entry.minutes) > 0 && Number(entry.minutes) <= maxLiveMinutes(kind))) {
      Object.assign(entry, { liveRuns: 0, minutes: 0, isk: 0, lossRate: 0 });
      changed = true;
    }
    const clamped = clampLoss(entry.lossRate, prior.lossRate);
    if (clamped !== Number(entry.lossRate)) { entry.lossRate = clamped; changed = true; }
  }
  return changed;
}

function save() {
  dirtyAt = dirtyAt || Date.now();
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    dirtyAt = 0;
    try { deps.repo().write("playerBots", ROW, load()); } catch (_) { /* next change saves */ }
  }, SAVE_MS);
  if (saveTimer.unref) saveTimer.unref();
}

function band(systemID) {
  let security = 1;
  try { security = Number((deps.world().getSolarSystemByID(positive(systemID)) || {}).security); } catch (_) { security = 1; }
  if (!Number.isFinite(security)) security = 1;
  return security >= 0.45 ? "high" : security > 0 ? "low" : "null";
}

function keyOf(kind, systemID) {
  return `${kind}:${band(systemID)}`;
}

function row(key) {
  const all = load();
  if (!all[key]) all[key] = { liveRuns: 0, minutes: 0, isk: 0, lossRate: 0, simRuns: 0, simIsk: 0, simLosses: 0, simMinutes: 0 };
  return all[key];
}

// The job's numbers now: learned when calibrated, else the prior (pay at 70%,
// or the listed pay given as `listedIsk`) blended with what live runs taught.
function numbers(kind, systemID, { listedIsk = null, minutes = null } = {}) {
  const securityBand = band(systemID);
  const prior = priorFor(kind, securityBand);
  const learned = row(keyOf(kind, systemID));
  const priorMinutes = Number(minutes) > 0 ? Number(minutes) : prior.minutes;
  const priorIsk = (Number(listedIsk) >= 0 && listedIsk !== null ? Number(listedIsk) : prior.isk) * PRIOR_SHARE;
  if (learned.liveRuns >= CALIBRATED_AFTER) {
    return { minutes: learned.minutes, isk: learned.isk, lossRate: clampLoss(learned.lossRate, prior.lossRate), calibrated: true };
  }
  const weight = learned.liveRuns / CALIBRATED_AFTER;
  return {
    minutes: learned.liveRuns ? priorMinutes * (1 - weight) + learned.minutes * weight : priorMinutes,
    isk: learned.liveRuns ? priorIsk * (1 - weight) + learned.isk * weight : priorIsk,
    lossRate: learned.liveRuns ? clampLoss(prior.lossRate * (1 - weight) + learned.lossRate * weight, prior.lossRate) : prior.lossRate,
    calibrated: false,
  };
}

// A trip: how long, what it pays, whether the ship is lost.
function plan(kind, systemID, options = {}) {
  const n = numbers(kind, systemID, options);
  const jitter = 0.85 + deps.random() * 0.3;
  return {
    kind,
    systemID: positive(systemID),
    durationMs: Math.max(30_000, Math.round(n.minutes * 60_000 * jitter)),
    isk: Math.max(0, Math.round(n.isk * jitter)),
    lost: deps.random() < Math.max(0, Math.min(LOSS_CAP_HARD, n.lossRate)),
    calibrated: n.calibrated,
  };
}

// A live run of the same job, to learn from.
// `lost` is learned only where the caller knows whether a live run lost its
// ship (lost: true/false); otherwise the loss rate keeps its prior.
// Returns false when the run was not learned from (no or implausible timing).
function observeLive(kind, systemID, { seconds = 0, isk = 0, lost = null } = {}) {
  if (!(Number(seconds) > 0)) return false;
  const minutes = Number(seconds) / 60;
  if (minutes > maxLiveMinutes(kind)) return false;
  const entry = row(keyOf(kind, systemID));
  const pay = Math.max(0, Number(isk) || 0);
  const priorLoss = priorFor(kind, band(systemID)).lossRate;
  // The first run starts from the prior, like every later one: one lost ship
  // is a 20% step toward "always lost", not the whole way.
  const start = entry.liveRuns ? Number(entry.lossRate) || 0 : priorLoss;
  if (!entry.liveRuns) Object.assign(entry, { minutes, isk: pay });
  else {
    entry.minutes += ALPHA * (minutes - entry.minutes);
    entry.isk += ALPHA * (pay - entry.isk);
  }
  entry.lossRate = clampLoss(lost === null ? start : start + ALPHA * ((lost ? 1 : 0) - start), priorLoss);
  entry.liveRuns += 1;
  entry.lastLiveAt = new Date().toISOString();
  save();
  return true;
}

function noteSimulated(kind, systemID, { isk = 0, lost = false, durationMs = 0 } = {}) {
  const entry = row(keyOf(kind, systemID));
  entry.simRuns += 1;
  entry.simIsk += Math.max(0, Number(isk) || 0);
  entry.simLosses += lost ? 1 : 0;
  entry.simMinutes += Math.max(0, Number(durationMs) || 0) / 60_000;
  save();
}

function filetime(ms) {
  return String((BigInt(Math.round(ms)) + 11_644_473_600_000n) * 10_000n);
}

function shipValue(typeID) {
  try { return Number(require("./playerBotGmOutfitRuntime").priceOf(positive(typeID))) || 0; } catch (_) { return 0; }
}

// NPC pirate corporations by the faction that owns a system's rats.
const PIRATE_CORPS = Object.freeze({ guristas: 1000127, serpentis: 1000135, angel: 1000124, angels: 1000124,
  "angel cartel": 1000124, blood: 1000134, "blood raiders": 1000134, sansha: 1000162, "sanshas nation": 1000162 });
function ratCorporation(systemID) {
  try {
    const key = String(require("../../space/npc/pirateFactionPolicy").resolvePirateFactionKeyForSystem(positive(systemID)) || "").toLowerCase();
    return PIRATE_CORPS[key] || PIRATE_CORPS[key.split(/[^a-z]/)[0]] || 0;
  } catch (_) { return 0; }
}

// Security and piracy pilots keep a minimum wallet for ammunition, fuel and
// repairs: a paper loss never charges them below it (Luna, 2026-12-08).
// EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK, default 5,000,000; 0 turns it off.
const DEFAULT_LOSS_FLOOR_ISK = 5_000_000;
function lossFloor() {
  const raw = typeof process !== "undefined" && process.env ? process.env.EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK : undefined;
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_LOSS_FLOOR_ISK;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_LOSS_FLOOR_ISK;
}

function specialtyOf(bot, characterID) {
  if (bot && bot.specialty) return String(bot.specialty);
  try { return String((require("./playerBotRuntime").getBotByCharacterID(positive(characterID)) || {}).specialty || ""); } catch (_) { return ""; }
}

function floorFor(bot, characterID) {
  return ["security", "piracy"].includes(specialtyOf(bot, characterID)) ? lossFloor() : 0;
}

// A loss on paper: a killmail, and the pilot pays for the replacement. The
// killer is the enemy pilot when there is one (bot-vs-bot), else the
// system's rats.
async function paperLoss(bot, { systemID, reason = "simulated loss", attackerCharacterID = 0, attackerCorporationID = 0, attackerShipTypeID = 0 } = {}) {
  if (!positive(attackerCharacterID) && !positive(attackerCorporationID)) attackerCorporationID = ratCorporation(systemID);
  const id = positive(bot && bot.characterID);
  const chars = deps.characters();
  const readChar = chars.peekCharacterRecord || chars.readSharedCharacterRecord || chars.getCharacterRecord;
  const record = (typeof readChar === "function" ? readChar(id) : null) || {};
  const shipTypeID = positive(record.shipTypeID);
  if (!id || !shipTypeID || shipTypeID === 670) return null;
  // The whole ship goes: hull, fitted modules, drones, charges and cargo.
  // With real losses (the default) the ship is destroyed for real and about
  // half of what it carried drops as loot for the killer, as from a wreck:
  // it lands in the killer's hangar where it is docked (a pilot fighting on
  // paper is docked between its steps). Otherwise the pilot pays for a
  // replacement and keeps its ship (the old rule).
  const items = [];
  const plan = []; // { itemID, typeID, units, dropped }
  let value = shipValue(shipTypeID);
  // Only a fight with another pilot destroys the ship; losses to rats on a
  // simulated mining, mission or PI trip keep the replacement rule (those
  // jobs carry on in the same ship).
  const real = realLosses() && positive(attackerCharacterID) > 0;
  const killerRecord = positive(attackerCharacterID) && typeof readChar === "function" ? readChar(positive(attackerCharacterID)) || {} : {};
  const lootLocationID = positive(killerRecord.stationID || killerRecord.structureID);
  const shipID = positive(record.shipID);
  try {
    for (const item of shipID ? require("../inventory/itemStore").listCharacterItems(id, { locationID: shipID }) : []) {
      const typeID = positive(item.typeID);
      if (!typeID) continue;
      const units = Number(item.singleton) > 0 ? 1 : Math.max(1, Math.trunc(Number(item.stacksize ?? item.quantity) || 1));
      value += shipValue(typeID) * units;
      const dropped = real && lootLocationID ? dropCount(positive(item.itemID), units) : 0;
      plan.push({ itemID: positive(item.itemID), typeID, units, dropped });
      items.push({ typeID, flag: Number(item.flagID) || 0, singleton: Number(item.singleton) > 0 ? 1 : 0, qtyDropped: dropped, qtyDestroyed: units - dropped });
    }
  } catch (_) { /* hull only */ }
  value = Math.round(value);
  let chargedISK = 0;
  let killmail = null;
  try {
    killmail = deps.killmails().createKillmailRecord({
      killTime: filetime(Date.now()),
      solarSystemID: positive(systemID) || positive(record.solarSystemID),
      victimCharacterID: id,
      victimCorporationID: positive(record.corporationID || bot.corporationID),
      victimAllianceID: positive(record.allianceID) || null,
      victimShipTypeID: shipTypeID,
      victimDamageTaken: 0,
      finalCharacterID: positive(attackerCharacterID) || null,
      finalCorporationID: positive(attackerCorporationID) || null,
      finalShipTypeID: positive(attackerShipTypeID) || null,
      iskLost: value,
      attackers: [{ characterID: positive(attackerCharacterID) || null, corporationID: positive(attackerCorporationID) || null, shipTypeID: positive(attackerShipTypeID) || null, damageDone: 0, finalBlow: true }],
      items,
    });
  } catch (_) { killmail = null; }
  if (killmail && killmail.killID) {
    // Reserve the killID synchronously before awaiting wallet authority so
    // pollKillmails never sees null and issues an uncapped refund mid-flight.
    charged.set(String(killmail.killID), 0);
    if (charged.size > 5_000) charged.delete(charged.keys().next().value);
  }
  if (real && shipID && killmail && killmail.killID) {
    const destroyed = destroyOnPaper(id, shipID, plan, positive(attackerCharacterID), lootLocationID);
    if (destroyed) {
      charged.set(String(killmail.killID), 0);
      return { killID: killmail.killID, value, charged: 0, shipTypeID, destroyed: true, looted: destroyed.looted };
    }
  }
  if (value > 0) {
    // A pilot short of ISK pays what it has; the ship is still replaced.
    let balance = value;
    try { balance = Number((deps.wallet().getCharacterWallet(id) || {}).balance) || 0; } catch (_) { balance = value; }
    const charge = Math.min(value, Math.max(0, Math.floor(balance - floorFor(bot, id))));
    if (charge > 0) try {
      const debit = await deps.wallet().adjustCharacterBalanceAsync(id, -charge,
        { description: `Replacement ship and fit (${reason})` },
        { source: "playerbot-simulated-loss", idempotencyKey: `playerbots.sim-loss:${id}:${killmail && killmail.killID || Date.now()}` });
      if (!debit || debit.success !== false) chargedISK = charge;
    } catch (_) { /* the ship is still replaced */ }
  }
  if (killmail && killmail.killID) {
    charged.set(String(killmail.killID), chargedISK);
  }
  return { killID: killmail && killmail.killID || null, value, charged: chargedISK, shipTypeID };
}

// EVEJS_PLAYER_BOTS_PAPER_LOSS_REAL=0: a paper loss charges for a
// replacement instead of destroying the ship.
function realLosses() {
  return String(process.env.EVEJS_PLAYER_BOTS_PAPER_LOSS_REAL || "1").trim() !== "0";
}

// About half of each stack drops, the same way every time for an item.
function dropCount(itemID, units) {
  let seed = (Number(itemID) || 1) % 2_147_483_647;
  let dropped = 0;
  const draws = Math.min(units, 64);
  for (let index = 0; index < draws; index += 1) {
    seed = (seed * 48_271) % 2_147_483_647;
    if (seed % 2 === 0) dropped += 1;
  }
  return units > 64 ? Math.round(units * dropped / draws) : dropped;
}

// The ship and what it carried are gone; the drops go to the killer's
// hangar. The pilot then flies whatever it owns (EveJS boards another of its
// ships, or a capsule).
function destroyOnPaper(characterID, shipID, plan, killerID, lootLocationID) {
  let store;
  try { store = require("../inventory/itemStore"); } catch (_) { return null; }
  let looted = 0;
  if (killerID && lootLocationID) {
    for (const row of plan) {
      if (!row.dropped || !row.itemID) continue;
      try {
        const moved = store.transferItemToOwnerLocation(row.itemID, killerID, lootLocationID, store.ITEM_FLAGS.HANGAR,
          row.units > 1 ? row.dropped : null);
        if (moved && moved.success !== false) looted += row.dropped;
      } catch (_) { /* destroyed with the ship */ }
    }
  }
  try {
    const removed = store.removeInventoryItem(shipID);
    if (removed && removed.success === false) return null;
  } catch (_) { return null; }
  try { store.ensureCharacterActiveShipItem(characterID); } catch (_) { /* repaired on next read */ }
  return { looted };
}

// What a paper loss actually charged the pilot, by killmail: the corp never
// refunds more than that.
const charged = new Map();
function chargedFor(killID) {
  const key = String(killID || "");
  return charged.has(key) ? charged.get(key) : null;
}

// What a pilot has earned so far: wallet plus bounties accrued but not yet
// paid (the server pays bounties every 20 minutes, so a site's bounties are
// mostly still pending when it ends). A payout moves ISK from pending to the
// wallet, so the sum stays steady across it.
function earnings(characterID) {
  const id = positive(characterID);
  let balance = 0;
  try { balance = Number((deps.wallet().getCharacterWallet(id) || {}).balance) || 0; } catch (_) { balance = 0; }
  let pending = 0;
  try {
    for (const bucket of require("../bounty/bountyRuntime").listPendingBuckets()) {
      if (positive(bucket.characterID) === id) pending += Number(bucket.amount) || 0;
    }
  } catch (_) { pending = 0; }
  return balance + pending;
}

// Pays a simulated job's ISK.
async function pay(bot, isk, description, key) {
  const amount = Math.round(Number(isk) || 0);
  if (!(amount > 0)) return 0;
  await deps.wallet().adjustCharacterBalanceAsync(positive(bot.characterID), amount, { description },
    { source: "playerbot-simulated-job", idempotencyKey: key });
  return amount;
}

function status() {
  return Object.entries(load()).map(([key, entry]) => {
    const [kind, securityBand] = key.split(":");
    return {
      kind, band: securityBand, liveRuns: entry.liveRuns || 0, calibrated: (entry.liveRuns || 0) >= CALIBRATED_AFTER,
      liveMinutes: Math.round((entry.minutes || 0) * 10) / 10, liveIsk: Math.round(entry.isk || 0), liveLossRate: Math.round((entry.lossRate || 0) * 1000) / 1000,
      simRuns: entry.simRuns || 0,
      simIskPerRun: entry.simRuns ? Math.round(entry.simIsk / entry.simRuns) : 0,
      simMinutesPerRun: entry.simRuns ? Math.round(entry.simMinutes / entry.simRuns * 10) / 10 : 0,
      simLossRate: entry.simRuns ? Math.round(entry.simLosses / entry.simRuns * 1000) / 1000 : 0,
    };
  }).sort((a, b) => (b.simRuns + b.liveRuns) - (a.simRuns + a.liveRuns));
}

module.exports = { plan, numbers, observeLive, noteSimulated, paperLoss, dropCount, realLosses, chargedFor, pay, earnings, status, band,
  _testing: { deps, lossFloor, floorFor, reset: () => { data = {}; }, PRIORS, CALIBRATED_AFTER, sanitize, lossCap, maxLiveMinutes, unload: () => { data = null; } } };
