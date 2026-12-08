"use strict";

// Live jumps in view: wait for the corporation cyno, jump with the game's
// command; a covert hull warps to the corp black ops ship and is bridged;
// a refusal or a cyno that never comes falls back (null).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const live = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotLiveJumpRuntime.js"));

function setup({ lit = true, near = true } = {}) {
  const d = live._testing.deps;
  const calls = [];
  const cynos = new Map([[10, { pilotID: 50, systemID: 5, litAt: lit ? 1 : 0 }]]);
  let now = 1_000_000;
  d.now = () => now;
  d.capital = () => ({ _testing: { cynos }, requestCyno: (corp, sys) => calls.push(["request", corp, sys]), ensureFleet: (a, b) => calls.push(["fleet", a.characterID, b]) });
  d.bots = () => ({ getBotByCharacterID: (id) => ({ characterID: id }), listBots: () => [{ characterID: 60, corporationID: 10, characterName: "BlackOps" }] });
  d.characters = () => ({ getCharacterRecord: (id) => (id === 60 ? { solarSystemID: 1, shipTypeID: 22430, shipID: 900 } : {}) });
  d.registry = () => ({ resolveItemByTypeID: (id) => ({ groupID: id === 22430 ? 898 : 0 }) });
  d.space = () => ({ getActorSession: () => ({}), getActorSpace: () => ({ entity: { position: { x: 0, y: 0, z: 0 } }, scene: { getEntityByID: () => ({ position: { x: near ? 1000 : 1e7, y: 0, z: 0 } }) } }),
    warp: () => { calls.push(["warp"]); return { success: true }; } });
  d.beyonce = () => ({
    Handle_CmdJumpToFleetModuleBeacon: (args) => calls.push(["jump", ...args]),
    Handle_CmdBridgeToFleetModuleBeacon: (args) => calls.push(["bridge", ...args]),
    Handle_CmdJumpThroughFleet: (args) => calls.push(["through", ...args]),
  });
  d.logger = () => ({ info() {}, warn() {} });
  live._testing.reset();
  return { calls, advance: (ms) => { now += ms; } };
}
const bot = { characterID: 7, characterName: "Hauler" };

test("a jump freighter jumps to the lit corporation cyno with the game's command", () => {
  const { calls } = setup();
  const result = live.step(bot, {}, 1, 5, 10, "jump");
  assert.equal(result.progress.stage, "cyno-jump");
  assert.deepEqual(calls.find((c) => c[0] === "jump"), ["jump", 50, 0, 5]);
});

test("no cyno yet: it asks for one and waits, then falls back after five minutes", () => {
  const { calls, advance } = setup({ lit: false });
  live._testing.deps.capital()._testing.cynos.clear();
  assert.equal(live.step(bot, {}, 1, 5, 10, "jump").progress.stage, "waiting-for-cyno");
  assert.ok(calls.some((c) => c[0] === "request"), "asks the corporation for a cyno");
  advance(6 * 60_000);
  assert.equal(live.step(bot, {}, 1, 5, 10, "jump"), null);
});

test("a covert hull warps to the black ops ship, then is bridged through", () => {
  let run = setup({ near: false });
  assert.equal(live.step(bot, {}, 1, 5, 10, "bridge").progress.stage, "to-bridge");
  run = setup({ near: true });
  const result = live.step(bot, {}, 1, 5, 10, "bridge");
  assert.equal(result.progress.stage, "bridged");
  assert.deepEqual(run.calls.find((c) => c[0] === "through"), ["through", 60, 900, 0, 5]);
});

test("a refused jump falls back to the docked jump", () => {
  setup();
  live._testing.deps.beyonce = () => ({ Handle_CmdJumpToFleetModuleBeacon: () => { throw new Error("no fuel"); } });
  assert.equal(live.step(bot, {}, 1, 5, 10, "jump"), null);
  assert.equal(live.summary().refusals, 1);
});
