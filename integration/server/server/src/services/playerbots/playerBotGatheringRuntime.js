"use strict";

// Gathering: the raw materials of the production tree that mining and PI do
// not cover, for corporations whose industry plan needs them.
//
//   gas      - harvestable clouds (fullerenes, booster gas) for T3 and
//              reactions, from a system near headquarters
//   moon     - moon materials for reactions, from a low- or null-security
//              system near headquarters
//   explore  - relic sites (ancient relics for T3 invention) and data sites
//              (datacores and decryptors for T2 invention)
//
// Salvage comes from the security patrols themselves (playerBotCombatRuntime).
//
// A gatherer travels (quiet travel where nobody watches) to a station in a
// suitable system, works a site there, brings the haul back to headquarters
// and files it in corporation hangar division 3 (Industry) where builders use
// it. The work is resolved on paper (playerBotFidelityRuntime style): the
// sites involve hacking minigames and site spawns the bots do not play live.
// What it returns is value-balanced: a trip earns what a trip of similar
// length earns mining, EVEJS_PLAYER_BOTS_GATHER_ISK_PER_HOUR (default 20M),
// spread over what the plan still needs, so gathering is neither a free
// fountain nor a dead end.

const KINDS = Object.freeze({
  gas: { leaves: ["gas"], maxJumps: 4, security: () => true, specialties: ["mining"], minutes: 25 },
  moon: { leaves: ["moon"], maxJumps: 6, security: (sec) => sec < 0.45, specialties: ["mining"], minutes: 30 },
  explore: { leaves: ["relic", "datacore", "decryptor"], maxJumps: 6, security: (sec) => sec < 0.65, specialties: ["security", "exploration", "trade"], minutes: 30 },
});
const CLAIM_MS = 90 * 60_000;
const STEP_MS = 5_000;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  chain: lazy("./playerBotIndustryChainRuntime"),
  worldData: lazy("../../space/worldData"),
  quiet: lazy("./playerBotQuietTravelRuntime"),
  itemStore: lazy("../inventory/itemStore"),
  character: lazy("../character/characterState"),
};
const claims = new Map(); // `${corp}:${kind}` -> { characterID, until }

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function iskPerHour() {
  const value = Number(process.env.EVEJS_PLAYER_BOTS_GATHER_ISK_PER_HOUR);
  return Number.isFinite(value) && value > 0 ? value : 20_000_000;
}

function demandFor(corporationID, kind) {
  const raw = deps.chain().rawDemand(corporationID);
  const out = {};
  for (const leaf of KINDS[kind].leaves) Object.assign(out, raw[leaf] || {});
  return out;
}

// Which gathering job, if any, this pilot should take for its corporation.
function chooseGathering(bot) {
  const corporationID = positive(bot && bot.corporationID);
  if (!corporationID) return null;
  for (const [kind, spec] of Object.entries(KINDS)) {
    if (!spec.specialties.includes(bot.specialty)) continue;
    const key = `${corporationID}:${kind}`;
    const claim = claims.get(key);
    if (claim && claim.until > Date.now() && claim.characterID !== positive(bot.characterID)) continue;
    const demand = demandFor(corporationID, kind);
    if (!Object.keys(demand).length) continue;
    const plan = deps.chain().getPlan(corporationID);
    const site = findSiteSystem(plan && plan.hubStationID, spec);
    if (!site) continue;
    claims.set(key, { characterID: positive(bot.characterID), until: Date.now() + CLAIM_MS });
    return { kind, fields: { siteSystemID: site.systemID, siteStationID: site.stationID, hubStationID: plan.hubStationID } };
  }
  return null;
}

function stationSystem(stationID) {
  const station = deps.worldData().getStationByID(stationID) || deps.worldData().getStructureByID(stationID);
  return positive(station && station.solarSystemID);
}

// The nearest system (breadth-first over gates) that suits the work and has
// an NPC station to base from.
function findSiteSystem(hubStationID, spec) {
  const start = stationSystem(hubStationID);
  if (!start) return null;
  const neighbours = deps.quiet()._testing.neighbours;
  const seen = new Set([start]);
  let frontier = [start];
  for (let hop = 0; hop <= spec.maxJumps && frontier.length; hop += 1) {
    for (const systemID of frontier) {
      const system = deps.worldData().getSolarSystemByID(systemID) || {};
      if (spec.security(Number(system.security))) {
        const station = (deps.worldData().getStationsForSystem(systemID) || [])[0];
        if (station) return { systemID, stationID: positive(station.stationID || station.itemID) };
      }
    }
    const next = [];
    for (const systemID of frontier) {
      for (const other of neighbours(systemID)) {
        if (!seen.has(other)) { seen.add(other); next.push(other); }
      }
    }
    frontier = next;
  }
  return null;
}

// What one trip brings back: value-balanced across what the plan needs.
function planHaul(demand, minutes, priceOf, random = Math.random) {
  const entries = Object.entries(demand).map(([typeID, units]) => ({ typeID: positive(typeID), units: Number(units), price: Math.max(1, priceOf(typeID)) }))
    .filter((entry) => entry.typeID && entry.units > 0);
  if (!entries.length) return {};
  let budget = iskPerHour() * (minutes / 60) * (0.75 + random() * 0.5);
  const haul = {};
  // Cheapest first, so a trip fills several needs before one rare item.
  for (const entry of entries.sort((left, right) => left.price - right.price)) {
    if (budget <= 0) break;
    const units = Math.min(entry.units, Math.floor(budget / entry.price));
    if (units <= 0) continue;
    haul[String(entry.typeID)] = units;
    budget -= units * entry.price;
  }
  // A rare need still yields one unit now and then.
  if (!Object.keys(haul).length && random() < 0.5) haul[String(entries[0].typeID)] = 1;
  return haul;
}

async function advance(operation, bot, kit) {
  const spec = KINDS[operation.gatherKind];
  if (!spec) return kit.finish(operation, `Unknown gathering kind ${operation.gatherKind}.`);
  const corporationID = positive(operation.corporationID);

  if (operation.stage === "start") {
    operation.stage = "to-site";
    kit.save(operation);
  }
  if (operation.stage === "to-site") {
    const step = await kit.travelToStation(operation, bot, operation.siteStationID);
    if (step) return step;
    const now = Date.now();
    operation.workStartedAt = now;
    operation.workEndsAt = now + spec.minutes * 60_000;
    operation.stage = "work";
    kit.record(operation, `Working ${operation.gatherKind} sites in system ${operation.siteSystemID} for about ${spec.minutes} min.`);
    kit.save(operation);
    return { delayMs: Math.min(60_000, spec.minutes * 60_000) };
  }
  if (operation.stage === "work") {
    if (Date.now() < Number(operation.workEndsAt)) return { delayMs: Math.min(60_000, Number(operation.workEndsAt) - Date.now()) };
    const chain = deps.chain();
    const priceOf = chain._testing.priceOf || (() => 1);
    const haul = planHaul(demandFor(corporationID, operation.gatherKind), spec.minutes, priceOf);
    const grants = Object.entries(haul).map(([typeID, quantity]) => ({ itemType: Number(typeID), quantity }));
    const character = deps.character().getCharacterRecord(bot.characterID) || {};
    const shipID = positive(character.shipID);
    if (grants.length && shipID) {
      const result = deps.itemStore().grantItemsToCharacterLocation(bot.characterID, shipID, kit.inventory.FLAG_CARGO, grants);
      if (!result || result.success === false) kit.record(operation, `The haul could not be loaded (${result && result.errorMsg || "unknown"}).`);
    }
    operation.haul = haul;
    operation.stage = "to-hub";
    kit.record(operation, Object.keys(haul).length
      ? `Gathered ${JSON.stringify(haul)}; returning to headquarters.`
      : "The sites yielded nothing the plan needs; returning to headquarters.");
    kit.save(operation);
    return { delayMs: STEP_MS };
  }
  if (operation.stage === "to-hub") {
    const step = await kit.travelToStation(operation, bot, operation.hubStationID);
    if (step) return step;
    kit.inventory.unloadCargo(bot);
    const plan = deps.chain().getPlan(corporationID);
    let filed = 0;
    if (plan && plan.officeID) {
      const items = deps.itemStore().listCharacterItems(bot.characterID, { locationID: positive(operation.hubStationID), flagID: deps.itemStore().ITEM_FLAGS.HANGAR });
      for (const item of items) {
        if (!(String(item.typeID) in (operation.haul || {}))) continue;
        const result = deps.itemStore().transferItemToOwnerLocationIdempotent(Number(item.itemID), corporationID, plan.officeID, 115 + 2, null, {
          receiptKey: `playerbot-gather:${operation.operationID}:${item.itemID}`,
          fingerprint: { itemID: Number(item.itemID), corporationID, locationID: plan.officeID, flagID: 117 },
        });
        if (result && result.success) filed += 1;
      }
    }
    claims.delete(`${corporationID}:${operation.gatherKind}`);
    return kit.finish(operation, `Gathering done: filed ${filed} stack(s) in the corporation's Industry hangar.`);
  }
  return kit.finish(operation, "Gathering ended.");
}

module.exports = {
  KINDS,
  advance,
  chooseGathering,
  _testing: { planHaul, findSiteSystem, claims, deps },
};
