"use strict";

// The brain's model server is a local Ollama container or a remote Ollama,
// chosen on the dashboard and saved in the brain's own volume; the API key
// is never sent back, and the .env values are only the starting point.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function loadBrain(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-"));
  const saved = { ...process.env };
  Object.assign(process.env, { BRAIN_MEMORY_FILE: path.join(dir, "brain-memory.json"), BRAIN_SETTINGS_FILE: path.join(dir, "brain-settings.json") }, env);
  for (const key of Object.keys(require.cache)) if (key.includes(`${path.sep}brain${path.sep}`)) delete require.cache[key];
  const brain = require("../addons/playerbots/brain/index.js");
  process.env = saved;
  return { brain, dir };
}

test("brain settings: a remote URL in .env starts remote; empty starts local", () => {
  const remote = loadBrain({ BRAIN_OLLAMA_URL: "http://10.0.0.5:3000/ollama", BRAIN_OLLAMA_API_KEY: "secret" }).brain.settings;
  assert.equal(remote.cfg.mode, "remote");
  assert.equal(remote.publicSettings().apiKey, "********");
  assert.equal(remote.publicSettings().url, "http://10.0.0.5:3000/ollama");
  const local = loadBrain({ BRAIN_OLLAMA_URL: "", BRAIN_OLLAMA_API_KEY: "" }).brain.settings;
  assert.equal(local.cfg.mode, "local");
  assert.equal(local.publicSettings().url, local.LOCAL_OLLAMA_URL);
});

test("brain settings: saved choices win, the masked key keeps the saved one, bad input is refused", () => {
  const { brain, dir } = loadBrain({ BRAIN_OLLAMA_URL: "http://10.0.0.5:11434", BRAIN_OLLAMA_API_KEY: "keep-me" });
  const settings = brain.settings;
  settings.saveSettings({ mode: "local", apiKey: "********", concurrency: 99, model: "llama3.1:8b" });
  assert.equal(settings.cfg.mode, "local");
  assert.equal(settings.cfg.apiKey, "keep-me");
  assert.equal(settings.cfg.concurrency, 16);
  const file = JSON.parse(fs.readFileSync(path.join(dir, "brain-settings.json"), "utf8"));
  assert.equal(file.model, "llama3.1:8b");
  assert.throws(() => settings.saveSettings({ mode: "remote", remoteUrl: "not a url" }), /http/);
  settings.loadSettings();
  assert.equal(settings.cfg.model, "llama3.1:8b");
});

test("brain settings: testing an unreachable server says why", async () => {
  const { brain } = loadBrain({ BRAIN_OLLAMA_URL: "" });
  const result = await brain.settings.testServer({ mode: "remote", remoteUrl: "http://127.0.0.1:1" });
  assert.equal(result.ok, false);
  assert.ok(result.error);
  assert.deepEqual(await brain.settings.testServer({ mode: "remote", remoteUrl: "" }).then((r) => r.ok), false);
});

test("compose: the local Ollama is optional (profiles), GPU variant answers to the same name", () => {
  const text = fs.readFileSync(path.join(__dirname, "../addons/playerbots/compose.override.yaml"), "utf8");
  assert.match(text, /playerbots-ollama:\n    profiles: \["local-brain"\]/);
  assert.match(text, /playerbots-ollama-gpu:\n    profiles: \["local-brain-gpu"\]/);
  assert.match(text, /aliases:\n          - playerbots-ollama/);
  assert.match(text, /user: "0:0"/);
});
