"use strict";
// Memory relief: above the heap mark, EveJS's unbounded per-character caches are dropped.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const root = process.env.EVEJS_ROOT;
const file = root && path.join(root, "server/src/services/playerbots/playerBotMemoryKeeper.js");
const ready = Boolean(file && fs.existsSync(file));

test("above the mark the skill maps and docked bots' fitting snapshots are dropped, at most every ten minutes", { skip: !ready }, () => {
  delete require.cache[require.resolve(file)];
  const keeper = require(file);
  const { deps } = keeper._testing;
  const world = { percent: 50, cleared: 0, dropped: [] };
  deps.heap = () => world.percent;
  deps.skills = () => ({ clearCachedCharacterSkillMaps: () => { world.cleared += 1; } });
  deps.fitting = () => ({ invalidateShipFittingSnapshot: (characterID, shipID, options) => { world.dropped.push(`${characterID}:${shipID}:${options.assumeActiveShipModules ? "active" : "passive"}`); return options.assumeActiveShipModules ? {} : null; } });
  deps.bots = () => ({ listBots: () => [{ characterID: 1 }, { characterID: 2 }, { characterID: 3 }] });
  deps.characters = () => ({ getCharacterRecord: (id) => ({ shipID: id === 3 ? 0 : id * 100 }) });
  deps.space = () => ({ getBotPresenceInfo: (bot) => ({ inSpace: bot.characterID === 2 }) });
  deps.logger = () => ({ warn() {} });
  keeper._testing.reset();
  assert.equal(keeper.check(1_000_000), false, "50% is fine");
  world.percent = 91;
  assert.equal(keeper.check(1_000_000), true);
  assert.equal(world.cleared, 1);
  assert.deepEqual(world.dropped, ["1:100:active", "1:100:passive"], "the pilot in space keeps its snapshot; no ship, nothing to drop");
  assert.equal(keeper.status().snapshotsDropped, 1);
  assert.equal(keeper.check(1_000_000 + 5 * 60_000), false, "not again within ten minutes");
  assert.equal(keeper.check(1_000_000 + 11 * 60_000), true);
  const saved = process.env.EVEJS_PLAYER_BOTS_MEMORY_KEEPER;
  process.env.EVEJS_PLAYER_BOTS_MEMORY_KEEPER = "0";
  try { assert.equal(keeper.check(1_000_000 + 60 * 60_000), false); } finally { if (saved === undefined) delete process.env.EVEJS_PLAYER_BOTS_MEMORY_KEEPER; else process.env.EVEJS_PLAYER_BOTS_MEMORY_KEEPER = saved; }
});
