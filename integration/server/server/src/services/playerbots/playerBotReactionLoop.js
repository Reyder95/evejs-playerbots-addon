"use strict";

// A steady 4-second beat for everything that must react like a player,
// independent of the director's batches: intruder and grudge scans, kill and
// loss chat (killmail polling), and the brain bridge with its chat listener.
// Before this, all of it rode on director think steps and could go quiet.

const BEAT_MS = 4_000;
const FIRST_BEAT_MS = 30_000;
const state = { running: false, ticks: 0, lastError: null, timer: null };

function beat() {
  try {
    if (require("../../gameStore").isShutdownInProgress?.()) {
      stop();
      return;
    }
  } catch (_) {}
  state.ticks += 1;
  const now = Date.now();
  try { require("./playerBotBrainBridge").start(); } catch (error) { state.lastError = `bridge: ${error.message}`; }
  try { require("./playerBotFightBackRuntime").scanIntruders(now); } catch (error) { state.lastError = `scan: ${error.message}`; }
  // Security and piracy pilots shoot lawful targets and home rats on sight.
  try { require("./playerBotProactiveEngageRuntime").sweep(now); } catch (error) { state.lastError = `proactive: ${error.message}`; }
  // Fleet chat orders: retries and standing follow/escort orders.
  if (state.ticks % 2 === 0) {
    try { require("./playerBotFleetOrdersRuntime").tick(now); } catch (error) { state.lastError = `fleet orders: ${error.message}`; }
  }
  // The universe's story and events, and paid work coming due.
  if (state.ticks % 15 === 7) {
    try { require("./playerBotStoryRuntime").tick(now); } catch (error) { state.lastError = `story: ${error.message}`; }
    try { require("./playerBotSocialRuntime").tickJobs(now); } catch (error) { state.lastError = `jobs: ${error.message}`; }
    // Freight convoys: public courier contracts for corporation hauling.
    require("./playerBotConvoyRuntime").tick(now).catch((error) => { state.lastError = `convoys: ${error.message}`; });
  }
  // Defense fleets for bot structures' reinforcement timers.
  if (state.ticks % 15 === 0) {
    try { require("./playerBotStructureDefenseRuntime").tickTimers(now); } catch (error) { state.lastError = `timers: ${error.message}`; }
  }
  // Salvage calls after cleared anomalies get a salvager.
  try { require("./playerBotSalvageRuntime").dispatch(now); } catch (error) { state.lastError = `salvage: ${error.message}`; }
  // Combat modules off for pilots whose fight is over.
  try { require("./playerBotModuleUseRuntime").sweep(now); } catch (error) { state.lastError = `modules: ${error.message}`; }
  try { require("./playerBotBrainBridge").pollKillmails(now); } catch (error) { state.lastError = `killmails: ${error.message}`; }
  // One-time refund of the 2026-12-08 overnight paper losses (playerBotLossRefundRuntime).
  if (state.ticks % 15 === 11) {
    require("./playerBotLossRefundRuntime").maybeRun(now).catch((error) => { state.lastError = `refund: ${error.message}`; });
  }
  if (state.ticks % 15 === 0) {
    try { require("./playerBotGangRuntime").maintain(now); } catch (error) { state.lastError = `gangs: ${error.message}`; }
  }
  if (state.ticks % 75 === 0) {
    try {
      const bots = require("./playerBotRuntime");
      const roster = typeof bots.getPlanningRoster === "function" ? bots.getPlanningRoster() : bots.listBots();
      require("./playerBotCapitalRuntime").buyCapitals(roster, now);
      // Idle carriers and supercarriers rat around home.
      require("./playerBotCapitalRuntime").ratCapitals(now);
      // Structure fights bring capitals (dreadnoughts siege structures).
      const operations = require("./playerBotOperationRuntime");
      const active = typeof operations.listActiveOperationRecords === "function" ? operations.listActiveOperationRecords() : [];
      for (const job of active) {
        if (job && job.kind === "combat" && job.mode === "nullsec-conflict" && job.patrolEntityID) {
          require("./playerBotCapitalRuntime").commit(Number(job.corporationID) || 0, Number(job.targetSystemID) || 0, "structure");
        }
      }
    } catch (error) { state.lastError = `capitals: ${error.message}`; }
  }
}

function install() {
  if (state.timer) return;
  const kick = setTimeout(() => {
    try {
      if (require("../../gameStore").isShutdownInProgress?.()) {
        stop();
        return;
      }
    } catch (_) {}
    state.running = true;
    try { require("./playerBotDirectorProcessRuntime").start(); } catch (error) { state.lastError = `director: ${error.message}`; }
    // The coordinator (projects); off unless EVEJS_PLAYER_BOTS_COORDINATOR=1.
    try { require("./playerBotCoordinatorProcessRuntime").start(); } catch (error) { state.lastError = `coordinator: ${error.message}`; }
    state.timer = setInterval(() => { if (!require("./playerBotOverrideRuntime").isOn()) beat(); }, BEAT_MS);
    if (state.timer.unref) state.timer.unref();
    beat();
  }, FIRST_BEAT_MS);
  if (kick.unref) kick.unref();
  state.timer = kick;
}

function stop() {
  if (state.timer) {
    clearTimeout(state.timer);
    clearInterval(state.timer);
    state.timer = null;
  }
  state.running = false;
  try { require("./playerBotDirectorProcessRuntime").stop?.(); } catch (_) {}
  try { require("./playerBotCoordinatorProcessRuntime").stop?.(); } catch (_) {}
}

function status() {
  return { running: state.running, ticks: state.ticks, lastError: state.lastError };
}

module.exports = { install, stop, status, _testing: { beat, state } };
