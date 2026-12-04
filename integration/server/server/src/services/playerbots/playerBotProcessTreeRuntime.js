"use strict";

// What is running, where, how busy, and why: the dashboard's live process
// view. A tree of the processes, threads and containers that carry the bots,
// each with a state (ok, busy, idle, down), a few numbers and one line on why
// it is in that state. Read-only: it never changes counters other views use.

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function safe(fn, fallback = null) {
  try { return fn(); } catch (_) { return fallback; }
}

function node(id, name, kind, state, why, metrics = [], children = []) {
  return { id, name, kind, state, why, metrics: metrics.filter((metric) => metric && metric.value !== undefined && metric.value !== null), children };
}

function metric(label, value, unit = "") {
  return { label, value, unit };
}

function round(value, places = 1) {
  const factor = 10 ** places;
  return Math.round((Number(value) || 0) * factor) / factor;
}

async function build() {
  const now = Date.now();
  let telemetry = {};
  try { telemetry = await require("./playerBotPerformanceTelemetry").getTelemetry().getSnapshot({}); } catch (_) { telemetry = {}; }
  const loop = (telemetry.eventLoop && telemetry.eventLoop.current) || {};
  const memory = telemetry.memory || {};
  const cpu = (telemetry.cpu && telemetry.cpu.process) || {};
  const lateness = (telemetry.scheduler && telemetry.scheduler.lateness) || {};
  const space = safe(() => require("./playerBotSpaceRuntime"), null);

  // Director: the in-process part and its planner child process.
  const director = safe(() => require("./playerBotDirectorProcessRuntime").status(), {}) || {};
  const snapshot = director.snapshot || {};
  const worker = director.worker || {};
  const batch = director.lastBatch || {};
  const split = safe(() => { const work = space.splitWork(); return { working: work.all.size, live: work.live.size, sleeping: work.sleeping.size }; }, {}) || {};
  const roster = positive(snapshot.roster);
  const working = positive(snapshot.working || split.working);
  const workingShare = roster ? Math.round((working / roster) * 100) : 0;
  const plannerState = !director.enabled ? "idle" : director.running ? (positive(worker.perTick) > 0 ? "busy" : "ok") : "down";
  const planner = node("director-planner", "Director planner", "process", plannerState,
    !director.enabled ? "Autonomous work is off."
      : !director.running ? `Not running${director.lastError ? `: ${director.lastError}` : ""}; it restarts on its own.`
        : positive(worker.readyIdle) ? `${positive(worker.readyIdle)} idle pilots ready; trying ${positive(worker.perTick)} every ${director.tickSeconds || 5} s.`
          : "Every idle pilot has work or is waiting out a retry.",
    [metric("pid", director.pid || null), metric("batch", positive(worker.perTick)), metric("ready", positive(worker.readyIdle)),
      metric("backing off", positive(worker.backingOff)), metric("cap", positive(worker.cap))]);
  const directorNode = node("director", "Director", "module", working ? "busy" : "idle",
    `${workingShare}% of ${roster} pilots working: ${positive(split.live)} live, ${positive(split.sleeping)} asleep between steps, ${positive(snapshot.simulated)} on paper.`,
    [metric("working", working), metric("live", positive(split.live)), metric("asleep", positive(split.sleeping)), metric("holding", positive(snapshot.holding)),
      metric("last batch", batch.size ? `${batch.assigned || 0}/${batch.size}` : null), metric("batch ms", batch.ms ? Math.round(batch.ms) : null),
      metric("job changes", safe(() => require("./playerBotCorpMixRuntime").status().changes, null))],
    [planner]);

  // Scheduler: its own process; steps run on the game thread when leased.
  const stepsPerMinute = safe(() => require("./playerBotPerfLogRuntime").stepsLastMinute(now), 0);
  const health = safe(() => require("./playerBotAutonomyRuntime").schedulingHealth(), {}) || {};
  const late = Object.values(lateness).filter(Boolean);
  const lateMs = late.length ? late.reduce((sum, row) => sum + (Number(row.averageMs) || 0), 0) / late.length : 0;
  const schedulerState = lateMs > 120_000 ? "busy" : stepsPerMinute > 0 ? "ok" : "idle";
  const scheduler = node("scheduler", "Scheduler", "process", schedulerState,
    lateMs > 120_000 ? `Steps start ${Math.round(lateMs / 1000)} s late on average: more work is due than its slots can run. Pilots near a player go first.`
      : stepsPerMinute > 0 ? "Steps start on time." : "No steps ran in the last minute.",
    [metric("steps/min", stepsPerMinute), metric("late", round(lateMs / 1000, 0), "s"), metric("slots", Number(process.env.EVEJS_SCHEDULER_MAX_CONCURRENT_DISPATCH) || 64),
      metric("urgent extra", Number(process.env.EVEJS_SCHEDULER_URGENT_EXTRA_SLOTS) || 8),
      metric("queue full, retried", positive(health.overload && health.overload.retried)),
      metric("routes re-queued", health.lastNavigationRepair ? positive(health.lastNavigationRepair.scheduled) : null)]);

  // Space: scenes, who is in space, systems a player can see.
  const watched = safe(() => require("./playerBotQuietTravelRuntime").watchedSystems(), new Set()) || new Set();
  const spaceStats = safe(() => {
    let scenes = 0;
    let entities = 0;
    for (const scene of require("../../space/runtime").scenes.values()) {
      scenes += 1;
      entities += scene && scene.dynamicEntities && typeof scene.dynamicEntities.size === "number" ? scene.dynamicEntities.size : 0;
    }
    return { scenes, entities };
  }, {}) || {};
  const sessions = safe(() => {
    let bots = 0;
    let humans = 0;
    const capacity = require("./playerBotCapacityRuntime");
    for (const session of require("../chat/sessionRegistry").getSessions()) {
      if (!session) continue;
      if (capacity.isPlayerBotSession(session)) bots += 1; else humans += 1;
    }
    return { bots, humans };
  }, {}) || {};
  const inSpace = positive(director.inSpace);
  const budget = safe(() => require("./playerBotLiveBudgetRuntime").stats(), {}) || {};
  const budgetText = budget.enabled && budget.target
    ? `The live budget keeps about ${positive(budget.pilots)} working pilots live in ${positive(budget.systems)} busy system(s) (target ${positive(budget.target)}, set by the server's load).`
    : "The live budget is off.";
  const spaceNode = node("space", "Space", "module", sessions.humans ? "busy" : "ok",
    `${sessions.humans ? `${sessions.humans} player session(s); their area is live.` : "No player online."} ${budgetText} Elsewhere bots work on paper.`,
    [metric("players", positive(sessions.humans)), metric("bot sessions", positive(sessions.bots)), metric("in space", inSpace),
      metric("live systems", watched.size), metric("live target", budget.enabled ? positive(budget.target) : null),
      metric("scenes", positive(spaceStats.scenes)), metric("entities", positive(spaceStats.entities))]);

  // Threat response near players.
  const sighting = safe(() => require("./playerBotThreatSightingRuntime").stats, {}) || {};
  const threatNode = node("threats", "Threat response", "module", sighting.sighted ? "busy" : "idle",
    sighting.last ? `Last: ${sighting.last.action} (our side ${sighting.last.friendlyStrength} vs ${sighting.last.threatStrength}).`
      : "No big hostile ship near a bot yet.",
    [metric("scans", positive(sighting.scans)), metric("sighted", positive(sighting.sighted)), metric("fled", positive(sighting.fled)), metric("engaged", positive(sighting.engaged))]);

  // Compute threads (industry, trade and colony maths).
  const pool = safe(() => { const shared = require("./playerBotWorkerPool").getSharedPool(); return shared ? shared.getStats() : null; }, null);
  const poolNode = node("compute", "Compute threads", "thread", !pool ? "idle" : pool.inFlight ? "busy" : "ok",
    !pool ? "Off: the maths runs on the game thread." : pool.inFlight ? `${pool.inFlight} job(s) running, ${pool.queued} queued.` : "Waiting for work.",
    pool ? [metric("threads", pool.workers), metric("running", pool.inFlight), metric("queued", pool.queued), metric("done", pool.completed),
      metric("failed", pool.failed), metric("on game thread", pool.fallbacks)] : []);

  // The chat bridge in the server, and the brain container behind it.
  const bridge = safe(() => require("./playerBotBrainBridge").status(), {}) || {};
  const brainState = !bridge.enabled ? "idle" : bridge.online === false ? "down" : bridge.paused ? "idle" : "ok";
  const brainNode = node("brain", "Brain", "container", brainState,
    !bridge.url ? "Not configured (EVEJS_PLAYER_BOTS_BRAIN_URL)." : bridge.online === false ? `Offline${bridge.lastError ? `: ${bridge.lastError}` : ""}; bots use built-in lines.`
      : bridge.paused ? "Paused; bots use built-in lines." : `Writing lines for bots near players (${positive(bridge.queued)} queued).`,
    [metric("heard", positive(bridge.heard)), metric("named", positive(bridge.named)), metric("replies", positive(bridge.replies)),
      metric("sent", positive(bridge.sent)), metric("too slow", positive(bridge.lineTimeouts)), metric("errors", positive(bridge.errors))]);

  const loopP95 = Number(loop.p95Ms) || 0;
  const heapPercent = Number(memory.heapUsedOfLimitPercent) || 0;
  const serverState = loopP95 > 1_000 || heapPercent > 85 ? "busy" : "ok";
  const server = node("server", "EveJS server (game thread)", "process", serverState,
    loopP95 > 1_000 ? `The game loop is held up (p95 ${Math.round(loopP95)} ms): players feel lag.`
      : heapPercent > 85 ? `Memory is at ${heapPercent}% of its limit.`
        : `Game loop p95 ${Math.round(loopP95)} ms; memory ${heapPercent}% of its limit.`,
    [metric("loop p95", Math.round(loopP95), "ms"), metric("cpu", round(cpu.totalPercent, 0), "%"), metric("heap", heapPercent, "%"),
      metric("heap used", memory.heapUsedBytes ? Math.round(memory.heapUsedBytes / 1048576) : null, "MB"), metric("uptime", Math.round(process.uptime() / 60), "min")],
    [directorNode, scheduler, spaceNode, threatNode, poolNode, node("saves", "Save worker", "thread", "ok",
      "Writes changed rows on a 2 s slot; bot steps do not wait for it. Slow saves are named in the server log.", [])]);

  const containers = [
    brainNode,
    node("addon", "Playerbots add-on", "container", "ok", "Runs the add-on cycle (PI, trade policies) and serves this dashboard.", []),
    node("territory", "Territory map", "container", "ok", "Serves the intel map from the server's data.", []),
  ];
  return { at: new Date(now).toISOString(), tree: [server, ...containers] };
}

module.exports = { build };
