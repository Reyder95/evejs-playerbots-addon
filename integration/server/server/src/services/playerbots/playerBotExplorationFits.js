"use strict";

const PROBES = Object.freeze([{ typeID: 30013, quantity: 16, ammunition: true }]);
const EXPLORATION_MODULES = Object.freeze([17938, 22177, 22175]);
const STARTER_MODULES = Object.freeze([...EXPLORATION_MODULES, 439, 31213, 31213]);

const STARTERS = new Map([
  [1, ["Heron", 605, 3330]],
  [2, ["Probe", 586, 3329]],
  [4, ["Magnate", 29248, 3331]],
  [8, ["Imicus", 607, 3328]],
].map(([raceID, [name, hullTypeID, frigateSkillID]]) => [raceID, {
  name, hullTypeID, starterExploration: true, minBalance: 3_000_000,
  requiredSkills: [[frigateSkillID, 1]], moduleTypeIDs: STARTER_MODULES,
  fitCargoPlan: PROBES,
}]));

function starterForRace(raceID) {
  return STARTERS.get(Number(raceID)) || STARTERS.get(1);
}

module.exports = { starterForRace, EXPLORATION_MODULES, PROBES };
