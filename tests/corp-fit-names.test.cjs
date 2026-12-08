"use strict";

// Corporation fits: names the brain copies with the group in brackets
// ("Porpoise (Industrial Command Ship)") are the plain types; names that are
// not in the game data stay unknown.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const doctrine = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotCorpDoctrineRuntime.js"));

const TYPES = {
  Porpoise: { typeID: 42244, categoryID: 6 },
  "Medium Asteroid Ore Compressor I": { typeID: 62622, categoryID: 7 },
  "Mining Foreman Burst I": { typeID: 42528, categoryID: 7 },
  "Hobgoblin II": { typeID: 2456, categoryID: 18 },
};

test("a name with the group in brackets resolves to the plain type and is stored plain; an invented one stays unknown", () => {
  const d = doctrine._testing.deps;
  const saved = d.registry;
  d.registry = () => ({
    resolveItemByName: (name) => (TYPES[name] ? { success: true, match: TYPES[name] } : { success: false }),
    listExactItemMatchesByName: (name) => (TYPES[name] ? [TYPES[name]] : []),
    resolveItemByTypeID: () => null,
  });
  doctrine._testing.reset();
  const rung = doctrine._testing.clean({
    hull: "Porpoise (Industrial Command Ship)",
    modules: ["Mining Foreman Burst I (Command Burst)", "Medium Asteroid Ore Compressor I", "Medium Moon Ore Compressor I"],
    drones: ["Hobgoblin II (Combat Drone)"],
  }, "brain");
  assert.equal(rung.hull, "Porpoise");
  assert.deepEqual(rung.modules, ["Mining Foreman Burst I", "Medium Asteroid Ore Compressor I", "Medium Moon Ore Compressor I"]);
  assert.deepEqual(rung.drones, ["Hobgoblin II"]);
  assert.deepEqual(doctrine._testing.check(rung).unknown, ["Medium Moon Ore Compressor I"]);
  // A suggestion stored before the fix is checked again when accepted.
  assert.deepEqual(doctrine._testing.check({ hull: "Porpoise (Industrial Command Ship)", modules: ["Mining Foreman Burst I"] }).unknown, []);
  d.registry = saved;
});
