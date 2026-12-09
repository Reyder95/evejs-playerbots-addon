"use strict";

// d80: the game loop after a restart. The busiest checks are remembered or
// read without copying: a docked fighter's fit verdict (per pilot, ship and
// what is aboard, for 2 minutes), the director process's settings, the local
// defence lease checks and one pilot's provisioning record.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const services = "../integration/server/server/src/services/playerbots/";
const source = (name) => fs.readFileSync(path.join(__dirname, services, name), "utf8");
const cache = require(`${services}playerBotFitReadinessCache`);

const bot = { characterID: 9001 };
const rung = { hullTypeID: 626, maxSiteDifficulty: 3 };
const fitted = [{ flagID: 27, typeID: 3 }, { flagID: 28, typeID: 3 }];
const drones = new Map([[2448, 5]]);
const charges = new Map([[30, 100]]);

test("a docked fit verdict is remembered for 2 minutes, then asked again", () => {
  cache.forget();
  const key = cache.key(bot, 77, "security", rung, fitted, drones, charges);
  assert.equal(cache.remembered(key, 1_000), undefined);
  cache.remember(key, true, 1_000);
  assert.equal(cache.remembered(key, 1_000 + cache.TTL_MS - 1), true);
  assert.equal(cache.remembered(key, 1_000 + cache.TTL_MS + 1), undefined);
  cache.remember(key, false, 5_000);
  assert.equal(cache.remembered(key, 6_000), false);
  cache.forget();
});

test("a refit, another ship, a restock or another role asks afresh", () => {
  const key = cache.key;
  const base = key(bot, 77, "security", rung, fitted, drones, charges);
  assert.equal(key(bot, 77, "security", rung, [...fitted].reverse(), drones, charges), base, "module order does not matter");
  assert.notEqual(key(bot, 78, "security", rung, fitted, drones, charges), base);
  assert.notEqual(key(bot, 77, "piracy", rung, fitted, drones, charges), base);
  assert.notEqual(key(bot, 77, "security", rung, [...fitted, { flagID: 19, typeID: 400 }], drones, charges), base);
  assert.notEqual(key(bot, 77, "security", rung, fitted, new Map([[2448, 3]]), charges), base);
  assert.notEqual(key(bot, 77, "security", rung, fitted, drones, new Map([[31, 50]])), base);
  assert.equal(key(bot, 77, "security", rung, fitted, drones, new Map([[30, 100], [31, 0]])), base, "an empty charge stack counts as none");
});

test("new skills forget only that pilot's verdicts", () => {
  cache.forget();
  const mine = cache.key(bot, 77, "security", rung, fitted, drones, charges);
  const theirs = cache.key({ characterID: 90011 }, 77, "security", rung, fitted, drones, charges);
  cache.remember(mine, false, 1_000);
  cache.remember(theirs, true, 1_000);
  cache.forget(9001);
  assert.equal(cache.remembered(mine, 1_000), undefined);
  assert.equal(cache.remembered(theirs, 1_000), true, "a pilot whose id starts the same keeps its verdict");
  cache.forget();
});

test("the verdict store never grows past its cap", () => {
  cache.forget();
  for (let i = 0; i < cache.MAX + 50; i += 1) cache.remember(`k${i}`, true, 1_000);
  assert.ok(cache.size() <= cache.MAX);
  assert.equal(cache.remembered(`k${cache.MAX + 49}`, 1_000), true, "the newest stays");
  assert.equal(cache.remembered("k0", 1_000), undefined, "the oldest goes first");
  cache.forget();
});

test("only a docked check is remembered; in space the fit is read live", () => {
  const text = source("playerBotOperationRuntime.js");
  const body = text.slice(text.indexOf("function hasRoleShipFit("), text.indexOf("function getRoleShipFitProfile("));
  assert.match(body, /const docked = !entity;/);
  assert.match(body, /docked \? fitReadiness\.remembered\(readinessKey\) : undefined/);
  assert.match(body, /if \(docked\) fitReadiness\.remember\(readinessKey, ready\)/);
  // The remembered verdict sits after the cheap drone and charge checks.
  assert.ok(body.indexOf("fitReadiness.remembered") > body.indexOf("requiredCargo"));
});

test("injectors and granted skills clear the pilot's fit verdicts", () => {
  assert.match(source("playerBotFitSkills.js"), /if \(injectedSp > 0\) \{\s*try \{ require\("\.\/playerBotOperationRuntime"\)\.forgetFitReadiness\(characterID\)/);
  assert.match(source("playerBotShipReadinessRuntime.js"), /grantCharacterSkillLevels\([^\n]+\n[^\n]*\n\s*try \{ deps\.operations\(\)\.forgetFitReadiness\?\.\(id\)/);
});

test("the director process reads the 5-second settings copy", () => {
  assert.match(source("playerBotDirectorProcessRuntime.js"),
    /typeof config\.cachedSettings === "function" \? config\.cachedSettings\(\) : config\.getSettings\(\)/);
});

test("local defence checks read the state without copying it, and never write", () => {
  const { createCoordinator } = require(`${services}playerBotLocalDefenseRuntime`);
  const state = { schemaVersion: 1, revision: 4, sequence: 0, events: {}, leases: { 5: { eventID: "e1" } } };
  let loads = 0, saves = 0;
  const coordinator = createCoordinator({
    load: () => { loads += 1; return state; },
    save: () => { saves += 1; },
    config: () => ({ enabled: true }),
    canAssist: () => false,
  });
  assert.equal(coordinator.peek(), state, "the stored value, not a copy");
  assert.notEqual(coordinator.snapshot(), state, "snapshot still copies");
  assert.equal(saves, 0);
  assert.equal(loads, 2);
  const empty = createCoordinator({ load: () => null, save() {}, config: () => ({}), canAssist: () => false });
  assert.deepEqual(empty.peek().leases, {});
  const adapter = source("playerBotLocalDefenseAdapter.js");
  assert.match(adapter, /function hasLease\(id\) \{\s*return Boolean\(view\(\)\.leases\?\.\[id\]\);/);
});

test("one pilot's provisioning record copies that record only", () => {
  const text = source("playerBotProvisioningRuntime.js");
  const body = text.slice(text.indexOf("function getProvisioningRecord("), text.indexOf("// Skill typeIDs by name"));
  assert.doesNotMatch(body, /readState\(\)/);
  assert.match(body, /JSON\.parse\(JSON\.stringify\(record\)\)/);
});
