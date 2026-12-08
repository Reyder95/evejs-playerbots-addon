"use strict";

const runtimeEntryDirname = require("path").resolve(__dirname, "../..");
const path = require("path");
const tickProfiler = require(path.join(runtimeEntryDirname, "tickProfiler"));
const log = require(path.join(runtimeEntryDirname, "../utils/logger"));
const {
  buildStartupPresenceSummary,
  getSceneActivityState,
} = require(path.join(runtimeEntryDirname, "./npc/npcSceneActivity"));
const {
  materializeDormantCombatControllersForScene,
  dematerializeDormantCombatControllersForScene,
} = require(path.join(runtimeEntryDirname, "./npc/npcCombatDormancy"));
const structureState = require(path.join(
  runtimeEntryDirname,
  "../services/structure/structureState",
));
const {
  toFiniteNumber,
} = require("../../../common/numbers");
const {
  getMonotonicTimeMs,
  getWallclockNowMs,
} = require("../runtimeClock");
const {
  lazyRequire,
} = require("../runtimeModuleBoundary");
const {
  noteSceneAsleep,
} = require("../destinyTick");
const {
  EMPTY_SOLAR_SYSTEM_COLLECTION_SWEEP_INTERVAL_MS,
} = require("../solarSystemSceneLifecycle");
const sceneFeatureHooks = require("../scene/sceneFeatureHooks");

module.exports = {

tick(wallclockNowMs) {
    if (this._tickLifecycle && this._tickLifecycle.stopping === true) {
      return { stopped: true };
    }
    tickProfiler.tickBoundary();
    const startedAtMonotonicMs = getMonotonicTimeMs();
    const previousTickStartedAtMonotonicMs = toFiniteNumber(
      this._lastTickStartedAtMonotonicMs,
      startedAtMonotonicMs - this._tickIntervalMs,
    );
    const actualIntervalMs = Math.max(
      this._tickIntervalMs,
      startedAtMonotonicMs - previousTickStartedAtMonotonicMs,
    );
    this._lastTickStartedAtMonotonicMs = startedAtMonotonicMs;

    const now = toFiniteNumber(wallclockNowMs, getWallclockNowMs());
    // Playerbots add-on: where the time outside the scenes' own ticks goes
    // (structure pass, hazard recovery, per-scene upkeep, empty-system
    // collection), for the tick stall watch.
    const outsideMs = { structures: 0, hazards: 0, sceneUpkeep: 0, sceneFeatures: 0, collection: 0 };
    let segmentAt = getMonotonicTimeMs();
    // Playerbots add-on: a throttled pass when the add-on provides one.
    if (typeof structureState.tickStructuresForSpaceTick === "function") {
      structureState.tickStructuresForSpaceTick(now);
    } else {
      structureState.tickStructures(now);
    }
    outsideMs.structures += getMonotonicTimeMs() - segmentAt;
    let tickedSceneCount = 0;
    let hazardRecoveryBlocked = false;
    for (const scene of this.scenes.values()) {
      segmentAt = getMonotonicTimeMs();
      try {
        require("../../../services/dungeon/siteHazardOutcomes").recoverForScene(scene);
      } catch (error) {
        hazardRecoveryBlocked = true;
        log.warn(`[SpaceRuntime] Holding scene ${scene.sceneKey} for hazard health recovery: ${error.message}`);
        outsideMs.hazards += getMonotonicTimeMs() - segmentAt;
        continue;
      }
      outsideMs.hazards += getMonotonicTimeMs() - segmentAt;
      const sceneActivity = getSceneActivityState(scene, now);
      if (!sceneActivity.shouldTick) {
        // Asleep: its next Gameplay tick is a wake, which resyncs its
        // Destiny tick driver quietly (runtime/destinyTick.js).
        noteSceneAsleep(scene);
        continue;
      }
      // This loop is preceded by structureState.tickStructures(now) above, so
      // the per-scene projection read must not run that global tick again.
      segmentAt = getMonotonicTimeMs();
      scene.syncStructureEntitiesFromState({ refresh: false });
      scene.destroyExpiredInventoryBackedEntities(sceneActivity.sceneNowMs);
      outsideMs.sceneUpkeep += getMonotonicTimeMs() - segmentAt;
      tickProfiler.beginScene(scene);
      const gameplayTickStartMs = getMonotonicTimeMs();
      const sceneTickResult = scene.tick(now);
      if (sceneTickResult?.blocked) {
        tickProfiler.endScene(scene, getMonotonicTimeMs() - gameplayTickStartMs);
        hazardRecoveryBlocked = true;
        continue;
      }
      // Its per-scene features, after its tick, each in its own try (Scene
      // feature hooks): a docking approach that flew into range docks here,
      // as Tranquility docks it, without asking the client again.
      const featuresStartMs = getMonotonicTimeMs();
      sceneFeatureHooks.tickSceneFeatures(scene, now);
      outsideMs.sceneFeatures += getMonotonicTimeMs() - featuresStartMs;
      const gameplayTickWorkMs = Math.max(0, getMonotonicTimeMs() - gameplayTickStartMs);
      scene._lastTickWorkMs = gameplayTickWorkMs;
      tickProfiler.endScene(scene, gameplayTickWorkMs);
      scene._lastTickAtWallclockMs = now;
      if (!Array.isArray(scene._recentTickWorkMs)) scene._recentTickWorkMs = [];
      scene._recentTickWorkMs.push(gameplayTickWorkMs);
      if (scene._recentTickWorkMs.length > 120) scene._recentTickWorkMs.shift();
      if (!Array.isArray(scene._recentFactors)) scene._recentFactors = [];
      const factorSample = typeof scene.getTimeDilation === "function"
        ? scene.getTimeDilation()
        : Number(scene.timeDilation) || 1.0;
      scene._recentFactors.push(factorSample);
      if (scene._recentFactors.length > 120) scene._recentFactors.shift();
      if (scene.sessions instanceof Map && scene.sessions.size === 0) {
        dematerializeDormantCombatControllersForScene(scene, {
          broadcast: false,
          nowMs: toFiniteNumber(
            scene.getCurrentSimTimeMs && scene.getCurrentSimTimeMs(),
            sceneActivity.sceneNowMs,
          ),
        });
      }
      tickedSceneCount += 1;
    }

    let collectionSummary = { collectedSystemIDs: [] };
    if (!hazardRecoveryBlocked && now >= this._emptySolarSystemCollectionSchedule.nextSweepAtMs) {
      this._emptySolarSystemCollectionSchedule.nextSweepAtMs =
        now + EMPTY_SOLAR_SYSTEM_COLLECTION_SWEEP_INTERVAL_MS;
      segmentAt = getMonotonicTimeMs();
      try {
        collectionSummary = this.collectEmptySolarSystems(now);
      } catch (error) {
        log.warn(
          `[SpaceRuntime] Empty solar-system collection sweep failed: ${error.message}`,
        );
      }
      outsideMs.collection += getMonotonicTimeMs() - segmentAt;
    }
    const finishedAtMonotonicMs = getMonotonicTimeMs();
    const tickDurationMs = Math.max(0, finishedAtMonotonicMs - startedAtMonotonicMs);
    // Where this tick's time went, for the server health monitor.
    const breakdown = tickProfiler.takeTickBreakdown(tickDurationMs);
    const tickSummary = {
      startedAtMonotonicMs,
      actualIntervalMs,
      targetTickIntervalMs: this._tickIntervalMs,
      tickDurationMs,
      latenessMs: Math.max(0, actualIntervalMs - this._tickIntervalMs),
      sceneCount: this.scenes.size,
      tickedSceneCount,
      collectedSceneCount: collectionSummary.collectedSystemIDs.length,
      subsystemMs: breakdown.subsystemMs,
      worstScene: breakdown.worstScene,
      perfStartMs: breakdown.perfStartMs,
      perfEndMs: breakdown.perfEndMs,
      outsideMs,
    };
    this._lastTickSummary = tickSummary;
    try {
      require("../../../services/playerbots/playerBotTickStallWatch").getTickStallWatch()
        .recordRuntimeTick({ ...tickSummary, wallclockNowMs: now }, this.scenes.values());
    } catch (error) {
      log.warn(`[SpaceRuntime] Tick stall watch failed: ${error.message}`);
    }
    if (!Array.isArray(this._recentTickSummaries)) this._recentTickSummaries = [];
    this._recentTickSummaries.push(tickSummary);
    if (this._recentTickSummaries.length > 120) this._recentTickSummaries.shift();
    try {
      const tidiAutoscaler = lazyRequire("../utils/tidiAutoscaler");
      if (
        tidiAutoscaler &&
        typeof tidiAutoscaler.observeRuntimeTickSample === "function"
      ) {
        tidiAutoscaler.observeRuntimeTickSample(tickSummary);
      }
    } catch (error) {
      log.warn(`[SpaceRuntime] TiDi autoscaler sample failed: ${error.message}`);
    }

    return tickSummary;
  },

stopTicking() {
    if (!this._tickLifecycle || typeof this._tickLifecycle !== "object") {
      this._tickLifecycle = { stopping: false };
    }
    this._tickLifecycle.stopping = true;
    const tickHandle = this._tickHandle;
    this._tickHandle = null;
    if (tickHandle !== null && tickHandle !== undefined) {
      if (typeof tickHandle.stop === "function") tickHandle.stop();
      else clearInterval(tickHandle);
    }
    return { stopped: true };
  },
};
