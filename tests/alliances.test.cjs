"use strict";

// Bot alliances: who allies with whom, and founding and recruiting through
// the game's alliance authority.
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const SOURCE = path.resolve(__dirname, "../integration/server/server/src/services/playerbots/playerBotAllianceFormationRuntime.js");
const A = 98000001, B = 98000002, C = 98000003, ENEMY = 98000009;

function world(overrides = {}) {
  const runtime = require(SOURCE);
  const { deps } = runtime._testing;
  runtime._testing.reset();
  const calls = [];
  let saved = {};
  const corps = new Map([
    [A, { corporationName: "Alpha", ceoID: 1, allianceID: 0 }],
    [B, { corporationName: "Bravo", ceoID: 2, allianceID: 0 }],
    [C, { corporationName: "Charlie", ceoID: 3, allianceID: 0 }],
    ...(overrides.extraCorps || []),
  ]);
  for (const [id, allianceID] of Object.entries(overrides.alliances || {})) corps.get(Number(id)).allianceID = allianceID;
  const bots = [
    { characterID: 1, characterName: "Ann", corporationID: A }, { characterID: 11, characterName: "Al", corporationID: A },
    { characterID: 2, characterName: "Bea", corporationID: B }, { characterID: 3, characterName: "Cy", corporationID: C },
  ];
  const applications = new Map();
  Object.assign(deps, {
    store: () => ({ read: () => saved, write: (value) => { saved = JSON.parse(JSON.stringify(value)); } }),
    corporations: () => ({
      getCorporationRecord: (id) => corps.get(Number(id)) || null,
      getAllianceCorporationIDs: (allianceID) => [...corps.entries()].filter(([, record]) => record.allianceID === allianceID).map(([id]) => id),
      getAllianceRecord: (allianceID) => ({ allianceName: `Alliance ${allianceID}`, executorCorporationID: (overrides.executors || {})[allianceID] || 0 }),
      findAllianceByExactName: (name) => (overrides.taken || []).includes(name),
      findCorporationByName: () => false, findAllianceByShortName: () => false, findCorporationByTickerName: () => false,
    }),
    characters: () => ({ getCharacterRecord: (id) => ({ raceID: Number(id) === 3 ? 4 : 1 }) }),
    playerBots: () => ({ listBots: () => bots }),
    settings: () => ({ allianceMode: overrides.mode ?? 1 }),
    grievances: () => ({
      getOverview: () => ({ grievances: (overrides.feuds || []).map(([victim, aggressor]) => ({ victim: { corporationID: victim }, aggressor: { corporationID: aggressor }, hostile: true })) }),
      isHostileCorporation: (left, right) => (overrides.grudges || []).some(([x, y]) => x === left && y === right),
    }),
    wars: () => ({ listAllWars: () => [] }),
    logger: () => ({ info() {}, warn() {} }),
    skills: () => ({ getCharacterSkillMap: () => new Map(), grantCharacterSkillLevels: (id, grants) => calls.push(["skill", id, grants[0].typeID]) }),
    wallet: () => ({ getCharacterWallet: () => ({ balance: 5_000_000 }), adjustCharacterBalanceAsync: async (id, amount) => { calls.push(["grant", id, amount]); return { success: true }; } }),
    space: () => ({ getActorSession: (bot) => ({ characterID: bot.characterID }) }),
    founding: () => ({ getPendingAllianceFounding: () => null }),
    corpRegistry: () => ({
      Handle_CreateAlliance: async ([name, ticker], session) => {
        calls.push(["create", session.characterID, name, ticker]);
        const corp = [...corps.entries()].find(([, record]) => record.ceoID === session.characterID)[1];
        corp.allianceID = 99000001;
      },
      Handle_ApplyToJoinAlliance: ([allianceID], session) => {
        calls.push(["apply", session.characterID, allianceID]);
        applications.set(session.characterID, { state: 1 });
      },
    }),
    allianceRegistry: () => ({ Handle_UpdateApplication: ([corporationID, , state], session) => {
      calls.push(["accept", session.characterID, corporationID, state]);
      applications.set(corps.get(corporationID).ceoID, { state: 2, corporationID, effectiveAtMs: Date.now() + 86_400_000 });
    } }),
    applications: () => ({
      getAllianceApplication: (allianceID, corporationID) => applications.get(corps.get(corporationID).ceoID) || null,
      buildEffectiveApplicationJob: (application) => ({ payload: application }),
    }),
    effective: () => ({ settleEffectiveApplication: async (job, options) => {
      calls.push(["effective", job.payload.corporationID, Boolean(options.nowMs)]);
      corps.get(job.payload.corporationID).allianceID = 99000001;
    } }),
    story: () => ({ coalitionList: () => overrides.coalitions || {}, record: (entry) => calls.push(["story", entry.text]) }),
    corpWallet: () => ({ getCorporationWalletBalance: (id) => (overrides.wallets || {})[id] || 0 }),
    departure: () => ({
      prepareAllianceDeparture: ({ allianceID, corporationID }) => {
        calls.push(["leave", corporationID, allianceID]);
        return { success: true, data: { operationID: `op-${corporationID}` } };
      },
      settleAllianceDeparture: async (operationID) => {
        corps.get(Number(operationID.slice(3))).allianceID = 0;
        return { success: true };
      },
    }),
    governance: () => ({ declareExecutorSupport: (allianceID, supporter, candidate) => {
      calls.push(["support", allianceID, supporter, candidate]);
      return { success: true };
    } }),
    images: () => ({ storeAllianceLogo: (id, bytes) => { calls.push(["logo", id, bytes.length]); return { success: true }; } }),
    formation: () => ({
      normalizeAllianceFormationOptions: (options) => options,
      validateAllianceFormationOptions: (options) => (options.name.length < 3 ? { success: false, errorMsg: "ALLIANCE_NAME_INVALID_LENGTH" } : { success: true }),
    }),
  });
  return { runtime, calls, corps, bots };
}

test("corporations with a shared enemy and no grudge between them ally", () => {
  const { runtime } = world({ feuds: [[A, ENEMY], [B, ENEMY], [C, 98000008]] });
  const corps = new Map([[A, {}], [B, {}], [C, {}]]);
  assert.deepEqual(JSON.parse(JSON.stringify(runtime._testing.karmaCoalitions(corps))), [[A, B]]);
  const grudge = world({ feuds: [[A, ENEMY], [B, ENEMY]], grudges: [[A, B]] });
  assert.equal(grudge.runtime._testing.karmaCoalitions(corps).length, 0, "a grudge keeps them apart");
});

test("at population each empire's corporations band together", () => {
  const { runtime } = world();
  const corps = new Map([[A, { corporationID: A, raceID: 1 }], [B, { corporationID: B, raceID: 1 }], [C, { corporationID: C, raceID: 4 }]]);
  assert.deepEqual(JSON.parse(JSON.stringify(runtime._testing.populationGroups(corps))), [[A, B]]);
});

test("the first run founds one alliance of two same-empire corps, whose ally joins at once", async () => {
  const { runtime, calls, bots, corps } = world({ taken: ["Rebel Alliance"] });
  await runtime.maintain(bots, { force: true });
  const [design] = JSON.parse(JSON.stringify(runtime.getOverview())).designs;
  assert.deepEqual([design.source, design.name, design.founder.corporationID], ["first-run", "Interstellar Alliance", A]);
  assert.deepEqual(design.members.map((entry) => entry.corporationID), [B], "Charlie is of another empire");
  assert.deepEqual(calls.map((call) => call[0]), ["skill", "grant", "create", "apply", "accept", "effective"]);
  assert.equal(corps.get(B).allianceID, 99000001, "a member from the start");
  assert.equal(design.status, "formed");
  await runtime.maintain(bots, { force: true });
  assert.equal(JSON.parse(JSON.stringify(runtime.getOverview())).designs.length, 1, "only once");
});

test("a karma alliance takes a science-fiction name, is founded by the biggest corp, and recruits its ally", async () => {
  const { runtime, calls, bots } = world({ feuds: [[A, ENEMY], [B, ENEMY]], taken: ["Rebel Alliance"] });
  runtime._testing.deps.store = ((saved) => () => ({ read: () => saved, write() {} }))({ designs: [], firstAllianceDesignID: "existing" });
  runtime._testing.reset();
  await runtime.maintain(bots, { force: true }); // plan, found and recruit
  const overview = JSON.parse(JSON.stringify(runtime.getOverview()));
  const [design] = overview.designs;
  assert.equal(design.name, "Interstellar Alliance", "the first free famous name");
  assert.equal(design.founder.corporationID, A, "Alpha has more pilots");
  assert.deepEqual(calls.map((call) => call[0]), ["skill", "grant", "create", "apply", "accept"], "karma allies join after the usual 24 hours");
  assert.deepEqual(calls.find((call) => call[0] === "accept"), ["accept", 1, B, 2]);
});

test("the dashboard designs alliances with a logo, and checks names and founders", async () => {
  const { runtime, calls, bots } = world({ mode: 0 });
  assert.equal(runtime.runCommand({ action: "create", name: "X", ticker: "X", founderCorporationID: A }).success, false);
  assert.equal(runtime.runCommand({ action: "create", name: "Grand Alliance", ticker: "GRAND", founderCorporationID: A, logo: "data:text/html;base64,AAAA" }).success, false);
  const made = runtime.runCommand({ action: "create", name: "Grand Alliance", ticker: "GRAND", founderCorporationID: C, memberCorporationIDs: [A, C], logo: "data:image/png;base64,iVBORw0KGgo=" });
  assert.equal(made.success, true);
  await runtime.maintain(bots, { force: true });
  await runtime.maintain(bots, { force: true });
  assert.deepEqual(calls.find((call) => call[0] === "create"), ["create", 3, "Grand Alliance", "GRAND"]);
  assert.ok(calls.find((call) => call[0] === "logo"), "the logo goes to the alliance image store");
  assert.ok(calls.find((call) => call[0] === "apply" && call[1] === 1), "Alpha applies; Charlie founded it");
  assert.equal(runtime.runCommand({ action: "delete", id: made.id }).success, false, "an alliance in game cannot be removed here");
});

test("a news coalition becomes a real alliance: members switch one per pass, executors hand over, dropped members leave", async () => {
  const OLD = 99000005, SOLO = 99000006, NEW = 99000001;
  const overrides = {
    taken: ["Rebel Alliance"],
    alliances: { [A]: OLD, [C]: OLD, [B]: SOLO },
    executors: { [OLD]: A, [SOLO]: B },
    wallets: { [B]: 9e9, [A]: 1e9 },
    coalitions: { "New Eden Defense Initiative": [A, B] },
    settingsExtra: {},
  };
  const { runtime, calls, bots, corps } = world(overrides);
  runtime._testing.deps.store = ((saved) => () => ({ read: () => saved, write() {} }))({ designs: [], firstAllianceDesignID: "existing" });
  runtime._testing.reset();

  await runtime.maintain(bots, { force: true });
  let design = JSON.parse(JSON.stringify(runtime.getOverview())).designs.find((entry) => entry.source === "news");
  assert.deepEqual([design.name, design.ticker, design.founder.corporationID], ["New Eden Defense Initiative", "NEDI", B], "the richest member founds it");
  assert.deepEqual(calls.filter((call) => call[0] === "leave"), [["leave", B, SOLO]], "the founder leaves first, alone");
  assert.ok(calls.find((call) => call[0] === "create" && call[2] === "New Eden Defense Initiative"), "founded under the news name");
  assert.equal(corps.get(A).allianceID, OLD, "one move per pass");

  calls.length = 0;
  await runtime.maintain(bots, { force: true });
  assert.deepEqual(calls.filter((call) => call[0] === "leave"), [["leave", A, OLD]]);
  assert.deepEqual(calls.filter((call) => call[0] === "support"), [["support", OLD, C, C]], "Charlie takes over the old alliance");
  assert.ok(calls.find((call) => call[0] === "apply" && call[1] === 1 && call[2] === NEW), "Alpha applies to the coalition");
  assert.ok(calls.some((call) => call[0] === "story" && /to stand with New Eden Defense Initiative/.test(call[1])));

  corps.get(A).allianceID = NEW; // the 24 hours pass
  overrides.coalitions = { "New Eden Defense Initiative": [B, C] };
  calls.length = 0;
  await runtime.maintain(bots, { force: true });
  assert.deepEqual(calls.filter((call) => call[0] === "leave"), [["leave", A, NEW]], "the news dropped Alpha, so it leaves");
});

test("news coalitions never move corporations out of an alliance with a player corporation", async () => {
  const PLAYER_ALLIANCE = 99000007, SOLO = 99000006;
  const { runtime, calls, bots } = world({
    extraCorps: [[98000050, { corporationName: "Player Corp", ceoID: 500, allianceID: PLAYER_ALLIANCE }]],
    alliances: { [A]: PLAYER_ALLIANCE, [B]: SOLO },
    coalitions: { "Players Beware": [A, B] },
  });
  runtime._testing.deps.store = ((saved) => () => ({ read: () => saved, write() {} }))({ designs: [], firstAllianceDesignID: "existing" });
  runtime._testing.reset();
  await runtime.maintain(bots, { force: true });
  assert.equal(calls.filter((call) => call[0] === "leave").length, 0);
  assert.equal(runtime.getOverview().designs.filter((entry) => entry.source === "news").length, 0, "one free corporation is not a coalition");
});

test("a news coalition holds at most the configured number of corporations", () => {
  const { runtime } = world();
  runtime._testing.deps.settings = () => ({ allianceMode: 1, coalitionMaxCorps: 2 });
  runtime._testing.deps.store = ((saved) => () => ({ read: () => saved, write() {} }))({ designs: [], firstAllianceDesignID: "existing" });
  runtime._testing.reset();
  const corps = new Map([A, B, C].map((id) => [id, { corporationID: id, allianceID: 0, members: 1 }]));
  const claimed = runtime._testing.planCoalitions(corps, { Big: [A, B, C] });
  assert.equal(claimed.size, 2);
});
