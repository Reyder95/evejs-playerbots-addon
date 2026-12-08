"use strict";

// The life loop (docs/living-universe.md): the GPU is kept busy with the
// pilots' own lives, not only with answering players.
//
// Each server snapshot carries `lives`: every pilot near a player and a slice
// of the roster in turn, each with its traits, mood, loyalty, feelings about
// players, situation and what it could honestly advertise. A few pilots at a
// time, the model decides for each: its mood and a private thought, small
// shifts of its traits when something warrants it, how it now feels about a
// player, and at most one thing to do (say something, post an ad, reach out
// to a player, offer work, apply to a player's corp, hold a grudge, quit,
// change career, retire). Most pilots simply carry on. The server checks and
// carries out the rest (playerBotLifeRuntime, playerBotSocialRuntime).
//
// Stories the server records come here too; the newsworthy ones get a
// headline for the Galactic News channel.
//
// Player chat always comes first: the loop waits whenever a chat line is
// being written, and stops when its time is up for this snapshot or when the
// brain's burst of background thinking ends (index.js burstWindow).

const BATCH = 4;
const BUDGET_MS = Number(process.env.BRAIN_LIFE_BUDGET_MS) || 25_000;
const INTENTS = new Set(["none", "say", "ad", "seek", "ask_help", "offer_work", "apply", "grudge", "quit", "career", "retire"]);
const RARE = new Set(["quit", "career", "retire"]);
const CAREERS = ["mining", "industry", "trade", "security", "piracy", "planetary"];
const NEWS_BATCH = 3;

function createLife({ askJSON, chatIdle, memory, prompts, filter, clean, state, remember, isPaused }) {
  const stats = { lives: 0, intents: 0, rareIntents: 0, headlines: 0, failed: 0, lastRunMs: 0 };
  const stories = []; // { storyID, text, importance }

  function noteStory(event) {
    if (!event || !(Number(event.importance) >= 2) || !event.text) return;
    stories.push({ storyID: Number(event.storyID) || 0, text: String(event.text).slice(0, 300), kind: String(event.kind || "") });
    if (stories.length > 40) stories.splice(0, stories.length - 40);
  }

  function corpEvents(corporationID) {
    try { return memory.corpGuide(corporationID).log.slice(-3).map((entry) => entry.text); } catch (_) { return []; }
  }

  function check(pilot, answer) {
    if (!answer || Number(answer.id) !== Number(pilot.characterID)) return null;
    const command = { type: "life", characterID: pilot.characterID };
    const mood = clean(answer.mood || "", 40);
    const thought = clean(answer.thought || "", 200);
    if (mood && filter.allowed(mood)) command.mood = mood;
    if (thought && filter.allowed(thought)) command.thought = thought;
    if (answer.traits && typeof answer.traits === "object") {
      const traits = {};
      for (const key of ["risk", "social", "greed", "loyalty", "cunning"]) {
        const value = Number(answer.traits[key]);
        if (Number.isFinite(value) && value) traits[key] = Math.max(-0.05, Math.min(0.05, value));
      }
      if (Object.keys(traits).length) command.traits = traits;
    }
    const known = new Set((pilot.feelings || []).map((row) => Number(row.playerID)));
    command.feelings = (Array.isArray(answer.feelings) ? answer.feelings : [])
      .filter((row) => row && known.has(Number(row.playerID)) && Number.isFinite(Number(row.score)))
      .slice(0, 3).map((row) => ({ playerID: Number(row.playerID), score: Math.max(-1, Math.min(1, Number(row.score))), big: row.big === true }));
    const intent = answer.intent && typeof answer.intent === "object" ? answer.intent : null;
    const kind = intent ? String(intent.kind || "none").toLowerCase() : "none";
    if (INTENTS.has(kind) && kind !== "none") {
      const text = clean(intent.text || "", 200);
      if (text && !filter.allowed(text)) return command;
      const playerID = Number(intent.playerID) || 0;
      const out = { kind, ...(text ? { text } : {}), ...(playerID && known.has(playerID) ? { playerID } : {}), why: clean(intent.why || "", 80) };
      if (kind === "say" && !pilot.heard) return command; // nobody to hear it
      if (["seek", "ask_help", "offer_work", "grudge", "apply"].includes(kind) && !out.playerID) return command;
      if (kind === "ad") out.ad = ["wts", "wtb", "recruit"].includes(String(intent.ad)) ? String(intent.ad) : "";
      if (kind === "offer_work") { out.work = String(intent.work || "escort"); out.pay = Number(intent.pay) || 0; }
      if (kind === "career") { if (!CAREERS.includes(String(intent.specialty))) return command; out.specialty = String(intent.specialty); }
      command.intent = out;
      stats.intents += 1;
      if (RARE.has(kind)) stats.rareIntents += 1;
    }
    return command;
  }

  async function lives(snapshot, deadline) {
    const pool = (snapshot.lives || []).filter((pilot) => pilot && pilot.characterID);
    const universe = snapshot.story || null;
    for (let index = 0; index < pool.length && Date.now() < deadline; index += BATCH) {
      if (isPaused()) return;
      await chatIdle(10_000);
      const batch = pool.slice(index, index + BATCH);
      let answer = null;
      try {
        answer = await askJSON(prompts.lifePrompt(batch.map((pilot) => ({ ...pilot, corpEvents: corpEvents(pilot.corporationID) })), universe), 120 * batch.length);
      } catch (_) { stats.failed += 1; continue; }
      const rows = Array.isArray(answer && answer.pilots) ? answer.pilots : [];
      for (const pilot of batch) {
        const command = check(pilot, rows.find((row) => row && Number(row.id) === Number(pilot.characterID)));
        if (!command) continue;
        stats.lives += 1;
        state.pending.push(command);
        if (command.thought) memory.corpLog(pilot.corporationID, `${pilot.name} (${command.mood || "thinking"}): ${command.thought}`);
        if (command.intent) remember(state.recentDecisions, { type: `life:${command.intent.kind}`, corporationID: pilot.corporationID, priorityIDs: [pilot.name] });
      }
    }
  }

  const recentHeadlines = [];
  async function headlines(deadline) {
    if (!stories.length || Date.now() >= deadline) return;
    const batch = stories.splice(0, NEWS_BATCH);
    try {
      const answer = await askJSON(prompts.newsPrompt(batch, recentHeadlines.slice(-8)), 120 * batch.length);
      for (const row of Array.isArray(answer && answer.headlines) ? answer.headlines : []) {
        const story = batch.find((entry) => entry.storyID === Number(row.storyID));
        const text = clean(row.text || "", 400);
        if (!story || !text || !filter.allowed(text)) continue;
        // A report that opens like a recent one is not used: the plain story
        // stands instead (variance, Luna 2026-12-07).
        const opening = text.toLowerCase().split(/\s+/).slice(0, 4).join(" ");
        if (recentHeadlines.some((old) => old.toLowerCase().split(/\s+/).slice(0, 4).join(" ") === opening)) continue;
        recentHeadlines.push(text);
        if (recentHeadlines.length > 30) recentHeadlines.splice(0, recentHeadlines.length - 30);
        state.pending.push({ type: "news", storyID: story.storyID, text });
        stats.headlines += 1;
      }
    } catch (_) { stats.failed += 1; }
  }

  // One pass per snapshot, within the time budget.
  async function run(snapshot, until = Infinity) {
    const started = Date.now();
    const deadline = Math.min(started + BUDGET_MS, until);
    await headlines(deadline);
    await lives(snapshot, deadline);
    stats.lastRunMs = Date.now() - started;
  }

  return { run, noteStory, stats };
}

module.exports = { createLife, INTENTS };
