"use strict";

// Sovereignty Hubs for the systems a corporation claims (Luna, 2026-12-07).
//
// Automatic claims get no free hub (playerBotTerritoryClaimsRuntime): the
// corporation brings one, the way an alliance does.
//   1. A sovereignty pilot with nothing to capture takes a claimed system that
//      has no hub and gets one: bought on the market (the corporation pays
//      what it can above a reserve, the pilot the rest), or, when none is for
//      sale, put on the corporation's build queue for its builders.
//   2. A hub is 60,000 m³: a corporation freighter pilot (a trade pilot whose
//      ship holds it) is handed the hub where it is, flies it to the claimed
//      system, warps to the sun and launches it there through the game's own
//      structure deployment (it becomes a neutral hub).
//   3. The sovereignty pilots then capture it by Entosis
//      (playerBotSovereigntyRuntime's neutral-hub objectives).
// Sovereignty belongs to an alliance: a corporation without one is skipped.
// Progress is kept per corporation in the playerBots table (/_sovHubs).
//
// EVEJS_PLAYER_BOTS_SOV_HUBS=0 turns it off.

const HUB_TYPE_ID = 32458;
const STORE_PATH = "/_sovHubs";
const MAX_IN_FLIGHT_PER_CORP = 2;
const DISPATCH_EVERY_MS = 60_000;
const RECORD_TTL_MS = 3 * 24 * 60 * 60_000;
const LAUNCH_RANGE_METERS = 150_000;
const CORP_RESERVE_SHARE = 0.2;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  territory: lazy("./playerBotTerritoryClaimsRuntime"),
  sovState: lazy("../sovereignty/sovState"),
  hubPlacement: lazy("../sovereignty/sovHubPlacement"),
  corporations: lazy("../corporation/corporationState"),
  corpRuntime: lazy("../corporation/corporationRuntimeState"),
  bots: lazy("./playerBotRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  economy: lazy("./playerBotEconomyRuntime"),
  industry: lazy("./playerBotIndustryChainRuntime"),
  outfit: lazy("./playerBotGmOutfitRuntime"),
  itemStore: lazy("../inventory/itemStore"),
  registry: lazy("../inventory/itemTypeRegistry"),
  characters: lazy("../character/characterState"),
  wallet: lazy("../account/walletState"),
  corpWallet: lazy("../corporation/corpWalletState"),
  corpEconomy: lazy("./playerBotCorpEconomyRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  logger: lazy("../../utils/logger"),
  now: () => Date.now(),
};

let state = null;
let lastDispatchAt = 0;
const stats = { bought: 0, queued: 0, handed: 0, launched: 0, waitingForFreighter: 0, lastNote: "" };

function hangarFlag() {
  try { return Number(deps.itemStore().ITEM_FLAGS.HANGAR) || 4; } catch (_) { return 4; }
}

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String((typeof process !== "undefined" && process.env && process.env.EVEJS_PLAYER_BOTS_SOV_HUBS) || "1").trim() !== "0";
}

function load() {
  if (state) return state;
  state = { nextID: 1, hubs: [] };
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", STORE_PATH);
    if (result && result.success && result.data && typeof result.data === "object") {
      state = { nextID: positive(result.data.nextID) || 1, hubs: Array.isArray(result.data.hubs) ? result.data.hubs : [] };
    }
  } catch (_) { /* fresh */ }
  return state;
}

function save() {
  try { deps.repo().write("playerBots", STORE_PATH, load()); } catch (_) { /* kept in memory, written next time */ }
}

function note(text) {
  stats.lastNote = String(text).slice(0, 200);
}

function allianceOf(corporationID) {
  try { return positive((deps.corporations().getCorporationRecord(positive(corporationID)) || {}).allianceID); } catch (_) { return 0; }
}

// A system that already has a Sovereignty Hub (anyone's), or someone's sovereignty.
function hasHub(systemID) {
  try {
    const system = deps.sovState().getSystemState(positive(systemID));
    if (!system) return false;
    if (positive(system.infrastructureHubID) || positive(system.allianceID) || positive(system.corporationID)) return true;
    return (Array.isArray(system.structures) ? system.structures : []).some((structure) => Number(structure && structure.typeID) === HUB_TYPE_ID);
  } catch (_) { return false; }
}

function openRecords(corporationID) {
  return load().hubs.filter((entry) => entry.corporationID === positive(corporationID) && !["launched", "failed"].includes(entry.status));
}

// Claimed systems of the corporation still waiting for a hub: the automatic
// claims (the operator's get a free one) with no hub, no sovereignty and no
// hub on its way.
function systemsNeedingHub(corporationID) {
  const corp = positive(corporationID);
  let claims = [];
  let operator = [];
  try {
    const territory = deps.territory();
    claims = (territory.getClaims()[corp] || []).map(positive);
    operator = typeof territory.getOperatorClaims === "function" ? (territory.getOperatorClaims()[corp] || []).map(positive) : [];
  } catch (_) { return []; }
  const coming = new Set(openRecords(corp).map((entry) => entry.systemID));
  return claims.filter((systemID) => systemID && !operator.includes(systemID) && !coming.has(systemID) && !hasHub(systemID));
}

// The hub job for a sovereignty pilot with nothing to capture, or null.
// Pilots buying a hub right now, per corporation: characterID -> { systemID,
// until }. Records only exist once a hub is bought or queued, so without
// this every idle sovereignty pilot set off to buy one (69 at once in one
// corporation).
const buyers = new Map();
const BUYER_MS = 3 * 60 * 60_000;
function buyersOf(corporationID) {
  const corp = positive(corporationID);
  if (!buyers.has(corp)) buyers.set(corp, new Map());
  const list = buyers.get(corp);
  const now = deps.now();
  for (const [id, entry] of list) if (entry.until <= now) list.delete(id);
  return list;
}
// Holds (or takes) a buying slot for this pilot; false when the corporation
// already has its pilots on it.
function claimBuyer(corporationID, characterID, systemID) {
  const list = buyersOf(corporationID);
  const id = positive(characterID);
  const held = list.get(id);
  if (held) { held.until = deps.now() + BUYER_MS; return true; }
  if (list.size + openRecords(corporationID).length >= MAX_IN_FLIGHT_PER_CORP) return false;
  list.set(id, { systemID: positive(systemID), until: deps.now() + BUYER_MS });
  return true;
}
function releaseBuyer(corporationID, characterID) {
  buyersOf(corporationID).delete(positive(characterID));
}

function planFor(bot) {
  if (!enabled() || !bot) return null;
  const corp = positive(bot.corporationID);
  if (!corp || !allianceOf(corp)) return null;
  const list = buyersOf(corp);
  if (list.size + openRecords(corp).length >= MAX_IN_FLIGHT_PER_CORP) return null;
  const taken = new Set([...list.values()].map((entry) => entry.systemID));
  const systemID = systemsNeedingHub(corp).find((id) => !taken.has(positive(id))) || 0;
  if (!systemID || !claimBuyer(corp, bot.characterID, systemID)) return null;
  return { kind: "sov-hub", systemID };
}

function priceOf(typeID) {
  try { return Number(deps.outfit().priceOf(typeID)) || 0; } catch (_) { return 0; }
}

// The corporation's offices and the hubs it holds in them.
function officesOf(corporationID) {
  try {
    const offices = deps.corpRuntime().getCorporationOffices(positive(corporationID)) || [];
    return Array.isArray(offices) ? offices : Object.values(offices);
  } catch (_) { return []; }
}
function officeLocation(office) {
  return office ? positive(office.officeID) || positive(office.officeFolderID) || positive(office.itemID) : 0;
}
function corporationHub(corporationID, taken = new Set()) {
  for (const office of officesOf(corporationID)) {
    const location = officeLocation(office);
    if (!location) continue;
    let stacks = [];
    try { stacks = deps.itemStore().listContainerItems(positive(corporationID), location, null) || []; } catch (_) { stacks = []; }
    const hub = stacks.find((stack) => Number(stack.typeID) === HUB_TYPE_ID && !taken.has(positive(stack.itemID)));
    if (hub) return { itemID: positive(hub.itemID), stationID: positive(office.stationID) };
  }
  return null;
}

function newRecord(fields) {
  const all = load();
  const entry = { id: all.nextID++, status: "new", at: deps.now(), updatedAt: deps.now(), ...fields };
  all.hubs.push(entry);
  save();
  return entry;
}

function update(entry, fields) {
  Object.assign(entry, fields, { updatedAt: deps.now() });
  save();
  return entry;
}

// The corporation pays what it can above its reserve: into the pilot's
// wallet, as the pilot's debt (playerBotCorpEconomyRuntime).
async function fundFromCorporation(bot, amount, reason) {
  const corp = positive(bot.corporationID);
  const id = positive(bot.characterID);
  if (!corp || !(amount >= 1)) return 0;
  try {
    const corpWallet = deps.corpWallet();
    const balance = Number(corpWallet.getCorporationWalletBalance(corp, 1000)) || 0;
    const take = Math.round(Math.min(amount, Math.max(0, balance * (1 - CORP_RESERVE_SHARE))) * 100) / 100;
    if (!(take >= 1)) return 0;
    const debit = typeof corpWallet.adjustCorporationWalletDivisionBalanceAsync === "function"
      ? await corpWallet.adjustCorporationWalletDivisionBalanceAsync(corp, 1000, -take, { description: reason.slice(0, 100) },
        { source: "playerbot-sov-hub", idempotencyKey: `playerbots.sov-hub-corp:${corp}:${id}:${deps.now()}` })
      : corpWallet.adjustCorporationWalletDivisionBalance(corp, 1000, -take, { description: reason.slice(0, 100) });
    if (!debit || debit.success === false) return 0;
    const wallet = deps.wallet();
    const credit = typeof wallet.adjustCharacterBalanceAsync === "function"
      ? await wallet.adjustCharacterBalanceAsync(id, take, { description: reason.slice(0, 100) },
        { source: "playerbot-sov-hub", idempotencyKey: `playerbots.sov-hub:${id}:${deps.now()}` })
      : wallet.adjustCharacterBalance(id, take, { description: reason.slice(0, 100) });
    if (!credit || credit.success === false) return 0;
    try { deps.corpEconomy().addPilotDebt(corp, id, take, reason); } catch (_) { /* tracking */ }
    return take;
  } catch (_) { return 0; }
}

// ------------------------------------------------------- the buying pilot

// Stages: source (market or build queue), to-market, buy.
async function advanceSupply(operation, bot, kit) {
  const corp = positive(operation.corporationID || bot.corporationID);
  const systemID = positive(operation.targetSystemID);
  const done = (text) => { releaseBuyer(corp, bot.characterID); return kit.finish(operation, text); };
  if (!enabled()) return done("Sovereignty Hub supply is switched off.");
  if (!systemID || hasHub(systemID)) return done(`System ${systemID} has a hub already.`);
  // One or two pilots per corporation buy hubs; the rest stand down.
  if (!claimBuyer(corp, bot.characterID, systemID)) {
    require("./playerBotFeatureLog").note("sov-hub", "stand-down", `${bot.characterName} (corporation ${corp})`);
    return kit.finish(operation, "Corpmates are already getting the corporation's Sovereignty Hubs.");
  }
  if (operation.stage === "source") {
    // Built by the corporation already: a freighter takes it from the office.
    const taken = new Set(load().hubs.map((entry) => positive(entry.itemID)).filter(Boolean));
    const stocked = corporationHub(corp, taken);
    if (stocked) {
      newRecord({ corporationID: corp, systemID, status: "ready", itemID: stocked.itemID, stationID: stocked.stationID, ownerID: corp, source: "corporation" });
      return done(`A Sovereignty Hub is in the corporation's hangar at ${stocked.stationID}; a corporation freighter takes it to ${systemID}.`);
    }
    let sellers = [];
    try { sellers = deps.economy().findSellStationsForPackage([{ typeID: HUB_TYPE_ID, quantity: 1 }]) || []; } catch (_) { sellers = []; }
    if (!sellers.length) {
      // None for sale: the corporation's builders make one.
      const queued = openRecords(corp).some((entry) => entry.status === "queued");
      if (!queued) {
        let result = null;
        try { result = deps.industry().queueAdd(corp, String(HUB_TYPE_ID), 1, { setBy: "sovereignty", why: `Sovereignty Hub for claimed system ${systemID}` }); } catch (error) { result = { success: false, message: error.message }; }
        if (!result || !result.success) return kit.block(operation, "blocked", `No Sovereignty Hub is for sale and the corporation cannot queue one: ${(result && result.message) || "unknown"}.`);
        newRecord({ corporationID: corp, systemID, status: "queued", source: "build" });
        stats.queued += 1;
      }
      require("./playerBotFeatureLog").note("sov-hub", "queued-build", `corporation ${corp} for system ${systemID}`);
      return done(`No Sovereignty Hub is for sale; one is on the corporation's build queue for system ${systemID}.`);
    }
    let stationID = 0;
    try { stationID = positive(deps.operations().findUpgradeMarketStation(bot, { hullTypeID: HUB_TYPE_ID, moduleTypeIDs: [] })); } catch (_) { stationID = 0; }
    stationID ||= positive(sellers[0].stationID);
    const cost = priceOf(HUB_TYPE_ID) * 1.1;
    const funded = await fundFromCorporation(bot, cost, `Sovereignty Hub for ${systemID}`);
    operation.marketStationID = stationID;
    operation.stage = "to-market";
    kit.record(operation, `Buying a Sovereignty Hub at ${stationID} for claimed system ${systemID}${funded ? ` (the corporation put in ${Math.round(funded).toLocaleString("en-US")} ISK)` : ""}.`);
    kit.save(operation);
  }
  if (operation.stage === "to-market") {
    const step = await kit.travelToStation(operation, bot, positive(operation.marketStationID));
    if (step) return step;
    operation.stage = "buy";
    kit.save(operation);
  }
  if (operation.stage === "buy") {
    const stationID = positive(operation.marketStationID);
    const held = kit.inventory.listHangar(bot, stationID, HUB_TYPE_ID)[0];
    if (!held) {
      // The market buy spends against the operation's limit: one hub at the
      // going price plus a margin (without it the quantity came out empty).
      operation.spent = Number(operation.spent) || 0;
      const price = priceOf(HUB_TYPE_ID);
      operation.maxSpend = Math.max(Number(operation.maxSpend) || 0, operation.spent + Math.min(1_000_000_000, price > 0 ? Math.ceil(price * 1.25) : 1_000_000_000));
      const bought = await kit.buyMarketUnits(operation, bot, HUB_TYPE_ID, 1, stationID);
      if (bought && bought.review) return kit.block(operation, "review", bought.review);
      if (bought && bought.unavailable && positive(bought.sourceStationID) && positive(bought.sourceStationID) !== stationID) {
        operation.marketStationID = positive(bought.sourceStationID);
        operation.stage = "to-market";
        operation.routeTaskID = null;
        kit.record(operation, `The hub is for sale at ${operation.marketStationID} instead.`);
        kit.save(operation);
        return { delayMs: 5_000 };
      }
      if (!bought || bought.error || bought.unavailable || Number(bought.bought) < 1) {
        require("./playerBotFeatureLog").note("sov-hub", "buy-failed", `${bot.characterName} at ${stationID}: ${(bought && bought.error) || "none for sale or not enough ISK"}`, "warn");
        return kit.block(operation, "holding", `Could not buy a Sovereignty Hub at ${stationID}: ${(bought && bought.error) || "none for sale or not enough ISK"}.`);
      }
    }
    const hub = kit.inventory.listHangar(bot, stationID, HUB_TYPE_ID)[0];
    if (!hub) return kit.block(operation, "review", `A Sovereignty Hub purchase at ${stationID} was reported but none is in the hangar.`);
    newRecord({ corporationID: corp, systemID, status: "ready", itemID: positive(hub.itemID), stationID, ownerID: positive(bot.characterID), source: "market" });
    stats.bought += 1;
    try { dispatch(deps.now(), { force: true }); } catch (_) { /* next pass */ }
    require("./playerBotFeatureLog").note("sov-hub", "bought", `${bot.characterName} for system ${systemID} at ${stationID}`);
    return done(`Bought a Sovereignty Hub at ${stationID}; a corporation freighter takes it to claimed system ${systemID}.`);
  }
  return kit.block(operation, "blocked", `Unknown Sovereignty Hub stage ${operation.stage}.`);
}

// --------------------------------------------------- the freighter pilot

function cargoCapacityOf(typeID) {
  try { return Number((deps.registry().resolveItemByTypeID(positive(typeID)) || {}).capacity) || 0; } catch (_) { return 0; }
}
function hubVolume() {
  try { return Number((deps.registry().resolveItemByTypeID(HUB_TYPE_ID) || {}).volume) || 60_000; } catch (_) { return 60_000; }
}

// A trade pilot of the corporation whose ship holds a hub and who is free.
function findFreighter(corporationID, stationID) {
  const operations = deps.operations();
  const volume = hubVolume();
  const station = positive(stationID);
  let best = null;
  for (const bot of deps.bots().listBots()) {
    if (positive(bot.corporationID) !== positive(corporationID) || bot.specialty !== "trade" || bot.status === "paused") continue;
    const record = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
    if (cargoCapacityOf(record.shipTypeID) + 1e-9 < volume) continue;
    let refusal = null;
    try { refusal = operations.assertCanStart(bot); } catch (_) { refusal = "busy"; }
    if (refusal) continue;
    const here = positive(record.stationID || record.structureID) === station ? 0 : 1;
    if (!best || here < best.here) best = { bot, here };
    if (best.here === 0) break;
  }
  return best && best.bot;
}

// Hand the hub to the freighter pilot where it lies, then start the trip.
function handOver(entry, freighter) {
  const itemStore = deps.itemStore();
  const haulerID = positive(freighter.characterID);
  if (positive(entry.ownerID) !== haulerID) {
    const flagID = hangarFlag();
    const moved = itemStore.transferItemToOwnerLocationIdempotent(positive(entry.itemID), haulerID, positive(entry.stationID), flagID, null, {
      receiptKey: `playerbot-sov-hub:${entry.id}:${haulerID}`,
      fingerprint: { itemID: positive(entry.itemID), characterID: haulerID, locationID: positive(entry.stationID), flagID },
    });
    if (!moved || moved.success === false) return { success: false, message: (moved && moved.errorMsg) || "the hub could not be handed over" };
    entry.ownerID = haulerID;
  }
  const started = deps.operations().startSovHubDelivery(freighter.characterName, {
    recordID: entry.id, itemID: positive(entry.itemID), stationID: positive(entry.stationID), systemID: positive(entry.systemID),
  });
  if (!started || !started.success) return { success: false, message: (started && started.message) || "the delivery could not start" };
  update(entry, { status: "delivering", haulerID });
  stats.handed += 1;
  return { success: true };
}

// Every minute: built hubs are picked up, ready hubs go to a freighter,
// finished trips are closed.
function dispatch(now = deps.now(), options = {}) {
  if (!enabled()) return null;
  if (!options.force && now - lastDispatchAt < DISPATCH_EVERY_MS) return null;
  lastDispatchAt = now;
  const all = load();
  let changed = false;
  let waiting = 0;
  const taken = new Set(all.hubs.map((entry) => positive(entry.itemID)).filter(Boolean));
  for (const entry of all.hubs) {
    if (["launched", "failed"].includes(entry.status)) continue;
    if (hasHub(entry.systemID) && entry.status !== "delivering") { update(entry, { status: "launched" }); changed = true; continue; }
    if (entry.status === "queued") {
      const built = corporationHub(entry.corporationID, taken);
      if (built) {
        taken.add(built.itemID);
        update(entry, { status: "ready", itemID: built.itemID, stationID: built.stationID, ownerID: entry.corporationID });
        changed = true;
      }
      continue;
    }
    if (entry.status === "delivering") {
      let operation = null;
      try { operation = deps.operations().getOperation(positive(entry.haulerID)); } catch (_) { operation = null; }
      const live = operation && operation.kind === "sov-hub-delivery" && positive(operation.recordID) === entry.id &&
        ["active", "holding", "review"].includes(operation.status);
      if (live) continue;
      if (hasHub(entry.systemID)) { update(entry, { status: "launched" }); stats.launched += 1; changed = true; continue; }
      // The trip ended without a launch: the hub is still the freighter's; try again.
      const item = deps.itemStore().findItemById(positive(entry.itemID));
      if (!item) { update(entry, { status: "failed", why: "the hub is gone" }); changed = true; continue; }
      // In a hangar: where it lies. Still aboard: where the freighter is docked.
      const hauler = deps.characters().getCharacterRecord(positive(item.ownerID)) || {};
      const stationID = Number(item.flagID) === hangarFlag() ? positive(item.locationID) : positive(hauler.stationID || hauler.structureID);
      if (!stationID) continue; // the freighter is in space: next pass
      update(entry, { status: "ready", ownerID: positive(item.ownerID), stationID });
      changed = true;
    }
    if (entry.status === "ready") {
      const freighter = findFreighter(entry.corporationID, entry.stationID);
      if (!freighter) { waiting += 1; continue; }
      const result = handOver(entry, freighter);
      if (!result.success) note(`Hub ${entry.id}: ${result.message}`);
      changed = true;
    }
  }
  // Old finished records are dropped.
  const before = all.hubs.length;
  all.hubs = all.hubs.filter((entry) => !["launched", "failed"].includes(entry.status) || now - Number(entry.updatedAt || 0) < RECORD_TTL_MS);
  if (all.hubs.length !== before) changed = true;
  stats.waitingForFreighter = waiting;
  if (changed) save();
  return { waiting };
}

// Stages: to-source, load, to-system, launch, return.
async function advanceDelivery(operation, bot, kit) {
  const itemStore = deps.itemStore();
  const systemID = positive(operation.targetSystemID);
  const itemID = positive(operation.itemID);
  const entry = load().hubs.find((row) => row.id === positive(operation.recordID));
  const close = (status, why) => { if (entry) update(entry, { status, ...(why ? { why } : {}) }); };
  if (hasHub(systemID) && operation.stage !== "return") {
    close("launched");
    operation.stage = "return";
    kit.record(operation, `System ${systemID} has its Sovereignty Hub.`);
    kit.save(operation);
  }
  if (operation.stage === "to-source") {
    const step = await kit.travelToStation(operation, bot, positive(operation.sourceStationID));
    if (step) return step;
    operation.stage = "load";
    kit.save(operation);
  }
  if (operation.stage === "load") {
    const hub = itemStore.findItemById(itemID);
    const session = kit.space.getActorSession(bot);
    if (!hub || positive(hub.ownerID) !== positive(bot.characterID)) return kit.block(operation, "review", `Sovereignty Hub ${itemID} is no longer this pilot's.`);
    if (positive(hub.locationID) !== positive(session.shipID)) {
      if (kit.inventory.getCargoBayFree(bot) + 1e-9 < kit.inventory.getUnitVolume(hub)) kit.inventory.unloadCargo(bot);
      const loaded = kit.inventory.loadToCargo(bot, itemID);
      const after = itemStore.findItemById(itemID);
      if (!loaded || !loaded.success || !after || positive(after.locationID) !== positive(session.shipID)) {
        return kit.block(operation, "holding", `Could not load Sovereignty Hub ${itemID}: ${(loaded && loaded.message) || "it does not fit"}.`);
      }
    }
    operation.stage = "to-system";
    kit.record(operation, `Loaded the Sovereignty Hub for system ${systemID}.`);
    kit.save(operation);
  }
  if (operation.stage === "to-system") {
    const step = kit.travelToSystem(operation, bot, systemID);
    if (step) return step;
    operation.stage = "launch";
    kit.save(operation);
  }
  if (operation.stage === "launch") {
    const location = kit.space.getSpaceState(bot);
    if (!location.inSpace) {
      const undocked = kit.space.undock(bot, { allowOverCapacityDeparture: true });
      if (!undocked.success) return undocked.capacityQueued ? { delayMs: 15_000 } : kit.block(operation, "holding", undocked.message);
      return { delayMs: 15_000 };
    }
    if (location.busy || positive(location.systemID) !== systemID) return { delayMs: 15_000 };
    const point = deps.hubPlacement().getHubSunWarpInPoint(systemID);
    if (!point) return kit.block(operation, "blocked", `System ${systemID} has no sun to anchor a hub at.`);
    const attached = kit.space.getActorSpace(bot);
    const ship = attached && attached.scene && attached.scene.getShipEntityForSession(attached.session);
    const distance = ship && ship.position ? Math.hypot(ship.position.x - point.x, ship.position.y - point.y, ship.position.z - point.z) : Infinity;
    if (distance > LAUNCH_RANGE_METERS) {
      if (operation.warpOrderedAt && deps.now() - Number(operation.warpOrderedAt) < 120_000) return { delayMs: 10_000 };
      const warp = kit.space.warpToPoint(bot, point);
      if (!warp.success) return kit.block(operation, "holding", `Could not warp to the sun of ${systemID}: ${warp.message}.`);
      operation.warpOrderedAt = deps.now();
      kit.save(operation);
      return { delayMs: 15_000 };
    }
    try {
      const DeploymentService = require("../structure/structureDeploymentService");
      // A few kilometres off the ship, on the sun's warp-in grid.
      new DeploymentService().Handle_Anchor([itemID, 5_000, 5_000, 0, null, "Sovereignty Hub", "", null, null, null], attached.session, {});
    } catch (error) {
      if (!hasHub(systemID)) {
        return kit.block(operation, "holding", `The Sovereignty Hub launch in ${systemID} was refused: ${kit.space.describeError(error)}.`);
      }
    }
    // The launch is only done when the system shows the hub. A refused or
    // pending launch stays this freighter's delivery: the hub is aboard.
    if (!hasHub(systemID)) {
      require("./playerBotFeatureLog").note("sov-hub", "launch-pending", `system ${systemID}`, "warn");
      return kit.block(operation, "holding", `The Sovereignty Hub launch in ${systemID} was accepted but no hub shows there yet; it is checked again.`);
    }
    close("launched");
    stats.launched += 1;
    operation.stage = "return";
    kit.record(operation, `Launched the Sovereignty Hub at the sun of ${systemID}; the sovereignty pilots capture it by Entosis.`);
    kit.save(operation);
    return { delayMs: 5_000 };
  }
  if (operation.stage === "return") {
    const home = positive(operation.homeStationID);
    if (home) {
      const step = await kit.travelToStation(operation, bot, home);
      if (step) return step;
    }
    require("./playerBotFeatureLog").note("sov-hub", "launched", `${bot.characterName} in system ${systemID}`);
    return kit.finish(operation, `Delivered and launched the Sovereignty Hub for ${systemID}.`);
  }
  return kit.block(operation, "blocked", `Unknown hub delivery stage ${operation.stage}.`);
}

function status() {
  const all = load();
  const counts = {};
  for (const entry of all.hubs) counts[entry.status] = (counts[entry.status] || 0) + 1;
  return { enabled: enabled(), ...stats, counts };
}

module.exports = {
  HUB_TYPE_ID,
  enabled,
  planFor,
  systemsNeedingHub,
  advanceSupply,
  advanceDelivery,
  dispatch,
  status,
  _testing: { deps, stats, hasHub, corporationHub, findFreighter, handOver, reset() { state = null; lastDispatchAt = 0; }, state: () => load() },
};
