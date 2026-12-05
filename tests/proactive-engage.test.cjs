"use strict";

// Security and piracy pilots in space shoot first at lawful targets (war
// targets, criminals, suspects, hostiles in low and null) and at rats in
// their corporation's space, and leave jobs that already hunt them alone.
const test = require("node:test");
const assert = require("node:assert/strict");

const proactive = require("../integration/server/server/src/services/playerbots/playerBotProactiveEngageRuntime");

const at = (x) => ({ x, y: 0, z: 0 });
function world({ visible, operation = null, home = true, lawful = () => false }) {
  const me = { itemID: 1, kind: "ship", position: at(0), conditionState: {} };
  const engaged = [];
  const defended = [];
  const deps = proactive._testing.deps;
  deps.space = () => ({
    inSpaceActors: () => new Map([[9, 30000001]]),
    getActorSpace: () => ({ scene: { systemID: 30000001, getVisibleEntitiesForSession: () => [me, ...visible], getEntityByID: (id) => visible.find((e) => e.itemID === id) }, session: {}, entity: me }),
  });
  deps.bots = () => ({ getBotByCharacterID: () => ({ characterID: 9, corporationID: 7, specialty: "security" }) });
  deps.operations = () => ({ peekOperation: () => operation, setDefensiveCombatTarget: (_id, target) => defended.push(target) });
  deps.fightBack = () => ({ nearHome: () => home, engage: (_bot, id) => { engaged.push(id); return { engaged: true }; } });
  deps.combat = () => ({ getCombatContext: () => ({}) });
  deps.policy = () => ({ isPirateNpc: (e) => e.rat === true, isEligibleGateCampTarget: (e) => lawful(e) });
  deps.life = () => ({ traits: () => ({ risk: 1 }) });
  proactive._testing.reset();
  return { engaged, defended };
}

const rat = { itemID: 50, kind: "ship", rat: true, position: at(20_000) };
const pilot = { itemID: 60, kind: "ship", session: {}, position: at(30_000) };

test("an idle pilot shoots a lawful pilot before rats", () => {
  const { engaged } = world({ visible: [rat, pilot], lawful: (e) => e === pilot });
  assert.equal(proactive.sweep(), 1);
  assert.deepEqual(engaged, [60]);
});

test("rats are shot only in the corporation's space, and only within sight", () => {
  let w = world({ visible: [rat] });
  proactive.sweep();
  assert.deepEqual(w.engaged, [50]);
  w = world({ visible: [rat], home: false });
  assert.equal(proactive.sweep(), 0);
  w = world({ visible: [{ ...rat, position: at(400_000) }] });
  assert.equal(proactive.sweep(), 0);
});

test("a combat job takes the target as its defensive target; ratting jobs keep their own rats", () => {
  let w = world({ visible: [pilot], operation: { kind: "combat", status: "active", mode: "security" }, lawful: () => true });
  proactive.sweep();
  assert.deepEqual(w.defended, [60]);
  w = world({ visible: [rat], operation: { kind: "combat", status: "active", mode: "security" } });
  assert.equal(proactive.sweep(), 0, "the ratting job picks its rats");
  w = world({ visible: [rat], operation: { kind: "combat", status: "active", mode: "gate-camp" } });
  proactive.sweep();
  assert.deepEqual(w.defended, [50], "a gate camp shoots home rats too");
  w = world({ visible: [pilot], operation: { kind: "combat", status: "active", mode: "gate-camp" }, lawful: () => true });
  assert.equal(proactive.sweep(), 0, "the gate camp picks its own players");
});

test("other jobs, a defending job and unlawful pilots are left alone", () => {
  let w = world({ visible: [pilot, rat], operation: { kind: "relocate", status: "active" }, lawful: () => true });
  assert.equal(proactive.sweep(), 0);
  w = world({ visible: [pilot], operation: { kind: "combat", status: "active", mode: "security", defensiveTargetID: 77 }, lawful: () => true });
  assert.equal(proactive.sweep(), 0);
  w = world({ visible: [pilot] });
  assert.equal(proactive.sweep(), 0, "not a war target, criminal or hostile");
  assert.deepEqual(w.engaged, []);
});

test("the reaction beat runs the sweep", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../integration/server/server/src/services/playerbots/playerBotReactionLoop.js"), "utf8");
  assert.match(source, /require\("\.\/playerBotProactiveEngageRuntime"\)\.sweep\(now\)/);
});
