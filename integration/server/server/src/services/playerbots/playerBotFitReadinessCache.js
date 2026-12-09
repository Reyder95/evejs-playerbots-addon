"use strict";

// A docked fighter's fit verdict (ready or not), remembered for 2 minutes.
// The key holds the pilot, ship, role, rung and what is aboard (fitted
// modules, drones, charges), so a refit, a new ship or a restock asks again
// at once. New skills forget the pilot's verdicts (see forget).

const TTL_MS = 2 * 60 * 1000;
const MAX = 30_000;
const verdicts = new Map();

function key(bot, shipID, role, rung, fitted, requiredDroneTypes, chargeCounts) {
  const modules = (fitted || []).map((item) => `${Number(item.flagID) || 0}:${Number(item.typeID) || 0}`).sort().join(",");
  const drones = [...(requiredDroneTypes || [])].map(([typeID, count]) => `${typeID}x${count}`).sort().join(",");
  const charges = [...(chargeCounts || [])].filter(([, count]) => count > 0).map(([typeID]) => typeID).sort().join(",");
  return [Number(bot && bot.characterID) || 0, Number(shipID) || 0, role, Number(rung && rung.hullTypeID) || 0,
    Number(rung && rung.maxSiteDifficulty) || 0, modules, drones, charges].join("|");
}

// The remembered verdict, or undefined when there is none or it is too old.
function remembered(verdictKey, now = Date.now()) {
  const entry = verdicts.get(verdictKey);
  if (!entry) return undefined;
  if (now - entry.at > TTL_MS) {
    verdicts.delete(verdictKey);
    return undefined;
  }
  return entry.ready;
}

function remember(verdictKey, ready, now = Date.now()) {
  verdicts.delete(verdictKey);
  verdicts.set(verdictKey, { ready: ready === true, at: now });
  // Oldest first, a tenth at a time, so a full store never grows.
  if (verdicts.size > MAX) {
    let drop = Math.ceil(MAX / 10);
    for (const oldest of verdicts.keys()) {
      verdicts.delete(oldest);
      if (--drop <= 0) break;
    }
  }
}

// One pilot's verdicts, or all of them with no pilot named.
function forget(characterID) {
  if (characterID === undefined || characterID === null) {
    verdicts.clear();
    return;
  }
  const prefix = `${Number(characterID) || 0}|`;
  for (const verdictKey of verdicts.keys()) if (verdictKey.startsWith(prefix)) verdicts.delete(verdictKey);
}

module.exports = { key, remembered, remember, forget, size: () => verdicts.size, TTL_MS, MAX };
