"use strict";

// The catalog remembers a fit for every hull a pilot owns, so a ship kept in
// the hangar is still recognised when a job boards it again, and dropping one
// hull's fit leaves the others alone.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const catalog = require("../integration/server/server/src/services/playerbots/playerBotFitCatalogRuntime");

let stored = {};
catalog._testing.deps.repo = () => ({ ensureTable() {}, read: () => ({ success: true, data: stored }), write: (t, k, v) => { stored = JSON.parse(JSON.stringify(v)); return { success: true }; } });
const bot = { characterID: 42 };
const rung = (hullTypeID, tier) => ({ catalogIndex: hullTypeID, hullTypeID, maxSiteDifficulty: tier });

test("every owned hull keeps its fit; the newest is the main one", () => {
  catalog._testing.reset();
  stored = {};
  catalog.remember(bot, "security", rung(645, 5)); // battleship
  catalog.remember(bot, "security", rung(587, 1)); // frigate bought for a gate camp
  assert.equal(catalog.assignment(bot, 645).hullTypeID, 645, "the battleship is still known");
  assert.equal(catalog.assignment(bot, 587).hullTypeID, 587);
  assert.equal(catalog.assignment(bot, 1).hullTypeID, 587, "an unknown hull falls back to the main fit");
  assert.ok(stored["42"].hulls["645"] && stored["42"].hulls["587"]);
});

test("forgetting one hull keeps the rest; forgetting all clears the pilot", () => {
  catalog.forget(bot, 587);
  assert.equal(catalog.assignment(bot, 587).hullTypeID, 645, "main falls back to the remaining hull");
  assert.equal(stored["42"].hullTypeID, 645);
  catalog.forget(bot);
  assert.equal(catalog.assignment(bot, 645), null);
});

test("at most six hulls are remembered", () => {
  catalog._testing.reset();
  stored = {};
  for (let hull = 1; hull <= 8; hull += 1) catalog.remember(bot, "security", rung(hull, 1));
  assert.equal(Object.keys(stored["42"].hulls).length, 6);
  assert.equal(stored["42"].hullTypeID, 8);
  assert.equal(stored["42"].hulls["1"], undefined);
});
