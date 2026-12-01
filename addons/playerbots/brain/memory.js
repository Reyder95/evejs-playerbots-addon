"use strict";

// The brain's memory, kept in its own Docker volume (BRAIN_MEMORY_FILE):
//   bots[characterID]   persona (made once), grudges against players
//                       (attacks, kills, losses, last seen), and the last few
//                       lines exchanged with each player
//   corps[corporationID] intel: hostile players seen, where and when
// Saved at most every 30 s, and on shutdown.

const fs = require("node:fs");
const path = require("node:path");

const FILE = process.env.BRAIN_MEMORY_FILE || "/data/brain-memory.json";
const MAX_CONVERSATION = 6;
const MAX_SIGHTINGS = 60;
const MAX_GRUDGES = 40;
const GRUDGE_FORGET_MS = 30 * 24 * 60 * 60_000;

let data = { bots: {}, corps: {}, players: {} };
let dirty = false;

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
    data = { bots: raw.bots || {}, corps: raw.corps || {}, players: raw.players || {} };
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
  return data.corps[key];
}

function notePlayer(id, name) {
  if (!id) return;
  data.players[String(id)] = { name: String(name || (data.players[String(id)] || {}).name || `pilot ${id}`).slice(0, 60) };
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

function said(botID, playerID, from, text) {
  if (!botID || !playerID || !text) return;
  const record = bot(botID);
  const key = String(playerID);
  const list = record.conversations[key] || [];
  list.push({ from, text: String(text).slice(0, 200), at: Date.now() });
  record.conversations[key] = list.slice(-MAX_CONVERSATION);
  dirty = true;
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
  return (data.players[String(id)] || {}).name || null;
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
  FILE, attacked, conversation, corpIntel, killed, killedBy, load, playerName, relation, said, save,
  setPersona, sighting, stats, topGrudges,
  persona: (botID) => bot(botID).persona,
  _testing: { reset: () => { data = { bots: {}, corps: {}, players: {} }; dirty = false; } },
};
