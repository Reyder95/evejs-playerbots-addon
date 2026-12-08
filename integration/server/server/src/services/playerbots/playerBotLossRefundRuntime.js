"use strict";

// One-time refund of last night's paper losses (Luna, 2026-12-08).
//
// A loss-rate bug overnight sank about 100 security and piracy pilots on
// paper, and each paid for its "replacement ship" out of its wallet, down to
// 0 ISK. Once, after the first start of this build, every such pilot gets
// back what it was charged for each loss to NPCs between 2026-12-08 05:40 UTC
// and that start:
//   - security and piracy pilots only (bots, not players);
//   - losses with no pilot on the final blow (rats and other NPCs);
//   - the amount the loss actually charged, read from the pilot's wallet
//     receipt (`playerbots.sim-loss:<pilot>:<killID>`); no receipt, no refund;
//   - doctrine and capital hulls are skipped: the corporation already
//     replaced those;
//   - each kill is paid once (`playerbots.refund-20261208:<killID>`), and a
//     row flag keeps the pass from running again after it finishes.
// It starts 10 minutes after the server is up (the roster must be loaded)
// and pays a few pilots per beat, so the game thread never waits on it.
// EVEJS_PLAYER_BOTS_OVERNIGHT_REFUND=0 turns it off.

const ROW = "/_overnightRefund20261208";
const WINDOW_START_MS = Date.UTC(2026, 11, 8, 5, 40);
const START_AFTER_MS = 10 * 60_000;
const PAY_PER_BEAT = 25;
const DESCRIPTION = "Refund: overnight ship loss (fixed bug)";

const loadedAt = Date.now();
let state = null; // the row: { windowEndMs, done, paid, isk, skipped, queue, finishedAt }
let busy = false;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  killmails: lazy("../killmail/killmailState"),
  wallet: lazy("../account/walletState"),
  bots: lazy("./playerBotRuntime"),
  economy: lazy("./playerBotWarEconomyRuntime"),
  feature: lazy("./playerBotFeatureLog"),
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
};

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String((typeof process !== "undefined" && process.env && process.env.EVEJS_PLAYER_BOTS_OVERNIGHT_REFUND) || "1").trim() !== "0";
}

function note(event, text) {
  try { deps.feature().note("refund", event, text); } catch (_) { /* log is a bonus */ }
}

function load() {
  if (state) return state;
  state = null;
  try {
    const store = deps.repo();
    store.ensureTable("playerBots");
    const result = store.read("playerBots", ROW);
    if (result && result.success && result.data && typeof result.data === "object") state = result.data;
  } catch (_) { /* fresh */ }
  state ||= { windowEndMs: 0, done: false, paid: 0, isk: 0, skipped: 0, queue: null };
  return state;
}

function save() {
  try { deps.repo().write("playerBots", ROW, state); } catch (_) { /* kept in memory; the idempotency keys still guard */ }
}

// FILETIME (100 ns since 1601) to ms since 1970.
function killTimeMs(record) {
  try { return Number(BigInt(String(record && record.killTime || "0")) / 10_000n) - 11_644_473_600_000; } catch (_) { return 0; }
}

function coveredPilot(characterID) {
  try {
    const bot = deps.bots().getBotByCharacterID(positive(characterID));
    return Boolean(bot && ["security", "piracy"].includes(bot.specialty));
  } catch (_) { return false; }
}

function npcFinalBlow(record) {
  const killer = positive(record && record.finalCharacterID);
  try { return deps.economy().npcKiller(killer) === true; } catch (_) { return !killer; }
}

// The kills to look at, newest first, stopping at the window's start.
function collect(windowEndMs) {
  const queue = [];
  deps.killmails().forEachKillmailRecordDescending((record) => {
    const at = killTimeMs(record);
    if (at && at < WINDOW_START_MS) return false;
    if (!at || at >= windowEndMs) return true;
    const victimID = positive(record.victimCharacterID);
    if (victimID && npcFinalBlow(record) && coveredPilot(victimID)) {
      queue.push([positive(record.killID), victimID, positive(record.victimShipTypeID)]);
    }
    return true;
  });
  return queue;
}

// What the loss charged the pilot, from its wallet receipt (0 if none).
function chargedAmount(victimID, killID) {
  try {
    const receipt = deps.wallet().getCharacterWalletOperationReceipt(victimID, `playerbots.sim-loss:${victimID}:${killID}`);
    if (!receipt || !receipt.fingerprint) return 0;
    const amount = Number(JSON.parse(receipt.fingerprint).amount) || 0;
    return amount < 0 ? Math.floor(-amount) : 0;
  } catch (_) { return 0; }
}

async function refundOne([killID, victimID, shipTypeID]) {
  if (!killID || !victimID) return false;
  let corpReplaced = false;
  try { corpReplaced = deps.economy().doctrineOrCapital(victimID, shipTypeID) === true; } catch (_) { corpReplaced = false; }
  const amount = corpReplaced ? 0 : chargedAmount(victimID, killID);
  if (!(amount >= 1)) {
    state.skipped += 1;
    return false;
  }
  const result = await deps.wallet().adjustCharacterBalanceAsync(victimID, amount, { description: DESCRIPTION },
    { source: "playerbot-refund", idempotencyKey: `playerbots.refund-20261208:${killID}` });
  if (!result || result.success === false) {
    state.skipped += 1;
    note("failed", `kill ${killID}, pilot ${victimID}: ${String(result && result.errorMsg || "refused").slice(0, 80)}`);
    return false;
  }
  if (result.duplicate === true) return false;
  state.paid += 1;
  state.isk += amount;
  note("paid", `kill ${killID}, pilot ${victimID}: ${amount.toLocaleString("en-US")} ISK`);
  return true;
}

// Called on the reaction loop's beat; does nothing once finished.
async function maybeRun(now = Date.now()) {
  if (busy || !enabled() || now - loadedAt < START_AFTER_MS) return false;
  load();
  if (state.done) return false;
  busy = true;
  try {
    if (!Array.isArray(state.queue)) {
      state.windowEndMs ||= loadedAt;
      state.queue = collect(state.windowEndMs);
      note("started", `${state.queue.length} loss(es) to check, ${new Date(WINDOW_START_MS).toISOString()} to ${new Date(state.windowEndMs).toISOString()}`);
      save();
    }
    const batch = state.queue.splice(0, PAY_PER_BEAT);
    for (const entry of batch) {
      try { await refundOne(entry); } catch (_) { state.skipped += 1; }
    }
    if (!state.queue.length) {
      state.done = true;
      state.queue = [];
      state.finishedAt = new Date(now).toISOString();
      note("finished", `${state.paid} pilot loss(es) refunded, ${Math.round(state.isk).toLocaleString("en-US")} ISK; ${state.skipped} skipped`);
    }
    save();
    return true;
  } finally {
    busy = false;
  }
}

function status() {
  const row = load();
  return { enabled: enabled(), done: row.done === true, paid: row.paid || 0, isk: row.isk || 0, skipped: row.skipped || 0,
    pending: Array.isArray(row.queue) ? row.queue.length : null, finishedAt: row.finishedAt || null };
}

module.exports = {
  maybeRun,
  status,
  _testing: { deps, collect, chargedAmount, refundOne, killTimeMs, WINDOW_START_MS, reset(row = null) { state = row; busy = false; }, get state() { return state; } },
};
