"use strict";

// Work priorities: a pilot's specialty sets its corporation's first priority,
// not the only work it does.
//
// Each pilot gets an ordered list of kinds of work:
//   1. its specialty's work (planetary, industry, trade, combat, ...),
//   2. its corporation's priorities from the dashboard, in order,
//   3. the general economy: mining, industry, trade, planetary.
// Most pilots try their specialty first. A share of each corporation
// (EVEJS_PLAYER_BOTS_SECONDARY_WORK_SHARE, default 40%) starts from the next
// priority instead, spread evenly by pilot, so a planetary corporation also
// mines, trades and builds, and a trade corporation also runs PI. Whatever
// comes first, a pilot with nothing to do in one kind falls through to the
// next, so nobody waits for work its specialty cannot offer right now.

const SPECIALTY_KIND = Object.freeze({
  planetary: "planetary",
  industry: "industry",
  trade: "trade",
  security: "combat",
  piracy: "combat",
  sovereignty: "sovereignty",
  exploration: "exploration",
  mining: "mining",
});

// Dashboard corporation priorities (playerBotCorporationPriorities) as work.
const PRIORITY_KINDS = Object.freeze({
  economy: ["mining", "industry", "trade", "planetary"],
  logistics: ["trade"],
  planetary: ["planetary"],
  security: ["combat"],
  patrols: ["combat"],
  wars: ["combat"],
  sovereignty: ["sovereignty"],
  exploration: ["exploration"],
  stations: ["industry"],
  ships: [],
});

const DEFAULT_ORDER = Object.freeze(["mining", "industry", "trade", "planetary"]);

function secondaryShare() {
  const value = Number(process.env.EVEJS_PLAYER_BOTS_SECONDARY_WORK_SHARE);
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0.4;
}

function hash(value) {
  let h = 2166136261;
  for (const char of String(value)) {
    h ^= char.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function primaryKind(bot) {
  return SPECIALTY_KIND[String(bot && bot.specialty || "").toLowerCase()] || "mining";
}

// The corporation's standing orders lead (playerBotCorpOrdersRuntime), then
// its dashboard priorities; without those, the brain's corp strategy.
function corporationKinds(corporationID, readPriorities, brain, readOrders = defaultOrderKinds) {
  let kinds = [];
  try { kinds = readOrders(corporationID) || []; } catch (_) { kinds = []; }
  try {
    const priorities = readPriorities(corporationID);
    let ids = (priorities && priorities.priorityIDs) || [];
    if (!ids.length && brain) ids = brain.corporationPriorities(corporationID) || [];
    return [...kinds, ...ids.flatMap((id) => PRIORITY_KINDS[id] || [])];
  } catch (_) {
    return kinds;
  }
}

function defaultOrderKinds(corporationID) {
  try { return require("./playerBotCorpOrdersRuntime").workKinds(corporationID); } catch (_) { return []; }
}

function brainBridge() {
  try { return require("./playerBotBrainBridge"); } catch (_) { return null; }
}

// The ordered kinds of work for this pilot.
function workOrder(bot, options = {}) {
  const readPriorities = options.readPriorities ||
    ((id) => require("./playerBotCorporationPriorities").getCorporationPriorities(id));
  const brain = options.brain === undefined ? brainBridge() : options.brain;
  const primary = primaryKind(bot);
  const ordered = [...new Set([primary, ...corporationKinds(bot && bot.corporationID, readPriorities, brain, options.readOrders), ...DEFAULT_ORDER])];
  // The brain's pick for a bot near players leads, then the usual order.
  let suggested = null;
  try { suggested = brain && brain.preferredWork(bot && bot.characterID); } catch (_) { suggested = null; }
  if (suggested && ordered.includes(suggested)) return [suggested, ...ordered.filter((kind) => kind !== suggested)];
  const others = ordered.filter((kind) => kind !== primary);
  if (!others.length) return ordered;
  const roll = hash(`${bot && bot.characterID}:share`) % 1000;
  if (roll >= secondaryShare() * 1000) return ordered;
  // Secondary pilots start at a corp priority spread by pilot, then their
  // specialty, then the rest in order.
  const start = hash(`${bot && bot.characterID}:secondary`) % others.length;
  const lead = others[start];
  return [lead, primary, ...others.filter((kind) => kind !== lead)];
}

module.exports = {
  DEFAULT_ORDER,
  PRIORITY_KINDS,
  SPECIALTY_KIND,
  primaryKind,
  secondaryShare,
  workOrder,
};
