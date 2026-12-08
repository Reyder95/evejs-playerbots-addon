"use strict";

// The game server's side of the brain add-on (addons/playerbots/brain).
//
// The brain runs in its own container next to a local Ollama model, so the
// thinking happens outside the EveJS server. This bridge only:
//   - queues compact events (a bot was attacked, an intruder arrived, a line
//     of chat is wanted) and posts them in one batch about once a second,
//   - every 30 s posts a compact snapshot of the bots near real players
//     (where they are, what they fly, what they are doing, who is near),
//   - applies what comes back: chat lines for the events, and a short list of
//     whitelisted commands: engage a pilot, say a line (replies, banter),
//     go home, the next job for a bot near players ("assign"), and a bot
//     corporation's priorities ("corp-priorities").
//   - listens to local chat: a player speaking where bots are gets a reply.
//   - tracks whether the brain is online; when it goes quiet (another model
//     such as gemma4 owns the GPU) one bot per watched system says so, bots
//     use built-in lines, and they say so again when it is back.
// Nothing here blocks: a slow or missing brain means the deterministic game
// logic carries on and chat uses its emergency lines.
//
// EVEJS_PLAYER_BOTS_BRAIN_URL (e.g. http://playerbots-brain:26010) turns it
// on; unset, every call answers immediately with nothing.

const FLUSH_MS = 1_000;
const SNAPSHOT_MS = 30_000;
// A line may take the model a while: the server waits up to 30 s for it
// (polling the brain every POLL_MS) before a bot falls back to a built-in
// line. A request itself never times out before the brain's own budget.
const LINE_WAIT_MS = () => Math.max(250, Number(process.env.EVEJS_PLAYER_BOTS_BRAIN_CHAT_WAIT_MS) || 30_000);
const REQUEST_TIMEOUT_MS = 20_000;
const POLL_MS = 750;
const LOCAL_LOG = 16;
const MAX_BATCH = 64;

const state = {
  queue: [],
  waiting: new Map(), // eventID -> { resolve, timer }
  timer: null,
  inFlight: false,
  lastSnapshotAt: 0,
  nextID: 1,
  failures: 0,
  disabledUntil: 0,
  localLog: new Map(), // systemID -> [{ from, text }]
  stats: { sent: 0, lines: 0, commands: 0, errors: 0, heard: 0, rawLocal: 0, rawChannel: 0, pms: 0, lastLocal: "" },
  lastError: null,
  brainOnline: null, // null until the first answer
  preferredWork: new Map(), // characterID -> { kind, until }
  corpPriorities: new Map(), // corporationID -> { priorityIDs, until }
  listening: false,
  lastReplyBySystem: new Map(),
  lastPlayerChatBySystem: new Map(), // systemID -> ms a player last spoke in local
  lastKillID: null,
  lastKillPollAt: 0,
  lastPmByRoom: new Map(),
  lastLossByBot: new Map(),
  gangCalls: new Map(), // gangID -> { primaryID, retreat, until }
  capitalCalls: new Map(), // corporationID -> { commit, until }
};
const KILL_POLL_MS = 5_000;
const PM_EVERY_MS = 8_000;
const PREFERENCE_MS = 20 * 60_000;
const CORP_PRIORITY_MS = 30 * 60_000;
const REPLY_EVERY_MS = 30_000;
const WORK_KINDS = new Set(["mining", "industry", "trade", "planetary", "combat"]);

function url() {
  return String(process.env.EVEJS_PLAYER_BOTS_BRAIN_URL || "").trim().replace(/\/+$/, "");
}

function enabled() {
  listen();
  return Boolean(url()) && Date.now() >= state.disabledUntil && typeof fetch === "function";
}

// True while the brain says another model owns the GPU (or it is down).
function paused() {
  return !enabled() || state.brainOnline === false;
}

function setBrainOnline(online) {
  if (state.brainOnline === online) return;
  const first = state.brainOnline === null;
  state.brainOnline = online;
  if (first && online) return; // no notice for the normal start
  try { require("./playerBotChatRuntime").announceBrainState(online, oneBotPerWatchedSystem()); } catch (_) { /* best effort */ }
}

// The brain was late answering a player (Luna, 2026-12-05): the bot told
// the player so (playerBotChatRuntime), the server log and the dashboard
// (status().late) say so, and bots run on their own lines (the brain-offline
// routine) until the brain answers a probe on time again.
const PROBE_EVERY_MS = 60_000;
function noteLate(bot, kind) {
  state.stats.late = (state.stats.late || 0) + 1;
  state.lastLate = { at: new Date().toISOString(), name: String(bot && bot.characterName || ""), kind: String(kind || "") };
  state.lastError = `late: no answer for ${state.lastLate.name} (${state.lastLate.kind}) in ${Math.round(REPLY_WAIT_MS() / 1000)} s`;
  try {
    require("../../utils/logger").warn(`[PlayerBots] The brain did not answer ${state.lastLate.name} (${state.lastLate.kind}) within ${Math.round(REPLY_WAIT_MS() / 1000)} s; bots use their own lines until it answers on time again.`);
  } catch (_) { /* no logger */ }
  if (state.lateOffline) return;
  state.lateOffline = true;
  setBrainOnline(false);
  scheduleProbe();
}

function scheduleProbe() {
  if (state.probeTimer) return;
  state.probeTimer = setTimeout(() => {
    state.probeTimer = null;
    probe().catch(() => {}).finally(() => { if (state.lateOffline) scheduleProbe(); });
  }, PROBE_EVERY_MS);
  if (state.probeTimer.unref) state.probeTimer.unref();
}

// One short line asked of the brain; answered within the reply wait, the
// brain is back.
async function probe() {
  if (!state.lateOffline || !enabled()) return;
  let bot = null;
  try {
    const bots = require("./playerBotRuntime");
    bot = (typeof bots.getPlanningRoster === "function" ? bots.getPlanningRoster() : bots.listBots())[0] || null;
  } catch (_) { bot = null; }
  if (!bot) return;
  const started = Date.now();
  const text = await askLine(bot, "probe", { note: "a quick check that you are answering: one short line in character" }, REPLY_WAIT_MS());
  if (text && Date.now() - started <= REPLY_WAIT_MS()) {
    state.lateOffline = false;
    state.stats.probesAnswered = (state.stats.probesAnswered || 0) + 1;
    try { require("../../utils/logger").info("[PlayerBots] The brain answered on time again; bots use its words again."); } catch (_) { /* no logger */ }
    setBrainOnline(true);
  }
}

function oneBotPerWatchedSystem() {
  let watched = new Set();
  try { watched = require("./playerBotQuietTravelRuntime").playerSystems(); } catch (_) { return []; }
  const playerSystems = new Set();
  for (const session of require("../chat/sessionRegistry").getSessions()) {
    if (session && session._playerBotActor !== true) playerSystems.add(positive(session.solarsystemid2 || session.solarsystemid));
  }
  const bots = require("./playerBotRuntime");
  const space = require("./playerBotSpaceRuntime");
  const roster = typeof bots.getPlanningRoster === "function" ? bots.getPlanningRoster() : bots.listBots();
  const chosen = new Map();
  for (const bot of roster) {
    const presence = space.getBotPresenceInfo(bot);
    const systemID = positive(presence && presence.solarSystemID);
    if (!systemID || !playerSystems.has(systemID) || !watched.has(systemID) || chosen.has(systemID)) continue;
    chosen.set(systemID, bot);
  }
  return [...chosen.values()];
}

// Players talking in local where bots are get an answer now and then.
function listen() {
  if (state.listening) return;
  state.listening = true;
  try {
    const chat = require("../../_secondary/chat/chatRuntime");
    chat.on("local-message", (event) => {
      try { onLocalMessage(event); } catch (_) { /* chat never breaks chat */ }
    });
    chat.on("channel-message", (event) => {
      try { onChannelMessage(event); } catch (_) { /* chat never breaks chat */ }
    });
  } catch (_) { state.listening = false; }
}

// A player asked to be called something: every bot uses it from now on, and
// the brain remembers it.
function notePlayerName(authorID, message, authorName = "") {
  let result = null;
  try { result = require("./playerBotPlayerNamesRuntime").noteMessage(authorID, message); } catch (_) { result = null; }
  if (result && result.changed) {
    state.stats.names = (state.stats.names || 0) + 1;
    noteEvent("player-name", { playerCharacterID: positive(authorID), characterName: String(authorName || ""), name: result.name });
  }
  return result;
}

// Whether a message calls a bot by name. The full name anywhere; a first or
// last name when the message addresses it (at the start, after "@" or a
// greeting, or followed by a comma or question mark), or anywhere when it is
// a rare word of 5+ letters. Short common words ("Sun", "Fly", "Iron") in a
// sentence no longer count.
const COMMON_WORDS = new Set(["about", "after", "again", "black", "blood", "brave", "dark", "doing", "earth", "fight", "first", "going",
  "great", "green", "heavy", "hello", "honor", "iron", "light", "local", "money", "never", "night", "north", "other", "power", "quick",
  "right", "river", "rock", "salt", "shadow", "ships", "silver", "south", "star", "stars", "steel", "stone", "storm", "sweet", "there",
  "thing", "think", "thunder", "today", "under", "water", "where", "white", "winter", "wolf", "world", "young", "safe", "gate", "home",
  "hunter", "miner", "mining", "pilot", "space", "trade", "trader", "venture", "victory", "wind", "fire", "frost", "gold", "rose", "hope"]);
function namesBot(bot, folded, fold) {
  const full = fold(bot.characterName);
  if (full.length >= 3 && folded.includes(full)) return true;
  for (const part of full.split(/[^a-z0-9]+/).filter((piece) => piece.length >= 3)) {
    const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const addressed = new RegExp(`(^|@|\\b(?:hey|hi|hello|yo|ty|thanks|thx|o7|o/|sup|oi)\\s+)${escaped}\\b|\\b${escaped}\\s*[,:?]`);
    if (addressed.test(folded)) return true;
    if (part.length >= 5 && !COMMON_WORDS.has(part) && new RegExp(`\\b${escaped}\\b`).test(folded)) return true;
  }
  return false;
}

function readCharacterRecord(characterID) {
  const chars = require("../character/characterState");
  const fn = chars.peekCharacterRecord || chars.readSharedCharacterRecord || chars.getCharacterRecord;
  return (typeof fn === "function" ? fn(characterID) : null) || {};
}

function onLocalMessage(event) {
  state.stats.rawLocal += 1;
  const authorID = positive(event && event.authorCharacterID || event && event.entry && event.entry.characterID);
  // Docked sessions can report no system: the room name (local_<id>) or the
  // author's character record still say where they are.
  const roomSystem = positive((/_(\d+)$/.exec(String(event && event.roomName || "")) || [])[1]);
  let systemID = positive(event && event.solarSystemID) || roomSystem;
  if (!systemID && authorID) {
    try { systemID = positive(readCharacterRecord(authorID).solarSystemID); } catch (_) { systemID = 0; }
  }
  state.stats.lastLocal = `${String(event && event.roomName || "?")} sys ${systemID} author ${authorID}`;
  if (!authorID || !systemID) return;
  // The system's recent local (players and bots), for the model's context.
  let authorName = String(event.entry && (event.entry.characterName || event.entry.name) || "");
  if (!authorName) { try { authorName = String(readCharacterRecord(authorID).characterName || authorID); } catch (_) { authorName = String(authorID); } }
  const log = state.localLog.get(systemID) || [];
  const authorIsBot = Boolean(require("./playerBotRuntime").getBotByCharacterID(authorID));
  log.push({ from: authorName, characterID: authorID, player: !authorIsBot, at: Date.now(),
    text: String(event.message || "").replace(/<url=[^>]*>(.*?)<\/url>/g, "$1").slice(0, 300) });
  while (log.length > LOCAL_LOG) log.shift();
  state.localLog.set(systemID, log);
  if (state.localLog.size > 2_000) state.localLog.delete(state.localLog.keys().next().value);
  const bots = require("./playerBotRuntime");
  if (bots.getBotByCharacterID(authorID)) return; // bots do not answer bots here
  state.stats.heard += 1;
  state.lastPlayerChatBySystem.set(systemID, Date.now());
  if (state.lastPlayerChatBySystem.size > 2_000) state.lastPlayerChatBySystem.delete(state.lastPlayerChatBySystem.keys().next().value);
  notePlayerName(authorID, event.message, authorName);
  // Recruitment ads and WTB posts (playerBotSocialRuntime).
  try { require("./playerBotSocialRuntime").onPlayerChat({ authorCharacterID: authorID, message: event.message, systemID }); } catch (_) { /* chat carries on */ }
  // Intel and threats ("reds in X", "coming for your Astrahus").
  try {
    require("./playerBotChatIntelRuntime").onPlayerMessage({ authorCharacterID: authorID, message: event.message, channel: "local", systemID,
      corporationIDs: [...new Set(botsInSystem(systemID).map((bot) => positive(bot.corporationID)))] });
  } catch (_) { /* chat carries on */ }
  // A call for security ("security", "under attack") brings the player's
  // corporation's security pilots (playerBotSecurityCallRuntime).
  try {
    const call = require("./playerBotSecurityCallRuntime").onPlayerMessage({ authorCharacterID: authorID, message: event.message, systemID, botsInSystem, local: log.slice(0, -1) });
    if (call && call.answered) { state.lastReplyBySystem.set(systemID, Date.now()); return; }
  } catch (_) { /* answered as ordinary chat below */ }
  const candidates = botsInSystem(systemID);
  if (!candidates.length) { state.stats.noBots = (state.stats.noBots || 0) + 1; return; }
  const local = log.slice(0, -1);
  // A bot named in the message answers, outside the per-system limit.
  const text = String(event.message || "").toLowerCase();
  // The full name, or a first or last name of 3+ letters as a whole word
  // (accents folded: "Bjornsson" matches "Bjørnsson").
  const fold = (value) => String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ø/g, "o").replace(/æ/g, "ae");
  const folded = fold(text);
  const named = text.length >= 3 && candidates.find((bot) => namesBot(bot, folded, fold));
  if (named) {
    state.stats.named = (state.stats.named || 0) + 1;
    require("./playerBotChatRuntime").onMentioned(named, { authorCharacterID: authorID, message: event.message, local }).catch(() => {});
    return;
  }
  if (Date.now() - Number(state.lastReplyBySystem.get(systemID) || 0) < REPLY_EVERY_MS) { state.stats.throttled = (state.stats.throttled || 0) + 1; return; }
  state.stats.replies = (state.stats.replies || 0) + 1;
  state.lastReplyBySystem.set(systemID, Date.now());
  if (state.lastReplyBySystem.size > 5_000) state.lastReplyBySystem.delete(state.lastReplyBySystem.keys().next().value);
  const bot = candidates[Math.floor(Math.random() * candidates.length)];
  require("./playerBotChatRuntime")._testing.said.delete(positive(bot.characterID));
  require("./playerBotChatRuntime").onPlayerLocal(bot, { authorCharacterID: authorID, message: event.message, local }).catch(() => {});
}

// Bots in each system, docked or in space, rebuilt at most every 5 s instead
// of searching the whole roster on every local message.
const SYSTEM_INDEX_MS = 5_000;
let systemIndex = { at: 0, bySystem: new Map() };
function botsInSystem(systemID) {
  if (Date.now() - systemIndex.at > SYSTEM_INDEX_MS) {
    const bots = require("./playerBotRuntime");
    const characters = require("../character/characterState");
    const roster = typeof bots.getPlanningRoster === "function" ? bots.getPlanningRoster() : bots.listBots();
    const bySystem = new Map();
    const readChar = characters.peekCharacterRecord || characters.readSharedCharacterRecord || characters.getCharacterRecord;
    for (const bot of roster) {
      const where = positive(((typeof readChar === "function" ? readChar(positive(bot.characterID)) : null) || {}).solarSystemID);
      if (!where) continue;
      if (!bySystem.has(where)) bySystem.set(where, []);
      bySystem.get(where).push(bot);
    }
    systemIndex = { at: Date.now(), bySystem };
  }
  return systemIndex.bySystem.get(positive(systemID)) || [];
}

// A player wrote to a bot in a private conversation.
function onChannelMessage(event) {
  state.stats.rawChannel += 1;
  const roomName = String(event && event.roomName || "");
  // Corp chat: a player's call for security is answered there too; intel
  // and threats are acted on; a bot named there answers in corp chat.
  if (/^corp_\d+$/i.test(roomName)) {
    try {
      const entry = event.entry || event.record || {};
      const authorID = positive(entry.characterID || entry.authorCharacterID || entry.senderID);
      if (authorID && !require("./playerBotRuntime").getBotByCharacterID(authorID)) {
        state.stats.corpHeard = (state.stats.corpHeard || 0) + 1;
        const corporationID = positive((/^corp_(\d+)$/i.exec(roomName) || [])[1]);
        const call = require("./playerBotSecurityCallRuntime").onPlayerMessage({ authorCharacterID: authorID, message: entry.message, botsInSystem });
        try { require("./playerBotChatIntelRuntime").onPlayerMessage({ authorCharacterID: authorID, message: entry.message, channel: "corp", corporationIDs: [corporationID] }); } catch (_) { /* intel is a bonus */ }
        if (!(call && call.answered)) answerInRoom(roomName, authorID, entry.message, (bot) => positive(bot.corporationID) === corporationID, "corp-reply");
      }
    } catch (_) { /* corp chat carries on */ }
    return;
  }
  // Fleet chat: the fleet commander's orders; intel; a bot named answers.
  if (/^fleet_\d+$/i.test(roomName)) {
    try {
      const entry = event.entry || event.record || {};
      const authorID = positive(entry.characterID || entry.authorCharacterID || entry.senderID);
      if (authorID && !require("./playerBotRuntime").getBotByCharacterID(authorID)) {
        state.stats.fleetHeard = (state.stats.fleetHeard || 0) + 1;
        const order = require("./playerBotFleetOrdersRuntime").onFleetMessage({ roomName, authorCharacterID: authorID, message: entry.message });
        let fleetBots = [];
        try {
          const fleet = require("../fleets/fleetRuntime").getFleetByID(positive((/^fleet_(\d+)$/i.exec(roomName) || [])[1]));
          const bots = require("./playerBotRuntime");
          fleetBots = fleet && fleet.members ? [...fleet.members.keys()].map((id) => bots.getBotByCharacterID(positive(id))).filter(Boolean) : [];
        } catch (_) { fleetBots = []; }
        try { require("./playerBotChatIntelRuntime").onPlayerMessage({ authorCharacterID: authorID, message: entry.message, channel: "fleet", corporationIDs: [...new Set(fleetBots.map((bot) => positive(bot.corporationID)))] }); } catch (_) { /* intel is a bonus */ }
        if (!order) answerInRoom(roomName, authorID, entry.message, (bot) => fleetBots.includes(bot), "fleet-reply", fleetBots);
      }
    } catch (_) { /* fleet chat carries on */ }
    return;
  }
  const match = /^private_(\d+)_(\d+)$/i.exec(roomName);
  if (!match) return;
  const entry = event.entry || event.record || {};
  const authorID = positive(entry.characterID || entry.authorCharacterID || entry.senderID);
  const bots = require("./playerBotRuntime");
  if (!authorID || bots.getBotByCharacterID(authorID)) return;
  state.stats.pms += 1;
  notePlayerName(authorID, entry.message, entry.characterName || entry.name || "");
  const otherID = positive(match[1]) === authorID ? positive(match[2]) : positive(match[1]);
  const bot = bots.getBotByCharacterID(otherID);
  if (!bot) return;
  // A pilot a player talks to in private is real for a while, wherever it is.
  try { require("./playerBotSightRuntime").pin(bot.characterID); } catch (_) { /* stays data */ }
  if (Date.now() - Number(state.lastPmByRoom.get(roomName) || 0) < PM_EVERY_MS) return;
  state.lastPmByRoom.set(roomName, Date.now());
  if (state.lastPmByRoom.size > 5_000) state.lastPmByRoom.delete(state.lastPmByRoom.keys().next().value);
  try { require("./playerBotChatIntelRuntime").onPlayerMessage({ authorCharacterID: authorID, message: entry.message, channel: "pm", corporationIDs: [positive(bot.corporationID)] }); } catch (_) { /* intel is a bonus */ }
  // Talking builds an acquaintance (playerBotLifeRuntime); the brain's life
  // loop reads what it becomes.
  try { require("./playerBotLifeRuntime").relate(bot.characterID, authorID, 0.02); } catch (_) { /* life is a bonus */ }
  require("./playerBotChatRuntime").onPrivateMessage(bot, { authorCharacterID: authorID, message: entry.message, roomName }).catch(() => {});
}

// A player wrote in corp or fleet chat: a bot named there answers in the
// room (with the brain's tools, like a private chat).
const ROOM_REPLY_EVERY_MS = 20_000;
function answerInRoom(roomName, authorID, message, belongs, kind, pool = null) {
  const fold = (value) => String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ø/g, "o").replace(/æ/g, "ae");
  const folded = fold(message);
  if (folded.length < 3) return false;
  const bots = require("./playerBotRuntime");
  const candidates = pool || (typeof bots.getPlanningRoster === "function" ? bots.getPlanningRoster() : bots.listBots()).filter(belongs);
  const named = candidates.find((bot) => namesBot(bot, folded, fold));
  if (!named) return false;
  if (Date.now() - Number(state.lastPmByRoom.get(`${roomName}:${named.characterID}`) || 0) < ROOM_REPLY_EVERY_MS) return false;
  state.lastPmByRoom.set(`${roomName}:${named.characterID}`, Date.now());
  notePlayerName(authorID, message);
  try { require("./playerBotLifeRuntime").relate(named.characterID, authorID, 0.02); } catch (_) { /* life is a bonus */ }
  require("./playerBotChatRuntime").onRoomMessage(named, { authorCharacterID: authorID, message, roomName, kind }).catch(() => {});
  return true;
}

// New killmails since the last look: bots gloat over kills, salt over losses,
// the brain remembers both, and a loss to a pilot starts a grudge hunt.
function pollKillmails(now = Date.now()) {
  if (now - state.lastKillPollAt < KILL_POLL_MS) return;
  state.lastKillPollAt = now;
  let killmails;
  try { killmails = require("../killmail/killmailState"); } catch (_) { return; }
  const highest = positive(killmails.getHighestKillmailID());
  if (state.lastKillID === null) { state.lastKillID = highest; return; } // no replay of old kills
  if (highest <= state.lastKillID) return;
  // Up to 500 new killmails a pass (paper losses out of sight add up at scale).
  const from = Math.max(state.lastKillID + 1, highest - 499);
  state.lastKillID = highest;
  const bots = require("./playerBotRuntime");
  const names = (id) => { try { return String(readCharacterRecord(id).characterName || ""); } catch (_) { return ""; } };
  for (let killID = from; killID <= highest; killID += 1) {
    let record;
    try { record = killmails.getKillmailRecord(killID); } catch (_) { record = null; }
    if (!record) continue;
    const victimID = positive(record.victimCharacterID);
    const killerID = positive(record.finalCharacterID);
    const systemID = positive(record.solarSystemID);
    const victimBot = victimID && bots.getBotByCharacterID(victimID);
    const killerBot = killerID && bots.getBotByCharacterID(killerID);
    const shipTypeID = positive(record.victimShipTypeID);
    // The cost of war, capital losses, and the corp replacing doctrine ships.
    try {
      const economy = require("./playerBotWarEconomyRuntime");
      let refundCap = null;
      try { refundCap = require("./playerBotSimJobRuntime").chargedFor(killID); } catch (_) { refundCap = null; }
      if (victimBot) economy.recordLoss(victimID, shipTypeID, killerID, Number(record.iskLost) || 0, refundCap);
      else if (killerBot) economy.recordKill(killerID, shipTypeID);
    } catch (_) { /* tracking is best effort */ }
    if (victimBot) { try { require("./playerBotCapitalRuntime").noteLoss(victimID, shipTypeID); } catch (_) { /* not a capital */ } }
    if (victimBot && killerID && !killerBot) {
      // A pod kill right after the ship loss is one loss, not two.
      const recent = now - Number(state.lastLossByBot.get(victimID) || 0) < 120_000;
      state.lastLossByBot.set(victimID, now);
      if (state.lastLossByBot.size > 5_000) state.lastLossByBot.delete(state.lastLossByBot.keys().next().value);
      try { require("./playerBotFightBackRuntime").noteLoss(victimBot, killerID); } catch (_) { /* hunts are optional */ }
      noteEvent("loss", { characterID: victimID, killerCharacterID: killerID, killerName: names(killerID), systemID, shipName: typeNameOf(shipTypeID) });
      if (!recent) require("./playerBotChatRuntime").onLoss(victimBot, { killerCharacterID: killerID, systemID }).catch(() => {});
    }
    if (killerBot && victimID && !victimBot) {
      noteEvent("kill", { characterID: killerID, victimCharacterID: victimID, victimName: names(victimID), systemID, shipName: typeNameOf(shipTypeID) });
      require("./playerBotChatRuntime").onKill(killerBot, { victimCharacterID: victimID, systemID }).catch(() => {});
    }
  }
}

// What the brain wants a bot near players to do next, if anything.
function preferredWork(characterID) {
  const entry = state.preferredWork.get(positive(characterID));
  if (!entry || entry.until < Date.now()) return null;
  return entry.kind;
}

// A bot corporation's priorities as the brain set them (dashboard ones win).
function corporationPriorities(corporationID) {
  const entry = state.corpPriorities.get(positive(corporationID));
  if (!entry || entry.until < Date.now()) return null;
  return entry.priorityIDs;
}

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function schedule() {
  if (state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    flush().catch(() => {});
  }, FLUSH_MS);
  if (state.timer.unref) state.timer.unref();
}

async function post(path, body) {
  const response = await fetch(`${url()}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`brain ${response.status}`);
  return response.json();
}

async function flush() {
  try { pollKillmails(); } catch (_) { /* never blocks the batch */ }
  // A heartbeat keeps snapshots flowing even when nothing happens.
  if (!state.queue.length && Date.now() - state.lastSnapshotAt >= SNAPSHOT_MS && enabled()) {
    state.queue.push({ id: state.nextID++, type: "heartbeat", at: Date.now() });
  }
  if (state.inFlight || !state.queue.length) return;
  if (!enabled()) {
    for (const event of state.queue.splice(0)) settle(event.id, null);
    return;
  }
  state.inFlight = true;
  const batch = state.queue.splice(0, MAX_BATCH);
  try {
    const now = Date.now();
    const snapshot = now - state.lastSnapshotAt >= SNAPSHOT_MS ? buildSnapshot() : null;
    if (snapshot) state.lastSnapshotAt = now;
    const result = await post("/v1/events", { events: batch, snapshot });
    state.stats.sent += batch.length;
    state.failures = 0;
    if (result && result.brain && typeof result.brain.online === "boolean" && !state.lateOffline) setBrainOnline(result.brain.online);
    for (const line of (result && result.lines) || []) {
      state.stats.lines += 1;
      settle(line.eventID, String(line.text || ""));
    }
    applyCommands((result && result.commands) || []);
    if (result && Array.isArray(result.guides)) {
      try { require("./playerBotCorpVoiceRuntime").noteLessons(result.guides); } catch (_) { /* shown when the brain sends them again */ }
    }
  } catch (error) {
    state.stats.errors += 1;
    state.lastError = String(error && error.message || error).slice(0, 160);
    state.failures += 1;
    // Back off after repeated failures; the game never waits on the brain.
    if (state.failures >= 3) {
      state.disabledUntil = Date.now() + 60_000;
      setBrainOnline(false);
    }
  } finally {
    // Lines still being written stay waiting (until LINE_WAIT_MS); the rest
    // of the batch is done.
    for (const event of batch) {
      if (event.type !== "line") { settle(event.id, null); continue; }
      // A probe is waited on while the brain is "offline" for being late.
      if ((state.brainOnline === false && event.kind !== "probe") || state.failures) settle(event.id, null);
    }
    state.inFlight = false;
    if (state.waiting.size && enabled()) {
      if (!state.queue.some((event) => event.type === "poll")) state.queue.push({ id: state.nextID++, type: "poll", at: Date.now() });
      if (!state.timer) { state.timer = setTimeout(() => { state.timer = null; flush().catch(() => {}); }, POLL_MS); if (state.timer.unref) state.timer.unref(); }
    }
    if (state.queue.length) schedule();
  }
}

function settle(eventID, text) {
  const waiter = state.waiting.get(eventID);
  if (!waiter) return;
  state.waiting.delete(eventID);
  clearTimeout(waiter.timer);
  waiter.resolve(text || null);
}

function enqueue(event) {
  const id = state.nextID++;
  state.queue.push({ id, at: Date.now(), ...event });
  if (state.queue.length > MAX_BATCH * 4) state.queue.splice(0, state.queue.length - MAX_BATCH * 4);
  schedule();
  return id;
}

// A line of chat for a bot; resolves to null when the brain cannot answer in time.
// A player who talks to a bot expects an answer soon: replies wait at most
// REPLY_WAIT_MS for the model. 10 s was shorter than one queued request on a
// 24B model (the brain itself gives a line 8 s, then retries once), so
// replies to players were dropped whenever the GPU was busy.
const REPLY_WAIT_MS = () => {
  try { return Math.max(1000, 1000 * Number(require("./playerBotConfigurationRuntime").setting("chatReplyWaitSeconds", 25))); } catch (_) { return Math.max(250, Number(process.env.EVEJS_PLAYER_BOTS_BRAIN_REPLY_WAIT_MS) || 25_000); }
};
const REPLY_KINDS = new Set(["reply", "mention", "pm", "corp-reply", "fleet-reply", "interpret"]);
function corpVoice(corporationID) {
  try { return require("./playerBotCorpVoiceRuntime").voiceFor(corporationID); } catch (_) { return ""; }
}

function requestLine(bot, kind, values = {}) {
  if (!enabled()) return Promise.resolve(null);
  const waitMs = REPLY_KINDS.has(String(kind)) ? Math.min(REPLY_WAIT_MS(), LINE_WAIT_MS()) : LINE_WAIT_MS();
  return askLine(bot, kind, values, waitMs);
}

function askLine(bot, kind, values, waitMs) {
  // A player is waiting on these: send the batch now, not on the next beat.
  const urgent = REPLY_KINDS.has(String(kind)) || kind === "probe";
  return new Promise((resolve) => {
    if (urgent && state.timer) { clearTimeout(state.timer); state.timer = null; }
    const id = enqueue({
      type: "line",
      kind,
      characterID: positive(bot.characterID),
      persona: { name: bot.characterName, specialty: bot.specialty, corporationID: positive(bot.corporationID) },
      voice: corpVoice(bot.corporationID),
      context: values,
    });
    if (urgent) {
      if (state.timer) { clearTimeout(state.timer); state.timer = null; }
      state.timer = setTimeout(() => { state.timer = null; flush().catch(() => {}); }, 50);
      if (state.timer.unref) state.timer.unref();
    }
    const timer = setTimeout(() => { state.stats.lineTimeouts = (state.stats.lineTimeouts || 0) + 1; settle(id, null); }, waitMs);
    if (timer.unref) timer.unref();
    state.waiting.set(id, { resolve, timer });
  });
}

// A fleet order the keyword parser did not know: the brain reads it and
// answers with actions ({"actions":[{"type":"follow"}]}), or null in time.
async function interpretOrder(bot, text) {
  const raw = await requestLine(bot, "interpret", { heard: String(text || "").slice(0, 240), name: bot.characterName });
  if (!raw) return null;
  try { return JSON.parse(String(raw).replace(/^[^{]*/, "").replace(/[^}]*$/, "")); } catch (_) { return null; }
}

// Ship fits for a corporation role (Settings > Ship fits): the brain answers
// with JSON {"fits":[{name,hull,modules,drones,minBalanceM}],"note"}; the raw
// line, or null when the brain is off or late.
function suggestFits(bot, values, waitMs = 120_000) {
  if (!enabled()) return Promise.resolve(null);
  return askLine(bot, "fit-suggest", values, Math.max(5_000, Number(waitMs) || 120_000));
}

function typeNameOf(typeID) {
  try { return String((require("../inventory/itemTypeRegistry").resolveItemByTypeID(positive(typeID)) || {}).name || ""); } catch (_) { return ""; }
}

// Fire-and-forget game events the brain may react to with commands.
function noteEvent(type, payload = {}) {
  if (!enabled()) return false;
  const extra = {};
  // Where it happened, by name, for the pilot's diary.
  if (positive(payload.systemID) && !payload.systemName) {
    try { extra.systemName = String((require("../../space/worldData").getSolarSystemByID(positive(payload.systemID)) || {}).solarSystemName || ""); } catch (_) { /* by ID */ }
  }
  // The bot's corporation, so the brain can learn for it.
  if (positive(payload.characterID) && !positive(payload.corporationID)) {
    try {
      const bot = require("./playerBotRuntime").getBotByCharacterID(positive(payload.characterID));
      if (bot) Object.assign(extra, { corporationID: positive(bot.corporationID), botName: String(bot.characterName || "") });
    } catch (_) { /* without a corporation */ }
  }
  for (const [idKey, nameKey] of [["attackerCharacterID", "attackerName"], ["killerCharacterID", "killerName"], ["victimCharacterID", "victimName"], ["playerCharacterID", "playerName"]]) {
    if (!positive(payload[idKey]) || type === "player-name") continue;
    try {
      const preferred = require("./playerBotPlayerNamesRuntime").preferredName(payload[idKey]);
      if (preferred) extra[nameKey] = preferred;
    } catch (_) { /* character name */ }
  }
  enqueue({ type, ...payload, ...extra });
  return true;
}

// Bots near real players: the only ones whose behaviour a player can see.
function walletBand(bot) {
  try {
    const balance = Number(require("../account/walletState").getCharacterWallet(positive(bot.characterID))?.balance) || 0;
    return balance < 5e6 ? "broke" : balance < 1e8 ? "modest" : balance < 1e9 ? "comfortable" : "rich";
  } catch (_) { return ""; }
}

function buildSnapshot() {
  const bots = require("./playerBotRuntime");
  const space = require("./playerBotSpaceRuntime");
  const operations = require("./playerBotOperationRuntime");
  let watched = new Set();
  try { watched = require("./playerBotQuietTravelRuntime").playerSystems(); } catch (_) { watched = new Set(); }
  const roster = typeof bots.getPlanningRoster === "function" ? bots.getPlanningRoster() : bots.listBots();
  // The ship a pilot flies, by name, so its chat talks about the real hull.
  const shipOf = (bot) => {
    try {
      const typeID = positive((require("../character/characterState").getCharacterRecord(positive(bot.characterID)) || {}).shipTypeID);
      return typeID ? String((require("../inventory/itemTypeRegistry").resolveItemByTypeID(typeID) || {}).name || "") : "";
    } catch (_) { return ""; }
  };
  const out = [];
  for (const bot of roster) {
    if (out.length >= 300) break;
    const presence = space.getBotPresenceInfo(bot);
    if (!presence || !watched.has(positive(presence.solarSystemID))) continue;
    // Only pilots in sight talk (Luna, 2026-12-06): pilots on paper write
    // no brain lines.
    let known = null;
    try { known = require("./playerBotBrainContextRuntime").situation(bot); } catch (_) { known = null; }
    if (!known) continue;
    const operation = typeof operations.peekOperation === "function" ? operations.peekOperation(bot.characterID) : operations.getOperation(bot.characterID);
    out.push({
      characterID: positive(bot.characterID),
      name: bot.characterName,
      corporationID: positive(bot.corporationID),
      specialty: bot.specialty,
      systemID: positive(presence.solarSystemID),
      inSpace: presence.inSpace === true,
      ship: shipOf(bot),
      job: operation ? { kind: operation.kind, stage: operation.stage, status: operation.status } : null,
      idle: !operation || !["active", "holding"].includes(operation.status),
      wallet: walletBand(bot),
      situation: known.text,
      grid: known.grid,
      fight: known.fight === true,
    });
  }
  // Off-duty banter between pilots nobody can hear stopped (Luna,
  // 2026-12-06): pilots on paper write no brain lines.
  const offstage = [];
  // Bot corporations, compactly, for the brain's corp strategy.
  const corps = new Map();
  for (const bot of roster) {
    const id = positive(bot.corporationID);
    if (!id) continue;
    const row = corps.get(id) || { corporationID: id, members: 0, specialties: {} };
    row.members += 1;
    row.specialties[bot.specialty] = (row.specialties[bot.specialty] || 0) + 1;
    corps.set(id, row);
  }
  const corporations = [...corps.values()].filter((row) => row.members >= 3).slice(0, 400).map((row) => {
    let hostile = false;
    try { hostile = require("./playerBotGrievanceRuntime").hasActiveHostiles(row.corporationID); } catch (_) { hostile = false; }
    let name = "";
    try { name = String((require("../corporation/corporationState").getCorporationRecord(row.corporationID) || {}).corporationName || ""); } catch (_) { name = ""; }
    // A bot corporation's combat ship style, and whether the brain may
    // choose it now (once; again only when the corporation keeps losing
    // ships; never over a player's setting).
    let shipStyle = null;
    try {
      const styles = require("./playerBotCorpShipStylesRuntime");
      if (styles.isBotCorporation(row.corporationID)) {
        shipStyle = { styles: styles.stylesFor(row.corporationID, "security"), source: styles.sourceOf(row.corporationID, "combat"),
          canChoose: styles.brainMayChoose(row.corporationID), losses: styles.recentLosses(row.corporationID) };
      }
    } catch (_) { shipStyle = null; }
    let coalition = null;
    try { const found = require("./playerBotStoryRuntime").coalitionOf(row.corporationID); coalition = found ? found.name : null; } catch (_) { coalition = null; }
    // Its real alliance (coalitions in the news become one).
    let alliance = null;
    try {
      const corps = require("../corporation/corporationState");
      const allianceID = Number((corps.getCorporationRecord(row.corporationID) || {}).allianceID) || 0;
      const record = allianceID ? corps.getAllianceRecord(allianceID) : null;
      alliance = record ? String(record.allianceName || "") : null;
    } catch (_) { alliance = null; }
    return { ...row, hostile, ...(name ? { name } : {}), ...(shipStyle ? { shipStyle } : {}), ...(coalition ? { coalition } : {}), ...(alliance ? { alliance } : {}) };
  });
  const players = [];
  for (const session of require("../chat/sessionRegistry").getSessions()) {
    if (!session || session._playerBotActor === true) continue;
    const characterID = positive(session.characterID || session.charid);
    if (!characterID) continue;
    const systemID = positive(session.solarsystemid2 || session.solarsystemid);
    const lastSpokeAt = Number(state.lastPlayerChatBySystem.get(systemID) || 0);
    let name = String(session.characterName || "");
    try { name = require("./playerBotPlayerNamesRuntime").nameFor(characterID, name); } catch (_) { /* character name */ }
    players.push({ characterID, name, lastSpokeAgoMs: lastSpokeAt ? Date.now() - lastSpokeAt : null, corporationID: positive(session.corporationID || session.corpid), systemID, inSpace: Boolean(session._space) });
  }
  // Gangs and capitals near players, for primary calls, retreats and commits.
  let gangs = [];
  try {
    const playerSystems = new Set(players.map((player) => player.systemID));
    gangs = require("./playerBotGangRuntime").status().filter((gang) => playerSystems.has(gang.system)).slice(0, 20);
  } catch (_) { gangs = []; }
  let capitals = [];
  try { capitals = require("./playerBotCapitalRuntime").status().slice(0, 40); } catch (_) { capitals = []; }
  // Corporation guides their leadership wrote, for the corporations in view.
  let voices = {};
  try {
    const ids = new Set([...out.map((bot) => bot.corporationID), ...offstage.map((bot) => bot.corporationID), ...corporations.map((row) => row.corporationID), ...gangs.map((gang) => positive(gang.corporationID))]);
    voices = require("./playerBotCorpVoiceRuntime").voicesFor(ids);
  } catch (_) { voices = {}; }
  // Standing orders of the bot corporations, for the brain's hourly review.
  let orders = {};
  try { orders = require("./playerBotCorpOrdersRuntime").ordersFor(corporations.map((row) => row.corporationID)); } catch (_) { orders = {}; }
  // Industry for the brain's hourly pass: what each bot corporation has
  // queued, still needs, and a priced shortlist of products.
  let industry = {};
  try {
    const chains = require("./playerBotIndustryChainRuntime");
    for (const row of corporations.slice(0, 200)) {
      const view = chains.brainView(row.corporationID);
      if (view) industry[row.corporationID] = view;
    }
  } catch (_) { industry = {}; }
  // The life loop's pilots: everyone near a player first, then a slice of
  // the roster in turn, each with its own self, feelings and situation
  // (docs/living-universe.md).
  let lives = [];
  try { lives = lifeSlice(out, players); } catch (_) { lives = []; }
  let story = null;
  try { story = require("./playerBotStoryRuntime").brief(10); } catch (_) { story = null; }
  // Recent Local in systems with players, so conversations read what was said.
  const local = {};
  for (const systemID of new Set(players.map((player) => player.systemID))) {
    const log = state.localLog.get(positive(systemID));
    if (log && log.length) local[systemID] = log.slice(-12);
  }
  return { at: Date.now(), bots: out, offstage, players, corporations, gangs, capitals, voices, orders, industry, lives, story, local };
}

const LIVES_PER_SNAPSHOT = 24;
let lifeCursor = 0;
function lifeSlice(sample, players) {
  const bots = require("./playerBotRuntime");
  const life = require("./playerBotLifeRuntime");
  const roster = typeof bots.getPlanningRoster === "function" ? bots.getPlanningRoster() : bots.listBots();
  const playerSystems = new Set(players.map((player) => positive(player.systemID)));
  const picked = new Map();
  for (const row of sample) {
    if (picked.size >= LIVES_PER_SNAPSHOT / 2) break;
    if (playerSystems.has(positive(row.systemID))) picked.set(positive(row.characterID), row);
  }
  for (let step = 0; step < roster.length && picked.size < LIVES_PER_SNAPSHOT; step += 1) {
    const bot = roster[(lifeCursor + step) % roster.length];
    if (bot && bot.status !== "paused" && !picked.has(positive(bot.characterID))) picked.set(positive(bot.characterID), null);
    if (step === roster.length - 1 || picked.size >= LIVES_PER_SNAPSHOT) lifeCursor = (lifeCursor + step + 1) % Math.max(1, roster.length);
  }
  const names = new Map(players.map((player) => [positive(player.characterID), player.name]));
  const out = [];
  for (const [characterID, row] of picked) {
    const bot = bots.getBotByCharacterID(characterID);
    if (!bot) continue;
    const record = readSharedRecord(characterID);
    const systemID = positive(record.solarSystemID);
    let facts = {};
    try { facts = require("./playerBotSocialRuntime").adFacts(bot); } catch (_) { facts = {}; }
    const operation = row ? row.job : (() => { try { const op = require("./playerBotOperationRuntime").peekOperation(characterID); return op ? { kind: op.kind, stage: op.stage } : null; } catch (_) { return null; } })();
    out.push({
      characterID, name: bot.characterName, corporationID: positive(record.corporationID || bot.corporationID), specialty: bot.specialty, systemID,
      corpKind: life.corporationKind(positive(record.corporationID)),
      ship: row ? row.ship : null, job: operation, wallet: walletBand(bot), heard: playerSystems.has(systemID),
      ...life.selfOf(bot),
      feelings: life.feelingsOf(characterID, 4).map((entry) => ({ ...entry, name: names.get(entry.playerID) || "" , online: names.has(entry.playerID) })),
      can: { wts: (facts.wts || []).slice(0, 3), wtb: (facts.wtb || []).slice(0, 3), recruit: facts.recruit === true },
    });
  }
  return out;
}

function readSharedRecord(characterID) {
  try {
    const characters = require("../character/characterState");
    const read = characters.peekCharacterRecord || characters.readSharedCharacterRecord || characters.getCharacterRecord;
    return read(positive(characterID)) || {};
  } catch (_) { return {}; }
}

// Calls the brain made for gangs and capitals near players (2 minutes).
const BRAIN_CALL_MS = 2 * 60_000;
function gangPrimary(gangID) {
  const call = state.gangCalls.get(positive(gangID));
  return call && call.until > Date.now() ? positive(call.primaryID) : 0;
}
function gangRetreat(gangID) {
  const call = state.gangCalls.get(positive(gangID));
  return Boolean(call && call.until > Date.now() && call.retreat);
}
function capitalCommit(corporationID) {
  const call = state.capitalCalls.get(positive(corporationID));
  return call && call.until > Date.now() ? call.commit : null;
}

// Whitelisted commands only; anything else is ignored.
function applyCommands(commands) {
  for (const command of commands.slice(0, 400)) {
    if (command && (command.type === "gang-primary" || command.type === "gang-retreat")) {
      const previous = state.gangCalls.get(positive(command.gangID)) || {};
      state.gangCalls.set(positive(command.gangID), { ...previous, until: Date.now() + BRAIN_CALL_MS,
        ...(command.type === "gang-primary" ? { primaryID: positive(command.targetEntityID) } : { retreat: command.retreat !== false }) });
      if (state.gangCalls.size > 2_000) state.gangCalls.delete(state.gangCalls.keys().next().value);
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "capital-commit") {
      state.capitalCalls.set(positive(command.corporationID), { commit: command.commit === true, until: Date.now() + BRAIN_CALL_MS * 5 });
      if (state.capitalCalls.size > 2_000) state.capitalCalls.delete(state.capitalCalls.keys().next().value);
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "declare-war") {
      try { require("./playerBotGrievanceRuntime").markRivalWar(positive(command.corporationID), positive(command.targetCorporationID), "brain"); } catch (_) { /* refused */ }
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "corp-industry" && Array.isArray(command.build)) {
      try { require("./playerBotIndustryChainRuntime").brainQueue(positive(command.corporationID), command.build); } catch (_) { /* refused */ }
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "corp-ship-style" && Array.isArray(command.styles)) {
      try {
        const result = require("./playerBotCorpShipStylesRuntime").applyBrainStyle(positive(command.corporationID), command.styles.map(String).slice(0, 3));
        if (result && result.success && !result.unchanged) {
          require("../../utils/logger").info(`[PlayerBots] Brain set corporation ${positive(command.corporationID)} ship style: ${command.styles.map(String).slice(0, 3).join(" ")}.`);
        }
      } catch (_) { /* refused */ }
      state.stats.commands += 1;
      continue;
    }
    // The life loop (docs/living-universe.md).
    if (command && command.type === "life") {
      try { require("./playerBotLifeRuntime").applyLife(command).catch(() => {}); } catch (_) { /* refused */ }
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "news") {
      try { require("./playerBotStoryRuntime").noteHeadline(positive(command.storyID), String(command.text || "")); } catch (_) { /* plain text then */ }
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "corp-politics") {
      try { require("./playerBotStoryRuntime").applyPolitics(command); } catch (_) { /* refused */ }
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "regard") {
      try { require("./playerBotLifeRuntime").setRegard(positive(command.characterID), positive(command.playerID), Number(command.score) || 0, command.big === true); } catch (_) { /* refused */ }
      state.stats.commands += 1;
      continue;
    }
    if (command && (command.type === "join-corp" || command.type === "accept-work")) {
      try {
        const bot = require("./playerBotRuntime").getBotByCharacterID(positive(command.characterID));
        const social = require("./playerBotSocialRuntime");
        if (bot) (command.type === "join-corp" ? social.joinPlayerCorp : social.acceptWork)(bot, positive(command.playerID));
      } catch (_) { /* refused */ }
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "corp-orders" && Array.isArray(command.orders)) {
      try { require("./playerBotCorpOrdersRuntime").applyBrainOrders(positive(command.corporationID), command.orders.map(String).slice(0, 3)); } catch (_) { /* refused */ }
      state.stats.commands += 1;
      continue;
    }
    if (command && command.type === "corp-priorities" && Array.isArray(command.priorityIDs)) {
      state.corpPriorities.set(positive(command.corporationID), {
        priorityIDs: command.priorityIDs.map(String).slice(0, 8), until: Date.now() + CORP_PRIORITY_MS,
      });
      if (state.corpPriorities.size > 2_000) {
        const nowMs = Date.now();
        for (const [k, v] of state.corpPriorities) if (!v || v.until <= nowMs) state.corpPriorities.delete(k);
        if (state.corpPriorities.size > 2_000) state.corpPriorities.delete(state.corpPriorities.keys().next().value);
      }
      state.stats.commands += 1;
      continue;
    }
    try {
      const bots = require("./playerBotRuntime");
      const bot = bots.getBotByCharacterID(positive(command.characterID));
      if (!bot) continue;
      if (command.type === "engage") {
        const session = require("../chat/sessionRegistry").findSessionByCharacterID(positive(command.targetCharacterID));
        const scene = session && session._space && require("../../space/runtime").getSceneForSession(session);
        const ship = scene && scene.getShipEntityForSession(session);
        if (ship) {
          const sysSec = Number((require("../../space/worldData").getSolarSystemByID(positive(scene.systemID)) || {}).security);
          const targetID = positive(command.targetCharacterID);
          let legal = Number.isFinite(sysSec) && sysSec < 0.45;
          if (!legal && targetID) {
            try {
              const cw = require("../security/crimewatchState");
              legal = cw.isCharacterCriminal(targetID) === true || cw.isCharacterSuspect(targetID) === true;
            } catch (_) {}
            if (!legal) {
              try {
                legal = require("./playerBotGrievanceRuntime").atWar(positive(bot.corporationID), positive(session.corporationID || session.corpid)) === true;
              } catch (_) {}
            }
          }
          if (legal) require("./playerBotFightBackRuntime").engage(bot, ship.itemID);
        }
      } else if (command.type === "say" && command.text) {
        require("./playerBotChatRuntime")._testing.said.delete(positive(bot.characterID));
        require("./playerBotChatRuntime").say(bot, "brain", { text: String(command.text) }).catch(() => {});
      } else if (command.type === "assign" && WORK_KINDS.has(String(command.kind))) {
        state.preferredWork.set(positive(bot.characterID), { kind: String(command.kind), until: Date.now() + PREFERENCE_MS });
        if (state.preferredWork.size > 5_000) {
          const nowMs = Date.now();
          for (const [k, v] of state.preferredWork) if (!v || v.until <= nowMs) state.preferredWork.delete(k);
          if (state.preferredWork.size > 5_000) state.preferredWork.delete(state.preferredWork.keys().next().value);
        }
      } else if (command.type === "recall") {
        // Pull a bot out of danger: stop the job and dock at home.
        const operations = require("./playerBotOperationRuntime");
        const job = typeof operations.peekOperation === "function" ? operations.peekOperation(bot.characterID) : operations.getOperation(bot.characterID);
        if (job && ["mine", "haul", "sell", "pi-collect", "gather", "explore", "trade-run"].includes(job.kind)) {
          operations.requestThreatRetreat(bot.characterID, 0, String(command.reason || "corp recall").slice(0, 80));
        }
      } else if (command.type === "trade-deal") {
        // A player asked this pilot's corporation for a trade deal.
        try { require("./playerBotSightRuntime").pin(bot.characterID); } catch (_) { /* stays data */ }
        const result = require("./playerBotTradeDealsRuntime").openFromChat(bot, positive(command.playerCharacterID));
        const chat = require("./playerBotChatRuntime");
        chat._testing.said.delete(positive(bot.characterID));
        chat.say(bot, "brain", { text: String(result.message || "").slice(0, 190) }, command.room ? { room: String(command.room) } : {}).catch(() => {});
      } else if (command.type === "fleet-up") {
        require("./playerBotFleetUpRuntime").fleetUp(bot, positive(command.playerCharacterID));
      } else if (command.type === "share-location") {
        const chat = require("./playerBotChatRuntime");
        const link = chat.locationLink(bot);
        if (link) {
          chat._testing.said.delete(positive(bot.characterID));
          chat.say(bot, "brain", { text: link }, command.room ? { room: String(command.room) } : {}).catch(() => {});
        }
      } else if (command.type === "change-fit") {
        require("./playerBotFleetUpRuntime").changeFit(bot, String(command.style || ""));
      } else if (command.type === "go-home") {
        const home = require("./playerBotEconomyRuntime").getHubStationIDForBot(bot);
        if (home) require("./playerBotOperationRuntime").startRelocation(bot.characterName, home);
      } else {
        continue;
      }
      state.stats.commands += 1;
    } catch (_) { /* a bad command never stops the batch */ }
  }
}

function status() {
  return { enabled: enabled(), online: state.brainOnline, paused: paused(), listening: state.listening, lastError: state.lastError,
    lateOffline: state.lateOffline === true, lastLate: state.lastLate || null,
    url: url() || null, queued: state.queue.length, ...state.stats,
    preferences: state.preferredWork.size, corpStrategies: state.corpPriorities.size, backingOffUntil: state.disabledUntil || null };
}

// Keep the heartbeat going while the brain is configured.
function start() {
  listen(); // mentions and private messages get canned answers without a brain
  if (!url() || state.heartbeat) return;
  state.heartbeat = setInterval(() => { if (require("./playerBotOverrideRuntime").isOn()) return; if (!state.queue.length) flush().catch(() => {}); }, SNAPSHOT_MS);
  if (state.heartbeat.unref) state.heartbeat.unref();
  listen();
}

module.exports = {
  noteLate,
  REPLY_KINDS,
  interpretOrder,
  suggestFits,
  botsInSystem,
  corporationPriorities,
  enabled,
  noteEvent,
  paused,
  capitalCommit,
  gangPrimary,
  gangRetreat,
  pollKillmails,
  preferredWork,
  requestLine,
  start,
  status,
  _testing: { state, flush, applyCommands, buildSnapshot, pollKillmails, onChannelMessage, onLocalMessage, namesBot, notePlayerName },
};
