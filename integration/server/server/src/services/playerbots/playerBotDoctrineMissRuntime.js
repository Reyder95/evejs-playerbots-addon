"use strict";

// Doctrine hulls a bot could not reach or buy. A miss keeps that bot off the
// hull for 12 hours; three bots missing it keep everyone off it.
const DOCTRINE_MISS_MS = 12 * 3_600_000;
const doctrineMisses = new Map(); // "characterID:hull" or "hull" -> { at, count }
function noteDoctrineMiss(characterID, hullTypeID) {
  const hull = Number(hullTypeID) || 0;
  if (!hull) return;
  doctrineMisses.set(`${Number(characterID) || 0}:${hull}`, { at: Date.now(), count: 1 });
  const shared = doctrineMisses.get(String(hull));
  const fresh = shared && Date.now() - shared.at < DOCTRINE_MISS_MS;
  doctrineMisses.set(String(hull), { at: Date.now(), count: fresh ? shared.count + 1 : 1 });
}
function doctrineMissed(characterID, hullTypeID) {
  const own = doctrineMisses.get(`${Number(characterID) || 0}:${Number(hullTypeID) || 0}`);
  if (own && Date.now() - own.at < DOCTRINE_MISS_MS) return true;
  const shared = doctrineMisses.get(String(Number(hullTypeID) || 0));
  return Boolean(shared && Date.now() - shared.at < DOCTRINE_MISS_MS && shared.count >= 3);
}

module.exports = { noteDoctrineMiss, doctrineMissed, _testing: { reset: () => doctrineMisses.clear() } };
