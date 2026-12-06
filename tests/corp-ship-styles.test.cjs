"use strict";

// Corporation ship styles: a corporation names the ship makers and weapon
// systems its pilots fly per job; pilots get real community fits on those
// hulls (with their charges), train for them, and leave off-style ships.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const root = "../integration/server/server/src/services/playerbots/";
const styles = require(`${root}playerBotCorpShipStylesRuntime`);
const catalog = require(`${root}playerBotFitCatalogRuntime`);

const HULLS = {
  44996: { name: "Marshal", raceID: 4 },
  44995: { name: "Enforcer", raceID: 4 },
  44993: { name: "Pacifier", raceID: 4 },
  642: { name: "Apocalypse", raceID: 4 },
  638: { name: "Raven", raceID: 1 },
  17636: { name: "Raven Navy Issue", raceID: 1 },
  17715: { name: "Gila", raceID: 1 },
  626: { name: "Vexor", raceID: 8 },
};

let stored = {};
function setup() {
  stored = {};
  styles._testing.deps.repo = () => ({
    ensureTable() {},
    read: (table, key) => ({ success: true, data: stored[key] }),
    write: (table, key, value) => { stored[key] = JSON.parse(JSON.stringify(value)); return { success: true }; },
  });
  styles._testing.deps.registry = () => ({ resolveItemByTypeID: (typeID) => HULLS[typeID] || null });
  styles._testing.reset();
}

function setupCatalog() {
  const fits = [
    { name: "FitALL | Marshal", description: "ship=Marshal group=Black Ops provider=x score=500", shipTypeID: 44996 },
    { name: "FitALL | Enforcer", description: "ship=Enforcer group=Force Recon Ship provider=x score=400", shipTypeID: 44995 },
    { name: "FitALL | Pacifier", description: "ship=Pacifier group=Covert Ops provider=x score=300", shipTypeID: 44993 },
    { name: "FitALL | Raven", description: "ship=Raven group=Battleship provider=x score=900", shipTypeID: 638 },
    { name: "FitALL | Apocalypse", description: "ship=Apocalypse group=Battleship provider=x score=800", shipTypeID: 642 },
    { name: "FitALL | Vexor", description: "ship=Vexor group=Cruiser provider=x score=700", shipTypeID: 626 },
  ];
  // Lasers (type 3), missile launchers (type 5), drones (2448).
  const plans = {
    44996: { moduleTypeIDs: [3, 3, 3], droneTypeIDs: [], cargoPlan: [{ typeID: 30, quantity: 100 }] },
    44995: { moduleTypeIDs: [3, 3], droneTypeIDs: [], cargoPlan: [{ typeID: 30, quantity: 100 }] },
    44993: { moduleTypeIDs: [3, 3], droneTypeIDs: [], cargoPlan: [{ typeID: 30, quantity: 100 }] },
    638: { moduleTypeIDs: [5, 5, 5], droneTypeIDs: [], cargoPlan: [{ typeID: 31, quantity: 100 }] },
    642: { moduleTypeIDs: [3, 3, 3], droneTypeIDs: [], cargoPlan: [{ typeID: 30, quantity: 100 }] },
    626: { moduleTypeIDs: [], droneTypeIDs: [2448, 2448, 2448, 2448, 2448], cargoPlan: [] },
  };
  const names = { 3: "Mega Pulse Laser II", 5: "Cruise Missile Launcher II", 2448: "Hammerhead II" };
  const deps = catalog._testing.deps;
  deps.fitall = () => fits;
  deps.planner = () => ({ buildFitPlan: (record) => plans[record.shipTypeID]
    ? { success: true, plan: { shipTypeID: record.shipTypeID, shipName: record.name.slice(9), fitSlotPlan: [], fighterTypeIDs: [], ...plans[record.shipTypeID] } }
    : { success: false } });
  deps.fitting = () => ({
    typeHasEffectName: (typeID, effect) => (typeID === 3 && effect === "turretFitted") || (typeID === 5 && effect === "launcherFitted"),
    getTypeAttributeValue: () => 0,
  });
  deps.registry = () => ({ resolveItemByTypeID: (typeID) => (typeID === 2448 ? { categoryID: 18, groupID: 100, name: names[typeID] } : { categoryID: 7, ...(HULLS[typeID] || {}), ...(names[typeID] ? { name: names[typeID] } : {}) }) });
  deps.repo = () => ({ ensureTable() {}, read: () => ({ success: true, data: {} }), write: () => ({ success: true }) });
  catalog._testing.reset();
}

test("styles parse from friendly words, per job, with fallbacks", () => {
  setup();
  assert.equal(styles.normalizeStyle("CONCORD"), "concord");
  assert.equal(styles.normalizeStyle("Blood Raiders"), "blood-raider");
  assert.equal(styles.normalizeStyle("missile"), "missiles");
  assert.equal(styles.normalizeStyle("nonsense"), "");
  assert.equal(styles.normalizeJob("trade"), "hauling");
  assert.equal(styles.normalizeJob("sov"), "combat");
  const result = styles.setStyles(98000001, "security", ["concord"]);
  assert.equal(result.success, true, result.message);
  assert.deepEqual(styles.stylesFor(98000001, "security"), ["concord"]);
  assert.deepEqual(styles.stylesFor(98000001, "piracy"), []);
  styles.setStyles(98000001, "combat", "caldari missiles");
  assert.deepEqual(styles.stylesFor(98000001, "piracy"), ["caldari", "missiles"]);
  assert.deepEqual(styles.stylesFor(98000001, "security"), ["concord"], "a job's own setting beats combat");
  styles.setStyles(98000001, "all", ["gallente"]);
  assert.deepEqual(styles.stylesFor(98000001, "mining"), ["gallente"]);
  assert.equal(styles.setStyles(98000001, "security", ["warpdrive"]).success, false);
  assert.equal(styles.setStyles(98000001, "wizards", ["concord"]).success, false);
  styles._testing.reset();
  assert.deepEqual(styles.stylesFor(98000001, "security"), ["concord"], "saved in the playerBots table");
  styles.clearStyles(98000001, "security");
  assert.deepEqual(styles.stylesFor(98000001, "security"), ["caldari", "missiles"]);
  styles.clearStyles(98000001);
  assert.deepEqual(styles.describe(98000001), []);
});

test("hulls match their makers: empire races exclude pirate and CONCORD hulls; navy is its own style", () => {
  setup();
  assert.equal(styles.hullMatches(["concord"], 44996), true);
  assert.equal(styles.hullMatches(["concord"], 642), false);
  assert.equal(styles.hullMatches(["amarr"], 642), true);
  assert.equal(styles.hullMatches(["amarr"], 44996), false, "a CONCORD hull is not Amarr");
  assert.equal(styles.hullMatches(["caldari"], 17715), false, "a Guristas hull is not Caldari");
  assert.equal(styles.hullMatches(["guristas"], 17715), true);
  assert.equal(styles.hullMatches(["navy"], 17636), true);
  assert.equal(styles.hullMatches(["caldari"], 17636), true);
  assert.equal(styles.fitMatches(["caldari", "missiles"], { hullTypeID: 638 }, "missile"), true);
  assert.equal(styles.fitMatches(["caldari", "lasers"], { hullTypeID: 638 }, "missile"), false);
  assert.equal(styles.fitMatches([], { hullTypeID: 638 }, "missile"), true);
});

test("a CONCORD security corporation gets real CONCORD community fits, sized into doctrine tiers", () => {
  setup();
  setupCatalog();
  styles.setStyles(98000002, "security", ["concord"]);
  const rungs = catalog.styledRungs(98000002, "security");
  assert.deepEqual(rungs.map((rung) => rung.hullTypeID), [44996, 44995, 44993], "biggest tier first");
  assert.deepEqual(rungs.map((rung) => rung.tier), [5, 3, 1]);
  assert.ok(rungs.every((rung) => rung.styled && rung.fitCargoPlan.length), "real fits with their charges");
  const bot = { characterID: 7, corporationID: 98000002 };
  assert.equal(catalog.doctrineRung(bot, "security", 5).hullTypeID, 44996);
  assert.equal(catalog.doctrineRung(bot, "security", 3).hullTypeID, 44995);
  // Each pilot's share of the CONCORD mix (half Marshals, 35% Enforcers,
  // 15% Pacifiers) picks its hull; its own limits still apply.
  const hullOf = { Marshal: 44996, Enforcer: 44995, Pacifier: 44993 };
  const mine = hullOf[catalog.mixHull(bot, "security")];
  assert.equal(catalog.pick(bot, "security").hullTypeID, mine);
  assert.notEqual(catalog.pick(bot, "security", { accept: (rung) => rung.hullTypeID !== mine }).hullTypeID, mine, "the pilot's own limits still apply");
  // Off-style: an Apocalypse fit breaks the style; a CONCORD fit does not.
  assert.equal(catalog.offStyle(bot, "security", { hullTypeID: 642, moduleTypeIDs: [3] }), true);
  assert.equal(catalog.offStyle(bot, "security", rungs[0]), false);
  assert.equal(catalog.offStyle({ characterID: 8, corporationID: 1 }, "security", { hullTypeID: 642, moduleTypeIDs: [3] }), false, "no style, nothing is off-style");
});

test("weapon styles pick by the fit's weapons; a named maker is strict, a weapon only a preference", () => {
  setup();
  setupCatalog();
  styles.setStyles(98000003, "combat", ["drones"]);
  const bot = { characterID: 9, corporationID: 98000003 };
  assert.deepEqual(catalog.styledRungs(98000003, "piracy").map((rung) => rung.hullTypeID), [626]);
  assert.ok(catalog.pick(bot, "security").styled);
  // A maker with no fits: its pilots fly nothing else (they wait for one).
  styles.setStyles(98000004, "combat", ["edencom"]);
  assert.deepEqual(catalog.styledRungs(98000004, "security"), []);
  assert.equal(catalog.pick({ characterID: 9, corporationID: 98000004 }, "security"), null);
  assert.equal(catalog.doctrineRung({ characterID: 9, corporationID: 98000004 }, "security", 5), null);
  // A maker and a weapon none of its fits carry: the maker's fits, any weapon.
  styles.setStyles(98000005, "combat", ["concord", "missiles"]);
  assert.deepEqual(catalog.styledRungs(98000005, "security").map((rung) => rung.hullTypeID), [44996, 44995, 44993]);
  // A tier the maker lacks gives its nearest tier below, never another maker.
  styles.setStyles(98000006, "combat", ["concord"]);
  assert.equal(catalog.doctrineRung({ characterID: 9, corporationID: 98000006 }, "security", 4).hullTypeID, 44995);
  assert.equal(catalog.hullAllowed({ corporationID: 98000006 }, "security", 642), false);
  assert.equal(catalog.hullAllowed({ corporationID: 98000006 }, "security", 44996), true);
  assert.equal(catalog.hullAllowed({ corporationID: 98000006 }, "mining", 642), true, "only security and piracy are strict");
});

test("a styled fit is remembered as styled, and off-style pilots only switch to the style", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const read = (file) => fs.readFileSync(path.join(__dirname, root, file), "utf8");
  assert.match(read("playerBotFitCatalogRuntime.js"), /\.\.\.\(rung\.styled \? \{ styled: true \} : \{\}\)/);
  const operations = read("playerBotOperationRuntime.js");
  assert.match(operations, /if \(options\.styledOnly && !rung\.styled\) continue;/);
  assert.match(operations, /doctrineStep\(bot, role, 0, true, \{ styledOnly: true, maxTier: \(Number\(catalogRung\.tier\) \|\| 1\) \+ 1 \}\)/);
  const gm = read("playerBotGmOutfitRuntime.js");
  // Off-style fits are replaced only when a styled fit is to hand; otherwise
  // kept. Another maker's hull is never kept or restocked.
  assert.match(gm, /if \(current && !offMaker && !offMix && \(!offStyle \|\| !styled\)\) \{/);
  assert.match(gm, /hullAllowed\(bot, role, rung\.hullTypeID\)\) return null;/);
  assert.match(operations, /if \(options\.ignoreStyle !== true && Number\(character\.stationID \|\| character\.structureID\) > 0 &&\s+typeof styleAllowsHull === "function" && !styleAllowsHull\(bot, role, character\.shipTypeID\) &&\s+offMakerSwitchDue\(bot\)\) return false;/);
  assert.match(operations, /\.filter\(\(\{ item \}\) => styleAllowsHull\(bot, role, item\.typeID\)\)/);
  assert.match(operations, /return doctrineStep\(bot, role, 0, false, \{ maxTier: 5, styledOnly: true \}\);/);
  assert.match(gm, /const styled = typeof deps\.catalog\(\)\.styledPick === "function" \? deps\.catalog\(\)\.styledPick\(bot, role, \{ accept: acceptStyled \}\) : null;/);
  assert.match(gm, /fit = styled;/);
});

// Bot corporations: their race until the brain chooses; the brain chooses
// once and keeps it; a player's setting is never touched.
function botCorps(ids, races = {}, ceoRaces = {}) {
  styles._testing.deps.orders = () => ({ managedSpecialty: (id) => (ids.includes(id) ? "security" : "") });
  styles._testing.deps.corporations = () => ({ getCorporationRecord: (id) => ({ raceID: races[id] || null, ceoID: id + 1 }) });
  styles._testing.deps.characters = () => ({ getCharacterRecord: (id) => ({ raceID: ceoRaces[id - 1] || 0 }) });
  styles._testing.reset();
}

test("a bot corporation flies its race until it chooses; player corporations fly anything", () => {
  setup();
  botCorps([98100001, 98100002], { 98100001: 1 }, { 98100002: 2 });
  assert.deepEqual(styles.stylesFor(98100001, "security"), ["caldari"]);
  assert.deepEqual(styles.stylesFor(98100002, "piracy"), ["minmatar"], "the CEO's race when the corporation has none");
  assert.deepEqual(styles.stylesFor(98100001, "mining"), [], "work ships are not limited");
  assert.deepEqual(styles.stylesFor(98199999, "security"), [], "a player corporation");
  assert.equal(styles.sourceOf(98100001), "race");
  assert.equal(styles.hullAllowed(98100001, "security", 638), true);
  assert.equal(styles.hullAllowed(98100001, "security", 626), false);
  assert.equal(styles.hullAllowed(98199999, "security", 626), true);
  assert.ok(styles.describe(98100001).some((row) => row.source === "race"));
});

test("the brain picks a bot corporation's style once and keeps it, unless it keeps losing ships", () => {
  setup();
  botCorps([98100003, 98100004], { 98100003: 8 });
  let losses = { lost: 0, kills: 0 };
  styles._testing.deps.economy = () => ({ corpTotals: () => losses });
  assert.equal(styles.brainMayChoose(98100003), true);
  assert.equal(styles.applyBrainStyle(98100003, ["gila", "concord"]).success, false, "only buyable empire makers");
  assert.equal(styles.applyBrainStyle(98100003, ["Gallente", "drones"]).success, true);
  assert.deepEqual(styles.stylesFor(98100003, "security"), ["gallente", "drones"]);
  assert.equal(styles.sourceOf(98100003), "brain");
  assert.equal(styles.applyBrainStyle(98100003, ["amarr"]).success, false, "kept");
  losses = { lost: 12, kills: 3 };
  assert.equal(styles.applyBrainStyle(98100003, ["amarr"]).success, true, "losing badly: it may switch");
  assert.deepEqual(styles.stylesFor(98100003, "security"), ["amarr"]);
  // A user's setting stands.
  styles.setStyles(98100004, "combat", ["concord"]);
  assert.equal(styles.brainMayChoose(98100004), false);
  assert.equal(styles.applyBrainStyle(98100004, ["caldari"]).success, false);
  assert.deepEqual(styles.stylesFor(98100004, "security"), ["concord"]);
  // Player corporations: never the brain's.
  assert.equal(styles.applyBrainStyle(98199998, ["caldari"]).success, false);
  // Clearing a brain pick lets it choose again.
  styles.clearStyles(98100003, "combat");
  assert.equal(styles.sourceOf(98100003), "race");
});

test("the brain bridge reports styles and applies only allowed picks", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const bridge = fs.readFileSync(path.join(__dirname, root, "playerBotBrainBridge.js"), "utf8");
  assert.match(bridge, /command\.type === "corp-ship-style"/);
  assert.match(bridge, /applyBrainStyle\(positive\(command\.corporationID\)/);
  assert.match(bridge, /canChoose: styles\.brainMayChoose\(row\.corporationID\)/);
  const brain = fs.readFileSync(path.join(__dirname, "../addons/playerbots/brain/index.js"), "utf8");
  assert.match(brain, /known\.shipStyle\.canChoose === true/);
  assert.match(brain, /type: "corp-ship-style"/);
});

test("pilots already in another maker's hull switch over a day, each in its own slot", () => {
  setup();
  const start = 1_000_000_000_000;
  stored["/_playerBotCorpShipStyles"] = { _strictSince: start };
  styles._testing.reset();
  const due = (at) => Array.from({ length: 200 }, (_, index) => styles.switchDue(140000000 + index, at)).filter(Boolean).length;
  assert.ok(due(start) <= 5, "only a few at once");
  const half = due(start + 12 * 3_600_000);
  assert.ok(half > 60 && half < 140, `about half after 12 h (${half})`);
  assert.equal(due(start + 24 * 3_600_000), 200, "everyone within a day");
});

test("a CONCORD-style corporation's fighters split half Marshals, 35% Enforcers, 15% Pacifiers; a pilot without the skills flies what it can meanwhile", () => {
  setup();
  setupCatalog();
  styles.setStyles(98000002, "combat", ["concord"], { source: "user" });
  const counts = { Marshal: 0, Enforcer: 0, Pacifier: 0 };
  for (let id = 1; id <= 1_000; id += 1) counts[catalog.mixHull({ characterID: id, corporationID: 98000002 }, "security")] += 1;
  assert.ok(counts.Marshal > 430 && counts.Marshal < 570, JSON.stringify(counts));
  assert.ok(counts.Enforcer > 290 && counts.Enforcer < 410, JSON.stringify(counts));
  assert.ok(counts.Pacifier > 100 && counts.Pacifier < 200, JSON.stringify(counts));
  const marshalPilot = [...Array(200).keys()].map((i) => ({ characterID: i + 1, corporationID: 98000002 }))
    .find((bot) => catalog.mixHull(bot, "security") === "Marshal");
  assert.equal(catalog.styledPick(marshalPilot, "security").hullTypeID, 44996);
  // Not trained for the Marshal yet: the biggest CONCORD hull it can fly.
  const fallback = catalog.styledPick(marshalPilot, "security", { canUse: (rung) => rung.hullTypeID !== 44996 });
  assert.ok(fallback && fallback.hullTypeID !== 44996);
  // Other styles have no mix.
  styles.setStyles(98000003, "combat", ["caldari"], { source: "user" });
  assert.equal(catalog.mixHull({ characterID: 5, corporationID: 98000003 }, "security"), "");
});

test("plain modules: faction, deadspace and officer parts become the Tech II of the same kind", () => {
  setupCatalog();
  const types = {
    100: { name: "Pithum A-Type Medium Shield Booster", groupID: 40, metaGroupID: 6 },
    101: { name: "Medium Shield Booster II", groupID: 40, metaGroupID: 2 },
    102: { name: "Estamel's Modified Shield Boost Amplifier", groupID: 338, metaGroupID: 5 },
    103: { name: "Shield Boost Amplifier II", groupID: 338, metaGroupID: 2 },
    104: { name: "Republic Fleet Large Shield Extender", groupID: 38, metaGroupID: 4 },
    105: { name: "Large Shield Extender I", groupID: 38, metaGroupID: 1 },
    106: { name: "Shadow Serpentis Warp Disruptor", groupID: 52, metaGroupID: 5 },
  };
  const byName = new Map(Object.entries(types).map(([id, row]) => [row.name, Number(id)]));
  const deps = catalog._testing.deps;
  deps.registry = () => ({
    resolveItemByTypeID: (typeID) => types[typeID] || null,
    resolveItemByName: (name) => (byName.has(name) ? { success: true, match: { typeID: byName.get(name) } } : { success: false }),
  });
  deps.fittingRuntime = () => ({ getTypeAttributeValue: (typeID, name) => (name === "metaGroupID" ? (types[typeID] || {}).metaGroupID || 0 : 0) });
  assert.equal(catalog.plainTypeOf(100), 101);
  assert.equal(catalog.plainTypeOf(102), 103);
  assert.equal(catalog.plainTypeOf(104), 105, "no Tech II: Tech I");
  assert.equal(catalog.plainTypeOf(106), 106, "no plain match: kept");
  const record = catalog.plainRecord({ name: "x", fitData: [[100, 19, 1], [102, 12, 1], [101, 5, 50]] });
  assert.equal(record.plain, true);
  assert.deepEqual(record.fitData, [[101, 19, 1], [103, 12, 1], [101, 5, 50]]);
});

test("a fit the pilot cannot take as it is falls back to its plain-module twin, so it can still fight", () => {
  setup();
  setupCatalog();
  const deps = catalog._testing.deps;
  const types = {
    100: { name: "Pithum A-Type Medium Shield Booster", groupID: 40, metaGroupID: 6 },
    101: { name: "Medium Shield Booster II", groupID: 40, metaGroupID: 2 },
  };
  const baseRegistry = deps.registry();
  const fits = deps.fitall();
  fits.forEach((fit) => { fit.fitData = [[100, 19, 1]]; });
  deps.registry = () => ({
    resolveItemByTypeID: (typeID) => types[typeID] || baseRegistry.resolveItemByTypeID(typeID),
    resolveItemByName: (name) => (name === "Medium Shield Booster II" ? { success: true, match: { typeID: 101 } } : { success: false }),
  });
  deps.fittingRuntime = () => ({ getTypeAttributeValue: (typeID, name) => (name === "metaGroupID" ? (types[typeID] || {}).metaGroupID || 0 : 0) });
  catalog._testing.reset();
  styles.setStyles(98000009, "combat", ["concord"], { source: "user" });
  const bot = { characterID: 3, corporationID: 98000009 };
  const plain = catalog.styledPick(bot, "security", { canUse: (rung) => rung.plain === true });
  assert.ok(plain && plain.plain === true && plain.styled === true, JSON.stringify(plain && plain.name));
  const original = catalog.styledPick(bot, "security", {});
  assert.ok(original && !original.plain, "a pilot that can take the original gets it");
});

test("a fit that does not go online (CPU/PG) on the pilot's hull switches to its plain-module twin, keeping the hull", () => {
  setup();
  setupCatalog();
  const deps = catalog._testing.deps;
  const types = {
    100: { name: "Pithum A-Type Medium Shield Booster", groupID: 40, metaGroupID: 6 },
    101: { name: "Medium Shield Booster II", groupID: 40, metaGroupID: 2 },
  };
  const baseRegistry = deps.registry();
  deps.fitall().forEach((fit) => { fit.fitData = [[100, 19, 1]]; });
  deps.registry = () => ({
    resolveItemByTypeID: (typeID) => types[typeID] || baseRegistry.resolveItemByTypeID(typeID),
    resolveItemByName: (name) => (name === "Medium Shield Booster II" ? { success: true, match: { typeID: 101 } } : { success: false }),
  });
  deps.fittingRuntime = () => ({ getTypeAttributeValue: (typeID, name) => (name === "metaGroupID" ? (types[typeID] || {}).metaGroupID || 0 : 0) });
  let saved = {};
  deps.repo = () => ({ ensureTable() {}, read: () => ({ success: true, data: saved }), write: (t, k, v) => { saved = JSON.parse(JSON.stringify(v)); return { success: true }; } });
  catalog._testing.reset();
  styles.setStyles(98000009, "combat", ["concord"], { source: "user" });
  const bot = { characterID: 4, corporationID: 98000009 };
  const original = catalog.styledPick(bot, "security", {});
  assert.ok(original && !original.plain);
  catalog.remember(bot, "security", original);
  const twin = catalog.usePlain(bot, original.hullTypeID);
  assert.ok(twin && twin.plain === true && twin.hullTypeID === original.hullTypeID, "same hull, plain modules");
  assert.equal(catalog.assignment(bot, original.hullTypeID).plain, true, "remembered for restocking");
  assert.equal(catalog.usePlain(bot, original.hullTypeID), null, "already plain: nothing lower to switch to");
});

test("CPU/PG: the game's fitting engine decides whether a fit goes online for this pilot; unknown counts as fitting", () => {
  const resources = require(`${root}playerBotFitResources`);
  const seen = [];
  let output = { cpuOutput: 100, powerOutput: 50 };
  resources._testing.deps.fitting = () => ({
    getRequiredSlotFamily: (typeID) => ({ 1: "high", 2: "med", 3: "low", 4: "rig" }[typeID] || null),
    buildShipResourceState: (charID, ship, options) => {
      seen.push({ charID, hull: ship.typeID, flags: options.fittedItems.map((item) => item.flagID) });
      const load = options.fittedItems.length * 30;
      return { ...output, cpuLoad: load, powerLoad: load / 3 };
    },
  });
  const bot = { characterID: 77 };
  assert.equal(resources.fitsResources(bot, { hullTypeID: 587, moduleTypeIDs: [1, 1, 2] }), true, "90 CPU of 100");
  assert.deepEqual(seen[0], { charID: 77, hull: 587, flags: [27, 28, 19] }, "the pilot's own skills, real slot flags");
  assert.equal(resources.fitsResources(bot, { hullTypeID: 587, moduleTypeIDs: [1, 1, 2, 3] }), false, "120 CPU of 100");
  output = { cpuOutput: 0, powerOutput: 0 };
  assert.equal(resources.fitsResources(bot, { hullTypeID: 587, moduleTypeIDs: [1, 1, 2, 3] }), true, "no fitting data: onlining decides");
  assert.equal(resources.fitCheckStats.refused, 1);
});

test("CPU/PG answers are kept by a fingerprint of the pilot's skills, never by holding the game's skill maps", () => {
  const resources = require(`${root}playerBotFitResources`);
  let calls = 0;
  resources._testing.deps.fitting = () => ({
    getRequiredSlotFamily: () => "high",
    buildShipResourceState: () => { calls += 1; return { cpuOutput: 100, powerOutput: 100, cpuLoad: 10, powerLoad: 10 }; },
  });
  const skills = (level) => new Map([[3426, { trainedSkillLevel: level }], [3413, { trainedSkillLevel: 4 }]]);
  let map = skills(3);
  resources._testing.deps.skillMap = () => map;
  resources._testing.answers.clear();
  const bot = { characterID: 5 };
  const rung = { hullTypeID: 587, moduleTypeIDs: [1] };
  assert.equal(resources.fitsResources(bot, rung), true);
  map = skills(3); // the game rebuilt every map (someone else trained): same skills
  assert.equal(resources.fitsResources(bot, rung), true);
  assert.equal(calls, 1, "same skills, new map object: the answer is reused");
  map = skills(4); // this pilot trained
  resources.fitsResources(bot, rung);
  assert.equal(calls, 2);
  for (const row of resources._testing.answers.values()) {
    assert.ok(!Object.values(row).some((value) => value instanceof Map), "no skill map is kept");
  }
  assert.equal(resources.skillPrint(skills(3)), resources.skillPrint(skills(3)));
  assert.notEqual(resources.skillPrint(skills(3)), resources.skillPrint(skills(4)));
});
