"use strict";

// A full scheduler queue (AUTHORITY_OVERLOADED) used to drop a route's next
// step for good, leaving bots sitting at gates. Refused schedules are retried,
// routes without a next step are re-queued every few minutes, and the queue is
// bigger. Capsule pilots buy their next hull at the nearest market.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../integration/server/server/src/services");
const autonomyText = fs.readFileSync(path.join(ROOT, "playerbots/playerBotAutonomyRuntime.js"), "utf8");

function loadRetry() {
  const vm = require("node:vm");
  const start = autonomyText.indexOf("const overloadStats");
  const end = autonomyText.indexOf("const activeAutonomyChunks");
  assert.ok(start > 0 && end > start);
  const context = { setTimeout: (fn) => { fn(); return { unref() {} }; }, Math, Promise };
  vm.runInNewContext(`${autonomyText.slice(start, end)}\nthis.withOverloadRetry = withOverloadRetry; this.overloadStats = overloadStats;`, context);
  return context;
}

test("a schedule refused because the queue is full is retried, other errors are not", async () => {
  const { withOverloadRetry, overloadStats } = loadRetry();
  let calls = 0;
  const result = await withOverloadRetry(async () => {
    calls += 1;
    if (calls < 3) { const error = new Error("Authority queue is full (256)"); error.code = "AUTHORITY_OVERLOADED"; throw error; }
    return "scheduled";
  });
  assert.equal(result, "scheduled");
  assert.equal(calls, 3);
  assert.equal(overloadStats.recovered, 1);
  await assert.rejects(withOverloadRetry(async () => { throw new Error("bad job"); }), /bad job/);
  let tries = 0;
  await assert.rejects(withOverloadRetry(async () => { tries += 1; const error = new Error("full"); error.code = "AUTHORITY_OVERLOADED"; throw error; }, 3), /full/);
  assert.equal(tries, 3);
  assert.equal(overloadStats.gaveUp, 1);
});

test("route and cycle steps are scheduled through the retry, and routes are repaired on a timer", () => {
  assert.match(autonomyText, /return withOverloadRetry\(\(\) => durableScheduler\.schedule\(\{\s*jobID: `playerbots:navigation:/);
  assert.match(autonomyText, /return withOverloadRetry\(\(\) => durableScheduler\.schedule\(createIndustryCycleStepJob\(characterID, dueAtMs\)\)\);/);
  assert.match(autonomyText, /durableScheduler = scheduler;\s*startNavigationRepair\(\);/);
  assert.match(autonomyText, /const repaired = await ensurePendingNavigationTasks\(\);/);
  const scheduler = fs.readFileSync(path.join(ROOT, "scheduler/durableScheduler.js"), "utf8");
  assert.match(scheduler, /maxPending: options\.maxPending \|\| Math\.max\(64, Math\.min\(8192, Number\(process\.env\.EVEJS_SCHEDULER_MAX_PENDING\) \|\| 256\)\)/);
});

test("a capsule pilot buys at the nearest market selling the whole package, at any security", () => {
  const ops = fs.readFileSync(path.join(ROOT, "playerbots/playerBotOperationRuntime.js"), "utf8");
  const fn = ops.slice(ops.indexOf("function findCapsuleRecoveryStation"), ops.indexOf("function findUpgradeMarketStation"));
  assert.match(fn, /candidate\.complete && !candidate\.isJita/);
  assert.doesNotMatch(fn, /security/);
  assert.match(fn, /hops > CAPSULE_MARKET_MAX_JUMPS/);
  assert.match(ops, /const marketStationID = findCapsuleRecoveryStation\(bot, rung\) \|\| findUpgradeMarketStation\(bot, rung\);/);
});
