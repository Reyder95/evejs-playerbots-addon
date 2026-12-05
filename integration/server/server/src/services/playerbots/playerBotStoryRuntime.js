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
//                 are absorbed by a bigger friendly one (pilots and money);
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
const INCURSION_MS = 3 * 24 * 60 * 60_000;
const SHOCK_MS = 2 * 24 * 60 * 60_000;
const INCURSION_CHANCE = 0.08;
const SHOCK_CHANCE = 0.1;
const BROKE_ISK = 5_000_000;
const ABSORB_MIN_MEMBERS = 3;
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
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
};

let store = null;
let dirty = false;
let saveTimer = null;
const stats = { recorded: 0, news: 0, mails: 0, bulletins: 0, incursions: 0, shocks: 0, absorbed: 0, ceosReplaced: 0, lastError: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_STORY || "1").trim() !== "0";
}

function blank() {
  return { nextID: 1, log: [], newsRoom: "", newsBotID: 0, lastNewsAt: 0, lastNewsID: 0, lastBulletinAt: 0, lastEventAt: 0, lastPoliticsAt: 0,
    incursions: [], shocks: [], coalitions: {}, bulletins: {}, wealth: {} };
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
function record({ kind = "event", text, corporationIDs = [], characterIDs = [], systemID = 0, importance = 1 } = {}) {
  const body = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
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
    deps.mail().send({ senderID: positive(sender.characterID), toCharacterIDs: players, title: `Galactic News: ${entry.text.slice(0, 80)}`, text: entry.text });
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
  if (positive(storyID) && text) headlines.set(positive(storyID), String(text).slice(0, 240));
  if (headlines.size > 200) headlines.delete(headlines.keys().next().value);
}

function publishNews(now = deps.now()) {
  const all = load();
  if (now - Number(all.lastNewsAt || 0) < NEWS_EVERY_MS) return null;
  const next = all.log.find((entry) => entry.id > positive(all.lastNewsID) && entry.importance >= 2);
  if (!next) return null;
  all.lastNewsAt = now;
  all.lastNewsID = next.id;
  save();
  const text = headlines.get(next.id) || next.text;
  postNews(text);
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
  const incursion = { corps, regionID: region, systems: systems.slice(0, 40), until: now + INCURSION_MS };
  load().incursions = [...load().incursions.filter((entry) => entry.until > now), incursion];
  stats.incursions += 1;
  record({ kind: "incursion", text: `Pirates surge into the low and null systems around ${systemName(systems[0])}: ${corps.map(corpName).join(", ")} are hunting there.`,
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
  const shock = { typeID, name, kind, until: now + SHOCK_MS };
  load().shocks = [...load().shocks.filter((entry) => entry.until > now && entry.typeID !== typeID), shock];
  stats.shocks += 1;
  record({ kind: "market", text: kind === "shortage" ? `${name} is scarce across New Eden; traders are paying over the odds.` : `A glut of ${name} is dragging prices down; haulers are holding off.`, importance: 2 });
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
  record({ kind: "politics", text: `${corpName(id)} has joined the ${key} with ${partners.map(corpName).join(", ")}.`, corporationIDs: [id, ...partners], importance: 2 });
  return key;
}

function leaveCoalition(corporationID) {
  const found = coalitionOf(corporationID);
  if (!found) return false;
  const all = load();
  all.coalitions[found.name] = found.members.filter((member) => member !== positive(corporationID));
  if (all.coalitions[found.name].length < 2) delete all.coalitions[found.name];
  save();
  record({ kind: "politics", text: `${corpName(corporationID)} has walked out of the ${found.name}.`, corporationIDs: [positive(corporationID)], importance: 2 });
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

function walletOf(corporationID) {
  try { return Number(deps.corpWallet().getCorporationWalletBalance(positive(corporationID), 1000)) || 0; } catch (_) { return 0; }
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
    .filter((row) => row.members >= ABSORB_MIN_MEMBERS && row.money > BROKE_ISK * 4)
    .sort((a, b) => b.members - a.members || b.money - a.money)[0] || null;
}

function absorb(corporationID) {
  const target = absorberFor(corporationID);
  if (!target) return null;
  const absorber = deps.corporations().getCorporationRecord(target.id) || {};
  const ceo = deps.bots().getBotByCharacterID(positive(absorber.ceoID));
  if (!ceo) return null;
  const session = deps.bots().createBotSession(ceo);
  const registry = deps.registry();
  let moved = 0;
  for (const memberID of membersOf(corporationID)) {
    const bot = deps.bots().getBotByCharacterID(memberID);
    if (!bot) continue;
    try { if (deps.bots().acceptBotCorporationInvitation(registry, session, bot, target.id).success) moved += 1; } catch (_) { /* the CEO stays */ }
  }
  const money = walletOf(corporationID);
  if (money > 0) {
    try {
      const out = deps.corpWallet().adjustCorporationWalletDivisionBalance(corporationID, 1000, -money, { description: `Absorbed by ${corpName(target.id)}`.slice(0, 100) });
      if (out && out.success !== false) deps.corpWallet().adjustCorporationWalletDivisionBalance(target.id, 1000, money, { description: `Absorbed ${corpName(corporationID)}`.slice(0, 100) });
    } catch (_) { /* the money stays */ }
  }
  stats.absorbed += 1;
  record({ kind: "absorbed", text: `${corpName(target.id)} has absorbed the failing ${corpName(corporationID)}: ${moved} pilots and its treasury change hands.`, corporationIDs: [target.id, positive(corporationID)], importance: 3 });
  return { into: target.id, moved };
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
  record({ kind: "ceo", text: `${heir.characterName} takes over ${corpName(corporationID)} from ${ceo.characterName}${reason ? ` (${reason})` : ""}.`, corporationIDs: [positive(corporationID)], characterIDs: [positive(heir.characterID), positive(ceo.characterID)], importance: 2 });
  return heir;
}

function politics() {
  const corps = new Map();
  for (const bot of roster()) if (isBotCorporation(bot.corporationID)) corps.set(positive(bot.corporationID), true);
  let absorbed = 0;
  let replaced = 0;
  for (const corporationID of [...corps.keys()].sort(() => Math.random() - 0.5).slice(0, 150)) {
    const members = membersOf(corporationID).length;
    if (absorbed < 2 && (members < ABSORB_MIN_MEMBERS || walletOf(corporationID) < BROKE_ISK)) {
      if (absorb(corporationID)) { absorbed += 1; continue; }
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

// ---------------------------------------------------------------- the beat

// From the reaction loop: cheap unless something is due.
function tick(now = deps.now()) {
  publishNews(now);
  publishBulletins(now);
  if (!enabled()) return;
  const all = load();
  if (now - Number(all.lastEventAt || 0) >= EVENT_EVERY_MS) {
    all.lastEventAt = now;
    save();
    try {
      if (Math.random() < INCURSION_CHANCE && !all.incursions.some((entry) => entry.until > now)) startIncursion(now);
      else if (Math.random() < SHOCK_CHANCE) startShock(now);
      wealthEvents();
    } catch (error) { stats.lastError = `events: ${String(error && error.message || error).slice(0, 120)}`; }
  }
  if (now - Number(all.lastPoliticsAt || 0) >= POLITICS_EVERY_MS) {
    all.lastPoliticsAt = now;
    save();
    try { politics(); } catch (error) { stats.lastError = `politics: ${String(error && error.message || error).slice(0, 120)}`; }
  }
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
  return { enabled: enabled(), ...stats, newsRoom: load().newsRoom, logSize: load().log.length };
}

module.exports = {
  NEWS_CHANNEL_NAME,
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
  _testing: { deps, stats, startIncursion, startShock, absorb, replaceCeo, joinCoalition, spreadWars, politics, wealthEvents,
    reset() { store = blank(); headlines.clear(); } },
};
