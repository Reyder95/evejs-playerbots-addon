"use strict";
// The player override stops all bot work and resumes it.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const root = process.env.EVEJS_ROOT;
const dir = root && path.join(root, "server/src/services/playerbots");
const ready = Boolean(dir && fs.existsSync(path.join(dir, "playerBotOverrideRuntime.js")));

test("the switch is kept across restarts", { skip: !ready }, () => {
  const override = require(path.join(dir, "playerBotOverrideRuntime.js"));
  let stored = null;
  const repo = { read: () => (stored ? { success: true, data: stored } : { success: false }), write: (table, key, value) => { stored = value; } };
  override._testing.setRepo(repo);
  assert.equal(override.isOn(), false);
  assert.equal(override.set(true).on, true);
  override._testing.setRepo(repo); // a restart
  assert.equal(override.isOn(), true);
  assert.match(override.set(false).message, /going back to work/);
  assert.equal(override.isOn(), false);
});

test("the director, operations, travel and industry all wait on it; the dashboard has the button", { skip: !ready }, () => {
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  assert.match(read("playerBotDirectorRuntime.js"), /playerBotOverrideRuntime"\)\.isOn\(\)\) return true;/);
  assert.match(read("playerBotOperationRuntime.js"), /async function advanceOperation\(characterID\) \{[\s\S]{0,260}playerBotOverrideRuntime"\)\.holdMs\(id\)/);
  const autonomy = read("playerBotAutonomyRuntime.js");
  assert.match(autonomy, /isSeeding\(\) \|\| require\("\.\/playerBotOverrideRuntime"\)\.isOn\(\)/);
  assert.match(autonomy, /scheduleIndustryCycleStep\(characterID, Date\.now\(\) \+ 30_000\);\s+return \{ processed: false, reason: "player-override" \}/);
  assert.match(read("playerBotAddonApiRuntime.js"), /Object\.hasOwn\(body, "playerOverride"\)/);
  const dash = path.join(__dirname, "../addons/playerbots/dashboard");
  assert.match(fs.readFileSync(path.join(dash, "index.html"), "utf8"), /id="override"/);
  assert.match(fs.readFileSync(path.join(dash, "js/app.js"), "utf8"), /playerOverride: turnOn/);
});
