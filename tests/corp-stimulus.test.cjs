"use strict";

// Corporation stimulus: off by default; when set, a bot corporation below the
// floor is paid once per interval.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const stimulus = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotCorpStimulusRuntime.js"));

function setup(settings, balances) {
  const d = stimulus._testing.deps;
  const paid = [];
  d.settings = () => settings;
  d.playerBots = () => ({ listBots: () => Object.keys(balances).map((id) => ({ corporationID: Number(id) })) });
  d.styles = () => ({ isBotCorporation: () => true });
  d.repo = () => ({ createTableRepository: () => ({ read: () => ({ success: false }), write: () => {} }) });
  d.logger = () => ({ info() {} });
  d.corpWallet = () => ({
    getCorporationWalletBalance: (id) => balances[id],
    adjustCorporationWalletDivisionBalance: (id, division, amount) => { paid.push([id, amount]); balances[id] += amount; return { success: true }; },
  });
  stimulus._testing.reset();
  return paid;
}

test("stimulus is off by default", async () => {
  const paid = setup({}, { 10: 0 });
  assert.equal((await stimulus.tick(Date.now(), { force: true })).off, true);
  assert.deepEqual(paid, []);
});

test("a poor bot corporation is paid once per interval; a rich one is not", async () => {
  const paid = setup({ corpStimulusMillions: 2000, corpStimulusBelowMillions: 500, corpStimulusEveryHours: 24 }, { 10: 1_000_000, 20: 900_000_000 });
  const now = Date.now();
  await stimulus.tick(now, { force: true });
  assert.deepEqual(paid, [[10, 2_000_000_000]]);
  await stimulus.tick(now + 60_000, { force: true });
  assert.equal(paid.length, 1, "not again within the interval");
});
