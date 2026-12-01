"use strict";

// Leaving a crowded system takes a relocation slot; any other move is
// ordinary work under the normal capacity limit (it used to be refused unless
// the pilot sat in a crowded system, skipping those pilots every pass).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const text = fs.readFileSync(path.resolve(__dirname, "../integration/server/server/src/services/playerbots/playerBotDirectorRuntime.js"), "utf8");
const start = text.indexOf("function canAssignAtCapacity(");
const end = text.indexOf("function shouldDeferHumanCorporationBot(");
const context = { Number, getMaxConcurrentCapacityRelocations: () => 100 };
vm.runInNewContext(`${text.slice(start, end)}\nthis.can = canAssignAtCapacity;`, context);

test("relocation: crowded-system moves use slots; other moves use normal capacity", () => {
  assert.equal(context.can({ assignmentKind: "relocate", overSystemLimit: true, activeRelocations: 99, active: 9999, limit: 1 }), true);
  assert.equal(context.can({ assignmentKind: "relocate", overSystemLimit: true, activeRelocations: 100, active: 0, limit: 10 }), false);
  assert.equal(context.can({ assignmentKind: "relocate", overSystemLimit: true, humanControlled: true, activeRelocations: 0 }), false);
  assert.equal(context.can({ assignmentKind: "relocate", overSystemLimit: false, activeRelocations: 100, active: 5, limit: 10 }), true);
  assert.equal(context.can({ assignmentKind: "relocate", overSystemLimit: false, activeRelocations: 0, active: 10, limit: 10 }), false);
});
