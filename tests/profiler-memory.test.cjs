"use strict";

// Profiler: the auto CPU profile fires when lag is high for most of 5
// minutes (bursty lag must not reset it), and the heap summary sums live
// allocations by the playerbots code that owns them.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const profiler = require("../integration/server/server/src/services/playerbots/playerBotProfilerRuntime");

test("heap summary: bytes go to the innermost playerbots frame, else the innermost server frame", () => {
  const frame = (functionName, url, lineNumber = 0) => ({ functionName, url, lineNumber });
  const profile = { head: { callFrame: frame("(root)", ""), selfSize: 0, children: [
    { callFrame: frame("tick", "file:///app/server/src/space/runtime.js", 9), selfSize: 0, children: [
      { callFrame: frame("cache", "file:///app/server/src/services/playerbots/a.js", 4), selfSize: 2 * 1048576, children: [
        { callFrame: frame("push", "file:///app/server/src/utils/list.js", 1), selfSize: 6 * 1048576, children: [] },
      ] },
      { callFrame: frame("entity", "file:///app/server/src/space/entity.js", 2), selfSize: 4 * 1048576, children: [] },
    ] },
  ] } };
  const summary = profiler._testing.summarizeHeap(profile);
  assert.equal(summary.sampledMb, 12);
  assert.equal(summary.owners[0].key, "cache src/services/playerbots/a.js:5");
  assert.equal(summary.owners[0].mb, 8);
  assert.equal(summary.owners[1].key, "entity src/space/entity.js:3");
  assert.equal(summary.functions[0].key, "push src/utils/list.js:2");
});

test("summary of an empty profile is empty, not an error", () => {
  const summary = profiler._testing.summarizeHeap({});
  assert.equal(summary.sampledMb, 0);
  assert.deepEqual(summary.owners, []);
});
