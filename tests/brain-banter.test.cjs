"use strict";
// Banter follows the game, never repeats itself, and pilots out of earshot
// still talk now and then.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const rules = require("../addons/playerbots/brain/banter.js");
const prompts = require("../addons/playerbots/brain/prompts.js");

function loadBrain(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-"));
  const saved = { ...process.env };
  Object.assign(process.env, { BRAIN_MEMORY_FILE: path.join(dir, "brain-memory.json"), BRAIN_SETTINGS_FILE: path.join(dir, "brain-settings.json"), BRAIN_OLLAMA_URL: "", BRAIN_PROVIDER: "", BRAIN_API_KEY: "", BRAIN_OLLAMA_API_KEY: "" }, env);
  for (const key of Object.keys(require.cache)) if (key.includes(`${path.sep}brain${path.sep}`)) delete require.cache[key];
  const brain = require("../addons/playerbots/brain/index.js");
  const memory = require("../addons/playerbots/brain/memory.js");
  memory._testing.reset();
  process.env = saved;
  return { brain, memory, providers: require("../addons/playerbots/brain/providers.js") };
}

test("lines that break the game's rules are dropped", () => {
  for (const line of [
    "My dread just finished an orbital bombardment of that colony",
    "We sieged the planet for an hour",
    "Landed on the moon to grab the ore",
    "Sent a boarding party over to their Orca",
    "Walked around the station bar all night",
    "Just engage the hyperdrive and go",
  ]) assert.equal(rules.plausible(line), false, line);
  for (const line of [
    "Dread went into siege on the Fortizar and the timer held",
    "Moon ore this cycle is mostly junk",
    "My customs office tax went up again",
    "Bombers dropped a wave on their battleships",
  ]) assert.equal(rules.plausible(line), true, line);
  assert.match(rules.FACTS, /no orbital bombardment/i);
});

test("the repeat guard refuses the same line, the same words, the same phrase and the same opening", () => {
  const guard = rules.createGuard({});
  assert.equal(guard.accept(["Veldspar prices are in the gutter again this week", "Then stop mining it and haul for me"]).length, 2);
  assert.equal(guard.repeatOf("veldspar prices are in the gutter again this week!"), "same line");
  assert.equal(guard.repeatOf("I heard that Veldspar prices are in the dirt"), "same phrase");
  assert.equal(guard.repeatOf("This week the gutter is where veldspar prices live"), "same words");
  assert.equal(guard.repeatOf("Then stop mining and come scout the pipe"), "same opening");
  assert.equal(guard.repeatOf("Whoever fit that Raven with lasers owes me a drink"), null);
  // One bad line drops the whole exchange, and nothing of it is remembered.
  assert.deepEqual(guard.accept(["Whoever fit that Raven with lasers owes me a drink", "Veldspar prices are in the gutter again this week"]), []);
  assert.equal(guard.repeatOf("Whoever fit that Raven with lasers owes me a drink"), null);
  // Two lines that echo each other are refused too.
  assert.deepEqual(guard.accept(["Did you see that Drake fit yesterday", "No but did you see that Drake pilot"]), []);
  assert.equal(guard.stats.repeats, 2);
});

test("the guard's memory survives a restart and topics do not come round again soon", () => {
  const store = {};
  rules.createGuard(store).accept(["Left my drones in the belt again", "That is the third flight this month"]);
  const again = rules.createGuard(JSON.parse(JSON.stringify(store)));
  assert.equal(again.repeatOf("Left my drones in the belt again"), "same line");
  const topics = Array.from({ length: 14 }, () => again.topic({ ship: "Drake", job: "mining" }));
  assert.equal(new Set(topics).size, 14);
  assert.ok(topics.every((topic) => !/[{}]/.test(topic)));
});

test("the banter prompt carries the ship, the topic, the game's rules and what was already said", () => {
  const text = prompts.banterPrompt({ name: "Ana", specialty: "mining", ship: "Retriever" }, { name: "Bo", specialty: "security", ship: "Marshal" },
    { topic: "drones that got left behind in space", facts: rules.FACTS, said: ["Left my drones in the belt again"] });
  assert.match(text, /Ana \(mining, flying a Retriever, doing nothing\)/);
  assert.match(text, /Topic: drones that got left behind in space\./);
  assert.match(text, /no orbital bombardment/i);
  assert.match(text, /Do NOT reuse any of these lines[^\n]*\n- Left my drones in the belt again/);
});

function fakeModel(answers) {
  const asked = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    asked.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ response: JSON.stringify(answers[Math.min(asked.length - 1, answers.length - 1)]) }) };
  };
  return { asked, restore: () => { global.fetch = realFetch; } };
}

test("banter near a player: a repeated or impossible exchange is never posted", async () => {
  const { brain } = loadBrain();
  brain.state.modelReady = true;
  const model = fakeModel([
    { first: "Belt was stripped bare before I undocked", second: "Should have set an alarm, sleepyhead" },
    { first: "Belt was stripped bare before I undocked", second: "Try the ice field next door" },
    { first: "My dread did an orbital bombardment once", second: "Sure it did" },
  ]);
  try {
    const players = [{ characterID: 9001, name: "Luna", systemID: 1, lastSpokeAgoMs: null }];
    const random = Math.random;
    Math.random = () => 0.9; // not about the player
    try {
      for (const systemID of [1, 2, 3]) {
        const bots = [{ characterID: systemID * 10 + 1, name: `Ana${systemID}`, corporationID: 5, specialty: "mining", systemID, ship: "Retriever" },
          { characterID: systemID * 10 + 2, name: `Bo${systemID}`, corporationID: 5, specialty: "security", systemID, ship: "Vexor" }];
        await brain.banter({ bots, players: [{ ...players[0], systemID }] });
      }
    } finally { Math.random = random; }
    assert.equal(model.asked.length, 3);
    assert.match(model.asked[1].prompt, /Do NOT reuse[^\n]*\n(- [^\n]*\n)*- Should have set an alarm, sleepyhead/);
    const said = brain.state.pending.filter((command) => command.type === "say").map((command) => command.text);
    assert.equal(said.length, 2, "only the first exchange was posted");
    assert.equal(brain.state.banterRejected, 2);
  } finally { model.restore(); }
});

test("pilots out of earshot banter now and then: remembered, logged for the corporation, never posted", async () => {
  const { brain, memory } = loadBrain();
  brain.state.modelReady = true;
  const model = fakeModel([{ first: "Extractor cycle ran out while I slept", second: "The customs office thanks you for nothing" }]);
  try {
    const offstage = [{ characterID: 1, name: "Ana", corporationID: 5, specialty: "planetary", ship: "Epithal", job: { kind: "pi-collect" } },
      { characterID: 2, name: "Bo", corporationID: 5, specialty: "trade", ship: "Mammoth", job: null },
      { characterID: 3, name: "Cy", corporationID: 6, specialty: "mining", ship: "Venture", job: null }];
    await brain.offstageBanter({ offstage });
    assert.equal(model.asked.length, 1);
    assert.match(model.asked[0].prompt, /chat in corp chat while off duty/);
    assert.equal(brain.state.pending.filter((command) => command.type === "say").length, 0, "nothing is posted in game");
    assert.equal(memory.conversation(1, 2).length, 2);
    assert.equal(brain.state.recentLines.filter((line) => line.kind === "off-duty").length, 2);
    assert.match(JSON.stringify(memory.corpGuide(5)), /Off duty, /);
    await brain.offstageBanter({ offstage });
    assert.equal(model.asked.length, 1, "not again for a while");
  } finally { model.restore(); }
});
