"use strict";

// Idle bots look online on a daily curve: about 30% in the morning, about
// 70% in the evening (server time zone), one unbroken session a day each.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const curve = require("../integration/server/server/src/services/playerbots/playerBotOnlineCurveRuntime");

function share(utcMs, zone = null) {
  curve._testing.reset();
  let online = 0;
  let count = 0;
  for (let id = 1; id <= 6000; id += 1) {
    const characterID = 91000000 + id;
    if (zone !== null && curve.zoneOffset(characterID) !== zone) continue;
    count += 1;
    if (curve.inPlayHours(characterID, utcMs)) online += 1;
  }
  return online / count;
}

test("pilots of the server's time zone follow the curve in Denver time; other zones keep their own evenings", () => {
  process.env.EVEJS_PLAYER_BOTS_ONLINE_TZ = "America/Denver";
  const day = Date.UTC(2026, 11, 2); // Denver is UTC-7 in December
  const morning = share(day + (8 + 7) * 3_600_000, 0);
  const evening = share(day + (20 + 7) * 3_600_000, 0);
  assert.ok(Math.abs(morning - 0.3) < 0.06, `morning ${morning}`);
  assert.ok(Math.abs(evening - 0.7) < 0.06, `evening ${evening}`);
  // European pilots (8 hours ahead) are at their peak in Denver's morning.
  const europe = share(day + (12 + 7) * 3_600_000, 8);
  assert.ok(europe > 0.6, `europe at noon Denver ${europe}`);
  // Over the whole roster the day is flatter: nobody is ever all asleep.
  const all = share(day + (8 + 7) * 3_600_000);
  assert.ok(all > morning, `whole roster in Denver's morning ${all}`);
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
