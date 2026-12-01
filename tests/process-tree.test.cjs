"use strict";

// The dashboard's live process view: a tree of processes, threads and
// containers with a state, numbers and a reason, built without side effects.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = path.resolve(__dirname, "../integration/server/server/src/services/playerbots");

test("process view: every node has a state, a reason and numbers; the server holds the director and scheduler", async () => {
  const root = process.env.EVEJS_ROOT ? path.join(process.env.EVEJS_ROOT, "server/src/services/playerbots") : dir;
  const tree = require(path.join(root, "playerBotProcessTreeRuntime.js"));
  const result = await tree.build();
  assert.ok(Array.isArray(result.tree) && result.tree.length >= 3);
  const walk = (nodes, out = []) => { for (const n of nodes) { out.push(n); walk(n.children || [], out); } return out; };
  const all = walk(result.tree);
  for (const n of all) {
    assert.ok(["ok", "busy", "idle", "down"].includes(n.state), `${n.id} ${n.state}`);
    assert.equal(typeof n.why, "string");
    assert.ok(Array.isArray(n.metrics));
  }
  const ids = all.map((n) => n.id);
  for (const id of ["server", "director", "director-planner", "scheduler", "space", "compute", "brain"]) assert.ok(ids.includes(id), id);
});

test("process view: steps per minute count the last 60 s only", () => {
  const perf = require(path.join(dir, "playerBotPerfLogRuntime.js"));
  perf._testing.stepBuckets.clear();
  perf.noteStep("mine", "mining", 10);
  perf.noteStep("mine", "mining", 10);
  assert.equal(perf.stepsLastMinute(), 2);
  assert.equal(perf.stepsLastMinute(Date.now() + 120_000), 0);
});

test("dashboard: the Processes page is wired and refreshes on its own", () => {
  const app = fs.readFileSync(path.join(__dirname, "../addons/playerbots/dashboard/js/app.js"), "utf8");
  assert.match(app, /view: "processes", label: "Processes"/);
  const server = fs.readFileSync(path.join(__dirname, "../addons/playerbots/dashboard-server.js"), "utf8");
  assert.match(server, /"\/api\/processes"/);
  assert.match(server, /"\/api\/brain-settings"/);
});

test("arrival: simulated miners and belt/gate patrols appear at their site when a player comes", () => {
  const ops = fs.readFileSync(path.join(dir, "playerBotOperationRuntime.js"), "utf8");
  assert.match(ops, /if \(appearAtWorkSite\(bot, systemID, operation\.beltID\)\)/);
  assert.match(ops, /jumpSessionToSolarSystem\(getSpace\(\)\.getActorSession\(bot\), Number\(systemID\), \{ spawnStateOverride: spawnState, countsTowardJumpGoal: false \}\)/);
  const combat = fs.readFileSync(path.join(dir, "playerBotCombatRuntime.js"), "utf8");
  assert.match(combat, /operation\.appearOnArrival = true/);
  assert.match(combat, /appearAtWorkSite\(bot, operation\.targetSystemID, belt\.itemID\)/);
});
