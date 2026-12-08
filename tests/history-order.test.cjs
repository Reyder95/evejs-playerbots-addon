"use strict";

// kroryan#52: History lists the latest update first, and any column sorts it.
// The sort functions are taken from the runtime's source and run on their own.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotOperationRuntime.js"), "utf8");
function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `${startMarker} not found`);
  return source.slice(start, end);
}
const code = [
  slice("function compareDashboardOperationPageRows", "function adjustDashboardOperationCount"),
].join("\n");
const context = { require: () => ({ getSolarSystemByID: (id) => ({ solarSystemName: { 1: "Jita", 2: "Amarr" }[id] || "" }) }), Object, Map, Number, String };
vm.runInNewContext(`${code}; this.compare = compareDashboardOperationPageRows; this.sortRows = sortHistoryRows;`, context);

const row = (id, updatedMs, extra = {}) => ({ operationID: id, _createdAtValid: true, _createdAtMs: updatedMs, _statusKey: extra.status || "done", kind: "mine", stage: "", characterName: extra.name || id, systemID: extra.systemID || 0, proceeds: extra.proceeds || 0, spent: 0, lastAction: "" });

test("history: the latest update first", () => {
  const rows = [row("A", 1_000), row("B", 3_000), row("C", 2_000)].sort(context.compare);
  assert.deepEqual(rows.map((r) => r.operationID), ["B", "C", "A"]);
});

test("history: columns sort both ways", () => {
  const rows = [row("A", 1_000, { name: "Zed", systemID: 1, proceeds: 5 }), row("B", 3_000, { name: "Amy", systemID: 2, proceeds: 50 }), row("C", 2_000, { name: "Max", systemID: 1, proceeds: 1 })].sort(context.compare);
  assert.deepEqual(context.sortRows(rows, "pilot", "asc").map((r) => r.characterName), ["Amy", "Max", "Zed"]);
  assert.deepEqual(context.sortRows(rows, "pilot", "desc").map((r) => r.characterName), ["Zed", "Max", "Amy"]);
  assert.deepEqual(context.sortRows(rows, "isk", "desc").map((r) => r.operationID), ["B", "A", "C"]);
  assert.deepEqual(context.sortRows(rows, "where", "asc").map((r) => r.operationID), ["B", "C", "A"], "Amarr, then Jita newest first");
  assert.deepEqual(context.sortRows(rows, "updated", "asc").map((r) => r.operationID), ["A", "C", "B"]);
  assert.equal(context.sortRows(rows, "updated", "desc"), rows, "the index order as it is");
});
