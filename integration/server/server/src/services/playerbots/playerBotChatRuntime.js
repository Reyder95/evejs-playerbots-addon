"use strict";

// Bots talk. When a pilot attacks a bot or breaks up its work, the bot always
// says something in local: it calls its corpmates in, and it talks back to
// the attacker. Lines come from the brain add-on (a local Ollama model, see
// addons/playerbots/brain) when it is running and answers in time; the canned
// lines here are only the emergency fallback, so a bot called by name, sent a
// private message or attacked is never silent. A bot that only chimes in on
// local talk stays quiet when the brain has no answer in time: a stock line
// there reads as a reply that ignores what the player said.
//
// One line per bot per incident window keeps local readable.

const SPEAK_EVERY_MS = 45_000;
const said = new Map(); // characterID -> ms

const CANNED = Object.freeze({
  // The brain missed a player's wait: the pilot says it is lagging.
  late: [
    "One sec, comms are lagging.",
    "Hold that thought, I'm getting a lot of noise on comms.",
    "Sorry, give me a moment, my link is crawling.",
    "Bear with me, lag on my end.",
    "Stand by, my comms just stalled.",
  ],
  aid: [
    "{corp}, I'm tackled in {system}, need help now!",
    "Under attack by {attacker} in {system}, any {corp} in range?",
    "Hostile on me in {system}. Bring everything.",
  ],
  taunt: [
    "{attacker}, you picked the wrong miner.",
    "Bold move, {attacker}. My corp is already on the way.",
    "{attacker}, enjoy it while it lasts.",
    "That all you've got, {attacker}?",
  ],
  intruder: [
    "{attacker} is in our space. Engaging.",
    "Hostile {attacker} spotted in {system}. All hands, tackle on sight.",
    "You don't belong here, {attacker}.",
  ],
  // Kept for the test command; a bot chiming in on local never uses these
  // (say() stays quiet without the brain's words).
  reply: [
    "o7",
    "Fly safe.",
    "o/",
  ],
  pm: ["{attacker}, can't talk right now, I'm in the middle of something. Try me again in a bit.", "Busy at the moment, {attacker}. Ping me again later.", "o/ {attacker}, give me a few minutes."],
  mention: ["{attacker}, one sec, busy here.", "Heard you, {attacker}. Give me a minute.", "Can't talk right now, {attacker}."],
  "corp-reply": ["Copy, {attacker}.", "On it, {attacker}.", "Heard you, {attacker}. Give me a minute."],
  "fleet-reply": ["Copy.", "Roger, {attacker}.", "On it."],
  gloat: ["gf {attacker}, not.", "Enjoy the pod ride, {attacker}.", "Should have stayed docked, {attacker}."],
  salt: ["Enjoy it while it lasts, {attacker}.", "This isn't over, {attacker}.", "Lucky shot. I'll be back."],
  mourn: ["Lost my ship to {attacker} in {system}. Who's up for revenge?", "{attacker} killed me in {system}. Hunt them."],
  warn: ["Hostile {attacker} in {system}. Heads up.", "{attacker} spotted in {system}, watch yourselves."],
  // A corpmate answers the first call for help (one call per fight).
  "answer-call": ["On my way, {caller}.", "Coming, {caller}. Hold on.", "Undocking for you, {caller}."],
  structure: ["{structure} in {system} is under attack by {attacker}. Everyone undock and form up!", "{attacker} is shooting our {structure} in {system}. All hands, now.",
    "Structure alarm: {structure}, {system}. Hostile is {attacker}. Get in ships."],
  "structure-taunt": ["Shooting our {structure}, {attacker}? Bad idea.", "You picked the wrong structure, {attacker}.", "{attacker}, the whole corp is on its way."],
  "structure-timer": ["{structure} timer in {system} comes out soon. Form up on it.", "Timer on {structure} in {system} is close. Everyone to the grid."],
  // The HQ steward's broadcasts (playerBotHqStewardRuntime); the brain writes
  // them in the corporation's voice when it is live.
  propaganda: [
    "{corpName} holds the line. Fly with us, fly proud.",
    "Another good day for {corpName}. Our pilots deliver.",
    "{corpName}: steady hands, full hangars, sharp guns.",
  ],
});
const BRAIN_OFF_NOTICE = "Brain offline. Running on autopilot until it is back.";
const BRAIN_ON_NOTICE = "Brain back online.";

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  space: lazy("./playerBotSpaceRuntime"),
  chatHub: lazy("../chat/chatHub"),
  brain: lazy("./playerBotBrainBridge"),
  characters: lazy("../character/characterState"),
  corporations: lazy("../corporation/corporationState"),
  worldData: lazy("../../space/worldData"),
  xmpp: lazy("../chat/xmppStubServer"),
  channelRules: lazy("../chat/channelRules"),
  names: lazy("./playerBotPlayerNamesRuntime"),
};

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function context(bot, extra = {}) {
  const character = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
  const corporation = deps.corporations().getCorporationRecord(positive(character.corporationID)) || {};
  const system = deps.worldData().getSolarSystemByID(positive(extra.systemID || character.solarSystemID)) || {};
  const attacker = extra.attackerCharacterID || extra.intruderCharacterID
    ? deps.characters().getCharacterRecord(positive(extra.attackerCharacterID || extra.intruderCharacterID)) || {}
    : {};
  const playerID = positive(extra.attackerCharacterID || extra.intruderCharacterID);
  const allied = Boolean(playerID && ((positive(attacker.corporationID) && positive(attacker.corporationID) === positive(character.corporationID)) ||
    (positive(attacker.allianceID) && positive(attacker.allianceID) === positive(character.allianceID))));
  // What the player asked to be called, when they did (playerBotPlayerNamesRuntime).
  let preferredName = "";
  try { preferredName = playerID ? deps.names().preferredName(playerID) : ""; } catch (_) { preferredName = ""; }
  return {
    ...situation(bot, character),
    name: bot.characterName,
    corp: corporation.tickerName || corporation.corporationName || "corp",
    system: system.solarSystemName || system.name || "here",
    attacker: preferredName || extra.attackerName || attacker.characterName || "pilot",
    ...(preferredName ? { preferredName } : {}),
    playerID,
    allied,
    // Shot by an NPC (a rat): no pilot behind the attacker's name.
    ...(!playerID && extra.attackerName ? { attackerNpc: true } : {}),
    specialty: bot.specialty,
    job: extra.operationKind || null,
    ...self(bot, playerID),
    ...seen(bot),
  };
}

// Everything the pilot knows about its own situation and its grid, when it
// is in sight (playerBotBrainContextRuntime).
function seen(bot) {
  try {
    const known = require("./playerBotBrainContextRuntime").situation(bot);
    return known ? { situation: known.text, grid: known.grid, fight: known.fight } : {};
  } catch (_) { return {}; }
}

// The pilot's nature, mood, loyalty and what it feels about the player it is
// talking to (playerBotLifeRuntime).
function self(bot, playerID) {
  try {
    const life = require("./playerBotLifeRuntime");
    const mine = life.selfOf(bot);
    const regard = playerID ? life.regard(bot, playerID) : 0;
    return {
      nature: mine.nature, loyalty: mine.loyalty, ...(mine.mood ? { mood: mine.mood, lastThought: mine.thought } : {}),
      ...(playerID ? { feeling: regard >= 0.5 ? "a friend" : regard >= 0.15 ? "you like them" : regard <= -0.5 ? "an enemy you hold a grudge against" : regard <= -0.15 ? "you dislike them" : "no strong feeling" } : {}),
    };
  } catch (_) { return {}; }
}

// What the pilot is flying and doing, its wallet, and what its corporation
// is up to: the brain's context for every line (each bot speaks from its
// own situation).
function situation(bot, character) {
  const out = {};
  try {
    const ship = require("../inventory/itemTypeRegistry").resolveItemByTypeID(positive(character.shipTypeID)) || {};
    if (ship.name) out.ship = String(ship.name);
  } catch (_) { /* no ship name */ }
  try {
    const stationID = positive(character.stationID || character.structureID);
    const station = stationID ? (deps.worldData().getStationByID(stationID) || deps.worldData().getStructureByID(stationID) || {}) : null;
    out.where = station ? `docked at ${station.stationName || station.itemName || "a station"}` : "in space";
  } catch (_) { /* unknown */ }
  try {
    const balance = Number(require("../account/walletState").getCharacterWallet(positive(bot.characterID))?.balance) || 0;
    out.wallet = balance < 5e6 ? "nearly broke" : balance < 1e8 ? "getting by" : balance < 1e9 ? "comfortable" : "rich";
  } catch (_) { /* no wallet */ }
  const corporationID = positive(character.corporationID || bot.corporationID);
  try {
    const orders = (require("./playerBotCorpOrdersRuntime").ordersFor([corporationID]) || {})[corporationID] || [];
    if (orders.length) out.orders = orders.map((order) => order.text).join("; ").slice(0, 200);
  } catch (_) { /* no orders */ }
  try {
    const enemies = require("./playerBotGrievanceRuntime").hostilesOf(corporationID, 3)
      .map((id) => String((deps.corporations().getCorporationRecord(id) || {}).corporationName || "")).filter(Boolean);
    if (enemies.length) out.enemies = enemies.join(", ");
  } catch (_) { /* no grudges */ }
  return out;
}

function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
}

function canned(kind, values, seed) {
  const lines = CANNED[kind] || CANNED.taunt;
  return fill(lines[Math.abs(Math.trunc(seed)) % lines.length], values);
}

// Local, a private conversation (options.room), and the corporation
// channel (options.corp, or options.corpOnly for corp chat alone).
// The last bot lines and their outcome, for /playerbots test diag.
const recent = [];
// Every outcome counted since start (said, said but nobody's client got it,
// and each reason a line was not said), for the perf record.
const outcomes = new Map();
function remember(entry) {
  recent.push({ at: Date.now(), ...entry });
  if (recent.length > 40) recent.shift();
  const key = entry.ok ? (Number(entry.heardBy) > 0 ? "said" : "said, no client got it") : String(entry.error || "failed").slice(0, 80);
  outcomes.set(key, (outcomes.get(key) || 0) + 1);
  if (outcomes.size > 64) outcomes.delete(outcomes.keys().next().value);
}
function chatStats() {
  return { outcomes: Object.fromEntries(outcomes), last: recent.slice(-5).map((row) => ({ at: new Date(row.at).toISOString(), kind: row.kind, ok: row.ok,
    heardBy: row.heardBy || 0, error: row.error || undefined })) };
}

// Players read chat over the XMPP chat server. A player's own message is
// recorded by the chat runtime and then pushed to everyone in the room by the
// XMPP server; a bot has no XMPP connection, so after recording its line we
// push it to the room's players the same way. The message comes from the
// bot's own character (room/<characterID>, as a player's does), recorded on
// the bot's own session: never a system message (the admin "speak" with
// charid 1). Without this push a bot's line was only recorded, and no player
// ever saw it. Returns how many players got it.
function deliverToRoom(roomName, characterID, message) {
  if (!roomName || !positive(characterID) || !message) return 0;
  try {
    const xmpp = deps.xmpp();
    return typeof xmpp.broadcastPlayerBotLocalMessage === "function"
      ? Number(xmpp.broadcastPlayerBotLocalMessage(String(roomName), positive(characterID), message)) || 0
      : 0;
  } catch (_) { return 0; }
}

function localRoomName(session) {
  try {
    const live = deps.channelRules().getLocalChatRoomNameForSession(session);
    if (live) return live;
  } catch (_) {}
  return (session && session._playerBotLocalRoom) || "";
}

const spokeInLocal = new Map(); // characterID -> { roomName, at }
function hasSpokenIn(characterID, roomName) {
  const row = spokeInLocal.get(positive(characterID));
  return Boolean(row && row.roomName === String(roomName || ""));
}

// A chat message is at most CHAT_MAX characters as read (links count by
// their label). A longer one (a news report, an announcement) goes out as a
// few messages split between sentences, or between words, never cut off
// (Luna, 2026-12-06).
const CHAT_MAX = 200;
const CHAT_PARTS = 4;
function visible(text) {
  return String(text || "").replace(/<url=[^>]*>(.*?)<\/url>/g, "$1").length;
}
function chatParts(text, max = CHAT_MAX) {
  const line = String(text || "").replace(/\s+/g, " ").trim();
  if (!line) return [];
  if (visible(line) <= max) return [line];
  // Words, with each link kept whole.
  const words = line.match(/<url=[^>]*>.*?<\/url>\S*|\S+/g) || [];
  const parts = [];
  let current = [];
  const length = (list) => visible(list.join(" "));
  for (const word of words) {
    if (current.length && length([...current, word]) > max) {
      // End the part at the last sentence end in it when there is one late enough.
      let cut = current.length;
      for (let i = current.length - 1; i >= Math.floor(current.length / 2); i -= 1) {
        if (/[.!?]["')\]]?$/.test(current[i].replace(/<url=[^>]*>(.*?)<\/url>/g, "$1"))) { cut = i + 1; break; }
      }
      parts.push(current.slice(0, cut).join(" "));
      current = current.slice(cut);
    }
    current.push(word);
  }
  if (current.length) parts.push(current.join(" "));
  // A single word longer than a message (a pasted link) is cut as before.
  return parts.map((part) => (visible(part) > max && !/<url=/.test(part) ? part.slice(0, max) : part)).slice(0, CHAT_PARTS);
}

function speak(bot, text, options = {}) {
  const parts = chatParts(text);
  if (!parts.length) return false;
  let heardBy = 0;
  for (const part of parts) {
    const spoken = speakOne(bot, part, options);
    heardBy += Number(spoken && spoken.heardBy) || 0;
  }
  return { heardBy };
}

function speakOne(bot, text, options = {}) {
  const message = String(text || "").slice(0, /showinfo:/.test(String(text || "")) ? 1200 : CHAT_MAX);
  if (!message) return false;
  const session = deps.space().getActorSession(bot);
  const characterID = positive(bot.characterID || (session && (session.characterID || session.charid)));
  const chat = () => require("../../_secondary/chat/chatRuntime");
  let heardBy = 0;
  if (options.room) {
    try { chat().joinChannel(session, options.room); } catch (_) { /* already in it */ }
    chat().sendChannelMessage(session, options.room, message);
    heardBy += deliverToRoom(options.room, characterID, message);
    return { heardBy };
  }
  if (!options.corpOnly) {
    try { deps.chatHub().joinLocalChannel(session); } catch (_) { /* already a member */ }
    deps.chatHub().broadcastLocalMessage(session, message);
    const roomName = localRoomName(session);
    heardBy += deliverToRoom(roomName, characterID, message);
    // In delayed Local a docked bot is listed once it has spoken, as a
    // player is (playerBotSpaceRuntime.syncListedPresence).
    spokeInLocal.set(characterID, { roomName, at: Date.now() });
    if (spokeInLocal.size > 20_000) spokeInLocal.delete(spokeInLocal.keys().next().value);
  }
  if (options.corp || options.corpOnly) {
    try {
      const corporationID = positive(session.corporationID || session.corpid || bot.corporationID);
      if (corporationID) {
        chat().ensureCorpChannel(corporationID);
        try { chat().joinChannel(session, `corp_${corporationID}`); } catch (_) { /* already joined */ }
        chat().sendChannelMessage(session, `corp_${corporationID}`, message);
        heardBy += deliverToRoom(`corp_${corporationID}`, characterID, message);
      }
    } catch (_) { /* corp chat is a bonus */ }
  }
  return { heardBy };
}

// Where a bot is, as chat links a player can click: its system and, in
// space, the belt, station, gate or planet it is at (the nearest within
// 1,000 km), so a call for help says where to warp.
function pointOf(entry) {
  const p = entry && (entry.position || entry);
  const x = Number(p && p.x), y = Number(p && p.y), z = Number(p && p.z);
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, z } : null;
}
function locationLink(bot) {
  try {
    const character = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
    const systemID = positive(character.solarSystemID);
    if (!systemID) return "";
    const world = deps.worldData();
    const system = world.getSolarSystemByID(systemID) || {};
    const systemLink = `<url=showinfo:5//${systemID}>${system.solarSystemName || system.name || systemID}</url>`;
    let here = null;
    try {
      const attached = deps.space().getActorSpace(bot);
      here = attached && attached.entity ? pointOf(attached.entity) : null;
    } catch (_) { here = null; }
    if (!here) return systemLink;
    let best = null;
    let bestDistance = 1_000_000;
    const lists = [world.getAsteroidBeltsForSystem, world.getStationsForSystem, world.getStargatesForSystem, world.getCelestialsForSystem];
    for (const list of lists) {
      let entries = [];
      try { entries = typeof list === "function" ? list.call(world, systemID) || [] : []; } catch (_) { entries = []; }
      for (const entry of entries) {
        const point = pointOf(entry);
        if (!point) continue;
        const distance = Math.hypot(point.x - here.x, point.y - here.y, point.z - here.z);
        if (distance < bestDistance) { bestDistance = distance; best = entry; }
      }
    }
    const id = positive(best && (best.itemID || best.stationID || best.stargateID || best.celestialID || best.asteroidBeltID));
    const typeID = positive(best && best.typeID);
    const name = String(best && (best.itemName || best.stationName || best.name) || "").slice(0, 80);
    return id && typeID && name ? `${systemLink} at <url=showinfo:${typeID}//${id}>${name}</url>` : systemLink;
  } catch (_) { return ""; }
}

// Who could read a line right now. Local is read only in a system with a
// player in it; corp chat only while a person of that corporation is online.
// Lines nobody can read are never written: that kept the brain and the chat
// server busy for thousands of bots out of sight.
const AUDIENCE_MS = 5_000;
let audienceCache = null;
function audienceNow() {
  if (audienceCache && Date.now() - audienceCache.at < AUDIENCE_MS) return audienceCache;
  const systems = new Set();
  const corporations = new Set();
  try {
    for (const session of require("../chat/sessionRegistry").getSessions()) {
      if (!session || session._playerBotActor === true) continue;
      const systemID = positive(session.solarsystemid2 || session.solarsystemid);
      if (systemID) systems.add(systemID);
      const corporationID = positive(session.corporationID || session.corpid);
      if (corporationID) corporations.add(corporationID);
    }
  } catch (_) { /* nobody */ }
  audienceCache = { at: Date.now(), systems, corporations };
  return audienceCache;
}

function audience(bot, kind, options = {}) {
  // A player who spoke to the bot is reading.
  if (options.room || ["pm", "reply", "mention", "corp-reply", "fleet-reply"].includes(kind)) return { local: true, corp: true };
  const seen = audienceNow();
  let systemID = 0;
  try { systemID = positive((deps.characters().getCharacterRecord(positive(bot.characterID)) || {}).solarSystemID); } catch (_) { systemID = 0; }
  return {
    local: !options.corpOnly && seen.systems.has(systemID),
    corp: seen.corporations.has(positive(bot.corporationID)),
  };
}

// "o7" once in a while, not on every line: a salute that opens or closes a
// line is dropped when this system's local saw one in the last 15 minutes,
// and a line that was only a salute is not said.
const SALUTE_MS = 15 * 60_000;
const SALUTE = /(^|\s)(o7|o\/|o7o|07)(?=\s|[,.!?]|$)/gi;
const lastSalute = new Map(); // systemID or room -> ms
function trimSalute(text, where) {
  const line = String(text || "");
  if (!SALUTE.test(line)) return line;
  SALUTE.lastIndex = 0;
  const recent = Date.now() - Number(lastSalute.get(where) || 0) < SALUTE_MS;
  if (!recent) {
    lastSalute.set(where, Date.now());
    if (lastSalute.size > 4_096) lastSalute.delete(lastSalute.keys().next().value);
    return line;
  }
  return line.replace(SALUTE, " ").replace(/\s+/g, " ").replace(/^[\s,.!-]+|[\s,-]+$/g, "").trim();
}

// Losses are part of the game: bots complain about one loss in three in corp
// chat and shrug off half of them in local.
function cries(kind, seed) {
  if (kind === "mourn") return seed % 3 === 0;
  if (kind === "salt") return seed % 2 === 0;
  return true;
}

// Structure alarms are game news: a pilot on paper still raises them, in its
// built-in words.
const PAPER_ALERTS = new Set(["structure", "structure-timer"]);
// A player talking to the pilot directly is always answered.
const DIRECT_KINDS = new Set(["reply", "mention", "pm", "corp-reply", "fleet-reply"]);
function inSight(bot) {
  try { return require("./playerBotBrainContextRuntime").inSight(bot); } catch (_) { return true; }
}

// A line cut at a word, never mid-word.
function shorten(text, max) {
  const line = String(text || "");
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:-]+$/, "")}…`;
}

// Pilots, corporations, stations, systems and items in a line become links.
function withLinks(bot, text, systemID) {
  if (/<url=/.test(String(text || ""))) return text;
  try {
    const links = require("./playerBotChatLinksRuntime");
    const pilots = [];
    try { for (const row of require("./playerBotBrainBridge").botsInSystem(systemID)) pilots.push(positive(row.characterID)); } catch (_) { /* players only */ }
    try {
      for (const session of require("../chat/sessionRegistry").getSessions()) {
        if (session && session._playerBotActor !== true && positive(session.solarsystemid2 || session.solarsystemid) === systemID) pilots.push(positive(session.characterID || session.charid));
      }
    } catch (_) { /* bots only */ }
    let home = 0;
    try { home = positive((require("./playerBotCorpCommands").getHeadquarters(positive(bot.corporationID)) || {}).systemID); } catch (_) { home = 0; }
    return links.linkify(text, links.knownAround(bot, systemID, pilots.filter((id) => id && id !== positive(bot.characterID))), { systemIDs: [systemID, home] });
  } catch (_) { return text; }
}

function brainLive() {
  try {
    const brain = deps.brain();
    return brain.enabled() && !brain.paused() && brain.status().online === true;
  } catch (_) { return false; }
}

// Ask the brain for the line. With the brain live a bot says only the
// brain's words (no stock lines, not even for help: the system's corp
// security is told of the attack by the game either way); stock lines are
// for when the brain is off or paused.
async function say(bot, kind, values, options = {}) {
  const id = positive(bot.characterID);
  if (Date.now() - Number(said.get(id) || 0) < SPEAK_EVERY_MS) return null;
  const heard = audience(bot, kind, options);
  const wantsCorp = kind === "aid" || options.corp === true || options.corpOnly === true;
  if (!heard.local && !(wantsCorp && heard.corp)) {
    remember({ ok: false, kind, name: bot.characterName, error: "nobody could read it; not said" });
    return null;
  }
  // A pilot on paper (out of sight) writes no brain lines (Luna,
  // 2026-12-06): only a player talking to it directly gets an answer, and a
  // structure alarm still goes out in its built-in words.
  let replyKind = DIRECT_KINDS.has(String(kind));
  try { replyKind = replyKind || deps.brain().REPLY_KINDS.has(String(kind)); } catch (_) { /* the direct kinds */ }
  const onPaper = !replyKind && !options.room && !inSight(bot);
  if (onPaper && !PAPER_ALERTS.has(kind)) {
    remember({ ok: false, kind, name: bot.characterName, error: "on paper (out of sight); not said" });
    return null;
  }
  if (!cries(kind, Math.trunc(id + Date.now() / 60_000))) return null;
  said.set(id, Date.now());
  let text = kind === "brain" && values && values.text ? String(values.text) : null;
  // While the brain is paused (another model owns the GPU) bots use their
  // built-in lines without asking.
  let asked = false;
  if (!text && !onPaper && !deps.brain().paused()) {
    asked = true;
    try { text = await deps.brain().requestLine(bot, kind, values); } catch (_) { text = null; }
  }
  // The brain was asked for an answer a player is waiting on and missed the
  // wait (Luna, 2026-12-05): the bot says it is lagging, the brain is noted
  // late (log, dashboard) and bots use their own lines until it answers on
  // time again.
  let replyKinds = null;
  try { replyKinds = deps.brain().REPLY_KINDS; } catch (_) { replyKinds = null; }
  if (!text && asked && replyKinds && replyKinds.has(String(kind)) && kind !== "interpret" && kind !== "reply") {
    try { deps.brain().noteLate(bot, kind); } catch (_) { /* noted next time */ }
    text = canned("late", values, id + Date.now() / 60_000);
    remember({ ok: false, kind, name: bot.characterName, error: "the brain was late; said so and switched to built-in lines" });
  }
  // Chiming in on local talk needs the brain's words; a stock line would not
  // match what the player said.
  if (!text && kind === "reply") {
    remember({ ok: false, kind, name: bot.characterName, error: "the brain had no answer in time; stayed quiet" });
    return null;
  }
  if (!text && kind !== "brain" && !onPaper && brainLive()) {
    remember({ ok: false, kind, name: bot.characterName, error: "the brain is live but had no answer in time; stayed quiet" });
    return null;
  }
  if (!text) text = canned(kind, values, id + Date.now() / 60_000);
  let systemID = 0;
  try { systemID = positive((deps.characters().getCharacterRecord(id) || {}).solarSystemID); } catch (_) { systemID = 0; }
  text = trimSalute(text, options.room || `system:${systemID}`);
  if (!text) return null;
  // Names a player would drag into chat become links.
  text = withLinks(bot, text, systemID);
  // Calls for help and sightings carry where it is happening.
  if ((kind === "aid" || kind === "warn" || options.withLocation) && !/showinfo:5\/\//.test(text)) {
    const link = locationLink(bot);
    if (link) text = `${shorten(text, 150)} ${link}`;
  }
  try {
    const spoken = speak(bot, text, {
      corp: wantsCorp && heard.corp && !options.corpOnly,
      corpOnly: options.corpOnly === true || (!heard.local && wantsCorp && heard.corp),
      room: options.room,
    });
    remember({ ok: true, kind, name: bot.characterName, text, heardBy: spoken && spoken.heardBy || 0 });
  } catch (error) {
    remember({ ok: false, kind, name: bot.characterName, error: String(error && error.message || error).slice(0, 120) });
    return null;
  }
  return text;
}

// A line right now, ignoring the per-pilot limit (test command).
async function sayNow(bot, kind, values) {
  said.delete(positive(bot.characterID));
  const text = await say(bot, kind, values);
  const last = recent[recent.length - 1] || {};
  return text ? { ok: true, text } : { ok: false, error: last.error || "no session or nothing said" };
}

// One call for help per fight (Luna, 2026-12-06): the first pilot attacked
// calls, with where it is; a corpmate answers it; pilots attacked after it
// in the same system do not call again.
const CALL_MS = 3 * 60_000;
const calls = new Map(); // "corporationID:systemID" -> { at, by }
function callKey(bot, details = {}) {
  let systemID = positive(details.systemID);
  if (!systemID) { try { systemID = positive((deps.characters().getCharacterRecord(positive(bot.characterID)) || {}).solarSystemID); } catch (_) { systemID = 0; } }
  return `${positive(bot.corporationID)}:${systemID}`;
}
function openCall(key, ms = CALL_MS) {
  const row = calls.get(key);
  return Boolean(row && Date.now() - row.at < ms);
}
function noteCall(key, by) {
  calls.set(key, { at: Date.now(), by: positive(by) });
  if (calls.size > 4_096) calls.delete(calls.keys().next().value);
}

function onAttacked(bot, details = {}) {
  const values = context(bot, details);
  const key = callKey(bot, details);
  // The call is out: a word for the attacker only.
  if (openCall(key)) return say(bot, "taunt", values);
  noteCall(key, bot.characterID);
  // Two things a player would say: a call for help, then a word for the attacker.
  return say(bot, "aid", values).then((first) => {
    if (!first) { calls.delete(key); return first; }
    answerCall(bot, first, details);
    said.delete(positive(bot.characterID));
    return say(bot, "taunt", values);
  });
}

// A corpmate in the same system answers a call for help.
function answerCall(caller, callText, details = {}) {
  let mates = [];
  try {
    const systemID = positive(callKey(caller, details).split(":")[1]);
    mates = require("./playerBotBrainBridge").botsInSystem(systemID)
      .filter((bot) => positive(bot.corporationID) === positive(caller.corporationID) && positive(bot.characterID) !== positive(caller.characterID) && inSight(bot));
  } catch (_) { mates = []; }
  if (!mates.length) return;
  const mate = mates[Math.floor(Math.random() * mates.length)];
  const heard = String(callText || "").replace(/<url=[^>]*>(.*?)<\/url>/g, "$1");
  const timer = setTimeout(() => {
    said.delete(positive(mate.characterID));
    say(mate, "answer-call", { ...context(mate, details), caller: caller.characterName, heard }, { corp: true }).catch(() => {});
  }, 4_000 + Math.floor(Math.random() * 6_000));
  if (timer.unref) timer.unref();
}

function onIntruder(bot, details = {}) {
  const key = `${callKey(bot, details)}:${positive(details.intruderCharacterID)}:intruder`;
  if (openCall(key, 5 * 60_000)) return Promise.resolve(null);
  noteCall(key, bot.characterID);
  return say(bot, "intruder", context(bot, details), { corp: true });
}

// A player spoke in local where this bot is.
function onPlayerLocal(bot, details = {}) {
  return say(bot, "reply", { ...context(bot, { attackerCharacterID: details.authorCharacterID }), heard: String(details.message || "").slice(0, 200),
    local: Array.isArray(details.local) ? details.local.slice(-8) : [] });
}

// A private conversation opened by a player.
function onPrivateMessage(bot, details = {}) {
  said.delete(positive(bot.characterID));
  return say(bot, "pm", { ...context(bot, { attackerCharacterID: details.authorCharacterID }), heard: String(details.message || "").slice(0, 200) }, { room: details.roomName });
}

// A player named this bot in corp or fleet chat: it answers there.
function onRoomMessage(bot, details = {}) {
  said.delete(positive(bot.characterID));
  const kind = details.kind === "fleet-reply" ? "fleet-reply" : "corp-reply";
  return say(bot, kind, { ...context(bot, { attackerCharacterID: details.authorCharacterID }), heard: String(details.message || "").slice(0, 200), room: details.roomName }, { room: details.roomName });
}

// A player named this bot in local: it answers even outside the reply limit.
function onMentioned(bot, details = {}) {
  said.delete(positive(bot.characterID));
  return say(bot, "mention", { ...context(bot, { attackerCharacterID: details.authorCharacterID }), heard: String(details.message || "").slice(0, 200),
    local: Array.isArray(details.local) ? details.local.slice(-8) : [] });
}

// After a fight: gloat in local on a kill; salt in local and mourn in corp on a loss.
function onKill(bot, details = {}) {
  stewardEvent(bot, `${bot.characterName} scored a kill${details.systemID ? ` in system ${details.systemID}` : ""}`);
  said.delete(positive(bot.characterID));
  return say(bot, "gloat", context(bot, { attackerCharacterID: details.victimCharacterID, systemID: details.systemID }));
}

function stewardEvent(bot, text) {
  try { require("./playerBotHqStewardRuntime").onCorpEvent(bot && bot.corporationID, text); } catch (_) { /* no steward */ }
}

function onLoss(bot, details = {}) {
  stewardEvent(bot, `${bot.characterName} lost a ship${details.systemID ? ` in system ${details.systemID}` : ""}`);
  said.delete(positive(bot.characterID));
  const values = context(bot, { attackerCharacterID: details.killerCharacterID, systemID: details.systemID });
  return say(bot, "salt", values).then(() => {
    said.delete(positive(bot.characterID));
    return say(bot, "mourn", values, { corpOnly: true });
  });
}

// The corporation's structure is under attack: an alarm in corp chat, then a
// word for the attacker in local when this pilot is there to say it.
const structureStories = new Map(); // structure name + corp -> last story (ms)
function onStructureAttacked(bot, details = {}) {
  const values = { ...context(bot, details), structure: String(details.structure || "our structure").slice(0, 60) };
  // News: a structure under attack, once an hour each.
  try {
    const key = `${positive(bot.corporationID)}:${values.structure}`;
    if (Date.now() - Number(structureStories.get(key) || 0) > 60 * 60_000) {
      structureStories.set(key, Date.now());
      if (structureStories.size > 500) structureStories.delete(structureStories.keys().next().value);
      const story = require("./playerBotStoryRuntime");
      const corp = String((require("../corporation/corporationState").getCorporationRecord(positive(bot.corporationID)) || {}).corporationName || "A corporation");
      const systemID = positive((deps.characters().getCharacterRecord(positive(bot.characterID)) || {}).solarSystemID);
      story.record({ kind: "structure", importance: 2, systemID, corporationIDs: [positive(bot.corporationID)], text: story.told(Date.now() / 60_000, [
        `${corp}'s ${values.structure} is under attack; its pilots are scrambling to defend it.`,
        `Shots fired at ${values.structure}: ${corp} calls its pilots home.`,
        `${corp} reports an assault on ${values.structure}.`,
      ]) });
    }
  } catch (_) { /* the news is a bonus */ }
  said.delete(positive(bot.characterID));
  return say(bot, "structure", values, { corpOnly: true, withLocation: true }).then(() => {
    said.delete(positive(bot.characterID));
    return say(bot, "structure-taunt", values);
  });
}

// A reinforcement timer comes out soon: form up.
function onStructureTimer(bot, details = {}) {
  said.delete(positive(bot.characterID));
  return say(bot, "structure-timer", { ...context(bot, details), structure: String(details.structure || "our structure").slice(0, 60) }, { corpOnly: true });
}

// Corp chat warning about a hostile near corp space.
function onSighting(bot, details = {}) {
  const key = `${callKey(bot, details)}:${positive(details.playerCharacterID)}:warn`;
  if (openCall(key, 5 * 60_000)) return Promise.resolve(null);
  noteCall(key, bot.characterID);
  return say(bot, "warn", context(bot, { attackerCharacterID: details.playerCharacterID, systemID: details.systemID }), { corpOnly: true });
}

// The brain went offline or came back: one bot per system with players says so.
function announceBrainState(online, bots) {
  for (const bot of bots || []) {
    try { speak(bot, online ? BRAIN_ON_NOTICE : BRAIN_OFF_NOTICE); } catch (_) { /* next system */ }
  }
}

module.exports = {
  hasSpokenIn,
  onRoomMessage,
  onStructureAttacked,
  onStructureTimer,
  CANNED,
  locationLink,
  announceBrainState,
  onAttacked,
  onIntruder,
  onKill,
  onLoss,
  onMentioned,
  onPlayerLocal,
  onPrivateMessage,
  onSighting,
  say,
  speak,
  deliverToRoom,
  chatStats,
  _testing: { canned, context, calls, shorten, withLinks, chatParts, fill, said, deps, recent, sayNow, speak, trimSalute, cries, audience, lastSalute, resetAudience() { audienceCache = null; },
    setAudience(systems = [], corporations = []) { audienceCache = { at: Date.now() + 3_600_000, systems: new Set(systems), corporations: new Set(corporations) }; } },
};
