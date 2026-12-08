"use strict";

// The brain's memory, kept in its own Docker volume (BRAIN_MEMORY_FILE):
//   bots[characterID]   persona (made once), grudges against players
//                       (attacks, kills, losses, last seen), and the last few
//                       lines exchanged with each player
//                       and with the bots it bantered with
//   corps[corporationID] intel: hostile players seen, where and when; what the
//                       corporation went through lately; and its guide: the
//                       lessons the brain learned for it
//   banter               the last few hundred banter lines and topics, so
//                       pilots do not repeat themselves (banter.js)
//   players[characterID] name, what they like to be called, and what bots
//                       said about them to each other
//   bots[id].diary       what happened to the pilot (jobs, fights, losses),
//                       the last MAX_DIARY in detail; older ones are summed up
//                       by the brain into bots[id].past (summaryDue/applySummary)
//   bots[id].summaries   per player or bot it talked with: older lines summed up
//   bots[id].lastSaid    its own last lines anywhere, so it does not repeat itself
// Nothing is forgotten: what falls out of the detailed lists waits in a
// backlog until the brain sums it up (Luna, 2026-12-06).
// Saved at most every 30 s, and on shutdown.

const fs = require("node:fs");
const path = require("node:path");

const FILE = process.env.BRAIN_MEMORY_FILE || "/data/brain-memory.json";
const MAX_CONVERSATION = 16;
const MAX_DIARY = 24;
const MAX_SAID = 12;
const SUMMARY_BATCH = 8; // backlog lines that make a summary due
const MAX_BACKLOG = 60;
const MAX_SUMMARY = 600;
const MAX_SIGHTINGS = 60;
const MAX_GRUDGES = 40;
const GRUDGE_FORGET_MS = 30 * 24 * 60 * 60_000;
const MAX_GOSSIP = 8;
const MAX_PARTNERS = 60;
const MAX_CORP_LOG = 40;
const MAX_LESSONS = 8;

let data = { bots: {}, corps: {}, players: {} };
let dirty = false;

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
    data = { bots: raw.bots || {}, corps: raw.corps || {}, players: raw.players || {}, banter: raw.banter || {} };
  } catch (_) { /* first start */ }
}

function save(force = false) {
  if (!dirty && !force) return;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(data));
    fs.renameSync(`${FILE}.tmp`, FILE);
    dirty = false;
  } catch (error) {
    console.log(`[brain] memory not saved: ${error.message}`);
  }
}

function bot(id) {
  const key = String(Number(id) || 0);
  data.bots[key] ||= { persona: null, grudges: {}, conversations: {} };
  return data.bots[key];
}

function corp(id) {
  const key = String(Number(id) || 0);
  data.corps[key] ||= { sightings: [] };
  data.corps[key].sightings ||= [];
  return data.corps[key];
}

function notePlayer(id, name) {
  if (!id) return;
  const key = String(id);
  const previous = data.players[key] || {};
  data.players[key] = { ...previous, name: String(name || previous.name || `pilot ${id}`).slice(0, 60) };
}

// What a player asked to be called ("call me Luna"); empty clears it.
function callMe(playerID, name) {
  const key = String(Number(playerID) || 0);
  if (key === "0") return;
  const previous = data.players[key] || {};
  const value = String(name || "").trim().slice(0, 24);
  data.players[key] = { ...previous, name: previous.name || `pilot ${key}` };
  if (value) data.players[key].preferred = value; else delete data.players[key].preferred;
  dirty = true;
}

function preferred(playerID) {
  return (data.players[String(Number(playerID) || 0)] || {}).preferred || null;
}

// What a bot said about a player to another bot.
function gossip(playerID, botID, botName, text) {
  const key = String(Number(playerID) || 0);
  if (key === "0" || !text) return;
  const record = data.players[key] || { name: `pilot ${key}` };
  record.gossip = [...(record.gossip || []), { botID: Number(botID) || 0, from: String(botName || "a pilot").slice(0, 60), text: String(text).slice(0, 200), at: Date.now() }].slice(-MAX_GOSSIP);
  data.players[key] = record;
  dirty = true;
}

function gossipAbout(playerID, limit = 4) {
  return ((data.players[String(Number(playerID) || 0)] || {}).gossip || []).slice(-limit);
}

// What a corporation went through lately (losses, kills, fights, chat), for
// the brain to learn from.
function corpLog(corporationID, text) {
  if (!Number(corporationID) || !text) return;
  const record = corp(corporationID);
  record.log = [...(record.log || []), { at: Date.now(), text: String(text).slice(0, 200) }].slice(-MAX_CORP_LOG);
  record.logged = (Number(record.logged) || 0) + 1;
  dirty = true;
}

function corpGuide(corporationID) {
  const record = data.corps[String(Number(corporationID) || 0)] || {};
  const guide = record.guide || {};
  return { lessons: (guide.lessons || []).slice(0, MAX_LESSONS), revisedAt: Number(guide.revisedAt) || 0,
    log: (record.log || []).slice(), newSince: (Number(record.logged) || 0) - (Number(guide.loggedAt) || 0) };
}

function setCorpLessons(corporationID, lessons) {
  const record = corp(corporationID);
  record.guide = { lessons: (lessons || []).map((text) => String(text).slice(0, 160)).filter(Boolean).slice(0, MAX_LESSONS),
    revisedAt: Date.now(), loggedAt: Number(record.logged) || 0 };
  dirty = true;
}

function forgetCorpGuide(corporationID) {
  const record = corp(corporationID);
  delete record.guide;
  record.log = [];
  record.logged = 0;
  dirty = true;
}

// Corporations with a learned guide, for the dashboard and the server.
function guides() {
  return Object.entries(data.corps)
    .filter(([, record]) => record.guide && (record.guide.lessons || []).length)
    .map(([id, record]) => ({ corporationID: Number(id), lessons: record.guide.lessons.slice(0, MAX_LESSONS), revisedAt: record.guide.revisedAt }));
}

function grudge(botID, playerID) {
  const record = bot(botID);
  const key = String(Number(playerID) || 0);
  record.grudges[key] ||= { attacks: 0, killedBy: 0, kills: 0, firstAt: Date.now(), lastAt: 0 };
  // Keep the worst grudges only.
  const keys = Object.keys(record.grudges);
  if (keys.length > MAX_GRUDGES) {
    keys.sort((a, b) => score(record.grudges[a]) - score(record.grudges[b]));
    for (const drop of keys.slice(0, keys.length - MAX_GRUDGES)) delete record.grudges[drop];
  }
  return record.grudges[key];
}

function score(entry) {
  return Number(entry.killedBy) * 10 + Number(entry.attacks) + Number(entry.kills) * 2 + Number(entry.lastAt) / 1e12;
}

function attacked(botID, playerID, name) {
  notePlayer(playerID, name);
  const entry = grudge(botID, playerID);
  entry.attacks += 1;
  entry.lastAt = Date.now();
  dirty = true;
}

function killedBy(botID, playerID, name) {
  notePlayer(playerID, name);
  const entry = grudge(botID, playerID);
  entry.killedBy += 1;
  entry.lastAt = Date.now();
  dirty = true;
}

function killed(botID, playerID, name) {
  notePlayer(playerID, name);
  const entry = grudge(botID, playerID);
  entry.kills += 1;
  entry.lastAt = Date.now();
  dirty = true;
}

function said(botID, playerID, from, text, name = "") {
  if (!botID || !playerID || !text) return;
  const record = bot(botID);
  const key = String(playerID);
  const list = record.conversations[key] || [];
  list.push({ from, text: String(text).slice(0, 300), at: Date.now() });
  delete record.conversations[key];
  record.conversations[key] = list.slice(-MAX_CONVERSATION);
  // Older lines wait to be summed up, never just dropped.
  if (list.length > MAX_CONVERSATION) {
    record.backlog ||= {};
    record.backlog[key] = [...(record.backlog[key] || []), ...list.slice(0, list.length - MAX_CONVERSATION)].slice(-MAX_BACKLOG);
  }
  if (name) { record.names ||= {}; record.names[key] = String(name).slice(0, 60); }
  // Keep the most recent partners only (players and bots); a partner dropped
  // keeps its summary.
  const partners = Object.keys(record.conversations);
  if (partners.length > MAX_PARTNERS) for (const drop of partners.slice(0, partners.length - MAX_PARTNERS)) delete record.conversations[drop];
  dirty = true;
}

// Something that happened to the pilot, for its diary.
function diary(botID, text) {
  if (!Number(botID) || !text) return;
  const record = bot(botID);
  const list = [...(record.diary || []), { at: Date.now(), text: String(text).slice(0, 200) }];
  if (list.length > MAX_DIARY) record.diaryBacklog = [...(record.diaryBacklog || []), ...list.slice(0, list.length - MAX_DIARY)].slice(-MAX_BACKLOG);
  record.diary = list.slice(-MAX_DIARY);
  dirty = true;
}

// A line the pilot said, anywhere.
function spoke(botID, text) {
  if (!Number(botID) || !text) return;
  const record = bot(botID);
  record.lastSaid = [...(record.lastSaid || []), String(text).slice(0, 300)].slice(-MAX_SAID);
  dirty = true;
}

// The summaries the brain owes: [{ botID, kind: "diary" | "talk", key, name, past, lines }].
function summaryDue(limit = 2) {
  const due = [];
  for (const [botID, record] of Object.entries(data.bots)) {
    if ((record.diaryBacklog || []).length >= SUMMARY_BATCH) due.push({ botID: Number(botID), kind: "diary", key: "", past: record.past || "", lines: record.diaryBacklog.map((row) => row.text) });
    for (const [key, lines] of Object.entries(record.backlog || {})) {
      if (lines.length >= SUMMARY_BATCH) due.push({ botID: Number(botID), kind: "talk", key, name: (record.names || {})[key] || playerName(key) || "", past: (record.summaries || {})[key] || "", lines: lines.map((row) => `${row.from}: ${row.text}`) });
    }
    if (due.length >= limit) break;
  }
  return due.slice(0, limit);
}

function applySummary(item, text) {
  const record = bot(item.botID);
  const summary = String(text || "").trim().slice(0, MAX_SUMMARY);
  if (!summary) return;
  if (item.kind === "diary") { record.past = summary; record.diaryBacklog = []; }
  else {
    record.summaries ||= {};
    record.summaries[item.key] = summary;
    if (record.backlog) delete record.backlog[item.key];
  }
  dirty = true;
}

// Everything a pilot remembers that bears on a talk with these others
// ([{ id, name }]): its past, its diary, each other's summary and last lines,
// and what it said lately.
function recall(botID, others = []) {
  const record = bot(botID);
  return {
    past: record.past || "",
    diary: (record.diary || []).slice(-8),
    people: others.filter((other) => Number(other && other.id) && Number(other.id) !== Number(botID)).slice(0, 6).map((other) => ({
      name: other.name || (record.names || {})[String(other.id)] || playerName(other.id) || "",
      summary: (record.summaries || {})[String(other.id)] || "",
      lines: ((record.conversations || {})[String(other.id)] || []).slice(-6),
    })).filter((row) => row.summary || row.lines.length),
    lastSaid: (record.lastSaid || []).slice(-MAX_SAID),
  };
}

function sighting(corporationID, playerID, name, systemID) {
  notePlayer(playerID, name);
  const record = corp(corporationID);
  record.sightings.push({ playerID: Number(playerID), systemID: Number(systemID), at: Date.now() });
  record.sightings = record.sightings.slice(-MAX_SIGHTINGS);
  dirty = true;
}

function setPersona(botID, persona) {
  bot(botID).persona = persona;
  dirty = true;
}

// How a bot stands with a player: ally, neutral, attacked, defeated.
function relation(botID, playerID, allied = false) {
  if (allied) return { kind: "ally" };
  const entry = (bot(botID).grudges || {})[String(Number(playerID) || 0)];
  if (!entry || Date.now() - Number(entry.lastAt) > GRUDGE_FORGET_MS) return { kind: "neutral" };
  if (entry.killedBy > 0) return { kind: "defeated", ...entry };
  if (entry.attacks > 0) return { kind: "attacked", ...entry };
  if (entry.kills > 0) return { kind: "victor", ...entry };
  return { kind: "neutral" };
}

function conversation(botID, playerID) {
  return ((bot(botID).conversations || {})[String(playerID)] || []).slice(-MAX_CONVERSATION);
}

function corpIntel(corporationID, limit = 5) {
  return (corp(corporationID).sightings || []).slice(-limit).map((entry) => ({
    ...entry, name: (data.players[String(entry.playerID)] || {}).name,
  }));
}

function playerName(id) {
  const record = data.players[String(id)] || {};
  return record.preferred || record.name || null;
}

// For the dashboard: the worst grudges across all bots.
function topGrudges(limit = 20) {
  const rows = [];
  for (const [botID, record] of Object.entries(data.bots)) {
    for (const [playerID, entry] of Object.entries(record.grudges || {})) {
      rows.push({ botID: Number(botID), playerID: Number(playerID), playerName: playerName(playerID), ...entry });
    }
  }
  return rows.sort((a, b) => score(b) - score(a)).slice(0, limit);
}

function stats() {
  return { bots: Object.keys(data.bots).length, corps: Object.keys(data.corps).length, players: Object.keys(data.players).length };
}

module.exports = {
  FILE, attacked, callMe, conversation, corpGuide, corpIntel, corpLog, forgetCorpGuide, gossip, gossipAbout, guides,
  killed, killedBy, load, notePlayer, playerName, preferred, relation, said, save, setCorpLessons,
  diary, spoke, summaryDue, applySummary, recall,
  setPersona, sighting, stats, topGrudges,
  persona: (botID) => bot(botID).persona,
  // The banter guard's store (banter.js); touch() after changing it.
  banterStore: () => (data.banter ||= {}),
  touch: () => { dirty = true; },
  _testing: { reset: () => { data = { bots: {}, corps: {}, players: {}, banter: {} }; dirty = false; } },
};
