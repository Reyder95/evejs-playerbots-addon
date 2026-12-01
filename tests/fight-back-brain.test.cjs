"use strict";

// Fighting back, chat, the brain and GM outfitting: the pure parts.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const root = "../integration/server/server/src/services/playerbots/";
const fightBack = require(`${root}playerBotFightBackRuntime`);
const chat = require(`${root}playerBotChatRuntime`);
const gm = require(`${root}playerBotGmOutfitRuntime`);
const priority = require(`${root}playerBotWorkPriorityRuntime`);
const brain = require("../addons/playerbots/brain/index.js");

test("a ship with shields or armor left stands and fights", () => {
  const { healthy } = fightBack._testing;
  assert.equal(healthy({ conditionState: { shieldCharge: 0.8, armorDamage: 0 } }), true);
  assert.equal(healthy({ conditionState: { shieldCharge: 0.1, armorDamage: 0.3 } }), true);
  assert.equal(healthy({ conditionState: { shieldCharge: 0.1, armorDamage: 0.7 } }), false);
});

test("emergency chat lines fill in the attacker and system", () => {
  const line = chat._testing.canned("aid", { corp: "ABC", system: "Rens", attacker: "Tuna" }, 1);
  assert.match(line, /Rens|Tuna|ABC/);
  assert.ok(!line.includes("{"));
  for (const kind of ["aid", "taunt", "intruder", "reply"]) assert.ok(chat.CANNED[kind].length >= 3);
});

test("the brain cleans model output to one line and sends corpmates in", () => {
  assert.equal(brain.clean('"Come at me, bro"\nextra'), "Come at me, bro");
  const snapshot = { bots: [
    { characterID: 1, corporationID: 9, systemID: 5, inSpace: true, specialty: "mining" },
    { characterID: 2, corporationID: 9, systemID: 5, inSpace: true, specialty: "security" },
    { characterID: 3, corporationID: 8, systemID: 5, inSpace: true, specialty: "security" },
  ] };
  const commands = brain.decide([{ type: "attacked", characterID: 1, attackerCharacterID: 77, systemID: 5 }], snapshot);
  assert.deepEqual(commands, [{ type: "engage", characterID: 2, targetCharacterID: 77 }]);
  assert.match(brain.prompt({ kind: "taunt", persona: { name: "Zed" }, context: { attacker: "Tuna", corp: "ABC", system: "Rens" } }), /Tuna/);
});

test("the brain's job pick leads the pilot's work order", () => {
  const fake = { preferredWork: () => "trade", corporationPriorities: () => null };
  const order = priority.workOrder({ characterID: 5, specialty: "planetary", corporationID: 1 }, { readPriorities: () => ({ priorityIDs: [] }), brain: fake });
  assert.equal(order[0], "trade");
  const strategy = { preferredWork: () => null, corporationPriorities: () => ["security"] };
  const ordered = priority.workOrder({ characterID: 7, specialty: "industry", corporationID: 1 }, { readPriorities: () => ({ priorityIDs: [] }), brain: strategy });
  assert.ok(ordered.indexOf("combat") >= 0 && ordered.indexOf("combat") <= 2, ordered.join(","));
});

test("GM outfitting starts security high on its ladder and miners on barges or better", () => {
  const ladder = (n) => Array.from({ length: n }, (_, i) => ({ name: `r${i}`, hullTypeID: 100 + i }));
  gm._testing.deps.operations = () => ({ roleLadder: (role) => ladder(role === "mining" ? 7 : role === "mining-command" ? 2 : 6) });
  const picks = { security: new Set(), mining: new Set() };
  for (let id = 1; id < 400; id += 1) {
    picks.security.add(gm._testing.targetRung({ characterID: id, specialty: "security" }, "security").hullTypeID);
    picks.mining.add(gm._testing.targetRung({ characterID: id, specialty: "industry" }, "mining").hullTypeID);
  }
  assert.ok([...picks.security].every((typeID) => typeID >= 103), [...picks.security].join(","));
  assert.ok(![...picks.mining].includes(100), "never the starter Venture");
  assert.equal(gm._testing.roleFor({ characterID: 1, specialty: "piracy" }), "piracy");
});
