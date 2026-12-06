"use strict";

// Whether the fit's modules all go online on the hull with this pilot's
// skills and implants (CPU and powergrid), read by the game's own fitting
// engine on a fit that exists only on paper. A pilot whose fit does not fit
// takes its plain-module twin where one exists (Indra, 2026-12-05).
// Unknown (no fitting data) counts as fitting: onlining checks it again.
const deps = {
  fitting: () => require("../fitting/liveFittingState"),
  skillMap: (characterID) => {
    const skills = require("../skills/skillState");
    return typeof skills.getCachedCharacterSkillMap === "function" ? skills.getCachedCharacterSkillMap(characterID) : null;
  },
};
// One answer per pilot and fit until the pilot's own skills change. The game
// replaces every pilot's shared skill map whenever any pilot's skills change
// (one global version), so the answers keep a small fingerprint of the
// pilot's skills, never the map: keeping maps held every superseded copy
// alive (5 GB in 11 hours, 6 Dec perf log).
const answers = new Map();
const MAX_ANSWERS = 20_000;
const prints = new WeakMap(); // skill map -> fingerprint (computed once per map)

function skillPrint(map) {
  if (!map || typeof map.forEach !== "function") return null;
  const known = prints.get(map);
  if (known) return known;
  let sum = 0;
  let mix = 0;
  map.forEach((record, typeID) => {
    const level = Number(record && (record.trainedSkillLevel ?? record.skillLevel)) || 0;
    sum += level;
    mix = (mix + (Number(typeID) || 0) * (level + 1)) % 2_147_483_647;
  });
  const print = `${map.size}:${sum}:${mix}`;
  prints.set(map, print);
  return print;
}
const FLAG_BY_FAMILY = { low: 11, med: 19, high: 27, rig: 92, subsystem: 125 };
const fitCheckStats = { checks: 0, ms: 0, refused: 0, unknown: 0 };

function fitsResources(bot, rung) {
  const modules = (rung && rung.moduleTypeIDs) || [];
  if (!modules.length || !Number(rung.hullTypeID)) return true;
  const characterID = Number(bot && bot.characterID) || 0;
  const key = `${characterID}:${Number(rung.hullTypeID)}:${modules.join(",")}`;
  let map = null;
  try { map = deps.skillMap(characterID); } catch (_) { map = null; }
  const print = skillPrint(map);
  const known = answers.get(key);
  if (known && print && known.print === print) return known.ok;
  const ok = evaluate(bot, rung, modules);
  if (print && ok !== null) {
    if (answers.size >= MAX_ANSWERS) answers.clear();
    answers.set(key, { print, ok });
  }
  return ok !== false;
}

// true or false from the fitting engine; null when it has no data.
function evaluate(bot, rung, modules) {
  const started = Date.now();
  fitCheckStats.checks += 1;
  try {
    const fitting = deps.fitting();
    if (typeof fitting.buildShipResourceState !== "function" || typeof fitting.getRequiredSlotFamily !== "function") { fitCheckStats.unknown += 1; return null; }
    const next = {};
    const fittedItems = [];
    modules.forEach((typeID, index) => {
      const family = fitting.getRequiredSlotFamily(Number(typeID));
      const base = FLAG_BY_FAMILY[family];
      if (!base) return;
      const flagID = base + (next[family] || 0);
      next[family] = (next[family] || 0) + 1;
      fittedItems.push({ itemID: -(index + 1), typeID: Number(typeID), flagID, locationID: 0, ownerID: Number(bot.characterID) || 0,
        singleton: 1, quantity: 1, stacksize: 1, moduleState: { online: true } });
    });
    const state = fitting.buildShipResourceState(Number(bot.characterID) || 0,
      { itemID: 0, typeID: Number(rung.hullTypeID), ownerID: Number(bot.characterID) || 0, singleton: 1 }, { fittedItems });
    const cpuOutput = Number(state && state.cpuOutput) || 0;
    const powerOutput = Number(state && state.powerOutput) || 0;
    if (cpuOutput <= 0 || powerOutput <= 0) { fitCheckStats.unknown += 1; return null; }
    const fits = (Number(state.cpuLoad) || 0) <= cpuOutput + 0.01 && (Number(state.powerLoad) || 0) <= powerOutput + 0.01;
    if (!fits) fitCheckStats.refused += 1;
    return fits;
  } catch (_) {
    fitCheckStats.unknown += 1;
    return null;
  } finally {
    fitCheckStats.ms += Date.now() - started;
  }
}

module.exports = { fitsResources, fitCheckStats, skillPrint, _testing: { deps, answers } };
