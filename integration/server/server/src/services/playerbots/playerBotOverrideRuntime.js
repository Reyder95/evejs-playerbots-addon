"use strict";

// The player override: one switch that stops all bot work at once so the
// game thread is free for people to log in and play. While it is on the
// director hands out no work, no operation takes a step, no travel leg or
// industry step starts, the add-on's cycles and every periodic pass wait, and
// every bot session is taken out of space and offline so their systems unload. Switching it off lets
// everything pick up where it stopped. It is kept across restarts.
// Dashboard: the Override button in the top bar.

const TABLE = "playerBots";
const PATH = "/_playerOverride";
let state = null;
let repo = null;

function getRepo() {
  if (!repo) {
    repo = require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
    repo.ensureTable(TABLE);
  }
  return repo;
}

function load() {
  if (state) return state;
  state = { on: false, at: 0 };
  try {
    const result = getRepo().read(TABLE, PATH);
    if (result && result.success && result.data && typeof result.data === "object") state = { on: result.data.on === true, at: Number(result.data.at) || 0 };
  } catch (_) { /* off */ }
  return state;
}

function isOn() {
  return load().on === true;
}

function set(on) {
  load();
  state = { on: on === true, at: Date.now() };
  try { getRepo().write(TABLE, PATH, state); } catch (_) { /* kept in memory */ }
  if (state.on) { try { require("./playerBotSpaceRuntime").parkAllForOverride(); } catch (_) { /* the arrival check parks them */ } }
  try { require("../../utils/logger").warn(`[PlayerBots] Player override ${state.on ? "ON: all bot work is stopped" : "off: bot work resumes"}.`); } catch (_) { /* logging is a bonus */ }
  return { success: true, on: state.on, message: state.on ? "Override on: all bot work is stopped until you switch it off." : "Override off: bots are going back to work." };
}

// How long this pilot's next step waits: 20 s at a time while the override is
// on; after it is switched off pilots are let back in evenly over RAMP_MS
// (EVEJS_PLAYER_BOTS_OVERRIDE_RAMP_MINUTES, default 10), so thousands of held
// steps do not all land in the same few seconds.
function rampMs() {
  const minutes = Number(process.env.EVEJS_PLAYER_BOTS_OVERRIDE_RAMP_MINUTES);
  return (Number.isFinite(minutes) && minutes >= 0 ? minutes : 10) * 60_000;
}

function holdMs(characterID, now = Date.now()) {
  const current = load();
  if (current.on) return 20_000;
  const ramp = rampMs();
  const since = now - (Number(current.at) || 0);
  if (!current.at || ramp <= 0 || since >= ramp) return 0;
  const slot = ((Number(characterID) || 0) * 2654435761 % 4294967296) / 4294967296 * ramp;
  return slot <= since ? 0 : Math.max(1_000, Math.min(60_000, slot - since));
}

module.exports = { isOn, set, holdMs, status: () => ({ ...load() }), _testing: { reset() { state = null; repo = null; }, setRepo(value) { repo = value; state = null; } } };
