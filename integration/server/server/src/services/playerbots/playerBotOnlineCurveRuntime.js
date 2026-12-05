"use strict";

// Who looks online when idle, and who starts new work: a real server's
// population rises and falls through the day. A bot with no work and no session is shown online during
// its own play hours, with no session and no cost to the server; working
// bots are always online.
//
// The share online follows a daily curve in the server's time zone: lowest
// (default 30%) around 08:00, highest (default 70%) around 20:00. Each bot
// has its own shift (up to 3 hours either way) and, each day, its own
// threshold on that curve, so it plays one unbroken session a day whose
// length and timing change from day to day, and over the roster the share
// online matches the curve.
//
// EVEJS_PLAYER_BOTS_ONLINE_CURVE=0 turns it off (idle bots show offline).
// EVEJS_PLAYER_BOTS_ONLINE_TZ (default America/Denver),
// EVEJS_PLAYER_BOTS_ONLINE_MIN / _MAX (percent, defaults 30 / 70).

const PEAK_HOUR = 20;
const SHIFT_HOURS = 3;
const CLOCK_CACHE_MS = 30_000;

function env(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

function enabled() {
  return String(env("EVEJS_PLAYER_BOTS_ONLINE_CURVE", "1")).trim() !== "0";
}

function bounds() {
  const clamp = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(100, number)) / 100 : fallback;
  };
  const low = clamp(env("EVEJS_PLAYER_BOTS_ONLINE_MIN", 30), 0.3);
  const high = clamp(env("EVEJS_PLAYER_BOTS_ONLINE_MAX", 70), 0.7);
  return low <= high ? [low, high] : [high, low];
}

// Share of the roster online at a local hour (0-24, fractional).
function shareAt(hour, [low, high] = bounds()) {
  const middle = (low + high) / 2;
  const swing = (high - low) / 2;
  return middle + swing * Math.cos((2 * Math.PI * (hour - PEAK_HOUR)) / 24);
}

// Small integer hash to [0, 1).
function unit(a, b = 0) {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x632be5ab, 0x85ebca77)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

let clock = null;
function localClock(nowMs = Date.now()) {
  if (clock && Math.abs(nowMs - clock.at) < CLOCK_CACHE_MS) return clock;
  let hour = new Date(nowMs).getUTCHours() + new Date(nowMs).getUTCMinutes() / 60;
  let day = Math.floor(nowMs / 86_400_000);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: env("EVEJS_PLAYER_BOTS_ONLINE_TZ", "America/Denver"),
      hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    }).formatToParts(new Date(nowMs));
    const get = (type) => Number((parts.find((part) => part.type === type) || {}).value);
    hour = get("hour") + get("minute") / 60;
    day = Math.floor(Date.UTC(get("year"), get("month") - 1, get("day")) / 86_400_000);
  } catch (_) { /* UTC */ }
  clock = { at: nowMs, hour, day, bounds: bounds() };
  return clock;
}

// Each pilot lives in a time zone of its own: about half play the server's
// evenings, a third European hours, the rest Asian and Oceanic hours (hours
// ahead of the server's clock), each with its own shift of up to
// SHIFT_HOURS around that.
const ZONES = Object.freeze([[0.5, 0], [0.8, 8], [1, 16]]);
function zoneOffset(id) {
  const roll = unit(id, 2);
  return (ZONES.find(([upTo]) => roll < upTo) || ZONES[0])[1];
}

// More pilots come online while players are on (up to PLAYER_BOOST more of
// the roster), as a server's population follows its players.
const PLAYER_BOOST = 0.15;
let players = { at: 0, count: 0 };
function playersOnline(nowMs) {
  if (nowMs - players.at < 60_000) return players.count;
  let count = 0;
  try {
    const bots = require("./playerBotRuntime");
    for (const session of require("../chat/sessionRegistry").getSessions() || []) {
      const id = Math.trunc(Number(session && (session.characterID || session.charid)) || 0);
      if (id && !session._playerBotActor && !bots.getBotByCharacterID(id)) count += 1;
    }
  } catch (_) { count = 0; }
  players = { at: nowMs, count };
  return count;
}

// Whether an idle bot is in its play hours now.
function inPlayHours(characterID, nowMs = Date.now()) {
  const id = Math.trunc(Number(characterID) || 0);
  if (!id || !enabled()) return false;
  const { hour, day, bounds: range } = localClock(nowMs);
  const shift = (unit(id, 1) * 2 - 1) * SHIFT_HOURS - zoneOffset(id);
  const boost = playersOnline(nowMs) > 0 ? PLAYER_BOOST : 0;
  return unit(id, day + 1000) < Math.min(1, shareAt(hour - shift, range) + boost);
}

module.exports = { inPlayHours, shareAt, enabled, zoneOffset, _testing: { unit, localClock, zoneOffset, reset: () => { clock = null; players = { at: 0, count: 0 }; } } };
