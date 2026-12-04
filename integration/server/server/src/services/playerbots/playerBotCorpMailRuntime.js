"use strict";

// EVE mail from bots to corporation leaders, with the game's own formatting:
// <br> line breaks, <b> headings and showinfo links (a mail uses
// <a href="showinfo:TYPE//ID">, chat uses <url=showinfo:TYPE//ID>), so names
// of corporations, alliances, pilots, systems, stations and item types open
// their information window in the client.

const TYPE_CORPORATION = 2;
const TYPE_ALLIANCE = 16159;
const TYPE_SOLAR_SYSTEM = 5;
const TYPE_CHARACTER = 1377;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  mail: lazy("../mail/mailState"),
  corporations: lazy("../corporation/corporationState"),
  characters: lazy("../character/characterState"),
  registry: lazy("../inventory/itemTypeRegistry"),
  world: lazy("../../space/worldData"),
  bots: lazy("./playerBotRuntime"),
  sessions: lazy("../chat/sessionRegistry"),
  logger: lazy("../../utils/logger"),
};
const stats = { sent: 0, failed: 0, lastError: "" };

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function plain(text) {
  return String(text == null ? "" : text).replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
}

// kind "mail" (default) or "chat".
function link(typeID, itemID, name, kind = "mail") {
  const label = plain(name) || String(itemID);
  if (!positive(typeID) || !positive(itemID)) return label;
  return kind === "chat" ? `<url=showinfo:${positive(typeID)}//${positive(itemID)}>${label}</url>` : `<a href="showinfo:${positive(typeID)}//${positive(itemID)}">${label}</a>`;
}

function corporationLink(corporationID, kind) {
  let record = {};
  try { record = deps.corporations().getCorporationRecord(positive(corporationID)) || {}; } catch (_) { record = {}; }
  return link(TYPE_CORPORATION, corporationID, record.corporationName || `Corporation ${corporationID}`, kind);
}

function allianceLink(allianceID, name, kind) {
  return link(TYPE_ALLIANCE, allianceID, name || `Alliance ${allianceID}`, kind);
}

function characterLink(characterID, kind) {
  let record = {};
  try { record = deps.characters().getCharacterRecord(positive(characterID)) || {}; } catch (_) { record = {}; }
  return link(TYPE_CHARACTER, characterID, record.characterName || `Pilot ${characterID}`, kind);
}

function systemLink(systemID, kind) {
  let system = {};
  try { system = deps.world().getSolarSystemByID(positive(systemID)) || {}; } catch (_) { system = {}; }
  return link(TYPE_SOLAR_SYSTEM, systemID, system.solarSystemName || system.name || `System ${systemID}`, kind);
}

function stationLink(stationID, kind) {
  const id = positive(stationID);
  let place = null;
  try { place = deps.world().getStationByID(id) || deps.world().getStructureByID(id); } catch (_) { place = null; }
  if (!place) return `station ${id}`;
  return link(positive(place.stationTypeID || place.typeID), id, place.stationName || place.itemName || place.name || `Station ${id}`, kind);
}

function typeLink(typeID, kind) {
  let type = {};
  try { type = deps.registry().resolveItemByTypeID(positive(typeID)) || {}; } catch (_) { type = {}; }
  const label = plain(type.name) || `type ${typeID}`;
  return kind === "chat" ? `<url=showinfo:${positive(typeID)}>${label}</url>` : `<a href="showinfo:${positive(typeID)}">${label}</a>`;
}

function isk(value) {
  return `${Math.round(Number(value) || 0).toLocaleString("en-US")} ISK`;
}

// sections: [{ heading, lines: [...] }] -> a mail body.
function body(sections) {
  return (sections || []).filter((section) => section && (section.lines || []).length)
    .map((section) => `${section.heading ? `<b>${plain(section.heading)}</b><br>` : ""}${section.lines.join("<br>")}`).join("<br><br>").slice(0, 7_500);
}

function isBot(characterID) {
  try { return Boolean(deps.bots().getBotByCharacterID(positive(characterID))); } catch (_) { return false; }
}

// The people who lead a corporation: its CEO, and any member online right
// now when the CEO is a bot (a player corporation led by a person gets the
// mail at the CEO; a bot-led one with human members reaches those members).
function humanLeaders(corporationID) {
  const id = positive(corporationID);
  const out = new Set();
  let record = {};
  try { record = deps.corporations().getCorporationRecord(id) || {}; } catch (_) { record = {}; }
  const ceo = positive(record.ceoID);
  if (ceo && !isBot(ceo)) out.add(ceo);
  try {
    for (const session of deps.sessions().getSessions()) {
      if (!session || session._playerBotActor === true) continue;
      const characterID = positive(session.characterID || session.charid);
      if (characterID && positive(session.corporationID || session.corpid) === id && !isBot(characterID)) out.add(characterID);
    }
  } catch (_) { /* nobody online */ }
  return [...out];
}

// A bot of the corporation to sign the mail, or any bot when it has none.
function senderFor(corporationID) {
  const id = positive(corporationID);
  let roster = [];
  try { roster = typeof deps.bots().getPlanningRoster === "function" ? deps.bots().getPlanningRoster() : deps.bots().listBots(); } catch (_) { roster = []; }
  const own = roster.find((bot) => positive(bot.corporationID) === id);
  return positive((own || roster[0] || {}).characterID);
}

function send({ senderID, toCharacterIDs, title, sections, text }) {
  const recipients = [...new Set((toCharacterIDs || []).map(positive).filter(Boolean))];
  const sender = positive(senderID);
  if (!recipients.length || !sender) return { success: false, message: "No sender or no recipient." };
  try {
    const result = deps.mail().sendMail({
      senderID: sender, toCharacterIDs: recipients, title: plain(title).slice(0, 120) || "Corporation report",
      body: sections ? body(sections) : String(text || "").slice(0, 7_500), saveSenderCopy: false,
    });
    if (result && result.success === false) { stats.failed += 1; stats.lastError = String(result.errorMsg || "refused"); return { success: false, message: stats.lastError }; }
    stats.sent += 1;
    return { success: true, recipients: recipients.length };
  } catch (error) {
    stats.failed += 1;
    stats.lastError = String(error && error.message || error).slice(0, 160);
    return { success: false, message: stats.lastError };
  }
}

// To a corporation's human leaders, signed by one of its bots.
function sendToLeaders(corporationID, title, sections, options = {}) {
  const recipients = humanLeaders(corporationID);
  if (!recipients.length) return { success: false, message: "No human leader to write to." };
  return send({ senderID: positive(options.senderID) || senderFor(corporationID), toCharacterIDs: recipients, title, sections });
}

module.exports = {
  allianceLink, body, characterLink, corporationLink, humanLeaders, isk, link, plain, send, sendToLeaders, senderFor, stationLink, systemLink, typeLink,
  status: () => ({ ...stats }),
  _testing: { deps, stats },
};
