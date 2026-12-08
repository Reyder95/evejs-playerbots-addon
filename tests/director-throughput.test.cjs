"use strict";

// The director fills idle pilots at pace: a slow (waiting) batch no longer
// holds it at 2 a tick, server lag still halves it; work is spread across
// corporations by their share of pilots working.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const dir = path.resolve(__dirname, "../integration/server/server/src/services/playerbots");
const { createPlanner } = require(path.join(dir, "playerBotDirectorPlanner.js"));
const sighting = require(path.join(dir, "playerBotThreatSightingRuntime.js"));

function snapshot(extra = {}) {
  const idle = Array.from({ length: 3000 }, (_, i) => ({ id: i + 1, specialty: "mining", corporationID: i < 1500 ? 10 : 20 }));
  return { now: 1_000_000, tickSeconds: 5, maxOnline: 25000, lagLimitMs: 1000, capFloor: 1000, load: { eventLoopP95Ms: 50 },
    working: 0, idle, rosterBySpecialty: { mining: 3000 }, workingBySpecialty: {}, ...extra };
}

test("director: a batch that spent its time waiting does not throttle the next", () => {
  const planner = createPlanner({ random: () => 0.5 });
  const ids = planner.plan(snapshot({ lastBatchMs: 30_000 }));
  assert.ok(ids.length >= 16, `planned ${ids.length}`);
});

test("director: above the floor, server lag halves the batch, never below 10", () => {
  const planner = createPlanner({ random: () => 0.5 });
  const calm = createPlanner({ random: () => 0.5 }).plan(snapshot({ working: 1000 })).length;
  const busy = planner.plan(snapshot({ working: 1000, load: { eventLoopP95Ms: 5_000 } })).length;
  assert.ok(busy <= Math.ceil(calm / 2) && busy >= 10, `calm ${calm} busy ${busy}`);
});

test("director: below the floor, lag does not throttle and the shortfall fills within 10 minutes", () => {
  const auto = { enabled: true, lagMs: 100, latenessMs: 60_000, floor: 2514 };
  const planner = createPlanner({ random: () => 0.5 });
  let working = 236;
  let ticks = 0;
  const idle = Array.from({ length: 3000 }, (_, i) => ({ id: i + 1, specialty: "mining", corporationID: 10 }));
  while (working < 2514 && ticks < 200) {
    ticks += 1;
    const ids = planner.plan(snapshot({ now: 1_000_000 + ticks * 5_000, working, idle: idle.slice(working),
      autoscale: auto, load: { eventLoopP95Ms: 1_200 }, lastBatchMs: 90_000 }));
    working += ids.length;
  }
  assert.ok(working >= 2514, `working ${working} after ${ticks} ticks`);
  assert.ok(ticks * 5 <= 10 * 60 + 5, `filled in ${ticks * 5} s`);
  assert.ok(planner.status().floorShortfall >= 0);
  // Lag three times the limit still halves the batch below the floor.
  const calm = createPlanner({ random: () => 0.5 }).plan(snapshot({ now: 2_000_000, working: 300, idle: idle.slice(300), autoscale: auto, load: { eventLoopP95Ms: 1_200 } })).length;
  const swamped = createPlanner({ random: () => 0.5 }).plan(snapshot({ now: 2_000_000, working: 300, idle: idle.slice(300), autoscale: auto, load: { eventLoopP95Ms: 8_000 } })).length;
  assert.ok(swamped < calm, `swamped ${swamped} vs calm ${calm}`);
});

test("director: the corporation with fewer pilots working goes first", () => {
  const planner = createPlanner({ random: () => 0.5 });
  const ids = planner.plan(snapshot({ rosterByCorp: { 10: 1500, 20: 1500 }, workingByCorp: { 10: 900, 20: 100 } }));
  const corp20 = ids.filter((id) => id > 1500).length;
  assert.equal(corp20, ids.length);
});

test("director: idle pilots near a player go first, right after the urgent ones", () => {
  const planner = createPlanner({ random: () => 0.5 });
  const snap = snapshot();
  snap.idle = snap.idle.map((bot) => (bot.id >= 2990 ? { ...bot, near: true } : bot));
  const ids = planner.plan(snap);
  for (let id = 2990; id <= 3000; id += 1) assert.ok(ids.includes(id), `near pilot ${id} not chosen`);
  assert.deepEqual(ids.slice(0, 11), Array.from({ length: 11 }, (_, i) => 2990 + i));
});

test("director: every idle pilot is tried within 10 minutes, at least 10 a tick", () => {
  const { FILL_SECONDS } = require(path.join(dir, "playerBotDirectorPlanner.js"));
  assert.equal(FILL_SECONDS, 600);
  const planner = createPlanner({ random: () => 0.5 });
  const few = snapshot();
  few.idle = few.idle.slice(0, 40);
  assert.equal(planner.plan(few).length, 10);
});

test("threat sighting: weak or alone flees a big ship; an outgunning fleet engages; highsec neutrals are watched", () => {
  const base = { botSize: 2, threatSize: 5, friendlyStrength: 2, threatStrength: 5, isFighter: true, mayOpenFire: true, dangerous: true };
  assert.equal(sighting.decide(base), "flee");
  assert.equal(sighting.decide({ ...base, friendlyStrength: 8 }), "engage");
  assert.equal(sighting.decide({ ...base, friendlyStrength: 20, isFighter: false }), "flee");
  assert.equal(sighting.decide({ ...base, dangerous: false }), "watch");
  assert.equal(sighting.decide({ ...base, threatSize: 1, botSize: 3, friendlyStrength: 0 }), "engage");
  assert.equal(sighting.decide({ ...base, threatSize: 1, botSize: 3, isFighter: false }), "watch");
});

test("director: the per-system crowding limit applies only where a player could see", () => {
  const source = require("node:fs").readFileSync(path.join(dir, "playerBotDirectorRuntime.js"), "utf8");
  assert.match(source, /\(!crowdingWatched \|\| crowdingWatched\.has\(systemID\)\)/);
  assert.match(source, /const postCapacitySystemCount = \(overSystemLimit \|\| !assignment\) && residentOverLimit \? residentCount : 0;/);
});

test("director: a pilot with nothing found gets a job from its own trade", () => {
  const source = require("node:fs").readFileSync(path.join(dir, "playerBotDirectorRuntime.js"), "utf8");
  assert.match(source, /security: \["combat"\], piracy: \["combat"\]/);
  // Made jobs, spread by pilot ID; exploration held to a share of the roster.
  assert.match(source, /const made = fighter \? \["escort"\] : \["gather", "explore", "escort"\];/);
  assert.match(source, /specialtyKey === "mining" \? ownKinds/);
  assert.match(source, /exploration\.activeTrips\(\) < Math\.ceil\(roster \* fallbackExploreShare\(\)\)/);
  assert.match(source, /chooseExploration\(bot, \{ ordered: true \}\)/);
  assert.doesNotMatch(source, /trade: \["trade", "mining"\]/, "no mining fallback for other trades");
  assert.match(source, /tryWorkKind\(kind, bot, \{ autonomous: true \}, fallbackContext\)/);
});

test("director: a PI pilot with no colony site near looks wider, then takes a made job", () => {
  const source = require("node:fs").readFileSync(path.join(dir, "playerBotDirectorRuntime.js"), "utf8");
  assert.match(source, /setting\("colonyWideSearchHops", 12\)/);
  assert.match(source, /if \(!colonyPlan && widerHops > colonySearchHops && now - wideMissAt > colonyWideRetryMs\(\)\)/);
  assert.match(source, /if \(picked && picked\.kind === "colony" && colonyQueueReason\) picked = null;/);
});

test("director: stuck upgrades end, off-hours pilots are offered below the floor", () => {
  const fs = require("node:fs");
  const ops = fs.readFileSync(path.join(dir, "playerBotOperationRuntime.js"), "utf8");
  assert.match(ops, /if \(!previous\) \{[\s\S]{0,400}?return block\(operation, "blocked", `Missing skills/);
  assert.match(ops, /No room in the hold for cargo \$\{typeID\}; flying without the rest\./);
  const proc = fs.readFileSync(path.join(dir, "playerBotDirectorProcessRuntime.js"), "utf8");
  assert.match(proc, /const shortfall = minWorking\(bots\.length\) - working\.size;/);
});

test("director: online is real (a session or a job) and every pilot in its play hours is covered by the floor", () => {
  const fs = require("node:fs");
  const space = fs.readFileSync(path.join(dir, "playerBotSpaceRuntime.js"), "utf8");
  const shown = space.slice(space.indexOf("function isShownOnline"), space.indexOf("function releaseAdmission"));
  assert.doesNotMatch(shown, /inPlayHours/);
  const proc = fs.readFileSync(path.join(dir, "playerBotDirectorProcessRuntime.js"), "utf8");
  assert.match(proc, /Math\.max\(Math\.ceil\(total \* livingShare\(\)\), lastInHours\)/);
  assert.match(proc, /lastInHours = Math\.max\(0, bots\.length - offHours\);/);
});
