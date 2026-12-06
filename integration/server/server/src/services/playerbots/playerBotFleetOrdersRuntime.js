"use strict";

// Fleet orders in plain words: a player-led gang of bots, as if they were
// players. The fleet boss (or fleet commander) types in fleet chat and the
// bots of their own corporation or alliance in the fleet do it:
//
//   a linked fitting (saved fitting link or ship DNA)   get that ship and fit:
//        GM assistance (when on, docked) supplies it; otherwise they buy it,
//        the corporation helping as for doctrine ships
//   "undock"                       docked bots undock
//   "follow" / "on me" / "warp to me" / "form up"     follow the FC (dock
//        where the FC docks, undock with them, warp and jump after them)
//   "escort" / "guard me"          follow close and fight what comes near
//   "attack" / "engage" / "shoot my target"           the FC's latest lock
//   "primary <name>" / "kill <name>"                  that pilot or ship on
//        grid (only lawful targets: war, Crimewatch, hostiles in low/null)
//   "stop" / "hold" / "stand down"  drop attack and follow orders
//   "dock" / "dock up" / "go home"  leave the field and dock
//
// Bots of other corporations who count the FC a friend obey as well; a
// corp-mate who resents the FC obeys but its loyalty pays for it.
// Several in one line ("undock and follow") run in order. Anything else
// that reads like an order goes to the brain, which answers with the same
// actions (keywords first, the brain for the rest). Follow and escort are
// standing orders: a bot that finishes an attack or a refit falls back in.
// Orders a bot cannot take yet (a job settling) are retried for a while.

const RETRY_MS = 2 * 60_000;
const STANDING_MS = 6 * 60 * 60_000;
const ORDER_WORDS = /\b(undock|follow|on me|warp to me|form up|escort|guard|attack|engage|shoot|primary|kill|stop|hold|stand down|dock|go home|rtb|align|jump|regroup|come|fit|refit|ship up|reship|bring|x up|fleet)\b/i;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  fleets: lazy("../fleets/fleetRuntime"),
  sessions: lazy("../chat/sessionRegistry"),
  operations: lazy("./playerBotOperationRuntime"),
  fleetAttack: lazy("./playerBotFleetAttackRuntime"),
  combat: lazy("./playerBotCombatRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  spaceRuntime: lazy("../../space/runtime"),
  characters: lazy("../character/characterState"),
  gm: lazy("./playerBotGmOutfitRuntime"),
  planner: lazy("./playerBotFitPlanner"),
  fitting: lazy("../fitting/liveFittingState"),
  registry: lazy("../inventory/itemTypeRegistry"),
  fittings: lazy("../../_secondary/fitting/fittingStore"),
  brain: lazy("./playerBotBrainBridge"),
  chat: lazy("./playerBotChatRuntime"),
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
};

const standing = new Map(); // fleetID -> { mode, commanderID, until }
const retries = new Map(); // `${botID}:${type}` -> { action, commanderID, fleetID, until }
const stats = { orders: 0, actions: 0, brainOrders: 0, refused: 0, last: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function readCharacter(characterID) {
  const characters = deps.characters();
  const read = characters.peekCharacterRecord || characters.readSharedCharacterRecord || characters.getCharacterRecord;
  return (typeof read === "function" ? read(positive(characterID)) : null) || {};
}

// ------------------------------------------------------------------ parsing

// A fitting linked in chat: a saved fitting (fitting://owner/id, "fitting
// id 123") or ship DNA (fitting:587:2048;1:31117;1::).
function parseFitting(text) {
  const raw = String(text || "");
  const dna = /fitting:(\d+)((?::\d+(?:_\d+)?;\d+)+):*/i.exec(raw);
  if (dna) {
    const items = dna[2].split(":").filter(Boolean).map((part) => {
      const [type, quantity] = part.split(";");
      return { typeID: positive(String(type).split("_")[0]), quantity: positive(quantity) };
    }).filter((row) => row.typeID && row.quantity);
    if (items.length) return { dna: { shipTypeID: positive(dna[1]), items } };
  }
  const saved = /(?:fitting\s*id|fittingid|fitid)\s*[:=#]?\s*(\d+)|fitting:\/\/(?:\d+\/)?(\d+)/i.exec(raw);
  const fittingID = positive(saved && (saved[1] || saved[2]));
  return fittingID ? { fittingID } : null;
}

// Ship DNA to a fitting record (slots from each module's slot effect).
function dnaRecord(dna, name = "Fleet fit") {
  const fitting = deps.fitting();
  const registry = deps.registry();
  const next = { hi: 27, med: 19, lo: 11, rig: 92, sub: 125 };
  const limit = { hi: 34, med: 26, lo: 18, rig: 94, sub: 129 };
  const rows = [];
  for (const { typeID, quantity } of dna.items) {
    const type = registry.resolveItemByTypeID(typeID) || {};
    const category = positive(type.categoryID);
    const slot = fitting.typeHasEffectName(typeID, "hiPower") ? "hi"
      : fitting.typeHasEffectName(typeID, "medPower") ? "med"
        : fitting.typeHasEffectName(typeID, "loPower") ? "lo"
          : fitting.typeHasEffectName(typeID, "rigSlot") ? "rig"
            : fitting.typeHasEffectName(typeID, "subSystem") ? "sub" : "";
    if (slot && category === 7) {
      for (let index = 0; index < quantity && next[slot] <= limit[slot]; index += 1) rows.push([typeID, next[slot]++, 1]);
    } else if (category === 18) rows.push([typeID, 87, quantity]); // drone bay
    else if (category === 87) rows.push([typeID, 158, quantity]); // fighter bay
    else rows.push([typeID, 5, quantity]); // cargo (charges, scripts, paste)
  }
  const hull = registry.resolveItemByTypeID(dna.shipTypeID) || {};
  return { name: `${hull.name || "Ship"} (${name})`, shipTypeID: dna.shipTypeID, fitData: rows, ownerID: 0 };
}

// Plain words to actions, in the order they were said.
function parseOrder(text) {
  const raw = String(text || "");
  const words = raw.toLowerCase().replace(/<[^>]*>/g, " ");
  const actions = [];
  const fit = parseFitting(raw);
  if (fit) actions.push({ type: "fit", ...fit });
  const found = [];
  const at = (pattern) => { const match = pattern.exec(words); return match ? match.index : -1; };
  const add = (type, pattern, extra = {}) => { const index = at(pattern); if (index >= 0) found.push({ index, action: { type, ...extra } }); };
  add("undock", /\bundock\b/);
  add("follow", /\b(follow(?: me)?|on me|warp to me|form up|regroup|come to me|come here|x up)\b/);
  add("escort", /\b(escort|guard me|cover me|stay close)\b/);
  add("stop", /\b(stop|hold|stand down|cease fire|disengage|halt)\b/);
  add("dock", /\b(dock up|dock|go home|rtb|return to base)\b(?!\s*and\s*follow)/);
  const primary = /\b(?:primary|kill|attack|shoot|engage|target)\s+(?!my\b|the\b|it\b|that\b|him\b|her\b|them\b|now\b|all\b)([a-z0-9][\w .'-]{1,40})/i.exec(raw.replace(/<[^>]*>/g, " "));
  if (primary) found.push({ index: at(/\b(primary|kill|attack|shoot|engage|target)\b/), action: { type: "attack", name: primary[1].trim() } });
  else add("attack", /\b(attack|engage|shoot|open fire|fire|kill it|primary)\b/);
  // "undock and follow": the undock first; a dock that is part of "undock" is not a dock.
  for (const entry of found.sort((a, b) => a.index - b.index)) {
    if (entry.action.type === "dock" && found.some((other) => other.action.type === "undock" && other.index === entry.index - 2)) continue;
    if (!actions.some((action) => action.type === entry.action.type)) actions.push(entry.action);
  }
  return actions.filter((action) => !(action.type === "dock" && actions.some((other) => other.type === "undock")));
}

// --------------------------------------------------------------- authority

function fleetRoleOf(fleet, characterID) {
  const member = fleet && fleet.members && fleet.members.get(positive(characterID));
  return member ? positive(member.role) : 0;
}

function bossOf(fleet) {
  const fleets = deps.fleets();
  try { if (typeof fleets.getBossCharacterID === "function") return positive(fleets.getBossCharacterID(fleet)); } catch (_) { /* below */ }
  return positive(fleet && fleet.creatorCharID);
}

// The fleet and the bots that obey this player there: the player is the
// fleet boss or the fleet commander, and the bots are of their corporation
// or alliance.
function command(authorID) {
  const id = positive(authorID);
  if (!id || deps.bots().getBotByCharacterID(id)) return { error: "not a player" };
  let fleet = null;
  try { fleet = deps.fleets().getMemberFleetForCharacter(id); } catch (_) { fleet = null; }
  if (!fleet || !fleet.members || !fleet.members.has(id)) return { error: "not in a fleet" };
  if (bossOf(fleet) !== id && fleetRoleOf(fleet, id) !== 1) return { error: "only the fleet boss or fleet commander gives orders" };
  const author = readCharacter(id);
  const corporationID = positive(author.corporationID);
  const allianceID = positive(author.allianceID);
  const bots = [];
  for (const memberID of fleet.members.keys()) {
    const bot = deps.bots().getBotByCharacterID(positive(memberID));
    if (!bot || bot.status === "paused") continue;
    const record = readCharacter(memberID);
    const botCorp = positive(record.corporationID || bot.corporationID);
    const botAlliance = positive(record.allianceID);
    const own = botCorp === corporationID || Boolean(allianceID && botAlliance === allianceID);
    // Own corp and alliance obey (grudgingly if they resent the FC); a
    // friend from outside obeys too; an enemy from outside does not.
    let verdict = { allowed: own };
    try { verdict = require("./playerBotSocialRuntime").mayCommand(bot, id, { sameCorpOrAlliance: own }); } catch (_) { verdict = { allowed: own }; }
    if (verdict.allowed) bots.push(bot);
  }
  return { fleet, bots, commanderID: id, session: deps.sessions().findSessionByCharacterID(id) };
}

// ----------------------------------------------------------------- actions

function interruptible(operation) {
  return !operation || !["active", "holding"].includes(operation.status) ||
    !["fit", "upgrade", "gm-outfit", "capital", "alliance-founding"].includes(operation.kind);
}

function clearFor(bot) {
  const operations = deps.operations();
  const operation = typeof operations.peekOperation === "function" ? operations.peekOperation(bot.characterID) : operations.getOperation(bot.characterID);
  if (!operation || !["active", "holding"].includes(operation.status)) return true;
  if (operation.kind === "fleet-follow" || !interruptible(operation)) return operation.kind === "fleet-follow";
  try { operations.stopOperation(bot.characterName); } catch (_) { /* settles first */ }
  const after = typeof operations.peekOperation === "function" ? operations.peekOperation(bot.characterID) : operations.getOperation(bot.characterID);
  return !after || !["active", "holding"].includes(after.status);
}

function doFit(bot, action, ctx) {
  let record = null;
  if (action.dna) record = dnaRecord(action.dna);
  else {
    try { record = deps.fittings().findFittingByID(action.fittingID); } catch (_) { record = null; }
    if (!record) return { success: false, message: `fitting ${action.fittingID} not found` };
  }
  if (!clearFor(bot)) return { success: false, retry: true, message: "finishing a job first" };
  const character = readCharacter(bot.characterID);
  const stationID = positive(character.stationID || character.structureID);
  // GM assistance supplies the ship where the pilot is docked.
  let gmOn = false;
  try { gmOn = deps.gm().enabled() === true; } catch (_) { gmOn = false; }
  if (gmOn && stationID) {
    const planned = deps.planner().buildFitPlan(record);
    if (!planned.success) return planned;
    const plan = planned.plan;
    const rung = { name: record.name, hullTypeID: plan.shipTypeID, moduleTypeIDs: plan.moduleTypeIDs, droneTypeIDs: plan.droneTypeIDs,
      fighterTypeIDs: plan.fighterTypeIDs, fitCargoPlan: plan.cargoPlan, fitSlotPlan: plan.fitSlotPlan, cargoTypeIDs: [] };
    const role = bot.specialty === "piracy" ? "piracy" : "security";
    const result = deps.gm().outfit(bot, { role, rung, stationID });
    return Promise.resolve(result).then((value) => value || { success: false, message: "GM outfitting refused" });
  }
  return deps.operations().startSavedFitting(bot.characterName, positive(action.fittingID) || positive(record.shipTypeID), ctx.session, null,
    { record: action.dna ? record : null, corpHelp: true, fleetDutyCommanderID: ctx.commanderID });
}

function doFollow(bot, mode, ctx) {
  if (!clearFor(bot)) return { success: false, retry: true, message: "finishing a job first" };
  return deps.operations().startFleetFollow(bot.characterName, ctx.commanderID, mode, ctx.commanderID, positive(ctx.fleet.fleetID));
}

function doUndock(bot) {
  const character = readCharacter(bot.characterID);
  if (!positive(character.stationID || character.structureID)) return { success: true, message: "already in space" };
  try { return deps.space().undock(bot, { allowOverCapacityDeparture: true }) || { success: false }; } catch (error) { return { success: false, message: error.message }; }
}

function doStop(bot) {
  const operations = deps.operations();
  const operation = typeof operations.peekOperation === "function" ? operations.peekOperation(bot.characterID) : operations.getOperation(bot.characterID);
  if (!operation || !["fleet-follow", "fleet-attack", "combat"].includes(operation.kind)) return { success: true };
  try { return operations.stopOperation(bot.characterName); } catch (error) { return { success: false, message: error.message }; }
}

function doDock(bot) {
  doStop(bot);
  const character = readCharacter(bot.characterID);
  if (positive(character.stationID || character.structureID)) return { success: true, message: "already docked" };
  // A station in this system, else the pilot's home.
  let stationID = 0;
  try { stationID = positive(((require("../../space/worldData").getStationsForSystem(positive(character.solarSystemID)) || [])[0] || {}).stationID); } catch (_) { stationID = 0; }
  if (!stationID) {
    try { stationID = positive(require("./playerBotEconomyRuntime").getHubStationIDForBot(bot)); } catch (_) { stationID = 0; }
  }
  if (!stationID) return { success: false, message: "nowhere to dock" };
  return deps.operations().startRelocation(bot.characterName, stationID);
}

// The named pilot or ship on the FC's grid.
function findOnGrid(ctx, name) {
  const session = ctx.session;
  if (!session) return null;
  const scene = deps.spaceRuntime().getSceneForSession(session);
  const ship = scene && scene.getShipEntityForSession(session);
  if (!scene || !ship) return null;
  const wanted = String(name || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!wanted) return null;
  let visible = [];
  try { visible = typeof scene.getVisibleEntitiesForSession === "function" ? scene.getVisibleEntitiesForSession(session) || [] : []; } catch (_) { visible = []; }
  const label = (entity) => [entity.session && entity.session.characterName, entity.characterName, entity.itemName, entity.name]
    .filter(Boolean).map((value) => String(value).toLowerCase());
  const ships = visible.filter((entity) => entity && entity !== ship && String(entity.kind || "").toLowerCase() === "ship" && Number(entity.typeID) !== 670);
  const exact = ships.find((entity) => label(entity).some((value) => value === wanted));
  const target = exact || ships.find((entity) => label(entity).some((value) => value.startsWith(wanted) || value.includes(wanted)));
  return target ? { scene, target, targetID: positive(target.itemID), targetSystemID: positive(scene.systemID) } : null;
}

function doAttack(ctx, action) {
  if (!ctx.session) return { success: false, message: "the fleet commander is not online" };
  const dependencies = { botIDs: ctx.bots.map((bot) => positive(bot.characterID)) };
  if (action.name) {
    const captured = findOnGrid(ctx, action.name);
    if (!captured) return { success: false, message: `no ship called "${action.name}" on your grid` };
    dependencies.captured = captured;
  }
  return deps.fleetAttack().commandFleetAttack(ctx.session, "all", dependencies);
}

function run(ctx, action) {
  const results = [];
  if (action.type === "attack") return [doAttack(ctx, action)];
  if (action.type === "follow" || action.type === "escort") {
    standing.set(positive(ctx.fleet.fleetID), { mode: action.type, commanderID: ctx.commanderID, until: deps.now() + STANDING_MS });
  }
  if (action.type === "stop" || action.type === "dock") standing.delete(positive(ctx.fleet.fleetID));
  for (const bot of ctx.bots) {
    let result;
    try {
      result = action.type === "fit" ? doFit(bot, action, ctx)
        : action.type === "undock" ? doUndock(bot)
          : action.type === "follow" ? doFollow(bot, "follow", ctx)
            : action.type === "escort" ? doFollow(bot, "escort", ctx)
              : action.type === "stop" ? doStop(bot)
                : action.type === "dock" ? doDock(bot)
                  : { success: false, message: "unknown order" };
    } catch (error) { result = { success: false, message: error.message }; }
    Promise.resolve(result).then((value) => {
      if (value && value.success === false && (value.retry || action.type === "follow" || action.type === "escort" || action.type === "fit")) {
        retries.set(`${positive(bot.characterID)}:${action.type}`, { action, botID: positive(bot.characterID), commanderID: ctx.commanderID, fleetID: positive(ctx.fleet.fleetID), until: deps.now() + RETRY_MS });
      }
    }).catch(() => {});
    results.push(result);
  }
  return results;
}

function acknowledge(ctx, actions, results) {
  // Nothing taken (a misread order, no lawful target): no "copy".
  if (results.length && results.every((result) => result && typeof result.then !== "function" && result.success === false && !result.retry)) return;
  const bot = ctx.bots.find((entry) => { const record = readCharacter(entry.characterID); return positive(record.solarSystemID); }) || ctx.bots[0];
  if (!bot) return;
  const words = { fit: "Reshipping", undock: "Undocking", follow: "On you", escort: "On you, guarding", attack: "Engaging", stop: "Holding", dock: "Docking up" };
  const text = actions.map((action) => words[action.type]).filter(Boolean).join(", ") || "Copy";
  try {
    const chat = deps.chat();
    chat._testing.said.delete(positive(bot.characterID));
    chat.say(bot, "brain", { text: `${text}.` }, { room: `fleet_${positive(ctx.fleet.fleetID)}` }).catch(() => {});
  } catch (_) { /* a reply is a bonus */ }
}

// From the chat listener: a line in a fleet channel.
function onFleetMessage({ roomName, authorCharacterID, message } = {}) {
  const match = /^fleet_(\d+)$/i.exec(String(roomName || ""));
  if (!match) return null;
  const text = String(message || "").trim();
  if (!text || text.startsWith("/")) return null; // slash commands have their own handlers
  const ctx = command(authorCharacterID);
  if (ctx.error || !ctx.bots.length) { stats.refused += ctx.error ? 1 : 0; return null; }
  if (positive(ctx.fleet.fleetID) !== positive(match[1])) return null;
  const actions = parseOrder(text);
  if (actions.length) return execute(ctx, actions, text);
  // Not a known order but it reads like one: the brain interprets it.
  if (ORDER_WORDS.test(text)) {
    stats.brainOrders += 1;
    try {
      deps.brain().interpretOrder(ctx.bots[0], text).then((answer) => {
        const brainActions = (answer && Array.isArray(answer.actions) ? answer.actions : []).map(normalizeBrainAction).filter(Boolean).slice(0, 4);
        if (brainActions.length) execute(command(authorCharacterID), brainActions, text);
      }).catch(() => {});
    } catch (_) { /* no brain: no order */ }
  }
  return null;
}

function normalizeBrainAction(action) {
  const type = String(action && action.type || "").toLowerCase();
  if (!["undock", "follow", "escort", "attack", "stop", "dock"].includes(type)) return null;
  return type === "attack" && action.target ? { type, name: String(action.target).slice(0, 40) } : { type };
}

function execute(ctx, actions, text) {
  if (!ctx || ctx.error) return null;
  stats.orders += 1;
  const results = [];
  for (const action of actions) results.push(...run(ctx, action));
  stats.actions += results.length;
  stats.last = `${actions.map((action) => action.type).join("+")} from ${ctx.commanderID} to ${ctx.bots.length} bot(s): "${text.slice(0, 60)}"`;
  acknowledge(ctx, actions, results);
  try { deps.logger().info(`[PlayerBots] Fleet order ${stats.last}.`); } catch (_) { /* log only */ }
  return { actions, results };
}

// Each reaction beat: retry orders a bot could not take yet, and keep
// standing follow/escort orders (a bot back from an attack falls back in).
function tick(now = deps.now()) {
  for (const [key, entry] of retries) {
    if (now > entry.until) { retries.delete(key); continue; }
    const bot = deps.bots().getBotByCharacterID(entry.botID);
    const ctx = command(entry.commanderID);
    if (!bot || ctx.error || positive(ctx.fleet.fleetID) !== entry.fleetID || !ctx.bots.some((member) => positive(member.characterID) === entry.botID)) { retries.delete(key); continue; }
    let result;
    try {
      result = entry.action.type === "fit" ? doFit(bot, entry.action, ctx) : doFollow(bot, entry.action.type, ctx);
    } catch (_) { result = null; }
    Promise.resolve(result).then((value) => { if (value && value.success !== false) retries.delete(key); }).catch(() => {});
  }
  for (const [fleetID, order] of standing) {
    if (now > order.until) { standing.delete(fleetID); continue; }
    const ctx = command(order.commanderID);
    if (ctx.error || positive(ctx.fleet.fleetID) !== fleetID) { standing.delete(fleetID); continue; }
    const operations = deps.operations();
    for (const bot of ctx.bots) {
      const operation = typeof operations.peekOperation === "function" ? operations.peekOperation(bot.characterID) : operations.getOperation(bot.characterID);
      if (operation && ["active", "holding"].includes(operation.status)) continue;
      try { operations.startFleetFollow(bot.characterName, order.commanderID, order.mode, order.commanderID, fleetID); } catch (_) { /* next beat */ }
    }
  }
}

function status() {
  return { ...stats, standing: standing.size, retrying: retries.size };
}

module.exports = {
  onFleetMessage,
  parseOrder,
  parseFitting,
  tick,
  status,
  _testing: { deps, standing, retries, stats, dnaRecord, command, findOnGrid, normalizeBrainAction, reset() { standing.clear(); retries.clear(); } },
};
