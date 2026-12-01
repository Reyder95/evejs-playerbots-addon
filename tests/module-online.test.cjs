"use strict";

// Offline guns and mining lasers: pilots bring them online in space, retry a
// refusal a minute later, log it once, and miners whose lasers stay offline
// go home to refit instead of firing lasers the server refuses.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = "../integration/server/server/src/services/playerbots/";
const online = require(`${root}playerBotModuleOnlineRuntime`);

function fixture({ refuse = null } = {}) {
  const items = new Map();
  const warnings = [];
  const calls = [];
  const d = online._testing.deps;
  online._testing.reset();
  d.items = () => ({ findItemById: (id) => items.get(id) || null });
  d.fitting = () => ({
    isEffectivelyOnlineModule: (item) => Boolean(item && item.moduleState && item.moduleState.online),
    getFittedModuleItems: () => [...items.values()],
  });
  d.logger = () => ({ warn: (line) => warnings.push(line) });
  d.dogma = () => ({
    Handle_SetModuleOnline([shipID, itemID]) {
      calls.push([shipID, itemID]);
      if (refuse) { const error = new Error(refuse); error.errorMsg = refuse; throw error; }
      items.get(itemID).moduleState.online = true;
    },
  });
  const add = (itemID, isOnline = false) => {
    const item = { itemID, typeID: 3001, moduleState: { online: isOnline } };
    items.set(itemID, item);
    return item;
  };
  return { items, warnings, calls, add };
}

const bot = { characterID: 140000001 };
const session = { characterID: 140000001 };

test("offline weapons are brought online; online ones are left alone", () => {
  const f = fixture();
  const gun = f.add(1);
  const other = f.add(2, true);
  const result = online.ensureOnline(bot, session, 99, [gun, other], { now: 1_000 });
  assert.deepEqual(result.online.map((item) => item.itemID), [1, 2]);
  assert.equal(result.offline.length, 0);
  assert.deepEqual(f.calls, [[99, 1]]);
  assert.equal(f.warnings.length, 0);
});

test("a refusal is reported with the server's reason, retried a minute later, and logged once", () => {
  const f = fixture({ refuse: "NOT_ENOUGH_CAPACITOR" });
  const laser = f.add(7);
  const first = online.ensureOnline(bot, session, 99, [laser], { now: 10_000, what: "Mining laser" });
  assert.equal(first.online.length, 0);
  assert.equal(first.offline[0].reason, "NOT_ENOUGH_CAPACITOR");
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /Mining laser offline .*NOT_ENOUGH_CAPACITOR/);
  // Within the minute: no new attempt, same reason.
  const again = online.ensureOnline(bot, session, 99, [laser], { now: 20_000 });
  assert.equal(f.calls.length, 1);
  assert.equal(again.offline[0].reason, "NOT_ENOUGH_CAPACITOR");
  // After it: tried again, but not logged again within half an hour.
  online.ensureOnline(bot, session, 99, [laser], { now: 10_000 + online.RETRY_MS + 1 });
  assert.equal(f.calls.length, 2);
  assert.equal(f.warnings.length, 1);
});

test("the ship check runs at most every 15 s per ship and only touches offline modules", () => {
  const f = fixture();
  f.add(1);
  f.add(2, true);
  const first = online.ensureShipModulesOnline(bot, session, 50, { now: 100_000 });
  assert.deepEqual(first.online.map((item) => item.itemID), [1]);
  f.items.get(1).moduleState.online = false;
  assert.equal(online.ensureShipModulesOnline(bot, session, 50, { now: 105_000 }).skipped, true);
  assert.deepEqual(online.ensureShipModulesOnline(bot, session, 50, { now: 116_000 }).online.map((item) => item.itemID), [1]);
});

test("combat, mining and the fallback weapon list all respect offline modules", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, root, file), "utf8");
  assert.match(read("playerBotFitTactics.js"), /ensureShipModulesOnline\(bot, session, shipID\);[\s\S]{0,200}const cap = getShipCapabilities/);
  assert.match(read("playerBotCombatStepRuntime.js"), /ensureShipModulesOnline\(bot, attached\.session, attached\.entity\.itemID\)/);
  const space = read("playerBotSpaceRuntime.js");
  assert.match(space, /ensureOnline\(bot, session, entity\.itemID, miningModules, \{ what: "Mining laser" \}\)/);
  assert.match(space, /needsRefit: true/);
  assert.match(read("playerBotOperationRuntime.js"), /if \(result\.noOre \|\| result\.needsRefit\) \{\s*space\.stopMining\(bot\);\s*operation\.stage = "return";/);
  assert.match(read("playerBotFleetCommandRuntime.js"), /fitting\.isFittedModuleItem\(item\) &&\s*fitting\.isEffectivelyOnlineModule\(item\)/);
});
