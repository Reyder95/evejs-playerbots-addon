"use strict";

// kroryan#51: "Delete all bots" left bot corporations behind with their CEO
// alive: EveJS refuses to delete a corporation's CEO (CanNotDeleteCEO) and
// the refusal went unnoticed. The CEO now goes last and, alone, resigns so
// the game liquidates the corporation before the CEO is deleted.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

// The runtime builds its default store at load; outside a server tree it gets a stub.
const Module = require("node:module");
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "../../gameStore/tableRepository") return { createTableRepository: () => ({}) };
  return load.call(this, request, parent, isMain);
};
const reset = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotRosterResetRuntime.js"));

function world() {
  const corps = { 98000001: { corporationID: 98000001, corporationName: "Bot Corp", ceoID: 10, isNPC: false, foundingOperationID: "x" } };
  const chars = { 10: { characterID: 10, corporationID: 98000001, accountId: 1 }, 11: { characterID: 11, corporationID: 98000001, accountId: 1 } };
  const profiles = new Set([10, 11]);
  const log = [];
  const memory = { _rosterReset: null };
  reset.configure({
    repo: {
      ensureTable() {}, read: (table, key) => ({ success: true, data: memory[key.slice(1)] ?? null }),
      write: (table, key, value) => { memory[key.slice(1)] = value; return { success: true }; }, remove() {}, flushTableSync: () => ({ success: true }),
    },
    playerBots: () => ({
      listBots: () => [10, 11].filter((id) => profiles.has(id)).map((id) => ({ characterID: id, characterName: `P${id}`, corporationID: 98000001 })),
      getBotByCharacterID: (id) => (profiles.has(id) ? { characterID: id, characterName: `P${id}`, corporationID: 98000001 } : null),
      hasBotProfile: (id) => profiles.has(id),
      removeBotRecord: (id) => profiles.delete(id),
      createBotSession: (bot) => ({ characterID: bot.characterID }),
    }),
    configuration: () => ({ updateSettings: () => ({ success: true }) }),
    director: () => ({ setEnabled() {} }),
    operations: () => ({ retireOperationForRemovedPilot() {} }),
    cycles: () => ({ retireCycleForRemovedPilot() {} }),
    space: () => ({ releaseActor() {}, getActorSession: () => ({}) }),
    economy: () => ({ listOpenOrdersForOwner: () => [] }),
    characters: () => ({ getCharacterRecord: (id) => chars[id] || null, updateCharacterRecord: () => ({ success: true }) }),
    deletion: () => ({ deleteCharacter: (id) => {
      if (corps[chars[id].corporationID] && corps[chars[id].corporationID].ceoID === id && !corps[chars[id].corporationID].deleted) return { success: false, errorMsg: "CanNotDeleteCEO" };
      chars[id].isDeleted = true; chars[id].corporationID = 1000001; log.push(`deleted ${id}`); return { success: true };
    } }),
    corporations: () => ({
      getCorporationRecord: (id) => corps[id] || null,
      getCharacterIDsInCorporation: (id) => Object.values(chars).filter((c) => c.corporationID === id && !c.isDeleted).map((c) => c.characterID),
    }),
    corporationRuntime: () => ({ listCorporationMembers: () => [], updateCorporationRecord: () => ({ success: true }) }),
    registry: () => ({ Handle_ResignFromCEO: (args, session) => {
      log.push(`resign ${session.characterID} [${args}]`);
      corps[98000001].deleted = 1; chars[session.characterID].corporationID = 1000002;
      return Promise.resolve(null);
    } }),
    log: () => ({ warn() {}, info() {} }),
    schedule: () => {},
    now: () => 1_800_000_000_000,
  });
  return { corps, chars, log, memory };
}

test("Delete all bots: the CEO goes last, closes its corporation, then is deleted", async () => {
  const w = world();
  const started = reset.startReset({ confirmation: "DELETE ALL BOTS" });
  assert.equal(started.success, true);
  assert.deepEqual(w.memory._rosterReset.pending.map((entry) => entry.characterID), [11, 10], "the CEO is queued last");
  await reset._testing.runBatch();
  assert.deepEqual(w.log, ["deleted 11", "resign 10 []", "deleted 10"]);
  assert.equal(w.corps[98000001].deleted, 1, "the corporation is liquidated, not left as a ghost");
  assert.equal(w.memory._rosterReset.status, "done");
  assert.equal(w.memory._rosterReset.failures.length, 0);
});

test("a CEO with bot members still in the corporation waits instead of being 'removed' alive", async () => {
  const w = world();
  const out = await reset._testing.removePilot(10);
  assert.equal(out.success, false);
  assert.equal(out.wait, true);
  assert.equal(w.chars[10].isDeleted, undefined);
});
