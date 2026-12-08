"use strict";

// Ansiblex networks (corporation markets phase 3; Luna, 2026-12-07): a bot
// alliance holding sovereignty links its systems with Ansiblex Jump Bridges,
// a pair at a time: two systems with Sovereignty Hubs, within 5 light years,
// that are at least MIN_SAVED gate jumps apart, the pair that saves the most
// jumps first. Each system holds one bridge (the game's limit). The
// alliance's lead corporation pays the market price of both bridges; the
// structures are placed by the sovereignty flex deployment the game uses
// (GM assistance: bots do not haul and anchor them by hand). Every alliance
// pilot then routes through them (playerBotSpaceRuntime.routeOptionsFor).
//
// Bounded: one pair per alliance per pass, a pass every PASS_MS, at most
// MAX_PAIRS pairs per alliance. Switch: EVEJS_PLAYER_BOTS_ANSIBLEX=0.

const lazy = (path) => () => require(path);
const deps = {
  sov: lazy("../sovereignty/sovState"),
  flex: lazy("../sovereignty/sovFlexStructures"),
  capacitor: lazy("../structure/structureJumpBridgeCapacitor"),
  corporations: lazy("../corporation/corporationState"),
  corpWallet: lazy("../corporation/corpWalletState"),
  space: lazy("./playerBotSpaceRuntime"),
  styles: lazy("./playerBotCorpShipStylesRuntime"),
  outfit: lazy("./playerBotGmOutfitRuntime"),
  story: lazy("./playerBotStoryRuntime"),
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
};

const ANSIBLEX_TYPE_ID = 35841;
const MAX_LY = 5;
const MIN_SAVED = 3;
const MAX_PAIRS = 8;
const PASS_MS = 30 * 60_000;
const MAX_SYSTEMS = 60;
const MAX_ROUTES = 40;
let lastPassAt = 0;
const stats = { pairs: 0, lastNote: "" };

const positive = (value) => { const n = Math.trunc(Number(value)); return Number.isSafeInteger(n) && n > 0 ? n : 0; };

function enabled() {
  return String((typeof process !== "undefined" && process.env && process.env.EVEJS_PLAYER_BOTS_ANSIBLEX) || "1").trim() !== "0";
}

// Systems of the alliance with a Sovereignty Hub: [{ systemID, corporationID, bridge }].
function hubSystems(allianceID) {
  let rows = [];
  try { rows = deps.sov().listAllianceSystems(allianceID) || []; } catch (_) { rows = []; }
  const out = [];
  for (const row of rows.slice(0, MAX_SYSTEMS)) {
    const systemID = positive(typeof row === "object" ? (row.solarSystemID || row.solarsystemID || row.systemID) : row);
    if (!systemID) continue;
    let state = null;
    try { state = deps.sov().getSystemState(systemID); } catch (_) { state = null; }
    if (!state || !positive(state.infrastructureHubID) || positive(state.allianceID) !== positive(allianceID)) continue;
    let bridges = [];
    try { bridges = deps.flex().listFlexStructuresByKind(systemID, "ansiblex") || []; } catch (_) { bridges = []; }
    out.push({ systemID, corporationID: positive(state.corporationID), bridge: bridges.length > 0 });
  }
  return out;
}

// The best new pair: free systems, within range, the most jumps saved.
function bestPair(systems) {
  const free = systems.filter((system) => !system.bridge);
  let best = null;
  // Light years are cheap; routes are not: at most MAX_ROUTES a pass.
  let routes = 0;
  for (let i = 0; i < free.length; i += 1) {
    for (let j = i + 1; j < free.length; j += 1) {
      const a = free[i];
      const b = free[j];
      let ly = Infinity;
      try {
        const distance = deps.capacitor().getClientLightYearDistance(a.systemID, b.systemID);
        ly = distance === null || distance === undefined ? Infinity : Number(distance);
      } catch (_) { ly = Infinity; }
      if (!Number.isFinite(ly) || ly > MAX_LY) continue;
      if (routes >= MAX_ROUTES) return best;
      routes += 1;
      let jumps = Infinity;
      try {
        const route = deps.space().findStargateRoute(a.systemID, b.systemID);
        jumps = route && route.success ? route.gates.length : Infinity;
      } catch (_) { jumps = Infinity; }
      if (!Number.isFinite(jumps) || jumps < MIN_SAVED) continue;
      if (!best || jumps > best.jumps) best = { a, b, jumps, ly };
    }
  }
  return best;
}

function priceOf(typeID) {
  try { return Number(deps.outfit().priceOf(typeID)) || 0; } catch (_) { return 0; }
}

// The corporation pays for both bridges; false when it cannot.
async function pay(corporationID, amount, text) {
  if (!(amount > 0)) return true;
  try {
    const wallet = deps.corpWallet();
    const balance = Number(wallet.getCorporationWalletBalance(corporationID, 1000)) || 0;
    if (balance * 0.8 < amount) return false;
    const result = typeof wallet.adjustCorporationWalletDivisionBalanceAsync === "function"
      ? await wallet.adjustCorporationWalletDivisionBalanceAsync(corporationID, 1000, -amount, { description: text },
        { source: "playerbot-ansiblex", idempotencyKey: `playerbots.ansiblex:${corporationID}:${deps.now()}` })
      : wallet.adjustCorporationWalletDivisionBalance(corporationID, 1000, -amount, { description: text });
    return Boolean(result && result.success !== false);
  } catch (_) { return false; }
}

function deploy(from, to, allianceID) {
  return deps.flex().deploySovereigntyFlexStructure(null, "ansiblex", {
    solarSystemID: from.systemID,
    allianceID,
    corporationID: from.corporationID,
    destinationSolarsystemID: to.systemID,
    reuseExisting: false,
  });
}

// One pass over the alliances of bot corporations (from the director's
// territory pass). Returns { pairs }.
async function tick(allianceIDs = [], now = deps.now(), options = {}) {
  if (!enabled()) return { pairs: 0, off: true };
  if (!options.force && now - lastPassAt < PASS_MS) return { pairs: 0 };
  lastPassAt = now;
  let pairs = 0;
  for (const allianceID of [...new Set(allianceIDs.map(positive).filter(Boolean))]) {
    const systems = hubSystems(allianceID);
    if (systems.length < 2) continue;
    if (systems.filter((system) => system.bridge).length >= MAX_PAIRS * 2) continue;
    const pair = bestPair(systems);
    if (!pair) continue;
    // Both systems must be held by bot corporations: a player's system never
    // gets a bridge it did not ask for.
    const payer = pair.a.corporationID;
    let isBot = false;
    try { isBot = deps.styles().isBotCorporation(payer) && deps.styles().isBotCorporation(pair.b.corporationID); } catch (_) { isBot = false; }
    if (!isBot) continue;
    const cost = priceOf(ANSIBLEX_TYPE_ID) * 2;
    if (!(await pay(payer, cost, "Ansiblex Jump Bridge pair"))) { stats.lastNote = `corporation ${payer} cannot pay for an Ansiblex pair`; continue; }
    let first = null;
    let second = null;
    try { first = deploy(pair.a, pair.b, allianceID); } catch (error) { first = { success: false, errorMsg: String(error && error.message || error) }; }
    if (first && first.success) {
      try { second = deploy(pair.b, pair.a, allianceID); } catch (error) { second = { success: false, errorMsg: String(error && error.message || error) }; }
    }
    if (!first || !first.success || !second || !second.success) {
      stats.lastNote = `Ansiblex pair ${pair.a.systemID}-${pair.b.systemID} refused: ${(first && first.errorMsg) || (second && second.errorMsg) || "unknown"}`;
      try { deps.logger().warn(`[PlayerBots] ${stats.lastNote}.`); } catch (_) { /* quiet */ }
      require("./playerBotFeatureLog").note("ansiblex", "refused", stats.lastNote, "warn");
      continue;
    }
    pairs += 1;
    stats.pairs += 1;
    require("./playerBotFeatureLog").note("ansiblex", "linked", `alliance ${allianceID}: ${pair.a.systemID} <-> ${pair.b.systemID} (${pair.jumps} jumps, ${pair.ly.toFixed(1)} ly)`);
    stats.lastNote = `Ansiblex pair ${pair.a.systemID}-${pair.b.systemID} (${pair.jumps} jumps saved)`;
    try { deps.logger().info(`[PlayerBots] Alliance ${allianceID} linked systems ${pair.a.systemID} and ${pair.b.systemID} with Ansiblex Jump Bridges (${pair.jumps} jumps, ${pair.ly.toFixed(1)} ly).`); } catch (_) { /* quiet */ }
    try {
      deps.story().record({ kind: "sovereignty", importance: 1, corporationIDs: [payer],
        text: `A new Ansiblex jump bridge links two systems of an alliance, cutting a ${pair.jumps}-jump trip to one.` });
    } catch (_) { /* no news */ }
  }
  return { pairs };
}

function summary() { return { ...stats }; }

module.exports = { enabled, tick, summary, _testing: { deps, bestPair, hubSystems, reset() { lastPassAt = 0; stats.pairs = 0; stats.lastNote = ""; } } };
