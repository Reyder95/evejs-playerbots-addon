"use strict";

// Memory: EveJS caches every character's full skill map once read, and dogma
// caches keyed by it keep fitting graphs alive. Bot checks touch thousands of
// pilots, so the heap grew without end. Once a minute, the cached maps of bots
// out of space are dropped; pilots in space keep theirs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const file = path.resolve(__dirname, "../integration/server/server/src/services/playerbots/playerBotSpaceRuntime.js");

test("skill cache release: bots out of space lose their cached skill map once a minute", () => {
  const text = fs.readFileSync(file, "utf8");
  const start = text.indexOf("const SKILL_CACHE_RELEASE_MS");
  const end = text.indexOf("let lastIdleDockAt = 0;");
  const vm = require("node:vm");
  const evicted = [];
  const cached = new Set([1, 2, 3]);
  const context = {
    Date, Number, Set,
    require: () => ({ evictCachedCharacterSkillMap: (id) => { evicted.push(id); cached.delete(id); }, isCharacterSkillMapCached: (id) => cached.has(id) }),
    inSpaceActors: () => new Map([[2, 30000142]]),
    playerBots: { getPlanningRoster: () => [{ characterID: 1 }, { characterID: 2 }, { characterID: 3 }, { characterID: 4 }] },
  };
  vm.runInNewContext(`${text.slice(start, end)}\nthis.release = releaseBotSkillCaches;`, context);
  assert.equal(context.release(100_000), 2);
  assert.deepEqual(evicted, [1, 3]);
  assert.equal(context.release(130_000), 0, "not again within the minute");
  assert.match(text, /try \{ releaseBotSkillCaches\(\); \}/);
});
