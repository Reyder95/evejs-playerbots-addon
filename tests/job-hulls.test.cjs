"use strict";

// Job first: the job decides the hull size; a pilot boards a fitted hangar
// hull of that size, and never climbs past the job's cap.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const jobs = require("../integration/server/server/src/services/playerbots/playerBotJobHullRuntime");

const TYPES = {
  1: { categoryID: 6, groupName: "Frigate" }, 2: { categoryID: 6, groupName: "Destroyer" },
  3: { categoryID: 6, groupName: "Cruiser" }, 4: { categoryID: 6, groupName: "Combat Battlecruiser" },
  5: { categoryID: 6, groupName: "Battleship" }, 6: { categoryID: 6, groupName: "Logistics Frigate" },
  7: { categoryID: 6, groupName: "Heavy Assault Cruiser" }, 8: { categoryID: 7, groupName: "Hybrid Weapon" },
};
const character = { shipID: 500, shipTypeID: 5, stationID: 60000001 };
const hangar = [
  { itemID: 501, typeID: 1, singleton: 1 }, { itemID: 502, typeID: 3, singleton: 1 }, { itemID: 503, typeID: 2, singleton: 0 },
];
const fittedShips = new Set([500, 501, 502]);
const d = jobs._testing.deps;
d.registry = () => ({ resolveItemByTypeID: (id) => TYPES[id] || null });
d.characters = () => ({ getCharacterRecord: () => character });
d.inventory = () => ({ listHangar: () => hangar });
d.itemStore = () => ({
  listCharacterItems: (owner, { locationID }) => (fittedShips.has(locationID) ? [{ flagID: 27 }] : []),
  findItemById: (id) => ({ itemID: id, typeID: id === 500 ? 5 : 1, singleton: 1 }),
});
const bot = { characterID: 7, characterName: "Pilot" };

test("hull sizes come from the ship group", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((id) => jobs.hullSize(id)), [1, 2, 3, 4, 5, 1, 3, 0]);
});

test("a gate camp boards a fitted frigate or destroyer from the hangar; roams take a cruiser", () => {
  const boarded = [];
  const board = (item) => { boarded.push(item.itemID); character.shipID = item.itemID; character.shipTypeID = item.typeID; return { shipID: item.itemID }; };
  const swap = jobs.prepare(bot, "gate-camp", { board, usable: () => true });
  assert.equal(swap.to, 501);
  assert.deepEqual(boarded, [501]);
  assert.equal(jobs.capFor(7), 2, "a camper never climbs past a destroyer");
  const roam = jobs.prepare(bot, "war", { board, usable: () => true });
  assert.equal(roam.to, 502);
  // Ratting: back to the biggest fitted hull (the battleship).
  character.shipID = 502; character.shipTypeID = 3;
  hangar.push({ itemID: 500, typeID: 5, singleton: 1 });
  const rat = jobs.prepare(bot, "security", { board, usable: () => true });
  assert.equal(rat.to, 500);
  assert.equal(jobs.capFor(7), Infinity);
});

test("a hull that fails the fit check is swapped back", () => {
  character.shipID = 500; character.shipTypeID = 5;
  const boarded = [];
  const board = (item) => { boarded.push(item.itemID); return { shipID: item.itemID }; };
  const swap = jobs.prepare(bot, "gate-camp", { board, usable: () => false });
  assert.equal(swap, null);
  assert.equal(boarded.at(-1), 500, "back in the original ship");
});
