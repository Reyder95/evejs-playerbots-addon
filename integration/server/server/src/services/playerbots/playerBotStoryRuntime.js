"use strict";

// The universe's story (docs/living-universe.md): what happened, told where
// players can follow it, and the events nobody started.
//
//   record()      everything notable lands in one log (kept, newest last):
//                 structure fights, wars, corporations rising and falling,
//                 pilots quitting, retiring, changing careers, incursions,
//                 market shocks, recruitment
//   news          the "Galactic News" chat channel (a player channel anyone
//                 can find and join), written by the brain as a headline
//                 when it is on, plainly otherwise; EVE mail to the players a
//                 story is about; an hourly "News" bulletin in each bot
//                 corporation; and the dashboard's story page
//   events        each hour, maybe one of:
//                   a pirate incursion: piracy bot corporations surge into a
//                     region near them for days (their idle pilots roam it)
//                   a market shock: a shortage or a glut of a staple for days
//                     (traders stock up or hold off; pilots talk about it)
//                   personal events: pilots getting rich or going broke
//   politics      every few hours: bot corporations that are broke or empty
//                 are absorbed by a bigger friendly one (pilots and money).
//                 The absorption is queued and its pilots move one at a time,
//                 only while no player is online and the server is calm: each
//                 move rewrites the whole corporation table, and moving a big
//                 corporation in one go froze the server for minutes;
//                 a bot CEO of a corporation that keeps losing is replaced by
//                 its most loyal pilot; coalitions the brain forms drag their
//                 members into each other's wars
//
// EVEJS_PLAYER_BOTS_STORY=0 turns the events and politics off (the log and
// the news stay).

const STORE_PATH = "/_playerBotStory";
const LOG_MAX = 600;
const NEWS_CHANNEL_NAME = "Galactic News";
const NEWS_EVERY_MS = 4 * 60_000;
const BULLETIN_EVERY_MS = 60 * 60_000;
const EVENT_EVERY_MS = 60 * 60_000;
const POLITICS_EVERY_MS = 3 * 60 * 60_000;
function cfgSetting(key, fallback) {
  try { return require("./playerBotConfigurationRuntime").setting(key, fallback); } catch (_) { return fallback; }
}
// Settings > Story events.
const DAY_MS = 24 * 60 * 60_000;
const incursionMs = () => DAY_MS * Number(cfgSetting("incursionDays", 3));
const shockMs = () => DAY_MS * Number(cfgSetting("marketShockDays", 2));
const incursionChance = () => Number(cfgSetting("incursionChancePercent", 8)) / 100;
const shockChance = () => Number(cfgSetting("marketShockChancePercent", 10)) / 100;
const BROKE_ISK = 5_000_000;
const absorbMinMembers = () => Number(cfgSetting("absorbMinMembers", 3));
// Absorbing: one step every ABSORB_STEP_MS at most (longer after a slow
// step), each step stopping after ABSORB_BUDGET_MS once a pilot has moved.
const ABSORB_STEP_MS = 20_000;
const ABSORB_BUDGET_MS = 250;
const ABSORB_LAG_OK_MS = 250;
const ABSORB_MAX_QUEUED = 2;
const ABSORB_GIVE_UP_STEPS = 30; // steps in a row that moved nothing
// After a restart the politics wait: wallets and the roster are still
// loading, and the server is busy enough.
const STARTUP_QUIET_MS = 15 * 60_000;
const LOADED_AT = Date.now();
const RICH_ISK = 5_000_000_000;
const STAPLES = Object.freeze([[34, "Tritanium"], [35, "Pyerite"], [36, "Mexallon"], [37, "Isogen"], [38, "Nocxium"], [39, "Zydrine"], [40, "Megacyte"],
  [4051, "Nitrogen Fuel Block"], [4246, "Hydrogen Fuel Block"], [4247, "Helium Fuel Block"], [4312, "Oxygen Fuel Block"]]);

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  bots: lazy("./playerBotRuntime"),
  chat: lazy("./playerBotChatRuntime"),
  chatRuntime: () => require("../../_secondary/chat/chatRuntime"),
  mail: lazy("./playerBotCorpMailRuntime"),
  corporations: lazy("../corporation/corporationState"),
  corpWallet: lazy("../corporation/corpWalletState"),
  wallet: lazy("../account/walletState"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  life: lazy("./playerBotLifeRuntime"),
  grievance: lazy("./playerBotGrievanceRuntime"),
  worldData: lazy("../../space/worldData"),
  sessions: lazy("../chat/sessionRegistry"),
  brain: lazy("./playerBotBrainBridge"),
  space: lazy("./playerBotSpaceRuntime"),
  registry: () => new (require("../corporation/corpRegistryRuntime"))(),
  corpRuntime: lazy("../corporation/corporationRuntimeState"),
  characters: lazy("../character/characterState"),
  itemStore: lazy("../inventory/itemStore"),
  structures: lazy("../structure/structureState"),
  logger: lazy("../../utils/logger"),
  lag: () => lagP95(),
  uptimeMs: () => Date.now() - LOADED_AT,
  now: () => Date.now(),
};

// Event-loop delay (p95, ms) since the last call, as the hiring window reads it.
let lagHistogram = null;
function lagP95() {
  try {
    if (!lagHistogram) { lagHistogram = require("node:perf_hooks").monitorEventLoopDelay({ resolution: 20 }); lagHistogram.enable(); return 0; }
    const value = lagHistogram.percentile(95) / 1e6;
    lagHistogram.reset();
    return Math.max(0, Math.round(value - 20));
  } catch (_) { return 0; }
}

function playersOnline() {
  try { return deps.sessions().getSessions().filter((session) => session && session._playerBotActor !== true && positive(session.characterID || session.charid)).length; } catch (_) { return 0; }
}

let store = null;
let dirty = false;
let saveTimer = null;
const stats = { recorded: 0, news: 0, mails: 0, bulletins: 0, incursions: 0, shocks: 0, absorbed: 0, ceosReplaced: 0, absorbWaiting: "", lastError: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_STORY || "1").trim() !== "0";
}

function blank() {
  return { nextID: 1, log: [], newsRoom: "", newsBotID: 0, lastNewsAt: 0, lastNewsID: 0, lastBulletinAt: 0, lastEventAt: 0, lastPoliticsAt: 0,
    incursions: [], shocks: [], coalitions: {}, absorbing: [], bulletins: {}, wealth: {},
    kills: [], lastKillReportAt: 0, lastNewsKind: "", joined: {}, readers: {}, lastDigestAt: 0, lastMentionAt: 0, nextMentionAt: 0, playerBulletins: {}, bulletinOptIn: {} };
}

function load() {
  if (store) return store;
  store = blank();
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", STORE_PATH);
    if (result && result.success && result.data && typeof result.data === "object") store = { ...blank(), ...result.data };
  } catch (_) { /* fresh */ }
  return store;
}

function save() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!dirty) return;
    dirty = false;
    try { deps.repo().write("playerBots", STORE_PATH, store); } catch (_) { dirty = true; }
  }, 5_000);
  if (saveTimer.unref) saveTimer.unref();
}

function corpName(corporationID) {
  try { return String((deps.corporations().getCorporationRecord(positive(corporationID)) || {}).corporationName || `corporation ${corporationID}`); } catch (_) { return `corporation ${corporationID}`; }
}

function systemName(systemID) {
  try { return String((deps.worldData().getSolarSystemByID(positive(systemID)) || {}).solarSystemName || systemID); } catch (_) { return String(systemID); }
}

function isBotCorporation(corporationID) {
  try { return deps.styles().isBotCorporation(corporationID); } catch (_) { return false; }
}

function roster() {
  const runtime = deps.bots();
  return typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
}

// ---------------------------------------------------------------- the log

// importance: 1 local colour, 2 news, 3 headline. characterIDs that are
// players get the story by EVE mail (importance 2+).
// Text kept to max characters at a sentence or word, never mid-word.
function clip(text, max) {
  const line = String(text || "").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (sentence > max * 0.4) return cut.slice(0, sentence + 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut.slice(0, max - 1)).replace(/[\s,;:-]+$/, "")}…`;
}

function record({ kind = "event", text, corporationIDs = [], characterIDs = [], systemID = 0, importance = 1 } = {}) {
  const body = clip(text, 400);
  if (!body) return null;
  const all = load();
  const entry = { id: all.nextID++, at: new Date(deps.now()).toISOString(), kind: String(kind).slice(0, 24), text: body,
    corporationIDs: corporationIDs.map(positive).filter(Boolean).slice(0, 6), characterIDs: characterIDs.map(positive).filter(Boolean).slice(0, 6),
    systemID: positive(systemID), importance: Math.max(1, Math.min(3, Number(importance) || 1)) };
  all.log.push(entry);
  if (all.log.length > LOG_MAX) all.log.splice(0, all.log.length - LOG_MAX);
  stats.recorded += 1;
  save();
  try { deps.brain().noteEvent("story", { storyID: entry.id, kind: entry.kind, text: entry.text, corporationIDs: entry.corporationIDs, importance: entry.importance }); } catch (_) { /* the brain is optional */ }
  if (entry.importance >= 2) mailPlayers(entry);
  return entry;
}

function recent(limit = 50, filter = null) {
  const list = load().log;
  const out = filter ? list.filter(filter) : list;
  return out.slice(-limit).reverse();
}

// ---------------------------------------------------------------- outlets

function isPlayer(characterID) {
  const id = positive(characterID);
  if (!id) return false;
  try { return !deps.bots().getBotByCharacterID(id) && id >= 90_000_000; } catch (_) { return false; }
}

function newsBot() {
  const all = load();
  let bot = positive(all.newsBotID) ? deps.bots().getBotByCharacterID(all.newsBotID) : null;
  if (!bot) {
    bot = roster().find((entry) => entry.specialty === "trade" && entry.status !== "paused") || roster()[0] || null;
    if (bot) { all.newsBotID = positive(bot.characterID); save(); }
  }
  return bot;
}

function mailPlayers(entry) {
  const players = entry.characterIDs.filter(isPlayer);
  if (!players.length) return;
  const sender = newsBot();
  if (!sender) return;
  try {
    deps.mail().send({ senderID: positive(sender.characterID), toCharacterIDs: players, title: `Galactic News: ${clip(entry.text, 80)}`, text: entry.text });
    stats.mails += 1;
  } catch (_) { /* mail is a bonus */ }
}

// The public news channel, made once by the news desk pilot.
function newsRoom() {
  const all = load();
  if (all.newsRoom) return all.newsRoom;
  const bot = newsBot();
  if (!bot) return "";
  try {
    const session = deps.space().getActorSession(bot);
    const found = (deps.chatRuntime().findDiscoverablePlayerChannelsByDisplayName(NEWS_CHANNEL_NAME) || [])[0];
    const record = found || deps.chatRuntime().createPlayerChannel(session, { displayName: NEWS_CHANNEL_NAME, motd: "What the pilots of New Eden are talking about." });
    const room = String((record && (record.roomName || record.channelName || (record.record && record.record.roomName))) || "");
    if (room) { all.newsRoom = room; save(); }
  } catch (error) { stats.lastError = `news channel: ${String(error && error.message || error).slice(0, 120)}`; }
  return all.newsRoom;
}

function postNews(text) {
  const room = newsRoom();
  const bot = newsBot();
  if (!room || !bot) return false;
  try { deps.chat().speak(bot, text, { room }); stats.news += 1; return true; } catch (_) { return false; }
}

// Every few minutes: the next newsworthy story to the channel (the brain's
// headline when it wrote one, else the plain text).
const headlines = new Map(); // storyID -> text
function noteHeadline(storyID, text) {
  if (positive(storyID) && text) headlines.set(positive(storyID), clip(text, 400));
  if (headlines.size > 200) headlines.delete(headlines.keys().next().value);
}

// Stories that are not news (ISK gained or lost).
const NOT_NEWS = new Set(["rich", "broke", "work"]);
function newsworthy(entry) {
  return entry && entry.importance >= 2 && !NOT_NEWS.has(entry.kind);
}

// Read like a news report: the desk's opener, a dateline when the story has
// a place, then the story (the brain's report when it wrote one).
const OPENERS = Object.freeze(["Galactic News.", "This is Galactic News.", "From the Galactic News desk:", "Galactic News, top of the hour.",
  "Developing story, Galactic News:", "Galactic News reports:"]);
function asReport(entry) {
  const body = headlines.get(entry.id) || entry.text;
  if (/^galactic news/i.test(body)) return body;
  const opener = OPENERS[entry.id % OPENERS.length];
  let dateline = "";
  if (positive(entry.systemID)) {
    try { dateline = `${systemName(entry.systemID).toUpperCase()}, `; } catch (_) { dateline = ""; }
  }
  // Long reports go out as a few messages (playerBotChatRuntime.speak).
  return clip(`${opener} ${dateline}${body}`, 600);
}

function publishNews(now = deps.now()) {
  const all = load();
  if (now - Number(all.lastNewsAt || 0) < NEWS_EVERY_MS) return null;
  const posted = new Set(all.posted || []);
  // The brain writes the reports in its bursts (every 30 min): a story waits
  // for its report up to WAIT_FOR_REPORT_MS, then goes out as written.
  const WAIT_FOR_REPORT_MS = 35 * 60_000;
  const ready = (entry) => headlines.has(entry.id) || now - Date.parse(entry.at) >= WAIT_FOR_REPORT_MS ||
    !(deps.brain().enabled && deps.brain().enabled());
  const waiting = all.log.filter((entry) => entry.id > positive(all.lastNewsID) && newsworthy(entry) && !posted.has(entry.id) && ready(entry));
  if (!waiting.length) return null;
  // Not the same kind of story twice in a row when another is waiting.
  const next = waiting.find((entry) => entry.kind !== all.lastNewsKind) || waiting[0];
  all.lastNewsAt = now;
  all.lastNewsKind = next.kind;
  // Stories skipped over for variety stay waiting (lastNewsID only moves
  // past what has been posted, in order).
  all.posted = [...(all.posted || []), next.id].slice(-200);
  posted.add(next.id);
  const firstWaiting = all.log.find((entry) => entry.id > positive(all.lastNewsID) && newsworthy(entry) && !posted.has(entry.id));
  all.lastNewsID = firstWaiting ? firstWaiting.id - 1 : Math.max(positive(all.lastNewsID), next.id);
  save();
  postNews(asReport(next));
  return next;
}

// Hourly: each bot corporation's "News" bulletin carries its last stories.
function publishBulletins(now = deps.now()) {
  const all = load();
  if (now - Number(all.lastBulletinAt || 0) < BULLETIN_EVERY_MS) return 0;
  all.lastBulletinAt = now;
  const byCorp = new Map();
  for (const entry of all.log.slice(-200)) {
    for (const id of entry.corporationIDs) {
      if (!byCorp.has(id)) byCorp.set(id, []);
      byCorp.get(id).push(entry);
    }
  }
  let posted = 0;
  for (const [corporationID, entries] of byCorp) {
    if (posted >= 20 || !isBotCorporation(corporationID)) continue;
    const latest = entries.slice(-6);
    if (positive(all.bulletins[corporationID] && all.bulletins[corporationID].last) === latest[latest.length - 1].id) continue;
    try {
      const corp = deps.corporations().getCorporationRecord(corporationID) || {};
      const ceo = deps.bots().getBotByCharacterID(positive(corp.ceoID));
      if (!ceo) continue;
      const session = deps.bots().createBotSession(ceo);
      const body = latest.reverse().map((entry) => `${entry.at.slice(0, 16).replace("T", " ")}: ${entry.text}`).join("<br>");
      const known = all.bulletins[corporationID] && positive(all.bulletins[corporationID].bulletinID);
      const result = deps.registry().Handle_AddBulletin(["Corporation news", body, ...(known ? [known] : [])], session);
      all.bulletins[corporationID] = { bulletinID: positive(result) || known || 0, last: latest[0].id };
      posted += 1;
    } catch (_) { /* no rights or no office: next corporation */ }
  }
  stats.bulletins += posted;
  save();
  return posted;
}

// ---------------------------------------------------------------- newsroom
// (Luna, 2026-12-05) A six-hourly kill report instead of a line per kill
// (no ISK figures), and the news reaches players: they are joined to the
// Galactic News channel once (they can leave it), get one mail a day with
// the top stories, now and then hear a bot in their system bring a story up
// in Local, and get a news bulletin in their own corporation when a bot in
// it has the right to post one (the CEO's choice).
const killReportMs = () => 60 * 60_000 * Number(cfgSetting("killReportHours", 6));
const DIGEST_MS = 24 * 60 * 60_000;
// A pilot brings a story up in Local at a random 5 to 40 minutes after the last.
// Settings > News and brain.
function mentionWindow() {
  try {
    const setting = require("./playerBotConfigurationRuntime").setting;
    const min = 60_000 * Number(setting("newsMentionMinMinutes", 5));
    return { min, max: Math.max(min, 60_000 * Number(setting("newsMentionMaxMinutes", 40))) };
  } catch (_) { return { min: 5 * 60_000, max: 40 * 60_000 }; }
}
const READER_DAYS_MS = 7 * 24 * 60 * 60_000;

function typeName(typeID) {
  try { return String((require("../inventory/itemTypeRegistry").resolveItemByTypeID(positive(typeID)) || {}).name || ""); } catch (_) { return ""; }
}

function noteKill({ victimCharacterID, killerCharacterID, shipTypeID } = {}) {
  const all = load();
  let systemID = 0;
  let victimCorp = 0;
  let killerCorp = 0;
  try {
    const chars = require("../character/characterState");
    const read = chars.peekCharacterRecord || chars.getCharacterRecord;
    const victim = read(positive(victimCharacterID)) || {};
    systemID = positive(victim.solarSystemID);
    victimCorp = positive(victim.corporationID);
    killerCorp = positive((read(positive(killerCharacterID)) || {}).corporationID);
  } catch (_) { /* counted without them */ }
  all.kills.push({ at: deps.now(), ship: typeName(shipTypeID), systemID, victimCorp, killerCorp });
  if (all.kills.length > 2_000) all.kills.splice(0, all.kills.length - 2_000);
  save();
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function topOf(map) {
  return [...map.entries()].sort((a, b) => b[1] - a[1])[0] || null;
}

function killReport(now = deps.now()) {
  const all = load();
  if (!all.lastKillReportAt) { all.lastKillReportAt = now; save(); return null; }
  if (now - Number(all.lastKillReportAt) < killReportMs()) return null;
  const since = Number(all.lastKillReportAt);
  all.lastKillReportAt = now;
  const kills = all.kills.filter((row) => row.at > since);
  all.kills = all.kills.filter((row) => row.at > now - killReportMs() * 2);
  save();
  if (!kills.length) return null;
  const lost = new Map();
  const won = new Map();
  const places = new Map();
  const ships = new Map();
  for (const row of kills) {
    if (row.victimCorp) lost.set(row.victimCorp, (lost.get(row.victimCorp) || 0) + 1);
    if (row.killerCorp) won.set(row.killerCorp, (won.get(row.killerCorp) || 0) + 1);
    if (row.systemID) places.set(row.systemID, (places.get(row.systemID) || 0) + 1);
    if (row.ship) ships.set(row.ship, (ships.get(row.ship) || 0) + 1);
  }
  const parts = [`Kill report for the last six hours: ${plural(kills.length, "ship")} destroyed across New Eden.`];
  const hardest = topOf(lost);
  const deadliest = topOf(won);
  const busiest = topOf(places);
  if (deadliest) parts.push(`${corpName(deadliest[0])} led the killing with ${plural(deadliest[1], "kill")}.`);
  if (hardest) parts.push(`${corpName(hardest[0])} took the worst of it, ${hardest[1]} ${hardest[1] === 1 ? "loss" : "losses"}.`);
  if (busiest && busiest[1] > 1) parts.push(`The fighting was heaviest in ${systemName(busiest[0])}.`);
  const notable = [...ships.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, count]) => (count > 1 ? `${count} ${name}s` : `a ${name}`));
  if (notable.length) parts.push(`Among the wrecks: ${notable.join(", ")}.`);
  return record({ kind: "kill-report", text: parts.join(" "), systemID: busiest ? busiest[0] : 0,
    corporationIDs: [deadliest && deadliest[0], hardest && hardest[0]].filter(Boolean), importance: 2 });
}

function humanSessions() {
  const out = [];
  try {
    for (const session of deps.sessions().getSessions()) {
      if (!session || session._playerBotActor === true) continue;
      const id = positive(session.characterID || session.charid);
      if (id && !deps.bots().getBotByCharacterID(id)) out.push(session);
    }
  } catch (_) { /* nobody */ }
  return out;
}

// The daily mail goes to every player account, on its first character
// (Luna, 2026-12-05). Bots and deleted characters are left out.
function digestReaders() {
  const firstByAccount = new Map();
  let ids = [];
  try { ids = deps.characters().listCharacterIDs() || []; } catch (_) { ids = []; }
  const read = deps.characters().readSharedCharacterRecord || deps.characters().peekCharacterRecord || deps.characters().getCharacterRecord;
  for (const raw of ids) {
    const id = positive(raw);
    if (!id || deps.bots().getBotByCharacterID(id)) continue;
    let record = null;
    try { record = read(id); } catch (_) { record = null; }
    if (!record || record.isDeleted || record.deletedAt) continue;
    const account = positive(record.accountId || record.accountID);
    if (!account) continue;
    let born = 0n;
    try { born = BigInt(String(record.createDateTime || record.startDateTime || "0").split(".")[0]); } catch (_) { born = 0n; }
    const best = firstByAccount.get(account);
    if (!best || born < best.born || (born === best.born && id < best.id)) firstByAccount.set(account, { id, born });
  }
  return [...firstByAccount.values()].map((row) => row.id);
}

// A player corporation's CEO (or staff) switches Galactic News bulletins on
// or off: from chat (/bots corp news on|off) or the dashboard.
function setBulletins(corporationID, on) {
  const id = positive(corporationID);
  if (!id) return { success: false, message: "No corporation." };
  if (isBotCorporation(id)) return { success: false, message: "Bot corporations do not get Galactic News bulletins." };
  const all = load();
  if (on) all.bulletinOptIn[id] = true; else delete all.bulletinOptIn[id];
  save();
  return { success: true, message: on ? `Galactic News will be posted on corporation ${id}'s bulletin board (a bot member with bulletin rights posts it).`
    : `Galactic News bulletins are off for corporation ${id}.` };
}

function bulletinsOn(corporationID) {
  return load().bulletinOptIn[positive(corporationID)] === true;
}

function reachPlayers(now = deps.now()) {
  const all = load();
  const players = humanSessions();
  for (const session of players) all.readers[positive(session.characterID || session.charid)] = now;
  for (const [id, at] of Object.entries(all.readers)) if (now - Number(at) > READER_DAYS_MS) delete all.readers[id];
  // The channel, once per player (they may leave it).
  const room = players.length ? newsRoom() : "";
  if (room) {
    let xmpp = null;
    try { xmpp = require("../chat/xmppStubServer"); } catch (_) { xmpp = null; }
    for (const session of players) {
      const id = positive(session.characterID || session.charid);
      if (all.joined[id] || !xmpp || typeof xmpp.joinCharacterToRoom !== "function") continue;
      try {
        if (xmpp.joinCharacterToRoom(session, room)) { all.joined[id] = now; stats.joined = (stats.joined || 0) + 1; }
      } catch (_) { /* next pass */ }
    }
  }
  // One mail a day with the top stories.
  if (now - Number(all.lastDigestAt || 0) >= DIGEST_MS) {
    const stories = all.log.filter((entry) => newsworthy(entry) && Date.parse(entry.at) > now - DIGEST_MS)
      .sort((a, b) => b.importance - a.importance || b.id - a.id).slice(0, 8);
    const readers = digestReaders();
    const sender = newsBot();
    if (stories.length && readers.length && sender) {
      all.lastDigestAt = now;
      const text = ["The day in New Eden, from the Galactic News desk.", "",
        ...stories.map((entry) => `- ${headlines.get(entry.id) || entry.text}`)].join("<br>");
      try { deps.mail().send({ senderID: positive(sender.characterID), toCharacterIDs: readers.slice(0, 500), title: "Galactic News: the day in New Eden", text }); stats.digests = (stats.digests || 0) + 1; } catch (_) { /* tomorrow */ }
    }
  }
  // Now and then a pilot in a player's system brings a story up in Local.
  if (!Number(all.nextMentionAt)) all.nextMentionAt = Number(all.lastMentionAt || 0) + mentionWindow().min + Math.random() * (mentionWindow().max - mentionWindow().min);
  if (players.length && now >= Number(all.nextMentionAt)) {
    const story = all.log.filter((entry) => newsworthy(entry) && Date.parse(entry.at) > now - 6 * 60 * 60_000).slice(-1)[0];
    if (story) {
      all.lastMentionAt = now;
      all.nextMentionAt = now + mentionWindow().min + Math.random() * (mentionWindow().max - mentionWindow().min);
      const session = players[Math.floor(Math.random() * players.length)];
      const systemID = positive(session.solarsystemid2 || session.solarsystemid);
      const here = roster().filter((bot) => {
        try {
          const chars = require("../character/characterState");
          const read = chars.peekCharacterRecord || chars.getCharacterRecord;
          return positive((read(positive(bot.characterID)) || {}).solarSystemID) === systemID;
        } catch (_) { return false; }
      });
      const bot = here[Math.floor(Math.random() * here.length)];
      if (bot) {
        const leads = ["Did you see the news?", "Heard on Galactic News:", "Word on the channels:", "Anyone else catch this?"];
        try { deps.chat().speak(bot, `${leads[story.id % leads.length]} ${headlines.get(story.id) || story.text}`); stats.mentions = (stats.mentions || 0) + 1; } catch (_) { /* next time */ }
      }
    }
  }
  save();
  publishPlayerBulletins(now, players);
}

// Players' own corporations: an hourly "Galactic News" bulletin, posted by a
// bot member that has the right to (otherwise none).
function publishPlayerBulletins(now, players) {
  const all = load();
  const corps = new Set(players.map((session) => positive(session.corporationID || session.corpid)).filter((id) => id && !isBotCorporation(id) && all.bulletinOptIn[id] === true));
  if (!corps.size) return 0;
  const stories = all.log.filter((entry) => newsworthy(entry)).slice(-6);
  if (!stories.length) return 0;
  const lastID = stories[stories.length - 1].id;
  let posted = 0;
  for (const corporationID of corps) {
    const known = all.playerBulletins[corporationID] || {};
    if (positive(known.last) === lastID || now - Number(known.at || 0) < BULLETIN_EVERY_MS) continue;
    const member = roster().find((bot) => positive(bot.corporationID) === corporationID);
    if (!member) continue;
    try {
      const session = deps.bots().createBotSession(member);
      const body = [...stories].reverse().map((entry) => headlines.get(entry.id) || entry.text).join("<br><br>");
      const result = deps.registry().Handle_AddBulletin(["Galactic News", body, ...(positive(known.bulletinID) ? [positive(known.bulletinID)] : [])], session);
      all.playerBulletins[corporationID] = { bulletinID: positive(result) || positive(known.bulletinID) || 0, last: lastID, at: now };
      posted += 1;
    } catch (_) {
      // No bot member with bulletin rights yet. Try again in an hour.
      all.playerBulletins[corporationID] = { ...known, at: now };
    }
  }
  stats.playerBulletins = (stats.playerBulletins || 0) + posted;
  save();
  return posted;
}

// Several wordings for a kind of story, picked by a seed.
function told(seed, wordings) {
  return wordings[Math.abs(Math.trunc(Number(seed) || 0)) % wordings.length];
}

// ---------------------------------------------------------------- events

function regionOf(systemID) {
  try { return positive((deps.worldData().getSolarSystemByID(positive(systemID)) || {}).regionID); } catch (_) { return 0; }
}

function systemsInRegion(regionID, maxSecurity = 0.45) {
  try {
    return (deps.worldData().getSolarSystems() || [])
      .filter((system) => positive(system.regionID) === regionID && Number(system.security) < maxSecurity)
      .map((system) => positive(system.solarSystemID)).filter(Boolean);
  } catch (_) { return []; }
}

function homeSystemOf(corporationID) {
  try {
    const corp = deps.corporations().getCorporationRecord(corporationID) || {};
    const station = deps.worldData().getStationByID(positive(corp.stationID)) || {};
    return positive(station.solarSystemID);
  } catch (_) { return 0; }
}

// Piracy bot corporations surge into a low/null region near them.
function startIncursion(now) {
  const pirates = new Map();
  for (const bot of roster()) {
    if (bot.specialty !== "piracy" || !isBotCorporation(bot.corporationID)) continue;
    pirates.set(positive(bot.corporationID), (pirates.get(positive(bot.corporationID)) || 0) + 1);
  }
  const ranked = [...pirates].filter(([, count]) => count >= 3).sort(() => Math.random() - 0.5);
  if (!ranked.length) return null;
  const [leader] = ranked[0];
  const region = regionOf(homeSystemOf(leader));
  const systems = systemsInRegion(region);
  if (!systems.length) return null;
  const allies = ranked.slice(1, 3).map(([id]) => id).filter((id) => regionOf(homeSystemOf(id)) === region);
  const corps = [leader, ...allies];
  const incursion = { corps, regionID: region, systems: systems.slice(0, 40), until: now + incursionMs() };
  load().incursions = [...load().incursions.filter((entry) => entry.until > now), incursion];
  stats.incursions += 1;
  record({ kind: "incursion", text: told(now / 60_000, [`Pirates surge into the low and null systems around ${systemName(systems[0])}: ${corps.map(corpName).join(", ")} are hunting there.`,
    `Travel warning: ${corps.map(corpName).join(", ")} have moved in force into space near ${systemName(systems[0])}.`,
    `Pilots near ${systemName(systems[0])} report pirate gangs from ${corps.map(corpName).join(", ")} on every gate.`]),
    corporationIDs: corps, systemID: systems[0], importance: 3 });
  return incursion;
}

// The incursion a piracy corporation is part of: a system to roam.
function incursionSystemFor(corporationID, now = deps.now()) {
  const active = load().incursions.find((entry) => entry.until > now && entry.corps.includes(positive(corporationID)));
  if (!active || !active.systems.length) return 0;
  return active.systems[Math.floor(Math.random() * active.systems.length)];
}

function startShock(now) {
  const [typeID, name] = STAPLES[Math.floor(Math.random() * STAPLES.length)];
  const kind = Math.random() < 0.5 ? "shortage" : "glut";
  const shock = { typeID, name, kind, until: now + shockMs() };
  load().shocks = [...load().shocks.filter((entry) => entry.until > now && entry.typeID !== typeID), shock];
  stats.shocks += 1;
  record({ kind: "market", text: kind === "shortage"
    ? told(now / 60_000, [`${name} is scarce across New Eden; traders are paying over the odds.`, `Markets report a ${name} shortage: buyers are queueing at every hub.`, `Industrialists warn of thin ${name} supplies; expect higher prices this week.`])
    : told(now / 60_000, [`A glut of ${name} is dragging prices down; haulers are holding off.`, `${name} is piling up in hub hangars as sellers outnumber buyers.`, `Traders report too much ${name} and too few buyers; prices are sliding.`]), importance: 2 });
  return shock;
}

// For trade runs: how much more (or less) of a type to stock now.
function demandFactor(typeID, now = deps.now()) {
  const shock = load().shocks.find((entry) => entry.until > now && positive(entry.typeID) === positive(typeID));
  return shock ? (shock.kind === "shortage" ? 2 : 0.4) : 1;
}

function activeShocks(now = deps.now()) {
  return load().shocks.filter((entry) => entry.until > now);
}

// Pilots getting rich or going broke make the news once.
function wealthEvents() {
  const all = load();
  let told = 0;
  const pool = roster();
  for (let index = 0; index < 60 && told < 2; index += 1) {
    const bot = pool[Math.floor(Math.random() * pool.length)];
    if (!bot) break;
    let balance = 0;
    try { balance = Number(deps.wallet().getCharacterWallet(positive(bot.characterID))?.balance) || 0; } catch (_) { continue; }
    const key = String(positive(bot.characterID));
    const was = all.wealth[key] || "";
    const now = balance >= RICH_ISK ? "rich" : balance < 1_000_000 ? "broke" : "";
    if (now && now !== was) {
      all.wealth[key] = now;
      record({ kind: now, text: now === "rich" ? `${bot.characterName} has made a fortune: over ${Math.floor(balance / 1e9)} billion ISK.` : `${bot.characterName} is down to their last ISK.`,
        characterIDs: [positive(bot.characterID)], corporationIDs: [positive(bot.corporationID)], importance: now === "rich" ? 2 : 1 });
      told += 1;
    } else if (!now && was) delete all.wealth[key];
  }
  if (Object.keys(all.wealth).length > 3_000) all.wealth = {};
  return told;
}

// ---------------------------------------------------------------- politics

// Every coalition in the news: { name: [corporationID] } (a copy).
function coalitionList() {
  const out = {};
  for (const [name, members] of Object.entries(load().coalitions || {})) out[name] = [...members];
  return out;
}

function coalitionOf(corporationID) {
  const id = String(positive(corporationID));
  const all = load();
  for (const [name, members] of Object.entries(all.coalitions)) if (members.includes(positive(id))) return { name, members };
  return null;
}

// The brain's politics: corporations band together (wars spread through a
// coalition) or a corporation walks out of one.
function joinCoalition(corporationID, withCorporationIDs = [], name = "") {
  const id = positive(corporationID);
  if (!isBotCorporation(id)) return null;
  const partners = withCorporationIDs.map(positive).filter((other) => other && other !== id && isBotCorporation(other)).slice(0, 6);
  if (!partners.length) return null;
  const all = load();
  const existing = coalitionOf(partners[0]) || coalitionOf(id);
  const key = existing ? existing.name : (String(name || "").trim().slice(0, 40) || `${corpName(id).split(" ")[0]} Coalition`);
  const members = new Set([...(all.coalitions[key] || []), id, ...partners]);
  for (const [other, list] of Object.entries(all.coalitions)) if (other !== key) all.coalitions[other] = list.filter((member) => !members.has(member));
  all.coalitions[key] = [...members].slice(0, 40);
  for (const [other, list] of Object.entries(all.coalitions)) if (list.length < 2) delete all.coalitions[other];
  save();
  record({ kind: "politics", text: told(id, [`${corpName(id)} has joined the ${key} with ${partners.map(corpName).join(", ")}.`,
    `The ${key} grows: ${corpName(id)} signs on beside ${partners.map(corpName).join(", ")}.`,
    `${corpName(id)} throws in its lot with ${partners.map(corpName).join(", ")} in the ${key}.`]), corporationIDs: [id, ...partners], importance: 2 });
  return key;
}

function leaveCoalition(corporationID) {
  const found = coalitionOf(corporationID);
  if (!found) return false;
  const all = load();
  all.coalitions[found.name] = found.members.filter((member) => member !== positive(corporationID));
  if (all.coalitions[found.name].length < 2) delete all.coalitions[found.name];
  save();
  record({ kind: "politics", text: told(corporationID, [`${corpName(corporationID)} has walked out of the ${found.name}.`,
    `The ${found.name} loses a member: ${corpName(corporationID)} leaves.`, `${corpName(corporationID)} cuts its ties with the ${found.name}.`]), corporationIDs: [positive(corporationID)], importance: 2 });
  return true;
}

// A war one member is in, its coalition joins (bot corporations only).
function spreadWars() {
  const grievance = deps.grievance();
  let joined = 0;
  for (const members of Object.values(load().coalitions)) {
    for (const member of members) {
      let enemies = [];
      try { enemies = grievance.hostilesOf(member, 3) || []; } catch (_) { enemies = []; }
      for (const enemy of enemies) {
        for (const other of members) {
          if (other === member || joined >= 6) continue;
          try { if (grievance.markRivalWar(other, enemy, "coalition war") === true) joined += 1; } catch (_) { /* next */ }
        }
      }
    }
  }
  return joined;
}

function membersOf(corporationID) {
  try { return (deps.corporations().getCharacterIDsInCorporation(positive(corporationID)) || []).map(positive).filter(Boolean); } catch (_) { return []; }
}

// null when the wallet cannot be read: an unread wallet is not a broke one.
function walletOf(corporationID) {
  try { return Number(deps.corpWallet().getCorporationWalletBalance(positive(corporationID), 1000)) || 0; } catch (_) { return null; }
}

// The friendly corporation that takes over a failing one: its coalition,
// alliance or trade partners, the biggest first.
function absorberFor(corporationID) {
  const friends = new Set();
  const coalition = coalitionOf(corporationID);
  if (coalition) coalition.members.forEach((id) => friends.add(id));
  try {
    const allianceID = positive((deps.corporations().getCorporationRecord(corporationID) || {}).allianceID);
    if (allianceID) for (const id of deps.corporations().getAllianceCorporationIDs(allianceID) || []) friends.add(positive(id));
  } catch (_) { /* no alliance */ }
  try { for (const id of require("./playerBotTradeDealsRuntime").partnersOf(corporationID) || []) friends.add(positive(id)); } catch (_) { /* no deals */ }
  friends.delete(positive(corporationID));
  return [...friends].filter(isBotCorporation)
    .map((id) => ({ id, members: membersOf(id).length, money: walletOf(id) }))
    .filter((row) => row.members >= absorbMinMembers() && row.money > BROKE_ISK * 4)
    .sort((a, b) => b.members - a.members || b.money - a.money)[0] || null;
}

const WALLET_DIVISIONS = Object.freeze([1000, 1001, 1002, 1003, 1004, 1005, 1006]);
const FLAG_CORP_DELIVERIES = 62;

function officeLocation(office) {
  return office ? positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID) : 0;
}

function officesOf(corporationID) {
  try {
    const offices = deps.corpRuntime().getCorporationOffices(positive(corporationID)) || [];
    return Array.isArray(offices) ? offices : Object.values(offices);
  } catch (_) { return []; }
}

// Every stack the absorbed corporation owns in its offices and deliveries
// goes to the absorber at the same station: its office there when it has
// one (same division), its Corporation Deliveries otherwise.
function moveHangars(fromID, toID) {
  const items = deps.itemStore();
  const theirs = new Map(officesOf(toID).filter((o) => !o.impounded).map((o) => [positive(o.stationID), officeLocation(o)]));
  const stations = new Set(officesOf(fromID).map((o) => positive(o.stationID)).filter(Boolean));
  const hq = positive((deps.corporations().getCorporationRecord(fromID) || {}).stationID);
  if (hq) stations.add(hq);
  const sources = [];
  for (const office of officesOf(fromID)) {
    const loc = officeLocation(office);
    if (loc) sources.push({ stationID: positive(office.stationID), locationID: loc, flagID: null });
  }
  for (const stationID of stations) sources.push({ stationID, locationID: stationID, flagID: FLAG_CORP_DELIVERIES });
  let moved = 0;
  let failed = 0;
  for (const source of sources) {
    let stacks = [];
    try { stacks = items.listContainerItems(fromID, source.locationID, source.flagID) || []; } catch (_) { stacks = []; }
    for (const stack of stacks) {
      const office = theirs.get(source.stationID);
      const target = office && source.flagID === null
        ? { locationID: office, flagID: Number(stack.flagID) }
        : { locationID: source.stationID, flagID: FLAG_CORP_DELIVERIES };
      let result = null;
      try {
        result = items.transferItemToOwnerLocationIdempotent(Number(stack.itemID), toID, target.locationID, target.flagID, null, {
          receiptKey: `playerbot-absorb:${fromID}:${stack.itemID}`,
          fingerprint: { itemID: Number(stack.itemID), corporationID: toID, locationID: target.locationID, flagID: target.flagID },
          reownContents: true,
        });
      } catch (error) { result = { success: false, errorMsg: error.message }; }
      if (result && result.success) moved += 1; else failed += 1;
    }
  }
  return { moved, failed };
}

// The absorber takes over the structures of the corporation it absorbs.
function moveStructures(fromID, toID) {
  const allianceID = positive((deps.corporations().getCorporationRecord(toID) || {}).allianceID) || null;
  let moved = 0;
  let owned = [];
  try { owned = deps.structures().listOwnedStructures(fromID, { refresh: false }) || []; } catch (_) { owned = []; }
  for (const structure of owned) {
    if (structure.destroyedAt) continue;
    try {
      const out = deps.structures().updateStructureRecord(positive(structure.structureID), (row) => ({ ...row, ownerCorpID: toID, ownerID: toID, allianceID }));
      if (out && out.success !== false) moved += 1;
    } catch (_) { /* stays */ }
  }
  return moved;
}

function moveWallets(fromID, toID) {
  let total = 0;
  for (const division of WALLET_DIVISIONS) {
    let money = 0;
    try { money = Number(deps.corpWallet().getCorporationWalletBalance(fromID, division)) || 0; } catch (_) { money = 0; }
    if (money <= 0) continue;
    try {
      const out = deps.corpWallet().adjustCorporationWalletDivisionBalance(fromID, division, -money, { description: `Absorbed by ${corpName(toID)}`.slice(0, 100) });
      if (out && out.success !== false) {
        deps.corpWallet().adjustCorporationWalletDivisionBalance(toID, 1000, money, { description: `Absorbed ${corpName(fromID)}`.slice(0, 100) });
        total += money;
      }
    } catch (_) { /* the money stays */ }
  }
  return total;
}

// The last step: the old CEO, alone now, resigns. The game liquidates a
// corporation whose only member resigns (closed, offices and alliance
// cleared, the CEO sent to an NPC corporation); the CEO then joins the absorber.
function closeAbsorbed(fromID, toID, oldCeo, absorberSession) {
  const left = membersOf(fromID);
  if (!oldCeo || left.length !== 1 || left[0] !== positive(oldCeo.characterID)) return false;
  let pending;
  try { pending = deps.registry().Handle_ResignFromCEO([], deps.bots().createBotSession(oldCeo)); } catch (error) {
    deps.logger().warn(`[PlayerBots] Absorbed corporation ${fromID} could not be closed: ${String(error && (error.message || error)).slice(0, 160)}`);
    return false;
  }
  Promise.resolve(pending).then(() => {
    const record = deps.corporations().getCorporationRecord(fromID) || {};
    if (!record.deleted) deps.logger().warn(`[PlayerBots] Absorbed corporation ${fromID} is not closed yet; its liquidation is still pending.`);
    try { deps.bots().acceptBotCorporationInvitation(deps.registry(), absorberSession, oldCeo, toID); } catch (_) { /* stays in the NPC corporation */ }
  }).catch(() => null);
  return true;
}

// The absorber a queued absorption was given, while it can still take pilots.
function queuedAbsorber(corporationID) {
  const id = positive(corporationID);
  const record = id ? deps.corporations().getCorporationRecord(id) : null;
  return record && !record.deleted && isBotCorporation(id) ? { id } : null;
}

// options.into: the absorber chosen when the absorption was queued.
// options.budgetMs: stop after this long once a pilot has been tried; the
// result then says pending and the rest move on a later step. The wallets,
// hangars, structures and the closing follow once every pilot has moved.
function absorb(corporationID, options = {}) {
  const fromID = positive(corporationID);
  const target = options.into ? queuedAbsorber(options.into) : absorberFor(fromID);
  if (!target) return null;
  const budgetMs = Number.isFinite(Number(options.budgetMs)) ? Number(options.budgetMs) : Infinity;
  const absorber = deps.corporations().getCorporationRecord(target.id) || {};
  const ceo = deps.bots().getBotByCharacterID(positive(absorber.ceoID));
  if (!ceo) return null;
  const oldCeoID = positive((deps.corporations().getCorporationRecord(fromID) || {}).ceoID);
  const session = deps.bots().createBotSession(ceo);
  const registry = deps.registry();
  let moved = 0;
  let tried = 0;
  const startedAt = Date.now();
  for (const memberID of membersOf(fromID)) {
    if (memberID === oldCeoID) continue;
    const bot = deps.bots().getBotByCharacterID(memberID);
    if (!bot) continue;
    if (tried > 0 && Date.now() - startedAt >= budgetMs) return { into: target.id, moved, closed: false, pending: true };
    tried += 1;
    try { if (registry && deps.bots().acceptBotCorporationInvitation(registry, session, bot, target.id).success) moved += 1; } catch (_) { /* tried again next pass */ }
  }
  moveWallets(fromID, target.id);
  const hangars = moveHangars(fromID, target.id);
  const structures = moveStructures(fromID, target.id);
  const oldCeo = deps.bots().getBotByCharacterID(oldCeoID);
  const closed = hangars.failed === 0 && closeAbsorbed(fromID, target.id, oldCeo, session);
  if (closed) moved += 1;
  if (hangars.failed) deps.logger().warn(`[PlayerBots] Absorbed corporation ${fromID}: ${hangars.failed} hangar stacks did not move; it stays open until they do.`);
  if (!closed) return moved || hangars.moved || structures ? { into: target.id, moved, closed, items: hangars.moved, structures } : null;
  stats.absorbed += 1;
  record({ kind: "absorbed", text: told(fromID, [`${corpName(target.id)} has absorbed the failing ${corpName(fromID)}: ${moved} pilots change hands.`,
    `${corpName(fromID)} is no more; its ${moved} remaining pilots now fly for ${corpName(target.id)}.`,
    `Merger: ${corpName(target.id)} takes in what is left of ${corpName(fromID)}.`]), corporationIDs: [target.id, fromID], importance: 3 });
  return { into: target.id, moved, closed, items: hangars.moved, structures };
}

// A bot CEO whose corporation keeps losing hands over to its most loyal pilot.
function replaceCeo(corporationID, reason = "") {
  const corp = deps.corporations().getCorporationRecord(positive(corporationID)) || {};
  const ceo = deps.bots().getBotByCharacterID(positive(corp.ceoID));
  if (!ceo) return null; // a player's or nobody's
  const life = deps.life();
  const candidates = membersOf(corporationID).filter((id) => id !== positive(corp.ceoID)).map((id) => deps.bots().getBotByCharacterID(id)).filter(Boolean)
    .map((bot) => ({ bot, score: life.loyalty(bot) + life.traits(bot.characterID).cunning * 0.3 + Math.random() * 0.2 }))
    .sort((a, b) => b.score - a.score);
  const heir = candidates[0] && candidates[0].bot;
  if (!heir) return null;
  try { deps.registry().Handle_ResignFromCEO([positive(heir.characterID)], deps.bots().createBotSession(ceo)); } catch (error) { return null; }
  if (positive((deps.corporations().getCorporationRecord(positive(corporationID)) || {}).ceoID) !== positive(heir.characterID)) return null;
  stats.ceosReplaced += 1;
  record({ kind: "ceo", text: told(heir.characterID, [`${heir.characterName} takes over ${corpName(corporationID)} from ${ceo.characterName}${reason ? ` (${reason})` : ""}.`,
    `Leadership change at ${corpName(corporationID)}: ${ceo.characterName} is out, ${heir.characterName} is in.`,
    `${corpName(corporationID)} has a new chief executive, ${heir.characterName}, replacing ${ceo.characterName}.`]), corporationIDs: [positive(corporationID)], characterIDs: [positive(heir.characterID), positive(ceo.characterID)], importance: 2 });
  return heir;
}

function absorbQueue() {
  const all = load();
  if (!Array.isArray(all.absorbing)) all.absorbing = [];
  return all.absorbing;
}

function politics() {
  const corps = new Map();
  for (const bot of roster()) if (isBotCorporation(bot.corporationID)) corps.set(positive(bot.corporationID), true);
  const queue = absorbQueue();
  const busy = new Set(queue.flatMap((entry) => [positive(entry.fromID), positive(entry.into)]));
  let absorbed = 0;
  let replaced = 0;
  for (const corporationID of [...corps.keys()].sort(() => Math.random() - 0.5).slice(0, 150)) {
    if (busy.has(corporationID)) continue;
    const members = membersOf(corporationID).length;
    const failing = () => {
      if (members < absorbMinMembers()) return true;
      const money = walletOf(corporationID);
      return money !== null && money < BROKE_ISK;
    };
    if (queue.length < ABSORB_MAX_QUEUED && failing()) {
      const target = absorberFor(corporationID);
      if (target && !busy.has(target.id)) {
        queue.push({ fromID: corporationID, into: target.id, at: deps.now(), idle: 0 });
        require("./playerBotFeatureLog").note("absorb", "queued", `corporation ${corporationID} into ${target.id}`);
        busy.add(corporationID); busy.add(target.id);
        absorbed += 1;
        save();
        continue;
      }
    }
    if (replaced < 2) {
      let losing = false;
      try { losing = deps.life().corporationHealth(corporationID) < 0.25; } catch (_) { losing = false; }
      if (losing && Math.random() < 0.3 && replaceCeo(corporationID, "the losses")) replaced += 1;
    }
  }
  spreadWars();
  return { absorbed, replaced };
}

// Is the server quiet enough to move pilots between corporations?
function absorbWindow() {
  if (deps.uptimeMs() < STARTUP_QUIET_MS) return { open: false, why: "the server is still starting" };
  const players = playersOnline();
  if (players > 0) return { open: false, why: `${players} player(s) online` };
  const lag = deps.lag();
  if (lag > ABSORB_LAG_OK_MS) return { open: false, why: `the server is busy (tick lag ${lag} ms)` };
  return { open: true };
}

// One step of the first queued absorption.
let nextAbsorbAt = 0;
function continueAbsorbing(now = deps.now()) {
  const queue = absorbQueue();
  if (!queue.length || now < nextAbsorbAt) return null;
  nextAbsorbAt = now + ABSORB_STEP_MS;
  const window = absorbWindow();
  stats.absorbWaiting = window.open ? "" : window.why;
  if (!window.open) { require("./playerBotFeatureLog").note("absorb", "waiting", window.why || "window closed"); return null; }
  const entry = queue[0];
  const fromID = positive(entry.fromID);
  const from = fromID ? deps.corporations().getCorporationRecord(fromID) : null;
  const drop = (why) => {
    queue.shift();
    save();
    if (why) deps.logger().warn(`[PlayerBots] Absorbing corporation ${fromID} into ${positive(entry.into)} stopped: ${why}`);
    if (why) require("./playerBotFeatureLog").note("absorb", "stopped", `corporation ${fromID}: ${why}`, "warn");
    return { fromID, dropped: true, why };
  };
  if (!from || from.deleted || !membersOf(fromID).length) return drop("");
  if (!queuedAbsorber(entry.into)) return drop("the absorber is gone");
  const startedAt = Date.now();
  let out = null;
  try { out = absorb(fromID, { into: entry.into, budgetMs: ABSORB_BUDGET_MS }); } catch (error) {
    stats.lastError = `absorb: ${String(error && error.message || error).slice(0, 120)}`;
  }
  // A slow step waits longer before the next one.
  nextAbsorbAt = now + Math.max(ABSORB_STEP_MS, (Date.now() - startedAt) * 20);
  require("./playerBotFeatureLog").note("absorb", "step", `corporation ${fromID} into ${positive(entry.into)}: ${out && out.moved || 0} moved in ${Date.now() - startedAt} ms${out && out.closed ? ", closed" : ""}`);
  if (out && out.closed) { drop(""); return out; }
  entry.idle = out && out.moved > 0 ? 0 : (Number(entry.idle) || 0) + 1;
  save();
  if (entry.idle >= ABSORB_GIVE_UP_STEPS) return drop(`nothing moved in ${ABSORB_GIVE_UP_STEPS} steps`);
  return out;
}

// ---------------------------------------------------------------- the beat

// From the reaction loop: cheap unless something is due.
function tick(now = deps.now()) {
  try { killReport(now); } catch (error) { stats.lastError = `kill report: ${String(error && error.message || error).slice(0, 120)}`; }
  publishNews(now);
  publishBulletins(now);
  try { reachPlayers(now); } catch (error) { stats.lastError = `news reach: ${String(error && error.message || error).slice(0, 120)}`; }
  if (!enabled()) return;
  const all = load();
  if (now - Number(all.lastEventAt || 0) >= EVENT_EVERY_MS) {
    all.lastEventAt = now;
    save();
    try {
      if (Math.random() < incursionChance() && !all.incursions.some((entry) => entry.until > now)) startIncursion(now);
      else if (Math.random() < shockChance()) startShock(now);
      // Pilots getting rich or broke are not news (Luna, 2026-12-05: ISK
      // gains and losses are not interesting to players).
    } catch (error) { stats.lastError = `events: ${String(error && error.message || error).slice(0, 120)}`; }
  }
  if (deps.uptimeMs() >= STARTUP_QUIET_MS && now - Number(all.lastPoliticsAt || 0) >= POLITICS_EVERY_MS) {
    all.lastPoliticsAt = now;
    save();
    try { politics(); } catch (error) { stats.lastError = `politics: ${String(error && error.message || error).slice(0, 120)}`; }
  }
  try { continueAbsorbing(now); } catch (error) { stats.lastError = `absorbing: ${String(error && error.message || error).slice(0, 120)}`; }
}

// The brain's corporate politics command.
function applyPolitics(command = {}) {
  const id = positive(command.corporationID);
  if (!id || !isBotCorporation(id)) return null;
  if (Array.isArray(command.coalitionWith) && command.coalitionWith.length) return joinCoalition(id, command.coalitionWith, command.coalitionName);
  if (command.leaveCoalition === true) return leaveCoalition(id);
  if (command.replaceCeo === true) return replaceCeo(id, String(command.why || "the corporation's choice").slice(0, 60));
  return null;
}

// For the brain and the dashboard.
function brief(limit = 12) {
  const now = deps.now();
  const all = load();
  return {
    recent: recent(limit).map((entry) => ({ id: entry.id, at: entry.at, kind: entry.kind, text: entry.text, importance: entry.importance })),
    incursions: all.incursions.filter((entry) => entry.until > now).map((entry) => ({ corps: entry.corps, regionID: entry.regionID, until: entry.until })),
    shocks: activeShocks(now).map((entry) => ({ name: entry.name, kind: entry.kind, until: entry.until })),
    coalitions: Object.entries(all.coalitions).map(([name, members]) => ({ name, members })),
  };
}

function status() {
  return { enabled: enabled(), ...stats, absorbing: absorbQueue().length, newsRoom: load().newsRoom, logSize: load().log.length };
}

module.exports = {
  coalitionList,
  setBulletins,
  bulletinsOn,
  NEWS_CHANNEL_NAME,
  noteKill,
  killReport,
  reachPlayers,
  told,
  activeShocks,
  applyPolitics,
  brief,
  coalitionOf,
  demandFactor,
  incursionSystemFor,
  noteHeadline,
  publishNews,
  recent,
  record,
  status,
  tick,
  _testing: { deps, stats, clip, digestReaders, reachPlayers, publishPlayerBulletins, startIncursion, startShock, absorb, replaceCeo, joinCoalition, spreadWars, politics, wealthEvents,
    continueAbsorbing, absorbWindow, absorbQueue,
    reset() { store = blank(); headlines.clear(); nextAbsorbAt = 0; } },
};
