"use strict";

// Builders work at their corporation's engineering complex (Indra,
// 2026-12-06): the complex nearest headquarters with a manufacturing plant
// online is the industry hub; none yet means the builders wait.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const dir = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const engineering = require(path.join(dir, "playerBotEngineeringRuntime.js"));
const chains = require(path.join(dir, "playerBotIndustryChainRuntime.js"));

function world({ structures, online = new Set(), routes = {} }) {
  const d = engineering._testing.deps;
  d.structures = () => ({
    listOwnedStructures: (corp) => structures.filter((s) => s.ownerCorpID === corp),
    isDockingServiceOnline: (s) => s.docking !== false,
  });
  d.constants = () => ({ STRUCTURE_SERVICE_STATE: { ONLINE: 1 } });
  d.modules = () => ({
    getStructureServiceIDsForModuleType: (typeID) => (typeID === 35878 ? [7] : []),
    listOnlineStructureServiceModules: (id) => (online.has(id) ? [{ typeID: 35878 }] : []),
  });
  d.deposit = () => ({ resolveDepot: () => ({ stationID: 60003760 }) });
  d.world = () => ({ getStationByID: (id) => (id === 60003760 ? { solarSystemID: 30000142 } : null), getStructureByID: () => null });
  d.space = () => ({ findStargateRoute: (from, to) => ({ success: true, systemIDs: Array.from({ length: (routes[to] ?? 9) + 1 }, (_, i) => i) }) });
  engineering.forget();
}

test("the complex is the corporation's own Raitaru/Azbel/Sotiyo nearest headquarters with manufacturing online", () => {
  world({
    structures: [
      { structureID: 1, ownerCorpID: 10, typeID: 35825, solarSystemID: 30000144, hasQuantumCore: true, serviceStates: { 7: 1 } },
      { structureID: 2, ownerCorpID: 10, typeID: 35826, solarSystemID: 30000142, hasQuantumCore: true, serviceStates: { 7: 1 } },
      { structureID: 3, ownerCorpID: 10, typeID: 35832, solarSystemID: 30000142, hasQuantumCore: true, serviceStates: { 7: 1 } }, // Astrahus: not a complex
      { structureID: 4, ownerCorpID: 10, typeID: 35825, solarSystemID: 30000142, hasQuantumCore: true, serviceStates: {} }, // no module online
    ],
    online: new Set([1, 2, 3]),
    routes: { 30000144: 2 },
  });
  assert.equal(engineering.complexFor(10).structureID, 2, "the one in the headquarters system wins");
  assert.equal(engineering.hasComplex(10), true);
  assert.equal(engineering.complexFor(11), null);
  assert.equal(engineering.hasComplex(11), false);
});

test("a complex without its manufacturing plant online, or without a core, is not a hub (it is still owned: none is bought)", () => {
  world({ structures: [{ structureID: 4, ownerCorpID: 10, typeID: 35825, solarSystemID: 30000142, hasQuantumCore: false, serviceStates: { 7: 1 } }], online: new Set([4]) });
  assert.equal(engineering.complexFor(10), null);
  assert.equal(engineering.hasComplex(10), true);
});

test("a bot-run corporation's industry hub is its complex; with none, there is no plan and the reason says so", () => {
  const d = chains._testing.deps;
  const saved = { ...d };
  chains._testing.reset();
  const rows = new Map();
  chains._testing.setRepo({ ensureTable() {}, read: (t, k) => (rows.has(k) ? { success: true, data: rows.get(k) } : { success: false }), write: (t, k, v) => { rows.set(k, v); return { success: true }; } });
  try {
    d.corporations = () => ({ getCorporationRecord: () => ({ ceoID: 9, isNPC: false }) });
    d.bots = () => ({ hasBotProfile: () => true, listBots: () => [] });
    d.engineering = () => ({ complexFor: () => null });
    assert.equal(chains.hasWork(10), false, "no complex: no work for the builders");
    assert.match(fs.readFileSync(path.join(dir, "playerBotIndustryChainRuntime.js"), "utf8"), /No engineering complex with a manufacturing plant online yet/);
    d.engineering = () => ({ complexFor: () => ({ structureID: 1035000000001 }) });
    d.corpRuntime = () => ({ getCorporationOffices: () => [] });
    chains._testing.memory.noPlan.clear();
    assert.equal(chains.hasWork(10), true, "a complex without an office: a builder goes to open it");
  } finally {
    Object.assign(d, saved);
    chains._testing.reset();
  }
});
