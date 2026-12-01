"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const BOTS_DIR = path.resolve(__dirname, "../integration/server/server/src/services/playerbots");

test("multi-doctrine ship progression covers all 5 doctrines and gates Capitals off by default", () => {
  const progression = require(path.join(BOTS_DIR, "playerBotFitProgression.js"));
  assert.deepEqual(progression.DOCTRINES, ["drone", "missile", "projectile", "hybrid", "laser"]);

  const seenDoctrines = new Set();
  for (let id = 1; id <= 200; id += 1) {
    const d = progression.doctrineForPilot({ characterID: id, raceID: [1, 2, 4, 8][id % 4] });
    seenDoctrines.add(d);
  }
  for (const doctrine of progression.DOCTRINES) {
    assert.ok(seenDoctrines.has(doctrine), `expected pilot hash distribution to cover ${doctrine}`);
  }

  const catalog = progression.getDoctrineCatalog();
  const baseSecurity = catalog.security;
  const pilot = { characterID: 4002, raceID: 4, specialty: "security" }; // Amarr pilot
  const defaultLadder = progression.selectPilotLadder(baseSecurity, pilot, "security", 0, {
    smartAiEnabled: true,
    capitalShipsEnabled: false,
  });
  assert.ok(defaultLadder.length >= 7, "subcapital security ladder should span Tiers 1..7");
  assert.equal(defaultLadder.some((r) => r.capitalClass), false, "capitals must be excluded when capitalShipsEnabled is false");

  // Subcapital provisioning helper never includes Capital hulls
  const subcapRungs = progression.getSubcapitalCombatRungs("security");
  assert.ok(subcapRungs.length >= 25);
  assert.equal(subcapRungs.some((r) => r.capitalClass), false, "provisioning rungs must never grant capital ship skills");

  // Graceful T2 -> T1 module substitution
  const op = { moduleTypeIDs: [2048, 4405, 4405] }; // DC II + 2x DDA II
  const replacedDC = progression.substituteUnavailableModule(op, 2048);
  assert.equal(replacedDC, 2046);
  assert.deepEqual(op.moduleTypeIDs, [2046, 4405, 4405]);
});

test("combat fit snapshot converts millisecond recharge rates to seconds and evaluates armor-tank safety + TTD", () => {
  const fs = require("node:fs");
  const fitSource = fs.readFileSync(path.join(BOTS_DIR, "playerBotCombatFitRuntime.js"), "utf8");
  assert.match(fitSource, /\(2\.4 \* capacitorCapacity\) \/ \(capacitorRechargeRate \/ 1000\)/);
  assert.match(fitSource, /\(2\.4 \* shieldCapacity\) \/ \(shieldRechargeRate \/ 1000\)/);

  const tactics = require(path.join(BOTS_DIR, "playerBotFitTactics.js"));
  const decision = require(path.join(BOTS_DIR, "playerBotCombatDecisionRuntime.js"));

  // Weapon-doctrine ships without drones qualify for matching faction anomalies when resistances pass
  const missileFit = {
    maxSiteDifficulty: 3,
    weaponDoctrine: "missileLauncher",
    shieldResistances: { em: 0.5, thermal: 0.55, kinetic: 0.6, explosive: 0.5 },
    droneDamageTypeByID: {},
  };
  const eligibility = decision.siteEligibility({
    supported: true,
    difficulty: 2,
    factionKey: "guristas",
  }, missileFit);
  assert.equal(eligibility.eligible, true);

  // Armor-tanked ship at 0% shield and 88% armor stays in the fight instead of withdrawing on shield loss
  const armorFit = {
    shipID: 990001,
    tankProfile: "armor",
    capacitorCapacity: 1500,
    capacitorRechargeRate: 250000,
    ready: true,
    capacitorStable: true,
    ammunitionReady: true,
  };
  const armorHealthy = tactics.assessSmartSafety(
    { characterID: 77 },
    { inSpace: true, isCapsule: false, shield: 0.0, armorDamage: 0.12, hullDamage: 0, capacitorRatio: 0.65, warpScrambleStatus: 0 },
    armorFit,
    { safe: false, action: "withdraw", reason: "shield-reserve-low" },
    { itemID: 990001 },
  );
  assert.equal(armorHealthy.safe, true);
  assert.equal(armorHealthy.reason, "armor-tank-healthy");

  // Armor-tanked ship below 42% remaining armor withdraws cleanly
  const armorLow = tactics.assessSmartSafety(
    { characterID: 77 },
    { inSpace: true, isCapsule: false, shield: 0.0, armorDamage: 0.65, hullDamage: 0, capacitorRatio: 0.65, warpScrambleStatus: 1 },
    { ...armorFit, shipID: 990002 },
    { safe: false, action: "withdraw", reason: "armor-or-hull-damage" },
    { itemID: 990002 },
  );
  assert.equal(armorLow.safe, false);
  assert.equal(armorLow.action, "clear-tackle-and-withdraw");
  assert.equal(armorLow.reason, "armor-reserve-low");
});

test("3D tangential angular velocity and threat-weighted target selection behave deterministically", () => {
  const tactics = require(path.join(BOTS_DIR, "playerBotFitTactics.js"));

  // Pure radial approach has zero angular velocity
  const radialAngVel = tactics.angularVelocityRadPerSec(
    { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    { position: { x: 10_000, y: 0, z: 0 }, velocity: { x: -500, y: 0, z: 0 } },
  );
  assert.ok(Math.abs(radialAngVel) < 1e-9);

  // Pure tangential orbit at 10 km & 500 m/s = 0.05 rad/s
  const orbitAngVel = tactics.angularVelocityRadPerSec(
    { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    { position: { x: 10_000, y: 0, z: 0 }, velocity: { x: 0, y: 500, z: 0 } },
  );
  assert.ok(Math.abs(orbitAngVel - 0.05) < 1e-6);

  // Active warp tackler is prioritized ahead of closer non-tackling NPC
  const selfEntity = {
    itemID: 100,
    position: { x: 0, y: 0, z: 0 },
    radius: 50,
    incomingEffects: [{ family: "warpScrambler", sourceID: 202 }],
  };
  const picked = tactics.chooseSmartTarget(
    [
      { itemID: 201, position: { x: 2_000, y: 0, z: 0 }, radius: 40, conditionState: { shieldCharge: 1, armorDamage: 0 } },
      { itemID: 202, position: { x: 8_000, y: 0, z: 0 }, radius: 35, conditionState: { shieldCharge: 1, armorDamage: 0 } },
    ],
    "security",
    { entity: selfEntity },
  );
  assert.equal(picked.itemID, 202);
});

test("Skill Injector progression preserves next-ship bankroll reserve and never conjures passive SP", () => {
  const fs = require("node:fs");
  const skillsSource = fs.readFileSync(path.join(BOTS_DIR, "playerBotFitSkills.js"), "utf8");
  assert.doesNotMatch(skillsSource, /PASSIVE_SP_PER_HOUR|passiveSpBank|backfilledVeteran/);

  const skills = require(path.join(BOTS_DIR, "playerBotFitSkills.js"));
  // Below 350M ISK floor -> 0 budget
  assert.equal(skills.computeInjectorSurplusBudget({ characterID: 1, specialty: "security" }, 300_000_000), 0);
  // Well above reserve -> allocates at most 40% of surplus
  const highBudget = skills.computeInjectorSurplusBudget({ characterID: 1, specialty: "security" }, 2_000_000_000);
  assert.ok(highBudget > 0 && highBudget <= 2_000_000_000 * 0.4);
});

test("bounded operation history retention evicts expired and overflow records without blocking", async () => {
  const { createRetention } = require(path.join(BOTS_DIR, "playerBotOperationHistory.js"));
  const rows = {
    old1: { archivedAt: "2026-01-01T00:00:00.000Z" },
    keep1: { archivedAt: "2026-11-29T12:00:00.000Z" },
    keep2: { archivedAt: "2026-11-29T13:00:00.000Z" },
    overflowOldest: { archivedAt: "2026-11-29T10:00:00.000Z" },
  };
  let durableFlushes = 0;
  let invalidated = 0;
  const retention = createRetention({
    repo: {
      remove(_table, rowPath) {
        delete rows[rowPath.slice(1)];
        return { success: true };
      },
      async flushTableDurable() {
        durableFlushes += 1;
        return { success: true };
      },
      flushTableSync() {
        return { success: true };
      },
    },
    readHistory: () => rows,
    invalidate: () => { invalidated += 1; },
    onError: () => {},
    env: {
      EVEJS_PLAYER_BOTS_OPERATION_HISTORY_DAYS: "7",
      EVEJS_PLAYER_BOTS_OPERATION_HISTORY_MAX_RECORDS: "2",
    },
    now: () => Date.parse("2026-11-30T00:00:00.000Z"),
  });

  const result = await retention.prune();
  assert.equal(result.removed, 2);
  assert.deepEqual(Object.keys(rows).sort(), ["keep1", "keep2"]);
  assert.ok(durableFlushes >= 1);
  assert.ok(invalidated >= 1);
});
