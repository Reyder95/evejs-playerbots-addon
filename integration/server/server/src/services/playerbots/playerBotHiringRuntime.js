"use strict";

// Hiring: corporations buy new pilots.
//
// A corporation places a hire order: so many new pilots at a price each
// (HIRE_BASE_ISK for a small corporation, rising to HIRE_TOP_ISK at 500
// members). A player corporation may order at any time and any number, from
// the Corporations page; each bot corporation orders once a night on its
// own, about 100 pilots while it is small down to 10 as it grows, as far as
// its wallet and its member limit allow.
//
// Orders wait in a queue and are filled together in one nightly window:
// from WINDOW_HOUR (04:00 server time), once no player is online and the
// server's tick lag is low; after WINDOW_WAIT_HOURS it starts with players
// online, lag permitting. While it runs, the director hands out no new work
// and pilots start no new travel leg, a banner shows on the dashboard, the
// hiring corporations' leaders get a mail, their corp chat a line and local
// a short notice where players are. New pilots are created a few at a time
// between server ticks, backing off when the tick lag rises. Each pilot is
// paid for from the corporation wallet as it joins; what a corporation
// cannot pay for or fit under its member limit stays queued for
// KEEP_NIGHTS nights and is then dropped. A player's order may take the
// roster past the Settings target: the target is raised to the new size.
//
// EVEJS_PLAYER_BOTS_HIRING=0 turns it off.

const TABLE = "playerBots";
const PATH = "/_hiring";
function cfgSetting(key, fallback) {
  try { return require("./playerBotConfigurationRuntime").setting(key, fallback); } catch (_) { return fallback; }
}
// Settings > Corporations (hiring).
const hireBaseIsk = () => 1_000_000 * Number(cfgSetting("hireBaseMillions", 5));
const hireTopIsk = () => Math.max(hireBaseIsk(), 1_000_000 * Number(cfgSetting("hireTopMillions", 25)));
const HIRE_TOP_AT_MEMBERS = 500;
const botHireMax = () => Number(cfgSetting("botHireMax", 100));
const BOT_HIRE_MIN = 10;
const BOT_HIRE_MIN_AT_MEMBERS = 250;
const PLAYER_PER_NIGHT = 500;
const WINDOW_HOUR = 4;
const WINDOW_WAIT_HOURS = 3;
const WINDOW_CLOSE_HOUR = 12;
const KEEP_NIGHTS = 3;
const BATCH = 5;
const BATCH_MS = 400;
const LAG_OK_MS = 250;
const TICK_MS = 60_000;
const MAX_ORDER = 5_000;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  corporations: lazy("../corporation/corporationState"),
  memberLimit: lazy("../corporation/corporationMemberLimit"),
  wallet: lazy("../corporation/corpWalletState"),
  orders: lazy("./playerBotCorpOrdersRuntime"),
  config: lazy("./playerBotConfigurationRuntime"),
  sessions: lazy("../chat/sessionRegistry"),
  mail: lazy("./playerBotCorpMailRuntime"),
  chat: lazy("./playerBotChatRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  quiet: lazy("./playerBotQuietTravelRuntime"),
  characters: lazy("../character/characterState"),
  logger: lazy("../../utils/logger"),
  repo: () => {
    const repo = require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
    repo.ensureTable(TABLE);
    return repo;
  },
  lag: () => lagP95(),
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); if (t.unref) t.unref(); }),
};

let state = null;
let repo = null;
let timer = null;
let run = null; // the seeding in progress
let histogram = null;
const stats = { windows: 0, hired: 0, charged: 0, refused: 0, lastNote: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_HIRING || "1").trim() !== "0";
}

function lagP95() {
  try {
    if (!histogram) { histogram = require("node:perf_hooks").monitorEventLoopDelay({ resolution: 20 }); histogram.enable(); return 0; }
    const value = histogram.percentile(95) / 1e6;
    histogram.reset();
    return Math.max(0, Math.round(value - 20));
  } catch (_) { return 0; }
}

function load() {
  if (state) return state;
  state = { orders: [], nextID: 1, lastWindowDay: "", lastBotOrdersDay: "", history: [] };
  try {
    repo ||= deps.repo();
    const result = repo.read(TABLE, PATH);
    if (result && result.success && result.data && typeof result.data === "object") state = { ...state, ...result.data };
  } catch (_) { /* a fresh book */ }
  state.orders = Array.isArray(state.orders) ? state.orders : [];
  state.history = Array.isArray(state.history) ? state.history : [];
  return state;
}

function save() {
  try { repo ||= deps.repo(); repo.write(TABLE, PATH, state); } catch (_) { /* kept in memory */ }
}

function note(text) {
  stats.lastNote = text;
  try { deps.logger().info(`[PlayerBots] Hiring: ${text}`); } catch (_) { /* logging is a bonus */ }
}

function corporation(corporationID) {
  try { return deps.corporations().getCorporationRecord(positive(corporationID)) || null; } catch (_) { return null; }
}

function memberCount(corporationID) {
  try { return (deps.corporations().getCharacterIDsInCorporation(positive(corporationID)) || []).length; } catch (_) { return 0; }
}

function isBotCorporation(corporationID) {
  try { return Boolean(deps.orders().managedSpecialty(corporationID)); } catch (_) { return false; }
}

function balance(corporationID) {
  try { return Number(deps.wallet().getCorporationWalletBalance(positive(corporationID), 1000)) || 0; } catch (_) { return 0; }
}

// What one new pilot costs a corporation of this size.
function priceFor(members) {
  const share = Math.min(1, Math.max(0, Number(members) || 0) / HIRE_TOP_AT_MEMBERS);
  return Math.round((hireBaseIsk() + (hireTopIsk() - hireBaseIsk()) * share) / 100_000) * 100_000;
}

// How many a bot corporation asks for in a night: 100 down to 10.
function botHireSize(members) {
  const share = Math.min(1, Math.max(0, Number(members) || 0) / BOT_HIRE_MIN_AT_MEMBERS);
  return Math.round(botHireMax() - (botHireMax() - Math.min(BOT_HIRE_MIN, botHireMax())) * share);
}

// Room left under the corporation's member limit.
function roomFor(corporationID) {
  const record = corporation(corporationID);
  if (!record) return 0;
  const members = memberCount(corporationID);
  let limit = 0;
  try { limit = Number(deps.memberLimit().effectiveCorporationMemberLimit(record)) || 0; } catch (_) { limit = 0; }
  const botLimit = isBotCorporation(corporationID) ? Number(deps.bots().MAX_BOTS_PER_CORPORATION) || 300 : Number(deps.bots().MAX_BOTS_PER_PLAYER_CORPORATION) || 15_000;
  return Math.max(0, Math.min(limit > 0 ? limit : Infinity, botLimit) - members);
}

function openOrders(corporationID = 0) {
  return load().orders.filter((order) => order.status === "queued" && (!corporationID || positive(order.corporationID) === positive(corporationID)));
}

function quote(corporationID, quantity) {
  const members = memberCount(corporationID);
  const each = priceFor(members);
  const count = Math.max(0, Math.min(MAX_ORDER, Math.trunc(Number(quantity) || 0)));
  return { members, each, quantity: count, total: each * count, balance: balance(corporationID), room: roomFor(corporationID), queued: openOrders(corporationID).reduce((sum, order) => sum + Number(order.remaining), 0) };
}

// Place a hire order. by: "player" (dashboard) or "bot" (the nightly round).
function place(corporationID, quantity, options = {}) {
  if (!enabled()) return { success: false, message: "Hiring is switched off on this server." };
  const id = positive(corporationID);
  const record = corporation(id);
  if (!id || !record || record.deleted || record.isNPC === true) return { success: false, message: "Choose a player or bot corporation." };
  const count = Math.trunc(Number(quantity) || 0);
  if (count < 1 || count > MAX_ORDER) return { success: false, message: `Order between 1 and ${MAX_ORDER.toLocaleString("en-US")} pilots.` };
  const priced = quote(id, count);
  const data = load();
  const existing = data.orders.find((order) => order.status === "queued" && positive(order.corporationID) === id);
  if (existing) {
    existing.quantity += count;
    existing.remaining += count;
    existing.each = priced.each;
    save();
    return { success: true, message: `Added ${count} to the hire order: ${existing.remaining} pilots queued at ${deps.mail().isk(priced.each)} each. They join in the next nightly seeding.`, order: existing };
  }
  const order = { id: data.nextID, corporationID: id, quantity: count, remaining: count, each: priced.each, by: options.by === "bot" ? "bot" : "player", placedAt: deps.now(), nights: 0, status: "queued", hired: 0, paid: 0 };
  data.nextID += 1;
  data.orders.push(order);
  if (data.orders.length > 2_000) data.orders = data.orders.filter((entry) => entry.status === "queued").concat(data.orders.filter((entry) => entry.status !== "queued").slice(-200));
  save();
  return {
    success: true, order,
    message: `Hire order placed: ${count} pilots at ${deps.mail().isk(priced.each)} each (${deps.mail().isk(priced.total)} in all), paid from the corporation wallet as each joins. They join in the next nightly seeding, from 04:00 server time once no player is online.`,
  };
}

function cancel(corporationID) {
  const mine = openOrders(corporationID);
  if (!mine.length) return { success: false, message: "This corporation has no hire order waiting." };
  for (const order of mine) { order.status = "cancelled"; order.endedAt = deps.now(); }
  save();
  return { success: true, message: "Hire order cancelled. Nothing was charged for pilots that had not joined." };
}

// Each bot corporation orders once a night, as far as it can pay and fit.
function placeBotOrders(day) {
  const data = load();
  if (data.lastBotOrdersDay === day) return 0;
  data.lastBotOrdersDay = day;
  const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
  const settings = deps.config().getSettings();
  // Bot corporations never push the roster past its Settings target.
  let headroom = Math.max(0, (Number(settings.rosterTarget) || 0) - roster.length - openOrders().reduce((sum, order) => sum + Number(order.remaining), 0));
  const corporations = [...new Set(roster.map((bot) => positive(bot.corporationID)).filter(Boolean))].filter(isBotCorporation)
    .sort((a, b) => memberCount(a) - memberCount(b)); // the smallest first
  let placed = 0;
  for (const corporationID of corporations) {
    if (headroom <= 0) break;
    if (openOrders(corporationID).length) continue;
    const members = memberCount(corporationID);
    const each = priceFor(members);
    const count = Math.min(botHireSize(members), roomFor(corporationID), Math.floor(balance(corporationID) * 0.5 / each), headroom);
    if (count < 1) continue;
    if (place(corporationID, count, { by: "bot" }).success) { placed += 1; headroom -= count; }
  }
  save();
  if (placed) note(`${placed} bot corporation(s) placed their nightly hire orders.`);
  return placed;
}

function dayOf(now) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function playersOnline() {
  try { return deps.sessions().getSessions().filter((session) => session && session._playerBotActor !== true && positive(session.characterID || session.charid)).length; } catch (_) { return 0; }
}

// Is it time, and is the server calm enough?
function windowOpen(now = deps.now()) {
  const hour = new Date(now).getHours();
  if (hour < WINDOW_HOUR || hour >= WINDOW_CLOSE_HOUR) return { open: false, why: "outside the nightly window" };
  const lag = deps.lag();
  if (lag > LAG_OK_MS) return { open: false, why: `the server is busy (tick lag ${lag} ms)` };
  const players = playersOnline();
  if (players > 0 && hour < WINDOW_HOUR + WINDOW_WAIT_HOURS) return { open: false, why: `${players} player(s) online; waiting until ${String(WINDOW_HOUR + WINDOW_WAIT_HOURS).padStart(2, "0")}:00` };
  return { open: true, players };
}

// The job a new pilot takes: the corporation's most under-staffed one.
function specialtyFor(corporationID, counts) {
  const specialties = deps.bots().SPECIALTIES || [];
  let targets = null;
  try { targets = deps.orders().jobTargets(corporationID, [...counts.values()].reduce((a, b) => a + b, 0) + 1); } catch (_) { targets = null; }
  let best = null;
  let gap = -Infinity;
  for (const entry of specialties) {
    const want = Number(targets && targets[entry.id]) || 0;
    const value = want - (counts.get(entry.id) || 0);
    if (value > gap) { gap = value; best = entry; }
  }
  return best || specialties[0] || null;
}

function announce(corporationID, text, chatText) {
  // Corp chat, from one of its pilots.
  try {
    const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
    const speaker = roster.find((bot) => positive(bot.corporationID) === positive(corporationID));
    if (speaker && typeof deps.chat().speak === "function") deps.chat().speak(speaker, chatText || text, { room: `corp_${positive(corporationID)}` });
  } catch (_) { /* chat is a bonus */ }
}

// One short line in local in each system a player is in.
function announceLocal(text) {
  try {
    const systems = new Set();
    for (const session of deps.sessions().getSessions()) {
      if (!session || session._playerBotActor === true) continue;
      const systemID = positive(session.solarsystemid2 || session.solarsystemid);
      if (systemID) systems.add(systemID);
    }
    if (!systems.size) return;
    const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
    for (const systemID of systems) {
      const speaker = roster.find((bot) => positive((deps.characters().getCharacterRecord(positive(bot.characterID)) || {}).solarSystemID) === systemID);
      if (speaker && typeof deps.chat().speak === "function") deps.chat().speak(speaker, text, {});
    }
  } catch (_) { /* chat is a bonus */ }
}

function mailStart(order) {
  const mail = deps.mail();
  try {
    mail.sendToLeaders(order.corporationID, "Recruitment: your new pilots are being seeded", [
      { heading: "Hire order", lines: [
        `Corporation: ${mail.corporationLink(order.corporationID)}`,
        `New pilots ordered: <b>${order.remaining}</b>`,
        `Price: ${mail.isk(order.each)} each, ${mail.isk(order.each * order.remaining)} for the order, paid from the corporation wallet as each pilot joins.`,
      ] },
      { heading: "While this runs", lines: ["Every bot is paused: no new jobs are handed out and no new trips start until seeding is done. A second mail follows with the final count and cost."] },
    ]);
  } catch (_) { /* mail is a bonus */ }
}

function mailDone(order, joined, paid, why) {
  const mail = deps.mail();
  try {
    mail.sendToLeaders(order.corporationID, `Recruitment: ${joined} new pilot${joined === 1 ? "" : "s"} joined`, [
      { heading: "Hire order filled", lines: [
        `Corporation: ${mail.corporationLink(order.corporationID)}`,
        `New pilots added: <b>${joined}</b> of ${joined + Number(order.remaining)} ordered`,
        `Price: ${mail.isk(order.each)} each`,
        `Charged to the corporation wallet: <b>${mail.isk(paid)}</b>`,
        ...(Number(order.remaining) > 0 ? [`Still queued: ${order.remaining}${why ? ` (${why})` : ""}. They are tried again on the next night, for ${KEEP_NIGHTS} nights.`] : []),
      ] },
      { heading: "What happens next", lines: ["The new pilots take the jobs the corporation is shortest of. They need about an hour to be given ships and work, and up to a day to settle in."] },
    ]);
  } catch (_) { /* mail is a bonus */ }
}

// Fill one order; returns { joined, paid, why }.
async function fill(order) {
  const corporationID = positive(order.corporationID);
  const counts = new Map();
  const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
  for (const bot of roster) if (positive(bot.corporationID) === corporationID) counts.set(bot.specialty, (counts.get(bot.specialty) || 0) + 1);
  const limit = order.by === "player" ? PLAYER_PER_NIGHT : Number(order.remaining);
  const ceiling = Number(deps.config().getSettings().rosterCeiling) || 15_000;
  let joined = 0;
  let paid = 0;
  let why = "";
  while (order.remaining > 0 && joined < limit) {
    let lag = deps.lag();
    for (let waits = 0; lag > LAG_OK_MS && waits < 30; waits += 1) { await deps.wait(2_000); lag = deps.lag(); }
    if (lag > LAG_OK_MS) { why = "the server became busy"; break; }
    for (let index = 0; index < BATCH && order.remaining > 0 && joined < limit; index += 1) {
      if (deps.bots().getBotCount() >= ceiling) { why = "the roster is at its ceiling"; break; }
      if (roomFor(corporationID) < 1) { why = "the corporation is at its member limit"; break; }
      if (balance(corporationID) < order.each) { why = "the corporation wallet cannot pay for more"; break; }
      const specialty = specialtyFor(corporationID, counts);
      if (!specialty) { why = "no job to hire for"; break; }
      let bot = null;
      try { bot = deps.bots().createBotInTeam(specialty, corporationID, false, 0); } catch (error) { why = `a pilot could not be created (${String(error && error.message || error).slice(0, 80)})`; break; }
      if (!bot) { why = "a pilot could not be created"; break; }
      try { await deps.wallet().adjustCorporationWalletDivisionBalance(corporationID, 1000, -order.each, { description: `Recruitment: ${bot.characterName}`.slice(0, 100) }); paid += order.each; } catch (_) { /* hired; the fee could not be booked */ }
      counts.set(specialty.id, (counts.get(specialty.id) || 0) + 1);
      order.remaining -= 1;
      order.hired = Number(order.hired || 0) + 1;
      joined += 1;
    }
    if (why) break;
    if (run) run.hired += 0;
    await deps.wait(BATCH_MS);
  }
  if (!why && order.remaining > 0 && joined >= limit) why = `at most ${limit} join a night`;
  order.paid = Number(order.paid || 0) + paid;
  return { joined, paid, why };
}

async function seed(now = deps.now()) {
  if (run) return run;
  const queue = openOrders();
  if (!queue.length) return null;
  run = { startedAt: now, corporations: queue.length, ordered: queue.reduce((sum, order) => sum + Number(order.remaining), 0), hired: 0, current: 0 };
  stats.windows += 1;
  note(`seeding started: ${run.ordered} pilot(s) for ${run.corporations} corporation(s); bots are paused.`);
  announceLocal("Recruitment drive under way: new pilots are joining the corporations, so everyone is standing down for a little while.");
  try {
    // Players' orders first, then the smallest corporations.
    queue.sort((a, b) => (a.by === "player" ? 0 : 1) - (b.by === "player" ? 0 : 1) || Number(a.remaining) - Number(b.remaining));
    for (const order of queue) {
      run.current = positive(order.corporationID);
      if (order.by === "player") mailStart(order);
      announce(order.corporationID, `Recruitment: ${order.remaining} new pilots are joining us tonight at ${deps.mail().isk(order.each)} each. All hands stand down until they are aboard.`);
      const result = await fill(order);
      run.hired += result.joined;
      stats.hired += result.joined;
      stats.charged += result.paid;
      order.nights = Number(order.nights || 0) + 1;
      if (order.remaining <= 0) { order.status = "done"; order.endedAt = deps.now(); }
      else if (order.nights >= KEEP_NIGHTS) { order.status = "dropped"; order.endedAt = deps.now(); order.note = result.why; stats.refused += 1; }
      else order.note = result.why;
      if (result.joined || order.by === "player") mailDone(order, result.joined, result.paid, result.why);
      if (result.joined) announce(order.corporationID, `Recruitment done: ${result.joined} new pilots are aboard. Back to work.`);
      state.history.push({ at: deps.now(), corporationID: order.corporationID, joined: result.joined, paid: result.paid, each: order.each, by: order.by, note: result.why || "" });
      if (state.history.length > 200) state.history.splice(0, state.history.length - 200);
      save();
    }
    // A player's order may take the roster past the Settings target.
    try {
      const settings = deps.config().getSettings();
      const count = deps.bots().getBotCount();
      if (count > (Number(settings.rosterTarget) || 0)) deps.config().updateSettings({ rosterTarget: Math.min(count, Number(settings.rosterCeiling) || count) });
    } catch (_) { /* the target stays */ }
    note(`seeding done: ${run.hired} pilot(s) joined; bots are back at work.`);
    if (run.hired) announceLocal("Recruitment drive done: the new pilots are aboard and everyone is back to work.");
  } finally {
    run = null;
    save();
  }
  return { done: true };
}

function tick(now = deps.now()) {
  if (!enabled() || run) return null;
  const data = load();
  const day = dayOf(now);
  const hour = new Date(now).getHours();
  if (hour >= WINDOW_HOUR - 1 && hour < WINDOW_CLOSE_HOUR) { try { placeBotOrders(day); } catch (error) { note(`bot orders failed: ${String(error && error.message || error).slice(0, 120)}`); } }
  if (data.lastWindowDay === day || !openOrders().length) return null;
  const window = windowOpen(now);
  if (!window.open) { stats.lastNote = `waiting to seed: ${window.why}`; return null; }
  data.lastWindowDay = day;
  save();
  return seed(now).catch((error) => { run = null; note(`seeding failed: ${String(error && error.message || error).slice(0, 160)}`); });
}

// True while new pilots are being created: the director and travel wait.
function isSeeding() {
  return Boolean(run);
}

function describe(corporationID) {
  const id = positive(corporationID);
  const priced = quote(id, 1);
  const mine = openOrders(id);
  return {
    enabled: enabled(), bot: isBotCorporation(id), members: priced.members, each: priced.each, balance: priced.balance, room: priced.room,
    queued: mine.reduce((sum, order) => sum + Number(order.remaining), 0), note: (mine[0] && mine[0].note) || "",
    perNight: PLAYER_PER_NIGHT, maxOrder: MAX_ORDER, windowHour: WINDOW_HOUR, seeding: isSeeding(),
    history: load().history.filter((entry) => positive(entry.corporationID) === id).slice(-5).reverse(),
  };
}

function status() {
  return {
    enabled: enabled(), seeding: isSeeding(), run: run ? { ...run } : null, ...stats,
    queuedOrders: openOrders().length, queuedPilots: openOrders().reduce((sum, order) => sum + Number(order.remaining), 0),
    lastWindowDay: load().lastWindowDay, windowHour: WINDOW_HOUR,
  };
}

function start() {
  if (timer || !enabled()) return;
  lagP95();
  timer = setInterval(() => { if (require("./playerBotOverrideRuntime").isOn()) return; try { tick(); } catch (error) { stats.lastNote = String(error && error.message || error).slice(0, 160); } }, TICK_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  botHireSize, cancel, describe, isSeeding, place, priceFor, quote, start, status, stop, tick,
  _testing: { deps, stats, seed, fill, placeBotOrders, windowOpen, openOrders, reset() { state = null; repo = null; run = null; }, state: () => load() },
};
