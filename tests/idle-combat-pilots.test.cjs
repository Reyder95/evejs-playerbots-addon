"use strict";

// Idle combat pilots (Luna's grilling, 2026-12-08): only about 10 of 1,700
// security and piracy pilots were on a combat job. Her answers:
//   1. a pilot in a fitted ship it lacks the skills for gets them (injectors);
//   2. the corporation repays its security and piracy pilots' losses to NPCs;
//   3. with no ship and nobody to pay: a free ship, only out of sight;
//   4. last night's paper losses are paid back once;
//   5. a loss never charges them below 5M ISK;
//   6. these rules cover security and piracy pilots only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const director = fs.readFileSync(path.join(root, "playerBotDirectorRuntime.js"), "utf8");
const operations = fs.readFileSync(path.join(root, "playerBotOperationRuntime.js"), "utf8");
const sliceFrom = (source, name) => source.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\r?\\n`))[0];

function loadIsolated(filePath, mocks = {}) {
  const filename = path.resolve(filePath);
  const source = fs.readFileSync(filename, "utf8");
  const mod = { exports: {} };
  const realRequire = Module.createRequire(filename);
  const fakeRequire = (id) => (Object.hasOwn(mocks, id) ? mocks[id] : realRequire(id));
  fakeRequire.resolve = realRequire.resolve;
  new vm.Script(Module.wrap(source), { filename }).runInThisContext()(mod.exports, fakeRequire, mod, filename, path.dirname(filename));
  return mod.exports;
}

// ------------------------------------------------------------- director

function loadRearm(context) {
  const names = ["idleCombatRules", "remember", "readinessSlot", "readyCurrentShip", "freeCombatShipEnabled", "freeCombatShip", "chooseRearmAssignment"];
  const code = `const READY_SHIP_RETRY_MS = 30 * 60_000; const FREE_SHIP_RETRY_MS = 60 * 60_000;
const readyShipTried = new Map(); const readyShipRunning = new Map(); const freeShipGiven = new Map(); const readyPace = { windowAt: 0, used: 0 };
${names.map((name) => sliceFrom(director, name)).join("\n")}
({ chooseRearmAssignment, readyCurrentShip, freeCombatShip, readyShipTried, readyShipRunning, freeShipGiven, readyPace, readinessSlot })`;
  return vm.runInNewContext(code, {
    Number, String, Boolean, Set, Map, Promise, process: { env: {} },
    upgradeCoolingDown: () => false,
    peekDirectorOperation: () => null,
    getDirectorUpgradeMinBalance: (_ops, _bot, rung) => Number(rung.minBalance) || 0,
    hubStationFor: () => 60003760,
    ...context,
  });
}

const security = { characterID: 140000907, characterName: "Shiro Pashanen", corporationID: 7, specialty: "security" };
const enforcer = { name: "Enforcer Security", hullTypeID: 78366, minBalance: 25_000_000 };

function modules({ prepare, gmPlan = () => null, simulate = true, readinessOn = true } = {}) {
  const calls = { prepare: [], gmPlan: [], notes: [] };
  const table = {
    "./playerBotShipReadinessRuntime": { enabled: () => readinessOn, prepare: (...args) => { calls.prepare.push(args); return prepare ? prepare(...args) : Promise.resolve({ ready: true, injectors: 3 }); } },
    "./playerBotGmOutfitRuntime": { enabled: () => true, plan: (bot, options) => { calls.gmPlan.push(options); return gmPlan(bot, options); } },
    "./playerBotFidelityRuntime": { shouldSimulate: () => simulate },
    "./playerBotFeatureLog": { note: (...args) => calls.notes.push(args) },
    "./playerBotCorpShipStockRuntime": { issue: () => null },
  };
  return { calls, require: (id) => table[id] || {} };
}

test("a pilot in a fitted ship it lacks the skills for gets injectors where it sits, not a 25M ISK purchase", async () => {
  let finish;
  const mods = modules({ prepare: () => new Promise((resolve) => { finish = resolve; }) });
  const { chooseRearmAssignment, readyShipRunning } = loadRearm({
    require: mods.require,
    readSharedCharacterRecord: () => ({ stationID: 60009999, solarSystemID: 30004759 }),
    corpHeadquartersStation: () => 60002222,
    getCharacterWallet: () => ({ balance: 0 }),
  });
  const ops = { skillBlockedRung: () => enforcer, boardHangarCombatShip: () => 0, hasRoleShipFit: () => false, nextShipUpgrade: () => enforcer };
  const reasons = new Map();
  assert.equal(chooseRearmAssignment(security, "security", ops, { skipReasons: reasons }), null, "waits where it is: no trip to headquarters");
  assert.equal(reasons.get(security.characterID), "training for its Enforcer Security (skill injectors)");
  await Promise.resolve();
  assert.equal(mods.calls.prepare.length, 1);
  assert.equal(mods.calls.prepare[0][1], enforcer);
  assert.equal(mods.calls.prepare[0][2].stationID, 60009999);
  // While the injectors are bought it keeps waiting, without a second purchase.
  assert.equal(chooseRearmAssignment(security, "security", ops, { skipReasons: reasons }), null);
  assert.equal(mods.calls.prepare.length, 1);
  finish({ ready: true, injectors: 3 });
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  assert.equal(readyShipRunning.size, 0);
  assert.equal(mods.calls.notes[0][0], "readiness");
  assert.equal(mods.calls.notes[0][1], "trained");
  // Checked at most once per 30 minutes: next pass it carries on with the rearm path.
  assert.deepEqual({ ...chooseRearmAssignment(security, "security", ops, { skipReasons: reasons }) }, { kind: "relocate", stationID: 60002222, rearm: true });
});

test("no skills gap (or readiness off, or not a security/piracy pilot): the rearm path is unchanged", () => {
  const base = { readSharedCharacterRecord: () => ({ stationID: 60009999 }), corpHeadquartersStation: () => 60002222, getCharacterWallet: () => ({ balance: 0 }) };
  const ops = { skillBlockedRung: () => null, hasRoleShipFit: () => false };
  const none = modules();
  assert.equal(loadRearm({ ...base, require: none.require }).chooseRearmAssignment(security, "security", ops).kind, "relocate");
  const off = modules({ readinessOn: false });
  assert.equal(loadRearm({ ...base, require: off.require }).chooseRearmAssignment(security, "security", { ...ops, skillBlockedRung: () => enforcer }).kind, "relocate");
  assert.equal(off.calls.prepare.length, 0);
  const sov = modules();
  assert.equal(loadRearm({ ...base, require: sov.require }).readyCurrentShip({ ...security, specialty: "sovereignty" }, "sovereignty", { skillBlockedRung: () => enforcer }), "");
  assert.equal(sov.calls.prepare.length, 0);
});

test("no ship and nobody can pay: a free ship from its ladder out of sight; near players it waits", () => {
  const base = { readSharedCharacterRecord: () => ({ stationID: 60002222, solarSystemID: 30004759 }), corpHeadquartersStation: () => 60002222,
    getCharacterWallet: () => ({ balance: 1_000_000 }) };
  const ops = { skillBlockedRung: () => null, boardHangarCombatShip: () => 0, hasRoleShipFit: () => false, nextShipUpgrade: () => enforcer, corpShipAllowance: () => 0 };
  const away = modules({ simulate: true });
  const free = loadRearm({ ...base, require: away.require }).chooseRearmAssignment({ ...security, specialty: "piracy" }, "piracy", ops);
  assert.equal(free.kind, "gm-outfit");
  assert.deepEqual({ ...free.plan }, { role: "piracy", rung: enforcer, stationID: 60002222, free: true });
  assert.equal(away.calls.gmPlan[0].lastResort, false, "GM assistance follows the out-of-sight rule for security and piracy");

  const near = modules({ simulate: false });
  const reasons = new Map();
  assert.equal(loadRearm({ ...base, require: near.require }).chooseRearmAssignment(security, "security", ops, { skipReasons: reasons }), null);
  assert.equal(reasons.get(security.characterID), "waiting at headquarters for a combat ship (1,000,000 of 25,000,000 ISK for a Enforcer Security)");
});

test("corp help counts only toward doctrine ships, so a broke pilot gets the free ship instead of a failing upgrade", () => {
  const base = { readSharedCharacterRecord: () => ({ stationID: 60002222, solarSystemID: 30004759 }), corpHeadquartersStation: () => 60002222,
    getCharacterWallet: () => ({ balance: 0 }) };
  const ops = { skillBlockedRung: () => null, boardHangarCombatShip: () => 0, hasRoleShipFit: () => false, corpShipAllowance: () => 100_000_000,
    findUpgradeMarketStation: () => 60003760 };
  const away = modules({ simulate: true });
  const styled = loadRearm({ ...base, require: away.require }).chooseRearmAssignment(security, "security", { ...ops, nextShipUpgrade: () => enforcer });
  assert.equal(styled.kind, "gm-outfit", "not a doctrine ship: the allowance does not count");
  assert.equal(styled.plan.free, true);
  const doctrine = { ...enforcer, doctrine: true };
  const funded = loadRearm({ ...base, require: modules({ simulate: true }).require }).chooseRearmAssignment(security, "security", { ...ops, nextShipUpgrade: () => doctrine });
  assert.equal(funded.kind, "upgrade");
});

test("a free ship at most once an hour per pilot, and EVEJS_PLAYER_BOTS_FREE_COMBAT_SHIP=0 turns it off", () => {
  const mods = modules({ simulate: true });
  const loaded = loadRearm({ require: mods.require, readSharedCharacterRecord: () => ({}), corpHeadquartersStation: () => 0, getCharacterWallet: () => ({}) });
  const character = { solarSystemID: 30004759 };
  assert.equal(loaded.freeCombatShip(security, "security", enforcer, 60002222, character, 1e12).kind, "gm-outfit");
  assert.equal(loaded.freeCombatShip(security, "security", enforcer, 60002222, character, 1e12 + 59 * 60_000), null);
  assert.equal(loaded.freeCombatShip(security, "security", enforcer, 60002222, character, 1e12 + 61 * 60_000).kind, "gm-outfit");
  const off = vm.runInNewContext(`${sliceFrom(director, "freeCombatShipEnabled")}\nfreeCombatShipEnabled()`, { String, process: { env: { EVEJS_PLAYER_BOTS_FREE_COMBAT_SHIP: "0" } } });
  assert.equal(off, false);
});

test("the director fixes the skills gap before buying an upgrade for an unarmed fighter", () => {
  const start = director.indexOf("const unarmedFighter =");
  const block = director.slice(start, director.indexOf("const combatUpgradeEarned", start));
  assert.match(block, /if \(unarmedFighter\) \{\s*const training = typeof readyCurrentShip === "function" \? readyCurrentShip\(bot, role, operationRuntime\)/);
  assert.match(block, /return null;/);
});

// ------------------------------------------------------------- skillBlockedRung

test("skillBlockedRung: the job's fit is on the ship but its skills are not; usable fits and missing modules don't count", () => {
  const code = `${sliceFrom(operations, "shipMatchesRungModules")}\n${sliceFrom(operations, "skillBlockedRung")}\n({ skillBlockedRung })`;
  const fitted = [{ typeID: 1 }, { typeID: 2 }, { typeID: 2 }];
  let usable = false;
  let ship = { shipTypeID: 78366, shipID: 555 };
  const { skillBlockedRung } = vm.runInNewContext(code, {
    Number, Map,
    getCharacterRecord: () => ship,
    matchingRoleRungs: () => [{ name: "Enforcer", hullTypeID: 78366, moduleTypeIDs: [1, 2, 2] }],
    canUseRung: () => usable,
    fitDoctrines: () => null,
    listItemsAtLocation: () => fitted,
    require: (id) => (/liveFittingState/.test(id) ? { isFittedModuleItem: () => true, isEffectivelyOnlineModule: () => false } : {}),
  });
  assert.equal(skillBlockedRung({ characterID: 1 }, "security").name, "Enforcer", "offline modules still match");
  usable = true;
  assert.equal(skillBlockedRung({ characterID: 1 }, "security"), null, "the gap is not skills");
  usable = false;
  fitted.pop();
  assert.equal(skillBlockedRung({ characterID: 1 }, "security"), null, "a module is missing");
  ship = { shipTypeID: 670, shipID: 9 };
  assert.equal(skillBlockedRung({ characterID: 1 }, "security"), null, "a capsule");
});

// ------------------------------------------------------------- loss floor

function simWith({ balance, specialty, env = {} }) {
  const saved = process.env.EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK;
  if (env.EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK === undefined) delete process.env.EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK;
  else process.env.EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK = env.EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK;
  const debits = [];
  let killID = 9000;
  const sim = loadIsolated(path.join(root, "playerBotSimJobRuntime.js"), {
    "./playerBotGmOutfitRuntime": { priceOf: () => 8_000_000 },
    "../inventory/itemStore": { listCharacterItems: () => [] },
    "./playerBotRuntime": { getBotByCharacterID: () => ({ specialty }) },
  });
  Object.assign(sim._testing.deps, {
    characters: () => ({ peekCharacterRecord: () => ({ shipID: 50, shipTypeID: 587, corporationID: 7, solarSystemID: 30000142 }) }),
    killmails: () => ({ createKillmailRecord: () => ({ killID: (killID += 1) }) }),
    wallet: () => ({ getCharacterWallet: () => ({ balance }), adjustCharacterBalanceAsync: async (_id, delta) => { debits.push(delta); return { success: true }; } }),
  });
  return { sim, debits, restore: () => { if (saved === undefined) delete process.env.EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK; else process.env.EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK = saved; } };
}

test("a paper loss never takes a security or piracy pilot below 5M ISK; other jobs pay as before", async () => {
  const sec = simWith({ balance: 7_000_000, specialty: "security" });
  try {
    assert.equal((await sec.sim.paperLoss({ characterID: 42 }, { systemID: 30000142 })).charged, 2_000_000);
    assert.equal((await sec.sim.paperLoss({ characterID: 42, specialty: "piracy" }, { systemID: 30000142 })).charged, 2_000_000);
  } finally { sec.restore(); }
  const poor = simWith({ balance: 4_000_000, specialty: "security" });
  try {
    assert.equal((await poor.sim.paperLoss({ characterID: 42 }, { systemID: 30000142 })).charged, 0);
    assert.equal(poor.debits.length, 0);
  } finally { poor.restore(); }
  const miner = simWith({ balance: 7_000_000, specialty: "mining" });
  try { assert.equal((await miner.sim.paperLoss({ characterID: 42 }, { systemID: 30000142 })).charged, 7_000_000); } finally { miner.restore(); }
  const off = simWith({ balance: 7_000_000, specialty: "security", env: { EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK: "0" } });
  try {
    assert.equal(off.sim._testing.lossFloor(), 0);
    assert.equal((await off.sim.paperLoss({ characterID: 42 }, { systemID: 30000142 })).charged, 7_000_000);
  } finally { off.restore(); }
  const bad = simWith({ balance: 1, specialty: "security", env: { EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK: "lots" } });
  try { assert.equal(bad.sim._testing.lossFloor(), 5_000_000); } finally { bad.restore(); }
});

// ------------------------------------------------------------- corp repays NPC losses

function economyWith(specialty, { doctrine = false } = {}) {
  const calls = [];
  const econ = loadIsolated(path.join(root, "playerBotWarEconomyRuntime.js"), {
    "./playerBotFitCatalogRuntime": { assignment: (_bot, hullTypeID) => (doctrine ? { doctrine: true, hullTypeID } : null) },
    "./playerBotCapitalRuntime": { isCapitalType: () => false },
    "./playerBotRuntime": { getBotByCharacterID: () => (specialty ? { specialty } : null) },
    "../corporation/corpWalletState": {
      getCorporationWalletBalance: () => 1_000_000_000,
      adjustCorporationWalletDivisionBalanceAsync: async (_c, _d, delta) => { calls.push(["corp", delta]); return { success: true }; },
    },
    "../account/walletState": { adjustCharacterBalanceAsync: async (_id, delta) => { calls.push(["char", delta]); return { success: true }; } },
    "../../gameStore/tableRepository": { createTableRepository: () => ({ ensureTable() {}, read: () => ({ success: false }), write() {} }) },
  });
  return { econ, calls };
}

test("the corporation repays a security or piracy pilot's work-ship loss to NPCs, capped at what the pilot paid", async () => {
  const sec = economyWith("security");
  assert.equal(sec.econ.replaceLoss(42, 7, 587, 10_000_000, 3_000_000, { npcLoss: true }), 3_000_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sec.calls, [["corp", -3_000_000], ["char", 3_000_000]]);
  assert.equal(economyWith("piracy").econ.replaceLoss(42, 7, 587, 1_000_000, null, { npcLoss: true }), 1_050_000);
  assert.equal(economyWith("security").econ.replaceLoss(42, 7, 587, 1_000_000, null, { npcLoss: false }), 0, "killed by a pilot: the pilot pays");
  assert.equal(economyWith("mining").econ.replaceLoss(42, 7, 587, 1_000_000, null, { npcLoss: true }), 0, "miners: not covered");
  assert.equal(economyWith("sovereignty").econ.replaceLoss(42, 7, 587, 1_000_000, null, { npcLoss: true }), 0, "sovereignty: not covered");
  assert.equal(economyWith("mining", { doctrine: true }).econ.replaceLoss(42, 7, 587, 1_000_000, null), 1_050_000, "doctrine ships as before");
});

test("an NPC killer is no pilot, or an NPC character ID below 90,000,000", () => {
  const { econ } = economyWith("security");
  assert.equal(econ.npcKiller(0), true);
  assert.equal(econ.npcKiller(3_008_416), true);
  assert.equal(econ.npcKiller(140_000_123), false);
  const recordLoss = fs.readFileSync(path.join(root, "playerBotWarEconomyRuntime.js"), "utf8");
  assert.match(recordLoss, /replaceLoss\(victimCharacterID, corporationID, shipTypeID, value, refundCap, \{ npcLoss: npcKiller\(killerCharacterID\) \}\)/);
});

// ------------------------------------------------------------- free ship, no charge

test("a free combat ship is outfitted without charging anyone", async () => {
  let charged = 0;
  const gm = loadIsolated(path.join(root, "playerBotGmOutfitRuntime.js"), {
    "./playerBotFeatureLog": { note() {} },
  });
  Object.assign(gm._testing.deps, {
    wallet: () => ({ getCharacterWallet: () => ({ balance: 9_000_000 }), adjustCharacterBalanceAsync: async () => { charged += 1; return { success: true }; } }),
    skills: () => ({ grantCharacterSkillLevels() {} }),
    itemStore: () => ({ ITEM_FLAGS: { HANGAR: 4 }, grantItemsToCharacterLocation: () => ({ success: true }) }),
    operations: () => ({ requiredSkillsForType: () => [], startSeededShipUpgrade: () => ({ success: true, operation: {} }) }),
    economy: () => ({ getJitaReferencePrice: () => 5_000_000 }),
  });
  const result = await gm.outfit(security, { role: "security", rung: { ...enforcer, moduleTypeIDs: [1] }, stationID: 60002222, free: true });
  assert.equal(result.success, true);
  assert.match(result.message, /^Free combat ship: Enforcer Security/);
  assert.equal(charged, 0);
});

// ------------------------------------------------------------- overnight refund

const filetime = (ms) => String((BigInt(ms) + 11_644_473_600_000n) * 10_000n);

function refundWith({ kills, receipts, specialties, doctrineKills = [] }) {
  const paid = [];
  const notes = [];
  let row = null;
  const refund = loadIsolated(path.join(root, "playerBotLossRefundRuntime.js"));
  Object.assign(refund._testing.deps, {
    killmails: () => ({ forEachKillmailRecordDescending: (visit) => { for (const record of kills) if (visit(record) === false) return; } }),
    wallet: () => ({
      getCharacterWalletOperationReceipt: (id, key) => receipts[key] || null,
      adjustCharacterBalanceAsync: async (id, amount, options, meta) => {
        const duplicate = paid.some((entry) => entry.key === meta.idempotencyKey);
        if (!duplicate) paid.push({ id, amount, key: meta.idempotencyKey, description: options.description });
        return { success: true, duplicate };
      },
    }),
    bots: () => ({ getBotByCharacterID: (id) => (specialties[id] ? { specialty: specialties[id] } : null) }),
    economy: () => ({ npcKiller: (id) => !id || id < 90_000_000, doctrineOrCapital: (_victim, shipTypeID) => doctrineKills.includes(shipTypeID) }),
    feature: () => ({ note: (...args) => notes.push(args) }),
    repo: () => ({ ensureTable() {}, read: () => (row ? { success: true, data: JSON.parse(JSON.stringify(row)) } : { success: false }), write: (_t, _r, value) => { row = JSON.parse(JSON.stringify(value)); } }),
  });
  return { refund, paid, notes, row: () => row };
}

test("the overnight refund pays security and piracy pilots back what each NPC paper loss charged, once", async () => {
  const start = Date.UTC(2026, 11, 8, 5, 40);
  const receipt = (amount) => ({ fingerprint: JSON.stringify({ amount: -amount }) });
  const kills = [
    { killID: 9, killTime: filetime(start + 9 * 3_600_000), victimCharacterID: 1, finalCharacterID: null, victimShipTypeID: 587 }, // after the window
    { killID: 8, killTime: filetime(start + 3_600_000), victimCharacterID: 1, finalCharacterID: null, victimShipTypeID: 587 },
    { killID: 7, killTime: filetime(start + 3_000_000), victimCharacterID: 2, finalCharacterID: 3_008_416, victimShipTypeID: 587 }, // piracy, NPC character
    { killID: 6, killTime: filetime(start + 2_000_000), victimCharacterID: 3, finalCharacterID: null, victimShipTypeID: 587 }, // miner
    { killID: 5, killTime: filetime(start + 1_000_000), victimCharacterID: 1, finalCharacterID: 140_000_500, victimShipTypeID: 587 }, // a pilot's kill
    { killID: 4, killTime: filetime(start + 900_000), victimCharacterID: 1, finalCharacterID: null, victimShipTypeID: 11_999 }, // doctrine hull
    { killID: 3, killTime: filetime(start + 600_000), victimCharacterID: 2, finalCharacterID: null, victimShipTypeID: 587 }, // no receipt
    { killID: 2, killTime: filetime(start - 60_000), victimCharacterID: 1, finalCharacterID: null, victimShipTypeID: 587 }, // before the window
  ];
  const receipts = {
    "playerbots.sim-loss:1:8": receipt(12_000_000), "playerbots.sim-loss:2:7": receipt(4_500_000),
    "playerbots.sim-loss:3:6": receipt(1_000_000), "playerbots.sim-loss:1:5": receipt(9_000_000),
    "playerbots.sim-loss:1:4": receipt(9_000_000), "playerbots.sim-loss:1:2": receipt(9_000_000),
  };
  const { refund, paid, notes, row } = refundWith({ kills, receipts, specialties: { 1: "security", 2: "piracy", 3: "mining" }, doctrineKills: [11_999] });
  refund._testing.reset({ windowEndMs: start + 8 * 3_600_000, done: false, paid: 0, isk: 0, skipped: 0, queue: null });
  assert.equal(await refund.maybeRun(Date.now() + 11 * 60_000), true);
  assert.deepEqual(paid.map(({ id, amount, key }) => [id, amount, key]), [
    [1, 12_000_000, "playerbots.refund-20261208:8"],
    [2, 4_500_000, "playerbots.refund-20261208:7"],
  ]);
  assert.equal(row().done, true);
  assert.equal(row().paid, 2);
  assert.equal(row().isk, 16_500_000);
  assert.equal(row().skipped, 2, "the doctrine hull and the loss with no receipt");
  assert.ok(notes.some(([feature, event]) => feature === "refund" && event === "paid"));
  assert.ok(notes.some(([feature, event]) => feature === "refund" && event === "finished"));
  // Never again, even after a restart (the row is read back).
  refund._testing.reset(null);
  assert.equal(await refund.maybeRun(Date.now() + 11 * 60_000), false);
  assert.equal(paid.length, 2);
});

test("the refund waits for the roster to load and can be turned off", async () => {
  const { refund, paid } = refundWith({ kills: [], receipts: {}, specialties: {} });
  assert.equal(await refund.maybeRun(Date.now()), false, "not in the first 10 minutes");
  process.env.EVEJS_PLAYER_BOTS_OVERNIGHT_REFUND = "0";
  try { assert.equal(await refund.maybeRun(Date.now() + 11 * 60_000), false); } finally { delete process.env.EVEJS_PLAYER_BOTS_OVERNIGHT_REFUND; }
  assert.equal(paid.length, 0);
  assert.equal(refund._testing.killTimeMs({ killTime: filetime(1_700_000_000_000) }), 1_700_000_000_000);
});

test("the reaction loop runs the refund on its beat", () => {
  const loop = fs.readFileSync(path.join(root, "playerBotReactionLoop.js"), "utf8");
  assert.match(loop, /require\("\.\/playerBotLossRefundRuntime"\)\.maybeRun\(now\)\.catch/);
});

// ------------------------------------------------------------- pace (d79)

test("GM outfits and free ships share a server-wide pace of 4 a minute", () => {
  const gm = loadIsolated(path.join(root, "playerBotGmOutfitRuntime.js"));
  delete process.env.EVEJS_PLAYER_BOTS_GM_OUTFITS_PER_MINUTE;
  const t0 = 5e12;
  assert.equal([1, 2, 3, 4, 5].map(() => gm.takeSlot(t0)).join(), "true,true,true,true,false");
  assert.equal(gm.haveSlot(t0 + 59_000), false);
  assert.equal(gm.takeSlot(t0 + 60_000), true, "a new minute");
  process.env.EVEJS_PLAYER_BOTS_GM_OUTFITS_PER_MINUTE = "0";
  try { assert.equal(Array.from({ length: 50 }, () => gm.takeSlot(t0 + 60_000)).every(Boolean), true, "0 lifts the limit"); }
  finally { delete process.env.EVEJS_PLAYER_BOTS_GM_OUTFITS_PER_MINUTE; }
});

test("a free ship waits when the minute's outfits are used up", () => {
  let slots = 0;
  const mods = modules({ simulate: true });
  const base = mods.require;
  const loaded = loadRearm({ require: (id) => (id === "./playerBotGmOutfitRuntime" ? { takeSlot: () => (slots -= 1) >= 0 } : base(id)),
    readSharedCharacterRecord: () => ({}), corpHeadquartersStation: () => 0, getCharacterWallet: () => ({}) });
  assert.equal(loaded.freeCombatShip(security, "security", enforcer, 60002222, { solarSystemID: 1 }, 1e12), null);
  assert.equal(loaded.freeShipGiven.size, 0, "not marked: it gets its turn later");
  slots = 1;
  assert.equal(loaded.freeCombatShip(security, "security", enforcer, 60002222, { solarSystemID: 1 }, 1e12).kind, "gm-outfit");
});

test("injector purchases are paced at 6 a minute, and a fit given up lately is not retried", async () => {
  const mods = modules();
  const loaded = loadRearm({ require: mods.require, readSharedCharacterRecord: () => ({ stationID: 1 }), corpHeadquartersStation: () => 0, getCharacterWallet: () => ({}) });
  const ops = { skillBlockedRung: () => enforcer };
  const reasons = Array.from({ length: 8 }, (_, i) => loaded.readyCurrentShip({ ...security, characterID: 500 + i }, "security", ops, 7e12));
  assert.equal(reasons.filter(Boolean).length, 6);
  assert.equal(loaded.readyShipTried.size, 6, "the two over the pace are not marked tried");
  const given = modules();
  given.require("./playerBotShipReadinessRuntime").pickable = () => false;
  const held = loadRearm({ require: given.require, readSharedCharacterRecord: () => ({}), corpHeadquartersStation: () => 0, getCharacterWallet: () => ({}) });
  assert.equal(held.readyCurrentShip(security, "security", ops, 7e12), "");
  assert.equal(given.calls.prepare.length, 0);
});
