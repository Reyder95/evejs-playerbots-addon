"use strict";

// Brain memory, the chat filter, kill/loss/PM/mention hooks, grudge hunts,
// and Dogma-driven combat ranges and ammunition.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");

process.env.BRAIN_MEMORY_FILE = path.join(os.tmpdir(), `brain-memory-${process.pid}.json`);
const root = "../integration/server/server/src/services/playerbots/";
const memory = require("../addons/playerbots/brain/memory.js");
const filter = require("../addons/playerbots/brain/filter.js");
const prompts = require("../addons/playerbots/brain/prompts.js");
const ranges = require(`${root}playerBotCombatRangeRuntime`);
const bridge = require(`${root}playerBotBrainBridge`);
const fightBack = require(`${root}playerBotFightBackRuntime`);

test("memory turns attacks and losses into a relation the chat tone follows", () => {
  memory._testing.reset();
  assert.equal(memory.relation(1, 77).kind, "neutral");
  memory.attacked(1, 77, "Tuna");
  assert.equal(memory.relation(1, 77).kind, "attacked");
  memory.killedBy(1, 77, "Tuna");
  assert.equal(memory.relation(1, 77).kind, "defeated");
  assert.equal(memory.relation(1, 77, true).kind, "ally");
  memory.killed(2, 88, "Cod");
  assert.equal(memory.relation(2, 88).kind, "victor");
  memory.said(1, 77, "Tuna", "hi");
  memory.said(1, 77, "you", "get lost");
  assert.equal(memory.conversation(1, 77).length, 2);
  assert.equal(memory.topGrudges(5)[0].playerName, "Tuna");
  const prompt = prompts.chatPrompt({ kind: "salt", persona: { name: "Zed" }, context: { attacker: "Tuna", corp: "ABC", system: "Rens" } },
    { relation: memory.relation(1, 77), conversation: memory.conversation(1, 77) });
  assert.match(prompt, /Tuna/);
  for (const kind of ["pm", "mention", "gloat", "salt", "mourn", "warn"]) assert.ok(prompts.KIND[kind], kind);
});

test("the filter passes swearing and words that merely contain a slur stem", () => {
  assert.equal(filter.allowed("get wrecked, you absolute shitter"), true);
  assert.equal(filter.allowed("raccoons in my hangar"), true);
});

test("charges: most damage that reaches, else longest reach", () => {
  const options = [
    { chargeTypeID: 1, range: 5_000, dps: 100 },
    { chargeTypeID: 2, range: 12_000, dps: 70 },
    { chargeTypeID: 3, range: 30_000, dps: 40 },
  ];
  assert.equal(ranges.chooseCharge(options, 4_000).chargeTypeID, 1);
  assert.equal(ranges.chooseCharge(options, 10_000).chargeTypeID, 2);
  assert.equal(ranges.chooseCharge(options, 50_000).chargeTypeID, 3);
  assert.equal(ranges.chooseCharge([], 1), null);
});

function fakeShip({ loadedChargeTypeID = 10, cargo = [] } = {}) {
  const loads = [];
  const deps = ranges._testing.deps;
  const modules = [{ itemID: 501, typeID: 900, flagID: 27 }, { itemID: 502, typeID: 901, flagID: 28 }];
  deps.fitting = () => ({
    getAttributeIDByNames: (name) => ({ maxTargetRange: 76, droneControlDistance: 458 })[name] || 0,
    typeHasEffectName: (typeID, effect) => (typeID === 900 && effect === "turretFitted") || (typeID === 901 && effect === "launcherFitted"),
    getFittedModuleItems: () => modules,
    getLoadedChargeByFlag: (_c, _s, flagID) => (flagID === 27 ? { itemID: 601, typeID: loadedChargeTypeID } : { itemID: 602, typeID: 20 }),
    isChargeCompatibleWithModule: (moduleTypeID, chargeTypeID) => moduleTypeID === 900 && chargeTypeID < 20,
  });
  deps.fittingRuntime = () => ({ getShipFittingSnapshot: () => ({ shipAttributes: { 76: 62_000, 458: 57_500 }, shipItem: {}, fittedItems: [], skillMap: new Map() }) });
  deps.itemStore = () => ({ ITEM_FLAGS: { CARGO_HOLD: 5 }, listCharacterItems: () => cargo });
  // Turret: charge 10 short range hard hitting, 11 long range; launcher flies 40 km.
  deps.weaponDogma = () => ({
    isMissileWeaponFamily: (family) => family === "missileLauncher",
    buildWeaponModuleSnapshot: ({ moduleItem, chargeItem }) => moduleItem.typeID === 901
      ? { family: "missileLauncher", approxRange: 40_000, durationMs: 5_000, rawShotDamage: { kinetic: 100 }, chargeTypeID: 20 }
      : chargeItem.typeID === 11
        ? { family: "hybridTurret", optimalRange: 18_000, falloff: 8_000, durationMs: 4_000, rawShotDamage: { thermal: 30 }, chargeTypeID: 11 }
        : { family: "hybridTurret", optimalRange: 3_000, falloff: 4_000, durationMs: 4_000, rawShotDamage: { thermal: 60 }, chargeTypeID: 10 },
  });
  return { loads, modules };
}

test("ranges come from Dogma: skills set lock and drone range, charges set weapon reach", () => {
  ranges._testing.reset();
  fakeShip();
  const profile = ranges.profile({ characterID: 1 }, 99);
  assert.equal(profile.lockRange, 62_000);
  assert.equal(profile.droneControlRange, 57_500);
  // Turret 3 km + half of 4 km falloff = 5 km; missiles 36 km; the shorter wins.
  assert.equal(profile.weaponRange, 5_000);
  assert.ok(profile.hasTurrets && profile.hasMissiles);
  // Orbit at the turret optimal (3 km), not the missiles' 36 km.
  assert.equal(profile.orbitRange, 2_850);
});

test("a kiting bot swaps to long-range charges, and only for a real gain", () => {
  ranges._testing.reset();
  fakeShip({ cargo: [{ itemID: 701, typeID: 10 }, { itemID: 702, typeID: 11 }] });
  const calls = [];
  const Module = require("node:module");
  const original = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (String(request).endsWith("dogma/dogmaService")) return class { Handle_LoadAmmo(args) { calls.push(args); } };
    return original.call(this, request, parent, isMain);
  };
  try {
    const attached = { entity: { itemID: 99 }, session: {} };
    assert.equal(ranges.pickAmmo({ characterID: 1 }, attached, 20_000), 1);
    assert.deepEqual(calls[0], [99, [501], [702], 99]);
    // Rate limited right after a swap.
    assert.equal(ranges.pickAmmo({ characterID: 1 }, attached, 20_000), 0);
    ranges._testing.lastSwap.clear();
    // Close in: the loaded short-range charge already reaches and hits hardest.
    assert.equal(ranges.pickAmmo({ characterID: 1 }, attached, 2_000), 0);
  } finally {
    Module._load = original;
  }
});

test("a player naming a bot in local gets an answer from that bot", () => {
  const Module = require("node:module");
  const original = Module._load;
  const heard = [];
  Module._load = function load(request, parent, isMain) {
    if (request === "./playerBotRuntime") return { getBotByCharacterID: (id) => (id >= 100 ? { characterID: id } : null), getPlanningRoster: () => [{ characterID: 100, characterName: "Zed Arkon" }, { characterID: 101, characterName: "Mira Vos" }] };
    if (request === "./playerBotSpaceRuntime") return { getBotPresenceInfo: () => ({ solarSystemID: 5 }) };
    if (request === "../character/characterState") return { getCharacterRecord: () => ({ solarSystemID: 5 }) };
    if (request === "./playerBotChatRuntime") return {
      onMentioned: async (bot) => heard.push(["mention", bot.characterID]),
      onPlayerLocal: async (bot) => heard.push(["local", bot.characterID]),
      onPrivateMessage: async (bot, details) => heard.push(["pm", bot.characterID, details.roomName]),
      _testing: { said: new Map() },
    };
    return original.call(this, request, parent, isMain);
  };
  try {
    bridge._testing.onLocalMessage({ authorCharacterID: 7, solarSystemID: 5, message: "mira you're dead" });
    assert.deepEqual(heard.pop(), ["mention", 101]);
    bridge._testing.onChannelMessage({ roomName: "private_7_100", entry: { characterID: 7, message: "hey" } });
    assert.deepEqual(heard.pop(), ["pm", 100, "private_7_100"]);
    // Bots talking to each other in private do not loop.
    bridge._testing.onChannelMessage({ roomName: "private_100_101", entry: { characterID: 100, message: "hey" } });
    assert.equal(heard.length, 0);
  } finally {
    Module._load = original;
  }
});

test("a lost ship starts a grudge hunt for three days", () => {
  fightBack._testing.reset();
  const deps = fightBack._testing.deps;
  const saved = deps.bots;
  deps.bots = () => ({ getBotByCharacterID: () => null });
  try {
    assert.equal(fightBack.noteLoss({ characterID: 1, corporationID: 9 }, 77), true);
    assert.deepEqual(fightBack._testing.huntingCorporations(77), [9]);
    assert.deepEqual(fightBack._testing.huntingCorporations(77, Date.now() + 4 * 24 * 3_600_000), []);
  } finally {
    deps.bots = saved;
  }
});

test("GM fits come from the community catalog: armed fits only, best classes first", () => {
  const catalog = require(`${root}playerBotFitCatalogRuntime`);
  const deps = catalog._testing.deps;
  const fits = [
    { name: "FitALL | Ishtar", description: "ship=Ishtar group=Heavy Assault Cruiser provider=x score=900", shipTypeID: 12005 },
    { name: "FitALL | Zealot", description: "ship=Zealot group=Heavy Assault Cruiser provider=x score=950", shipTypeID: 12003 },
    { name: "FitALL | Scimitar", description: "ship=Scimitar group=Logistics provider=x score=990", shipTypeID: 11978 },
    { name: "FitALL | Vagabond", description: "ship=Vagabond group=Heavy Assault Cruiser provider=x score=10", shipTypeID: 11999 },
  ];
  const plans = {
    12005: { moduleTypeIDs: [1, 1], droneTypeIDs: [2448, 2448, 2448, 2448, 2448], cargoPlan: [] },
    12003: { moduleTypeIDs: [3, 3, 3, 3], droneTypeIDs: [], cargoPlan: [{ typeID: 30, quantity: 4000 }] },
    11999: { moduleTypeIDs: [4], droneTypeIDs: [], cargoPlan: [] }, // unarmed tackle
  };
  deps.fitall = () => fits;
  deps.planner = () => ({ buildFitPlan: (record) => plans[record.shipTypeID]
    ? { success: true, plan: { shipTypeID: record.shipTypeID, shipName: record.name.slice(9), fitSlotPlan: [], fighterTypeIDs: [], ...plans[record.shipTypeID] } }
    : { success: false } });
  deps.fitting = () => ({
    typeHasEffectName: (typeID, effect) => typeID === 3 && effect === "turretFitted",
    getTypeAttributeValue: (typeID, name) => (typeID === 2448 && name === "thermalDamage" ? 10 : 0),
  });
  deps.registry = () => ({ resolveItemByTypeID: (typeID) => (typeID === 2448 ? { categoryID: 18, groupID: 100 } : { categoryID: 7 }) });
  catalog._testing.reset();
  const picked = new Set();
  for (let id = 1; id < 200; id += 1) {
    const rung = catalog.pick({ characterID: id }, "security");
    if (rung) picked.add(rung.hullTypeID);
  }
  assert.ok(picked.has(12003) && picked.has(12005), [...picked].join(","));
  assert.ok(!picked.has(11999) && !picked.has(11978), "unarmed and logistics fits are never picked");
  const zealot = catalog._testing.rungFor(1, 4);
  assert.equal(zealot.weapons, 4);
  assert.equal(zealot.maxSiteDifficulty, 4);
  assert.deepEqual(catalog._testing.rungFor(0, 4).droneDamageTypeByID, { 2448: "thermal" });
  assert.equal(catalog.pick({ characterID: 5 }, "security", { accept: () => false }), null);
});

test("the fit decides the role, and the role decides where to sit", () => {
  const stepper = require(`${root}playerBotCombatStepRuntime`);
  const names = { 1: "Warp Scrambler II", 2: "Heavy Neutron Blaster II", 3: "Remote Armor Repairer II", 4: "50MN Microwarpdrive II", 5: "425mm AutoCannon II", 6: "Stasis Webifier II" };
  stepper._testing.deps.registry = () => ({ resolveItemByTypeID: (typeID) => ({ name: names[typeID] || "", groupID: { 900: 832, 901: 831, 902: 26 }[typeID] || 0 }) });
  const mods = (...ids) => ids.map((typeID, i) => ({ itemID: i + 1, typeID }));
  const { classify, orbitFor, priority } = stepper._testing;
  const blaster = { weapons: [{ missile: false, optimal: 2_000, falloff: 5_000 }], weaponOptimal: 2_000, weaponRange: 4_500, orbitRange: 1_900, lockRange: 60_000 };
  const rail = { weapons: [{ missile: false, optimal: 40_000, falloff: 10_000 }], weaponOptimal: 40_000, weaponRange: 45_000, orbitRange: 38_000, lockRange: 70_000 };
  const ac = { weapons: [{ missile: false, optimal: 3_000, falloff: 20_000 }], weaponOptimal: 3_000, weaponRange: 13_000, orbitRange: 2_850, lockRange: 60_000 };
  assert.equal(classify(mods(3, 2), blaster), "logistics");
  assert.equal(classify(mods(1, 2), blaster), "tackle");
  assert.equal(classify(mods(2), rail), "sniper");
  assert.equal(classify(mods(5, 4), ac), "kiter");
  assert.equal(classify(mods(2), blaster), "brawler");
  assert.equal(classify(mods(6), { weapons: [] }), "tackle");
  assert.equal(classify([], { weapons: [] }), "drone");
  // Docked, uncharged guns still read as guns, not as a drone boat.
  assert.equal(classify(mods(2), { weapons: [] }), "brawler");
  assert.equal(classify(mods(5, 4), { weapons: [] }), "kiter");
  assert.equal(orbitFor("brawler", blaster, []), 1_900);
  assert.equal(orbitFor("kiter", ac, []), 13_000);
  assert.equal(orbitFor("tackle", blaster, mods(1)), 7_500);
  assert.equal(orbitFor("sniper", rail, []), 38_000);
  assert.ok(priority({ typeID: 900 }) < priority({ typeID: 901 }) && priority({ typeID: 901 }) < priority({ typeID: 902 }));
});

test("movement: follow when clearly far, orbit when clearly inside, no resend of the order already flown", () => {
  const stepper = require(`${root}playerBotCombatStepRuntime`);
  const calls = [];
  stepper._testing.deps.space = () => ({ approach: (bot, id, meters) => { calls.push(["follow", id, meters]); return { success: true }; } });
  const Module = require("node:module");
  const original = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (String(request).endsWith("ship/beyonceService")) return class { Handle_CmdOrbit(args) { calls.push(["orbit", ...args]); } };
    return original.call(this, request, parent, isMain);
  };
  try {
    const entity = { mode: "STOP" };
    const attached = { scene: {}, entity, session: {} };
    assert.equal(stepper.maneuver({}, attached, 7, 10_000, 20_000), "FOLLOW");
    assert.equal(stepper.maneuver({}, attached, 7, 10_000, 13_000), null, "between 1.2x and 1.5x: keep the current order");
    assert.equal(stepper.maneuver({}, attached, 7, 10_000, 9_000), "ORBIT");
    Object.assign(entity, { mode: "ORBIT", targetEntityID: 7, orbitDistance: 10_000 });
    assert.equal(stepper.maneuver({}, attached, 7, 10_000, 9_000), null, "already orbiting: no resend");
    assert.deepEqual(calls.map((call) => call[0]), ["follow", "orbit"]);
  } finally {
    Module._load = original;
  }
});

test("a load that never lands marks that charge bad for the weapon", () => {
  const ranges = require(`${root}playerBotCombatRangeRuntime`);
  ranges._testing.reset();
  fakeShip();
  ranges._testing.loads.set(501, { chargeTypeID: 11, at: Date.now() - 60_000, characterID: 1, shipID: 99, flagID: 27 });
  ranges._testing.checkLoads({ characterID: 1 });
  assert.equal(ranges._testing.badCharges.size, 1);
  assert.equal(ranges._testing.loads.size, 0);
});

test("missiles hold fire when the target will be out of reach on arrival", () => {
  const stepper = require(`${root}playerBotCombatStepRuntime`);
  const { missileWillReach } = stepper._testing;
  const profile = { weapons: [{ missile: true, range: 36_000, flightSeconds: 6 }] };
  const attached = { entity: { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } } };
  assert.equal(missileWillReach(attached, { position: { x: 30_000, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }, profile, 30_000), true);
  assert.equal(missileWillReach(attached, { position: { x: 30_000, y: 0, z: 0 }, velocity: { x: 2_000, y: 0, z: 0 } }, profile, 30_000), false);
});

test("fast combat steps: at most 12 at once, only where a player can see", () => {
  const stepper = require(`${root}playerBotCombatStepRuntime`);
  const { stepInterval, fastSlots } = stepper._testing;
  fastSlots.clear();
  const Module = require("node:module");
  const original = Module._load;
  let human = true;
  Module._load = function load(request, parent, isMain) {
    if (request === "./playerBotUnobservedScenePolicy") return { sceneHasHumanPilot: () => human };
    if (request === "./playerBotLoadController") return { getPlayerBotLoadController: () => ({ shouldPauseLowPriorityWork: () => false }) };
    return original.call(this, request, parent, isMain);
  };
  try {
    const fast = [];
    for (let id = 1; id <= 14; id += 1) fast.push(stepInterval({ characterID: id }, {}));
    assert.equal(fast.filter((ms) => ms === 2_000).length, 12);
    human = false;
    assert.notEqual(stepInterval({ characterID: 99 }, {}), 2_000);
  } finally {
    Module._load = original;
    fastSlots.clear();
  }
});

test("gang targets: the biggest threat, then logistics, then tackle", () => {
  const gangs = require(`${root}playerBotGangRuntime`);
  const deps = gangs._testing.deps;
  const saved = { ...deps };
  const scene = { getEntityByID: (id) => (id === 50 ? { conditionState: { shieldCharge: 0.2, armorDamage: 0.5 } } : null) };
  deps.bridge = () => ({ gangPrimary: () => 0 });
  deps.bots = () => ({ getBotByCharacterID: (id) => ({ characterID: id }) });
  deps.space = () => ({ getActorSpace: () => ({ entity: { itemID: 50 } }) });
  deps.step = () => ({ prioritize: (list) => [...list].sort((a, b) => a.rank - b.rank) });
  try {
    const gang = { id: 1, members: [{ id: 7 }] };
    const attached = { scene, entity: { position: {} } };
    const logi = { itemID: 1, rank: 0 };
    const dps = { itemID: 2, rank: 2, targetedEntityIDs: [50] };
    assert.equal(gangs._testing.choosePrimary(gang, attached, [logi, dps]), 2, "the ship pulling a member under 40% first");
    assert.equal(gangs._testing.choosePrimary(gang, attached, [logi, { itemID: 3, rank: 2 }]), 1);
  } finally {
    Object.assign(deps, saved);
  }
});

test("dreadnoughts siege only when safe; force auxiliaries triage to save the fleet", () => {
  const capitals = require(`${root}playerBotCapitalRuntime`);
  const deps = capitals._testing.deps;
  const saved = { ...deps };
  const activated = [];
  const names = { 1: "Siege Module II", 2: "Triage Module II" };
  deps.fitting = () => ({ getFittedModuleItems: () => [{ itemID: 11, typeID: 1 }, { itemID: 12, typeID: 2 }] });
  deps.registry = () => ({ resolveItemByTypeID: (typeID) => ({ name: names[typeID] || "", groupID: typeID === 900 ? 485 : 26 }) });
  deps.step = () => ({ step: () => ({}) });
  const Module = require("node:module");
  const original = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (String(request).endsWith("dogma/dogmaService")) return class { Handle_Activate(args) { activated.push(args[0]); } Handle_Deactivate() {} };
    if (String(request).endsWith("moduleActivationEffectRecord")) return { resolveDefaultActivationEffect: () => ({ name: "x" }) };
    if (request === "./playerBotGrievanceRuntime") return { isHostileCorporation: (a, b) => b === 2, atWar: () => false };
    if (request === "./playerBotGangRuntime") return { gangOf: () => null };
    return original.call(this, request, parent, isMain);
  };
  const ship = (id, corp, typeID = 26, tank = 1) => ({ itemID: id, kind: "ship", typeID, session: { corporationID: corp }, conditionState: { shieldCharge: tank, armorDamage: 0 } });
  try {
    const self = ship(100, 1);
    const enemyCap = ship(200, 2, 900);
    const scene = { dynamicEntities: new Map([[100, self], [200, enemyCap], [101, ship(101, 1)]]), getEntityByID: (id) => scene.dynamicEntities.get(id) };
    capitals._testing.fight({ characterID: 1, corporationID: 1 }, { scene, entity: { itemID: 100, activeModuleEffects: new Map() }, session: {} }, "dread");
    assert.deepEqual(activated, [11], "siege on a lone hostile capital with an escort");
    activated.length = 0;
    scene.dynamicEntities.set(201, ship(201, 2, 900));
    capitals._testing.fight({ characterID: 1, corporationID: 1 }, { scene, entity: { itemID: 100, activeModuleEffects: new Map() }, session: {} }, "dread");
    assert.deepEqual(activated, [], "no siege with a second hostile capital on grid");
    scene.dynamicEntities.set(102, ship(102, 1, 26, 0.3));
    scene.dynamicEntities.set(103, ship(103, 1, 26, 0.4));
    capitals._testing.fight({ characterID: 1, corporationID: 1 }, { scene, entity: { itemID: 100, activeModuleEffects: new Map(), conditionState: {} }, session: {} }, "fax");
    assert.deepEqual(activated, [12], "triage with two friendlies under 50%");
  } finally {
    Module._load = original;
    Object.assign(deps, saved);
  }
});

test("doctrine misses: one bot skips the hull, three bots skip it for everyone", () => {
  const { noteDoctrineMiss, doctrineMissed } = require(`${root}playerBotDoctrineMissRuntime`);
  noteDoctrineMiss(1, 900);
  assert.equal(doctrineMissed(1, 900), true);
  assert.equal(doctrineMissed(2, 900), false);
  noteDoctrineMiss(3, 900);
  noteDoctrineMiss(4, 900);
  assert.equal(doctrineMissed(2, 900), true);
});

test("recall spreads a crowded home over the nearest systems with room", () => {
  const recall = require(`${root}playerBotRecallRuntime`);
  const d = recall._testing.deps;
  const systems = { 1: { security: 0.9 }, 2: { security: 0.8 }, 3: { security: 0.2 }, 4: { security: 0.7 } };
  d.world = () => ({
    getSolarSystemByID: (id) => systems[id],
    getStationByID: (id) => ({ solarSystemID: Math.floor(id / 100) }),
    getStationsForSystem: (id) => [{ stationID: id * 100 }],
    getStargatesForSystem: (id) => ({ 1: [{ destinationSolarSystemID: 2 }, { destinationSolarSystemID: 3 }], 2: [{ destinationSolarSystemID: 4 }] }[id] || []),
    getStargateByID: () => null,
  });
  d.homeBase = () => ({ getHomeBase: () => ({ stationID: 100, systemID: 1 }) });
  const bots = Array.from({ length: 60 }, (_, i) => ({ characterID: i + 1, corporationID: 7 }));
  const out = recall._testing.plan(bots);
  const per = {};
  for (const stationID of out.values()) per[stationID] = (per[stationID] || 0) + 1;
  assert.equal(per[100], 24); // 80% of the 30-bot limit
  assert.equal(per[200], 24);
  assert.equal(per[300], undefined); // low security is skipped from a high-security home
  assert.equal(per[400], 12);
});

test("director planner: paces, mixes specialties, backs off and follows load", () => {
  const { createPlanner } = require(`${root}playerBotDirectorPlanner`);
  const planner = createPlanner({ random: () => 0.5 });
  const idle = [];
  for (let i = 1; i <= 900; i += 1) idle.push({ id: i, specialty: i <= 600 ? "mining" : "security" });
  const snap = (extra = {}) => ({ now: 1_000_000, tickSeconds: 5, maxOnline: 5000, load: {}, working: 0, idle,
    rosterBySpecialty: { mining: 600, security: 300 }, workingBySpecialty: { mining: 0, security: 0 }, ...extra });
  const first = planner.plan(snap());
  assert.equal(first.length, 10); // 900 idle over 10 min at 5 s ticks is 8; at least 10
  // Even mix: both specialties get turns although mining has twice the bots.
  assert.ok(first.some((id) => id > 600) && first.some((id) => id <= 600));
  planner.report(first.map((id) => ({ id, outcome: "nothing" })), 1_000_000);
  const second = planner.plan(snap({ now: 1_005_000 }));
  assert.ok(second.every((id) => !first.includes(id))); // backing off 90 s
  planner.report([{ id: first[0], outcome: "failed" }], 1_100_000); // second miss: about 3 min
  const row = planner._state.bots.get(first[0]);
  assert.ok(row.nextTryAt - 1_100_000 >= 150_000 && row.nextTryAt - 1_100_000 <= 210_000);
  planner.noteIdle(77);
  assert.ok(planner.plan(snap({ now: 1_010_000 })).includes(77)); // just finished: first in line
  // Lag shrinks the cap, and the cap limits new work.
  for (let i = 0; i < 120; i += 1) planner.plan(snap({ now: 1_020_000 + i, load: { eventLoopP95Ms: 900 }, working: 0 }));
  const capped = planner.status(1_030_000).cap;
  assert.ok(capped < 5000);
  assert.equal(planner.plan(snap({ now: 1_040_000, working: 6000, load: { eventLoopP95Ms: 900 } })).length, 0);
});

test("connection plan: priority only puts no idle rotation online", () => {
  const configPath = require.resolve(`${root}playerBotConfigurationRuntime`);
  if (!require.cache[configPath]) {
    require.cache[configPath] = { id: configPath, filename: configPath, loaded: true, exports: { getSettings: () => ({ maxOnline: 20, connectionWindowMs: 600_000 }) } };
  }
  const schedule = require(`${root}playerBotConnectionScheduleRuntime`);
  const bots = Array.from({ length: 50 }, (_, i) => ({ characterID: i + 1, specialty: "mining", corporationID: 1 }));
  const rotating = schedule.buildConnectionPlan(bots, { maxConnected: 20, windowMs: 600_000, priorityGroups: [[1, 2, 3]] });
  const only = schedule.buildConnectionPlan(bots, { maxConnected: 20, windowMs: 600_000, priorityGroups: [[1, 2, 3]], priorityOnly: true });
  assert.ok(rotating.selectedCount > 10); // the idle rotation fills the rest
  assert.deepEqual([...only.characterIDs].sort((a, b) => a - b), [1, 2, 3]);
});

test("director process runtime: runs the planned bots and reports each outcome", async () => {
  const runtime = require(`${root}playerBotDirectorProcessRuntime`);
  const d = runtime._testing.deps;
  const entries = {};
  const admitted = [];
  const sent = [];
  d.bots = () => ({ listBots: () => [1, 2, 3].map((id) => ({ characterID: id, characterName: `B${id}`, specialty: "mining" })) });
  d.director = () => ({
    runDirector: async (bots) => {
      const now = Date.now();
      entries[1] = { lastAssignedAt: now, cooldownUntil: 0, lastAssignment: "mine" };
      entries[2] = { lastAssignedAt: now, cooldownUntil: now + 90_000, lastAssignment: "upgrade", lastMessage: "no market" };
      entries[3] = { noWorkUntil: now + 90_000, lastMessage: "No work" };
      return { assigned: 1, ran: bots.length };
    },
    getBotDirectorAssignment: (id) => entries[id] || {},
  });
  d.space = () => ({ admitForWork: (ids) => admitted.push(...ids) });
  runtime._testing.state.child = { connected: true, send: (m) => sent.push(m) };
  await runtime._testing.execute([1, 2, 3, 9]);
  const results = sent.find((m) => m.type === "results").results;
  assert.deepEqual(results.map((r) => r.outcome), ["assigned", "failed", "nothing", "skipped"]);
  assert.deepEqual(admitted, [1]);
  runtime._testing.state.child = null;
});

test("simulated jobs: 70% prior, calibration after 5 live runs, loss roll", () => {
  const sim = require(`${root}playerBotSimJobRuntime`);
  const d = sim._testing.deps;
  d.world = () => ({ getSolarSystemByID: () => ({ security: 0.9 }) });
  d.repo = () => ({ ensureTable() {}, read: () => ({ success: false }), write() {} });
  d.random = () => 0.5;
  sim._testing.reset();
  const first = sim.numbers("mission-security-l4", 1);
  assert.equal(first.calibrated, false);
  assert.equal(Math.round(first.isk), Math.round(6_000_000 * 0.7));
  for (let i = 0; i < 5; i += 1) sim.observeLive("mission-security-l4", 1, { seconds: 600, isk: 2_000_000 });
  const learned = sim.numbers("mission-security-l4", 1);
  assert.equal(learned.calibrated, true);
  assert.equal(Math.round(learned.minutes), 10);
  assert.equal(Math.round(learned.isk), 2_000_000);
  d.random = () => 0; // always below the loss rate
  sim.observeLive("pi-collect", 1, { seconds: 60, lost: true });
  assert.equal(sim.plan("pi-collect", 1).lost, true);
  const rows = sim.status();
  assert.ok(rows.some((r) => r.kind === "mission-security-l4" && r.band === "high" && r.liveRuns === 5));
});

test("paper fight: the stronger side wins, each loss names its killer", () => {
  const { resolve } = require(`${root}playerBotPaperFightRuntime`)._testing;
  const pilot = (id, dps, hp) => ({ bot: { characterID: id }, dps, hp, alive: true, shipTypeID: 1 });
  const strong = [pilot(1, 300, 6_000), pilot(2, 300, 6_000)];
  const weak = [pilot(3, 100, 3_000)];
  const losses = resolve(strong, weak);
  assert.equal(losses.length, 1);
  assert.equal(losses[0].victim.bot.characterID, 3);
  assert.ok([1, 2].includes(losses[0].killer.bot.characterID));
  assert.ok(strong.every((p) => p.alive));
});

test("paper fight: an even fight ends when a side has lost a third, not in a wipe", () => {
  const { resolve } = require(`${root}playerBotPaperFightRuntime`)._testing;
  const pilot = (id, dps, hp) => ({ bot: { characterID: id }, dps, hp, alive: true, shipTypeID: 1 });
  const a = [1, 2, 3, 4, 5, 6].map((id) => pilot(id, 100, 4_000));
  const b = [7, 8, 9, 10, 11, 12].map((id) => pilot(id, 95, 4_000));
  const losses = resolve(a, b);
  assert.ok(losses.retreated === "A" || losses.retreated === "B");
  assert.ok(a.some((p) => p.alive) && b.some((p) => p.alive));
  assert.ok(losses.length < 12);
});

test("paper fight: an outgunned side pulls out after the first exchange", () => {
  const { resolve } = require(`${root}playerBotPaperFightRuntime`)._testing;
  const pilot = (id, dps, hp) => ({ bot: { characterID: id }, dps, hp, alive: true, shipTypeID: 1 });
  const big = [1, 2, 3, 4, 5].map((id) => pilot(id, 200, 20_000));
  const small = [6, 7].map((id) => pilot(id, 100, 20_000));
  const losses = resolve(big, small);
  assert.equal(losses.retreated, "B");
  assert.equal(losses.length, 0);
});

test("dormancy: docked simulated work sleeps until it ends; watched or in space stays online", () => {
  const dormancy = require(`${root}playerBotDormancyRuntime`);
  const d = dormancy._testing.deps;
  const docked = { stationID: 60000001, solarSystemID: 30000001 };
  d.characters = () => ({ getCharacterRecord: () => docked });
  const now = Date.now();
  const patrol = { status: "active", stage: "sim-patrol", targetSystemID: 30000001, simTrip: { endsAt: now + 600_000 } };
  const sleep = dormancy.check(1, { operation: patrol, watched: new Set() });
  assert.equal(sleep.wakeAtMs, now + 600_000);
  assert.equal(dormancy.check(1, { operation: patrol, watched: new Set([30000001]) }), null);
  assert.equal(dormancy.check(1, { operation: patrol, record: { solarSystemID: 30000001 }, watched: new Set() }), null);
  const live = { status: "active", stage: "undock" };
  // Since a restart, docked work naps until its first step runs.
  const boot = dormancy.check(1, { operation: live, watched: new Set() });
  assert.equal(boot.napOnly, true);
  assert.equal(boot.wakeAtMs, 0);
  dormancy.clearNap(1);
  assert.equal(dormancy.check(1, { operation: live, watched: new Set() }), null);
  const holding = dormancy.check(1, { cycle: { status: "holding", stage: "acquire-materials" }, watched: new Set() });
  assert.equal(holding.hold, true);
  assert.ok(dormancy.nextStepAtMs(holding, now, 300_000) >= now + dormancy.HOLD_WAKE_MS);
  const endMs = now + 3_600_000;
  const filetime = String((BigInt(endMs) + 11_644_473_600_000n) * 10_000n);
  d.industry = () => ({ getJobByID: () => ({ endDate: filetime }) });
  const build = dormancy.check(1, { cycle: { status: "active", stage: "manufacturing", jobID: 5 }, watched: new Set() });
  assert.equal(build.wakeAtMs, endMs);
  assert.equal(dormancy.check(1, { operation: { status: "holding", pending: { action: "x" } }, watched: new Set() }), null);
  // A docked step that waits 30 s or more naps; a short wait or a watched
  // system does not. A docked fleet pilot out of sight naps too, unless
  // EVEJS_PLAYER_BOTS_FLEET_NAP=0; in sight it stays awake for its FC.
  assert.equal(dormancy.nap(2, 5_000), false);
  assert.equal(dormancy.nap(2, 60_000, now), true);
  const napped = dormancy.check(2, { operation: live, watched: new Set() });
  assert.equal(napped.wakeAtMs, now + 60_000);
  assert.equal(dormancy.check(2, { operation: live, watched: new Set([30000001]) }), null);
  const fleetPilot = { status: "active", kind: "fleet-duty", stage: "docked" };
  assert.equal(dormancy.check(2, { operation: fleetPilot, watched: new Set() }).napOnly, true);
  assert.equal(dormancy.check(2, { operation: fleetPilot, watched: new Set([30000001]) }), null);
  process.env.EVEJS_PLAYER_BOTS_FLEET_NAP = "0";
  try { assert.equal(dormancy.check(2, { operation: fleetPilot, watched: new Set() }), null); } finally { delete process.env.EVEJS_PLAYER_BOTS_FLEET_NAP; }
  // A late step: the nap holds past its expected time until the step runs
  // (or the grace runs out).
  dormancy.nap(2, 60_000, now - 120_000);
  const late = dormancy.check(2, { operation: live, watched: new Set() });
  assert.equal(late.napOnly, true);
  assert.equal(late.wakeAtMs, 0);
  dormancy.nap(2, 60_000, now - dormancy.NAP_GRACE_MS - 120_000);
  dormancy._testing.stepped.add(2);
  assert.equal(dormancy.check(2, { operation: live, watched: new Set() }), null);
  dormancy.nap(2, 60_000, now);
  dormancy.clearNap(2);
  assert.equal(dormancy.check(2, { operation: live, watched: new Set() }), null);
});

test("director planner: the cap bounds work, not sessions", () => {
  const { createPlanner } = require(`${root}playerBotDirectorPlanner`);
  const planner = createPlanner({ random: () => 0.5 });
  const idle = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, specialty: "mining" }));
  const ids = planner.plan({ now: 1, tickSeconds: 5, maxOnline: 1000, capFloor: 100, lagLimitMs: 1000, load: { eventLoopP95Ms: 10 },
    working: 100, online: 5000, idle, rosterBySpecialty: { mining: 150 }, workingBySpecialty: { mining: 100 } });
  assert.ok(ids.length > 0);
});

test("profiler: self time by function and file, idle left out, caused-by goes to the nearest playerbots frame", () => {
  const { summarize } = require(`${root}playerBotProfilerRuntime`)._testing;
  const profile = {
    nodes: [
      { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2, 3] },
      { id: 2, callFrame: { functionName: "(idle)", url: "", lineNumber: -1 } },
      { id: 3, callFrame: { functionName: "runDirector", url: "file:///app/server/src/services/playerbots/playerBotDirectorRuntime.js", lineNumber: 9 }, children: [4] },
      { id: 4, callFrame: { functionName: "clone", url: "file:///app/server/src/utils/clone.js", lineNumber: 0 } },
    ],
    samples: [2, 4, 4, 3],
    timeDeltas: [0, 1000, 1000, 1000, 1000],
  };
  const summary = summarize(profile);
  assert.equal(summary.busyShare, 75);
  assert.equal(summary.functions[0].key, "clone src/utils/clone.js:1");
  assert.equal(summary.owners[0].key, "runDirector src/services/playerbots/playerBotDirectorRuntime.js:10");
  assert.equal(summary.owners[0].ms, 3);
});

test("perf record: steps and upkeep parts are summed by key, slowest first", () => {
  const perf = require(`${root}playerBotPerfLogRuntime`);
  perf._testing.steps.clear();
  perf.noteStep("combat", "sim-patrol", 30);
  perf.noteStep("combat", "sim-patrol", 50);
  perf.noteStep("mine", "travel", 400);
  const rows = perf._testing.table(perf._testing.steps);
  assert.equal(rows[0].key, "mine/travel");
  assert.equal(rows[1].n, 2);
  assert.equal(rows[1].totalMs, 80);
  assert.equal(rows[1].maxMs, 50);
});
