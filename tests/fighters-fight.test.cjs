"use strict";

// Security and piracy pilots fly combat ships only and answer attacks; a
// pilot without a combat ship rearms at its corporation's headquarters.
// Corp mates answer every attack, by pilots or by rats.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const director = fs.readFileSync(path.join(root, "playerBotDirectorRuntime.js"), "utf8");
const slice = (name) => director.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\r?\\n`))[0];

function loadRearm(context) {
  const code = ["fighterOnly", "chooseRearmAssignment", "chooseDowntimeAssignment"].map(slice).join("\n");
  return vm.runInNewContext(`${code}\n({ fighterOnly, chooseRearmAssignment, chooseDowntimeAssignment })`, {
    Number, String, Boolean, Set, Map, process: { env: {} },
    upgradeCoolingDown: () => false,
    peekDirectorOperation: () => null,
    getDirectorUpgradeMinBalance: (_ops, _bot, rung) => Number(rung.minBalance) || 0,
    hubStationFor: () => 60003760,
    minerPatrolSystem: () => null,
    ...context,
  });
}

const bot = { characterID: 9, characterName: "Ilse", corporationID: 7, specialty: "security" };

test("fighters are security, piracy and sovereignty; the switch turns it off", () => {
  const { fighterOnly } = loadRearm({ require: () => ({}), readSharedCharacterRecord: () => ({}), corpHeadquartersStation: () => 0, getCharacterWallet: () => ({}) });
  for (const specialty of ["security", "piracy", "sovereignty"]) assert.equal(fighterOnly({ specialty }), true);
  for (const specialty of ["trade", "industry", "planetary"]) assert.equal(fighterOnly({ specialty }), false);
});

test("a pilot without a combat ship goes to headquarters first", () => {
  const { chooseRearmAssignment } = loadRearm({
    require: () => ({ enabled: () => false }),
    readSharedCharacterRecord: () => ({ stationID: 60001111, solarSystemID: 30000001 }),
    corpHeadquartersStation: () => 60002222,
    getCharacterWallet: () => ({ balance: 0 }),
  });
  assert.deepEqual({ ...chooseRearmAssignment(bot, "security", {}) }, { kind: "relocate", stationID: 60002222, rearm: true });
});

test("at headquarters it boards a combat ship from the hangar", () => {
  let fit = false;
  const ops = { boardHangarCombatShip: () => { fit = true; return 123; }, hasRoleShipFit: () => fit };
  const { chooseRearmAssignment } = loadRearm({
    require: () => ({ enabled: () => false }),
    readSharedCharacterRecord: () => ({ stationID: 60002222 }),
    corpHeadquartersStation: () => 60002222,
    getCharacterWallet: () => ({ balance: 0 }),
  });
  assert.deepEqual({ ...chooseRearmAssignment(bot, "security", ops) }, { kind: "combat", mode: "security" });
});

test("with none in the hangar: GM assistance supplies one when on", () => {
  const plan = { role: "security", stationID: 60002222 };
  const ops = { boardHangarCombatShip: () => 0, hasRoleShipFit: () => false };
  const { chooseRearmAssignment } = loadRearm({
    require: () => ({ enabled: () => true, plan: () => plan }),
    readSharedCharacterRecord: () => ({ stationID: 60002222 }),
    corpHeadquartersStation: () => 60002222,
    getCharacterWallet: () => ({ balance: 0 }),
  });
  assert.equal(chooseRearmAssignment(bot, "security", ops).kind, "gm-outfit");
});

test("GM off: the corporation helps buy the doctrine ship; with nothing to pay, the pilot waits", () => {
  const rung = { name: "Caracal", minBalance: 30_000_000, doctrine: true };
  const base = {
    require: () => ({ enabled: () => false }),
    readSharedCharacterRecord: () => ({ stationID: 60002222 }),
    corpHeadquartersStation: () => 60002222,
    getCharacterWallet: () => ({ balance: 10_000_000 }),
  };
  const funded = { boardHangarCombatShip: () => 0, hasRoleShipFit: () => false, nextShipUpgrade: () => rung,
    corpShipAllowance: () => 25_000_000, findUpgradeMarketStation: () => 60003760 };
  const upgrade = loadRearm(base).chooseRearmAssignment(bot, "security", funded);
  assert.equal(upgrade.kind, "upgrade");
  assert.equal(upgrade.marketStationID, 60003760);
  const reasons = new Map();
  const broke = { ...funded, corpShipAllowance: () => 0 };
  assert.equal(loadRearm(base).chooseRearmAssignment(bot, "security", broke, { skipReasons: reasons }), null);
  assert.equal(reasons.get(9), "waiting at headquarters for a combat ship (10,000,000 of 30,000,000 ISK for a Caracal)");
});

test("downtime: security patrols the belts where corp miners work, else camps a gate; pirates rotate camp, roam and rat", () => {
  const { chooseDowntimeAssignment } = loadRearm({ require: () => ({}), readSharedCharacterRecord: () => ({}), corpHeadquartersStation: () => 0,
    getCharacterWallet: () => ({}), minerPatrolSystem: () => ({ systemID: 30000005, stationID: 60000005 }) });
  assert.deepEqual({ ...chooseDowntimeAssignment(bot, {}) }, { kind: "combat", mode: "security", patrolSystemID: 30000005, patrolStationID: 60000005 });
  const modes = new Set();
  for (let id = 1; id <= 3; id += 1) modes.add(chooseDowntimeAssignment({ ...bot, characterID: id, specialty: "piracy" }, { hasRoleShipFit: () => true }).mode);
  assert.deepEqual([...modes].sort(), ["gate-camp", "piracy", "security"], "pilots spread over the three");
  for (let id = 1; id <= 3; id += 1) assert.notEqual(chooseDowntimeAssignment({ ...bot, characterID: id, specialty: "piracy" }, { hasRoleShipFit: () => false }).mode, "security", "no ratting fit: roam instead");
  const none = loadRearm({ require: () => ({}), readSharedCharacterRecord: () => ({}), corpHeadquartersStation: () => 0, getCharacterWallet: () => ({}) });
  assert.equal(none.chooseDowntimeAssignment(bot, {}).mode, "gate-camp");
});

test("off-job work of fighters and sovereignty pilots is released at once", () => {
  const source = fs.readFileSync(path.join(root, "playerBotDirectorProcessRuntime.js"), "utf8");
  const code = source.match(/const FIGHTER_JOBS[\s\S]*?\nfunction offJobForFighter[\s\S]*?\n}\r?\n/)[0];
  const { offJobForFighter } = vm.runInNewContext(`${code}\n({ offJobForFighter })`, { Set, String, process: { env: {} } });
  assert.equal(offJobForFighter("security", { kind: "mine" }), true);
  assert.equal(offJobForFighter("security", { kind: "trade-run" }), true);
  assert.equal(offJobForFighter("piracy", { kind: "sell" }), true);
  assert.equal(offJobForFighter("security", { kind: "combat" }), false);
  assert.equal(offJobForFighter("security", { kind: "upgrade" }), false);
  assert.equal(offJobForFighter("sovereignty", { kind: "combat" }), true);
  assert.equal(offJobForFighter("sovereignty", { kind: "sovereignty" }), false);
  assert.equal(offJobForFighter("trade", { kind: "mine" }), false);
});

function loadHelp(roster, records, extra = {}) {
  const help = require(path.join(root, "playerBotCorpHelpRuntime.js"));
  const d = help._testing.deps;
  help._testing.lastCall.clear();
  const calls = { engaged: [], undocked: [], started: [], defensive: [] };
  Object.assign(d, {
    bots: () => ({ listBots: () => roster }),
    characters: () => ({ getCharacterRecord: (id) => records[id] || {} }),
    config: () => ({ get: () => ({ enabled: true, perIncident: 3 }) }),
    operations: () => ({
      peekOperation: (id) => (extra.ops || {})[id] || null,
      hasRoleShipFit: (b) => b.armed !== false,
      setDefensiveCombatTarget: (id) => calls.defensive.push(id),
      startCombat: (name, mode, options) => { calls.started.push({ name, mode, ...options }); return { success: true }; },
    }),
    fightBack: () => ({ engage: (b) => { calls.engaged.push(Number(b.characterID)); return { engaged: true }; } }),
    space: () => ({ undock: (b) => { calls.undocked.push(Number(b.characterID)); return { success: true }; },
      findStargateRoute: (a, b) => ({ success: true, systemIDs: b === 30000001 && a === 30000002 ? [a, b] : [a, 1, 2, 3, b] }) }),
    worldData: () => ({ getStationsForSystem: () => [{ stationID: 60000001 }] }),
    logger: () => ({ info() {} }),
    later: () => null,
    // Rats by default; a test of a pilot attacker passes its own legality.
    policy: () => ({ isPirateNpc: (entity) => !entity.session, resolveEntityCharacterID: (entity) => Number(entity.characterID) || 0 }),
    crimewatch: () => ({ isCharacterCriminal: (id) => (extra.criminals || []).includes(id), isCharacterSuspect: () => false }),
    wars: () => ({ areCharactersLegalWarOpponents: () => false }),
    life: () => ({ loyalty: () => 1 }),
    ...(extra.deps || {}),
  });
  return { help, calls };
}

test("corp help: in-space mates fight, docked ones undock, nearby ones come; only the victim's corp", () => {
  const roster = [
    { characterID: 1, characterName: "victim", corporationID: 7, specialty: "mining" },
    { characterID: 2, characterName: "a", corporationID: 7, specialty: "security" },
    { characterID: 3, characterName: "b", corporationID: 7, specialty: "piracy" },
    { characterID: 4, characterName: "c", corporationID: 7, specialty: "security" },
    { characterID: 5, characterName: "d", corporationID: 8, specialty: "security" },
    { characterID: 6, characterName: "e", corporationID: 7, specialty: "trade" },
    { characterID: 7, characterName: "far", corporationID: 7, specialty: "security" },
  ];
  const records = {
    2: { solarSystemID: 30000001 },
    3: { solarSystemID: 30000001, stationID: 60000001 },
    4: { solarSystemID: 30000002, stationID: 60000002 },
    5: { solarSystemID: 30000001 },
    6: { solarSystemID: 30000001 },
    7: { solarSystemID: 30000009 },
  };
  const { help, calls } = loadHelp(roster, records);
  const sent = help.request(roster[0], { itemID: 999 }, { systemID: 30000001 });
  assert.deepEqual([...sent.inSpace], [2]);
  assert.deepEqual([...sent.docked], [3]);
  assert.deepEqual([...sent.nearby], [4]);
  assert.deepEqual(calls.undocked, [3]);
  assert.equal(calls.started[0].patrolSystemID, 30000001);
  // One call per victim and attacker a minute.
  assert.equal(help.request(roster[0], { itemID: 999 }, { systemID: 30000001 }), null);
});

test("corp help: a mate on a combat job takes the attacker as its defensive target", () => {
  const roster = [
    { characterID: 1, characterName: "victim", corporationID: 7, specialty: "trade" },
    { characterID: 2, characterName: "a", corporationID: 7, specialty: "security" },
  ];
  const { help, calls } = loadHelp(roster, { 2: { solarSystemID: 30000001 } }, { ops: { 2: { kind: "combat", status: "active" } } });
  help.request(roster[0], { itemID: 55 }, { systemID: 30000001 });
  assert.deepEqual(calls.defensive, [2]);
  assert.deepEqual(calls.engaged, [2]);
});

test("empty guns are loaded from the hold or left alone, never triggered dry every step", () => {
  const source = fs.readFileSync(path.join(root, "playerBotFleetCommandRuntime.js"), "utf8");
  const body = source.match(/function fireWeapons\([\s\S]*?\n}\r?\n/)[0];
  assert.match(body, /dryWeaponsUntil/);
  assert.match(body, /loadEmptyWeapons/);
  assert.ok(body.indexOf("loadedChargeOf(bot, shipID, item)") < body.indexOf("dogma.Handle_Activate"));
});

test("corp help never draws CONCORD: in highsec a pilot attacker is answered only when criminal, suspect or a war target", () => {
  const roster = [
    { characterID: 1, characterName: "victim", corporationID: 7, specialty: "mining" },
    { characterID: 2, characterName: "a", corporationID: 7, specialty: "security" },
  ];
  const highsec = { deps: { worldData: () => ({ getStationsForSystem: () => [], getSolarSystemByID: () => ({ security: 0.9 }) }) } };
  let loaded = loadHelp(roster, { 2: { solarSystemID: 30000001 } }, highsec);
  let sent = loaded.help.request(roster[0], { itemID: 70, session: {}, characterID: 500 }, { systemID: 30000001 });
  assert.deepEqual(sent.inSpace, [], "an unflagged pilot in highsec is left alone");
  loaded = loadHelp(roster, { 2: { solarSystemID: 30000001 } }, { ...highsec, criminals: [500] });
  sent = loaded.help.request(roster[0], { itemID: 71, session: {}, characterID: 500 }, { systemID: 30000001 });
  assert.deepEqual(sent.inSpace, [2], "a criminal is fair game");
  const lowsec = { deps: { worldData: () => ({ getStationsForSystem: () => [], getSolarSystemByID: () => ({ security: 0.3 }) }) } };
  loaded = loadHelp(roster, { 2: { solarSystemID: 30000001 } }, lowsec);
  sent = loaded.help.request(roster[0], { itemID: 72, session: {}, characterID: 500 }, { systemID: 30000001 });
  assert.deepEqual(sent.inSpace, [2], "low security: no CONCORD");
});
