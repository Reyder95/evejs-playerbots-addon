"use strict";

// Bots train through EveJS's own skill queue like players: a short queue is
// topped up from the bot's job plan with prerequisites first, missing
// skillbooks are bought from its own wallet while it keeps a reserve, and
// nothing is granted.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots/");
const training = require(path.join(root, "playerBotSkillTrainingRuntime.js"));
const { SKILL } = training;

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const toFiletime = (ms) => String((BigInt(ms) + 11_644_473_600_000n) * 10_000n);

function world({ skills = {}, queue = [], queueEndMs = 0, active = true, balance = 200_000_000, prices = {}, unpurchasable = [], prerequisites = {}, roster = null, curriculum = [] } = {}) {
  const state = {
    skills: new Map(Object.entries(skills).map(([typeID, level]) => [Number(typeID), { trainedSkillLevel: level }])),
    queue: queue.map(([typeID, toLevel]) => ({ trainingTypeID: typeID, trainingToLevel: toLevel })),
    queueEndMs,
    active,
    balance,
    saves: [],
    purchases: [],
  };
  training._testing.reset();
  training._testing.setDeps({
    now: () => NOW,
    bots: () => ({ getPlanningRoster: () => roster || [{ characterID: 1, characterName: "Pilot", specialty: "industry", raceID: 1 }] }),
    skillQueue: () => ({
      getQueueSnapshot: () => ({
        active: state.active && state.queue.length > 0,
        queueEntries: state.queue,
        queueEndTime: state.queueEndMs ? toFiletime(state.queueEndMs) : null,
      }),
      saveQueue: (characterID, entries, options) => {
        state.saves.push({ characterID, entries: entries.map((entry) => [entry.typeID, entry.toLevel]), options });
        state.queue = entries.map((entry) => ({ trainingTypeID: entry.typeID, trainingToLevel: entry.toLevel }));
        state.active = options.activate !== false;
      },
    }),
    skillState: () => ({ getCharacterSkillMap: () => state.skills }),
    skillbooks: () => ({
      isSkillAvailableForDirectPurchase: (typeID) => !unpurchasable.includes(typeID),
      getDirectPurchasePrice: (typeID) => prices[typeID] ?? 100_000,
      purchaseSkills: async (characterID, typeIDs) => {
        state.purchases.push([...typeIDs]);
        for (const typeID of typeIDs) {
          state.balance -= prices[typeID] ?? 100_000;
          state.skills.set(typeID, { trainedSkillLevel: 0 });
        }
      },
    }),
    wallet: () => ({ getCharacterWallet: () => ({ balance: state.balance }) }),
    operations: () => ({ requiredSkillsForType: (typeID) => prerequisites[typeID] || [] }),
    fitSkills: () => ({ getCurriculumForBot: () => curriculum }),
    override: () => ({ isOn: () => false }),
    log: () => ({ info() {}, warn() {} }),
  });
  return state;
}

const industryBot = { characterID: 1, characterName: "Builder", specialty: "industry", raceID: 1 };

test("an empty queue is filled from the job's plan, prerequisites first, every level in order", async () => {
  const state = world({
    skills: { [SKILL.industry]: 2, [SKILL.science]: 1 },
    prerequisites: { [SKILL.massProduction]: [[SKILL.industry, 2]], [SKILL.advancedIndustry]: [[SKILL.science, 5]] },
  });
  const result = await training.trainBot(industryBot);
  assert.equal(result.added, 12);
  assert.equal(state.saves.length, 1);
  const saved = state.saves[0];
  assert.deepEqual(saved.options, { activate: true, emitNotifications: false });
  assert.deepEqual(saved.entries.slice(0, 5), [
    [SKILL.industry, 3],
    [SKILL.massProduction, 1],
    [SKILL.science, 2],
    [SKILL.science, 3],
    [SKILL.industry, 4],
  ]);
  // Advanced Industry needs Science V: the prerequisites fill the twelve
  // levels, so its own book is not bought yet.
  assert.deepEqual(saved.entries.slice(-2), [[SKILL.science, 4], [SKILL.science, 5]]);
  assert.deepEqual(state.purchases, [[SKILL.massProduction, SKILL.metallurgy, SKILL.research, SKILL.laboratoryOperation]]);
});

test("a queue with more than a day left is left alone", async () => {
  const state = world({ queue: [[SKILL.industry, 5]], queueEndMs: NOW + 30 * HOUR });
  const result = await training.trainBot(industryBot);
  assert.equal(result.skipped, "queue full enough");
  assert.equal(state.saves.length, 0);
});

test("a short queue keeps what it has and is topped up behind it", async () => {
  const state = world({ skills: { [SKILL.industry]: 2 }, queue: [[SKILL.industry, 3]], queueEndMs: NOW + 2 * HOUR });
  await training.trainBot(industryBot);
  const entries = state.saves[0].entries;
  assert.deepEqual(entries[0], [SKILL.industry, 3], "the training skill stays first");
  assert.equal(entries.filter(([typeID, level]) => typeID === SKILL.industry && level === 3).length, 1, "no level is queued twice");
});

test("skillbooks come from the bot's own wallet and stop at its reserve", async () => {
  const state = world({
    balance: 21_000_000,
    prices: { [SKILL.massProduction]: 200_000, [SKILL.science]: 1_000_000 },
    skills: { [SKILL.industry]: 3 },
  });
  const result = await training.trainBot(industryBot);
  // 21M less a 20M reserve: Mass Production (0.2M) fits, Science (1M) does not.
  assert.deepEqual(state.purchases, [[SKILL.massProduction]]);
  assert.ok(state.balance >= 20_000_000);
  const queued = state.saves[0].entries.map(([typeID]) => typeID);
  assert.ok(!queued.includes(SKILL.science), "nothing is queued after a book the bot cannot buy");
  assert.ok(result.added > 0);
});

test("a bot that cannot afford its next book waits; nothing is queued or granted", async () => {
  const state = world({ balance: 5_000_000 });
  const result = await training.trainBot(industryBot);
  assert.equal(result.skipped, "cannot afford the next skillbook");
  assert.equal(state.saves.length, 0);
  assert.equal(state.purchases.length, 0);
});

test("a skill the catalogue does not sell is skipped, with what needs it; the rest of the plan goes on", async () => {
  const state = world({
    skills: { [SKILL.industry]: 5 },
    unpurchasable: [SKILL.massProduction],
    prerequisites: { [SKILL.advancedMassProduction]: [[SKILL.massProduction, 4]] },
  });
  await training.trainBot(industryBot);
  const queued = state.saves[0].entries.map(([typeID]) => typeID);
  assert.ok(!queued.includes(SKILL.massProduction));
  assert.ok(!queued.includes(SKILL.advancedMassProduction), "needs Mass Production IV");
  assert.ok(queued.includes(SKILL.science), "the plan does not stall on it");
});

test("a paused queue is resumed even when the plan has nothing to add", async () => {
  const state = world({ balance: 0, queue: [[SKILL.industry, 3]], queueEndMs: NOW + HOUR, active: false, skills: { [SKILL.industry]: 2 } });
  const result = await training.trainBot(industryBot);
  assert.equal(result.resumed, true);
  assert.deepEqual(state.saves[0].entries, [[SKILL.industry, 3]]);
  assert.equal(state.active, true);
});

test("plans follow the job: combat pilots take the fit curriculum, traders their race's hauler", () => {
  world({ curriculum: [[3300, 1], [3300, 2]] });
  const security = training.planFor({ specialty: "security" });
  assert.ok(security.some(([typeID]) => typeID === 3300));
  const sovereignty = training.planFor({ specialty: "sovereignty" });
  assert.ok(sovereignty.some(([typeID]) => typeID === 3300), "sovereignty flies security's ladder");
  const caldariTrader = training.planFor({ specialty: "trade", raceID: 1 });
  assert.ok(caldariTrader.some(([typeID]) => typeID === 3342), "Caldari Hauler");
  const minmatarTrader = training.planFor({ specialty: "trade", raceID: 2 });
  assert.ok(minmatarTrader.some(([typeID]) => typeID === 3341), "Minmatar Hauler");
  const planetary = training.planFor({ specialty: "planetary" });
  assert.equal(planetary[0][0], SKILL.commandCenterUpgrades);
  training._testing.resetDeps();
});

test("a pass looks at a few bots at a time and each at most every half hour", async () => {
  const roster = Array.from({ length: 60 }, (_, index) => ({ characterID: 100 + index, characterName: `P${index}`, specialty: "industry", raceID: 1 }));
  const state = world({ roster, skills: { [SKILL.industry]: 5 } });
  const first = training.pass();
  await first.done;
  assert.equal(first.checked, 25);
  const second = training.pass();
  await second.done;
  assert.equal(second.checked, 25);
  const third = training.pass();
  await third.done;
  assert.equal(third.checked, 10, "only the bots not yet checked this half hour");
  assert.equal(training.pass().checked, 0);
  assert.ok(state.saves.length > 0);
  assert.equal(training.getStats().failed, 0);
  training._testing.resetDeps();
});

test("off switch: EVEJS_PLAYER_BOTS_SKILL_TRAINING=0 does nothing", () => {
  world();
  process.env.EVEJS_PLAYER_BOTS_SKILL_TRAINING = "0";
  try {
    assert.equal(training.pass().skipped, true);
  } finally {
    delete process.env.EVEJS_PLAYER_BOTS_SKILL_TRAINING;
    training._testing.resetDeps();
  }
});

test("filetimes convert to wall-clock milliseconds", () => {
  assert.equal(training._testing.filetimeToMs(toFiletime(NOW)), NOW);
  assert.equal(training._testing.filetimeToMs(null), 0);
});

test("merge with provisioning: trimming never drops a skill the pilot trains or plans to train", () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const Module = require("node:module");
  const file = path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotProvisioningRuntime.js");
  const mocks = {
    "../../gameStore/tableRepository": { createTableRepository: () => ({ ensureTable() {}, read: () => ({ success: false }) }) },
    "../../utils/logger": { info() {}, warn() {} },
    "./playerBotConfigurationRuntime": { getSettings: () => ({ skillInjectorsEnabled: false }) },
    "../character/characterState": { peekCharacterRecord: () => ({ shipID: 0, shipTypeID: 0 }) },
    "../fitting/liveFittingState": { getFittedModuleItems: () => [] },
    "./playerBotOperationRuntime": { requiredSkillsForType: () => [] },
    "./playerBotSkillTrainingRuntime": { getStats: () => ({ enabled: true }), planFor: () => [[5, 3], [7, 1]] },
    "../skills/training/skillQueueRuntime": { getQueueSnapshot: () => ({ queueEntries: [{ trainingTypeID: 9, trainingToLevel: 2 }] }) },
  };
  const real = Module.createRequire(file);
  const fake = (id) => (Object.hasOwn(mocks, id) ? mocks[id] : real(id));
  const mod = { exports: {} };
  new vm.Script(Module.wrap(fs.readFileSync(file, "utf8")), { filename: file }).runInThisContext()(mod.exports, fake, mod, file, path.dirname(file));
  const map = new Map();
  for (let i = 1; i <= 350; i += 1) map.set(i, { trainedSkillLevel: 5 });
  let dropped = [];
  const skills = { getCharacterSkillMap: () => map, removeCharacterSkillTypes: (id, drop) => { dropped = drop; } };
  const count = mod.exports._testing.trimSkills({ characterID: 10, skillProfileVersion: 22 }, skills, new Map([[1, 5], [2, 5]]));
  assert.equal(count, 345);
  for (const kept of [1, 2, 5, 7, 9]) assert.ok(!dropped.includes(kept), `skill ${kept} kept`);
});

test("industrial curriculum unlocks T1 rigs early, then trains T2 and T3 skills", () => {
  const {
    INDUSTRY_RIGGING_PHASE1, INDUSTRY_T2_GOALS, INDUSTRY_T3_GOALS,
  } = training._testing;
  const industryBot = { characterID: 55, specialty: "industry", raceID: 1 };
  const ids = new Map([...new Set([
    ...INDUSTRY_RIGGING_PHASE1, ...INDUSTRY_T2_GOALS, ...INDUSTRY_T3_GOALS,
  ].map(([name]) => name))].map((name, i) => [name, 100000 + i]));
  ids.delete("Yan Jung Technology"); // Optional skill absent from the catalogue.
  training._testing.setDeps({ skillTypeID: (name) => ids.get(name), industryChain: () => ({ getPlan: () => null }) });
  try {
    const plan = training.planFor(industryBot);
    const index = (name, level) => plan.findIndex(([id, goal]) => id === ids.get(name) && goal === level);
    const core = plan.findIndex(([id]) => id === SKILL.cpuManagement);
    const rigs = ["Armor", "Shield", "Astronautics", "Drones", "Electronic Superiority",
      "Energy Weapon", "Hybrid Weapon", "Launcher", "Projectile Weapon"].map((name) => name + " Rigging");
    assert.equal(index("Jury Rigging", 3), 3);
    assert.ok(index("Jury Rigging", 4) > core);
    for (const name of rigs) {
      assert.ok(index(name, 1) > 3 && index(name, 1) < core, name);
      assert.ok(index(name, 3) > core && index(name, 4) > index(name, 3), name);
    }
    const advanced = [
      "Amarr Encryption Methods", "Caldari Encryption Methods", "Gallente Encryption Methods", "Minmatar Encryption Methods",
      "Electronic Engineering", "Mechanical Engineering", "Molecular Engineering", "Rocket Science", "Laser Physics",
      "Plasma Physics", "Electromagnetic Physics", "Graviton Physics", "High Energy Physics", "Hydromagnetic Physics",
      "Nuclear Physics", "Quantum Physics", "Amarr Starship Engineering", "Caldari Starship Engineering",
      "Gallentean Starship Engineering", "Minmatar Starship Engineering", "Advanced Small Ship Construction",
      "Advanced Medium Ship Construction", "Advanced Large Ship Construction", "Sleeper Encryption Methods",
      "Core Subsystem Technology", "Defensive Subsystem Technology", "Offensive Subsystem Technology", "Propulsion Subsystem Technology",
    ];
    for (const name of advanced) {
      assert.ok(index(name, 1) > core && index(name, 3) > index(name, 1) && index(name, 4) > index(name, 3), name);
    }
    assert.ok(index("Advanced Laboratory Operation", 1) > core);
    assert.ok(index("Advanced Laboratory Operation", 3) > index("Advanced Laboratory Operation", 1));
    assert.ok(plan.every(([id]) => Number.isInteger(id)));
  } finally { training._testing.resetDeps(); }
});

test("queued corporation industry activity skills lead the curriculum, deduplicated at the highest level", () => {
  const jobs = [
    { blueprintTypeID: 1, activity: "invention", reason: "profit", status: "claimed" },
    { blueprintTypeID: 2, activity: "manufacturing", reason: "queue", status: "queued" },
    { blueprintTypeID: 3, activity: "manufacturing", reason: "queue", status: "done" },
  ];
  const blueprints = {
    1: { activities: { invention: { skills: [{ typeID: 41, level: 2 }, { typeID: 42, level: 1 }] } } },
    2: { activities: { manufacturing: { skills: [{ typeID: 41, level: 3 }, { typeID: 43, level: 1 }] } } },
    3: { activities: { manufacturing: { skills: [{ typeID: 44, level: 5 }] } } },
  };
  training._testing.setDeps({
    industryChain: () => ({ getPlan: (id) => (id === 98000001 ? { jobs } : null) }),
    industryStaticData: () => ({ getBlueprintDefinitionByTypeID: (id) => blueprints[id] }),
    skillTypeID: () => 0,
  });
  try {
    const bot = { characterID: 55, specialty: "industry", raceID: 1, corporationID: 98000001 };
    const demand = [[41, 3], [43, 1], [42, 1]];
    assert.deepEqual(training._testing.industryDemandGoals(bot), demand);
    assert.deepEqual(training.planFor(bot).slice(0, 4), [...demand, [SKILL.industry, 3]]);
  } finally { training._testing.resetDeps(); }
});

test("each exploration curriculum starts with its own T1 frigate skill and uses the complete starter fit", () => {
  const { starterForRace } = require("../integration/server/server/src/services/playerbots/playerBotExplorationFits");
  for (const [raceID, name, hull, skill] of [
    [1, "Heron", 605, 3330], [2, "Probe", 586, 3329],
    [4, "Magnate", 29248, 3331], [8, "Imicus", 607, 3328],
  ]) {
    const fit = starterForRace(raceID);
    assert.deepEqual([fit.name, fit.hullTypeID], [name, hull]);
    assert.deepEqual(training.planFor({ specialty: "exploration", raceID })[0], [skill, 1]);
    assert.deepEqual(fit.moduleTypeIDs, [17938, 22177, 22175, 439, 31213, 31213]);
    assert.deepEqual(fit.fitCargoPlan, [{ typeID: 30013, quantity: 16, ammunition: true }]);
  }
});
