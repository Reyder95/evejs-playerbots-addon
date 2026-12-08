"use strict";

// kroryan#50: provisionRoster() counted pilots with a variable whose
// declaration was lost in a merge; the strict-mode ReferenceError stopped
// every pass after its first pilot. Every counter the runtime increments
// must be declared.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("every counter provisioning increments is declared", () => {
  const source = fs.readFileSync(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotProvisioningRuntime.js"), "utf8");
  const counters = new Set([...source.matchAll(/\+\+([A-Za-z_$][\w$]*)\b/g)].map((match) => match[1]));
  assert.ok(counters.has("provisionedCount"));
  for (const name of counters) {
    assert.match(source, new RegExp(`\\b(let|var|const)\\s+${name.replace(/\$/g, "\\$")}\\b`), `${name} is incremented but never declared`);
  }
});
