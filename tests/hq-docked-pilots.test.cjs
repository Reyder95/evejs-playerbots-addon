"use strict";

// Pilots at headquarters go to work (Luna, 2026-12-08): a player
// corporation's bots are no longer held for its players, and a sovereignty
// pilot with nothing to take guards miners or patrols as security.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const SERVICES = "../integration/server/server/src/services/playerbots";
const director = fs.readFileSync(require.resolve(`${SERVICES}/playerBotDirectorRuntime`), "utf8");
const operations = fs.readFileSync(require.resolve(`${SERVICES}/playerBotOperationRuntime`), "utf8");
const escorts = fs.readFileSync(require.resolve(`${SERVICES}/playerBotMiningEscortRuntime`), "utf8");

function slice(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `missing ${from}`);
  return source.slice(start, end);
}

test("a player corporation's pilots are not held while its players are online", () => {
  assert.doesNotMatch(director, /held for its players/);
  assert.doesNotMatch(director, /shouldDeferHumanCorporationBot/);
  assert.doesNotMatch(fs.readFileSync(require.resolve(`${SERVICES}/playerBotConfigurationRuntime`), "utf8"), /humanCorpWorkingMin/);
});

function idleSov({ fit = false, request = null, rearm = null } = {}) {
  const context = {
    rearmCalls: [],
    require: (id) => {
      if (id === "./playerBotMiningEscortRuntime") return { findPendingMiningEscortRequest: () => request };
      throw new Error(`Unexpected dependency: ${id}`);
    },
    Number,
  };
  context.chooseRearmAssignment = (bot, role) => { context.rearmCalls.push(role); return rearm; };
  vm.runInNewContext(`${slice(director, "function chooseIdleSovereigntySecurity(", "function chooseRearmAssignment(")}
    this.choose = chooseIdleSovereigntySecurity;`, context);
  const operationRuntime = {
    hasRoleShipFit: (bot, role) => role === "security" && fit,
    getRoleShipFitProfile: () => ({ maxSiteDifficulty: 2 }),
  };
  return { context, choose: (bot) => context.choose(bot, operationRuntime, {}) };
}

test("a sovereignty pilot with nothing to take guards miners or patrols as security", () => {
  const sov = { characterID: 1, specialty: "sovereignty" };
  assert.deepEqual({ ...idleSov({ fit: true }).choose(sov) }, { kind: "combat", mode: "security" });
  assert.deepEqual({ ...idleSov({ fit: true, request: { characterID: 9, requiredTier: 2 } }).choose(sov) },
    { kind: "combat", mode: "security", miningEscortForCharacterID: 9 });
  assert.deepEqual({ ...idleSov({ fit: true, request: { characterID: 9, requiredTier: 3 } }).choose(sov) },
    { kind: "combat", mode: "security" }, "a belt beyond its fit gets a patrol instead");
  const unarmed = idleSov({ rearm: { kind: "corp-issue", role: "security" } });
  assert.deepEqual({ ...unarmed.choose(sov) }, { kind: "corp-issue", role: "security" });
  assert.deepEqual([...unarmed.context.rearmCalls], ["security"], "no security ship: it gets one like a security pilot");
  assert.deepEqual({ ...idleSov({ rearm: { kind: "combat", mode: "sovereignty" } }).choose(sov) },
    { kind: "combat", mode: "security" }, "boarded from its hangar: a security patrol");
  assert.equal(idleSov({ fit: true }).choose({ characterID: 2, specialty: "security" }), null);
});

test("sovereignty pilots may start security patrols and escorts with a security fit", () => {
  const context = {};
  vm.runInNewContext(`${slice(operations, "function canStartCombatModeForPilot(", "function startCombat(")}
    this.can = canStartCombatModeForPilot;`, context);
  assert.equal(context.can({ specialty: "sovereignty" }, "security", true), true);
  assert.equal(context.can({ specialty: "sovereignty" }, "security", false), false);
  assert.equal(context.can({ specialty: "sovereignty" }, "piracy", true), false);
  assert.equal(context.can({ specialty: "security" }, "security", false), true);
  assert.match(escorts, /const ESCORT_SPECIALTIES = new Set\(\["security", "sovereignty"\]\);/);
});
