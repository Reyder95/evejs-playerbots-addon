"use strict";

// Coordinator, Stage 0 (Luna's decisions, 2026-12-08): projects are stored
// in one gameStore row with clocks that pause during the settle hour and
// across restarts; a separate process gets a 60-second aggregate snapshot
// (full first, then only what changed, under 200 KB) and admits queued
// projects under the caps. Off unless EVEJS_PLAYER_BOTS_COORDINATOR=1.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const store = require(path.join(root, "playerBotProjectStore.js"));
const planner = require(path.join(root, "playerBotCoordinatorPlanner.js"));
const coordinator = require(path.join(root, "playerBotCoordinatorProcessRuntime.js"));

function freshStore({ stored = null, bootedAt = Date.now() } = {}) {
  let row = stored ? JSON.parse(JSON.stringify(stored)) : null;
  const writes = [];
  store._testing.deps.repo = () => ({
    ensureTable() {},
    read: () => (row ? { success: true, data: JSON.parse(JSON.stringify(row)) } : { success: false }),
    write: (_table, _row, value) => { row = JSON.parse(JSON.stringify(value)); writes.push(row); },
  });
  store._testing.deps.feature = () => ({ note() {} });
  store._testing.reset({ bootedAt });
  return { writes, row: () => row };
}

const supply = (extra = {}) => ({ title: "Fill the Caracal order", template: "supply-chain", level: "corporation", ownerCorporationID: 98000001,
  visibility: "public", source: "rules", deadlineHours: 48, budgetIsk: 100_000_000,
  steps: [{ type: "buy", title: "Source tritanium" }, { type: "build", title: "Build" }, { type: "haul", title: "Deliver" }], ...extra });

// ------------------------------------------------------------- store

test("a project is stored with its steps and saved at once; parts that fit no step type are rejected", () => {
  const { writes } = freshStore();
  const made = store.createProject(supply());
  assert.equal(made.success, true);
  assert.equal(made.project.status, "queued");
  assert.equal(made.project.steps.length, 3);
  assert.deepEqual(made.project.steps.map((step) => step.status), ["pending", "pending", "pending"]);
  assert.equal(writes.length, 1, "a new project is a milestone: saved at once");
  const bad = store.createProject(supply({ steps: [{ type: "buy" }, { type: "teleport", title: "Teleport the ore" }] }));
  assert.equal(bad.success, false);
  assert.match(bad.message, /No step type for: Teleport the ore/);
  assert.equal(store.createProject(supply({ level: "galaxy" })).success, false);
  assert.equal(store.createProject(supply({ ownerCorporationID: 0 })).success, false);
  assert.equal(store.createProject(supply({ steps: [] })).success, false);
});

test("Luna's projects start at once; others wait for the coordinator", () => {
  freshStore();
  assert.equal(store.createProject(supply({ source: "luna" })).project.status, "active");
  assert.equal(store.createProject(supply()).project.status, "queued");
});

test("project clocks stand still during the settle hour and count a frozen gap as two minutes at most", () => {
  const boot = 1_000_000_000;
  freshStore({ bootedAt: boot });
  const hour = store._testing.SETTLE_MS;
  assert.equal(store.tick(boot + 30 * 60_000), 0);
  assert.equal(store.settling(boot + 30 * 60_000), true);
  assert.equal(store.tick(boot + hour + 1_000), 0, "the first tick after settling only starts the clock");
  assert.equal(store.tick(boot + hour + 61_000), 60_000);
  assert.equal(store.tick(boot + hour + 61_000 + 30 * 60_000), 60_000 + store._testing.MAX_TICK_GAP_MS);
});

test("after a restart, steps in flight are pending again with their retries, and the clock carries on where it stopped", () => {
  const stored = { seq: 1, clock: { activeMs: 5_000_000 },
    projects: { P1: { id: "P1", title: "x", template: "supply-chain", level: "corporation", ownerCorporationID: 7, visibility: "private", source: "rules",
      status: "active", priority: 50, stepIDs: ["P1.1", "P1.2"], history: [], deadlineClock: 4_000_000 } },
    steps: { "P1.1": { id: "P1.1", projectID: "P1", status: "in-flight", retries: 2, characterID: 140000001, params: {} },
      "P1.2": { id: "P1.2", projectID: "P1", status: "pending", retries: 0, characterID: 0, params: {} } } };
  freshStore({ stored });
  const [project] = store.list();
  assert.equal(project.steps[0].status, "pending");
  assert.equal(project.steps[0].retries, 2);
  assert.equal(project.steps[0].characterID, 0);
  assert.equal(store.clock(), 5_000_000);
  assert.equal(project.overdue, true);
  const [summary] = store.summaries();
  assert.deepEqual({ ...summary }, { id: "P1", level: "corporation", ownerCorporationID: 7, allianceID: undefined, fleetID: undefined, visibility: "private",
    source: "rules", status: "active", priority: 50, steps: 2, stepsInFlight: 0 });
});

test("finished projects are kept to the most recent 200", () => {
  freshStore();
  for (let i = 0; i < 205; i += 1) {
    const { project } = store.createProject(supply({ title: `p${i}` }));
    store.setStatus(project.id, "done", "test");
  }
  assert.equal(store.list().length, 200);
  assert.equal(store.status().steps, 600);
});

// ------------------------------------------------------------- caps

const row = (id, extra = {}) => ({ id, level: "corporation", ownerCorporationID: 1, visibility: "public", source: "rules", status: "queued", priority: 50, steps: 3, stepsInFlight: 0, ...extra });

test("caps: a corporation runs 2 public and 3 private projects; the rest wait", () => {
  const projects = [row("P1"), row("P2"), row("P3"), row("P4", { visibility: "private" }), row("P5", { visibility: "private" }),
    row("P6", { visibility: "private" }), row("P7", { visibility: "private" }), row("P8", { ownerCorporationID: 2 })];
  const out = planner.admit(projects);
  assert.deepEqual(out.admit, ["P1", "P2", "P4", "P5", "P6", "P8"]);
  assert.equal(out.waiting.P3, "corporation public cap");
  assert.equal(out.waiting.P7, "corporation private cap");
});

test("caps: alliances 2 public and 1 private; fleets 1; already-running projects count", () => {
  const alliance = (id, extra) => row(id, { level: "alliance", allianceID: 9, ownerCorporationID: 0, ...extra });
  const out = planner.admit([alliance("A1", { status: "active" }), alliance("A2"), alliance("A3"), alliance("A4", { visibility: "private" }), alliance("A5", { visibility: "private" }),
    row("F1", { level: "fleet", fleetID: 5 }), row("F2", { level: "fleet", fleetID: 5, visibility: "private" })]);
  assert.deepEqual(out.admit, ["A2", "A4", "F1"]);
  assert.ok(out.waiting.A3 && out.waiting.A5 && out.waiting.F2);
});

test("caps: Luna's projects never count and always start; server-wide 300 projects, higher priority first", () => {
  const many = Array.from({ length: 299 }, (_, i) => row(`R${i}`, { ownerCorporationID: 1000 + i, status: "active", stepsInFlight: 5 }));
  const out = planner.admit([...many, row("Low", { ownerCorporationID: 5, priority: 10 }), row("High", { ownerCorporationID: 6, priority: 90 }),
    row("Mine", { source: "luna", ownerCorporationID: 1000 })]);
  assert.deepEqual(out.admit, ["Mine", "High"]);
  assert.equal(out.waiting.Low, "server-wide project cap");
  assert.equal(out.room.projects, 0);
  assert.equal(out.room.steps, 1_500 - 299 * 5);
});

test("the planner follows a full snapshot and then deltas", () => {
  const p = planner.createPlanner();
  p.apply({ full: true, world: { now: 1, corps: { 1: { walletM: 5 }, 2: { walletM: 7 } }, projects: [row("P1")] } }, 123);
  p.apply({ full: false, set: { "corps.1": { walletM: 6 }, projects: [row("P1"), row("P2")] }, remove: ["corps.2"] }, 40);
  assert.deepEqual(JSON.parse(JSON.stringify(p.world().corps)), { 1: { walletM: 6 } });
  assert.deepEqual(p.plan().admit, ["P1", "P2"]);
  assert.equal(p.status().snapshots, 1);
  assert.equal(p.status().deltas, 1);
});

// ------------------------------------------------------------- snapshot

function stubWorld({ corps = 40 } = {}) {
  const rosterByCorp = {};
  const workingByCorp = {};
  const jobsByCorp = {};
  const workingJobsByCorp = {};
  for (let i = 1; i <= corps; i += 1) {
    rosterByCorp[98000000 + i] = 625;
    workingByCorp[98000000 + i] = 560;
    jobsByCorp[98000000 + i] = { mining: 200, security: 120, piracy: 40, trade: 80, industry: 90, planetary: 60, sovereignty: 35 };
    workingJobsByCorp[98000000 + i] = { mining: 190, security: 100 };
  }
  const d = coordinator._testing.deps;
  let balance = 1_234_567_890;
  Object.assign(d, {
    directorProcess: () => ({ aggregates: () => ({ rosterByCorp, workingByCorp, jobsByCorp, workingJobsByCorp }) }),
    corporations: () => ({ getCorporationRecord: (id) => ({ allianceID: id % 2 ? 99000001 : 0 }) }),
    corpWallet: () => ({ getCorporationWalletBalance: () => balance }),
    sovereignty: () => ({ listAllSovereigntySystemStates: () => Array.from({ length: 3_000 }, (_, i) => ({ solarSystemID: 30000000 + i, allianceID: i < 154 ? 99000001 : 0 })) }),
    wars: () => ({ listAllWars: () => [{ declaredByID: 1, againstID: 2, timeStarted: String((BigInt(Date.now() - 60_000) + 11_644_473_600_000n) * 10_000n), timeFinished: null },
      { declaredByID: 3, againstID: 4, timeStarted: "1", timeFinished: "2" }] }),
    story: () => ({ recent: () => [{ id: 7, kind: "war", importance: 2, corporationIDs: [1], systemID: 30000142, text: "x".repeat(400) }] }),
    quiet: () => ({ playerSystems: () => new Set([30000142, 30000144]) }),
    store: () => ({ summaries: () => [row("P1")] }),
  });
  return { setBalance: (value) => { balance = value; } };
}

test("the world snapshot is aggregates only and stays far under 200 KB at 25,000 bots", () => {
  stubWorld({ corps: 40 });
  const world = coordinator._testing.buildWorld(Date.now());
  const corp = world.corps["98000001"];
  assert.deepEqual({ ...corp, jobs: { ...corp.jobs }, workingJobs: { ...corp.workingJobs } }, { allianceID: 99000001, walletM: 1235, roster: 625, working: 560, idle: 65,
    jobs: { mining: 200, security: 120, piracy: 40, trade: 80, industry: 90, planetary: 60, sovereignty: 35 }, workingJobs: { mining: 190, security: 100 } });
  assert.equal(world.systemsHeld[99000001], 154);
  assert.deepEqual(world.wars.map((war) => [...war]), [[1, 2]], "ended wars are left out");
  assert.equal(world.news[0].text.length, 120);
  assert.deepEqual([...world.playerAreas], [30000142, 30000144]);
  const bytes = JSON.stringify(world).length;
  assert.ok(bytes < coordinator._testing.MAX_BYTES / 4, `${bytes} bytes`);
});

test("after the first full snapshot only what changed is sent", () => {
  const { setBalance } = stubWorld({ corps: 3 });
  const first = coordinator._testing.buildWorld(1);
  setBalance(1_234_600_000); // same million: no change
  const same = coordinator._testing.diff(first, coordinator._testing.buildWorld(1));
  assert.deepEqual(Object.keys(same.set).filter((key) => key !== "now"), []);
  setBalance(2_000_000_000);
  const changed = coordinator._testing.diff(first, coordinator._testing.buildWorld(2));
  assert.deepEqual(Object.keys(changed.set).sort(), ["corps.98000001", "corps.98000002", "corps.98000003", "now"]);
  assert.deepEqual(changed.remove, []);
});

test("the coordinator is off unless EVEJS_PLAYER_BOTS_COORDINATOR=1, and a plan admits projects into the store", () => {
  delete process.env.EVEJS_PLAYER_BOTS_COORDINATOR;
  assert.equal(coordinator.enabled(), false);
  process.env.EVEJS_PLAYER_BOTS_COORDINATOR = "1";
  try { assert.equal(coordinator.enabled(), true); } finally { delete process.env.EVEJS_PLAYER_BOTS_COORDINATOR; }
  const started = [];
  coordinator._testing.deps.store = () => ({ setStatus: (id, status) => { started.push([id, status]); return { success: true }; } });
  coordinator._testing.onMessage({ type: "plan", admit: ["P3", "P9"], waiting: { P4: "corporation public cap" }, room: { projects: 298, steps: 1500 } });
  assert.deepEqual(started, [["P3", "active"], ["P9", "active"]]);
  assert.equal(coordinator._testing.state.last.waiting, 1);
});

test("the coordinator process loads no game modules; the director shares its counts instead of a second roster walk", () => {
  const worker = fs.readFileSync(path.join(root, "playerBotCoordinator.worker.js"), "utf8");
  const plannerSource = fs.readFileSync(path.join(root, "playerBotCoordinatorPlanner.js"), "utf8");
  assert.deepEqual(worker.match(/require\("[^"]+"\)/g), ['require("./playerBotCoordinatorPlanner")']);
  assert.equal(/require\(/.test(plannerSource), false);
  const director = fs.readFileSync(path.join(root, "playerBotDirectorProcessRuntime.js"), "utf8");
  assert.match(director, /lastAggregates = \{ at: now, rosterByCorp, workingByCorp, jobsByCorp, workingJobsByCorp \}/);
  const loop = fs.readFileSync(path.join(root, "playerBotReactionLoop.js"), "utf8");
  assert.match(loop, /playerBotCoordinatorProcessRuntime"\)\.start\(\)/);
  assert.match(loop, /playerBotCoordinatorProcessRuntime"\)\.stop\?\.\(\)/);
});

test("the dashboard has a Projects page behind /api/projects", () => {
  const dash = path.join(__dirname, "../addons/playerbots");
  assert.match(fs.readFileSync(path.join(dash, "dashboard-server.js"), "utf8"), /url\.pathname === "\/api\/projects"[\s\S]{0,300}\/v1\/dashboard\/projects/);
  const app = fs.readFileSync(path.join(dash, "dashboard/js/app.js"), "utf8");
  assert.match(app, /\{ view: "projects", label: "Projects"/);
  const view = fs.readFileSync(path.join(dash, "dashboard/js/view-projects.js"), "utf8");
  assert.match(view, /For the love of the Emperor/);
  assert.match(view, /verdict\(/);
});
