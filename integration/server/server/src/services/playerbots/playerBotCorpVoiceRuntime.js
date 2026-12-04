"use strict";

// Each corporation's brain guide (its "system prompt"). Two parts:
//   - the voice: rules its leadership writes (a player corporation's CEO,
//     staff, or the dashboard): how members talk to each other and to
//     strangers, how they answer danger, what they will not do;
//   - the lessons: what the brain learned for the corporation from what it
//     went through (losses, kills, fights, sightings), grown on its own in
//     the brain add-on and reported back here.
// The voice is saved in the playerBots table (row _playerBotCorpVoices) and
// sent to the brain with every line and snapshot. Both pass the slur filter.

const STORE_ROW = "/_playerBotCorpVoices";
const MAX_VOICE = 1_200;

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  filter: lazy("./playerBotChatFilterRuntime"),
  bridge: lazy("./playerBotBrainBridge"),
};

let voices = null;
const lessons = new Map(); // corporationID -> { lessons, revisedAt }

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function load() {
  if (voices) return voices;
  voices = {};
  try {
    const repo = deps.repo();
    repo.ensureTable("playerBots");
    const result = repo.read("playerBots", STORE_ROW);
    if (result && result.success && result.data && typeof result.data === "object") voices = result.data;
  } catch (_) { voices = {}; }
  return voices;
}

function save() {
  try { deps.repo().write("playerBots", STORE_ROW, voices || {}); } catch (_) { /* kept in memory until the next write */ }
}

function voiceFor(corporationID) {
  const entry = load()[String(positive(corporationID))];
  return entry && entry.text ? String(entry.text) : "";
}

// Every corporation with a voice among the given IDs: { [id]: text }.
function voicesFor(corporationIDs) {
  const all = load();
  const out = {};
  for (const raw of corporationIDs || []) {
    const key = String(positive(raw));
    if (all[key] && all[key].text) out[key] = String(all[key].text);
  }
  return out;
}

function tell(corporationID, voice) {
  try { deps.bridge().noteEvent("corp-voice", { corporationID: positive(corporationID), voice }); } catch (_) { /* sent with the next snapshot */ }
}

function setVoice(corporationID, text, options = {}) {
  const id = positive(corporationID);
  const value = String(text || "").replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").trim();
  if (!id) return { success: false, message: "A corporation is required." };
  if (!value) return { success: false, message: "Write the guide: how your pilots talk to each other and handle danger." };
  if (value.length > MAX_VOICE) return { success: false, message: `Keep the guide under ${MAX_VOICE} characters (it has ${value.length}).` };
  if (!deps.filter().available()) return { success: false, message: "The chat filter is not installed, so the guide cannot be checked; it was not saved." };
  if (!deps.filter().allowed(value)) return { success: false, message: "The guide has words the chat filter blocks (slurs); it was not saved." };
  load()[String(id)] = { text: value, at: Date.now() };
  if (options.save !== false) save();
  tell(id, value);
  return { success: true, message: "Guide saved. The corporation's pilots follow it from their next line and decision." };
}

function clearVoice(corporationID) {
  const id = positive(corporationID);
  if (!id) return { success: false, message: "A corporation is required." };
  delete load()[String(id)];
  save();
  tell(id, "");
  return { success: true, message: "Guide cleared. The pilots go back to the brain's own judgement and what it learned." };
}

// The learned lessons, as the brain last reported them.
function noteLessons(guides) {
  if (!Array.isArray(guides)) return;
  lessons.clear();
  for (const guide of guides.slice(0, 5_000)) {
    const id = positive(guide && guide.corporationID);
    if (!id) continue;
    lessons.set(id, { lessons: (guide.lessons || []).map((text) => String(text).slice(0, 160)).slice(0, 8), revisedAt: Number(guide.revisedAt) || 0 });
  }
}

function learnedFor(corporationID) {
  return lessons.get(positive(corporationID)) || { lessons: [], revisedAt: 0 };
}

function forgetLessons(corporationID) {
  const id = positive(corporationID);
  if (!id) return { success: false, message: "A corporation is required." };
  lessons.delete(id);
  let sent = false;
  try { sent = deps.bridge().noteEvent("corp-guide-forget", { corporationID: id }) === true; } catch (_) { sent = false; }
  return sent
    ? { success: true, message: "The brain forgets what it learned for this corporation and starts over." }
    : { success: false, message: "The brain is not connected; nothing to forget right now." };
}

function describe(corporationID) {
  const learned = learnedFor(corporationID);
  return { voice: voiceFor(corporationID), lessons: learned.lessons, revisedAt: learned.revisedAt };
}

module.exports = { MAX_VOICE, flush: save, clearVoice, describe, forgetLessons, learnedFor, noteLessons, setVoice, voiceFor, voicesFor,
  _testing: { deps, lessons, reset() { voices = null; lessons.clear(); }, set(value) { voices = value; } } };
