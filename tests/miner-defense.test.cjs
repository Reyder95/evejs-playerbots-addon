"use strict";

// A miner under fire fights with combat drones and calls for help; it leaves
// only below 40% tank, on hull damage, or with nothing to fight with. Mining
// drones are never sent at an attacker.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = path.resolve(__dirname, "../integration/server/server/src/services/playerbots");
const defense = require(path.join(dir, "playerBotMinerDefenseRuntime.js"));

function rig({ shield = 1, armor = 0, hull = 0, bay = [{ flagID: 87, typeID: 2203 }], weapons = 0 } = {}) {
  const calls = [];
  const d = defense._testing.deps;
  const entity = { itemID: 9, conditionState: { shieldCharge: shield, armorDamage: armor, damage: hull } };
  d.space = () => ({ getActorSpace: () => ({ entity, scene: { systemID: 30000142 }, session: {} }) });
  d.itemStore = () => ({ ITEM_FLAGS: { DRONE_BAY: 87 }, listCharacterItems: () => bay });
  d.combat = () => ({ isCombatDroneType: (typeID) => typeID !== 10246, getControlledCombatDrones: () => [] });
  d.fleet = () => ({ _combatKit: { weaponModules: () => Array.from({ length: weapons }) } });
  d.fightBack = () => ({ engage: (bot, target) => { calls.push(["engage", target]); return { engaged: true }; } });
  d.chat = () => ({ onAttacked: () => { calls.push(["help"]); return Promise.resolve("x"); } });
  d.brain = () => ({ noteEvent: () => true });
  defense._testing.lastCall.clear();
  const operations = { setMiningIncomingThreat: (id, attackerID, details) => calls.push(["threat", details.action]) };
  return { calls, operations, entity };
}

test("miner defense: healthy and armed fights and calls for help", () => {
  const { calls, operations } = rig();
  const action = defense.respond({ characterID: 1 }, { itemID: 77, itemName: "Guristas Pillager" }, { systemID: 1 }, { kind: "mine" }, operations);
  assert.equal(action, "defend");
  assert.deepEqual(calls, [["help"], ["threat", "defend"], ["engage", 77]]);
});

test("miner defense: only mining drones, low tank or hull damage leaves", () => {
  for (const setup of [{ bay: [{ flagID: 87, typeID: 10246 }] }, { shield: 0.2, armor: 0.6 }, { hull: 0.1 }]) {
    const { calls, operations } = rig(setup);
    assert.equal(defense.respond({ characterID: 2 }, { itemID: 5 }, {}, { kind: "mine" }, operations), "retreat");
    assert.ok(calls.some((call) => call[0] === "help"));
    assert.ok(!calls.some((call) => call[0] === "engage"));
  }
  assert.equal(defense.respond({ characterID: 3 }, { itemID: 5 }, {}, { kind: "mine" }, rig({ bay: [], weapons: 2 }).operations), "defend");
});

test("miner defense: tank is shield and armour, hull damage caps it below the line", () => {
  assert.equal(defense.tankLeft({ conditionState: { shieldCharge: 1, armorDamage: 0, damage: 0 } }), 1);
  assert.equal(defense.tankLeft({ conditionState: { shieldCharge: 0, armorDamage: 0.5, damage: 0 } }), 0.25);
  assert.ok(defense.tankLeft({ conditionState: { shieldCharge: 1, armorDamage: 0, damage: 0.05 } }) < defense.FLEE_TANK);
});

test("drones: launches combat drones only and recalls mining drones first; engages only combat drones", () => {
  const text = fs.readFileSync(path.join(dir, "playerBotCombatRuntime.js"), "utf8");
  assert.match(text, /NON_COMBAT_DRONE_GROUPS = new Set\(\[101, 1159, 640\]\)/);
  assert.match(text, /getDroneBayItems\(bot, shipID\)\.filter\(\(item\) => isCombatDroneType\(item\.typeID\)\)/);
  assert.match(text, /commandReturnBay\(session, workers\.map/);
  for (const file of ["playerBotCombatStepRuntime.js", "playerBotFightBackRuntime.js"]) {
    assert.match(fs.readFileSync(path.join(dir, file), "utf8"), /getControlledCombatDrones\(attached\.scene, attached\.entity\.itemID\)/);
  }
});

test("scheduler: urgent steps (bots a player can see) lease first and may pass the cap", () => {
  const worker = fs.readFileSync(path.join(dir, "../scheduler/durableSchedulerProcess.worker.js"), "utf8");
  assert.match(worker, /Number\(isUrgentJob\(right\)\) - Number\(isUrgentJob\(left\)\)/);
  assert.match(worker, /MAX_CONCURRENT_DISPATCH \+ URGENT_EXTRA_SLOTS - activeLeases/);
  const autonomy = fs.readFileSync(path.join(dir, "playerBotAutonomyRuntime.js"), "utf8");
  assert.match(autonomy, /if \(urgentPilot\(normalizedID\)\) payload\.urgent = true;/);
});
