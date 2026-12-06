"use strict";

// The installer's .env names the bots' override in COMPOSE_FILE, so a plain
// `docker compose` restart keeps the bots' API (no "fetch failed" loop).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : "python";
const addon = path.resolve(__dirname, "../addons/playerbots");

test("install: .env gets COMPOSE_FILE with the bots' override, keeping what was there", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-env-"));
  const env = path.join(dir, ".env");
  fs.writeFileSync(env, "OTHER=1\nCOMPOSE_FILE=compose.yaml:extra.yaml\n");
  const script = `import sys; sys.path.insert(0, ${JSON.stringify(addon)}); import install; install.update_env(__import__("pathlib").Path(${JSON.stringify(env)}))`;
  const run = spawnSync(python, ["-c", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const text = fs.readFileSync(env, "utf8");
  const sep = process.platform === "win32" ? ";" : ":";
  assert.match(text, /^OTHER=1$/m);
  assert.ok(text.includes(`COMPOSE_FILE=compose.yaml${sep}extra.yaml${sep}addons/playerbots/compose.override.yaml`), text);
  // Run again: no second copy of the override.
  spawnSync(python, ["-c", script]);
  assert.equal((fs.readFileSync(env, "utf8").match(/compose\.override\.yaml/g) || []).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
