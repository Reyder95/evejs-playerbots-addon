"use strict";

// Job first, then the ship: the job a combat pilot takes decides the hull
// size it flies, not the biggest hull it can afford.
//
//   gate camp           frigate or destroyer (tackle)
//   belt piracy         frigate to cruiser
//   war / null roams    cruiser
//   ratting, anomalies  the best it can fly and afford (no cap)
//
// When a job starts docked, the pilot boards a fitted hull of the right size
// from its hangar there if its current ship is the wrong size. Pilots keep
// their old ships (upgrades never sell them), so over time each has a few. A
// pilot whose recent jobs want a size it does not own buys one (the doctrine
// fit of that size) instead of climbing a tier; a pilot whose jobs are
// capped never climbs past the cap.
//
// EVEJS_PLAYER_BOTS_JOB_HULLS=0 turns this off (pilots climb as before).

const SIZE_BY_MODE = Object.freeze({
  "gate-camp": [1, 2],
  piracy: [1, 3],
  war: [3, 3],
  "nullsec-conflict": [3, 3],
});
const MEMORY_MS = 6 * 3_600_000;
const recent = new Map(); // characterID -> { mode, at }

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  registry: lazy("../inventory/itemTypeRegistry"),
  itemStore: lazy("../inventory/itemStore"),
  characters: lazy("../character/characterState"),
  inventory: lazy("./playerBotInventoryRuntime"),
};

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_JOB_HULLS || "1").trim() !== "0";
}

const positive = (value) => {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
};

// Hull size class from the ship's group: 1 frigate, 2 destroyer, 3 cruiser,
// 4 battlecruiser, 5 battleship; 0 unknown (never capped).
function hullSize(typeID) {
  const type = deps.registry().resolveItemByTypeID(positive(typeID)) || {};
  if (Number(type.categoryID) !== 6) return 0;
  const group = String(type.groupName || "");
  if (/Battleship|Marauder|Black Ops/i.test(group)) return 5;
  if (/Battlecruiser|Command Ship/i.test(group)) return 4;
  if (/Frigate|Interceptor|Covert Ops|Electronic Attack/i.test(group)) return 1;
  if (/Destroyer|Interdictor/i.test(group)) return 2;
  if (/Cruiser|Recon|Logistics|Strategic/i.test(group)) return 3;
  return 0;
}

function rangeFor(mode) {
  return SIZE_BY_MODE[String(mode || "")] || null;
}

function noteJob(characterID, mode, now = Date.now()) {
  const id = positive(characterID);
  if (!id) return;
  recent.set(id, { mode: String(mode || ""), at: now });
  if (recent.size > 30_000) recent.delete(recent.keys().next().value);
}

// The size range the pilot's recent job wants, or null (no cap).
function wantedRange(characterID, now = Date.now()) {
  if (!enabled()) return null;
  const entry = recent.get(positive(characterID));
  if (!entry || now - entry.at > MEMORY_MS) return null;
  return rangeFor(entry.mode);
}

// The largest hull size the pilot should climb to (Infinity: no cap).
function capFor(characterID) {
  const range = wantedRange(characterID);
  return range ? range[1] : Infinity;
}

function fitted(characterID, shipID) {
  return deps.itemStore().listCharacterItems(positive(characterID), { locationID: positive(shipID) })
    .some((item) => Number(item.flagID) >= 27 && Number(item.flagID) <= 34);
}

// Fitted hulls of a size in range in the pilot's hangar at a station,
// biggest first.
function hangarHulls(bot, stationID, range) {
  if (!range || !positive(stationID)) return [];
  let ships = [];
  try { ships = deps.inventory().listHangar(bot, positive(stationID)); } catch (_) { ships = []; }
  return ships
    .map((item) => ({ item, size: hullSize(item.typeID) }))
    .filter(({ item, size }) => size >= range[0] && size <= range[1] && Number(item.singleton) > 0 && fitted(bot.characterID, item.itemID))
    .sort((a, b) => b.size - a.size || positive(b.item.itemID) - positive(a.item.itemID));
}

// Whether the pilot owns a fitted hull its recent job wants (in the active
// ship or the hangar where it is docked).
function ownsWanted(bot) {
  const range = wantedRange(bot.characterID);
  if (!range) return true;
  const character = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
  const size = hullSize(character.shipTypeID);
  if (size >= range[0] && size <= range[1]) return true;
  return hangarHulls(bot, character.stationID || character.structureID, range).length > 0;
}

// Before a job starts docked: board a hangar hull of the job's size when the
// active ship is the wrong size. `board(hullItem)` swaps ships and
// `usable()` checks the job's fit on the active ship; a hull that fails the
// check is swapped back. Returns { boarded, from, to } or null.
function prepare(bot, mode, { board, usable } = {}) {
  if (!enabled() || typeof board !== "function") return null;
  noteJob(bot.characterID, mode);
  const character = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
  const stationID = positive(character.stationID || character.structureID);
  if (!stationID) return null;
  const size = hullSize(character.shipTypeID);
  // Ratting and anomalies take the biggest fitted hull in the hangar.
  const range = rangeFor(mode) || (mode === "security" && size > 0 && size < 5 ? [size + 1, 5] : null);
  if (!range) return null;
  if (size >= range[0] && size <= range[1]) return null;
  const previous = positive(character.shipID);
  for (const { item } of hangarHulls(bot, stationID, range).slice(0, 3)) {
    const result = board(item);
    if (!result || result.error) continue;
    if (typeof usable !== "function" || usable()) return { boarded: true, from: previous, to: positive(item.itemID) };
    const back = deps.itemStore().findItemById(previous);
    if (back) board(back);
  }
  return null;
}

module.exports = { prepare, noteJob, wantedRange, capFor, ownsWanted, hullSize, rangeFor, enabled,
  _testing: { deps, recent, SIZE_BY_MODE, hangarHulls } };
