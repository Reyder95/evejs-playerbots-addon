"use strict";

// Rearm: a combat pilot with guns or launchers but nothing to fire.
//
// A ship can pass as a combat fit with empty guns and an empty hold (a hull
// taken from a saved or catalog fit, or one that shot its hold dry). In a
// fight the combat step then says "out of ammunition" and the pilot docks.
// Docked, this gives it ammunition again: for each kind of weapon fitted it
// picks a standard charge the weapon accepts (the game's own compatibility
// check), fills up to half the free hold or ROUNDS_PER_WEAPON a weapon
// (crystals: one a weapon and two spare), and pays the market reference
// price plus MARKUP from the pilot's wallet. The charges come from the
// station's stores rather than a market order, so a pilot can rearm where
// nothing is on sale. A pilot who cannot pay gets what it can afford.
// EVEJS_PLAYER_BOTS_REARM=0 turns it off.

const ROUNDS_PER_WEAPON = 1_500;
const MARKUP = 1.2;
// Tried in order for each weapon; the first the weapon accepts is bought.
const STANDARD_CHARGES = Object.freeze([
  ...["S", "M", "L", "XL"].flatMap((size) => [`Antimatter Charge ${size}`, `EMP ${size}`, `Multifrequency ${size}`]),
  "Scourge Rocket", "Scourge Light Missile", "Scourge Heavy Assault Missile", "Scourge Heavy Missile",
  "Scourge Cruise Missile", "Scourge Torpedo", "Scourge XL Cruise Missile", "Scourge XL Torpedo",
  "Nova Rocket", "Nova Light Missile", "Nova Heavy Missile", "Nova Cruise Missile", "Nova Torpedo",
]);

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  fitting: lazy("../fitting/liveFittingState"),
  itemStore: lazy("../inventory/itemStore"),
  registry: lazy("../inventory/itemTypeRegistry"),
  characters: lazy("../character/characterState"),
  inventory: lazy("./playerBotInventoryRuntime"),
  economy: lazy("./playerBotEconomyRuntime"),
  wallet: lazy("../account/walletState"),
  logger: lazy("../../utils/logger"),
};
const stats = { checks: 0, rearmed: 0, rounds: 0, spent: 0, lastNote: "" };
let chargeTypes = null;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_REARM || "1").trim() !== "0";
}

function standardCharges() {
  if (chargeTypes) return chargeTypes;
  chargeTypes = [];
  for (const name of STANDARD_CHARGES) {
    try {
      const found = deps.registry().resolveItemByName(name);
      const match = found && found.success && found.match;
      if (match && positive(match.typeID)) chargeTypes.push({ typeID: positive(match.typeID), name: String(match.name || name), volume: Number(match.volume) || 0.01, crystal: /^Multifrequency /.test(name) });
    } catch (_) { /* not in this server's data */ }
  }
  return chargeTypes;
}

function weaponsOf(bot, shipID) {
  const fitting = deps.fitting();
  let modules = [];
  try { modules = fitting.getFittedModuleItems(positive(bot.characterID), shipID) || []; } catch (_) { modules = []; }
  return modules.filter((item) => fitting.typeHasEffectName(positive(item.typeID), "turretFitted") || fitting.typeHasEffectName(positive(item.typeID), "launcherFitted"));
}

function cargoOf(bot, shipID) {
  const store = deps.itemStore();
  try { return store.listCharacterItems(positive(bot.characterID), { locationID: shipID, flagID: store.ITEM_FLAGS.CARGO_HOLD }) || []; } catch (_) { return []; }
}

// Weapons that have nothing loaded and nothing in the hold they accept,
// grouped by weapon type: [{ typeID, count }].
function dryWeapons(bot, shipID) {
  const fitting = deps.fitting();
  const cargo = cargoOf(bot, shipID);
  const dry = new Map();
  for (const weapon of weaponsOf(bot, shipID)) {
    const typeID = positive(weapon.typeID);
    let loaded = false;
    try { loaded = Boolean(fitting.getLoadedChargeByFlag(positive(bot.characterID), shipID, weapon.flagID)); } catch (_) { loaded = true; }
    if (loaded) continue;
    const inHold = cargo.some((item) => { try { return fitting.isChargeCompatibleWithModule(typeID, positive(item.typeID)); } catch (_) { return false; } });
    if (!inHold) dry.set(typeID, (dry.get(typeID) || 0) + 1);
  }
  return [...dry].map(([typeID, count]) => ({ typeID, count }));
}

// Docked: put ammunition in the hold for every dry weapon. Returns
// { needed, rearmed, message }.
async function rearm(bot) {
  stats.checks += 1;
  if (!enabled() || !bot) return { needed: false, rearmed: false, message: "" };
  const characterID = positive(bot.characterID);
  const character = deps.characters().getCharacterRecord(characterID) || {};
  const shipID = positive(character.shipID);
  if (!shipID || !positive(character.stationID || character.structureID)) return { needed: false, rearmed: false, message: "" };
  const dry = dryWeapons(bot, shipID);
  if (!dry.length) return { needed: false, rearmed: false, message: "" };
  const fitting = deps.fitting();
  let free = 0;
  try { free = Number(deps.inventory().getCargoCapacity(bot).free) || 0; } catch (_) { free = 0; }
  let budget = 0;
  try { budget = Number((deps.wallet().getCharacterWallet(characterID) || {}).balance) || 0; } catch (_) { budget = 0; }
  let room = free * 0.5;
  const bought = [];
  let spent = 0;
  for (const weapon of dry) {
    const charge = standardCharges().find((entry) => { try { return fitting.isChargeCompatibleWithModule(weapon.typeID, entry.typeID); } catch (_) { return false; } });
    if (!charge) continue;
    let price = 0;
    try { price = Number(deps.economy().getJitaReferencePrice(charge.typeID)) || 0; } catch (_) { price = 0; }
    price = Math.max(1, price) * MARKUP;
    const wanted = charge.crystal ? weapon.count + 2 : weapon.count * ROUNDS_PER_WEAPON;
    const units = Math.floor(Math.min(wanted, room / charge.volume, (budget - spent) / price));
    if (units < 1) continue;
    const granted = deps.itemStore().grantItemsToOwnerLocation(characterID, shipID, deps.itemStore().ITEM_FLAGS.CARGO_HOLD, [{ itemType: charge.typeID, quantity: units }]);
    if (!granted || granted.success === false) continue;
    const cost = Math.round(units * price * 100) / 100;
    try { await deps.wallet().adjustCharacterBalanceAsync(characterID, -cost, { description: `Ammunition: ${units} ${charge.name}`.slice(0, 100) }, { source: "playerbot-rearm" }); } catch (_) { /* stocked; the fee could not be booked */ }
    spent += cost;
    room -= units * charge.volume;
    bought.push(`${units.toLocaleString("en-US")} ${charge.name}`);
    stats.rounds += units;
  }
  if (!bought.length) {
    const message = "No ammunition aboard and none could be bought (no ISK, no room, or no standard charge for these weapons).";
    stats.lastNote = message;
    return { needed: true, rearmed: false, message };
  }
  stats.rearmed += 1;
  stats.spent += spent;
  const message = `Rearmed: ${bought.join(", ")} for ${Math.round(spent).toLocaleString("en-US")} ISK.`;
  stats.lastNote = message;
  try { deps.logger().info(`[PlayerBots] Rearm char=${characterID}: ${message}`); } catch (_) { /* logging is a bonus */ }
  return { needed: true, rearmed: true, message };
}

module.exports = { dryWeapons, rearm, status: () => ({ enabled: enabled(), ...stats }), _testing: { deps, stats, reset() { chargeTypes = null; } } };
