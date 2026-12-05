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

test("shared files: Playerbots and EveJS performance patch stock EveJS to the native package's file, in either order", () => {
  const performance = path.resolve(repo, "..", "evejs-performance");
  if (!fs.existsSync(path.join(performance, "install.py"))) return; // checked out without its sibling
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
    mine = perf_patches[relative]["edits"]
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
