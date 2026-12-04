"use strict";

// The HQ steward: one pilot of each bot corporation lives at its
// headquarters and
//   - takes control of the HQ structure's guns (the game's own Take Control)
//     when hostiles come onto its grid, fights them through the shared combat
//     step, and lets go two minutes after the grid is clear;
//   - keeps the corporation's hangars at the HQ tidy: stacks of the same
//     item in a division are merged, at most every 30 minutes;
//   - is the corporation's propagandist: every 45 minutes, and after its
//     kills, losses, wars and new structures, it broadcasts a line of
//     pro-corporation propaganda in corp chat, and in local when a player is
//     there to read it (the brain writes it in the corporation's voice).
// The steward also makes rounds: every ROUND_EVERY_MS it flies to each of
// the corporation's other structures in turn (refineries, engineering
// complexes, citadels), docks, sees to the structure's fit and services
// there, queues the refinery's moon pull, and after STOP_MS moves on, then
// goes home. It talks as usual on the way.
// A corporation without a structure HQ (an NPC station) gets no gun control
// until it anchors one; the steward still keeps its hangars and talks. The
// steward is chosen among the corporation's industry and trade pilots (never
// a corporation's only pilot in a job) and stays docked at the HQ; the
// director gives it no other work. Player corporations get no steward.
// EVEJS_PLAYER_BOTS_HQ_STEWARD=0 turns it off.

const PASS_MS = 60_000;
const CHOOSE_MS = 10 * 60_000;
const TIDY_MS = 30 * 60_000;
const PROPAGANDA_MS = 45 * 60_000;
const EVENT_GAP_MS = 5 * 60_000;
const RELEASE_AFTER_MS = 2 * 60_000;
const MAX_TIDY_MERGES = 40;
const MAX_STEWARDS_PER_PASS = 50;
const ROUND_EVERY_MS = 6 * 60 * 60_000;
const STOP_MS = 10 * 60_000;
const MAX_STOPS = 6;
const MAX_TRIES = 4;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  characters: lazy("../character/characterState"),
  operations: lazy("./playerBotOperationRuntime"),
  depot: lazy("./playerBotCorpDepositRuntime"),
  orders: lazy("./playerBotCorpOrdersRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  step: lazy("./playerBotCombatStepRuntime"),
  chat: lazy("./playerBotChatRuntime"),
  policy: lazy("./playerBotCombatPolicy"),
  grievance: lazy("./playerBotGrievanceRuntime"),
  control: lazy("../structure/structureControlState"),
  itemStore: lazy("../inventory/itemStore"),
  hangars: lazy("./playerBotCorpHangarRuntime"),
  corporations: lazy("../corporation/corporationState"),
  logger: lazy("../../utils/logger"),
  structures: lazy("../structure/structureState"),
};

const stewards = new Map(); // corporationID -> characterID
const notes = new Map(); // corporationID -> { tidiedAt, spokeAt, nextSpeakAt, eventAt, controlling, clearSince, events: [] }
let chosenAt = 0;
let timer = null;
const stats = { passes: 0, controlTaken: 0, controlReleased: 0, merges: 0, broadcasts: 0, rounds: 0, visits: 0, lastError: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_HQ_STEWARD || "1").trim() !== "0";
}

function noteFor(corporationID) {
  const id = positive(corporationID);
  if (!notes.has(id)) notes.set(id, { tidiedAt: 0, spokeAt: 0, nextSpeakAt: Date.now() + (id % 30) * 60_000, eventAt: 0, controlling: false, clearSince: 0, events: [] });
  return notes.get(id);
}

function roster() {
  const runtime = deps.bots();
  return typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
}

// One steward per bot corporation, among its industry and trade pilots.
function choose(now = Date.now()) {
  if (now - chosenAt < CHOOSE_MS && stewards.size) return;
  chosenAt = now;
  const byCorp = new Map();
  for (const bot of roster()) {
    const corp = positive(bot.corporationID);
    if (!corp || bot.status === "paused" && !bot.hqSteward) continue;
    if (!byCorp.has(corp)) byCorp.set(corp, []);
    byCorp.get(corp).push(bot);
  }
  for (const [corp, members] of byCorp) {
    let managed = "";
    try { managed = deps.orders().managedSpecialty(corp); } catch (_) { managed = ""; }
    if (!managed || members.length < 5) { stewards.delete(corp); continue; }
    const current = stewards.get(corp);
    if (current && members.some((bot) => positive(bot.characterID) === current)) continue;
    const counts = {};
    for (const bot of members) counts[bot.specialty] = (counts[bot.specialty] || 0) + 1;
    const pick = members
      .filter((bot) => ["industry", "trade"].includes(bot.specialty) && (counts[bot.specialty] || 0) > 1 && !bot.founder)
      .sort((a, b) => positive(a.characterID) - positive(b.characterID))[0];
    if (pick) stewards.set(corp, positive(pick.characterID));
  }
}

function isSteward(characterID) {
  const id = positive(characterID);
  for (const value of stewards.values()) if (value === id) return true;
  return false;
}

function stewardOf(corporationID) {
  return stewards.get(positive(corporationID)) || 0;
}

// --------------------------------------------------------------- at the HQ

function hostilesNear(bot, attached, structureEntity) {
  const out = [];
  const scene = attached && attached.scene;
  if (!scene || !structureEntity) return out;
  const corp = positive(bot.corporationID);
  const ships = scene.dynamicEntities instanceof Map ? scene.dynamicEntities.values() : [];
  for (const ship of ships) {
    if (!ship || String(ship.kind || "").toLowerCase() !== "ship") continue;
    const a = ship.position || {};
    const b = structureEntity.position || {};
    const distance = Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
    if (distance > 250_000) continue;
    let hostile = false;
    try { hostile = deps.policy().isPirateNpc(ship); } catch (_) { hostile = false; }
    const session = ship.session;
    if (!hostile && session) {
      const other = positive(session.corporationID || session.corpid);
      if (other && other !== corp) {
        try {
          const grievance = deps.grievance();
          hostile = grievance.atWar(corp, other) || grievance.isHostileCorporation(corp, other) ||
            grievance.isHostileCharacter(corp, positive(session.characterID || session.charid));
        } catch (_) { hostile = false; }
      }
    }
    if (hostile) out.push({ ship, distance });
  }
  return out.sort((left, right) => left.distance - right.distance).map((entry) => entry.ship);
}

function defend(bot, depot, note, now) {
  if (!depot || depot.kind !== "structure") return false;
  const session = deps.space().getActorSession(bot);
  if (!session || positive(session.structureid || session.structureID) !== positive(depot.stationID)) return false;
  let attached = null;
  try { attached = deps.space().getActorSpace(bot); } catch (_) { attached = null; }
  const scene = attached && attached.scene;
  const structureEntity = scene && typeof scene.getEntityByID === "function" ? scene.getEntityByID(positive(depot.stationID)) : null;
  const hostiles = hostilesNear(bot, attached, structureEntity);
  if (hostiles.length) {
    note.clearSince = 0;
    if (!note.controlling) {
      const taken = deps.control().assumeStructureControl(session, positive(depot.stationID), { solarSystemID: positive(depot.systemID) });
      if (!taken || !taken.success) return false;
      note.controlling = true;
      stats.controlTaken += 1;
      log(`${bot.characterName} took control of the HQ ${depot.name || depot.stationID} to fight ${hostiles.length} hostile(s).`);
      onCorpEvent(bot.corporationID, `${bot.characterName} is on the HQ's guns against ${hostiles.length} hostile(s)`);
    }
    try { deps.step().step(bot, positive(hostiles[0].itemID), { force: true }); } catch (_) { /* the next pass */ }
    return true;
  }
  if (note.controlling) {
    note.clearSince ||= now;
    if (now - note.clearSince >= RELEASE_AFTER_MS) {
      try { deps.control().relinquishStructureControl(session, { reason: "playerbot-hq-clear" }); } catch (_) { /* released on undock */ }
      note.controlling = false;
      note.clearSince = 0;
      stats.controlReleased += 1;
    }
  }
  return false;
}

// Merge stacks of the same item in each corporation hangar division at the HQ.
function tidy(bot, depot, note, now) {
  if (now - note.tidiedAt < TIDY_MS) return 0;
  note.tidiedAt = now;
  const corp = positive(bot.corporationID);
  const store = deps.itemStore();
  let office = null;
  try {
    const runtime = require("../corporation/corporationRuntimeState");
    const offices = runtime.getCorporationOffices(corp) || [];
    office = (Array.isArray(offices) ? offices : Object.values(offices)).find((entry) => entry && positive(entry.stationID) === positive(depot.stationID)) || null;
  } catch (_) { office = null; }
  const locationID = office ? positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID) : 0;
  if (!locationID) return 0;
  let merged = 0;
  for (let flag = 115; flag <= 121 && merged < MAX_TIDY_MERGES; flag += 1) {
    let items = [];
    try { items = store.listContainerItems(corp, locationID, flag) || []; } catch (_) { items = []; }
    const firstByType = new Map();
    for (const item of items) {
      if (!item || item.singleton === true || Number(item.singleton) === 1) continue;
      const typeID = positive(item.typeID);
      const first = firstByType.get(typeID);
      if (!first) { firstByType.set(typeID, item); continue; }
      if (merged >= MAX_TIDY_MERGES) break;
      try {
        const result = store.mergeItemStacks(positive(item.itemID), positive(first.itemID));
        if (result && result.success) merged += 1;
      } catch (_) { /* left as it is */ }
    }
  }
  stats.merges += merged;
  return merged;
}

// ------------------------------------------------------------- propaganda

function onCorpEvent(corporationID, text) {
  const id = positive(corporationID);
  if (!id || !stewards.has(id)) return false;
  const note = noteFor(id);
  note.events.push(String(text || "").slice(0, 160));
  if (note.events.length > 5) note.events.shift();
  // An event moves the next broadcast up (but not more often than every 5 minutes).
  note.nextSpeakAt = Math.min(note.nextSpeakAt, Math.max(Date.now(), note.spokeAt + EVENT_GAP_MS));
  return true;
}

function propaganda(bot, note, now) {
  if (now < note.nextSpeakAt) return false;
  note.spokeAt = now;
  note.nextSpeakAt = now + PROPAGANDA_MS + (positive(bot.characterID) % 10) * 60_000;
  let orders = [];
  try { orders = deps.orders().getOrders(bot.corporationID).map((order) => order.text); } catch (_) { orders = []; }
  let corpName = "";
  try { corpName = String((deps.corporations().getCorporationRecord(positive(bot.corporationID)) || {}).corporationName || ""); } catch (_) { corpName = ""; }
  const events = note.events.splice(0);
  const chat = deps.chat();
  try { chat._testing.said.delete(positive(bot.characterID)); } catch (_) { /* rate limit stays */ }
  const values = { ...chat._testing.context(bot, {}), corpName: corpName || "the corporation", orders: orders.join("; "), events: events.join("; ") };
  chat.say(bot, "propaganda", values, { corp: true }).then((text) => { if (text) stats.broadcasts += 1; }).catch(() => {});
  return true;
}

// ------------------------------------------------------------------- pass

// The corporation's other structures a pilot can dock at, nearest IDs first.
function otherStructures(corporationID, homeID) {
  try {
    const structureState = deps.structures();
    const rows = typeof structureState.peekStructures === "function" ? structureState.peekStructures() : structureState.listStructures({ includeDestroyed: false, refresh: false });
    return rows.filter((row) => row && !row.destroyedAt && !row.unanchoring && positive(row.ownerCorpID || row.ownerID) === positive(corporationID) &&
      positive(row.structureID) !== positive(homeID) && (typeof structureState.isDockingServiceOnline !== "function" || structureState.isDockingServiceOnline(row)))
      .map((row) => positive(row.structureID)).filter(Boolean).slice(0, MAX_STOPS);
  } catch (_) { return []; }
}

// The steward's rounds. Returns true while it is away from the HQ on them.
function rounds(bot, depot, note, docked, now) {
  const characterID = positive(bot.characterID);
  const corporationID = positive(bot.corporationID);
  if (!note.round) {
    if (!depot || docked !== positive(depot.stationID) || now - Number(note.lastRoundAt || 0) < ROUND_EVERY_MS) return false;
    note.lastRoundAt = now;
    const stops = otherStructures(corporationID, depot.stationID);
    if (!stops.length) return false;
    note.round = { stops, index: 0, arrivedAt: 0, tries: 0 };
    stats.rounds += 1;
    log(`HQ steward ${bot.characterName} is starting its rounds of ${stops.length} structure(s).`);
  }
  const round = note.round;
  const target = positive(round.stops[round.index]);
  if (!target) { note.round = null; return false; }
  if (docked === target) {
    if (!round.arrivedAt) { round.arrivedAt = now; stats.visits += 1; }
    const stop = { kind: "structure", stationID: target };
    try { require("./playerBotStructureFitRuntime").pass(bot, stop, now); } catch (_) { /* next pass */ }
    try { require("./playerBotMoonMiningRuntime").tend(target, now); } catch (_) { /* next pass */ }
    if (now - round.arrivedAt >= STOP_MS) { round.index += 1; round.arrivedAt = 0; round.tries = 0; if (round.index >= round.stops.length) note.round = null; }
    return Boolean(note.round);
  }
  const job = deps.operations().getOperation(characterID);
  if (job && ["active", "holding", "review"].includes(job.status)) return true; // on its way
  round.tries += 1;
  if (round.tries > MAX_TRIES) { round.index += 1; round.tries = 0; round.arrivedAt = 0; if (round.index >= round.stops.length) note.round = null; return Boolean(note.round); }
  try { deps.operations().startRelocation(bot.characterName, target); } catch (_) { /* tried again next pass */ }
  return true;
}

function log(line) {
  try { deps.logger().info(`[PlayerBots] ${line}`); } catch (_) { /* logging is a bonus */ }
}

function pass(now = Date.now()) {
  stats.passes += 1;
  if (!enabled()) return { skipped: true };
  choose(now);
  let handled = 0;
  for (const [corporationID, characterID] of stewards) {
    if (handled >= MAX_STEWARDS_PER_PASS) break;
    const bot = deps.bots().getBotByCharacterID(characterID);
    if (!bot) { stewards.delete(corporationID); continue; }
    handled += 1;
    const note = noteFor(corporationID);
    try {
      let depot = null;
      try { depot = deps.depot().resolveDepot(corporationID); } catch (_) { depot = null; }
      const character = deps.characters().getCharacterRecord(characterID) || {};
      const docked = positive(character.stationID || character.structureID);
      let away = false;
      try { away = rounds(bot, depot, note, docked, now); } catch (_) { note.round = null; away = false; }
      if (away) {
        // On its rounds: the structure it is docked at is seen to in rounds().
      } else if (depot && docked !== positive(depot.stationID)) {
        // Go home to the HQ when nothing else holds the pilot.
        const job = deps.operations().getOperation(characterID);
        if (!job || !["active", "holding", "review"].includes(job.status)) {
          try { deps.operations().startRelocation(bot.characterName, positive(depot.stationID)); } catch (_) { /* tried again next pass */ }
        }
      } else if (depot) {
        const fighting = defend(bot, depot, note, now);
        tidy(bot, depot, note, now);
        // The structure's own fit: weapons, defences, ammunition and services.
        if (!fighting) { try { require("./playerBotStructureFitRuntime").pass(bot, depot, now); } catch (_) { /* next pass */ } }
      }
      propaganda(bot, note, now);
    } catch (error) {
      stats.lastError = String(error && error.message || error).slice(0, 200);
    }
  }
  return { stewards: stewards.size, handled };
}

function start() {
  if (timer || !enabled()) return;
  timer = setInterval(() => { if (require("./playerBotOverrideRuntime").isOn()) return; try { pass(); } catch (error) { stats.lastError = String(error.message || error).slice(0, 200); } }, PASS_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

function status() {
  return { enabled: enabled(), stewards: stewards.size, ...stats };
}

module.exports = {
  isSteward, onCorpEvent, pass, start, status, stewardOf, stop,
  _testing: { deps, stewards, notes, stats, choose, hostilesNear, propaganda, tidy, noteFor, reset() { stewards.clear(); notes.clear(); chosenAt = 0; } },
};
