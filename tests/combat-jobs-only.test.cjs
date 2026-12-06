"use strict";

// Security, piracy and sovereignty pilots do their own job. They used to be
// handed sell runs, structure hauling, buy-order and courier runs and PI work
// before the director looked at their job.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotDirectorRuntime.js"), "utf8");
const constant = source.match(/const COMBAT_JOBS = [^;]+;/)[0];
const fn = source.match(/function isCombatJob[\s\S]*?\n}\r?\n/)[0];
function load(env = {}) {
  return vm.runInNewContext(`${constant}\n${fn}\n({ isCombatJob })`, { Set, String, Boolean, process: { env } });
}

test("combat jobs are security, piracy and sovereignty", () => {
  const { isCombatJob } = load();
  for (const specialty of ["security", "piracy", "sovereignty"]) assert.equal(isCombatJob({ specialty }), true, specialty);
  for (const specialty of ["mining", "trade", "industry", "planetary", "hauling"]) assert.equal(isCombatJob({ specialty }), false, specialty);
  assert.equal(isCombatJob(null), false);
});

test("EVEJS_PLAYER_BOTS_COMBAT_JOBS_ONLY=0 turns the rule off", () => {
  assert.equal(load({ EVEJS_PLAYER_BOTS_COMBAT_JOBS_ONLY: "0" }).isCombatJob({ specialty: "security" }), false);
});

test("combat pilots skip chores in both assignment paths", () => {
  const choose = source.slice(source.indexOf("function chooseAssignment("), source.indexOf("function chooseByWorkOrder("));
  for (const gate of [
    "combatJob || emptySaleCoolingDown(lastOperation) ? null : operations.findSellableGoodsStation(bot)",
    "const expiredCorporateOutput = !combatJob",
    "const packageItem = combatJob ? null",
    "const serviceProvisionPlan = !combatJob",
    "const structurePurchasePlan = !combatJob",
    "if (!combatJob && workOrder[0] !== primaryKind)",
    "gathering = combatJob ? null",
  ]) assert.ok(choose.includes(gate), gate);
  // The guard search still comes first.
  assert.ok(choose.indexOf("chooseMiningEscortAssignment(bot)") < choose.indexOf("const combatJob"));
  for (const gate of ["const hasLaunch = combatJob ||", "const courier = combatJob ||", "let order = combatJob ||",
    "const headquartersWorkCanStart = headquartersStructure && !combatJob"]) {
    assert.ok(source.includes(gate), gate);
  }
});
