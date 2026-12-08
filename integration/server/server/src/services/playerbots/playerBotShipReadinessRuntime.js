"use strict";

// Every pilot flies the ship picked for it (Luna, 2026-12-07).
//
// Ships are picked by money and job, not by the skills a pilot happens to
// have. When the picked fit needs skills the pilot lacks, before anything is
// bought:
//   1. skills: what the fit needs (hull, modules, drones, charges, with every
//      prerequisite), then the core fitting and fit-support skills at V. They
//      come as Large Skill Injectors at the market price, paid by the
//      corporation first (up to a tenth of its master wallet a time), then by
//      the pilot (above its protected capital), and are applied at once;
//      whatever nobody can pay for is granted free;
//   2. CPU or powergrid still short: fitting implants, bought the same way,
//      else plugged in free;
//   3. still short: the fit is given up for a while and the pilot gets the
//      best ship for its job that it can fly, bought the same way, else free.
// What the corporation pays becomes the pilot's debt; the corporation takes
// 70% of the pilot's job profit until it is repaid (playerBotCorpEconomyRuntime).
// Capital ships stay behind their gates and the per-corporation limit.
//
// EVEJS_PLAYER_BOTS_SHIP_READINESS=0 turns it off: pilots then pick only
// ships they can already fly.

const LARGE_SKILL_INJECTOR = 40520;
// The fitting core and the fit-support skills, all to V.
const CORE_SKILLS = Object.freeze([
  "CPU Management", "Power Grid Management", "Weapon Upgrades", "Advanced Weapon Upgrades",
  "Capacitor Management", "Capacitor Systems Operation", "Energy Grid Upgrades", "Electronics Upgrades",
  "Shield Upgrades", "Tactical Shield Manipulation", "Afterburner", "High Speed Maneuvering",
  "Remote Armor Repair Systems", "Shield Emission Systems", "Capacitor Emission Systems",
]);
const CORP_SHARE_OF_WALLET = 0.1;
const GIVE_UP_MS = 24 * 60 * 60_000;
const MAX_REMEMBERED = 5_000;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  operations: lazy("./playerBotOperationRuntime"),
  skills: lazy("../skills/skillState"),
  skillMath: lazy("../skills/training/skillTrainingMath"),
  fitting: lazy("../fitting/liveFittingState"),
  registry: lazy("../inventory/itemTypeRegistry"),
  itemStore: lazy("../inventory/itemStore"),
  implants: lazy("./playerBotImplantRuntime"),
  resources: lazy("./playerBotFitResources"),
  outfit: lazy("./playerBotGmOutfitRuntime"),
  wallet: lazy("../account/walletState"),
  corpWallet: lazy("../corporation/corpWalletState"),
  economy: lazy("./playerBotCorpEconomyRuntime"),
  provisioning: lazy("./playerBotProvisioningRuntime"),
  logger: lazy("../../utils/logger"),
};

const givenUp = new Map(); // "characterID:hullTypeID" -> ms
const stats = { prepared: 0, levels: 0, injectors: 0, granted: 0, implants: 0, fallbacks: 0, corpIsk: 0, pilotIsk: 0, freeIsk: 0 };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String((typeof process !== "undefined" && process.env && process.env.EVEJS_PLAYER_BOTS_SHIP_READINESS) || "1").trim() !== "0";
}

function round(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function typeIDByName(name) {
  try {
    const found = deps.registry().resolveItemByName(name, { exactOnly: true });
    return found && found.success ? positive(found.match.typeID) : 0;
  } catch (_) { return 0; }
}

let coreIDs = null;
function coreSkillIDs() {
  if (!coreIDs) coreIDs = CORE_SKILLS.map(typeIDByName).filter(Boolean);
  return coreIDs;
}

function rungTypeIDs(rung) {
  return [rung.hullTypeID, ...(rung.moduleTypeIDs || []), ...(rung.droneTypeIDs || []), ...(rung.fighterTypeIDs || []),
    ...(rung.cargoTypeIDs || []), ...(rung.fitCargoPlan || []).map((entry) => entry && entry.typeID)].map(positive).filter(Boolean);
}

// Skill typeID -> level the fit wants: its needs with prerequisites, then
// the core at V (with theirs).
function skillTargets(rung) {
  const operations = deps.operations();
  const targets = new Map();
  const want = (skillTypeID, level) => {
    if ((targets.get(skillTypeID) || 0) >= level) return false;
    targets.set(skillTypeID, level);
    return true;
  };
  const visit = (typeID, depth) => {
    if (depth > 6) return;
    let needs = [];
    try { needs = operations.requiredSkillsForType(typeID) || []; } catch (_) { needs = []; }
    for (const [skillTypeID, level] of needs) if (want(positive(skillTypeID), Number(level) || 1)) visit(positive(skillTypeID), depth + 1);
  };
  for (const typeID of rungTypeIDs(rung)) visit(typeID, 0);
  for (const skillTypeID of coreSkillIDs()) {
    want(skillTypeID, 5);
    visit(skillTypeID, 1);
  }
  return targets;
}

function skillRank(typeID, current) {
  const rank = Number(current && current.skillRank) || 0;
  if (rank > 0) return rank;
  try { return Math.max(1, Number(deps.fitting().getTypeAttributeValue(typeID, "skillTimeConstant")) || 1); } catch (_) { return 1; }
}

// What the pilot lacks: [{ typeID, level, sp }], and its skill points in all.
function skillGap(characterID, targets) {
  let map = new Map();
  try { map = deps.skills().getCharacterBaseSkillMap(characterID, { skipBootstrap: false }) || new Map(); } catch (_) { map = new Map(); }
  const entries = map instanceof Map ? [...map.entries()] : Object.entries(map);
  let totalSp = 0;
  const have = new Map();
  for (const [key, row] of entries) {
    const points = Math.max(0, Math.trunc(Number(row && (row.trainedSkillPoints ?? row.skillPoints)) || 0));
    totalSp += points;
    have.set(positive(key), row || {});
  }
  const gap = [];
  for (const [typeID, level] of targets) {
    const row = have.get(typeID);
    const current = Math.max(0, Math.trunc(Number(row && (row.trainedSkillLevel ?? row.skillLevel)) || 0));
    if (current >= level) continue;
    const rank = skillRank(typeID, row);
    let sp = 0;
    try {
      const math = deps.skillMath();
      sp = Math.max(0, math.getSkillPointsForLevel(rank, level) - Math.max(Number(row && (row.trainedSkillPoints ?? row.skillPoints)) || 0, math.getSkillPointsForLevel(rank, current)));
    } catch (_) { sp = 0; }
    gap.push({ typeID, level, sp });
  }
  return { gap, totalSp };
}

// Skill points one Large Skill Injector gives at a pilot's total.
function spPerInjector(totalSp) {
  if (totalSp < 5_000_000) return 500_000;
  if (totalSp < 50_000_000) return 400_000;
  if (totalSp < 80_000_000) return 300_000;
  return 150_000;
}

function priceOf(typeID) {
  try { return Number(deps.outfit().priceOf(typeID)) || 0; } catch (_) { return 0; }
}

function protectedCapital() {
  try { return Number(deps.provisioning().DEFAULT_STARTING_CAPITAL) || 0; } catch (_) { return 0; }
}

// Pay amount for the pilot: the corporation first (up to a tenth of its
// master wallet), then the pilot (above its protected capital). Returns
// { corp, pilot, free }; the corporation's part is the pilot's debt.
async function pay(bot, amount, reason) {
  const out = { corp: 0, pilot: 0, free: 0 };
  let rest = round(amount);
  if (!(rest >= 1)) return out;
  const id = positive(bot.characterID);
  const corporationID = positive(bot.corporationID);
  const text = String(reason).slice(0, 100);
  if (corporationID) {
    try {
      const corpWallet = deps.corpWallet();
      const balance = Number(corpWallet.getCorporationWalletBalance(corporationID, 1000)) || 0;
      const take = round(Math.min(rest, Math.floor(balance * CORP_SHARE_OF_WALLET)));
      if (take >= 1) {
        const debit = typeof corpWallet.adjustCorporationWalletDivisionBalanceAsync === "function"
          ? await corpWallet.adjustCorporationWalletDivisionBalanceAsync(corporationID, 1000, -take, { description: text },
            { source: "playerbot-ship-readiness", idempotencyKey: `playerbots.readiness-corp:${corporationID}:${id}:${Date.now()}` })
          : corpWallet.adjustCorporationWalletDivisionBalance(corporationID, 1000, -take, { description: text });
        if (debit && debit.success !== false) {
          out.corp = take;
          rest = round(rest - take);
          try { deps.economy().addPilotDebt(corporationID, id, take, text); } catch (_) { /* the debt is a bonus */ }
        }
      }
    } catch (_) { /* the pilot pays */ }
  }
  if (rest >= 1) {
    try {
      const wallet = deps.wallet();
      const balance = Number(wallet.getCharacterWallet(id)?.balance) || 0;
      const take = round(Math.min(rest, Math.max(0, balance - protectedCapital())));
      if (take >= 1) {
        const debit = typeof wallet.adjustCharacterBalanceAsync === "function"
          ? await wallet.adjustCharacterBalanceAsync(id, -take, { description: text },
            { source: "playerbot-ship-readiness", idempotencyKey: `playerbots.readiness:${id}:${Date.now()}` })
          : wallet.adjustCharacterBalance(id, -take, { description: text });
        if (debit && debit.success !== false) { out.pilot = take; rest = round(rest - take); }
      }
    } catch (_) { /* free */ }
  }
  out.free = Math.max(0, rest);
  stats.corpIsk = round(stats.corpIsk + out.corp);
  stats.pilotIsk = round(stats.pilotIsk + out.pilot);
  stats.freeIsk = round(stats.freeIsk + out.free);
  return out;
}

// The skills the fit wants: injectors at market price, the rest free.
async function prepareSkills(bot, rung) {
  const id = positive(bot.characterID);
  const { gap, totalSp } = skillGap(id, skillTargets(rung));
  if (!gap.length) return { levels: 0, injectors: 0, paid: null };
  const sp = gap.reduce((sum, row) => sum + row.sp, 0);
  const injectors = sp > 0 ? Math.ceil(sp / spPerInjector(totalSp)) : 0;
  const cost = injectors * priceOf(LARGE_SKILL_INJECTOR);
  const paid = cost >= 1 ? await pay(bot, cost, `Skill injectors (${injectors}) for ${rung.name || "a ship"}`) : null;
  deps.skills().grantCharacterSkillLevels(id, gap.map(({ typeID, level }) => ({ typeID, level })));
  // The new skills can make the docked fit ready: check it afresh.
  try { deps.operations().forgetFitReadiness?.(id); } catch (_) { /* not loaded */ }
  stats.levels += gap.length;
  stats.injectors += injectors;
  if (paid && paid.free > 0) stats.granted += 1;
  return { levels: gap.length, injectors, paid };
}

function fitsNow(bot, rung) {
  try { return deps.resources().fitsResources(bot, rung) !== false; } catch (_) { return true; }
}

// CPU or powergrid short: fitting implants, bought, else free.
async function prepareImplants(bot, rung, stationID) {
  if (fitsNow(bot, rung) || !positive(stationID)) return 0;
  let installed = 0;
  for (const kind of ["cpu", "power"]) {
    const types = [];
    try { installed += deps.implants().fitImplants(bot, kind, stationID, { force: true, onInstalled: (typeID) => types.push(typeID) }) || 0; } catch (_) { /* next kind */ }
    const cost = types.reduce((sum, typeID) => sum + priceOf(typeID), 0);
    if (cost >= 1) await pay(bot, cost, `Fitting implants for ${rung.name || "a ship"}`);
    if (fitsNow(bot, rung)) break;
  }
  stats.implants += installed;
  return installed;
}

// Make the pilot able to fly and fit the rung. { ready, levels, injectors, implants, paid, why }
async function prepare(bot, rung, options = {}) {
  if (!enabled() || !bot || !rung || !positive(rung.hullTypeID)) return { ready: false, why: "off" };
  stats.prepared += 1;
  const skills = await prepareSkills(bot, rung);
  const implants = await prepareImplants(bot, rung, options.stationID);
  let ready = true;
  // Fresh: the skills and implants were just granted.
  try { ready = deps.operations().canUseRung(bot, rung, { fresh: true }) === true; } catch (_) { ready = fitsNow(bot, rung); }
  if (!ready) giveUp(bot, rung.hullTypeID);
  return { ready, levels: skills.levels, injectors: skills.injectors, paid: skills.paid, implants, why: ready ? "" : "the fit still does not fit its CPU or powergrid" };
}

function giveUp(bot, hullTypeID) {
  givenUp.set(`${positive(bot && bot.characterID)}:${positive(hullTypeID)}`, Date.now());
  if (givenUp.size > MAX_REMEMBERED) givenUp.delete(givenUp.keys().next().value);
}

// May a ship be picked for this pilot? With readiness on, any ship but one
// that could not be made to fit lately; off, only ships it can fly now.
function pickable(bot, rung) {
  if (!rung) return false;
  if (!enabled()) return null; // the caller's own check decides
  const at = givenUp.get(`${positive(bot && bot.characterID)}:${positive(rung.hullTypeID)}`);
  return !(at && Date.now() - at < GIVE_UP_MS);
}

// The best ship for the pilot's job that it can fly now, bought (corp, then
// pilot) else free, given into its hangar and boarded through the normal
// upgrade. Returns the started operation's result, or null.
// Replacement ships are paced server-wide like readiness itself: each picks
// the best flyable rung (a ladder scan) and grants items; after a restart
// they came in a burst (3.6% of the game thread, profile 2026-12-08). At most
// EVEJS_PLAYER_BOTS_READINESS_PER_MINUTE a minute (default 6; 0 lifts it);
// the rest wait a minute or two, once per pilot.
const fallbackPace = { windowAt: 0, used: 0 };
const fallbackWaiting = new Set();
function fallbackSlot(now = Date.now()) {
  if (now - fallbackPace.windowAt >= 60_000) { fallbackPace.windowAt = now; fallbackPace.used = 0; }
  const raw = typeof process !== "undefined" && process.env ? process.env.EVEJS_PLAYER_BOTS_READINESS_PER_MINUTE : undefined;
  const parsed = raw === undefined || String(raw).trim() === "" ? 6 : Math.trunc(Number(raw));
  const limit = Number.isFinite(parsed) && parsed >= 0 ? parsed : 6;
  if (limit > 0 && fallbackPace.used >= limit) return false;
  fallbackPace.used += 1;
  return true;
}

async function fallbackShip(bot, role, failedHullTypeID, stationID) {
  const operations = deps.operations();
  if (!positive(stationID)) return null;
  if (!fallbackSlot()) {
    const id = positive(bot && bot.characterID);
    if (id && !fallbackWaiting.has(id) && fallbackWaiting.size < 5_000) {
      fallbackWaiting.add(id);
      const later = setTimeout(() => {
        fallbackWaiting.delete(id);
        fallbackShip(bot, role, failedHullTypeID, stationID).catch(() => {});
      }, 60_000 + Math.floor(Math.random() * 60_000));
      if (later.unref) later.unref();
    }
    stats.fallbacksWaiting = fallbackWaiting.size;
    return null;
  }
  let rung = null;
  try { rung = operations.bestFlyableRung(bot, role, { exceptHullTypeID: failedHullTypeID }); } catch (_) { rung = null; }
  if (!rung) return null;
  stats.fallbacks += 1;
  const outfit = deps.outfit();
  const itemStore = deps.itemStore();
  const grants = [{ itemType: positive(rung.hullTypeID), quantity: 1, options: { singleton: 1 } }];
  const counts = new Map();
  for (const typeID of [...(rung.moduleTypeIDs || []), ...(rung.droneTypeIDs || []), ...(rung.fighterTypeIDs || []), ...(rung.cargoTypeIDs || [])]) {
    counts.set(positive(typeID), (counts.get(positive(typeID)) || 0) + 1);
  }
  for (const entry of rung.fitCargoPlan || []) if (entry && positive(entry.typeID)) counts.set(positive(entry.typeID), (counts.get(positive(entry.typeID)) || 0) + Math.max(1, Number(entry.quantity) || 1));
  for (const [typeID, quantity] of counts) if (typeID) grants.push({ itemType: typeID, quantity });
  const placed = itemStore.grantItemsToCharacterLocation(positive(bot.characterID), positive(stationID), itemStore.ITEM_FLAGS.HANGAR, grants);
  if (!placed || placed.success === false) return null;
  let cost = 0;
  try { cost = Number(outfit.costOf(rung)) || 0; } catch (_) { cost = 0; }
  await pay(bot, cost, `Replacement ship: ${rung.name || "a ship"}`);
  return operations.startSeededShipUpgrade(bot.characterName, role, rung, stationID);
}

function status() {
  return { enabled: enabled(), ...stats, givenUp: givenUp.size };
}

module.exports = {
  CORE_SKILLS,
  enabled,
  prepare,
  pickable,
  fallbackShip,
  coreSkillIDs,
  status,
  _testing: { deps, stats, givenUp, skillTargets, skillGap, spPerInjector, pay, prepareSkills, prepareImplants, giveUp },
};
