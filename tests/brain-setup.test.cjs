"use strict";

// The Brain page's one-click setup turns on the local Ollama container by
// writing COMPOSE_PROFILES into the project's .env, keeping everything else.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { writeBrainProfile } = require(path.join(__dirname, "../addons/playerbots/dashboard-server.js"));

test("brain setup: COMPOSE_PROFILES gets the local brain profile, other lines and profiles kept", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pb-brain-")), ".env");
  fs.writeFileSync(file, "TOKEN=abc\r\nCOMPOSE_PROFILES=monitor,local-brain\r\n");
  const result = writeBrainProfile("local-brain-gpu", file);
  assert.equal(result.ok, true);
  assert.equal(fs.readFileSync(file, "utf8"), "TOKEN=abc\r\nCOMPOSE_PROFILES=monitor,local-brain-gpu\r\n");
  fs.writeFileSync(file, "TOKEN=abc\n");
  writeBrainProfile("local-brain", file);
  assert.equal(fs.readFileSync(file, "utf8"), "TOKEN=abc\nCOMPOSE_PROFILES=local-brain\n");
  assert.equal(writeBrainProfile("local-brain", "").ok, false);
});

test("brain setup: the dashboard mounts .env without ever creating it", () => {
  const compose = fs.readFileSync(path.join(__dirname, "../addons/playerbots/compose.override.yaml"), "utf8");
  assert.match(compose, /source: \.\/\.env\n\s+target: \/app\/host-env\/\.env\n\s+bind:\n\s+create_host_path: false/);
});
