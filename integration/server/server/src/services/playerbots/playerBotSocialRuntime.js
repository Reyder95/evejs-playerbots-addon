"use strict";

// What pilots do with and for other people (docs/living-universe.md):
//
//   from the brain's life loop (act):
//     say        a line in local where a player can hear it
//     ad         a WTS / WTB / recruitment post, only when it is backed:
//                WTS names what the pilot really sells, WTB what its
//                corporation's industry really needs, recruitment a bot
//                corporation that has room (and corp-less pilots nearby join)
//     seek       reach out to a player it knows (help, a deal, a warning):
//                in local when they share a system, else EVE mail
//     ask_help   the same, when it is in trouble
//     offer_work escort, mining or mercenary work for pay: the player agrees
//                in chat, they fleet up, and the pilot pays when the job ends
//                with the player still alongside
//     apply      a corp-less pilot asks a player for a place in their corp
//     grudge     a pilot's grudge against a player: its corporation marks
//                the player's corporation hostile (hunted in low and null,
//                as players would) and says so
//   from players' chat (onPlayerChat, local):
//     recruitment ads bring a slow trickle of pilots into the player's corp
//                (corp-less pilots in the system first, else a few unhappy
//                ones from bot corporations; never from player corps; the
//                corp's member limit applies; one ad an hour counts)
//     WTB        a trader of a bot corporation brings it to the player's
//                station and lists it there (a trade run)
//   from the brain's chat tools:
//     join_corp  a persuaded pilot joins the player's corporation
//     accept_work the player took a job the pilot offered
//   relations and commands:
//     mayCommand friends take orders and invitations even from outside their
//                corporation; enemies refuse, except a player's own
//                corp-mates, who obey in fleet but resent it (loyalty drops)

const AD_EVERY_MS = 45 * 60_000;
const SEEK_EVERY_MS = 6 * 60 * 60_000;
const RECRUIT_AD_EVERY_MS = 60 * 60_000;
const RECRUITS_PER_AD = 2;
const WORK_MS = 45 * 60_000;
const WORK_PAY_MIN = 2_000_000;
const WORK_PAY_MAX = 80_000_000;
const RECRUIT_WORDS = /\b(recruit(?:ing)?|join (?:my|our) corp|looking for (?:pilots|members|miners|pvpers)|we(?:'re| are) hiring|lf members|corp (?:is )?recruiting|x up for (?:my|our) corp)\b/i;
const WTB = /\b(?:wtb|want to buy|buying)\s+(?:(\d[\d,.]*)\s*x?\s*)?([a-z0-9][\w' -]{2,60})/i;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  life: lazy("./playerBotLifeRuntime"),
  story: lazy("./playerBotStoryRuntime"),
  chat: lazy("./playerBotChatRuntime"),
  mail: lazy("./playerBotCorpMailRuntime"),
  characters: lazy("../character/characterState"),
  corporations: lazy("../corporation/corporationState"),
  memberLimit: lazy("../corporation/corporationMemberLimit"),
  sessions: lazy("../chat/sessionRegistry"),
  operations: lazy("./playerBotOperationRuntime"),
  economy: lazy("./playerBotEconomyRuntime"),
  registry: lazy("../inventory/itemTypeRegistry"),
  worldData: lazy("../../space/worldData"),
  grievance: lazy("./playerBotGrievanceRuntime"),
  fleetUp: lazy("./playerBotFleetUpRuntime"),
  fleets: lazy("../fleets/fleetRuntime"),
  wallet: lazy("../account/walletState"),
  industry: lazy("./playerBotIndustryChainRuntime"),
  corpRegistry: () => new (require("../corporation/corpRegistryRuntime"))(),
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
};

const lastAd = new Map(); // characterID -> ms
const lastSeek = new Map(); // `${bot}:${player}` -> ms
const lastPlayerAd = new Map(); // playerID -> ms
const offers = new Map(); // `${bot}:${player}` -> { kind, pay, at }
const jobs = new Map(); // botID -> { playerID, kind, pay, startedAt }
const stats = { said: 0, ads: 0, seeks: 0, mails: 0, recruited: 0, joinedPlayers: 0, wtbRuns: 0, jobsDone: 0, jobsPaid: 0, grudges: 0, refusedOrders: 0 };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function readCharacter(characterID) {
  const characters = deps.characters();
  const read = characters.peekCharacterRecord || characters.readSharedCharacterRecord || characters.getCharacterRecord;
  return (typeof read === "function" ? read(positive(characterID)) : null) || {};
}

function isBot(characterID) {
  try { return Boolean(deps.bots().getBotByCharacterID(positive(characterID))); } catch (_) { return false; }
}

function sessionOf(characterID) {
  try { return deps.sessions().findSessionByCharacterID(positive(characterID)) || null; } catch (_) { return null; }
}

function systemOf(characterID) {
  return positive(readCharacter(characterID).solarSystemID);
}

function clean(text, max = 200) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function cooled(map, key, everyMs) {
  const now = deps.now();
  if (now - Number(map.get(key) || 0) < everyMs) return false;
  map.set(key, now);
  if (map.size > 20_000) map.delete(map.keys().next().value);
  return true;
}

function sayLocal(bot, text) {
  const line = clean(text);
  if (!line) return false;
  try {
    const chat = deps.chat();
    chat._testing.said.delete(positive(bot.characterID));
    chat.say(bot, "brain", { text: line }).catch(() => {});
    stats.said += 1;
    return true;
  } catch (_) { return false; }
}

// A player hears from a pilot: in local when they share a system, else mail.
function reach(bot, playerID, text, title = "") {
  const line = clean(text, 400);
  if (!line || !positive(playerID) || isBot(playerID)) return false;
  if (sessionOf(playerID) && systemOf(playerID) && systemOf(playerID) === systemOf(bot.characterID)) return sayLocal(bot, line);
  try {
    deps.mail().send({ senderID: positive(bot.characterID), toCharacterIDs: [positive(playerID)], title: clean(title || `From ${bot.characterName}`, 100), text: line });
    stats.mails += 1;
    return true;
  } catch (_) { return false; }
}

// --------------------------------------------------------------- ads

function corporationKind(corporationID) {
  try { return deps.life().corporationKind(corporationID); } catch (_) { return "npc"; }
}

// What the pilot can honestly advertise: { wts: [names], wtb: [names], recruit: bool }.
function adFacts(bot) {
  const facts = { wts: [], wtb: [], recruit: false };
  try {
    const orders = deps.economy().listOpenOrdersForOwner(positive(bot.characterID)) || [];
    for (const order of orders.filter((entry) => !entry.bid).slice(0, 4)) {
      const type = deps.registry().resolveItemByTypeID(positive(order.type_id || order.typeID)) || {};
      if (type.name) facts.wts.push(String(type.name));
    }
  } catch (_) { /* no orders */ }
  const corporationID = positive(readCharacter(bot.characterID).corporationID);
  try {
    const view = deps.industry().brainView ? deps.industry().brainView(corporationID) : null;
    for (const need of (view && view.needs) || []) if (need && need.name) facts.wtb.push(String(need.name));
  } catch (_) { /* no industry */ }
  if (corporationKind(corporationID) === "bot") {
    try {
      const corp = deps.corporations().getCorporationRecord(corporationID) || {};
      const limit = deps.memberLimit().effectiveCorporationMemberLimit(corp);
      facts.recruit = deps.memberLimit().hasRoomForAnotherMember(limit, Number(corp.memberCount) || 0);
    } catch (_) { facts.recruit = false; }
  }
  return facts;
}

function postAd(bot, intent) {
  if (!cooled(lastAd, positive(bot.characterID), AD_EVERY_MS)) return { success: false, message: "Advertised recently." };
  const facts = adFacts(bot);
  const kind = String(intent.ad || intent.adKind || "").toLowerCase();
  if (kind === "wts" && !facts.wts.length) return { success: false, message: "Nothing to sell." };
  if (kind === "wtb" && !facts.wtb.length) return { success: false, message: "Nothing needed." };
  if (kind === "recruit" && !facts.recruit) return { success: false, message: "No room to recruit." };
  const fallback = kind === "wts" ? `WTS ${facts.wts.slice(0, 3).join(", ")}, check my orders.` : kind === "wtb" ? `WTB ${facts.wtb.slice(0, 3).join(", ")}, convo me.`
    : `${corpName(bot.corporationID)} is recruiting. Convo me.`;
  sayLocal(bot, clean(intent.text) || fallback);
  stats.ads += 1;
  if (kind === "recruit") recruitNearby(bot);
  return { success: true };
}

function corpName(corporationID) {
  try { return String((deps.corporations().getCorporationRecord(positive(corporationID)) || {}).corporationName || "my corporation"); } catch (_) { return "my corporation"; }
}

// Corp-less pilots in the system join the recruiting bot corporation.
function recruitNearby(bot) {
  const corporationID = positive(readCharacter(bot.characterID).corporationID);
  if (corporationKind(corporationID) !== "bot") return 0;
  const corp = deps.corporations().getCorporationRecord(corporationID) || {};
  const ceo = deps.bots().getBotByCharacterID(positive(corp.ceoID));
  if (!ceo) return 0;
  const systemID = systemOf(bot.characterID);
  const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
  const candidates = roster.filter((other) => corporationKind(readCharacter(other.characterID).corporationID) === "npc" && systemOf(other.characterID) === systemID)
    .slice(0, RECRUITS_PER_AD);
  let joined = 0;
  const registry = deps.corpRegistry();
  const session = deps.bots().createBotSession(ceo);
  for (const other of candidates) {
    try { if (deps.bots().acceptBotCorporationInvitation(registry, session, other, corporationID).success) joined += 1; } catch (_) { /* next */ }
  }
  if (joined) {
    stats.recruited += joined;
    deps.story().record({ kind: "recruit", text: `${corpName(corporationID)} took on ${joined} new pilot${joined === 1 ? "" : "s"} in ${systemOf(bot.characterID)}.`, corporationIDs: [corporationID], importance: 1 });
  }
  return joined;
}

// ------------------------------------------------------------ life intents

async function act(bot, intent = {}) {
  const kind = String(intent.kind || "");
  const playerID = positive(intent.playerID);
  if (kind === "say") return { success: sayLocal(bot, intent.text) };
  if (kind === "ad") return postAd(bot, intent);
  if (kind === "seek" || kind === "ask_help") {
    if (!playerID || !cooled(lastSeek, `${positive(bot.characterID)}:${playerID}`, kind === "ask_help" ? SEEK_EVERY_MS / 6 : SEEK_EVERY_MS)) return { success: false };
    stats.seeks += 1;
    return { success: reach(bot, playerID, intent.text, kind === "ask_help" ? `${bot.characterName} needs help` : "") };
  }
  if (kind === "offer_work") return offerWork(bot, playerID, intent);
  if (kind === "apply") {
    if (!playerID || corporationKind(readCharacter(bot.characterID).corporationID) !== "npc") return { success: false };
    if (!cooled(lastSeek, `${positive(bot.characterID)}:${playerID}`, SEEK_EVERY_MS)) return { success: false };
    offers.set(`${positive(bot.characterID)}:${playerID}`, { kind: "apply", at: deps.now() });
    return { success: reach(bot, playerID, intent.text || "Got room in your corp for one more pilot?", `${bot.characterName} would like to join`) };
  }
  if (kind === "grudge") return grudge(bot, playerID, intent.text);
  return { success: false, message: "Unknown intent." };
}

// --------------------------------------------------------------- work

function offerWork(bot, playerID, intent) {
  if (!playerID || isBot(playerID)) return { success: false };
  if (deps.life().regard(bot, playerID) < 0) return { success: false, message: "Not someone it would hire." };
  const workKind = ["escort", "mining", "mercenary"].includes(String(intent.work)) ? String(intent.work) : "escort";
  let balance = 0;
  try { balance = Number(deps.wallet().getCharacterWallet(positive(bot.characterID))?.balance) || 0; } catch (_) { balance = 0; }
  const pay = Math.round(Math.max(WORK_PAY_MIN, Math.min(WORK_PAY_MAX, Number(intent.pay) || balance * 0.03)) / 100_000) * 100_000;
  if (balance < pay * 1.5) return { success: false, message: "Cannot afford to hire." };
  if (!cooled(lastSeek, `${positive(bot.characterID)}:${playerID}:work`, SEEK_EVERY_MS)) return { success: false };
  offers.set(`${positive(bot.characterID)}:${playerID}`, { kind: workKind, pay, at: deps.now() });
  const millions = Math.round(pay / 1e6);
  return { success: reach(bot, playerID, intent.text || `Need ${workKind === "mining" ? "a hand on a mining op" : workKind === "escort" ? "an escort" : "a gun"} for a while. ${millions}M ISK. Interested?`, `${bot.characterName} is hiring`) };
}

// The player said yes in chat (the brain's accept_work tool).
function acceptWork(bot, playerID) {
  const key = `${positive(bot.characterID)}:${positive(playerID)}`;
  const offer = offers.get(key);
  if (!offer || offer.kind === "apply" || deps.now() - offer.at > 6 * 60 * 60_000) return { success: false, message: "No open offer." };
  offers.delete(key);
  try { deps.fleetUp().fleetUp(bot, positive(playerID)); } catch (_) { /* they can fleet by hand */ }
  jobs.set(positive(bot.characterID), { playerID: positive(playerID), kind: offer.kind, pay: offer.pay, startedAt: deps.now() });
  return { success: true, message: `Hired for ${Math.round(offer.pay / 1e6)}M.` };
}

function sameFleet(botID, playerID) {
  try {
    const fleet = deps.fleets().getMemberFleetForCharacter(positive(botID));
    return Boolean(fleet && fleet.members && fleet.members.has(positive(playerID)));
  } catch (_) { return false; }
}

// From the reaction loop: jobs that ran their time are paid if the player
// stayed with the pilot (same fleet); a no-show is remembered.
function tickJobs(now = deps.now()) {
  for (const [botID, job] of jobs) {
    if (now - job.startedAt < WORK_MS) continue;
    jobs.delete(botID);
    const bot = deps.bots().getBotByCharacterID(botID);
    if (!bot) continue;
    stats.jobsDone += 1;
    if (!sameFleet(botID, job.playerID)) {
      deps.life().relate(botID, job.playerID, -0.25, true);
      reach(bot, job.playerID, "You never showed. Remember that.", "About that job");
      continue;
    }
    try {
      const paid = deps.wallet().adjustCharacterBalance(botID, -job.pay, { description: `${job.kind} work`.slice(0, 60) });
      if (paid && paid.success === false) continue;
      deps.wallet().adjustCharacterBalance(job.playerID, job.pay, { description: `${job.kind} work for ${bot.characterName}`.slice(0, 60) });
      stats.jobsPaid += 1;
      deps.life().relate(botID, job.playerID, 0.25, true);
      reach(bot, job.playerID, `Good work. ${Math.round(job.pay / 1e6)}M sent.`, "Payment");
      deps.story().record({ kind: "work", text: `${bot.characterName} paid a pilot ${Math.round(job.pay / 1e6)}M ISK for ${job.kind} work.`, characterIDs: [botID, job.playerID], importance: 1 });
    } catch (_) { /* paid next time */ }
  }
}

// ---------------------------------------------------------------- grudges

function grudge(bot, playerID, text) {
  if (!playerID || isBot(playerID) || deps.life().regard(bot, playerID) > -0.5) return { success: false };
  const player = readCharacter(playerID);
  const corporationID = positive(readCharacter(bot.characterID).corporationID);
  if (corporationKind(corporationID) !== "bot" || !positive(player.corporationID)) return { success: false };
  let marked = false;
  try { marked = deps.grievance().markHostile ? deps.grievance().markHostile(corporationID, positive(player.corporationID), `${bot.characterName}'s grudge`) : false; } catch (_) { marked = false; }
  stats.grudges += 1;
  if (text) reach(bot, playerID, text, "You and me");
  if (marked) deps.story().record({ kind: "grudge", text: `${corpName(corporationID)} has marked ${String(player.characterName || "a pilot")}'s corporation as hostile.`, corporationIDs: [corporationID], characterIDs: [positive(playerID)], importance: 2 });
  return { success: true, marked };
}

// ---------------------------------------------------------- player chat

// A player's line in local (from the brain bridge).
function onPlayerChat({ authorCharacterID, message, systemID } = {}) {
  const playerID = positive(authorCharacterID);
  const text = String(message || "");
  if (!playerID || isBot(playerID) || !text) return null;
  if (RECRUIT_WORDS.test(text)) return playerRecruits(playerID, positive(systemID));
  const wtb = WTB.exec(text);
  if (wtb) return playerWants(playerID, wtb[2], Number(String(wtb[1] || "1").replace(/[,]/g, "")) || 1, positive(systemID));
  return null;
}

// A player's recruitment ad: a slow trickle of pilots who like the sound of it.
function playerRecruits(playerID, systemID) {
  if (!cooled(lastPlayerAd, `recruit:${playerID}`, RECRUIT_AD_EVERY_MS)) return null;
  const player = readCharacter(playerID);
  const corporationID = positive(player.corporationID);
  if (!corporationID || corporationKind(corporationID) !== "player") return null;
  const session = sessionOf(playerID);
  if (!session) return null;
  const registry = deps.corpRegistry();
  try { if (!registry.canManageRecruitment(corporationID, session)) return null; } catch (_) { return null; }
  const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
  const here = roster.filter((bot) => systemOf(bot.characterID) === systemID);
  const life = deps.life();
  // Corp-less pilots first, then unhappy pilots of bot corporations.
  const pool = [
    ...here.filter((bot) => corporationKind(readCharacter(bot.characterID).corporationID) === "npc"),
    ...here.filter((bot) => corporationKind(readCharacter(bot.characterID).corporationID) === "bot" && life.loyalty(bot) < 0.4),
  ];
  let joined = 0;
  for (const bot of pool) {
    if (joined >= RECRUITS_PER_AD) break;
    const regard = life.regard(bot, playerID);
    if (regard <= -0.3) continue;
    const t = life.traits(bot.characterID);
    const chance = 0.25 + regard * 0.4 + t.social * 0.2 - life.loyalty(bot) * 0.3;
    if (Math.random() > chance) continue;
    try {
      if (deps.bots().acceptBotCorporationInvitation(registry, session, bot, corporationID).success) {
        joined += 1;
        life.relate(bot.characterID, playerID, 0.2);
        sayLocal(bot, "I'm in. Send me the details.");
      }
    } catch (_) { /* next */ }
  }
  if (joined) {
    stats.joinedPlayers += joined;
    deps.story().record({ kind: "recruit", text: `${joined} pilot${joined === 1 ? "" : "s"} answered ${String(player.characterName || "a player")}'s call and joined ${corpName(corporationID)}.`,
      corporationIDs: [corporationID], characterIDs: [playerID], importance: 1 });
  }
  return { joined };
}

// A player's WTB: a trader of a bot corporation brings it and lists it at
// the player's station.
function playerWants(playerID, itemText, quantity, systemID) {
  if (!cooled(lastPlayerAd, `wtb:${playerID}`, 15 * 60_000)) return null;
  let type = null;
  try {
    const found = deps.registry().resolveItemByName(String(itemText).replace(/\b(pls|please|asap|convo me|in \w+)\b.*$/i, "").trim());
    type = found && found.success ? found.match : null;
  } catch (_) { type = null; }
  if (!type || !positive(type.typeID)) return null;
  const character = readCharacter(playerID);
  const stationID = positive(character.stationID) ||
    positive(((deps.worldData().getStationsForSystem(systemID) || [])[0] || {}).stationID);
  if (!stationID) return null;
  let offers = [];
  try { offers = (deps.economy().listSellOffers(positive(type.typeID)) || []).filter((offer) => Number(offer.quantity) > 0 && Number(offer.price) > 0 && positive(offer.stationID) !== stationID); } catch (_) { offers = []; }
  const source = offers.sort((a, b) => Number(a.price) - Number(b.price))[0];
  if (!source) return null;
  const units = Math.max(1, Math.min(Number(source.quantity), Math.round(quantity)));
  const cost = units * Number(source.price);
  const roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots();
  const operations = deps.operations();
  const trader = roster.find((bot) => bot.specialty === "trade" && systemOf(bot.characterID) === systemID &&
    !(operations.peekOperation && ["active", "holding"].includes((operations.peekOperation(bot.characterID) || {}).status)) &&
    (() => { try { return Number(deps.wallet().getCharacterWallet(positive(bot.characterID))?.balance) > cost * 1.2; } catch (_) { return false; } })());
  if (!trader) return null;
  let started = null;
  try {
    started = operations.startTradeRun(trader.characterName, { sourceStationID: positive(source.stationID), hubStationID: stationID, maxSpend: Math.ceil(cost * 1.1),
      items: [{ typeID: positive(type.typeID), quantity: units, referencePrice: Number(source.price) }] });
  } catch (_) { started = null; }
  if (!started || started.success === false) return null;
  stats.wtbRuns += 1;
  sayLocal(trader, `I can bring ${units} ${type.name} to your station. Watch the market there.`);
  deps.life().relate(trader.characterID, playerID, 0.05);
  return { trader: positive(trader.characterID), typeID: positive(type.typeID), units };
}

// ------------------------------------------------------------ chat tools

// A persuaded pilot joins the player's corporation (the brain's join_corp
// tool). Never out of a player's corporation; the player must be able to
// recruit; the corporation's member limit applies.
function joinPlayerCorp(bot, playerID) {
  const player = readCharacter(playerID);
  const target = positive(player.corporationID);
  const own = positive(readCharacter(bot.characterID).corporationID);
  if (!target || target === own || corporationKind(target) !== "player") return { success: false, message: "Not a player corporation." };
  if (corporationKind(own) === "player") return { success: false, message: "Pilots are never taken from a player's corporation." };
  const session = sessionOf(playerID);
  if (!session) return { success: false, message: "The player is offline." };
  const registry = deps.corpRegistry();
  try { if (!registry.canManageRecruitment(target, session)) return { success: false, message: "The player cannot recruit for their corporation." }; } catch (_) { return { success: false }; }
  let result = null;
  try { result = deps.bots().acceptBotCorporationInvitation(registry, session, bot, target); } catch (error) { result = { success: false, message: String(error && error.message || error) }; }
  if (result && result.success) {
    deps.life().relate(bot.characterID, playerID, 0.3, true);
    stats.joinedPlayers += 1;
    deps.story().record({ kind: "recruit", text: `${bot.characterName} left ${corpName(own)} for ${corpName(target)}, won over by ${String(player.characterName || "a player")}.`,
      corporationIDs: [own, target], characterIDs: [positive(bot.characterID), positive(playerID)], importance: 2 });
  }
  return result || { success: false };
}

// ------------------------------------------------------------ commands

// May this player give this pilot orders or bring it into a fleet?
// { allowed, grudging }: friends yes, even from outside the corporation;
// enemies no, unless they are the pilot's own corp-mates (then it obeys,
// grudgingly, and its loyalty pays for it).
function mayCommand(bot, playerID, { sameCorpOrAlliance = false } = {}) {
  const life = deps.life();
  const regard = life.regard(bot, playerID);
  if (sameCorpOrAlliance) {
    if (regard <= -0.5) {
      life.shift(bot.characterID, { loyalty: -0.01 }, "ordered about by someone it resents");
      return { allowed: true, grudging: true };
    }
    return { allowed: true, grudging: false };
  }
  if (regard <= -0.5) { stats.refusedOrders += 1; return { allowed: false, grudging: false }; }
  return { allowed: regard >= 0.5, grudging: false };
}

function status() {
  return { ...stats, openOffers: offers.size, runningJobs: jobs.size };
}

module.exports = {
  act,
  acceptWork,
  adFacts,
  joinPlayerCorp,
  mayCommand,
  onPlayerChat,
  recruitNearby,
  status,
  tickJobs,
  RECRUIT_WORDS,
  WTB,
  _testing: { deps, stats, offers, jobs, lastAd, lastSeek, lastPlayerAd, reset() { lastAd.clear(); lastSeek.clear(); lastPlayerAd.clear(); offers.clear(); jobs.clear(); } },
};
