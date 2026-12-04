"use strict";

// Corporation ship SKINs. A corporation picks one SKIN per hull its pilots
// fly (Corporations page: a row per hull in use, a dropdown of that hull's
// SKINs). Every bot of the corporation flying that hull is licensed for the
// SKIN and wears it; with emblems on (the default) its ships also show the
// corporation and alliance emblems where the hull has them.
//
// A pass every minute looks at up to 300 pilots of the corporations that
// chose something and applies at most 40 changes. A ship
// already wearing the chosen SKIN costs one map lookup. Players on grid see
// a live bot change at once.
// EVEJS_PLAYER_BOTS_CORP_SKINS=0 turns it off.

const TABLE = "playerBots";
const PATH = "/_corporationShipSkins";
const PASS_MS = 60_000;
const SLICE = 300;
const MAX_CHANGES = 40;
const MAX_HULLS = 80;
// Emblem positions on a hull, as "alliance,corporation". The server stores
// whatever position the client sends and does not name them, so these are
// the add-on's best reading; EVEJS_PLAYER_BOTS_EMBLEM_SLOTS changes them.
function emblemSlots() {
  const parts = String(process.env.EVEJS_PLAYER_BOTS_EMBLEM_SLOTS || "0,1").split(",").map((part) => Math.trunc(Number(part)));
  return { alliance: parts[0] >= 0 ? parts[0] : 0, corporation: parts[1] >= 0 ? parts[1] : 1 };
}

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  repo: () => {
    const repo = require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
    repo.ensureTable(TABLE);
    return repo;
  },
  cosmetics: lazy("../ship/shipCosmeticsState"),
  logos: lazy("../ship/shipLogoFittingState"),
  entitlements: lazy("../evermarks/evermarksEntitlements"),
  evermarks: lazy("../evermarks/evermarksConstants"),
  bots: lazy("./playerBotRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  characters: lazy("../character/characterState"),
  registry: lazy("../inventory/itemTypeRegistry"),
  logger: lazy("../../utils/logger"),
};

let state = null; // { [corporationID]: { skins: { [typeID]: skinID }, emblems: boolean } }
let repo = null;
let cursor = 0;
let timer = null;
const worn = new Map(); // shipID -> `${skinID}:${emblems}`
const stats = { passes: 0, applied: 0, licensed: 0, emblems: 0, refused: 0, lastError: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_CORP_SKINS || "1").trim() !== "0";
}

function load() {
  if (state) return state;
  state = {};
  try {
    repo ||= deps.repo();
    const result = repo.read(TABLE, PATH);
    if (result && result.success && result.data && typeof result.data === "object") state = result.data;
  } catch (_) { state = {}; }
  return state;
}

function save() {
  try { repo ||= deps.repo(); repo.write(TABLE, PATH, state || {}); } catch (_) { /* kept in memory until the next change */ }
}

function entryFor(corporationID) {
  const entry = load()[String(positive(corporationID))];
  return entry && typeof entry === "object" ? entry : null;
}

function typeName(typeID) {
  try { return String((deps.registry().resolveItemByTypeID(positive(typeID)) || {}).name || `type ${typeID}`); } catch (_) { return `type ${typeID}`; }
}

// The catalog keeps names as { en: "Discovery Bound" }; older data has plain text.
function text(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") return String(value.en || Object.values(value).find((entry) => typeof entry === "string") || "").trim();
  return "";
}

function skinName(skin, catalog) {
  const material = catalog.materialsByMaterialID && catalog.materialsByMaterialID[String(skin.skinMaterialID)];
  return (text(skin.material && skin.material.displayName) || text(material && material.displayName) || text(skin.internalName) || `SKIN ${skin.skinID}`).slice(0, 80);
}

// The SKINs a hull can wear: [{ skinID, name }].
function skinsForType(typeID) {
  try {
    const catalog = deps.cosmetics().readCatalog();
    const shipType = catalog.shipTypesByTypeID[String(positive(typeID))];
    return ((shipType && shipType.skinIDs) || [])
      .map((skinID) => catalog.skinsBySkinID[String(skinID)])
      .filter(Boolean)
      .map((skin) => ({ skinID: positive(skin.skinID), name: skinName(skin, catalog) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (_) { return []; }
}

function members(corporationID) {
  const runtime = deps.bots();
  const roster = typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
  return roster.filter((bot) => positive(bot.corporationID) === positive(corporationID));
}

// What the Corporations page shows: one row per hull the corporation's
// pilots fly now (capsules and shuttles aside), most flown first.
function describe(corporationID) {
  const entry = entryFor(corporationID) || {};
  const counts = new Map();
  for (const bot of members(corporationID)) {
    const typeID = positive((deps.characters().getCharacterRecord(positive(bot.characterID)) || {}).shipTypeID);
    if (!typeID || typeID === 670) continue;
    counts.set(typeID, (counts.get(typeID) || 0) + 1);
  }
  // Hulls with a choice made stay listed even when nobody flies them right now.
  for (const typeID of Object.keys(entry.skins || {})) if (!counts.has(positive(typeID))) counts.set(positive(typeID), 0);
  const hulls = [...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_HULLS).map(([typeID, pilots]) => ({
    typeID, name: typeName(typeID), pilots,
    selected: positive((entry.skins || {})[String(typeID)]),
    skins: skinsForType(typeID),
  }));
  return { enabled: enabled(), emblems: entry.emblems !== false, hulls };
}

function setSkin(corporationID, typeID, skinID) {
  const corp = positive(corporationID);
  const hull = positive(typeID);
  const skin = positive(skinID);
  if (!corp || !hull) return { success: false, message: "Choose a ship." };
  if (skin && !skinsForType(hull).some((entry) => entry.skinID === skin)) return { success: false, message: `That SKIN does not fit the ${typeName(hull)}.` };
  load();
  const entry = state[String(corp)] && typeof state[String(corp)] === "object" ? state[String(corp)] : { skins: {}, emblems: true };
  entry.skins = entry.skins || {};
  entry.skins[String(hull)] = skin; // 0 = back to the plain hull
  state[String(corp)] = entry;
  save();
  worn.clear();
  const name = skin ? (skinsForType(hull).find((row) => row.skinID === skin) || {}).name : "";
  return { success: true, message: skin ? `Every ${typeName(hull)} of this corporation's bots will wear ${name}. Pilots change over the next few minutes.`
    : `The ${typeName(hull)} goes back to its plain hull as pilots are next looked at.` };
}

function setEmblems(corporationID, on) {
  const corp = positive(corporationID);
  if (!corp) return { success: false, message: "A corporation is required." };
  load();
  const entry = state[String(corp)] && typeof state[String(corp)] === "object" ? state[String(corp)] : { skins: {} };
  entry.emblems = on !== false;
  state[String(corp)] = entry;
  save();
  worn.clear();
  return { success: true, message: entry.emblems ? "Bots show the corporation and alliance emblems on their ships, where the hull has them." : "Emblems off for new changes." };
}

// Players on grid with a live bot see the change at once.
function refresh(bot) {
  try {
    const attached = deps.space().getActorSpace(bot);
    if (attached && attached.entity && attached.scene && typeof attached.scene.broadcastSlimItemChanges === "function") {
      attached.scene.broadcastSlimItemChanges([attached.entity]);
    }
  } catch (_) { /* shown the next time the ship comes on grid */ }
}

// One pilot: licence, SKIN and emblems for the ship it flies. Returns true
// when something changed.
function dress(bot, entry) {
  const botID = positive(bot.characterID);
  const character = deps.characters().getCharacterRecord(botID) || {};
  const shipID = positive(character.shipID);
  const typeID = positive(character.shipTypeID);
  if (!shipID || !typeID || typeID === 670) return false;
  if (!entry.skins || !(String(typeID) in entry.skins)) return false;
  const skinID = positive(entry.skins[String(typeID)]);
  const emblems = entry.emblems !== false;
  const key = `${skinID}:${emblems ? 1 : 0}`;
  if (worn.get(shipID) === key) return false;
  const cosmetics = deps.cosmetics();
  let changed = false;
  const applied = cosmetics.getAppliedSkinRecord(shipID);
  if (!skinID) {
    // Cleared on the dashboard: take the SKIN off again.
    if (positive(applied && applied.skinID)) {
      const result = cosmetics.applySkinToShip(shipID, null, { characterID: botID });
      changed = Boolean(result && result.success !== false);
      if (changed) { stats.applied += 1; refresh(bot); }
    }
    worn.set(shipID, key);
    return changed;
  }
  if (positive(applied && applied.skinID) !== skinID) {
    if (!cosmetics.getEffectiveLicenseRecord(botID, skinID)) {
      const given = cosmetics.giveSkin(botID, skinID, {});
      if (!given || given.success === false) { stats.refused += 1; stats.lastError = `licence ${skinID}: ${given && given.errorMsg || "refused"}`; return false; }
      stats.licensed += 1;
    }
    const result = cosmetics.applySkinToShip(shipID, skinID, { characterID: botID });
    if (!result || result.success === false) { stats.refused += 1; stats.lastError = `apply ${skinID} to ${typeID}: ${result && result.errorMsg || "refused"}`; return false; }
    stats.applied += 1;
    changed = true;
  }
  if (emblems) {
    try {
      const constants = deps.evermarks();
      const pairs = [
        [constants.SHIP_LOGO_ENTITLEMENT_CORPORATION, constants.COSMETIC_TYPE_CORPORATION_LOGO, emblemSlots().corporation, true],
        [constants.SHIP_LOGO_ENTITLEMENT_ALLIANCE, constants.COSMETIC_TYPE_ALLIANCE_LOGO, emblemSlots().alliance, positive(character.allianceID) > 0],
      ];
      for (const [entitlement, cosmeticType, slot, wanted] of pairs) {
        if (!wanted) continue;
        if (!deps.entitlements().getOwnedShipLogoEntitlement(botID, typeID, entitlement)) {
          const granted = deps.entitlements().grantShipLogoEntitlement(botID, typeID, entitlement, {});
          if (!granted || granted.success === false) continue; // this hull has no such emblem
        }
        const shown = deps.logos().setDisplayedLogo(shipID, slot, cosmeticType, { characterID: botID });
        if (shown && shown.success) { stats.emblems += 1; changed = true; }
      }
    } catch (error) { stats.lastError = `emblems: ${String(error && error.message || error).slice(0, 120)}`; }
  }
  if (changed) refresh(bot);
  worn.set(shipID, key);
  if (worn.size > 30_000) worn.delete(worn.keys().next().value);
  return changed;
}

function pass() {
  stats.passes += 1;
  if (!enabled()) return { skipped: true };
  const chosen = load();
  const corporations = Object.keys(chosen).filter((id) => chosen[id] && chosen[id].skins && Object.keys(chosen[id].skins).length);
  if (!corporations.length) return { changes: 0 };
  const wanted = new Set(corporations.map(Number));
  const runtime = deps.bots();
  const all = typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
  // Only pilots of corporations that chose something; a cheap number check each.
  const roster = all.filter((bot) => bot && wanted.has(positive(bot.corporationID)));
  if (cursor >= roster.length) cursor = 0;
  let changes = 0;
  let index = cursor;
  const end = Math.min(roster.length, cursor + SLICE);
  for (; index < end && changes < MAX_CHANGES; index += 1) {
    const bot = roster[index];
    try { if (dress(bot, chosen[String(positive(bot.corporationID))])) changes += 1; } catch (error) { stats.lastError = String(error && error.message || error).slice(0, 160); }
  }
  cursor = index >= roster.length ? 0 : index;
  return { changes };
}

function start() {
  if (timer || !enabled()) return;
  timer = setInterval(() => { if (require("./playerBotOverrideRuntime").isOn()) return; try { pass(); } catch (error) { stats.lastError = String(error && error.message || error).slice(0, 160); } }, PASS_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  describe, pass, setEmblems, setSkin, skinsForType, start, stop,
  status: () => ({ enabled: enabled(), ...stats }),
  _testing: { deps, worn, dress, stats, reset() { state = null; repo = null; cursor = 0; worn.clear(); }, setState(value) { state = value; } },
};
