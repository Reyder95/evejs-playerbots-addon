"use strict";

// Mixed jobs inside each corporation, like a player corporation. Every bot
// corporation keeps at least one pilot in every job (trade, industry,
// planetary, security or piracy, sovereignty) and shares the rest by its
// standing orders and dashboard priorities (playerBotCorpOrdersRuntime
// jobTargets). The founding specialty no longer decides the mix; it only
// seeded the corporation's first standing order. Nobody changes corporation.
//
// A pilot that takes up a new job gets that job's skill profile, the same way
// a new pilot of that specialty is set up, and then works it like any other:
// the director gives it that job's work and its ship ladder (a planetary
// pilot turned security buys a combat hull). A few pilots change each pass,
// only ones docked and between jobs, taken from the most over-staffed job,
// until each corporation has its mix; small differences are left alone so an
// hourly change of orders does not churn pilots.
// EVEJS_PLAYER_BOTS_CORP_MIX=0 turns it off.

const PASS_MS = 120_000;
const CHANGES_PER_PASS = 20;
const SPECIALTIES = Object.freeze(["trade", "industry", "planetary", "security", "piracy", "sovereignty"]);
// Kept for callers that read it: the old fixed shares are gone.
const MIX = Object.freeze({});

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_CORP_MIX || "1").trim() !== "0";
}

function orders() {
  return require("./playerBotCorpOrdersRuntime");
}

// Each managed bot corporation: its founding specialty and its bot members.
function corporationsOf(bots, getCorporation) {
  const byCorporation = new Map();
  for (const bot of bots) {
    const corporationID = positive(bot.corporationID);
    if (!corporationID || positive(bot.specialtyCorporationID) !== corporationID) continue;
    if (!byCorporation.has(corporationID)) byCorporation.set(corporationID, []);
    byCorporation.get(corporationID).push(bot);
  }
  const corporations = [];
  for (const [corporationID, members] of byCorporation) {
    const record = getCorporation(corporationID);
    const match = /^evejs-playerbots:([a-z]+)(?::|$)/.exec(String(record && record.foundingOperationID || ""));
    if (!match || !SPECIALTIES.includes(match[1]) || record.deleted) continue;
    const counts = {};
    for (const bot of members) counts[bot.specialty] = (counts[bot.specialty] || 0) + 1;
    corporations.push({ corporationID, specialty: match[1], ceoID: positive(record.ceoID), members, counts, size: members.length });
  }
  return corporations;
}

function targetsOf(corporation) {
  if (!corporation.targets) {
    try { corporation.targets = orders().jobTargets(corporation.corporationID, corporation.size, { specialty: corporation.specialty }); } catch (_) { corporation.targets = {}; }
  }
  return corporation.targets;
}

// A gap worth a change: one pilot in a small corporation, 3% in a big one.
function tolerance(corporation) {
  return Math.max(1, Math.round(corporation.size * 0.03));
}

// Jobs a corporation still wants filled, largest gap first. An empty job is
// always filled, whatever the tolerance.
function wanted(corporation) {
  const targets = targetsOf(corporation);
  return Object.entries(targets)
    .map(([specialty, target]) => ({ specialty, gap: target - (corporation.counts[specialty] || 0), empty: target > 0 && !(corporation.counts[specialty] || 0) }))
    .filter((entry) => entry.gap > 0 && (entry.empty || entry.gap >= tolerance(corporation)))
    .sort((left, right) => Number(right.empty) - Number(left.empty) || right.gap - left.gap || left.specialty.localeCompare(right.specialty));
}

// How far over its target each job is (jobs with no target count in full).
function surplus(corporation) {
  const targets = targetsOf(corporation);
  const out = {};
  for (const [specialty, count] of Object.entries(corporation.counts)) out[specialty] = count - (targets[specialty] || 0);
  return out;
}

// A pilot that can take up another job now: one from a job over its target,
// docked and between jobs, not the CEO or a founder, not paused.
function canChange(bot, corporation, isFree) {
  const over = surplus(corporation);
  return (over[bot.specialty] || 0) > 0 && !bot.founder && positive(bot.characterID) !== corporation.ceoID &&
    bot.status !== "paused" && bot.autonomyPaused !== true && !bot.wildfire && isFree(bot);
}

const stats = { passes: 0, changes: 0, failed: 0, lastError: "", lastPassAt: null };

function defaultDeps() {
  return {
    bots: () => require("./playerBotRuntime"),
    corporations: () => require("../corporation/corporationState"),
    characters: () => require("../character/characterState"),
    operations: () => require("./playerBotOperationRuntime"),
    cycles: () => require("./playerBotIndustryCycleRuntime"),
    fleets: () => require("./playerBotFleetCommandRuntime"),
    provisioning: () => require("./playerBotProvisioningRuntime"),
    log: () => require("../../utils/logger"),
  };
}
let deps = defaultDeps();

function isFree(bot) {
  const id = positive(bot.characterID);
  const character = deps.characters().getCharacterRecord(id) || {};
  if (!positive(character.stationID || character.structureID)) return false;
  const operation = deps.operations().getOperation(id);
  if (operation && (["active", "holding", "review", "blocked"].includes(operation.status) || operation.pending)) return false;
  const cycles = deps.cycles();
  const cycle = cycles.getCycle ? cycles.getCycle(id) : null;
  if (cycle && (["active", "holding", "review"].includes(cycle.status) || cycle.pending)) return false;
  try { if (deps.fleets().isEnrolled(id)) return false; } catch (_) { /* no fleets */ }
  return true;
}

function pass() {
  stats.passes += 1;
  stats.lastPassAt = new Date().toISOString();
  if (!enabled()) return { changes: 0, skipped: true };
  const runtime = deps.bots();
  const bots = typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
  const corporations = corporationsOf(bots, (id) => deps.corporations().getCorporationRecord(id));
  // Spread the changes over every corporation instead of finishing one first.
  const queue = [];
  for (const corporation of corporations) for (const need of wanted(corporation)) queue.push({ corporation, ...need });
  queue.sort((left, right) => right.gap / Math.max(1, left.corporation.size) - left.gap / Math.max(1, right.corporation.size) ||
    left.corporation.corporationID - right.corporation.corporationID);
  let changes = 0;
  const taken = new Set();
  for (let round = 0; changes < CHANGES_PER_PASS && round < 50; round += 1) {
    let progressed = false;
    for (const entry of queue) {
      if (changes >= CHANGES_PER_PASS) break;
      if ((entry.done || 0) >= entry.gap) continue;
      const over = surplus(entry.corporation);
      const pilot = entry.corporation.members
        .filter((bot) => bot.specialty !== entry.specialty && !taken.has(positive(bot.characterID)))
        .sort((left, right) => (over[right.specialty] || 0) - (over[left.specialty] || 0))
        .find((bot) => canChange(bot, entry.corporation, isFree));
      if (!pilot) { entry.done = entry.gap; continue; }
      taken.add(positive(pilot.characterID));
      const result = runtime.setBotSpecialty(pilot.characterID, entry.specialty);
      if (!result || !result.success) {
        stats.failed += 1;
        stats.lastError = String(result && result.message || "change failed").slice(0, 200);
        continue;
      }
      try { deps.provisioning().reprofileForSpecialty({ ...pilot, ...result.bot }); } catch (error) {
        stats.lastError = `skills for ${pilot.characterName}: ${String(error.message || error).slice(0, 160)}`;
      }
      const was = pilot.specialty;
      entry.corporation.counts[was] = Math.max(0, (entry.corporation.counts[was] || 0) - 1);
      entry.corporation.counts[entry.specialty] = (entry.corporation.counts[entry.specialty] || 0) + 1;
      pilot.specialty = entry.specialty;
      entry.done = (entry.done || 0) + 1;
      changes += 1;
      stats.changes += 1;
      progressed = true;
      deps.log().info(`[PlayerBots] ${pilot.characterName} of corporation ${entry.corporation.corporationID} takes up ${entry.specialty} work (was ${was}).`);
    }
    if (!progressed) break;
  }
  return { changes };
}

let timer = null;
function start() {
  if (timer || !enabled()) return;
  timer = setInterval(() => { if (require("./playerBotOverrideRuntime").isOn()) return;
    try { pass(); } catch (error) { stats.failed += 1; stats.lastError = String(error.message || error).slice(0, 200); }
  }, PASS_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

function status() {
  return { enabled: enabled(), ...stats };
}

module.exports = {
  MIX,
  start,
  stop,
  pass,
  status,
  _testing: {
    corporationsOf, wanted, canChange, surplus, targetsOf, stats,
    setDeps: (next) => { deps = { ...defaultDeps(), ...next }; },
    resetDeps: () => { deps = defaultDeps(); },
  },
};
