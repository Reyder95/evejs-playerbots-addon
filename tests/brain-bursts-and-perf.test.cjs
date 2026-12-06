"use strict";

// The brain thinks in bursts so the GPU rests in between; chat lines are
// always answered and retried once when the model was busy. Bot lookups by
// name no longer rebuild the roster directory after every character write.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function loadBrain(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-burst-"));
  const saved = { ...process.env };
  Object.assign(process.env, { BRAIN_MEMORY_FILE: path.join(dir, "brain-memory.json"), BRAIN_SETTINGS_FILE: path.join(dir, "brain-settings.json"),
    BRAIN_OLLAMA_URL: "", BRAIN_PROVIDER: "", BRAIN_API_KEY: "", BRAIN_OLLAMA_API_KEY: "" }, env);
  for (const key of Object.keys(require.cache)) if (key.includes(`${path.sep}brain${path.sep}`)) delete require.cache[key];
  const brain = require("../addons/playerbots/brain/index.js");
  require("../addons/playerbots/brain/memory.js")._testing.reset();
  process.env = saved;
  return brain;
}

test("background thinking runs 5 minutes out of every 30 by default; 0 thinks all the time", () => {
  const brain = loadBrain();
  const { cfg } = brain.settings;
  assert.equal(cfg.burstEveryMs, 30 * 60_000);
  assert.equal(cfg.burstMs, 5 * 60_000);
  const base = 1_800_000_000_000 - (1_800_000_000_000 % cfg.burstEveryMs);
  assert.equal(brain.burstWindow(base + 1_000).on, true);
  assert.equal(brain.burstWindow(base + 1_000).endsAt, base + cfg.burstMs);
  const off = brain.burstWindow(base + cfg.burstMs + 1);
  assert.equal(off.on, false);
  assert.equal(off.nextAt, base + cfg.burstEveryMs);
  cfg.burstEveryMs = 0;
  assert.equal(brain.burstWindow(base + cfg.burstMs + 1).on, true);
});

test("burst settings come from the environment and the dashboard, within limits", () => {
  const brain = loadBrain({ BRAIN_BURST_EVERY_MS: "600000", BRAIN_BURST_MS: "60000" });
  assert.equal(brain.settings.cfg.burstEveryMs, 600_000);
  assert.equal(brain.settings.cfg.burstMs, 60_000);
  const out = brain.settings.normalizeSettings({ burstEveryMs: 0, burstMs: 99_999_999 }, brain.settings.defaults());
  assert.equal(out.burstEveryMs, 0);
  assert.equal(out.burstMs, 3_600_000);
});

test("between bursts only fights and players' local get the model", async () => {
  const brain = loadBrain();
  const { cfg } = brain.settings;
  brain.state.modelReady = true;
  const asked = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    asked.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ response: JSON.stringify({ pilots: [], headlines: [], primary: 0 }) }) };
  };
  const realNow = Date.now;
  try {
    const base = 1_800_000_000_000 - (1_800_000_000_000 % cfg.burstEveryMs);
    Date.now = () => base + cfg.burstMs + 60_000; // between bursts
    brain.state.thinking = false;
    brain.state.lastJobsAt = 0;
    brain.state.lastCorpStrategyAt = 0;
    const lives = [{ characterID: 7, name: "Ana", corporationID: 98000050, traits: {}, heard: false }];
    await brain.think({ bots: [], players: [], gangs: [], lives, corporations: [{ corporationID: 98000050, members: 3 }] });
    assert.equal(asked.length, 0, "nothing asked between bursts");
    assert.equal(brain.state.burst.on, false);
    Date.now = () => base + 1_000; // in a burst
    brain.state.thinking = false;
    await brain.think({ bots: [], players: [], gangs: [], lives, corporations: [{ corporationID: 98000050, members: 3 }] });
    assert.ok(asked.length > 0, "the burst thinks");
    assert.equal(brain.state.burst.on, true);
  } finally { global.fetch = realFetch; Date.now = realNow; }
});

test("a chat line that timed out behind a longer request is tried once more", async () => {
  const brain = loadBrain();
  brain.state.modelReady = true;
  let calls = 0;
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.format === "json") return { ok: true, status: 200, json: async () => ({ response: "{}" }) };
    calls += 1;
    if (calls === 1) { const error = new Error("The operation was aborted due to timeout"); error.name = "TimeoutError"; throw error; }
    return { ok: true, status: 200, json: async () => ({ response: "fly safe" }) };
  };
  try {
    await brain.handleEvents({ events: [{ id: 41, type: "line", kind: "taunt", characterID: 5, persona: { name: "Zed", corporationID: 98000060 }, context: {} }] });
    for (let i = 0; i < 50 && calls < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls, 2);
    assert.equal(brain.state.lineRetries, 1);
  } finally { global.fetch = realFetch; }
});

test("reasoning models (qwen3 and the like) are asked not to think, and leftover thinking is dropped", async () => {
  const providers = require("../addons/playerbots/brain/providers.js");
  assert.equal(providers.thinkOff("qwen3:30b"), true);
  assert.equal(providers.thinkOff("mistral-small3.2"), false);
  assert.equal(providers.withoutThinking("<think>plan the line</think>\nfly safe o7"), "fly safe o7");
  assert.equal(providers.withoutThinking("half a thought</think> o7"), "o7");
  const bodies = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.think === false && bodies.length === 1) return { ok: false, status: 400, text: async () => '{"error":"think value \\"false\\" is not supported for this model"}', json: async () => ({ error: "think value not supported" }) };
    return { ok: true, status: 200, json: async () => ({ response: "<think>x</think>o7" }) };
  };
  try {
    const text = await providers.generate({ provider: "ollama", url: "http://x" }, { model: "qwen3:30b", prompt: "hi", maxTokens: 64 });
    assert.equal(text, "o7");
    assert.equal(bodies[0].think, false);
    assert.equal(bodies[1].think, undefined, "asked again without the field");
  } finally { global.fetch = realFetch; }
});
