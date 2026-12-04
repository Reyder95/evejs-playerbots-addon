"use strict";

// Players calling for security, capsules leaving space, claimed systems
// first for sovereignty, and the HQ structure's fit.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots/");
const src = (name) => fs.readFileSync(path.join(root, `${name}.js`), "utf8");
const call = require(path.join(root, "playerBotSecurityCallRuntime.js"));
const fit = require(path.join(root, "playerBotStructureFitRuntime.js"));

test("\"security\" and \"under attack\" are calls; ordinary chat is not", () => {
  for (const line of ["security!", "Security to the Night City belt", "I'm under attack", "under  attack in P3EN-E", "tackled, need backup"]) assert.equal(call.isCall(line), true, line);
  for (const line of ["nice ship", "how is mining today", "o7"]) assert.equal(call.isCall(line), false, line);
});

test("a call brings the caller's corporation's security pilots in space, once a minute", () => {
  const d = call._testing.deps;
  const saved = { ...d };
  const engaged = [];
  const warped = [];
  call._testing.lastCall.clear();
  const ship = { itemID: 900, position: { x: 0, y: 0, z: 0 } };
  const rat = { itemID: 901, position: { x: 1000, y: 0, z: 0 } };
  const scene = { dynamicEntities: new Map([[900, ship], [901, rat]]), getShipEntityForSession: () => ship };
  d.sessions = () => ({ findSessionByCharacterID: () => ({ corporationID: 5, solarsystemid2: 30, _space: true }) });
  d.characters = () => ({ getCharacterRecord: () => ({ corporationID: 5, solarSystemID: 30 }) });
  d.spaceRuntime = () => ({ getSceneForSession: () => scene });
  d.corporations = () => ({ getCorporationRecord: () => ({ allianceID: 0 }) });
  d.policy = () => ({ isPirateNpc: (entity) => entity === rat });
  d.space = () => ({ getActorSpace: (bot) => (bot.docked ? null : { entity: {}, scene }), warp: (bot, id) => warped.push([bot.characterID, id]) });
  d.operations = () => ({ setDefensiveCombatTarget() {} });
  d.fightBack = () => ({ engage: (bot, id) => { engaged.push([bot.characterID, id]); return { engaged: true }; } });
  d.gangs = () => ({ defend: () => null });
  d.chat = () => ({ onMentioned: async () => "On my way." });
  d.logger = () => ({ info() {} });
  const bots = [
    { characterID: 1, corporationID: 5, specialty: "security" },
    { characterID: 2, corporationID: 5, specialty: "trade" },
    { characterID: 3, corporationID: 6, specialty: "security" },
    { characterID: 4, corporationID: 5, specialty: "security", docked: true },
  ];
  try {
    const result = call.onPlayerMessage({ authorCharacterID: 77, message: "security, under attack!", systemID: 30, botsInSystem: () => bots });
    assert.deepEqual(engaged, [[1, 901]], "only the caller's own security pilot in space");
    assert.equal(result.responders, 1);
    assert.equal(result.answered, true);
    assert.equal(call.onPlayerMessage({ authorCharacterID: 77, message: "security", systemID: 30, botsInSystem: () => bots }), null, "one response a minute");
  } finally { Object.assign(d, saved); }
});

test("capsules in space dock, and a docked capsule boards a spare ship before buying", () => {
  const director = src("playerBotDirectorRuntime");
  assert.doesNotMatch(director, /structureID\) > 0 \|\| Number\(character\.shipTypeID\) === 670\) continue;/);
  assert.match(director, /shelterCapsule\(candidate\.bot\)/);
  const operations = src("playerBotOperationRuntime");
  assert.match(operations, /function boardSpareShip\(bot\)/);
  assert.match(operations, /function shelterCapsule\(bot\)/);
});

test("claimed systems take more pilots and can be the only ones asked for", () => {
  const objectives = [
    { targetID: 1, systemID: 10, hops: 2 },
    { targetID: 2, systemID: 20, hops: 1 },
  ];
  const claimed = new Set([10]);
  // The runtime needs the EveJS tree around it: loaded from there when given.
  const tree = process.env.EVEJS_ROOT ? path.join(process.env.EVEJS_ROOT, "server/src/services/playerbots/playerBotSovereigntyRuntime.js") : "";
  const select = tree && fs.existsSync(tree) ? require(tree)._testing.selectNeutralHubObjectives : null;
  if (select) {
    assert.equal(select(objectives, [], claimed)[0].targetID, 1, "claimed first");
    assert.deepEqual(select(objectives, [1, 1, 1], claimed, { claimedLimit: 6 }).map((o) => o.targetID), [1, 2]);
    assert.deepEqual(select(objectives, [], claimed, { claimedOnly: true }).map((o) => o.targetID), [1]);
  }
  assert.match(src("playerBotSovereigntyRuntime"), /hasOrder\(corporationID, "expand"\)/);
  assert.match(src("playerBotDirectorRuntime"), /case "sovereignty": \{/);
});

test("a structure's fit follows its kind: weapons, defences, ammunition and services", () => {
  const d = fit._testing.deps;
  const saved = { ...d };
  const names = new Map();
  let next = 100;
  d.registry = () => ({
    resolveItemByTypeID: (id) => ({ 35833: { name: "Fortizar" }, 35825: { name: "Raitaru" }, 35835: { name: "Athanor" } })[id] || { name: `type ${id}` },
    resolveItemByName: (name) => { if (!names.has(name)) names.set(name, next++); return { success: true, match: { typeID: names.get(name), name } }; },
  });
  d.fitting = () => ({ getTypeAttributeValue: () => 0 });
  try {
    const fortizar = fit.desiredFit(35833).map((part) => part.name);
    assert.ok(fortizar.includes("Standup Anticapital Missile Launcher I"), "large structures take the anti-capital launcher");
    assert.ok(fortizar.includes("Standup Market Hub I") && fortizar.includes("Standup Cloning Center I"));
    assert.ok(fortizar.includes("Standup Super-heavy Torpedo"), "ammunition for the launcher");
    const raitaru = fit.desiredFit(35825).map((part) => part.name);
    assert.ok(raitaru.includes("Standup Manufacturing Plant I") && !raitaru.includes("Standup Anticapital Missile Launcher I"));
    assert.ok(raitaru.includes("Standup Multirole Missile Launcher I") && raitaru.includes("Standup Cruise Missile"));
    const athanor = fit.desiredFit(35835).map((part) => part.name);
    assert.ok(athanor.includes("Standup Reprocessing Facility I") && athanor.includes("Standup Moon Drill I"));
    assert.deepEqual(fit.desiredFit(587), [], "not a structure");
  } finally { Object.assign(d, saved); }
});
