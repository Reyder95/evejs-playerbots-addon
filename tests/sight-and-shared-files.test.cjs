"use strict";

// Data pilots (playerBotSightRuntime): a docked pilot never needs a session,
// a pilot in space near a player does, and data pilots step in coarse time.
// Shared EveJS files (integration/patches) are patched in place by both
// add-ons, so EveJS performance and Playerbots install over stock EveJS in
// either order and come out the same as the whole file the native package
// ships.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repo = path.resolve(__dirname, "..");
const sight = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotSightRuntime.js"));

function stubSight({ players = [], records = {}, lag = 0, neighbours = {} } = {}) {
  sight._testing.reset();
  const d = sight._testing.deps;
  d.sessions = () => ({ getSessions: () => players.map((systemID) => ({ solarsystemid2: systemID })) });
  d.capacity = () => ({ isPlayerBotSession: () => false });
  d.quiet = () => ({ _testing: { neighbours: (id) => neighbours[id] || [] } });
  d.characters = () => ({ peekCharacterRecord: (id) => records[id] || null });
  d.load = () => ({ eventLoopP95Ms: lag });
  d.settings = () => ({ directorLagLimitMs: 1000 });
}

test("docked pilots are data; pilots in space near a player are real", () => {
  stubSight({
    players: [30000142],
    neighbours: { 30000142: [30000144] },
    records: {
      1: { solarSystemID: 30000142, stationID: 60003760 }, // docked in the player's system
      2: { solarSystemID: 30000142 }, // in space in the player's system
      3: { solarSystemID: 30000144 }, // in space one jump away
      4: { solarSystemID: 30002187 }, // in space far away
    },
  });
  assert.equal(sight.needsSession(1), false);
  assert.equal(sight.needsSession(2), true);
  assert.equal(sight.needsSession(3), true);
  assert.equal(sight.needsSession(4), false);
  assert.equal(sight.isDockedPilot(1), true);
  // A pilot a player talks to in private is real for a while, wherever it is.
  sight.pin(1);
  assert.equal(sight.needsSession(1), true);
  assert.deepEqual(sight.pinnedIDs(), [1]);
});

test("data pilots step 1 min apart while the server keeps up, up to 10 min as it falls behind", () => {
  stubSight({ lag: 50 });
  assert.equal(sight.dataStepMs(), 60_000);
  stubSight({ lag: 1_500 });
  assert.equal(sight.dataStepMs(), 600_000);
  stubSight({ lag: 625 });
  assert.equal(sight.dataStepMs(), 330_000);
});

test("shared files: Playerbots and EveJS performance patch stock EveJS to the native package's file, in either order", (t) => {
  const performance = process.env.EVEJS_PERFORMANCE_DIR || path.resolve(repo, "..", "evejs-performance");
  if (!fs.existsSync(path.join(performance, "install.py"))) {
    t.skip("evejs-performance is not checked out next to this repository (set EVEJS_PERFORMANCE_DIR)");
    return;
  }
  const script = `
import json, sys, importlib.util
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(repo, "addons/playerbots"))})
import evejs_patch as ep
repo = Path(${JSON.stringify(repo)}); perf = Path(${JSON.stringify(performance)})
manifest = json.loads((repo / "integration/manifest.json").read_text())
perf_patches = {json.loads(p.read_text())["path"]: json.loads(p.read_text()) for p in (perf / "patches").glob("*.json")}
checked = 0
for relative, record in manifest["files"].items():
    if not (record.get("patch") or record.get("owner")):
        continue
    composed = (repo / "integration/server" / relative).read_bytes().decode()
    bots = json.loads((repo / "integration" / record["patch"]).read_text())["edits"] if record.get("patch") else []
    mine = perf_patches.get(relative, {"edits": []})["edits"]
    stock, _ = ep.remove_edits(composed, bots + mine)
    assert ep.sha256_text(stock) == record["baseSha256"], relative
    one = ep.apply_edits(ep.apply_edits(stock, bots)[0], mine)[0]
    two = ep.apply_edits(ep.apply_edits(stock, mine)[0], bots)[0]
    assert one == two == composed, relative
    # Removing one add-on leaves the other's edits.
    assert ep.remove_edits(one, mine)[0] == ep.apply_edits(stock, bots)[0], relative
    checked += 1
print(checked)
`;
  const result = spawnSync("python3", ["-c", script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Number(result.stdout.trim()) >= 3, result.stdout);
});

test("a ship lost in a fight with another pilot drops about half its stacks, the same way every time", () => {
  const sim = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotSimJobRuntime.js"));
  assert.equal(sim.dropCount(990001, 1), sim.dropCount(990001, 1));
  let dropped = 0;
  for (let itemID = 1_000_000; itemID < 1_000_400; itemID += 1) dropped += sim.dropCount(itemID, 1);
  assert.ok(dropped > 140 && dropped < 260, String(dropped));
  const stack = sim.dropCount(1_234_567, 1_000);
  assert.ok(stack > 300 && stack < 700, String(stack));
  assert.equal(sim.realLosses(), true);
});

// Autoscale: the working cap follows player lag and job lateness; pilots
// over the cap take turns, the longest at work first.
const planner = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotDirectorPlanner.js"));

function capAfter(snapshot, ticks = 6) {
  const p = planner.createPlanner({ random: () => 0 });
  for (let i = 0; i < ticks; i += 1) p.plan({ now: 1_000 + i * 5_000, tickSeconds: 5, idle: [], ...snapshot });
  return p.status().cap;
}

test("the working cap falls when players would feel lag or jobs start late, and grows when both are well inside", () => {
  const auto = { enabled: true, lagMs: 100, latenessMs: 60_000 };
  const base = { maxOnline: 25_000, capFloor: 200, working: 1_000, autoscale: auto };
  assert.equal(capAfter({ ...base, load: { eventLoopP95Ms: 70 }, latenessMs: 120_000 }), 900, "late jobs on a busy thread cut below what is working");
  assert.ok(capAfter({ ...base, maxOnline: 25_000, load: { eventLoopP95Ms: 30 }, latenessMs: 1_800_000 }) >= 1_000,
    "late jobs on an idle thread do not cut (the lateness is not load)");
  assert.equal(capAfter({ ...base, load: { eventLoopP95Ms: 300 }, latenessMs: 0 }), 900, "lag cuts too");
  assert.equal(capAfter({ ...base, load: { eventLoopP95Ms: 30 }, latenessMs: 1_000 }), 25_000, "both inside: no cut");
  assert.equal(capAfter({ ...base, autoscale: { ...auto, enabled: false }, load: { eventLoopP95Ms: 300 }, latenessMs: 120_000 }), 25_000,
    "off: the old lag-only cap (500 ms) does not move");
});

test("over the cap, the pilots longest at their jobs stop first and rest; pilots near players or working with them are kept", () => {
  const director = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotDirectorProcessRuntime.js"));
  const { pickCuts, resetCuts, isResting } = director._testing;
  resetCuts();
  const entries = Array.from({ length: 30 }, (_, i) => ({ characterID: i + 1, kind: i === 0 ? "fleet-duty" : "upgrade", source: "operation",
    work: { createdAt: new Date(1_700_000_000_000 + i * 60_000).toISOString() } }));
  const options = { cap: 20, humanControlled: new Set([2]), protectedIDs: new Set([3]), now: 1_800_000_000_000 };
  assert.deepEqual(pickCuts(entries, options), []);
  assert.deepEqual(pickCuts(entries, options), []);
  const cut = pickCuts(entries, options).map((row) => row.id);
  assert.deepEqual(cut, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  // Their stops are pending (they still show as working): nobody else is cut for them.
  assert.deepEqual(pickCuts(entries, options), []);
  assert.equal(isResting(4, options.now + 60_000), true);
  assert.equal(isResting(4, options.now + 31 * 60_000), false);
  resetCuts();
});

test("bots in a fleet with a player are real wherever they are, docked too", () => {
  stubSight({ players: [30000142], records: { 21: { solarSystemID: 30002187, stationID: 60000001 }, 22: { solarSystemID: 30002187, stationID: 60000001 } } });
  const d = sight._testing.deps;
  d.bots = () => ({ getBotByCharacterID: (id) => (id > 20 && id < 30 ? { characterID: id } : null) });
  d.fleets = () => ({ runtimeState: { fleets: new Map([
    [1, { members: new Map([[90000001, {}], [21, {}]]) }], // a player and a bot
    [2, { members: new Map([[22, {}], [23, {}]]) }], // bots only
  ]) } });
  assert.equal(sight.needsSession(21), true);
  assert.equal(sight.needsSession(22), false);
  assert.deepEqual(sight.pinnedIDs(), [21]);
  sight._testing.reset();
});

test("a late brain is marked offline until it answers on time again", () => {
  const bridge = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotBrainBridge.js"));
  bridge.noteLate({ characterName: "B" }, "mention");
  const status = bridge.status();
  assert.equal(status.lateOffline, true);
  assert.equal(status.online, false);
  assert.match(String(status.lastError), /late: no answer for B \(mention\)/);
  assert.equal(status.late >= 1, true);
});

test("half the roster works: pilots outside their play hours are called in, from the least-working corporations first", () => {
  const director = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotDirectorProcessRuntime.js"));
  const curve = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotOnlineCurveRuntime.js"));
  const d = director._testing.deps;
  const saved = { ...d };
  const savedCurve = { enabled: curve.enabled, inPlayHours: curve.inPlayHours };
  // 1,000 pilots in two corporations, 100 working (all corp A), none in hours.
  const bots = Array.from({ length: 1_000 }, (_, i) => ({ characterID: i + 1, specialty: "trade", corporationID: i < 500 ? 98000001 : 98000002 }));
  d.bots = () => ({ listBots: () => bots });
  d.director = () => ({ listActiveWorkEntries: () => bots.slice(0, 100).map((bot) => ({ characterID: bot.characterID, kind: "sell", source: "operation", work: {} })) });
  d.capacity = () => ({ getHumanControlledBotIDs: () => new Set() });
  curve.enabled = () => true;
  curve.inPlayHours = () => false;
  try {
    const snapshot = director._testing.buildSnapshot();
    assert.equal(snapshot._summary.calledIn, 400);
    assert.equal(snapshot.idle.length, 400);
    // Corp B (none working) is called in first.
    assert.ok(snapshot.idle.slice(0, 300).every((pilot) => pilot.corporationID === 98000002));
  } finally { Object.assign(d, saved); Object.assign(curve, savedCurve); }
});

test("the living floor is half the roster (never under 500), and the settings still override it", () => {
  const director = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotDirectorProcessRuntime.js"));
  const keys = ["EVEJS_PLAYER_BOTS_LIVING_SHARE", "EVEJS_PLAYER_BOTS_AUTOSCALE_FLOOR", "EVEJS_PLAYER_BOTS_MIN_WORKING"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    keys.forEach((key) => delete process.env[key]);
    assert.equal(director._testing.livingFloor(5_028), 2_514);
    assert.equal(director._testing.autoscale(5_028).floor, 2_514);
    assert.equal(director._testing.minWorking(5_028), 2_514);
    assert.equal(director._testing.minWorking(600), 500, "small rosters keep 500");
    process.env.EVEJS_PLAYER_BOTS_LIVING_SHARE = "0.7";
    assert.equal(director._testing.minWorking(5_000), 3_500);
    process.env.EVEJS_PLAYER_BOTS_AUTOSCALE_FLOOR = "1200";
    process.env.EVEJS_PLAYER_BOTS_MIN_WORKING = "900";
    assert.equal(director._testing.autoscale(5_000).floor, 1_200);
    assert.equal(director._testing.minWorking(5_000), 900);
    // The dashboard setting (Living floor, % of roster) wins over the share's env default.
    delete process.env.EVEJS_PLAYER_BOTS_AUTOSCALE_FLOOR;
    delete process.env.EVEJS_PLAYER_BOTS_MIN_WORKING;
    const savedConfig = director._testing.deps.config;
    director._testing.deps.config = () => ({ getSettings: () => ({ livingSharePercent: 80 }) });
    try {
      assert.equal(director._testing.minWorking(5_000), 4_000);
      assert.equal(director._testing.autoscale(5_000).floor, 4_000);
    } finally { director._testing.deps.config = savedConfig; }
  } finally {
    for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  }
});

test("pilots working on paper in space are not station guests; docked trades are", () => {
  const sightRuntime = require(path.join(repo, "integration/server/server/src/services/playerbots/playerBotSightRuntime.js"));
  const paper = [
    { kind: "mine", stage: "sim-mining", simTrip: { endsAt: 1 } },
    { kind: "combat", stage: "sim-patrol" },
    { kind: "agent-mission", stage: "site", simSite: { endsAt: 1 } },
    { kind: "gather", stage: "work" },
    { kind: "pi-collect", stage: "paper-collect" },
    { kind: "sovereignty", stage: "paper-scoring" },
  ];
  for (const operation of paper) assert.equal(sightRuntime.onPaperInSpace(operation), true, JSON.stringify(operation));
  for (const operation of [{ kind: "sell", stage: "sell" }, { kind: "industry-chain", stage: "build" }, { kind: "mine", stage: "unload" }, null]) {
    assert.equal(sightRuntime.onPaperInSpace(operation), false, JSON.stringify(operation));
  }
});

test("sight: an explorer scanning or walking a chain on paper counts as in space", () => {
  assert.equal(sight.onPaperInSpace({ kind: "explore", stage: "scan" }), true);
  assert.equal(sight.onPaperInSpace({ kind: "explore", stage: "jump" }), true);
  assert.equal(sight.onPaperInSpace({ kind: "explore", stage: "to-site" }), false);
});
