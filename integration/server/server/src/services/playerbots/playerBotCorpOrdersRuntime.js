"use strict";

// Standing orders: up to three lasting goals per bot corporation ("expand our
// borders", "work on industry tasks"), set on the dashboard or by the brain's
// hourly pass over each corporation. They replace the corporation's founding
// specialty as what shapes it:
//   - the job mix: every bot corporation keeps at least one pilot in every
//     job (trade, industry, planetary, security or piracy, sovereignty,
//     exploration) and
//     shares the rest by weight, each order adding weight to its jobs
//     (playerBotCorpMixRuntime);
//   - the work order: an order's kinds of work come right after a pilot's
//     own job (playerBotWorkPriorityRuntime);
//   - the brain: orders are part of every pilot's prompt and of the
//     corporation's hourly review;
//   - raids: the "raid" order sends raids hourly (playerBotGangRuntime).
// Balance over focus: an order adds weight but never empties a job.
//
// The founding specialty only seeds a corporation's first order, once.
// Orders you set on the dashboard are locked: the brain leaves them alone.
// Player corporations get no orders.

const TABLE = "playerBots";
const PATH = "/_corporationStandingOrders";
const MAX_ORDERS = 3;
const BRAIN_MIN_AGE_MS = 6 * 60 * 60_000; // a brain order stays at least this long
const BRAIN_REVIEW_MS = 60 * 60_000;

// Jobs every bot corporation staffs. "combat" is security for lawful
// corporations and piracy for pirate ones.
const JOBS = Object.freeze(["trade", "industry", "planetary", "combat", "sovereignty", "exploration"]);
// Starting weight of each job before orders and priorities add theirs.
// Exploration is a small trade: a few scouts serve a whole corporation.
const BASE_WEIGHTS = Object.freeze({ exploration: 0.5 });

const ORDERS = Object.freeze({
  expand: { label: "Expand our borders", jobs: { sovereignty: 2, combat: 1 }, kinds: ["sovereignty", "combat"], priorities: ["sovereignty", "stations"] },
  industry: { label: "Work on industry tasks", jobs: { industry: 2, trade: 0.5 }, kinds: ["industry", "mining"], priorities: ["economy", "stations"] },
  economy: { label: "Grow the economy", jobs: { trade: 1, planetary: 1, industry: 1 }, kinds: ["mining", "trade", "planetary"], priorities: ["economy"] },
  trade: { label: "Run the markets", jobs: { trade: 2 }, kinds: ["trade"], priorities: ["logistics"] },
  planetary: { label: "Develop our planets", jobs: { planetary: 2 }, kinds: ["planetary"], priorities: ["planetary"] },
  defend: { label: "Defend our space", jobs: { combat: 2 }, kinds: ["combat"], priorities: ["security", "patrols"] },
  raid: { label: "Raid our rivals", jobs: { combat: 2 }, kinds: ["combat"], priorities: ["wars", "patrols"] },
  fleet: { label: "Build up the fleet", jobs: { combat: 1, industry: 1 }, kinds: ["combat", "industry"], priorities: ["ships", "security"] },
  stations: { label: "Build and hold stations", jobs: { industry: 1, sovereignty: 1 }, kinds: ["industry", "sovereignty"], priorities: ["stations"] },
  explore: { label: "Chart the unknown", jobs: { exploration: 2, industry: 0.5 }, kinds: ["exploration"], priorities: ["exploration"] },
});

// The order a corporation founded for a specialty starts with.
const SEED = Object.freeze({
  trade: "trade", industry: "industry", planetary: "planetary", security: "defend", piracy: "raid", sovereignty: "expand",
});

// Words in a free-text order that point to a catalog order.
const KEYWORDS = Object.freeze([
  [/explor|wormhole|\bscan|probe|hack|relic|data site|chart/i, "explore"],
  [/border|expan|territor|sov|claim|conquer/i, "expand"],
  [/industr|manufactur|build(?! up the fleet)|produc|refin/i, "industry"],
  [/econom|profit|isk|money|wealth|mine|mining/i, "economy"],
  [/market|trade|haul|logistic|sell|buy/i, "trade"],
  [/planet|\bpi\b|colon/i, "planetary"],
  [/defen|protect|guard|patrol|secur/i, "defend"],
  [/raid|attack|hunt|war|gank|pirat/i, "raid"],
  [/fleet|ships|doctrine|arm/i, "fleet"],
  [/station|structure|citadel|astrahus|fortizar/i, "stations"],
]);

let repo = null;
let cached = null;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function getRepo() {
  if (!repo) repo = require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
  return repo;
}

function readState() {
  if (cached) return cached;
  try {
    const store = getRepo();
    store.ensureTable(TABLE);
    const result = store.read(TABLE, PATH);
    cached = result.success && result.data && typeof result.data === "object" ? result.data : {};
  } catch (_) { cached = {}; }
  return cached;
}

function saveState(state) {
  cached = state;
  try {
    const store = getRepo();
    store.ensureTable(TABLE);
    const kept = Object.fromEntries(Object.entries(state).filter(([, entry]) => !(entry && entry.unmanaged)));
    const result = store.write(TABLE, PATH, kept);
    if (!result.success) throw new Error(result.errorMsg || "write failed");
  } catch (_) { /* kept in memory; written again on the next change */ }
}

// The catalog order a free-text order means, or "".
function classify(text) {
  const value = String(text || "").trim();
  if (Object.hasOwn(ORDERS, value)) return value;
  for (const [pattern, id] of KEYWORDS) if (pattern.test(value)) return id;
  return "";
}

function normalizeOrder(input, setBy) {
  const raw = typeof input === "string" ? { text: input } : (input && typeof input === "object" ? input : {});
  const id = Object.hasOwn(ORDERS, String(raw.id || "")) ? String(raw.id) : classify(raw.text || raw.id);
  // A catalog id given as the text ("expand") shows as its label.
  const given = String(raw.text || "").trim();
  const text = String(id && (!given || Object.hasOwn(ORDERS, given)) ? ORDERS[id].label : given).replace(/\s+/g, " ").trim().slice(0, 120);
  if (!text) return null;
  return { id, text, setBy, locked: setBy === "dashboard", at: new Date().toISOString() };
}

// Bot corporations only: founded by Playerbots, not deleted.
function managedSpecialty(corporationID) {
  try {
    const record = require("../corporation/corporationState").getCorporationRecord(positive(corporationID));
    const match = /^evejs-playerbots:([a-z]+)(?::|$)/.exec(String(record && record.foundingOperationID || ""));
    return match && !record.deleted ? match[1] : "";
  } catch (_) { return ""; }
}

function entryFor(corporationID) {
  const id = positive(corporationID);
  const state = readState();
  let entry = state[String(id)];
  if (!entry) {
    // The founding specialty seeds the first order, once.
    const specialty = managedSpecialty(id);
    const seed = SEED[specialty];
    // Player corporations: remembered (in memory only) so the director's
    // per-pilot rank does not look the corporation up again.
    if (!seed) { state[String(id)] = { orders: [], unmanaged: true }; return state[String(id)]; }
    entry = { orders: [{ id: seed, text: ORDERS[seed].label, setBy: "founding", locked: false, at: new Date().toISOString() }], seededFrom: specialty };
    saveState({ ...state, [String(id)]: entry });
  }
  return entry;
}

function getOrders(corporationID) {
  return (entryFor(corporationID).orders || []).slice(0, MAX_ORDERS)
    .map((order) => (order && order.id && Object.hasOwn(ORDERS, String(order.text)) ? { ...order, text: ORDERS[order.id].label } : order));
}

function hasOrder(corporationID, orderID) {
  return getOrders(corporationID).some((order) => order.id === orderID);
}

// Dashboard: replace a corporation's orders (locked against the brain).
function setOrders(corporationID, inputs) {
  const id = positive(corporationID);
  if (!id) return { success: false, message: "A corporation is required." };
  if (!managedSpecialty(id)) return { success: false, message: "Standing orders are for bot corporations only." };
  const list = (Array.isArray(inputs) ? inputs : [inputs]).map((input) => normalizeOrder(input, "dashboard")).filter(Boolean);
  if (list.length > MAX_ORDERS) return { success: false, message: `At most ${MAX_ORDERS} standing orders per corporation.` };
  const state = { ...readState() };
  state[String(id)] = { ...(state[String(id)] || {}), orders: list, unmanaged: false, updatedAt: new Date().toISOString() };
  saveState(state);
  return { success: true, message: list.length ? `Standing orders: ${list.map((order) => order.text).join("; ")}.` : "Standing orders cleared.", orders: list };
}

function clearOrders(corporationID) {
  return setOrders(corporationID, []);
}

// The brain's hourly review: it may replace unlocked orders it set more than
// six hours ago (or founding ones), keeping locked ones and the limit of three.
function applyBrainOrders(corporationID, inputs, now = Date.now()) {
  const id = positive(corporationID);
  if (!id || !managedSpecialty(id)) return { success: false, message: "not a bot corporation" };
  const entry = entryFor(id);
  if (now - Number(entry.brainAt || 0) < BRAIN_REVIEW_MS * 0.9) return { success: false, message: "reviewed less than an hour ago" };
  const keep = (entry.orders || []).filter((order) => order.locked ||
    (order.setBy === "brain" && now - Date.parse(order.at || 0) < BRAIN_MIN_AGE_MS));
  const proposed = (Array.isArray(inputs) ? inputs : []).map((input) => normalizeOrder(input, "brain")).filter((order) => order && order.id)
    .filter((order) => !keep.some((kept) => kept.id === order.id));
  const orders = [...keep, ...proposed].slice(0, MAX_ORDERS);
  const state = { ...readState() };
  state[String(id)] = { ...entry, orders, brainAt: now, updatedAt: new Date(now).toISOString() };
  saveState(state);
  return { success: true, orders };
}

// Kinds of work the orders ask for, in order (playerBotWorkPriorityRuntime).
function workKinds(corporationID) {
  const kinds = [];
  for (const order of getOrders(corporationID)) for (const kind of (ORDERS[order.id] || {}).kinds || []) if (!kinds.includes(kind)) kinds.push(kind);
  return kinds;
}

// Dashboard priority ids the orders imply, when the dashboard set none.
function priorityIDs(corporationID) {
  const ids = [];
  for (const order of getOrders(corporationID)) for (const id of (ORDERS[order.id] || {}).priorities || []) if (!ids.includes(id)) ids.push(id);
  return ids;
}

// How many pilots a corporation wants in each job: at least one in every
// job (when it has the pilots), the rest by weight. Each job starts at
// weight 1; each standing order adds its weights; dashboard priorities add
// half a point to their jobs. Returns { specialty: count } using the
// corporation's own specialty names (security or piracy for "combat").
const PRIORITY_JOBS = Object.freeze({
  economy: ["trade", "industry", "planetary"], logistics: ["trade"], planetary: ["planetary"], security: ["combat"],
  patrols: ["combat"], wars: ["combat"], sovereignty: ["sovereignty"], stations: ["industry", "sovereignty"], ships: ["combat"],
  exploration: ["exploration"],
});
function jobTargets(corporationID, size, options = {}) {
  const total = Math.max(0, Math.trunc(Number(size) || 0));
  const pirate = (options.specialty || managedSpecialty(corporationID)) === "piracy";
  const weights = Object.fromEntries(JOBS.map((job) => [job, BASE_WEIGHTS[job] ?? 1]));
  for (const order of options.orders || getOrders(corporationID)) {
    for (const [job, weight] of Object.entries((ORDERS[order.id] || {}).jobs || {})) weights[job] += weight;
  }
  let dashboard = options.priorityIDs;
  if (!dashboard) {
    try { dashboard = require("./playerBotCorporationPriorities").getCorporationPriorities(corporationID).priorityIDs; } catch (_) { dashboard = []; }
  }
  for (const id of dashboard || []) for (const job of PRIORITY_JOBS[id] || []) weights[job] += 0.5;
  const counts = Object.fromEntries(JOBS.map((job) => [job, 0]));
  // One of each first, heaviest job first when there are fewer pilots than jobs.
  const byWeight = [...JOBS].sort((a, b) => weights[b] - weights[a] || JOBS.indexOf(a) - JOBS.indexOf(b));
  let left = total;
  for (const job of byWeight) { if (left <= 0) break; counts[job] += 1; left -= 1; }
  const sum = JOBS.reduce((acc, job) => acc + weights[job], 0);
  const shares = JOBS.map((job) => ({ job, exact: left * weights[job] / sum }));
  for (const share of shares) { const whole = Math.floor(share.exact); counts[share.job] += whole; share.rest = share.exact - whole; }
  let given = JOBS.reduce((acc, job) => acc + counts[job], 0);
  for (const share of shares.sort((a, b) => b.rest - a.rest)) { if (given >= total) break; counts[share.job] += 1; given += 1; }
  const out = {};
  for (const job of JOBS) out[job === "combat" ? (pirate ? "piracy" : "security") : job] = counts[job];
  return out;
}

// What the dashboard and the brain see.
function describe(corporationID) {
  const orders = getOrders(corporationID);
  return {
    orders,
    max: MAX_ORDERS,
    catalog: Object.entries(ORDERS).map(([id, order]) => ({ id, label: order.label })),
    seededFrom: entryFor(corporationID).seededFrom || "",
    brainAt: entryFor(corporationID).brainAt ? new Date(entryFor(corporationID).brainAt).toISOString() : null,
  };
}

// Orders for the brain's snapshot: { corporationID: ["text", ...] }.
function ordersFor(corporationIDs) {
  const out = {};
  for (const id of corporationIDs || []) {
    const orders = getOrders(id);
    if (orders.length) out[positive(id)] = orders.map((order) => ({ id: order.id, text: order.text, locked: Boolean(order.locked) }));
  }
  return out;
}

module.exports = {
  JOBS, MAX_ORDERS, ORDERS, SEED,
  applyBrainOrders, classify, clearOrders, describe, getOrders, hasOrder, jobTargets, managedSpecialty, ordersFor,
  priorityIDs, setOrders, workKinds,
  _testing: { reset() { cached = null; repo = null; }, setRepo(value) { repo = value; cached = null; }, setState(value) { cached = value; } },
};
