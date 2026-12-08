"use strict";

// Ansiblex networks: a bot alliance links two of its hub systems within 5 ly
// that are far apart by gates, pays for both bridges, one pair a pass.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const ansiblex = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotAnsiblexRuntime.js"));

function setup({ ly = { "1-2": 3, "1-3": 8, "2-3": 4 }, jumps = { "1-2": 6, "1-3": 9, "2-3": 2 }, balance = 1e11, bridged = [] } = {}) {
  const d = ansiblex._testing.deps;
  const deployed = [];
  const paid = [];
  d.sov = () => ({ listAllianceSystems: () => [1, 2, 3], getSystemState: (id) => ({ infrastructureHubID: 900 + id, allianceID: 77, corporationID: 10 }) });
  d.flex = () => ({ listFlexStructuresByKind: (id) => (bridged.includes(id) ? [{}] : []),
    deploySovereigntyFlexStructure: (session, kind, options) => { deployed.push([options.solarSystemID, options.destinationSolarsystemID]); return { success: true }; } });
  d.capacitor = () => ({ getClientLightYearDistance: (a, b) => ly[`${Math.min(a, b)}-${Math.max(a, b)}`] ?? null });
  d.space = () => ({ findStargateRoute: (a, b) => ({ success: true, gates: Array(jumps[`${Math.min(a, b)}-${Math.max(a, b)}`] || 0).fill({}) }) });
  d.styles = () => ({ isBotCorporation: () => true });
  d.outfit = () => ({ priceOf: () => 1_000_000_000 });
  d.corpWallet = () => ({ getCorporationWalletBalance: () => balance, adjustCorporationWalletDivisionBalance: (c, div, amount) => { paid.push(amount); return { success: true }; } });
  d.story = () => ({ record() {} });
  d.logger = () => ({ info() {}, warn() {} });
  ansiblex._testing.reset();
  return { deployed, paid };
}

test("links the in-range pair that saves the most jumps, both ways, and the corporation pays", async () => {
  const { deployed, paid } = setup();
  const result = await ansiblex.tick([77], Date.now(), { force: true });
  assert.equal(result.pairs, 1);
  assert.deepEqual(deployed, [[1, 2], [2, 1]], "1-3 is out of range, 2-3 saves too little");
  assert.deepEqual(paid, [-2_000_000_000]);
});

test("a corporation that cannot pay, or systems already bridged, get none", async () => {
  let run = setup({ balance: 1_000 });
  assert.equal((await ansiblex.tick([77], Date.now(), { force: true })).pairs, 0);
  assert.equal(run.deployed.length, 0);
  run = setup({ bridged: [1] });
  assert.equal((await ansiblex.tick([77], Date.now(), { force: true })).pairs, 0, "1 has a bridge; 2-3 saves too little");
});
