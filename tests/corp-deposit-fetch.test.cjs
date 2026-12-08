"use strict";

// Corporation deposit: a pilot at headquarters with goods still at another of
// the job's stations goes to fetch them, instead of waiting at headquarters.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const deposit = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotCorpDepositRuntime.js"));

test("at headquarters with ore left at another station, the pilot flies to fetch it", async () => {
  const HQ = 1030000000000;
  const OTHER = 60003760;
  deposit.configure({
    registry: () => ({ resolveItemByTypeID: () => ({ categoryID: 25 }) }),
    store: () => ({ read: () => ({}), write() {} }),
    log: () => ({ warn() {} }),
    corporations: () => ({ getCorporationOffices: () => [] }),
    headquarters: () => ({ getHeadquarters: () => null }),
  });
  const hangars = { [HQ]: [], [OTHER]: [{ itemID: 5, typeID: 1230, quantity: 100 }] };
  const travels = [];
  const kit = {
    STEP_DELAY_MS: 1_000,
    inventory: { listHangar: (bot, stationID) => hangars[stationID] || [], listCargo: () => [], unloadCargo() {}, unitsOf: (stack) => stack.quantity },
    getCharacterRecord: () => ({ structureID: HQ }),
    record() {},
    save() {},
    finish: () => { throw new Error("must not finish with goods left"); },
    block: () => { throw new Error("must not block"); },
    travelToStation: async (operation, bot, stationID) => { travels.push(stationID); return { delayMs: 5_000 }; },
  };
  const operation = { kind: "mine", depositStationID: HQ, corporationID: 98000003, marketStationID: OTHER, stationID: OTHER, depositSources: [OTHER] };
  const step = await deposit.advance(operation, { characterID: 1 }, kit);
  assert.deepEqual(travels, [OTHER]);
  assert.equal(step.delayMs, 5_000);
  deposit.reset();
});
