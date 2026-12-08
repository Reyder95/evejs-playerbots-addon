"use strict";

// The brain talks to Ollama, any OpenAI-compatible API or the Claude API;
// it grows each corporation's guide on its own, follows the guide its
// leadership wrote, remembers banter and what players like to be called,
// and gossips about players in local.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const providers = require("../addons/playerbots/brain/providers.js");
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

// A fetch that records requests and answers like the provider would.
function fakeFetch(answer) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body ? JSON.parse(init.body) : null, method: init.method });
    return { ok: true, status: 200, json: async () => answer(url) };
  };
  return { calls, fetch };
}

test("providers: Ollama, OpenAI-compatible and Claude requests have their own shapes", async () => {
  const realFetch = global.fetch;
  try {
    let fake = fakeFetch(() => ({ response: "o7" }));
    global.fetch = fake.fetch;
    assert.equal(await providers.generate({ provider: "ollama", url: "http://ollama:11434" }, { model: "qwen2.5:3b", system: "S", prompt: "P", maxTokens: 9, json: true, keepAlive: "10m" }), "o7");
    assert.equal(fake.calls[0].url, "http://ollama:11434/api/generate");
    assert.deepEqual(fake.calls[0].body, { model: "qwen2.5:3b", prompt: "P", system: "S", stream: false, format: "json", options: { num_predict: 9, temperature: 0.7 }, keep_alive: "10m" });

    fake = fakeFetch(() => ({ choices: [{ message: { content: "fly safe" } }] }));
    global.fetch = fake.fetch;
    assert.equal(await providers.generate({ provider: "openai", url: "", apiKey: "sk-test" }, { model: "m", system: "S", prompt: "P", maxTokens: 20 }), "fly safe");
    assert.equal(fake.calls[0].url, "https://api.openai.com/v1/chat/completions");
    assert.equal(fake.calls[0].headers.authorization, "Bearer sk-test");
    assert.deepEqual(fake.calls[0].body.messages, [{ role: "system", content: "S" }, { role: "user", content: "P" }]);
    assert.equal(fake.calls[0].body.max_tokens, 20);

    fake = fakeFetch(() => ({ content: [{ type: "text", text: "gf" }] }));
    global.fetch = fake.fetch;
    assert.equal(await providers.generate({ provider: "anthropic", apiKey: "ant-test" }, { model: "claude-haiku-5-5", system: "S", prompt: "P", maxTokens: 30, temperature: 1.4 }), "gf");
    assert.equal(fake.calls[0].url, "https://api.anthropic.com/v1/messages");
    assert.equal(fake.calls[0].headers["x-api-key"], "ant-test");
    assert.equal(fake.calls[0].headers["anthropic-version"], "2023-06-01");
    assert.equal(fake.calls[0].headers.authorization, undefined, "the key goes in x-api-key only");
    assert.deepEqual(fake.calls[0].body, { model: "claude-haiku-5-5", max_tokens: 30, temperature: 1, system: "S", messages: [{ role: "user", content: "P" }] });

    fake = fakeFetch((url) => (url.includes("anthropic.com") ? { data: [{ id: "claude-haiku-5-5" }] } : { data: [{ id: "gpt-x" }] }));
    global.fetch = fake.fetch;
    assert.deepEqual((await providers.listModels({ provider: "anthropic", apiKey: "k" })).map((m) => m.name), ["claude-haiku-5-5"]);
    assert.deepEqual((await providers.listModels({ provider: "openai", url: "http://vllm:8000/v1", apiKey: "k" })).map((m) => m.name), ["gpt-x"]);
    assert.equal(fake.calls[1].url, "http://vllm:8000/v1/models");

    global.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
    await assert.rejects(providers.generate({ provider: "openai", apiKey: "bad" }, { model: "m", prompt: "p" }), /openai 401 \(check the API key\)/);
  } finally { global.fetch = realFetch; }
  assert.deepEqual(providers.parseJSON('Sure!\n```json\n{"lessons":["a"]}\n```'), { lessons: ["a"] });
  assert.equal(providers.parseJSON("no json here"), null);
});

test("settings: the provider is chosen on the dashboard; the Claude API gets its fastest model; keys stay masked", () => {
  const { brain } = loadBrain({ BRAIN_PROVIDER: "anthropic", BRAIN_API_KEY: "ant-secret" });
  const settings = brain.settings;
  assert.equal(settings.cfg.provider, "anthropic");
  assert.equal(settings.cfg.model, "claude-haiku-5-5", "an Ollama tag is replaced");
  assert.equal(settings.publicSettings().apiKey, "********");
  assert.equal(settings.publicSettings().url, "https://api.anthropic.com");
  assert.deepEqual(brain.target(), { provider: "anthropic", url: "https://api.anthropic.com", apiKey: "ant-secret" });
  settings.saveSettings({ provider: "openai", apiUrl: "http://vllm:8000/v1/", model: "qwen2.5-7b-instruct", apiKey: "********" });
  assert.deepEqual(brain.target(), { provider: "openai", url: "http://vllm:8000/v1", apiKey: "ant-secret" });
  assert.throws(() => settings.saveSettings({ provider: "openai", apiUrl: "ftp://nope" }), /http/);
  settings.saveSettings({ provider: "ollama", mode: "local" });
  assert.deepEqual(brain.target(), { provider: "ollama", url: settings.LOCAL_OLLAMA_URL, apiKey: "" }, "a local Ollama never gets the key");
});

test("prompts: the system prompt carries the corporation's own guide and its learned lessons", () => {
  const system = prompts.systemPrompt({ voice: "We never insult corpmates.", lessons: ["Call for help at the first shot."] });
  assert.match(system, /Never say you are an AI/);
  assert.match(system, /written by its leadership[^]*We never insult corpmates\./);
  assert.match(system, /learned:\n- Call for help at the first shot\./);
  assert.equal(prompts.systemPrompt({}), prompts.BASE_SYSTEM);
  const chat = prompts.chatPrompt({ kind: "reply", persona: { name: "Zed" }, context: { attacker: "Luna", preferredName: "Luna", heard: "o7" } },
    { gossip: [{ from: "Ana", text: "Luna flies a mean Thrasher" }] });
  assert.match(chat, /Luna likes to be called Luna/);
  assert.match(chat, /said about Luna lately:\nAna: Luna flies a mean Thrasher/);
  const opening = prompts.conversationPrompt({ name: "A", specialty: "mining" },
    { player: { name: "Luna", facts: ["They killed A 2 time(s)."] }, recall: { people: [{ name: "B", lines: [{ from: "B", text: "quiet day" }] }] } });
  assert.match(opening, /You and B — last time:\n  B: quiet day/);
  assert.match(opening, /Luna \(a player\) is in Local and can read this/);
  assert.match(opening, /They killed A 2 time\(s\)\./);
  const reply = prompts.conversationPrompt({ name: "A", specialty: "mining" }, { talk: [{ from: "B", text: "quiet day" }], toPlayer: "Luna" });
  assert.match(reply, /The conversation you are in \(oldest first\):\nB: quiet day/);
  assert.match(reply, /which Luna \(a player\) said/);
});

test("conversations: wait while a player talks, gossip about players, and both bots remember it", async () => {
  const { brain, memory } = loadBrain();
  brain.state.modelReady = true;
  const asked = [];
  const answers = [{ line: "Luna is back in that Thrasher", to: "", end: false }, { line: "Watch your cargo, then", to: "", end: false }];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    asked.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ response: JSON.stringify(answers[Math.min(asked.length - 1, answers.length - 1)]) }) };
  };
  const random = Math.random;
  try {
    memory.callMe(9001, "Luna");
    const systemID = 30000142;
    const bots = [{ characterID: 1, name: "Ana", corporationID: 5, specialty: "mining", systemID }, { characterID: 2, name: "Bo", corporationID: 5, specialty: "security", systemID }];
    // A player spoke a minute ago: nobody starts talking over them.
    await brain.banter({ bots, players: [{ characterID: 9001, name: "Luna", systemID, lastSpokeAgoMs: 60_000 }] });
    assert.equal(asked.length, 0);
    Math.random = () => 0.1; // talk about the player
    const players = [{ characterID: 9001, name: "Luna", systemID, lastSpokeAgoMs: 600_000 }];
    await brain.banter({ bots, players });
    assert.equal(asked.length, 1, "one line a pass");
    assert.match(asked[0].prompt, /Luna \(a player\) is in Local and can read this/);
    assert.ok(asked[0].system.includes("Never say you are an AI"), "the corporation's system prompt");
    brain.state.conversations.get(systemID).nextAt = 0; // the gap between lines has passed
    await brain.banter({ bots, players });
    assert.equal(asked.length, 2);
    assert.match(asked[1].prompt, /The conversation you are in \(oldest first\):\nAna: Luna is back in that Thrasher/);
    const said = brain.state.pending.filter((command) => command.type === "say");
    assert.deepEqual(said.map((command) => [command.characterID, command.text]), [[1, "Luna is back in that Thrasher"], [2, "Watch your cargo, then"]], "Bo answers Ana");
    assert.equal(memory.conversation(1, 2).length, 2, "Ana remembers the exchange with Bo");
    assert.equal(memory.conversation(2, 1).length, 2, "and Bo with Ana");
    assert.deepEqual(memory.gossipAbout(9001).map((line) => line.from), ["Ana"]);
  } finally { Math.random = random; global.fetch = realFetch; }
});

test("guides grow from what a corporation went through, pass the filter, and go back to the server", async () => {
  const { brain, memory } = loadBrain();
  brain.state.modelReady = true;
  const realFetch = global.fetch;
  const asked = [];
  global.fetch = async (url, init) => {
    asked.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ response: JSON.stringify({ lessons: ["Leave belts when a Thrasher shows up.", "Call corp before you are tackled."] }) }) };
  };
  try {
    brain.learn([{ type: "corp-voice", corporationID: 98000030, voice: "We are miners first." }]);
    for (let i = 0; i < 5; i += 1) {
      brain.learn([{ type: "loss", characterID: 1, corporationID: 98000030, killerCharacterID: 9001, killerName: "Luna", botName: "Ana" }]);
    }
    brain.state.lastGuideAt = 0;
    await brain.growGuides({ corporations: [{ corporationID: 98000030, members: 12, specialties: { mining: 10 }, name: "Rock Hounds" }] });
    assert.equal(asked.length, 1);
    assert.match(asked[0].prompt, /Rock Hounds/);
    assert.match(asked[0].prompt, /We are miners first\./);
    assert.match(asked[0].prompt, /Ana lost a ship to Luna\./);
    assert.deepEqual(memory.corpGuide(98000030).lessons, ["Leave belts when a Thrasher shows up.", "Call corp before you are tackled."]);
    // Not again until there is something new.
    brain.state.lastGuideAt = 0;
    await brain.growGuides({ corporations: [{ corporationID: 98000030 }] });
    assert.equal(asked.length, 1);
    // The server gets the guides once, when they change.
    const first = await brain.handleEvents({ events: [] });
    assert.equal(first.guides[0].corporationID, 98000030);
    const second = await brain.handleEvents({ events: [] });
    assert.equal(second.guides, undefined);
    brain.learn([{ type: "corp-guide-forget", corporationID: 98000030 }]);
    assert.deepEqual(memory.corpGuide(98000030).lessons, []);
    const third = await brain.handleEvents({ events: [] });
    assert.deepEqual(third.guides, []);
  } finally { global.fetch = realFetch; }
});

test("danger calls use the corporation's system prompt", async () => {
  const { brain, memory } = loadBrain();
  brain.state.modelReady = true;
  memory.setCorpLessons(98000040, ["Retreat when the enemy has logistics."]);
  brain.learn([{ type: "corp-voice", corporationID: 98000040, voice: "Never abandon a corpmate." }]);
  const realFetch = global.fetch;
  const asked = [];
  global.fetch = async (url, init) => {
    asked.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ response: JSON.stringify({ primary: 77, retreat: false }) }) };
  };
  try {
    // A gang near a player asks for a primary under the corporation's rules.
    brain.state.lastGangCall.clear();
    brain.state.thinking = false;
    brain.state.lastJobsAt = Date.now();
    brain.state.lastCorpStrategyAt = Date.now();
    brain.state.lastGuideAt = Date.now();
    await brain.handleEvents({ events: [], snapshot: { bots: [], players: [], gangs: [{ id: 3, corporationID: 98000040, enemies: [{ entityID: 77 }], members: 3 }] } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const gang = asked.find((body) => /fleet commander/.test(body.prompt));
    assert.ok(gang, "a gang call was asked");
    assert.match(gang.system, /Never abandon a corpmate\./);
    assert.match(gang.system, /Retreat when the enemy has logistics\./);
    // A chat line for one of its pilots carries the same guide.
    await brain.handleEvents({ events: [{ id: 1, type: "line", kind: "reply", characterID: 5, persona: { name: "Zed", corporationID: 98000040 }, voice: "Never abandon a corpmate.", context: { attacker: "Luna", heard: "hi" } }] });
    const line = asked.find((body) => /said in local/.test(body.prompt));
    assert.ok(line, "a line was asked");
    assert.match(line.system, /Never abandon a corpmate\./);
  } finally { global.fetch = realFetch; }
});
