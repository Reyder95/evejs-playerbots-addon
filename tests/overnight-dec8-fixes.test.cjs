"use strict";

// Fixes from the 2026-12-08 overnight review: bots dying to NPCs on paper far
// too often, the game loop slowing down with nobody online, and the small
// bugs the check-ins logged.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");

const repo = path.resolve(__dirname, "..");
const services = path.join(repo, "integration/server/server/src/services");
const playerbots = path.join(services, "playerbots");
const read = (file) => fs.readFileSync(file, "utf8");

const logLines = [];
const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (/utils[\\/]logger$/.test(request)) return { info: (line) => logLines.push(line), warn: (line) => logLines.push(line), error: (line) => logLines.push(line) };
  return realLoad.call(this, request, parent, isMain);
};

// ------------------------------------------------------------- NPC losses

function simJobs({ stored = null, security = -0.4 } = {}) {
  const sim = require(path.join(playerbots, "playerBotSimJobRuntime.js"));
  const writes = [];
  sim._testing.deps.repo = () => ({
    ensureTable() {},
    read: () => (stored ? { success: true, data: JSON.parse(JSON.stringify(stored)) } : { success: false }),
    write: (table, row, value) => writes.push(JSON.parse(JSON.stringify(value))),
  });
  sim._testing.deps.world = () => ({ getSolarSystemByID: () => ({ security }) });
  sim._testing.unload();
  return { sim, writes };
}

test("one lost ship on a first live run moves the loss rate a step from the prior, not to 100%", () => {
  const { sim } = simJobs();
  assert.equal(sim.observeLive("combat-piracy", 30003954, { seconds: 12 * 60, lost: true }), true);
  const row = sim.status().find((entry) => entry.kind === "combat-piracy" && entry.band === "null");
  // 0.02 + 0.2 * (1 - 0.02) = 0.216, capped at max(3 x 0.02, 0.08) = 0.08.
  assert.equal(row.liveLossRate, 0.08);
  for (let i = 0; i < 20; i += 1) sim.observeLive("combat-piracy", 30003954, { seconds: 12 * 60, lost: true });
  const numbers = sim.numbers("combat-piracy", 30003954);
  assert.ok(numbers.lossRate <= 0.08 + 1e-9, String(numbers.lossRate));
  assert.equal(sim._testing.lossCap(0.03), 0.09);
  assert.equal(sim._testing.lossCap(0.2), 0.15, "never above the hard cap");
});

test("a live run timed over hours is not learned from", () => {
  const { sim } = simJobs();
  assert.equal(sim.observeLive("combat-piracy", 30003954, { seconds: 981 * 60, lost: true }), false);
  assert.equal(sim.status().filter((entry) => entry.liveRuns > 0).length, 0);
  assert.equal(sim._testing.maxLiveMinutes("combat-piracy"), 150);
  assert.equal(sim._testing.maxLiveMinutes("pi-collect"), 120);
});

test("rows saved before the fix are cleaned when loaded: bogus live runs forgotten, loss rates capped", () => {
  const { sim, writes } = simJobs({ stored: {
    "combat-piracy:null": { liveRuns: 3, minutes: 981.1, isk: 0, lossRate: 1, simRuns: 504, simIsk: 0, simLosses: 183, simMinutes: 7560 },
    "mining:high": { liveRuns: 10, minutes: 16.2, isk: 0, lossRate: 0.3, simRuns: 10, simIsk: 0, simLosses: 0, simMinutes: 160 },
  } });
  const rows = sim.status();
  const piracy = rows.find((entry) => entry.kind === "combat-piracy");
  assert.equal(piracy.liveRuns, 0);
  assert.equal(piracy.liveLossRate, 0);
  assert.equal(piracy.simRuns, 504, "the simulated history is kept");
  assert.equal(rows.find((entry) => entry.kind === "mining").liveLossRate, 0.08, "capped at the floor for a tiny prior");
  assert.equal(sim.numbers("combat-piracy", 30003954).lossRate, 0.02, "back to the prior");
  assert.equal(writes.length, 0, "saved on the next save timer, not inline");
});

test("mining priors trust the fleet's guard; a simulated trip never loses more than the hard cap", () => {
  const { sim } = simJobs();
  assert.equal(sim.numbers("mining", 30003954).lossRate, 0.01);
  assert.equal(sim._testing.PRIORS.mining.lossByBand.low, 0.005);
  sim._testing.deps.random = () => 0.149;
  try {
    // Even a calibrated row with a huge stored rate plans under 15%.
    const { sim: again } = simJobs({ stored: { "combat-war:null": { liveRuns: 9, minutes: 20, isk: 0, lossRate: 0.9, simRuns: 0, simIsk: 0, simLosses: 0, simMinutes: 0 } } });
    again._testing.deps.random = () => 0.1;
    assert.equal(again.plan("combat-war", 30003954).lost, false, "0.09 cap for a 3% prior");
  } finally { sim._testing.deps.random = () => Math.random(); }
});

test("a live patrol is timed from undock to turning home, not to the repair hours later", () => {
  const text = read(path.join(playerbots, "playerBotCombatRuntime.js"));
  const start = text.indexOf("function liveTripSeconds");
  const end = text.indexOf("function observeLivePatrol");
  const context = { Number, Math };
  vm.runInNewContext(`${text.slice(start, end)}\nthis.f = liveTripSeconds;`, context);
  const now = 100_000_000;
  assert.equal(context.f({ tripStartedAt: now - 16 * 3_600_000, tripEndedAt: now - 16 * 3_600_000 + 9 * 60_000 }, now), 540);
  assert.equal(context.f({ tripStartedAt: now - 60_000 }, now), 60);
  assert.equal(context.f({}, now), 0);
  assert.match(text, /if \(operation\.liveTripBaseline && !operation\.tripEndedAt\) operation\.tripEndedAt = Date\.now\(\);\n    const session = space\.getActorSession\(bot\);/);
  assert.match(text, /operation\.combatHullLost = true;\n    if \(operation\.liveTripBaseline && !operation\.tripEndedAt\)/);
  assert.match(text, /operation\.tripStartedAt = Date\.now\(\);\n    operation\.tripEndedAt = null;/);
});

// ------------------------------------------------------ game-loop slowdown

test("working pilots left in space out of sight are docked after the stale time; pilots near players are not", () => {
  const text = read(path.join(playerbots, "playerBotSpaceRuntime.js"));
  const start = text.indexOf("const STALE_DOCKS_PER_SWEEP");
  const end = text.indexOf("// Scene and bot-session counts");
  const moved = [];
  const notes = [];
  const sessions = new Map([
    [1, { characterID: 1, solarsystemid2: 30000001, _space: true }],
    [2, { characterID: 2, solarsystemid2: 30000002, _space: true }],
    [3, { characterID: 3, solarsystemid2: 30000001, _space: true }],
  ]);
  const modules = {
    "./playerBotCapacityRuntime": { getHumanControlledBotIDs: () => new Set([3]) },
    "./playerBotQuietTravelRuntime": { _testing: { dockableIn: () => 60000001 } },
    "./playerBotFleetCommandRuntime": { isEnrolled: () => false },
    "./playerBotLocalDefenseAdapter": { hasLease: () => false },
    "./playerBotCombatRuntime": { getControlledDrones: () => [] },
    "../../space/transitions": { jumpSessionToDockableLocation: (session, id) => { moved.push([session.characterID, id]); return { success: true }; } },
    "./playerBotFeatureLog": { note: (...args) => notes.push(args) },
    "../drone/droneRuntime": {},
  };
  const context = {
    Date, Number, Math, Map, Set, process: { env: {} },
    require: (name) => modules[name],
    inSpaceActors: () => new Map([...sessions].map(([id, session]) => [id, session.solarsystemid2])),
    playerBots: { getBotByCharacterID: (id) => ({ characterID: id, characterName: `Pilot ${id}` }) },
    actorSessions: sessions,
    isDockedSession: () => false,
    spaceRuntime: { getSceneForSession: () => ({ getShipEntityForSession: () => ({ itemID: 9, typeID: 597, mode: "STOP" }) }) },
    normalizePositiveID: (value) => Number(value) || 0,
    invalidateWorkSplit: () => {},
    log: { info: () => {} },
  };
  vm.runInNewContext(`${text.slice(start, end)}\nthis.dock = dockStaleUnseen; this.minutes = staleSpaceMinutes;`, context);
  const watched = new Set([30000002]);
  assert.equal(context.minutes(), 45);
  assert.equal(context.dock(watched, 0), 0, "first seen: the clock starts");
  assert.equal(context.dock(watched, 30 * 60_000), 0, "a live trip lasts minutes; not yet");
  assert.equal(context.dock(watched, 46 * 60_000), 1);
  assert.deepEqual(moved, [[1, 60000001]], "pilot 2 is near a player, pilot 3 is flown by a human");
  assert.equal(notes[0][0], "sight");
  assert.equal(notes[0][1], "stale-docked");
  context.process.env.EVEJS_PLAYER_BOTS_STALE_SPACE_MINUTES = "0";
  assert.equal(context.dock(new Set(), 500 * 60_000), 0, "0 turns it off");
  assert.match(text, /try \{ dockStaleUnseen\(watched\); \}/);
});

test("the 30-minute summary carries gauges such as scene and bot-session counts", () => {
  const featureLog = require(path.join(playerbots, "playerBotFeatureLog.js"));
  featureLog._testing.reset();
  logLines.length = 0;
  featureLog.gauge("space", () => ({ scenes: 36, botSessions: 28 }));
  featureLog.gauge("broken", () => { throw new Error("no"); });
  featureLog.summarize();
  const summary = JSON.parse(logLines.at(-1).replace("[PlayerBots] [FeatureSummary] ", ""));
  assert.deepEqual(summary["gauge:space"], { scenes: 36, botSessions: 28 });
  assert.equal(summary["gauge:broken"], undefined);
  featureLog._testing.reset();
  assert.match(read(path.join(playerbots, "playerBotSpaceRuntime.js")), /gauge\("space", spaceGauges\)/);
});

test("a slow space tick names where the time outside the systems went", () => {
  const watchModule = require(path.join(playerbots, "playerBotTickStallWatch.js"));
  const warnings = [];
  const watch = watchModule.createTickStallWatch({ thresholdMs: 1_000, logger: { warn: (line) => warnings.push(line) }, isBotSession: () => true, now: () => 1e9 });
  const report = watch.recordRuntimeTick({ tickDurationMs: 6_361.4, latenessMs: 0, tickedSceneCount: 21, wallclockNowMs: 5,
    outsideMs: { structures: 3_850.04, hazards: 2, sceneUpkeep: 0.4, sceneFeatures: 1.2, collection: 0 } }, []);
  assert.equal(report.outsideParts.structures, 3850);
  assert.match(warnings[0], /outside the systems 6361\.4 ms \(structures 3850 ms, hazards 2 ms, sceneFeatures 1\.2 ms\)/);
  const tick = read(path.join(repo, "integration/server/server/src/space/runtime/spaceRuntime/tick.js"));
  for (const part of ["structures", "hazards", "sceneUpkeep", "sceneFeatures", "collection"]) assert.match(tick, new RegExp(`outsideMs\\.${part} \\+=`));
  assert.match(tick, /perfEndMs: breakdown\.perfEndMs,\n      outsideMs,/);
});

test("scheduler leases last 120 s by default so a held game loop does not hand a running step out again", () => {
  const worker = read(path.join(services, "scheduler/durableSchedulerProcess.worker.js"));
  const start = worker.indexOf("const DEFAULT_LEASE_MS = (");
  const end = worker.indexOf("})();", start) + 5;
  const lease = (env) => {
    const context = { Math, Number, process: { env } };
    vm.runInNewContext(`${worker.slice(start, end)}\nthis.value = DEFAULT_LEASE_MS;`, context);
    return context.value;
  };
  assert.equal(lease({}), 120_000);
  assert.equal(lease({ EVEJS_SCHEDULER_LEASE_MS: "45000" }), 45_000);
  assert.equal(lease({ EVEJS_SCHEDULER_LEASE_MS: "1000" }), 30_000);
  assert.equal(lease({ EVEJS_SCHEDULER_LEASE_MS: "9999999" }), 600_000);
  assert.match(read(path.join(services, "scheduler/durableScheduler.js")), /EVEJS_SCHEDULER_LEASE_MS: String\(process\.env\.EVEJS_SCHEDULER_LEASE_MS\)/);
});

test("a mission change to one pilot saves that pilot's row, not the whole mission table", () => {
  const text = read(path.join(services, "agent/missionRuntimeState.js"));
  assert.match(text, /knownChangedPaths: \[\.\.\.new Set\(changedPaths\)\]/);
  assert.match(text, /\[`\/charactersByID\/\$\{onlyCharacterID\}`, "\/nextMissionSequence", "\/version"\]/);
});

test("the memory valve backs off when trimming does not bring the heap down, and trims anyway near the limit", () => {
  const keeper = require(path.join(playerbots, "playerBotMemoryKeeper.js"));
  const { deps } = keeper._testing;
  const world = { percent: 72, trims: 0 };
  deps.heap = () => world.percent;
  deps.skills = () => ({ clearCachedCharacterSkillMaps: () => { world.trims += 1; } });
  deps.fitting = () => ({ invalidateShipFittingSnapshot: () => null });
  deps.bots = () => ({ listBots: () => [] });
  deps.logger = () => ({ warn() {} });
  keeper._testing.reset();
  const minute = 60_000;
  const t0 = 1e9;
  assert.equal(keeper.check(t0 + 0), true, "72% over the 70% mark: trim");
  assert.equal(keeper.check(t0 + 12 * minute), false, "still 72% after the trim: next one waits 20 min");
  assert.equal(keeper.status().waitMinutes, 20);
  assert.equal(keeper.check(t0 + 21 * minute), true);
  assert.equal(keeper.check(t0 + 23 * minute), false, "still high: 40 min now");
  assert.equal(keeper.status().waitMinutes, 40);
  world.percent = 90;
  assert.equal(keeper.check(t0 + 32 * minute), true, "near the limit it trims after the normal 10 min");
  world.percent = 60;
  keeper.check(t0 + 34 * minute);
  assert.equal(keeper.status().waitMinutes, 10, "well under the mark: back to every 10 minutes");
});

// ------------------------------------------------------------- small bugs

test("the corporation market can read a rung's package (getUpgradePackageNeeds is exported)", () => {
  const text = read(path.join(playerbots, "playerBotOperationRuntime.js"));
  const exportsBlock = text.slice(text.lastIndexOf("module.exports = {"));
  const beforeTesting = exportsBlock.slice(exportsBlock.indexOf("\n  roleLadder,"));
  assert.match(beforeTesting, /^\n  roleLadder,\n  \/\/ [^\n]*\n  getUpgradePackageNeeds,/);
});

test("a saved module moved to another free slot (or left out) does not hold the upgrade", () => {
  const text = read(path.join(playerbots, "playerBotOperationRuntime.js"));
  assert.match(text, /placedFlag\.set\(planned, flag\);/);
  assert.match(text, /leftOut\.add\(planned\);/);
  assert.match(text, /const pending = plannedSlots\.filter\(\(planned\) => !leftOut\.has\(planned\)/);
});

test("a corporation share never asks for more than the pilot holds, and a failing share does not hold a mission for good", () => {
  const economy = read(path.join(playerbots, "playerBotCorpEconomyRuntime.js"));
  assert.match(economy, /const amount = Math\.min\(Math\.round\(\(base \+ repay\) \* 100\) \/ 100, Math\.floor\(Math\.max\(0, Number\(getBalance\(bot\.characterID\)\) \|\| 0\) \* 100\) \/ 100\);\n  if \(!\(amount >= 1\)\) return 0;/);
  const mission = read(path.join(playerbots, "playerBotAgentMissionRuntime.js"));
  assert.match(mission, /operation\.shareAttempts = \(Number\(operation\.shareAttempts\) \|\| 0\) \+ 1;\n      if \(operation\.shareAttempts < 3\) \{/);
});

test("the alliances page shows where each member's application stands", () => {
  const alliances = require(path.join(playerbots, "playerBotAllianceFormationRuntime.js"));
  const text = read(path.join(playerbots, "playerBotAllianceFormationRuntime.js"));
  assert.match(text, /note\("alliances", "applied"/);
  assert.match(text, /note\("alliances", "accepted"/);
  assert.match(text, /members: design\.memberCorporationIDs\.map\(\(id\) => \(\{ \.\.\.describeCorporation\(id\), \.\.\.applicationOf\(design, id\) \}\)\)/);
  assert.equal(typeof alliances.getOverview, "function");
});

test("PlayerbotsLogs.bat also saves a day of feature lines and summaries, and the health lines", () => {
  const bat = fs.readFileSync(path.join(repo, "tools/playerbots/windows-helpers/PlayerbotsLogs.bat"), "latin1");
  assert.match(bat, /findstr \/l \/c:"\[FeatureSummary\]" \/c:"\[Feature:" \| findstr \/l \/v \/c:"INDUSTRY_BLUEPRINT_SETTLEMENT"/);
  assert.match(bat, /--since 24h/);
  assert.match(bat, /\/c:"Space tick held"/);
  assert.ok(!/[^\r]\n/.test(bat), "CRLF line endings");
});

test("an idle pilot says what its own job is waiting for instead of the generic no-work line", () => {
  const text = read(path.join(playerbots, "playerBotDirectorRuntime.js"));
  assert.match(text, /const noJobReasons = new Map\(\);/);
  assert.match(text, /allowTerritorialMining: true,\n      noJobReasons,\n    \}\);/);
  assert.match(text, /if \(options\.noJobReasons\) options\.noJobReasons\.set\(id, reason\);/);
  assert.match(text, /\? `No work: \$\{why\}; looking again shortly\.`/);
  assert.match(text, /note\(`waiting at headquarters for a combat ship\$\{short\}`\);/);
});

test("a module an earlier attempt fitted in a moved-to slot counts instead of needing a second copy", () => {
  const text = read(path.join(playerbots, "playerBotOperationRuntime.js"));
  assert.match(text, /const spare = fitted\.find\(\(item\) => Number\(item\.typeID\) === typeID && !claimedFit\.has\(Number\(item\.itemID\)\) &&\n          !plannedKeys\.has\(`\$\{typeID\}:\$\{Number\(item\.flagID\)\}`\)\);/);
});

test("a pilot's yes on a ship stands without rebuilding its skill map; a no is re-read after ten minutes or when asked fresh", () => {
  const text = read(path.join(playerbots, "playerBotOperationRuntime.js"));
  const start = text.indexOf("const rungUseCache = new WeakMap();");
  const end = text.indexOf("// Picking a ship (Luna, 2026-12-07)");
  let mapReads = 0;
  let canFly = false;
  const context = {
    WeakMap, Map, Number, Date,
    require: (name) => name === "../skills/skillState"
      ? { getCachedCharacterSkillMap: () => { mapReads += 1; return new Map(); } }
      : { skillPrint: () => (canFly ? "trained" : "untrained") },
    fitDoctrines: () => null,
    hasSkills: () => canFly,
    requiredSkillsForType: () => [],
    fitsResources: () => true,
  };
  vm.runInNewContext(`${text.slice(start, end)}\nthis.can = canUseRung;`, context);
  const bot = { characterID: 7 };
  const rung = { hullTypeID: 597, moduleTypeIDs: [] };
  assert.equal(context.can(bot, rung, { now: 0 }), false);
  assert.equal(context.can(bot, rung, { now: 5 * 60_000 }), false, "a no is trusted for a while");
  assert.equal(mapReads, 1);
  canFly = true;
  assert.equal(context.can(bot, rung, { now: 6 * 60_000, fresh: true }), true, "fresh reads the map");
  assert.equal(context.can(bot, rung, { now: 7 * 60_000 }), true);
  assert.equal(context.can(bot, rung, { now: 900 * 60_000 }), true, "a yes stands");
  assert.equal(mapReads, 2);
  const readiness = read(path.join(playerbots, "playerBotShipReadinessRuntime.js"));
  assert.match(readiness, /canUseRung\(bot, rung, \{ fresh: true \}\)/);
  assert.equal((text.match(/!canUseRung\(bot, operation, \{ fresh: true \}\)/g) || []).length, 2);
});

test("a hangar with no ship that passes the fit check is not boarded through again until it changes", () => {
  const text = read(path.join(playerbots, "playerBotOperationRuntime.js"));
  const start = text.indexOf("const HANGAR_BOARD_RETRY_MS");
  const end = text.indexOf("// Preserve a usable mining ship when an older upgrade lacks required skills.");
  let boards = 0;
  const hangar = [{ itemID: 11, typeID: 597, singleton: 1 }, { itemID: 12, typeID: 598, singleton: 1 }];
  const context = {
    Map, Number, String,
    require: (name) => name === "../inventory/itemStore"
      ? { listCharacterItems: () => [{ flagID: 27 }], findItemById: () => ({ itemID: 99 }) }
      : name === "../inventory/itemTypeRegistry" ? { resolveItemByTypeID: () => ({ categoryID: 6 }) }
      : { hullSize: () => 1, info() {} },
    normalizePositiveInteger: (value) => Math.trunc(Number(value) || 0) > 0 ? Math.trunc(Number(value)) : 0,
    getCharacterRecord: () => ({ shipID: 99 }),
    getInventory: () => ({ listHangar: () => hangar }),
    styleAllowsHull: () => true,
    boardShip: () => { boards += 1; return { shipID: 1 }; },
    hasRoleShipFit: () => false,
    Math,
  };
  vm.runInNewContext(`${text.slice(start, end)}\nthis.board = boardHangarCombatShip;`, context);
  const bot = { characterID: 5, characterName: "P" };
  assert.equal(context.board(bot, "security", 60000001, 0), 0);
  const first = boards;
  assert.ok(first >= 2);
  assert.equal(context.board(bot, "security", 60000001, 10 * 60_000), 0);
  assert.equal(boards, first, "not again within 30 minutes with the same ships");
  hangar.push({ itemID: 13, typeID: 599, singleton: 1 });
  context.board(bot, "security", 60000001, 11 * 60_000);
  assert.ok(boards > first, "a new ship in the hangar is tried");
});
