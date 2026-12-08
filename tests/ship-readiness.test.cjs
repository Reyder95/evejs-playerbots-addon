"use strict";

// Ship readiness (Luna, 2026-12-07): a pilot picked for a fit it lacks the
// skills for gets them (injectors paid by the corp, then the pilot, the rest
// free), fitting implants when CPU or powergrid is short, and otherwise the
// best ship for its job it can fly.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const readiness = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotShipReadinessRuntime.js"));

const HULL = 44995; // Enforcer
const HULL_SKILL = 22761; // Recon Ships
const CORE = { "CPU Management": 3426, "Power Grid Management": 3413 };

function world(options = {}) {
  const d = readiness._testing.deps;
  const saved = { ...d };
  const skills = new Map(Object.entries(options.skills || {}).map(([id, level]) => [Number(id), { trainedSkillLevel: level, trainedSkillPoints: level * 1000, skillRank: 1 }]));
  const granted = [];
  const debts = [];
  const wallets = { corp: options.corp ?? 0, pilot: options.pilot ?? 0 };
  let fits = options.fits ?? true;
  d.operations = () => ({
    requiredSkillsForType: (typeID) => (Number(typeID) === HULL ? [[HULL_SKILL, 1]] : []),
    canUseRung: () => fits && skills.has(HULL_SKILL),
    bestFlyableRung: () => null,
    startSeededShipUpgrade: () => ({ success: true }),
  });
  d.registry = () => ({ resolveItemByName: (name) => (CORE[name] ? { success: true, match: { typeID: CORE[name] } } : { success: false }) });
  d.skills = () => ({
    getCharacterBaseSkillMap: () => skills,
    grantCharacterSkillLevels: (id, rows) => { for (const row of rows) { skills.set(row.typeID, { trainedSkillLevel: row.level, trainedSkillPoints: row.level * 1000, skillRank: 1 }); granted.push(row); } },
  });
  d.skillMath = () => ({ getSkillPointsForLevel: (rank, level) => rank * level * 100_000 });
  d.outfit = () => ({ priceOf: () => 1_000_000, costOf: () => 0 });
  d.provisioning = () => ({ DEFAULT_STARTING_CAPITAL: 0 });
  d.corpWallet = () => ({
    getCorporationWalletBalance: () => wallets.corp,
    adjustCorporationWalletDivisionBalance: (id, div, delta) => { wallets.corp += delta; return { success: true }; },
  });
  d.wallet = () => ({
    getCharacterWallet: () => ({ balance: wallets.pilot }),
    adjustCharacterBalance: (id, delta) => { wallets.pilot += delta; return { success: true }; },
  });
  d.economy = () => ({ addPilotDebt: (corp, id, amount) => debts.push(amount) });
  const implants = [];
  d.implants = () => ({ fitImplants: (bot, kind, stationID, opts) => { implants.push(kind); if (options.implantsFix) fits = true; opts.onInstalled(1); return 1; } });
  d.resources = () => ({ fitsResources: () => fits });
  return { granted, debts, wallets, implants, restore: () => { Object.assign(d, saved); readiness._testing.givenUp.clear(); } };
}

const bot = { characterID: 1, corporationID: 98000003, characterName: "Mord Ytrebo" };
const rung = { name: "Enforcer Security", hullTypeID: HULL, moduleTypeIDs: [] };

test("the fit's skills and the core at V come at once: the corp pays first (a tenth of its wallet), then the pilot, the rest free", async () => {
  const w = world({ corp: 10_000_000, pilot: 500_000 });
  const out = await readiness.prepare(bot, rung, { stationID: 60003760 });
  assert.equal(out.ready, true);
  const levels = new Map(w.granted.map((row) => [row.typeID, row.level]));
  assert.equal(levels.get(HULL_SKILL), 1);
  assert.equal(levels.get(CORE["CPU Management"]), 5);
  assert.equal(levels.get(CORE["Power Grid Management"]), 5);
  assert.ok(out.injectors >= 1);
  assert.equal(out.paid.corp, 1_000_000, "a tenth of the corporation's wallet");
  assert.equal(out.paid.pilot, 500_000);
  assert.ok(out.paid.free > 0, "what nobody can pay for is free");
  assert.deepEqual(w.debts, [1_000_000], "the corporation's part is the pilot's debt");
  assert.deepEqual(w.implants, [], "no implants when the fit fits");
  w.restore();
});

test("CPU or powergrid short after the skills: fitting implants go in and are paid for", async () => {
  const w = world({ fits: false, implantsFix: true, skills: { [HULL_SKILL]: 1, [CORE["CPU Management"]]: 5, [CORE["Power Grid Management"]]: 5 } });
  const out = await readiness.prepare(bot, rung, { stationID: 60003760 });
  assert.equal(out.ready, true);
  assert.equal(out.levels, 0, "nothing to train");
  assert.deepEqual(w.implants, ["cpu"]);
  w.restore();
});

test("a fit that still does not fit is given up: it cannot be picked again for a day", async () => {
  const w = world({ fits: false, skills: { [HULL_SKILL]: 1, [CORE["CPU Management"]]: 5, [CORE["Power Grid Management"]]: 5 } });
  const out = await readiness.prepare(bot, rung, { stationID: 60003760 });
  assert.equal(out.ready, false);
  assert.equal(readiness.pickable(bot, rung), false);
  assert.equal(readiness.pickable(bot, { hullTypeID: 1 }), true, "other ships may be picked");
  w.restore();
});

test("injectors give fewer skill points to older pilots", () => {
  const per = readiness._testing.spPerInjector;
  assert.deepEqual([per(1e6), per(10e6), per(60e6), per(90e6)], [500_000, 400_000, 300_000, 150_000]);
});
