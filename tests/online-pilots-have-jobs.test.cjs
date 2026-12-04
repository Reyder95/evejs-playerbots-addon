"use strict";
// Online pilots are not left idle: near a player they are retried fast and
// past the working cap, and a pilot with no job in its corporation's
// priorities takes a job of last resort.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const dir = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const { createPlanner } = require(path.join(dir, "playerBotDirectorPlanner.js"));

const idleBots = (count, near) => Array.from({ length: count }, (_, index) => ({ id: 1000 + index, specialty: "mining", corporationID: 1, ...(near ? { near: true } : {}) }));
const snapshot = (idle, extra = {}, now = 1_000_000) => ({ now, tickSeconds: 5, idle, working: 0, maxOnline: 1000, load: { eventLoopP95Ms: 0 }, rosterBySpecialty: { mining: idle.length }, workingBySpecialty: {}, ...extra });

test("a pilot near a player is retried within 90 seconds however often it failed", () => {
  const planner = createPlanner({ random: () => 0.5 });
  const far = createPlanner({ random: () => 0.5 });
  let now = 1_000_000;
  for (let round = 0; round < 6; round += 1) {
    for (const [p, near] of [[planner, true], [far, false]]) {
      const ids = p.plan(snapshot(idleBots(1, near), {}, now));
      if (ids.length) p.report([{ id: ids[0], outcome: "nothing" }], now);
    }
    now += 95_000;
  }
  assert.equal(planner.plan(snapshot(idleBots(1, true), {}, now)).length, 1, "near: due again");
  assert.equal(far.plan(snapshot(idleBots(1, false), {}, now)).length, 0, "out of sight: still backing off");
});

test("a backed-off pilot is tried soon after a player arrives", () => {
  const planner = createPlanner({ random: () => 0.5 });
  let now = 1_000_000;
  for (let round = 0; round < 5; round += 1) {
    const ids = planner.plan(snapshot(idleBots(1, false), {}, now));
    if (ids.length) planner.report([{ id: ids[0], outcome: "nothing" }], now);
    now += 40 * 60_000;
  }
  now -= 40 * 60_000 - 1_000; // one second after the last failure: 24 minutes of backoff left
  assert.equal(planner.plan(snapshot(idleBots(1, false), {}, now)).length, 0);
  assert.equal(planner.plan(snapshot(idleBots(1, true), {}, now)).length, 0, "the wait shrinks, it does not vanish");
  assert.equal(planner.plan(snapshot(idleBots(1, true), {}, now + 91_000)).length, 1);
});

test("pilots near a player are tried even when the working cap is full", () => {
  const full = (idle) => snapshot(idle, { working: 5000, maxOnline: 200 });
  assert.equal(createPlanner({ random: () => 0.5 }).plan(full(idleBots(30, false))).length, 0);
  const chosen = createPlanner({ random: () => 0.5 }).plan(full(idleBots(30, true)));
  assert.equal(chosen.length, 10, "bounded a tick");
});

const root = process.env.EVEJS_ROOT;
const directorFile = root && path.join(root, "server/src/services/playerbots/playerBotDirectorRuntime.js");
test("a pilot with no job takes a job of last resort", { skip: !(directorFile && fs.existsSync(directorFile)) }, () => {
  const source = fs.readFileSync(directorFile, "utf8");
  assert.match(source, /chooseFallbackAssignment\(bot, operationRuntime\);\s+if \(!assignment && options\.fallback === true && !humanControlled && !hasReviewCycleLock\) \{\s+assignment = chooseLastResortAssignment/);
  assert.match(source, /if \(fits\("mining"\)\) return \{ kind: "mine", lastResort: true \}/);
  assert.match(source, /getPlan\(bot, readSharedCharacterRecord\(bot\.characterID\), operations, null, \{ anyJob: true \}\)/);
  assert.match(source, /playerBotGmOutfitRuntime"\)\.plan\(bot, \{ lastResort: true \}\)/);
});
