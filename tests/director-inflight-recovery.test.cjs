"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const directorProcess = require("../integration/server/server/src/services/playerbots/playerBotDirectorProcessRuntime");
const { createPlanner } = require("../integration/server/server/src/services/playerbots/playerBotDirectorPlanner");

for (const [label, runDirector, message] of [
  ["throws", () => { throw new Error("boom sync"); }, "boom sync"],
  ["rejects", async () => { throw new Error("boom async"); }, "boom async"],
]) {
  test(`director execute reports failed outcomes and clears inFlight when runDirector ${label}`, async (t) => {
    const { deps, state, execute } = directorProcess._testing;
    const totals = { batches: 0, tried: 0, assigned: 0, nothing: 0, failed: 0, skipped: 0 };
    const planner = createPlanner({ random: () => 0.5 });
    const now = Date.now();
    const ids = planner.plan({
      now, tickSeconds: 5, maxOnline: 10, working: 0,
      idle: [1, 2].map((id) => ({ id, specialty: "mining", corporationID: 10 })),
    });
    assert.equal(ids.length, 2);
    assert.equal(planner.status().inFlight, 2);
    const sent = [];
    t.mock.method(deps, "bots", () => ({
      getPlanningRoster: () => ids.map((characterID) => ({ characterID })),
    }));
    t.mock.method(deps, "director", () => ({ runDirector }));
    const previousState = { child: state.child, lastError: state.lastError, lastBatch: state.lastBatch, totals: state.totals };
    t.after(() => Object.assign(state, previousState));
    Object.assign(state, {
      totals,
      child: {
        connected: true,
        send(payload) {
          sent.push(payload);
          if (payload.type === "results") planner.report(payload.results, payload.now);
        },
      },
    });

    await execute(ids);

    const reason = `execute error: ${message}`.slice(0, 140);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, "results");
    assert.deepEqual(sent[0].results, ids.map((id) => ({ id, outcome: "failed", reason })));
    assert.equal(planner.status().inFlight, 0);
    assert.equal(state.lastError, `execute: ${message}`);
    assert.equal(state.lastBatch.failed, ids.length);
    assert.deepEqual(state.totals, { batches: 1, tried: 2, assigned: 0, nothing: 0, failed: 2, skipped: 0 });
  });
}
