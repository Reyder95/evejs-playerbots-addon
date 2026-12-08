"use strict";

// Freight board, corporation hangars and the 24-hour history behind the
// dashboard's graphs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const cargo = require(path.join(dir, "playerBotCargoViewRuntime.js"));

test("freight: items grouped by type, valued at the reference price, most valuable first", () => {
  const { deps, group, reset } = cargo._testing;
  const saved = { registry: deps.registry, economy: deps.economy };
  deps.registry = () => ({ resolveItemByTypeID: (id) => ({ 34: { name: "Tritanium", volume: 0.01 }, 44992: { name: "PLEX", volume: 0.01 } })[id] });
  deps.economy = () => ({ getJitaReferencePrice: (id) => ({ 34: 5, 44992: 5_000_000 })[id] || 0 });
  try {
    reset();
    const rows = group([{ typeID: 34, stacksize: 1000 }, { typeID: 34, stacksize: 500 }, { typeID: 44992, stacksize: 2 }]);
    assert.deepEqual(rows.map((row) => [row.name, row.quantity, row.value]), [["PLEX", 2, 10_000_000], ["Tritanium", 1500, 7500]]);
    assert.equal(rows[1].volume, 15);
  } finally {
    Object.assign(deps, saved);
    reset();
  }
});

test("freight and history are served to the dashboard", () => {
  const api = fs.readFileSync(path.join(dir, "playerBotAddonApiRuntime.js"), "utf8");
  for (const route of ["/v1/dashboard/history", "/v1/dashboard/freight", "/v1/dashboard/corp-hangars"]) assert.ok(api.includes(route), route);
  const proxy = fs.readFileSync(path.join(__dirname, "../addons/playerbots/dashboard-server.js"), "utf8");
  for (const route of ["/api/history", "/api/freight", "/api/corp-hangars"]) assert.ok(proxy.includes(route), route);
  const space = fs.readFileSync(path.join(dir, "playerBotSpaceRuntime.js"), "utf8");
  assert.match(space, /playerBotHistoryRuntime"\)\.start\(\)/);
});

test("history keeps 24 hours of minute samples", () => {
  const history = require(path.join(dir, "playerBotHistoryRuntime.js"));
  const out = history.history();
  assert.equal(out.everyMs, 60_000);
  assert.ok(Array.isArray(out.samples));
});
