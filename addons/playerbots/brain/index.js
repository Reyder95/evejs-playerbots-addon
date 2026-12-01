"use strict";

// Playerbots brain: a small service that thinks for the bots so the EveJS
// server does not have to. It sits between the server's bridge
// (playerBotBrainBridge.js) and an Ollama: the local playerbots-ollama
// container, or a remote Ollama / Open WebUI, chosen on the dashboard.
//
//   POST /v1/events   { events: [...], snapshot? } ->
//                     { lines: [{ eventID, text }], commands: [...] }
//   GET  /health      liveness and model state
//   GET  /v1/settings, POST /v1/settings   the dashboard's choices (live)
//   POST /v1/test     try a server: its models, or why it did not answer
//
// Chat lines: each "line" event (a bot was attacked, an intruder arrived) is
// turned into one short in-character local-chat line by the model, written
// for that bot's persona. Lines that miss the deadline are simply not
// returned; the server then uses its own emergency lines.
//
// Decisions: from the snapshot of bots near real players and the "attacked"
// events, the brain sends back whitelisted commands. Deterministic rules
// pick them (armed corpmates in the same system engage an attacker; a lone
// unarmed bot under fire goes home); the model is asked only for words, the
// part rules are worst at, which keeps it fast on a CPU.
//
// Environment (the starting values; the dashboard's saved settings win):
//   BRAIN_PORT (26010)  BRAIN_OLLAMA_URL (empty: the local container)
//   BRAIN_OLLAMA_API_KEY  BRAIN_MODEL (qwen2.5:14b)  BRAIN_CHAT_MODEL
//   BRAIN_LINE_TIMEOUT_MS (8000)  BRAIN_CONCURRENCY (2)
//   BRAIN_PULL_MODEL (1: pull missing models on a local Ollama)
//   BRAIN_SETTINGS_FILE (/data/brain-settings.json)

const http = require("node:http");
const memory = require("./memory");
const prompts = require("./prompts");
const filter = require("./filter");

const PORT = Number(process.env.BRAIN_PORT) || 26010;
// Settings: from the environment, overridden by the dashboard's saved
// choices in BRAIN_SETTINGS_FILE (in the brain's own volume). Two kinds of
// Ollama: "local" (the optional playerbots-ollama container in this compose
// project) or "remote" (an Ollama or Open WebUI on another machine).
const fs = require("node:fs");
const path = require("node:path");
const LOCAL_OLLAMA_URL = "http://playerbots-ollama:11434";
const SETTINGS_FILE = process.env.BRAIN_SETTINGS_FILE || path.join(path.dirname(process.env.BRAIN_MEMORY_FILE || "/data/brain-memory.json"), "brain-settings.json");
const ENV_URL = String(process.env.BRAIN_OLLAMA_URL || process.env.OLLAMA_URL || "").replace(/\/+$/, "");
const cfg = {};
function defaults() {
  const remote = Boolean(ENV_URL) && ENV_URL !== LOCAL_OLLAMA_URL;
  return {
    mode: remote ? "remote" : "local",
    remoteUrl: remote ? ENV_URL : "",
    // Open WebUI's built-in Ollama proxy (http://host:3000/ollama) needs an
    // Open WebUI API key; a bare Ollama needs none.
    apiKey: String(process.env.BRAIN_OLLAMA_API_KEY || "").trim(),
    // Decisions (jobs, corp strategy, personas) and chat can use different models.
    model: process.env.BRAIN_MODEL || "qwen2.5:14b",
    chatModel: process.env.BRAIN_CHAT_MODEL || "",
    // A 27B chat model may need loading back in after decisions ran on
    // another model, so a line may take several seconds.
    lineTimeoutMs: Number(process.env.BRAIN_LINE_TIMEOUT_MS) || 8_000,
    decisionTimeoutMs: Number(process.env.BRAIN_DECISION_TIMEOUT_MS) || 30_000,
    // Job picks are batched every few minutes so the GPU does not swap
    // models back and forth for every snapshot.
    jobDecisionMs: Number(process.env.BRAIN_JOB_DECISION_MS) || 180_000,
    // The model leaves the GPU after this long without requests.
    keepAlive: process.env.BRAIN_KEEP_ALIVE || "10m",
    // Models that, when loaded on the shared GPU, make the bots go quiet.
    pauseWhenLoaded: String(process.env.BRAIN_PAUSE_WHEN_LOADED || "gemma4"),
    concurrency: Math.max(1, Number(process.env.BRAIN_CONCURRENCY) || 2),
    pullModel: process.env.BRAIN_PULL_MODEL !== "0",
  };
}
const SETTING_LIMITS = {
  lineTimeoutMs: [1_000, 120_000], decisionTimeoutMs: [5_000, 600_000], jobDecisionMs: [30_000, 3_600_000], concurrency: [1, 16],
};
const KEY_MASK = "********";
function normalizeSettings(input, base) {
  const out = { ...base };
  if (!input || typeof input !== "object") return out;
  if (["local", "remote"].includes(input.mode)) out.mode = input.mode;
  if (typeof input.remoteUrl === "string") out.remoteUrl = input.remoteUrl.trim().replace(/\/+$/, "").slice(0, 300);
  if (typeof input.apiKey === "string" && input.apiKey !== KEY_MASK) out.apiKey = input.apiKey.trim().slice(0, 500);
  for (const key of ["model", "chatModel", "keepAlive", "pauseWhenLoaded"]) if (typeof input[key] === "string") out[key] = input[key].trim().slice(0, 200);
  for (const [key, [min, max]] of Object.entries(SETTING_LIMITS)) {
    if (input[key] !== undefined && input[key] !== "" && Number.isFinite(Number(input[key]))) out[key] = Math.max(min, Math.min(max, Math.trunc(Number(input[key]))));
  }
  if (typeof input.pullModel === "boolean") out.pullModel = input.pullModel;
  if (!out.model) out.model = base.model || "qwen2.5:14b";
  return out;
}
function loadSettings() {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")); } catch (_) { saved = null; }
  Object.assign(cfg, normalizeSettings(saved, defaults()));
}
function saveSettings(input) {
  const next = normalizeSettings(input, cfg);
  if (next.mode === "remote" && !/^https?:\/\/.+/i.test(next.remoteUrl)) throw new Error("A remote Ollama needs an http(s) address.");
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  const tmp = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, SETTINGS_FILE);
  Object.assign(cfg, next);
  return next;
}
loadSettings();
const ollamaUrl = () => (cfg.mode === "remote" ? cfg.remoteUrl : LOCAL_OLLAMA_URL);
// One model does everything (chat and decisions), so the GPU never swaps
// between two. With a separate chat model configured, the brain picks the
// faster of the two once: the smaller on disk when it starts (no model is
// loaded just to time it), or the faster measured by Test connection. It
// keeps that choice until settings change or Test picks again.
const speed = new Map(); // model -> { ms, at }, from Test connection
function noteSpeed(model, ms) {
  if (!model || !Number.isFinite(ms)) return;
  speed.set(model, { ms: Math.round(ms), at: Date.now() });
}
function modelCandidates() { return [...new Set([cfg.model, cfg.chatModel].filter(Boolean))]; }
function activeModel() { return state.activeModel || cfg.model; }
const chatModel = activeModel;
function pickActive(reason, choice) {
  if (!choice || choice === state.activeModel) return;
  state.activeModel = choice;
  state.activeReason = reason;
  console.log(`[brain] using ${choice} for chat and decisions (${reason})`);
}
async function timeModel(model, timeoutMs = 60_000) {
  const t0 = Date.now();
  await ollama("/api/generate", { model, prompt: "o7", stream: false, options: { num_predict: 4 }, keep_alive: cfg.keepAlive }, timeoutMs);
  noteSpeed(model, Date.now() - t0);
  return Date.now() - t0;
}

// Why calls to the model fail, so the dashboard can say it plainly.
function failureKind(error) {
  const name = String(error && error.name || "");
  const message = String(error && error.message || error || "");
  if (name === "TimeoutError" || name === "AbortError" || /aborted|timeout/i.test(message)) return "tooSlow";
  if (/^ollama \d+/.test(message)) return "refused";
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET/i.test(message)) return "unreachable";
  return "other";
}
function noteFailure(what, model, error) {
  state.failed += 1;
  const kind = failureKind(error);
  state.failures[kind] = (state.failures[kind] || 0) + 1;
  state.lastFailure = { at: new Date().toISOString(), what, model, kind, message: String(error && error.message || error || "").slice(0, 200) };
  if (Date.now() - (state.lastFailureLogAt || 0) > 60_000) {
    state.lastFailureLogAt = Date.now();
    console.log(`[brain] ${what} failed on ${model} (${kind}): ${state.lastFailure.message}`);
  }
  return kind;
}
const headers = () => ({ "content-type": "application/json", ...(cfg.mode === "remote" && cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) });
const pauseWords = () => String(cfg.pauseWhenLoaded || "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
// Settings as the dashboard sees them: the key itself is never sent back.
function publicSettings() {
  return { ...cfg, apiKey: cfg.apiKey ? KEY_MASK : "", localUrl: LOCAL_OLLAMA_URL, url: ollamaUrl() };
}
const CORP_STRATEGY_MS = 15 * 60_000;
const BANTER_MS = 20 * 60_000;
const GANG_CALL_MS = 30_000;
const DECISION_BATCH = 20;
const PRIORITY_IDS = ["economy", "logistics", "planetary", "security", "patrols", "wars", "sovereignty", "stations", "ships"];
const WORK_KINDS = ["mining", "industry", "trade", "planetary", "combat"];

const state = {
  modelReady: false, pulling: false, lastSnapshot: null, served: 0, failed: 0,
  failures: { tooSlow: 0, refused: 0, unreachable: 0, other: 0 }, lastFailure: null, lastFailureLogAt: 0, activeModel: null, activeReason: "",
  paused: false, pausedBy: null, pending: [], thinking: false,
  lastCorpStrategyAt: 0, lastJobsAt: 0, lastBanterBySystem: new Map(), lastGangCall: new Map(), decided: 0,
  manualPause: false, recentLines: [], recentDecisions: [], filtered: 0, personasPending: new Set(),
};

function remember(list, entry, limit = 40) {
  list.push({ at: new Date().toISOString(), ...entry });
  if (list.length > limit) list.splice(0, list.length - limit);
}

function isPaused() {
  return state.manualPause || state.paused;
}

const KIND_PROMPTS = {
  aid: "You were just attacked. Call your corporation mates in for help, naming the system.",
  taunt: "You were just attacked by {attacker}. Talk back to them: short, cocky, EVE Online local-chat style.",
  intruder: "{attacker} entered your corporation's space. Warn them off or call the hunt, EVE Online style.",
  reply: "{attacker} just said in local: \"{heard}\". Answer them in character, briefly.",
};

function prompt(event) {
  const c = event.context || {};
  const persona = event.persona || {};
  const task = (KIND_PROMPTS[event.kind] || KIND_PROMPTS.taunt).replace(/\{(\w+)\}/g, (_, k) => String(c[k] ?? ""));
  return [
    `You are ${persona.name || c.name || "a capsuleer"}, an EVE Online pilot (${persona.specialty || c.specialty || "pilot"}) in ${c.corp || "a corporation"}, in system ${c.system || "unknown"}.`,
    c.job ? `You were busy with: ${c.job}.` : "",
    task,
    "Reply with ONE line of local chat, under 120 characters. No quotes, no emojis, no hashtags, no slurs.",
  ].filter(Boolean).join("\n");
}

async function ollama(path, body, timeoutMs) {
  const response = await fetch(`${ollamaUrl()}${path}`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`ollama ${response.status}`);
  return response.json();
}

function clean(text) {
  const line = String(text || "").split("\n").map((part) => part.trim()).find(Boolean) || "";
  return line.replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").slice(0, 160);
}

// What the bot knows about the player it is talking to.
function memoryFor(event) {
  const c = event.context || {};
  const playerID = Number(c.playerID || event.playerID) || 0;
  return {
    persona: memory.persona(event.characterID),
    relation: playerID ? memory.relation(event.characterID, playerID, c.allied === true) : (c.allied ? { kind: "ally" } : null),
    conversation: playerID ? memory.conversation(event.characterID, playerID) : [],
    intel: event.persona && event.persona.corporationID ? memory.corpIntel(event.persona.corporationID, 3) : [],
  };
}

async function writeLine(event) {
  ensurePersona(event);
  const model = chatModel();
  let result;
  try {
    result = await ollama("/api/generate", {
      model,
      prompt: prompts.chatPrompt(event, memoryFor(event)),
      stream: false,
      options: { num_predict: 64, temperature: 0.95, top_p: 0.9 },
      keep_alive: cfg.keepAlive,
    }, cfg.lineTimeoutMs);
  } catch (error) {
    noteFailure("chat line", model, error);
    return "";
  }
  const text = clean(result && result.response);
  if (!text) return "";
  if (!filter.allowed(text)) {
    state.filtered += 1;
    return "";
  }
  const c = event.context || {};
  const playerID = Number(c.playerID) || 0;
  if (playerID) {
    if (c.heard) memory.said(event.characterID, playerID, c.attacker || "them", c.heard);
    memory.said(event.characterID, playerID, "you", text);
  }
  remember(state.recentLines, { characterID: event.characterID, name: (event.persona || {}).name, kind: event.kind, text });
  return text;
}

// A personality for each bot, made once by the decision model and kept.
function ensurePersona(event) {
  const id = Number(event.characterID) || 0;
  if (!id || memory.persona(id) || state.personasPending.has(id)) return;
  state.personasPending.add(id);
  askJSON(prompts.personaPrompt(event.persona || {}), 80)
    .then((answer) => { if (answer && answer.temper) memory.setPersona(id, answer); })
    .catch((error) => noteFailure("persona", activeModel(), error))
    .finally(() => state.personasPending.delete(id));
}

// Game events the server reports: they feed memory and the threat rules.
function learn(events) {
  for (const event of events) {
    if (event.type === "attacked" && event.attackerCharacterID) memory.attacked(event.characterID, event.attackerCharacterID, event.attackerName);
    if (event.type === "loss" && event.killerCharacterID) memory.killedBy(event.characterID, event.killerCharacterID, event.killerName);
    if (event.type === "kill" && event.victimCharacterID) memory.killed(event.characterID, event.victimCharacterID, event.victimName);
    if (event.type === "sighting" && event.corporationID) memory.sighting(event.corporationID, event.playerCharacterID, event.playerName, event.systemID);
  }
}

// Run at most cfg.concurrency generations at once.
const LINE_BUDGET_MS = Number(process.env.BRAIN_LINE_BUDGET_MS) || 6_000;
const lineJobs = new Map(); // eventID -> promise
const finishedLines = []; // { eventID, text, at }
let linesRunning = 0;
const lineWaiters = [];
async function lineSlot() {
  if (linesRunning < cfg.concurrency) { linesRunning += 1; return; }
  await new Promise((resolve) => lineWaiters.push(resolve));
  linesRunning += 1;
}
function releaseLineSlot() {
  linesRunning -= 1;
  const next = lineWaiters.shift();
  if (next) next();
}
function startLine(event) {
  if (lineJobs.has(event.id)) return;
  const job = (async () => {
    await lineSlot();
    try {
      const text = await writeLine(event);
      if (text) finishedLines.push({ eventID: event.id, text, at: Date.now() });
    } catch (error) { noteFailure("chat line", chatModel(), error); } finally { releaseLineSlot(); lineJobs.delete(event.id); }
  })();
  lineJobs.set(event.id, job);
}

async function mapLimited(items, worker) {
  const out = [];
  let index = 0;
  const runners = Array.from({ length: Math.min(cfg.concurrency, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++];
      try { out.push(await worker(item)); } catch (error) { noteFailure("line", chatModel(), error); }
    }
  });
  await Promise.all(runners);
  return out.filter(Boolean);
}

// Deterministic decisions: who helps whom, who leaves.
function decide(events, snapshot) {
  const commands = [];
  if (!snapshot || !Array.isArray(snapshot.bots)) return commands;
  for (const event of events) {
    if (event.type !== "attacked" || !event.attackerCharacterID) continue;
    const victim = snapshot.bots.find((bot) => bot.characterID === event.characterID);
    const corp = victim ? victim.corporationID : 0;
    const helpers = snapshot.bots.filter((bot) => bot.characterID !== event.characterID && bot.corporationID === corp &&
      bot.systemID === event.systemID && bot.inSpace && ["security", "piracy"].includes(bot.specialty)).slice(0, 4);
    for (const helper of helpers) commands.push({ type: "engage", characterID: helper.characterID, targetCharacterID: event.attackerCharacterID });
  }
  return commands;
}

// ---------------------------------------------------------------- thinking

// Ask the model for JSON; null when it cannot answer in time or well.
async function askJSON(promptText, maxTokens) {
  if (isPaused()) return null;
  const result = await ollama("/api/generate", {
    model: activeModel(), prompt: promptText, stream: false, format: "json",
    options: { num_predict: maxTokens, temperature: 0.4 }, keep_alive: cfg.keepAlive,
  }, cfg.decisionTimeoutMs);
  try { return JSON.parse(String(result && result.response || "")); } catch (_) { return null; }
}

// The next job for idle bots near players.
async function chooseJobs(snapshot) {
  const idle = (snapshot.bots || []).filter((bot) => bot.idle).slice(0, DECISION_BATCH * 3);
  for (let index = 0; index < idle.length; index += DECISION_BATCH) {
    const batch = idle.slice(index, index + DECISION_BATCH);
    const players = (snapshot.players || []).map((p) => `player ${p.characterID} in system ${p.systemID}`).join("; ");
    const answer = await askJSON([
      "You direct EVE Online pilots so they behave like real players. Real players are nearby: " + (players || "none") + ".",
      `For each pilot pick its next job from: ${WORK_KINDS.join(", ")}. Respect each pilot's specialty most of the time, but vary work like a real corporation would.`,
      "Pilots: " + JSON.stringify(batch.map((b) => ({ id: b.characterID, specialty: b.specialty, system: b.systemID, inSpace: b.inSpace }))),
      'Answer JSON only: {"jobs":[{"id":123,"kind":"mining"}]}',
    ].join("\n"), 400);
    for (const job of (answer && answer.jobs) || []) {
      if (WORK_KINDS.includes(String(job.kind))) {
        state.pending.push({ type: "assign", characterID: Number(job.id), kind: String(job.kind) });
        remember(state.recentDecisions, { type: "assign", characterID: Number(job.id), kind: String(job.kind) });
      }
    }
    state.decided += batch.length;
  }
}

// Each bot corporation's priorities, every 15 minutes.
async function corpStrategy(snapshot) {
  const corporations = (snapshot.corporations || []).slice(0, 200);
  for (let index = 0; index < corporations.length; index += 25) {
    const batch = corporations.slice(index, index + 25);
    const answer = await askJSON([
      "You run EVE Online corporations like player CEOs. For each corporation choose 2 to 4 priorities, most important first.",
      `Priorities: ${PRIORITY_IDS.join(", ")}. A corporation under attack (hostile: true) should weigh security and patrols.`,
      "You may also declare war on a rival corporation (warOn: its id, from this list or the players' corporations) when it competes for space or trade or keeps killing your pilots, and say whether your capital ships should join fights near players (capitals: true or false). Leave them out when unsure.",
      "Corporations: " + JSON.stringify(batch),
      "Player corporations nearby: " + JSON.stringify([...new Set((snapshot.players || []).map((p) => p.corporationID))].slice(0, 30)),
      'Answer JSON only: {"corporations":[{"id":123,"priorities":["economy","security"],"warOn":456,"capitals":false}]}',
    ].join("\n"), 700);
    for (const corp of (answer && answer.corporations) || []) {
      if (Number(corp.warOn) > 0) {
        state.pending.push({ type: "declare-war", corporationID: Number(corp.id), targetCorporationID: Number(corp.warOn) });
        remember(state.recentDecisions, { type: "declare-war", corporationID: Number(corp.id), priorityIDs: [`war on ${corp.warOn}`] });
      }
      if (typeof corp.capitals === "boolean") {
        state.pending.push({ type: "capital-commit", corporationID: Number(corp.id), commit: corp.capitals });
      }
      const ids = (corp.priorities || []).map(String).filter((id) => PRIORITY_IDS.includes(id)).slice(0, 4);
      if (ids.length) {
        state.pending.push({ type: "corp-priorities", corporationID: Number(corp.id), priorityIDs: ids });
        remember(state.recentDecisions, { type: "corp-priorities", corporationID: Number(corp.id), priorityIDs: ids });
      }
    }
  }
}

// Gangs fighting near players: the brain may call the primary or a retreat.
async function gangCalls(snapshot) {
  for (const gang of (snapshot.gangs || []).slice(0, 6)) {
    if (!gang.enemies || !gang.enemies.length) continue;
    if (Date.now() - Number(state.lastGangCall.get(gang.id) || 0) < GANG_CALL_MS) continue;
    state.lastGangCall.set(gang.id, Date.now());
    const answer = await askJSON([
      "You are the fleet commander of a small EVE Online gang fighting players.",
      `Gang: ${JSON.stringify({ purpose: gang.purpose, members: gang.members, tank: gang.tank, losses: gang.losses, primary: gang.primary })}.`,
      `Enemies on grid: ${JSON.stringify(gang.enemies)}.`,
      "Pick the primary (an enemy entityID) and say whether to retreat (true only when losing badly).",
      'Answer JSON only: {"primary":123,"retreat":false}',
    ].join("\n"), 120);
    if (!answer) continue;
    if (Number(answer.primary) > 0 && gang.enemies.some((enemy) => enemy.entityID === Number(answer.primary))) {
      state.pending.push({ type: "gang-primary", gangID: gang.id, targetEntityID: Number(answer.primary) });
      remember(state.recentDecisions, { type: "gang-primary", corporationID: gang.corporationID, priorityIDs: [`gang ${gang.id} primary ${answer.primary}`] });
    }
    if (answer.retreat === true) {
      state.pending.push({ type: "gang-retreat", gangID: gang.id, retreat: true });
      remember(state.recentDecisions, { type: "gang-retreat", corporationID: gang.corporationID, priorityIDs: [`gang ${gang.id} retreat`] });
    }
  }
}

// A short exchange between two bots where players can hear it.
async function banter(snapshot) {
  const playerSystems = new Set((snapshot.players || []).map((p) => p.systemID));
  const bySystem = new Map();
  for (const bot of snapshot.bots || []) {
    if (!playerSystems.has(bot.systemID)) continue;
    if (!bySystem.has(bot.systemID)) bySystem.set(bot.systemID, []);
    bySystem.get(bot.systemID).push(bot);
  }
  for (const [systemID, bots] of bySystem) {
    if (bots.length < 2 || Date.now() - Number(state.lastBanterBySystem.get(systemID) || 0) < BANTER_MS) continue;
    state.lastBanterBySystem.set(systemID, Date.now());
    const [a, b] = bots.sort(() => Math.random() - 0.5);
    const answer = await askJSON([
      `Two EVE Online pilots chat in local. ${a.name} (${a.specialty}, doing ${a.job ? a.job.kind : "nothing"}) and ${b.name} (${b.specialty}, doing ${b.job ? b.job.kind : "nothing"}).`,
      "Write a two-line exchange, casual player banter, under 100 characters each, no slurs.",
      'Answer JSON only: {"first":"...","second":"..."}',
    ].join("\n"), 120);
    for (const [who, text] of [[a, answer && answer.first], [b, answer && answer.second]]) {
      const line = clean(text);
      if (!line || !filter.allowed(line)) continue;
      state.pending.push({ type: "say", characterID: who.characterID, text: line });
      remember(state.recentLines, { characterID: who.characterID, name: who.name, kind: "banter", text: line });
    }
  }
}

async function think(snapshot) {
  if (state.thinking || isPaused() || !state.modelReady || !snapshot) return;
  state.thinking = true;
  try {
    if (Date.now() - state.lastJobsAt >= cfg.jobDecisionMs) {
      state.lastJobsAt = Date.now();
      await chooseJobs(snapshot);
    }
    if (Date.now() - state.lastCorpStrategyAt >= CORP_STRATEGY_MS) {
      state.lastCorpStrategyAt = Date.now();
      await corpStrategy(snapshot);
    }
    await gangCalls(snapshot);
    await banter(snapshot);
  } catch (error) {
    noteFailure("decision", activeModel(), error);
  } finally {
    state.thinking = false;
  }
  if (state.pending.length > 2_000) state.pending.splice(0, state.pending.length - 2_000);
}

// Go quiet while another model (gemma4 by default) is loaded on the GPU.
async function checkPause() {
  try {
    const loaded = await fetch(`${ollamaUrl()}/api/ps`, { headers: headers(), signal: AbortSignal.timeout(5_000) }).then((r) => r.json());
    const names = (loaded.models || []).map((m) => String(m.name || m.model || "").toLowerCase());
    const by = names.find((name) => pauseWords().some((word) => name.startsWith(word)));
    state.paused = Boolean(by);
    state.pausedBy = by || null;
  } catch (_) {
    // An unreachable server is not a reason to stop: lines just time out.
  }
}

async function handleEvents(body) {
  const events = Array.isArray(body && body.events) ? body.events.slice(0, 64) : [];
  learn(events);
  if (body && body.snapshot) {
    state.lastSnapshot = body.snapshot;
    think(body.snapshot).catch(() => {});
  }
  // Lines are written in the background, cfg.concurrency at a time. A request
  // waits up to LINE_BUDGET_MS for its own; lines that take longer are sent
  // with the next request (the server polls while it waits for one).
  if (state.modelReady && !isPaused()) {
    for (const event of events.filter((item) => item.type === "line")) startLine(event);
  }
  const own = events.filter((item) => item.type === "line").map((item) => lineJobs.get(item.id)).filter(Boolean);
  if (own.length) await Promise.race([Promise.allSettled(own), new Promise((resolve) => setTimeout(resolve, LINE_BUDGET_MS))]);
  const lines = finishedLines.splice(0).filter((line) => Date.now() - line.at < 60_000).map(({ eventID, text }) => ({ eventID, text }));
  state.served += lines.length;
  const commands = [...decide(events, state.lastSnapshot), ...state.pending.splice(0, 400)];
  return { lines, commands, brain: { online: state.modelReady && !isPaused(), pausedBy: state.manualPause ? "dashboard" : state.pausedBy } };
}

// The dashboard's view of the brain.
function overview() {
  return {
    model: activeModel(), chatModel: activeModel(), activeReason: state.activeReason || "", decisionModel: cfg.model, ollama: ollamaUrl(), mode: cfg.mode, modelReady: state.modelReady, lastError: state.lastError || null,
    online: state.modelReady && !isPaused(), paused: isPaused(), pausedBy: state.manualPause ? "dashboard" : state.pausedBy,
    served: state.served, decided: state.decided, filtered: state.filtered, failed: state.failed, pending: state.pending.length,
    failures: state.failures, lastFailure: state.lastFailure, configuredChatModel: cfg.chatModel || cfg.model,
    speeds: Object.fromEntries(modelCandidates().map((model) => [model, speed.has(model) ? speed.get(model).ms : null])), lineTimeoutMs: cfg.lineTimeoutMs,
    memory: memory.stats(), memoryFile: memory.FILE,
    recentLines: state.recentLines.slice(-25).reverse(),
    recentDecisions: state.recentDecisions.slice(-25).reverse(),
    grudges: memory.topGrudges(20),
  };
}


async function testServer(body = {}) {
  const mode = body.mode === "remote" ? "remote" : body.mode === "local" ? "local" : cfg.mode;
  const url = mode === "remote" ? String(body.remoteUrl || cfg.remoteUrl || "").trim().replace(/\/+$/, "") : LOCAL_OLLAMA_URL;
  const key = typeof body.apiKey === "string" && body.apiKey !== KEY_MASK ? body.apiKey.trim() : cfg.apiKey;
  if (!/^https?:\/\/.+/i.test(url)) return { ok: false, mode, url, error: "Enter an http(s) address." };
  const started = Date.now();
  try {
    const response = await fetch(`${url}/api/tags`, {
      headers: { "content-type": "application/json", ...(mode === "remote" && key ? { authorization: `Bearer ${key}` } : {}) },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return { ok: false, mode, url, ms: Date.now() - started, error: `answered ${response.status}${response.status === 401 || response.status === 403 ? " (check the API key)" : ""}` };
    const tags = await response.json();
    const models = (tags.models || []).map((m) => String(m.name || m.model || "")).filter(Boolean).sort();
    // How long each chosen model takes to say one word, cold or warm: a chat
    // model slower than the line timeout means bots fall back to built-in lines.
    const timings = [];
    const wanted = [...new Set([body.model || cfg.model, body.chatModel || cfg.chatModel || body.model || cfg.model].filter(Boolean))];
    for (const name of wanted) {
      if (!models.some((m) => m.startsWith(name))) { timings.push({ model: name, ok: false, error: "not on this server" }); continue; }
      const t0 = Date.now();
      try {
        const answer = await fetch(`${url}/api/generate`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(mode === "remote" && key ? { authorization: `Bearer ${key}` } : {}) },
          body: JSON.stringify({ model: name, prompt: "o7", stream: false, options: { num_predict: 4 }, keep_alive: cfg.keepAlive }),
          signal: AbortSignal.timeout(60_000),
        });
        timings.push({ model: name, ok: answer.ok, ms: Date.now() - t0, ...(answer.ok ? {} : { error: `answered ${answer.status}` }) });
        if (answer.ok && url === ollamaUrl()) noteSpeed(name, Date.now() - t0);
      } catch (error) {
        timings.push({ model: name, ok: false, ms: Date.now() - t0, error: error.message });
      }
    }
    const fastest = timings.filter((row) => row.ok).sort((a, b) => a.ms - b.ms)[0];
    if (fastest && url === ollamaUrl() && modelCandidates().includes(fastest.model)) pickActive("the fastest on Test connection", fastest.model);
    return { ok: true, mode, url, ms: Date.now() - started, models, timings, lineTimeoutMs: cfg.lineTimeoutMs, using: activeModel() };
  } catch (error) {
    return { ok: false, mode, url, ms: Date.now() - started,
      error: mode === "local" ? `${error.message}. Is the local Ollama container running? (COMPOSE_PROFILES=local-brain or local-brain-gpu in .env, then rebuild)` : error.message };
  }
}

async function ensureModel() {
  if (state.pulling) return;
  state.pulling = true;
  try {
    const tags = await fetch(`${ollamaUrl()}/api/tags`, { headers: headers(), signal: AbortSignal.timeout(5_000) }).then((r) => r.json());
    for (const name of modelCandidates()) {
      const have = (tags.models || []).some((m) => String(m.name || "").startsWith(name));
      if (!have && cfg.pullModel && cfg.mode === "local") {
        console.log(`[brain] pulling ${name} ...`);
        await ollama("/api/pull", { name, stream: false }, 60 * 60_000);
      }
    }
    // One model for everything: the smaller of the two on disk, unless Test
    // connection already timed them.
    if (!state.activeModel) {
      const sizes = new Map((tags.models || []).map((m) => [String(m.name || m.model || ""), Number(m.size) || 0]));
      const sizeOf = (name) => { for (const [key, size] of sizes) if (key.startsWith(name)) return size; return 0; };
      const present = modelCandidates().filter((name) => sizeOf(name) > 0);
      const smallest = present.sort((a, b) => sizeOf(a) - sizeOf(b))[0] || cfg.model;
      pickActive(present.length > 1 ? "the smaller model" : "the only model", smallest);
    }
    // Warm it so the first line is fast.
    await timeModel(activeModel(), 300_000);
    state.modelReady = true;
    console.log(`[brain] model ${activeModel()} ready on ${cfg.mode} Ollama (${speed.get(activeModel()).ms} ms)`);
  } catch (error) {
    state.lastError = String(error.message || error).slice(0, 200);
    console.log(`[brain] model not ready yet: ${error.message}; retrying in 30 s`);
    setTimeout(() => { state.pulling = false; ensureModel(); }, 30_000).unref();
    return;
  }
  state.pulling = false;
}

const server = http.createServer((request, response) => {
  const send = (status, payload) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(payload));
  };
  if (request.method === "GET" && request.url === "/health") {
    return send(200, { ok: true, model: cfg.model, mode: cfg.mode, ollama: ollamaUrl(), modelReady: state.modelReady, paused: state.paused, pausedBy: state.pausedBy,
      served: state.served, decided: state.decided, pending: state.pending.length, failed: state.failed });
  }
  if (request.method === "GET" && request.url === "/v1/overview") return send(200, overview());
  const readBody = (handler) => {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; if (raw.length > 100_000) request.destroy(); });
    request.on("end", async () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch (_) { return send(400, { error: "bad JSON" }); }
      try { send(200, await handler(body)); } catch (error) { send(400, { error: String(error.message || error).slice(0, 300) }); }
      return undefined;
    });
  };
  if (request.method === "GET" && request.url === "/v1/settings") return send(200, publicSettings());
  // Saved choices apply at once: the model is checked (and pulled on a local
  // Ollama) again on the new server.
  if (request.method === "POST" && request.url === "/v1/settings") {
    readBody(async (body) => {
      saveSettings(body);
      speed.clear(); // a new server or model is timed again
      state.activeModel = null;
      state.modelReady = false;
      state.pulling = false;
      state.lastError = null;
      ensureModel();
      checkPause();
      return publicSettings();
    });
    return undefined;
  }
  // Try a server before saving it: its models, or why it did not answer.
  if (request.method === "POST" && request.url === "/v1/test") {
    readBody((body) => testServer(body));
    return undefined;
  }
  if (request.method === "POST" && request.url === "/v1/pause") {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      try { state.manualPause = JSON.parse(raw || "{}").paused === true; } catch (_) { /* keep */ }
      send(200, { paused: isPaused(), manualPause: state.manualPause });
    });
    return undefined;
  }
  if (request.method === "POST" && request.url === "/v1/events") {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; if (raw.length > 2_000_000) request.destroy(); });
    request.on("end", async () => {
      try {
        send(200, await handleEvents(JSON.parse(raw || "{}")));
      } catch (error) {
        send(400, { error: String(error.message || error).slice(0, 200) });
      }
    });
    return undefined;
  }
  return send(404, { error: "not found" });
});

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => console.log(`[brain] listening on ${PORT}, model ${cfg.model} on ${cfg.mode} Ollama`));
  memory.load();
  setInterval(() => memory.save(), 30_000).unref();
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { memory.save(true); process.exit(0); });
  ensureModel();
  checkPause();
  setInterval(checkPause, 30_000).unref();
}

module.exports = { prompt, clean, decide, handleEvents, checkPause, chooseJobs, corpStrategy, banter, overview, learn, memoryFor, state,
  settings: { cfg, normalizeSettings, defaults, publicSettings, saveSettings, loadSettings, testServer, LOCAL_OLLAMA_URL } };
