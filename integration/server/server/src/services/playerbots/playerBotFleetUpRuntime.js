"use strict";

// What a bot does when a player asks it in chat, through the brain's game
// tools (addons/playerbots/brain, GAME_TOOLS):
//   fleetUp    "fleet up with me": the bot joins the player's fleet. A player
//              in no fleet gets one of their own, as its boss, and the bot
//              joins it, so the player is its fleet commander.
//   changeFit  "change your fit": the bot drops the fit it chose for its
//              ship and picks another at its next fit check (it docks to
//              refit when its job next checks the ship).
// A bot on duty in its own corporation's fleet (a guard, a miner) stays there.

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  fleets: lazy("../fleets/fleetRuntime"),
  sessions: lazy("../chat/sessionRegistry"),
  space: lazy("./playerBotSpaceRuntime"),
  fleetCommand: lazy("./playerBotFleetCommandRuntime"),
  catalog: lazy("./playerBotFitCatalogRuntime"),
  characters: lazy("../character/characterState"),
  operations: lazy("./playerBotOperationRuntime"),
  logger: lazy("../../utils/logger"),
  bots: lazy("./playerBotRuntime"),
  corporations: lazy("../corporation/corporationState"),
  deals: lazy("./playerBotTradeDealsRuntime"),
  life: lazy("./playerBotLifeRuntime"),
};
const STYLE_MS = 6 * 60 * 60_000;
const styles = new Map(); // characterID -> { style, until }

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function log(line) {
  try { deps.logger().info(`[PlayerBots] ${line}`); } catch (_) { /* logging is a bonus */ }
}

function fleetUp(bot, playerCharacterID) {
  const botID = positive(bot && bot.characterID);
  const playerID = positive(playerCharacterID);
  if (!botID || !playerID) return { success: false, reason: "who" };
  const fleets = deps.fleets();
  const playerSession = deps.sessions().findSessionByCharacterID(playerID);
  if (!playerSession || playerSession._playerBotActor === true) return { success: false, reason: "player-offline" };
  try { if (deps.fleetCommand().isEnrolled(botID)) return { success: false, reason: "on-corp-fleet-duty" }; } catch (_) { /* no fleet duty */ }
  const playerFleet = fleets.getMemberFleetForCharacter(playerID);
  const botFleet = fleets.getMemberFleetForCharacter(botID);
  if (playerFleet && botFleet && Number(playerFleet.fleetID) === Number(botFleet.fleetID)) return { success: true, already: true };
  try {
    if (botFleet) {
      const botSession = deps.space().getActorSession(bot);
      if (botSession) fleets.leaveFleet(botSession, Number(botFleet.fleetID));
    }
    let fleetID = positive(playerFleet && playerFleet.fleetID);
    if (!fleetID) {
      const record = fleets.createFleetRecord(playerSession);
      fleets.initFleet(playerSession, record.fleetID, { shipTypeID: positive(playerSession.shipTypeID) || null });
      fleetID = positive(record.fleetID);
    }
    // Invited on the player's behalf; a bot accepts its own invitations.
    fleets.inviteCharacter(playerSession, fleetID, botID, null, null, null, { inviterCharID: playerID });
    const joined = Number((fleets.getMemberFleetForCharacter(botID) || {}).fleetID) === fleetID;
    log(`${bot.characterName} ${joined ? "joined" : "was invited to"} fleet ${fleetID} with player ${playerID}.`);
    return { success: joined, fleetID };
  } catch (error) {
    log(`${bot.characterName} could not fleet up with player ${playerID}: ${String(error && (error.message || error.errorMsg) || error).slice(0, 120)}.`);
    return { success: false, reason: "refused" };
  }
}

// The fit style a player asked this bot for (armor, shield, missiles, ...),
// for six hours; the fit catalog may read it when it picks the next fit.
function styleFor(characterID) {
  const entry = styles.get(positive(characterID));
  if (!entry) return "";
  if (entry.until < Date.now()) { styles.delete(positive(characterID)); return ""; }
  return entry.style;
}

function changeFit(bot, style = "") {
  const botID = positive(bot && bot.characterID);
  if (!botID) return { success: false };
  const wanted = String(style || "").toLowerCase().replace(/[^a-z ]/g, "").trim().slice(0, 40);
  if (wanted) {
    styles.set(botID, { style: wanted, until: Date.now() + STYLE_MS });
    if (styles.size > 5_000) styles.delete(styles.keys().next().value);
  }
  const character = deps.characters().getCharacterRecord(botID) || {};
  try { deps.catalog().forget(bot, positive(character.shipTypeID)); } catch (_) { /* not a catalog fit */ }
  // A pilot on fleet duty checks its fit again on its next step.
  try {
    const operation = deps.operations().getOperation(botID);
    if (operation && operation.kind === "fleet-duty") operation.fitCheckedAtMs = 0;
  } catch (_) { /* checked on its own schedule */ }
  log(`${bot.characterName} will refit${wanted ? ` (${wanted})` : ""} as a player asked.`);
  return { success: true, style: wanted };
}

// Who may bring a bot into a fleet: its own corporation, its alliance and
// its corporation's trade-deal partners, other bots (the fleets bots form
// among themselves), and any player it counts as a friend. Anyone else's
// invitation is turned down.
function mayAcceptInvite(bot, inviterCharacterID) {
  const inviterID = positive(inviterCharacterID);
  if (!bot || !inviterID) return false;
  try { if (deps.bots().getBotByCharacterID(inviterID)) return true; } catch (_) { /* below */ }
  const read = (id) => {
    const characters = deps.characters();
    const fn = characters.peekCharacterRecord || characters.getCharacterRecord;
    return (typeof fn === "function" ? fn(positive(id)) : null) || {};
  };
  const botRecord = read(bot.characterID);
  const inviter = read(inviterID);
  const botCorp = positive(botRecord.corporationID || bot.corporationID);
  const inviterCorp = positive(inviter.corporationID);
  // A friend is welcome from anywhere (playerBotLifeRuntime relations).
  try { if (deps.life().isFriend(bot, inviterID)) return true; } catch (_) { /* no history */ }
  if (!botCorp || !inviterCorp) return false;
  if (botCorp === inviterCorp) return true;
  const allianceOf = (id) => { try { return positive((deps.corporations().getCorporationRecord(id) || {}).allianceID); } catch (_) { return 0; } };
  const botAlliance = positive(botRecord.allianceID) || allianceOf(botCorp);
  const inviterAlliance = positive(inviter.allianceID) || allianceOf(inviterCorp);
  if (botAlliance && botAlliance === inviterAlliance) return true;
  try { return deps.deals().isPartner(botCorp, inviterCorp) === true; } catch (_) { return false; }
}

module.exports = { fleetUp, changeFit, styleFor, mayAcceptInvite, _testing: { deps, styles } };
