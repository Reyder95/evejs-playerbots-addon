"use strict";

// EveJS 261130.2: the server's heap cap comes from .env, and a save fresh from
// the schema 36 upgrade (rollback-journal mode) switches to WAL on first start
// without failing on a busy database.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const overlay = path.resolve(__dirname, "../integration/server");

test("the entrypoint passes EVEJS_SERVER_MAX_OLD_SPACE_MB to both server starts", () => {
  const text = fs.readFileSync(path.join(overlay, "docker/entrypoint.sh"), "utf8");
  assert.equal((text.match(/--max-old-space-size="\$\{EVEJS_SERVER_MAX_OLD_SPACE_MB:-8192\}"/g) || []).length, 2);
});

test("the save store retries the WAL switch while the database is busy", () => {
  const text = fs.readFileSync(path.join(overlay, "server/src/gameStore/sqliteStore.js"), "utf8");
  assert.match(text, /db\.pragma\("journal_mode = WAL"\);\s*\n?\s*break;/);
  assert.match(text, /SQLITE_BUSY/);
});

// 261130.2 refuses the old save calls in the game process; the add-on still
// asks for a save after its writes. The write has already armed the group
// save, so the call is answered as deferred (warned once) instead of throwing
// out of the bot's step and leaving it holding.
test("a sync save call in the game process is deferred to the group save, not refused", () => {
  const vm = require("node:vm");
  const text = fs.readFileSync(path.join(overlay, "server/src/gameStore/index.js"), "utf8");
  const start = text.indexOf("const deferredSaveCallsWarned");
  const end = text.indexOf("// The shutdown save", start);
  assert.ok(start > 0 && end > start);
  const warnings = [];
  const context = {
    productionOwner: true,
    PROCESS_ROLE: "world",
    log: { warn: (line) => warnings.push(line) },
    syncSaveStats: { measure: () => { throw new Error("must not save now"); } },
    flushTableSyncNow: () => { throw new Error("must not save now"); },
    flushTablesSyncNow: () => { throw new Error("must not save now"); },
  };
  vm.runInNewContext(`${text.slice(start, end)}\nthis.flushTableSync = flushTableSync; this.flushTablesSync = flushTablesSync;`, context);
  const result = context.flushTableSync("playerBots");
  assert.equal(result.success, true);
  assert.equal(result.deferred, true);
  context.flushTableSync("playerBots");
  assert.equal(context.flushTablesSync(["playerBots", "scheduledJobs"]).success, true);
  assert.equal(warnings.length, 3);
  assert.match(text, /flushTableAsync: \(table\) => \(productionOwner \? deferSaveCall\(/);
});

// Bot writes (the playerBots table and the operation history) do not wait
// for the group save; the director's finalize waited ~11 s on the history.
test("bot tables answer a durable save at once in the game process", () => {
  const text = fs.readFileSync(path.join(overlay, "server/src/gameStore/index.js"), "utf8");
  assert.match(text, /const NO_WAIT_TABLES = new Set\(\["playerBots", "playerBotOperationHistory"\]\);/);
  const body = text.slice(text.indexOf("async function flushTableDurable"), text.indexOf("function flushTablesSyncNow"));
  assert.match(body, /NO_WAIT_TABLES\.has\(table\) && productionOwner/);
  assert.match(body, /deferred: true/);
});

// A large world loads longer than Docker's health checks allow: "unhealthy"
// while the container still runs means keep waiting, not give up (the
// rebuild used to stop there and never start the add-on or the new brain).
test("the start helper keeps waiting through 'unhealthy' while the server still runs", () => {
  const text = fs.readFileSync(path.join(__dirname, "../addons/playerbots/playerbots.py"), "utf8");
  const wait = text.slice(text.indexOf("def wait_until_healthy"), text.indexOf("def warn_if_market_down"));
  assert.doesNotMatch(wait, /health"\) == "unhealthy"/);
  assert.match(wait, /state"\) in \("exited", "dead"\)/);
});
