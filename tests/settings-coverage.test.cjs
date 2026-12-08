"use strict";

// Every number the server lets the operator change has a field on the
// Settings page, and every switch a toggle there.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const config = fs.readFileSync(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotConfigurationRuntime.js"), "utf8");
const page = fs.readFileSync(path.join(__dirname, "../addons/playerbots/dashboard/js/view-settings.js"), "utf8");

test("settings: every bounded setting has a field on the Settings page", () => {
  const block = config.slice(config.indexOf("const BOUNDS"), config.indexOf("});", config.indexOf("const BOUNDS")));
  const keys = [...block.matchAll(/^ {2}([a-zA-Z]+):/gm)].map((match) => match[1]);
  assert.ok(keys.length > 40, `${keys.length} settings`);
  const missing = keys.filter((key) => !page.includes(`"${key}"`));
  assert.deepEqual(missing, []);
});

test("settings: every switch has a toggle on the Settings page", () => {
  const block = config.slice(config.indexOf("const booleanSettings"), config.indexOf("]);", config.indexOf("const booleanSettings")));
  const keys = [...block.matchAll(/"([a-zA-Z]+)"/g)].map((match) => match[1]);
  const missing = keys.filter((key) => !page.includes(`checkHtml("${key}"`));
  assert.deepEqual(missing, []);
});

test("settings: the page is split into sections, and the brain's server settings live there", () => {
  for (const id of ["work", "population", "jobs", "freight", "corps", "brain", "advanced", "world", "danger"]) assert.ok(page.includes(`["${id}",`), id);
  assert.match(page, /renderBrainSettings\(\$\("settings-brain"\)\)/);
});
