"use strict";

// Corporation stimulus (Luna, 2026-12-07): an optional payment that keeps bot
// corporations afloat. A bot-run corporation whose master wallet is below a
// floor gets a set amount, at most once per interval. Off by default
// (amount 0). Settings: Corporations > Stimulus, or
//   EVEJS_PLAYER_BOTS_CORP_STIMULUS_M          amount in million ISK (0 = off)
//   EVEJS_PLAYER_BOTS_CORP_STIMULUS_BELOW_M    paid when the wallet is below this (million ISK)
//   EVEJS_PLAYER_BOTS_CORP_STIMULUS_EVERY_H    at most once per this many hours per corporation
// Checked once an hour, a few corporations a pass, so it never weighs on
// the game thread.

const lazy = (path) => () => require(path);
const deps = {
  settings: () => require("./playerBotConfigurationRuntime").getSettings(),
  playerBots: lazy("./playerBotRuntime"),
  corpWallet: lazy("../corporation/corpWalletState"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  repo: lazy("../../gameStore/tableRepository"),
  story: lazy("./playerBotStoryRuntime"),
  logger: lazy("../../utils/logger"),
};

const CHECK_MS = 60 * 60_000;
const PER_PASS = 40;
const MASTER_DIVISION = 1000;
const TABLE = "playerBots";
const ROW = "/_corpStimulus";
let state = null;
let repository = null;
let lastCheckAt = 0;
let cursor = 0;

const positive = (value) => { const n = Math.trunc(Number(value)); return Number.isSafeInteger(n) && n > 0 ? n : 0; };

function repo() {
  repository ||= deps.repo().createTableRepository("service:playerbots", { strict: true });
  return repository;
}
function load() {
  if (state) return state;
  try { const read = repo().read(TABLE, ROW); state = read && read.success ? read.data : null; } catch (_) { state = null; }
  if (!state || typeof state !== "object") state = { paid: {}, total: 0, count: 0 };
  state.paid ||= {};
  return state;
}
function save() {
  try { repo().write(TABLE, ROW, load()); } catch (_) { /* in memory */ }
}

function config() {
  let settings = {};
  try { settings = deps.settings() || {}; } catch (_) { settings = {}; }
  return {
    amount: Math.max(0, Number(settings.corpStimulusMillions) || 0) * 1_000_000,
    below: Math.max(0, Number(settings.corpStimulusBelowMillions) || 0) * 1_000_000,
    everyMs: Math.max(1, Number(settings.corpStimulusEveryHours) || 24) * 60 * 60_000,
  };
}

function botCorporationIDs() {
  const ids = new Set();
  try {
    const styles = deps.styles();
    for (const bot of deps.playerBots().listBots() || []) {
      const id = positive(bot.corporationID);
      if (id && !ids.has(id) && styles.isBotCorporation(id)) ids.add(id);
    }
  } catch (_) { /* none */ }
  return [...ids].sort((a, b) => a - b);
}

// One pass: a few corporations each call, the whole list within the hour.
async function tick(now = Date.now(), options = {}) {
  const { amount, below, everyMs } = config();
  if (amount <= 0) return { paid: 0, off: true };
  if (!options.force && now - lastCheckAt < CHECK_MS / 6) return { paid: 0 };
  lastCheckAt = now;
  const all = load();
  const ids = botCorporationIDs();
  if (!ids.length) return { paid: 0 };
  let paid = 0;
  const wallet = deps.corpWallet();
  for (let i = 0; i < Math.min(PER_PASS, ids.length); i += 1) {
    const corporationID = ids[(cursor + i) % ids.length];
    const last = Number(all.paid[corporationID]) || 0;
    if (now - last < everyMs) continue;
    let balance = 0;
    try { balance = Number(wallet.getCorporationWalletBalance(corporationID, MASTER_DIVISION)) || 0; } catch (_) { continue; }
    if (balance >= below) continue;
    const text = "Corporation stimulus";
    let result = null;
    try {
      result = typeof wallet.adjustCorporationWalletDivisionBalanceAsync === "function"
        ? await wallet.adjustCorporationWalletDivisionBalanceAsync(corporationID, MASTER_DIVISION, amount, { description: text },
          { source: "playerbot-corp-stimulus", idempotencyKey: `playerbots.stimulus:${corporationID}:${Math.floor(now / everyMs)}` })
        : wallet.adjustCorporationWalletDivisionBalance(corporationID, MASTER_DIVISION, amount, { description: text });
    } catch (error) { result = { success: false, message: String(error && error.message || error) }; }
    if (!result || result.success === false) continue;
    all.paid[corporationID] = now;
    all.total = (Number(all.total) || 0) + amount;
    all.count = (Number(all.count) || 0) + 1;
    paid += 1;
  }
  cursor = (cursor + PER_PASS) % Math.max(1, ids.length);
  if (paid) {
    save();
    try { deps.logger().info(`[PlayerBots] Corporation stimulus: ${paid} corporation(s) got ${Math.round(amount / 1e6)}M ISK each.`); } catch (_) { /* quiet */ }
    require("./playerBotFeatureLog").note("stimulus", "paid", `${paid} corporation(s), ${Math.round(amount / 1e6)}M ISK each`);
  }
  return { paid };
}

function summary() {
  const all = load();
  return { ...config(), total: Number(all.total) || 0, count: Number(all.count) || 0 };
}

module.exports = { tick, summary, _testing: { deps, config, reset() { state = null; repository = null; lastCheckAt = 0; cursor = 0; } } };
