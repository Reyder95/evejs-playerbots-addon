"use strict";

// After a restart, a docked pilot whose work has not stepped yet stays asleep
// until its first step runs, however late the scheduler reaches it. It used
// to wake 30 minutes after boot and be logged in to sit docked out of sight.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const root = "../integration/server/server/src/services/playerbots/";
const dormancy = require(`${root}playerBotDormancyRuntime`);

const docked = { stationID: 60003760, solarSystemID: 30000142 };
const haul = { status: "active", kind: "haul", stage: "load" };

function checkAt(characterID, minutesAfterBoot) {
  const realNow = Date.now;
  const at = realNow() + minutesAfterBoot * 60_000;
  Date.now = () => at;
  try {
    return dormancy.check(characterID, { operation: haul, record: docked, watched: new Set() });
  } finally {
    Date.now = realNow;
  }
}

function withBootNapHours(value, fn) {
  const before = process.env.EVEJS_PLAYER_BOTS_BOOT_NAP_HOURS;
  if (value === undefined) delete process.env.EVEJS_PLAYER_BOTS_BOOT_NAP_HOURS;
  else process.env.EVEJS_PLAYER_BOTS_BOOT_NAP_HOURS = String(value);
  try { return fn(); } finally {
    if (before === undefined) delete process.env.EVEJS_PLAYER_BOTS_BOOT_NAP_HOURS;
    else process.env.EVEJS_PLAYER_BOTS_BOOT_NAP_HOURS = before;
  }
}

test("boot nap: a pilot waiting for its first step stays asleep past 30 minutes", () => {
  withBootNapHours(undefined, () => {
    for (const minutes of [0, 29, 31, 90, 5 * 60]) {
      const sleep = checkAt(101, minutes);
      assert.ok(sleep, `asleep at boot +${minutes} min`);
      assert.equal(sleep.napOnly, true);
      assert.equal(sleep.wakeAtMs, 0, "the queued step keeps its own time");
    }
  });
});

test("boot nap: ends at the safety limit, 6 hours by default", () => {
  withBootNapHours(undefined, () => {
    assert.equal(dormancy._testing.bootNapMs(), 6 * 3_600_000);
    assert.equal(checkAt(102, 6 * 60 + 1), null);
  });
});

test("boot nap: once the first step has run, the pilot no longer naps by default", () => {
  withBootNapHours(undefined, () => {
    dormancy.clearNap(103);
    assert.equal(checkAt(103, 5), null);
  });
});

test("boot nap: EVEJS_PLAYER_BOTS_BOOT_NAP_HOURS sets the limit, never under 30 minutes or over 24 hours", () => {
  withBootNapHours(2, () => {
    assert.equal(dormancy._testing.bootNapMs(), 2 * 3_600_000);
    assert.ok(checkAt(104, 119));
    assert.equal(checkAt(104, 121), null);
  });
  withBootNapHours(0.1, () => assert.equal(dormancy._testing.bootNapMs(), dormancy.NAP_GRACE_MS));
  withBootNapHours(48, () => assert.equal(dormancy._testing.bootNapMs(), 24 * 3_600_000));
  withBootNapHours("nonsense", () => assert.equal(dormancy._testing.bootNapMs(), 6 * 3_600_000));
  withBootNapHours(0, () => assert.equal(dormancy._testing.bootNapMs(), 6 * 3_600_000));
});

test("boot nap: naps after a step keep the 30-minute presumed-lost rule", () => {
  withBootNapHours(undefined, () => {
    const now = Date.now();
    dormancy.clearNap(105);
    assert.equal(dormancy.nap(105, 60_000, now), true);
    assert.ok(checkAt(105, 1 + 29));
    assert.equal(checkAt(105, 1 + 31), null);
  });
});
