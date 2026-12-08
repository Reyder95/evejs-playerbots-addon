"use strict";

// Territory claims for the Territory Map add-on. Claims are null-sec only. A
// corporation first anchors an Upwell station (a dockable structure) in
// null-sec; that system is where its territory starts. A claim stakes a
// system the corporation means to take, each a stargate jump from its station
// system, its other claims or the systems it already holds by sovereignty.
// The operator can claim (up to MAX_CLAIMS at a time) and unclaim for any
// corporation from the map; each such claim gets a neutral Sovereignty Hub to
// capture at once. Corporations also claim on their own (Luna, 2026-12-07):
// bot-run corporations, and player corporations in an alliance with bot
// members, claim every capturable null-sec system one jump from the systems
// they hold or have a station in, with no cap. Those claims get no free hub:
// the corporation's sovereignty pilots buy one (or its builders make one) and
// a corporation freighter launches it at the sun (playerBotSovHubRuntime);
// then the sovereignty pilots capture it by Entosis. Once a claimed system is
// captured (the corporation holds its sovereignty), the claim is spent.
// A system claimed by more than one corporation, or claimed by one and held
// by another, is contested; a bot-run party declares a normal EveJS
// corporation war on its rival, and its war pilots patrol contested systems.
// Losing its stations and its sovereignty drops a corporation's claims.

const STORE_PATH = "/_territoryClaims";
const MAX_CLAIMS = 5;
const WAR_ATTEMPT_INTERVAL_MS = 30 * 60 * 1000;
const EXPANSION_INTERVAL_MS = 30 * 60 * 1000;
const KSPACE_MAX_SYSTEM_ID = 31_000_000;
const STRUCTURE_STATE_ANCHORED_MIN = 100; // states below are unknown, unanchored and anchoring

let cache = null;
const lastWarAttempt = new Map(); // "a:b" -> { atMs, reason }
const lastExpansionAtMs = new Map(); // corporationID -> ms

const positiveID = (value) => {
  const id = Math.trunc(Number(value));
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
};
const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

function repo() {
  return require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
}

function load() {
  if (cache) return cache;
  const stored = repo().read("playerBots", STORE_PATH);
  const claims = {};
  const raw = stored.success && stored.data && stored.data.claims;
  for (const [corporationID, systems] of Object.entries(raw || {})) {
    const id = positiveID(corporationID);
    const list = (Array.isArray(systems) ? systems : []).map(positiveID).filter(Boolean);
    if (id && list.length) claims[id] = [...new Set(list)];
  }
  // The operator's claims (from the map or the world seed). Stores from before
  // the split held only operator and capped bot claims: all count as the
  // operator's, so their free hubs stay as they were.
  const operator = {};
  const rawOperator = stored.success && stored.data && stored.data.operator;
  for (const [corporationID, systems] of Object.entries(rawOperator || (raw || {}))) {
    const id = positiveID(corporationID);
    const list = (Array.isArray(systems) ? systems : []).map(positiveID).filter((systemID) => systemID && (claims[id] || []).includes(systemID));
    if (id && list.length) operator[id] = [...new Set(list)];
  }
  cache = { claims, operator };
  return cache;
}

function writeClaimsRecord(r, state) {
  r.ensureTable("playerBots");
  const operator = {};
  for (const [corporationID, systems] of Object.entries(state.operator || {})) {
    const kept = (systems || []).filter((systemID) => (state.claims[corporationID] || []).includes(systemID));
    if (kept.length) operator[corporationID] = kept;
  }
  state = { claims: state.claims, operator };
  const result = r.write("playerBots", STORE_PATH, { claims: state.claims, operator, updatedAt: new Date().toISOString() });
  if (!result.success) throw new Error(result.errorMsg || "TERRITORY_WRITE_FAILED");
  cache = state;
  reachCache.clear();
}

function save(state) {
  const r = repo();
  writeClaimsRecord(r, state);
  r.flushTableSync("playerBots");
}

async function saveDurable(state) {
  const r = repo();
  writeClaimsRecord(r, state);
  if (process.env.EVEJS_MOD_EVEJS_PLAYERBOTS_DURABLE_ASYNC_FLUSH !== "0") {
    let durableFlush = null;
    if (r && typeof r.flushTableDurable === "function") {
      durableFlush = (table) => r.flushTableDurable(table);
    } else if (r && r.domain === "service:playerbots") {
      try {
        const persistenceWorker = require("../../gameStore/persistenceWorker");
        const gameStore = require("../../gameStore");
        if (
          persistenceWorker &&
          typeof persistenceWorker.isEnabled === "function" &&
          persistenceWorker.isEnabled() === true &&
          gameStore &&
          typeof gameStore.flushTableDurable === "function"
        ) {
          durableFlush = (table) => gameStore.flushTableDurable(table);
        }
      } catch (_) {
        durableFlush = null;
      }
    }
    if (durableFlush) {
      const flush = await durableFlush("playerBots");
      if (!flush || flush.success !== true) {
        throw new Error((flush && flush.errorMsg) || "TERRITORY_FLUSH_FAILED");
      }
      return;
    }
  }
  r.flushTableSync("playerBots");
}

let adjacency = null;
function neighbours(systemID) {
  if (!adjacency) {
    adjacency = new Map();
    for (const [a, b] of require("./playerBotMapApiRuntime").buildStaticMap().links || []) {
      if (!adjacency.has(a)) adjacency.set(a, new Set());
      if (!adjacency.has(b)) adjacency.set(b, new Set());
      adjacency.get(a).add(b);
      adjacency.get(b).add(a);
    }
  }
  return adjacency.get(systemID) || new Set();
}

function systemSecurity(systemID) {
  try {
    const system = require("../../space/worldData").getSolarSystemByID(systemID);
    if (!system) return null;
    const security = Number(system.security ?? system.securityStatus);
    return Number.isFinite(security) ? security : null;
  } catch (_) { return null; }
}

function isNullsec(systemID) {
  const security = systemSecurity(systemID);
  return systemID < KSPACE_MAX_SYSTEM_ID && security !== null && security <= 0;
}

const dockableTypeCache = new Map();
let cachedAnchorRows = null;
let cachedAnchorGen = null;
let cachedAnchorsMap = null;

function isAnchoredUpwellStation(structure) {
  if (!structure || structure.destroyedAt || structure.unanchoring) return false;
  if (Number(structure.state) < STRUCTURE_STATE_ANCHORED_MIN) return false;
  const typeID = positiveID(structure.typeID);
  if (!typeID) return false;
  if (dockableTypeCache.has(typeID)) return dockableTypeCache.get(typeID);
  try {
    const type = require("../structure/structureState").getStructureTypeByID(typeID);
    const dockable = Boolean(type && type.dockable);
    dockableTypeCache.set(typeID, dockable);
    return dockable;
  } catch (_) { return false; }
}

function listStructures() {
  const structureState = require("../structure/structureState");
  return typeof structureState.peekStructures === "function" ? structureState.peekStructures() : structureState.listStructures();
}

// corporationID -> Set of null-sec systems with its anchored Upwell stations.
function anchorsByCorporation() {
  const rows = listStructures();
  let gen = null;
  try {
    const gameStore = require("../../gameStore");
    if (typeof gameStore.getTableWriteGeneration === "function") gen = gameStore.getTableWriteGeneration("structures");
  } catch (_) { gen = null; }
  if (cachedAnchorsMap && rows === cachedAnchorRows && gen !== null && gen === cachedAnchorGen) {
    return cachedAnchorsMap;
  }
  const anchors = new Map();
  for (const structure of rows) {
    const corporationID = positiveID(structure && (structure.ownerCorpID || structure.ownerID));
    const systemID = positiveID(structure && structure.solarSystemID);
    if (!corporationID || !systemID || !isNullsec(systemID) || !isAnchoredUpwellStation(structure)) continue;
    if (!anchors.has(corporationID)) anchors.set(corporationID, new Set());
    anchors.get(corporationID).add(systemID);
  }
  if (gen !== null) {
    cachedAnchorRows = rows;
    cachedAnchorGen = gen;
    cachedAnchorsMap = anchors;
  }
  return anchors;
}

function anchorSystems(corporationID) {
  return anchorsByCorporation().get(corporationID) || new Set();
}

// Which corporation holds sovereignty in each system.
function sovereigntyOwners() {
  const owners = new Map();
  try {
    for (const row of require("../sovereignty/sovState").listAllSovereigntySystemStates() || []) {
      const systemID = positiveID(row && (row.solarSystemID || row.systemID));
      const corporationID = positiveID(row && row.corporationID);
      if (systemID && corporationID) owners.set(systemID, corporationID);
    }
  } catch (_) { /* no sovereignty yet */ }
  return owners;
}

function ownedSystems(corporationID, owners = sovereigntyOwners()) {
  const owned = new Set();
  for (const [systemID, owner] of owners) if (owner === corporationID) owned.add(systemID);
  return owned;
}

// Claims stay valid while they link back, through the corporation's claims
// and held systems, to a station system or a held system.
function connectedClaims(claims, anchors, owned) {
  const nodes = new Set([...claims, ...owned, ...anchors]);
  const reached = new Set([...owned, ...[...anchors].filter((id) => nodes.has(id))]);
  const queue = [...reached];
  while (queue.length) {
    for (const next of neighbours(queue.shift())) {
      if (nodes.has(next) && !reached.has(next)) { reached.add(next); queue.push(next); }
    }
  }
  return claims.filter((id) => reached.has(id));
}

// A claimed system without sovereignty gets a neutral Sovereignty Hub to
// capture, unless it already has one.
function ensureCaptureTarget(systemID) {
  try {
    const state = require("../sovereignty/sovState").getSystemState(systemID);
    if (state && (positiveID(state.allianceID) || positiveID(state.corporationID) ||
      (Array.isArray(state.structures) && state.structures.some((s) => s && Number(s.typeID) === 32458)))) return false;
    const result = require("../sovereignty/sovGmState").anchorSovereigntyHub(systemID, null, null, { neutral: true });
    return Boolean(result && result.success);
  } catch (_) { return false; }
}

function claim(corporationIDValue, systemIDValue) {
  const corporationID = positiveID(corporationIDValue);
  const systemID = positiveID(systemIDValue);
  if (!corporationID || !systemID) return { success: false, statusCode: 400, message: "A corporation and a system are required." };
  if (systemSecurity(systemID) === null) return { success: false, statusCode: 404, message: "Unknown solar system." };
  if (!isNullsec(systemID)) return { success: false, statusCode: 409, message: "Only null-sec systems can be claimed." };
  if (!require("../corporation/corporationState").getCorporationRecord(corporationID)) {
    return { success: false, statusCode: 404, message: "Unknown corporation." };
  }
  const state = load();
  const held = state.claims[corporationID] || [];
  const ordered = (state.operator || {})[corporationID] || [];
  const owned = ownedSystems(corporationID);
  const anchors = anchorSystems(corporationID);
  if (owned.has(systemID)) return { success: false, statusCode: 409, message: "The corporation already holds this system by sovereignty." };
  if (ordered.includes(systemID)) return { success: false, statusCode: 409, message: "The corporation already claims this system." };
  if (ordered.length >= MAX_CLAIMS) {
    return { success: false, statusCode: 409, message: `A corporation can have at most ${MAX_CLAIMS} open claims; capture one by sovereignty to free a slot.` };
  }
  if (!anchors.size && !owned.size) {
    return { success: false, statusCode: 409, message: "The corporation needs an anchored Upwell station in null-sec before it can claim territory." };
  }
  const linked = anchors.has(systemID) || [...held, ...owned, ...anchors].some((id) => neighbours(id).has(systemID));
  if (!linked) {
    return { success: false, statusCode: 409, message: "The system must be its station system or a stargate jump from a system it claims or holds." };
  }
  // An automatic claim the operator confirms becomes the operator's (and gets its free hub).
  const systems = held.includes(systemID) ? held : [...held, systemID];
  save({ claims: { ...state.claims, [corporationID]: systems }, operator: { ...(state.operator || {}), [corporationID]: [...ordered, systemID] } });
  ensureCaptureTarget(systemID);
  return { success: true, corporationID, systems };
}

// Removing a claim also drops claims no longer linked to a station system or
// a held system.
function unclaim(corporationIDValue, systemIDValue) {
  const corporationID = positiveID(corporationIDValue);
  const systemID = positiveID(systemIDValue);
  const state = load();
  const held = state.claims[corporationID] || [];
  if (!held.includes(systemID)) return { success: false, statusCode: 404, message: "The corporation does not claim this system." };
  const kept = connectedClaims(held.filter((id) => id !== systemID), anchorSystems(corporationID), ownedSystems(corporationID));
  const claims = { ...state.claims };
  if (kept.length) claims[corporationID] = kept; else delete claims[corporationID];
  save({ claims, operator: state.operator || {} });
  return { success: true, corporationID, systems: kept, removed: held.filter((id) => !kept.includes(id)) };
}

function getClaims() {
  return load().claims;
}

// The operator's claims (they get a free hub); the rest are automatic.
function getOperatorClaims() {
  return load().operator || {};
}

// Systems within maxHops stargate jumps of a corporation's territory (its
// claims, sovereignty and anchored-station systems). Null when it has none.
const reachCache = new Map(); // "corp:hops" -> { at, systems }
function systemsNearTerritory(corporationID, maxHops) {
  const id = Number(corporationID) || 0;
  const key = `${id}:${maxHops}`;
  const cached = reachCache.get(key);
  if (cached && Date.now() - cached.at < 60_000) return cached.systems;
  const seeds = new Set([...(getClaims()[id] || []).map(Number), ...ownedSystems(id), ...anchorSystems(id)]);
  let systems = null;
  if (seeds.size) {
    systems = new Set(seeds);
    let frontier = [...seeds];
    for (let hop = 0; hop < maxHops && frontier.length; hop += 1) {
      const next = [];
      for (const systemID of frontier) {
        for (const other of neighbours(systemID)) {
          if (!systems.has(other)) { systems.add(other); next.push(other); }
        }
      }
      frontier = next;
    }
  }
  reachCache.set(key, { at: Date.now(), systems });
  return systems;
}

// Systems claimed by more than one corporation, or claimed by one and held
// by another. The holder is listed with the claimants.
function getContested(owners = sovereigntyOwners()) {
  const bySystem = new Map();
  for (const [corporationID, systems] of Object.entries(load().claims)) {
    for (const systemID of systems) {
      if (!bySystem.has(systemID)) bySystem.set(systemID, []);
      bySystem.get(systemID).push(Number(corporationID));
    }
  }
  const contested = {};
  for (const [systemID, corporations] of bySystem) {
    const owner = owners.get(systemID);
    const parties = owner && !corporations.includes(owner) ? [...corporations, owner] : corporations;
    if (parties.length > 1) contested[systemID] = parties;
  }
  return contested;
}

function getContestedSystemsForCorporation(corporationID) {
  const id = positiveID(corporationID);
  return Object.entries(getContested())
    .filter(([, corporations]) => corporations.includes(id))
    .map(([systemID]) => Number(systemID));
}

function contestedPairs() {
  const pairs = new Map();
  for (const [systemID, corporations] of Object.entries(getContested())) {
    for (let i = 0; i < corporations.length; i += 1) {
      for (let j = i + 1; j < corporations.length; j += 1) {
        const key = pairKey(corporations[i], corporations[j]);
        if (!pairs.has(key)) pairs.set(key, { left: corporations[i], right: corporations[j], systems: [] });
        pairs.get(key).systems.push(Number(systemID));
      }
    }
  }
  return [...pairs.values()];
}

function allianceOf(corporationID) {
  try { return positiveID((require("../corporation/corporationState").getCorporationRecord(corporationID) || {}).allianceID); } catch (_) { return 0; }
}

// A war between the two corporations or their alliances.
function findWar(wars, left, right) {
  const leftOwners = new Set([left, allianceOf(left)].filter(Boolean));
  const rightOwners = new Set([right, allianceOf(right)].filter(Boolean));
  return wars.listAllWars().find((war) => !war.timeFinished &&
    ((leftOwners.has(Number(war.declaredByID)) && rightOwners.has(Number(war.againstID))) ||
     (rightOwners.has(Number(war.declaredByID)) && leftOwners.has(Number(war.againstID)))));
}

// War status for every contested pair, for the map.
function getTerritoryWars() {
  const wars = require("../corporation/warRuntimeState");
  const out = {};
  for (const pair of contestedPairs()) {
    const key = pairKey(pair.left, pair.right);
    const war = findWar(wars, pair.left, pair.right);
    const attempt = lastWarAttempt.get(key);
    out[key] = war
      ? { warID: positiveID(war.warID), declaredByID: Number(war.declaredByID), againstID: Number(war.againstID), systems: pair.systems }
      : { warID: 0, systems: pair.systems, pending: attempt ? attempt.reason : "waiting" };
  }
  return out;
}

// Director global maintenance. Captured claims (the corporation now holds
// the system's sovereignty) are spent, freeing a slot. Claims no longer linked
// to a station or held system are dropped. Bot-run corporations with a
// station or held space claim one more system per interval, preferring
// systems nobody claims or holds. Claimed systems get a capture target.
function reconcileClaims(bots = [], options = {}) {
  const nowMs = typeof options.now === "function" ? options.now() : Date.now();
  const anchors = anchorsByCorporation();
  const owners = sovereigntyOwners();
  const ownedBy = new Map();
  for (const [systemID, owner] of owners) {
    if (!ownedBy.has(owner)) ownedBy.set(owner, new Set());
    ownedBy.get(owner).add(systemID);
  }
  const state = load();
  const claims = {};
  const summary = { dropped: 0, claimed: 0, captured: 0 };
  for (const [key, systems] of Object.entries(state.claims)) {
    const corporationID = Number(key);
    const owned = ownedBy.get(corporationID) || new Set();
    const open = systems.filter((id) => !owned.has(id));
    summary.captured += systems.length - open.length;
    const kept = connectedClaims(open.filter((id) => isNullsec(id)), anchors.get(corporationID) || new Set(), owned);
    summary.dropped += open.length - kept.length;
    if (kept.length) claims[corporationID] = kept;
  }
  const operator = {};
  for (const [corporationID, systems] of Object.entries(state.operator || {})) {
    const kept = systems.filter((id) => (claims[corporationID] || []).includes(id));
    if (kept.length) operator[corporationID] = kept;
  }
  const autoclaim = String(process.env.EVEJS_PLAYER_BOTS_TERRITORY_AUTOCLAIM ?? "1").trim() !== "0";
  if (autoclaim) {
    const rosterIDs = new Set((Array.isArray(bots) ? bots : []).map((bot) => Number(bot.characterID)));
    const botCorporations = new Set((Array.isArray(bots) ? bots : []).map((bot) => positiveID(bot.corporationID)).filter(Boolean));
    const corporationState = require("../corporation/corporationState");
    const bases = new Map();
    for (const [corporationID, stations] of anchors) bases.set(corporationID, new Set(stations));
    for (const [corporationID, owned] of ownedBy) {
      if (!bases.has(corporationID)) bases.set(corporationID, new Set());
    }
    for (const [corporationID, stations] of [...bases].sort((a, b) => a[0] - b[0])) {
      const record = corporationState.getCorporationRecord(corporationID) || {};
      if (record.isNPC === true || record.deleted) continue;
      const allianceID = positiveID(record.allianceID);
      // Bot-run corporations, and player corporations in an alliance whose
      // bot members do the work.
      const botRun = rosterIDs.has(Number(record.ceoID));
      if (!botRun && !(allianceID && botCorporations.has(corporationID))) continue;
      const held = claims[corporationID] || [];
      const owned = ownedBy.get(corporationID) || new Set();
      // Allies' claims are left to them: two corporations of one alliance
      // never contest a system.
      const allied = new Set();
      if (allianceID) {
        for (const [otherID, systems] of Object.entries(claims)) {
          if (Number(otherID) !== corporationID && allianceOf(Number(otherID)) === allianceID) systems.forEach((id) => allied.add(id));
        }
      }
      // Every capturable system one jump from what it holds or has a station
      // in (and an unheld station system itself), nobody holding it yet.
      const candidates = new Set([...stations].filter((id) => !owners.has(id)));
      for (const id of [...owned, ...stations]) for (const next of neighbours(id)) {
        if (!owners.has(next) && isNullsec(next)) candidates.add(next);
      }
      const added = [...candidates].filter((id) => !held.includes(id) && !allied.has(id) && capturable(id)).sort((a, b) => a - b);
      if (!added.length) continue;
      claims[corporationID] = [...held, ...added];
      lastExpansionAtMs.set(corporationID, nowMs);
      summary.claimed += added.length;
    }
  }
  const claimsChanged = JSON.stringify(claims) !== JSON.stringify(state.claims) ||
    JSON.stringify(operator) !== JSON.stringify(state.operator || {});
  if (options && options._deferSave === true) {
    return { summary, claims, operator, owners, claimsChanged };
  }
  if (claimsChanged) save({ claims, operator });
  summary.captureTargets = placeOperatorHubs(operator, owners);
  return summary;
}

// A few free capture targets per pass, for the operator's claims only.
function placeOperatorHubs(operator, owners) {
  let placed = 0;
  for (const systems of Object.values(operator || {})) {
    for (const systemID of systems) {
      if (placed >= 5) return placed;
      if (!owners.has(systemID) && ensureCaptureTarget(systemID)) placed += 1;
    }
  }
  return placed;
}

// A system the game lets anyone claim (no faction or special space).
function capturable(systemID) {
  try {
    const rules = require("../sovereignty/sovSystemRules");
    return typeof rules.isSovereigntyClaimableSolarSystem !== "function" || rules.isSovereigntyClaimableSolarSystem(systemID) !== false;
  } catch (_) { return true; }
}

async function reconcileClaimsDurable(bots = [], options = {}) {
  const prepared = reconcileClaims(bots, { ...(options || {}), _deferSave: true });
  const { summary, claims, operator, owners, claimsChanged } = prepared;
  if (claimsChanged) await saveDurable({ claims, operator });
  summary.captureTargets = placeOperatorHubs(operator, owners);
  return summary;
}

function structureHeadquarters(corporationID) {
  const structure = listStructures().find((entry) => entry &&
    !entry.destroyedAt && !entry.unanchoring && positiveID(entry.ownerCorpID || entry.ownerID) === corporationID);
  return structure ? positiveID(structure.structureID || structure.itemID) : 0;
}

// Director global maintenance: declare at most one territory war per pass.
async function declareTerritoryWars(bots = [], options = {}) {
  if (String(process.env.EVEJS_PLAYER_BOTS_TERRITORY_WARS ?? "1").trim() === "0") return { declared: false, reason: "disabled" };
  const pairs = contestedPairs();
  if (!pairs.length) return { declared: false, reason: "no-contested-claims" };
  const nowMs = typeof options.now === "function" ? options.now() : Date.now();
  const excluded = options.humanControlledBotIDs instanceof Set ? options.humanControlledBotIDs : new Set();
  const conflict = require("./playerBotStructureConflictWarRuntime");
  const wars = require("../corporation/warRuntimeState");
  for (const pair of pairs) {
    const key = pairKey(pair.left, pair.right);
    if (findWar(wars, pair.left, pair.right)) { lastWarAttempt.delete(key); continue; }
    if (allianceOf(pair.left) && allianceOf(pair.left) === allianceOf(pair.right)) {
      lastWarAttempt.set(key, { atMs: nowMs, reason: "same-alliance" });
      continue;
    }
    const previous = lastWarAttempt.get(key);
    if (previous && nowMs - previous.atMs < WAR_ATTEMPT_INTERVAL_MS) continue;
    let reason = "no-bot-run-claimant-with-war-headquarters";
    for (const [declarerID, targetID] of [[pair.left, pair.right], [pair.right, pair.left]]) {
      const headquartersID = structureHeadquarters(declarerID);
      if (!headquartersID) continue;
      const director = conflict.chooseWarDirector(bots, declarerID, excluded);
      if (!director) { reason = "no-corporation-war-director"; continue; }
      try {
        if (!await conflict.ensureWarTreasury(bots, declarerID, targetID, excluded)) { reason = "war-treasury-below-reserve"; continue; }
        await new (require("../corporation/corpRegistryRuntime"))().Handle_DeclareWarAgainst([targetID, headquartersID], director.session);
      } catch (error) {
        reason = String(error && error.message || error).slice(0, 120);
        continue;
      }
      const war = findWar(wars, declarerID, targetID);
      if (!war) { reason = "war-authority-did-not-confirm-declaration"; continue; }
      lastWarAttempt.delete(key);
      return { declared: true, warID: positiveID(war.warID), declaringCorporationID: declarerID, opposingCorporationID: targetID, systems: pair.systems };
    }
    lastWarAttempt.set(key, { atMs: nowMs, reason });
  }
  return { declared: false, reason: "no-declarable-territory-war" };
}

module.exports = {
  MAX_CLAIMS,
  systemsNearTerritory,
  claim,
  unclaim,
  getClaims,
  getOperatorClaims,
  getContested,
  getContestedSystemsForCorporation,
  getTerritoryWars,
  declareTerritoryWars,
  reconcileClaims,
  reconcileClaimsDurable,
  anchorSystems: (id) => [...anchorSystems(positiveID(id))],
  ownedSystems: (id) => [...ownedSystems(positiveID(id))],
  _testing: { reset: () => { cache = null; adjacency = null; cachedAnchorRows = null; cachedAnchorGen = null; cachedAnchorsMap = null; dockableTypeCache.clear(); reachCache.clear(); lastWarAttempt.clear(); lastExpansionAtMs.clear(); } },
};
