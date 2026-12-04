"use strict";

// What players like to be called. A player who says "call me Luna" (or "my
// name is", "I go by", "you can call me") in local, corp chat or a private
// conversation is called that by every bot from then on, in their lines and
// in the brain's prompts; "don't call me that" or "call me by my name" goes
// back to the character name. Names pass the slur filter first.
//
// Saved in the playerBots table (row _playerBotPlayerNames), at most a few
// thousand players.

const STORE_ROW = "/_playerBotPlayerNames";
const MAX_PLAYERS = 5_000;
const MAX_LENGTH = 24;

const ASK = /\b(?:you\s+can\s+call\s+me|just\s+call\s+me|please\s+call\s+me|call\s+me|my\s+name\s+is|my\s+name's|i\s+go\s+by|name's)\s+["'“]?([\p{L}\p{N}][\p{L}\p{N} .'_-]{0,40})/iu;
const RESET = /\b(?:don'?t|do\s+not|stop)\s+call(?:ing)?\s+me\b|\bcall\s+me\s+by\s+my\s+(?:real\s+)?name\b/i;
// Words that end a name: "call me Luna please", "call me Luna, thanks".
const STOP_WORDS = new Set(["please", "pls", "plz", "thanks", "thx", "ty", "ok", "okay", "from", "now", "instead", "then", "and", "or", "but", "if", "when", "because", "lol", "haha", "o7", "o/"]);
// Not names: "call me later", "call me maybe", "my name is not...".
const NOT_NAMES = new Set(["later", "maybe", "back", "when", "if", "anytime", "sometime", "tomorrow", "not", "nothing", "none", "a", "an", "the", "that", "this", "what", "whatever", "whenever", "crazy", "out", "up", "in", "on"]);

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  filter: lazy("./playerBotChatFilterRuntime"),
};

let names = null;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function load() {
  if (names) return names;
  names = {};
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", STORE_ROW);
    if (result && result.success && result.data && typeof result.data === "object") names = result.data;
  } catch (_) { names = {}; }
  return names;
}

function save() {
  try { deps.repo().write("playerBots", STORE_ROW, names || {}); } catch (_) { /* kept in memory until the next write */ }
}

// The name a message asks for: { name }, { reset: true }, or null.
function detect(message) {
  const text = String(message || "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 300) return null;
  if (RESET.test(text)) return { reset: true };
  const match = ASK.exec(text);
  if (!match) return null;
  const words = [];
  for (const raw of match[1].split(/\s+/)) {
    const word = raw.replace(/[.,!?;:"'”]+$/g, "");
    if (!word || STOP_WORDS.has(word.toLowerCase())) break;
    words.push(word);
    if (/[.,!?;:]$/.test(raw) || words.length >= 3) break;
  }
  const name = words.join(" ").trim().slice(0, MAX_LENGTH).trim();
  if (name.length < 2 || NOT_NAMES.has(name.toLowerCase().split(" ")[0])) return null;
  if (/https?:|www\.|<|>|@|\d{5,}/i.test(name)) return null;
  return { name };
}

// Records what a player asked to be called. Returns { changed, name } or null.
function noteMessage(playerID, message) {
  const id = positive(playerID);
  if (!id) return null;
  const asked = detect(message);
  if (!asked) return null;
  const all = load();
  const key = String(id);
  if (asked.reset) {
    if (!all[key]) return null;
    delete all[key];
    save();
    return { changed: true, name: "" };
  }
  if (!deps.filter().allowed(asked.name)) return null;
  if (all[key] && all[key].name === asked.name) return { changed: false, name: asked.name };
  delete all[key];
  all[key] = { name: asked.name, at: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > MAX_PLAYERS) for (const drop of keys.slice(0, keys.length - MAX_PLAYERS)) delete all[drop];
  save();
  return { changed: true, name: asked.name };
}

function preferredName(playerID) {
  const entry = load()[String(positive(playerID))];
  return entry && entry.name ? String(entry.name) : "";
}

// The name to use for a player: what they asked for, or the fallback.
function nameFor(playerID, fallback = "") {
  return preferredName(playerID) || String(fallback || "");
}

module.exports = { detect, nameFor, noteMessage, preferredName, _testing: { deps, reset() { names = null; }, set(value) { names = value; } } };
