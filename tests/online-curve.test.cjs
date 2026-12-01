"use strict";

// Idle bots look online on a daily curve: about 30% in the morning, about
// 70% in the evening (server time zone), one unbroken session a day each.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const curve = require("../integration/server/server/src/services/playerbots/playerBotOnlineCurveRuntime");

function share(utcMs) {
  curve._testing.reset();
  let online = 0;
  for (let id = 1; id <= 4000; id += 1) if (curve.inPlayHours(91000000 + id, utcMs)) online += 1;
  return online / 4000;
}

test("the share online follows the curve in Denver time", () => {
  process.env.EVEJS_PLAYER_BOTS_ONLINE_TZ = "America/Denver";
  const day = Date.UTC(2026, 11, 2); // Denver is UTC-7 in December
  const morning = share(day + (8 + 7) * 3_600_000);
  const evening = share(day + (20 + 7) * 3_600_000);
  assert.ok(Math.abs(morning - 0.3) < 0.05, `morning ${morning}`);
  assert.ok(Math.abs(evening - 0.7) < 0.05, `evening ${evening}`);
});

test("a bot plays one unbroken session a day, and it can be turned off", () => {
  const day = Date.UTC(2026, 11, 3);
  let changes = 0;
  let last = null;
  for (let minute = 0; minute < 24 * 60; minute += 10) {
    curve._testing.reset();
    const now = curve.inPlayHours(91000123, day + 7 * 3_600_000 + minute * 60_000);
    if (last !== null && now !== last) changes += 1;
    last = now;
  }
  assert.ok(changes <= 2, `changes ${changes}`);
  process.env.EVEJS_PLAYER_BOTS_ONLINE_CURVE = "0";
  assert.equal(curve.inPlayHours(91000123, day), false);
  delete process.env.EVEJS_PLAYER_BOTS_ONLINE_CURVE;
});
