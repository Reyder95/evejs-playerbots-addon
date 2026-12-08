"use strict";

// Playerbots brain: a small service that thinks for the bots so the EveJS
// server does not have to. It sits between the server's bridge
// (playerBotBrainBridge.js) and a language model chosen on the dashboard:
// the local playerbots-ollama container, a remote Ollama / Open WebUI, any
// OpenAI-compatible API, or the Claude API (providers.js).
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
//   BRAIN_PORT (26010)  BRAIN_PROVIDER (ollama | openai | anthropic)
//   BRAIN_OLLAMA_URL (empty: the local container)  BRAIN_API_URL (openai or
//   anthropic; empty: the provider's own address)
//   BRAIN_OLLAMA_API_KEY / BRAIN_API_KEY  BRAIN_MODEL (qwen2.5:14b)  BRAIN_CHAT_MODEL
//   BRAIN_LINE_TIMEOUT_MS (8000)  BRAIN_CONCURRENCY (2)
//   BRAIN_PULL_MODEL (1: pull missing models on a local Ollama)
//   BRAIN_SETTINGS_FILE (/data/brain-settings.json)

const http = require("node:http");
const memory = require("./memory");
const prompts = require("./prompts");
const filter = require("./filter");
const banterRules = require("./banter");
const providers = require("./providers");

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
function envNumber(name, fallback) {
  const raw = process.env[name];
  return raw !== undefined && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
}
function defaults() {
  const remote = Boolean(ENV_URL) && ENV_URL !== LOCAL_OLLAMA_URL;
  const provider = providers.PROVIDERS.includes(String(process.env.BRAIN_PROVIDER || "").toLowerCase())
    ? String(process.env.BRAIN_PROVIDER).toLowerCase() : "ollama";
  return {
    provider,
    mode: remote ? "remote" : "local",
    remoteUrl: remote ? ENV_URL : "",
    // OpenAI-compatible or Claude API address; empty uses the provider's own.
    apiUrl: String(process.env.BRAIN_API_URL || "").trim().replace(/\/+$/, ""),
    // Open WebUI's built-in Ollama proxy (http://host:3000/ollama) needs an
    // Open WebUI API key; a bare Ollama needs none. OpenAI and Claude need theirs.
    apiKey: String(process.env.BRAIN_API_KEY || process.env.BRAIN_OLLAMA_API_KEY || "").trim(),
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
    // Empty: the brain never pauses for another model (Luna, 2026-12-04).
    pauseWhenLoaded: String(process.env.BRAIN_PAUSE_WHEN_LOADED || ""),
    concurrency: Math.max(1, Number(process.env.BRAIN_CONCURRENCY) || 2),
    // Background thinking (pilots' lives, news, memory summaries, corporation
    // reviews, job picks) runs in bursts: burstMs out of every burstEveryMs,
    // so the GPU rests in between. Chat lines are always answered, and pilots
    // a player can see still talk and fight between bursts.
    // burstEveryMs 0 thinks all the time (the old behaviour).
    burstEveryMs: envNumber("BRAIN_BURST_EVERY_MS", 30 * 60_000),
    burstMs: envNumber("BRAIN_BURST_MS", 5 * 60_000),
    pullModel: process.env.BRAIN_PULL_MODEL !== "0",
  };
}
const SETTING_LIMITS = {
  lineTimeoutMs: [1_000, 120_000], decisionTimeoutMs: [5_000, 600_000], jobDecisionMs: [30_000, 3_600_000], concurrency: [1, 16],
  burstEveryMs: [0, 86_400_000], burstMs: [0, 3_600_000],
};
const KEY_MASK = "********";
const ANTHROPIC_DEFAULT_MODEL = "claude-haiku-5-5";
function normalizeSettings(input, base) {
  const out = { ...base };
  if (!input || typeof input !== "object") return finishSettings(out, base);
  if (["local", "remote"].includes(input.mode)) out.mode = input.mode;
  if (providers.PROVIDERS.includes(input.provider)) out.provider = input.provider;
  if (typeof input.remoteUrl === "string") out.remoteUrl = input.remoteUrl.trim().replace(/\/+$/, "").slice(0, 300);
  if (typeof input.apiUrl === "string") out.apiUrl = input.apiUrl.trim().replace(/\/+$/, "").slice(0, 300);
  if (typeof input.apiKey === "string" && input.apiKey !== KEY_MASK) out.apiKey = input.apiKey.trim().slice(0, 500);
  for (const key of ["model", "chatModel", "keepAlive", "pauseWhenLoaded", "pinnedModel"]) if (typeof input[key] === "string") out[key] = input[key].trim().slice(0, 200);
  for (const [key, [min, max]] of Object.entries(SETTING_LIMITS)) {
    if (input[key] !== undefined && input[key] !== "" && Number.isFinite(Number(input[key]))) out[key] = Math.max(min, Math.min(max, Math.trunc(Number(input[key]))));
  }
  if (typeof input.pullModel === "boolean") out.pullModel = input.pullModel;
  return finishSettings(out, base);
}
function finishSettings(out, base) {
  // The old default paused the brain whenever gemma4 was loaded; it is gone.
  if (String(out.pauseWhenLoaded || "").trim().toLowerCase() === "gemma4") out.pauseWhenLoaded = "";
  if (!out.model) out.model = base.model || "qwen2.5:14b";
  out.provider = providers.PROVIDERS.includes(out.provider) ? out.provider : "ollama";
  // An Ollama tag means nothing to the Claude API: its fastest model instead.
  if (out.provider === "anthropic" && /:/.test(out.model)) out.model = ANTHROPIC_DEFAULT_MODEL;
  if (out.provider === "anthropic" && /:/.test(out.chatModel || "")) out.chatModel = "";
  return out;
}
function loadSettings() {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")); } catch (_) { saved = null; }
  Object.assign(cfg, normalizeSettings(saved, defaults()));
}
function saveSettings(input) {
  const next = normalizeSettings(input, cfg);
  if (next.provider === "ollama" && next.mode === "remote" && !/^https?:\/\/.+/i.test(next.remoteUrl)) throw new Error("A remote Ollama needs an http(s) address.");
  if (next.provider !== "ollama" && next.apiUrl && !/^https?:\/\/.+/i.test(next.apiUrl)) throw new Error("The API address must start with http:// or https://.");
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  const tmp = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, SETTINGS_FILE);
  Object.assign(cfg, next);
  return next;
}
loadSettings();
const ollamaUrl = () => (cfg.mode === "remote" ? cfg.remoteUrl : LOCAL_OLLAMA_URL);
const isOllama = () => (cfg.provider || "ollama") === "ollama";
// Where requests go and with which key (providers.js).
function target() {
  if (isOllama()) return { provider: "ollama", url: ollamaUrl(), apiKey: cfg.mode === "remote" ? cfg.apiKey : "" };
  return { provider: cfg.provider, url: providers.baseUrl({ provider: cfg.provider, url: cfg.apiUrl }), apiKey: cfg.apiKey };
}
const serverUrl = () => target().url;
// One completion from the chosen provider.
function complete(options) {
  return providers.generate(target(), { keepAlive: isOllama() ? cfg.keepAlive : undefined, model: activeModel(), ...options });
}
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
// A model picked by hand on the dashboard (pinnedModel) overrides "fastest
// first" until it is cleared; it is still the one model for everything.
function activeModel() { return cfg.pinnedModel || state.activeModel || cfg.model; }
const chatModel = activeModel;
function pickActive(reason, choice) {
  if (cfg.pinnedModel) { state.activeReason = "picked on the dashboard"; return; }
  if (!choice || choice === state.activeModel) return;
  state.activeModel = choice;
  state.activeReason = reason;
  console.log(`[brain] using ${choice} for chat and decisions (${reason})`);
}
async function timeModel(model, timeoutMs = 60_000) {
  const t0 = Date.now();
  await complete({ model, prompt: "o7", maxTokens: 4, timeoutMs });
  noteSpeed(model, Date.now() - t0);
  return Date.now() - t0;
}

// Why calls to the model fail, so the dashboard can say it plainly.
function failureKind(error) {
  const name = String(error && error.name || "");
  const message = String(error && error.message || error || "");
  if (name === "TimeoutError" || name === "AbortError" || /aborted|timeout/i.test(message)) return "tooSlow";
  if (/^(ollama|openai|anthropic) \d+/.test(message)) return "refused";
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
  return { ...cfg, apiKey: cfg.apiKey ? KEY_MASK : "", localUrl: LOCAL_OLLAMA_URL, url: serverUrl(), providers: providers.PROVIDERS,
    defaultUrls: providers.DEFAULT_URLS };
}
const CORP_STRATEGY_MS = 15 * 60_000;
// Bots chat among themselves often where a player can read local.
const BANTER_MS = Number(process.env.BRAIN_BANTER_MS) || 6 * 60_000;
// Bots do not banter over a player who is talking: they wait this long after
// the last thing a player said in that system.
const BANTER_QUIET_MS = 3 * 60_000;
// Corporation guides grow at most this often, a couple of corporations at a time.
const GUIDE_MS = Number(process.env.BRAIN_GUIDE_MS) || 30 * 60_000;
const GUIDE_BATCH = 2;
const GUIDE_MIN_EVENTS = 4;
const GANG_CALL_MS = 30_000;
const DECISION_BATCH = 20;
const PRIORITY_IDS = ["economy", "logistics", "planetary", "security", "patrols", "wars", "sovereignty", "stations", "ships"];
const WORK_KINDS = ["mining", "industry", "trade", "planetary", "combat"];

const state = {
  modelReady: false, pulling: false, lastSnapshot: null, served: 0, failed: 0,
  failures: { tooSlow: 0, refused: 0, unreachable: 0, other: 0 }, lastFailure: null, lastFailureLogAt: 0, activeModel: null, activeReason: "",
  paused: false, pausedBy: null, pending: [], thinking: false,
  lastCorpStrategyAt: 0, lastJobsAt: 0, lastBanterBySystem: new Map(), lastGangCall: new Map(), decided: 0,
  banterRejected: 0, conversations: new Map(), conversationLines: 0, conversationsDone: 0, summaries: 0,
  manualPause: false, recentLines: [], recentDecisions: [], filtered: 0, personasPending: new Set(),
  voices: new Map(), lastGuideAt: 0, guidesVersion: 0, guidesSent: -1, guidesGrown: 0,
};

// A corporation's own guide text, as the server last sent it.
function rememberVoice(corporationID, text) {
  const id = Number(corporationID) || 0;
  if (!id) return;
  const value = String(text || "").trim().slice(0, 1500);
  if (value) state.voices.set(id, value); else state.voices.delete(id);
  if (state.voices.size > 5_000) state.voices.delete(state.voices.keys().next().value);
}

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

// Ollama-only calls (pull, loaded models); words go through complete().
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

// One line, without quotes, at most max characters: a longer one ends at a
// sentence or a word, never mid-word (news reports were cut off at 160).
function clean(text, max = 160) {
  const line = (String(text || "").split("\n").map((part) => part.trim()).find(Boolean) || "")
    .replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (sentence > max * 0.4) return cut.slice(0, sentence + 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut.slice(0, max - 1)).replace(/[\s,;:-]+$/, "")}…`;
}

// A chat line as it will be said, or why not (Luna, 2026-12-06): never the
// pilot's own name, never "Name:" in front, never past 200 characters (it
// is asked again, not cut).
const LINE_MAX = 200;
// Words from the prompt a model sometimes copies instead of answering
// ("Tuna said in local: \"...\"", Luna 2026-12-06).
const PROMPT_ECHO = /\b(said (to you )?in (local|corp chat|fleet chat)|sent you a private message|mentioned you by name|answer them|write the next line|your situation \(facts|your grid right now|recent local chat in this system|the conversation you are in|answer json)\b/i;
function echoes(line, heard) {
  if (PROMPT_ECHO.test(line)) return true;
  const said = String(heard || "").replace(/\s+/g, " ").trim().toLowerCase();
  return said.length >= 12 && line.toLowerCase().includes(said);
}

function cleanLine(text, name = "", names = [], heard = "") {
  let line = String(text || "").split("\n").map((part) => part.trim()).find(Boolean) || "";
  line = line.replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").trim();
  const fold = (value) => String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  // "Ana Voss: hey" or "[Ana Voss] hey" with a pilot's name in front; other
  // openings ("Heads up: ...", "WTB: ...") are kept.
  const prefix = /^\[?([^\]:]{2,40}?)\]?:\s+/.exec(line);
  if (prefix) {
    const who = fold(prefix[1]).trim();
    const pilots = [name, ...names].map((value) => fold(value).trim()).filter(Boolean);
    if (pilots.some((pilot) => pilot === who || pilot.split(/\s+/)[0] === who)) line = line.slice(prefix[0].length).replace(/^["'`]+|["'`]+$/g, "").trim();
  }
  // Web links never go into chat: pilots are in the game (Luna, 2026-12-07:
  // "http://evewho.com/pilot/..."). In-game showinfo links are added later.
  line = line.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "").replace(/\b[a-z0-9-]+\.(?:com|net|org|io|gg)(?:\/\S*)?/gi, "").replace(/\s+/g, " ").replace(/\s+([.,!?])/g, "$1").trim();
  if (!line) return { text: "", why: "empty" };
  const own = fold(name).trim();
  if (own) {
    const folded = fold(line);
    const parts = [own, ...own.split(/\s+/).filter((part) => part.length >= 3)];
    if (parts.some((part) => new RegExp(`(^|[^a-z])${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(folded))) return { text: "", why: "it used your own name" };
  }
  if (echoes(line, heard)) return { text: "", why: "it repeated what was said to you instead of answering it" };
  if (line.length > LINE_MAX) return { text: "", why: `it was ${line.length} characters, over ${LINE_MAX}` };
  return { text: line, why: "" };
}

// What the bot knows about the player it is talking to.
function memoryFor(event) {
  const c = event.context || {};
  const playerID = Number(c.playerID || event.playerID) || 0;
  return {
    persona: memory.persona(event.characterID),
    relation: playerID ? memory.relation(event.characterID, playerID, c.allied === true) : (c.allied ? { kind: "ally" } : null),
    conversation: playerID ? memory.conversation(event.characterID, playerID) : [],
    gossip: playerID ? memory.gossipAbout(playerID, 4) : [],
    intel: event.persona && event.persona.corporationID ? memory.corpIntel(event.persona.corporationID, 3) : [],
    // The corporation's recent history: each bot speaks knowing it.
    corpEvents: event.persona && event.persona.corporationID ? memory.corpGuide(event.persona.corporationID).log.slice(-4).map((entry) => entry.text) : [],
    // The last lines with the player are in conversation above; recall adds
    // what is summed up of older talks with them.
    recall: (() => {
      const recall = memory.recall(event.characterID, playerID ? [{ id: playerID, name: c.attacker || "" }] : []);
      return { ...recall, people: recall.people.map((person) => ({ ...person, lines: [] })).filter((person) => person.summary) };
    })(),
  };
}

// The system prompt for a corporation: its leadership's guide (sent by the
// server with each event and snapshot) and the lessons learned here.
function guideFor(corporationID) {
  const id = Number(corporationID) || 0;
  return { voice: id ? state.voices.get(id) || "" : "", lessons: id ? memory.corpGuide(id).lessons : [] };
}

// What a bot can do when a player talks to it: the model calls these as
// tools, and the game carries them out (playerBotBrainBridge applyCommands).
const GAME_TOOLS = Object.freeze([
  { name: "fleet_up", description: "Join or form a fleet with the player you are talking to, when they ask you to fleet up, join them, or fly with them.",
    parameters: { type: "object", properties: {}, required: [] } },
  { name: "share_location", description: "Post a link to where you are right now in chat, when someone asks where you are or you want help to find you.",
    parameters: { type: "object", properties: {}, required: [] } },
  { name: "change_fit", description: "Go and refit your ship, when the player asks you to change your fit or your ship. style: what they asked for (for example armor, shield, missiles, drones, lasers), or empty.",
    parameters: { type: "object", properties: { style: { type: "string" } }, required: [] } },
  { name: "trade_deal", description: "Open a trade deal between your corporation and the player's corporation, when the player asks to trade with your corporation, open a trade deal or set up a trade route, or wants to buy from or sell to your corporation (WTS, WTB).",
    parameters: { type: "object", properties: {}, required: [] } },
  { name: "go_home", description: "Stop what you are doing and dock at home, when the player tells you to go home or dock up.",
    parameters: { type: "object", properties: {}, required: [] } },
  { name: "join_corp", description: "Leave your corporation and join the player's, ONLY when they asked you to join them and you have truly been won over (by how they treated you, their offer, or because your corporation is failing). Never just to be polite.",
    parameters: { type: "object", properties: {}, required: [] } },
  { name: "accept_work", description: "The player has agreed to the job you offered them (escort, mining or mercenary work): start it.",
    parameters: { type: "object", properties: {}, required: [] } },
]);
const TOOL_KINDS = new Set(["reply", "mention", "pm", "corp-reply", "fleet-reply"]);
const ASKS_FOR_ACTION = /\b(fleet|join|follow|with me|on me|x up|where|location|position|link|fit|refit|fitting|swap|ship|dock|go home|head home|return|come|trade deal|trade route|trade with|deal|wts|wtb|buy|buying|sell|selling|price|contract|corp|quit|leave|recruit|hire|job|work|deal|ok|okay|sure|yes|accept|in)\b/i;

// Chat comes first: decisions (job picks, corporation reviews, banter) wait
// while a chat line is being written, so a player's answer never queues
// behind a long review on a model that answers one request at a time.
async function chatIdle(maxMs = 20_000) {
  const until = Date.now() + maxMs;
  while (lineJobs.size > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 150));
}
const noTools = new Set(); // models that refused a tool list

function toolCommands(event, calls) {
  const commands = [];
  const c = event.context || {};
  const characterID = Number(event.characterID) || 0;
  const playerCharacterID = Number(c.playerID) || 0;
  for (const call of (calls || []).slice(0, 3)) {
    if (call.name === "fleet_up" && playerCharacterID) commands.push({ type: "fleet-up", characterID, playerCharacterID });
    else if (call.name === "trade_deal" && playerCharacterID) commands.push({ type: "trade-deal", characterID, playerCharacterID, room: c.room || "" });
    else if (call.name === "share_location") commands.push({ type: "share-location", characterID, room: c.room || "" });
    else if (call.name === "change_fit") commands.push({ type: "change-fit", characterID, style: String((call.arguments || {}).style || "").slice(0, 40) });
    else if (call.name === "go_home") commands.push({ type: "go-home", characterID });
    else if (call.name === "join_corp" && playerCharacterID) commands.push({ type: "join-corp", characterID, playerID: playerCharacterID });
    else if (call.name === "accept_work" && playerCharacterID) commands.push({ type: "accept-work", characterID, playerID: playerCharacterID });
  }
  return commands;
}

async function writeLine(event) {
  // A fleet order in plain words: JSON actions, not a chat line.
  if (event.kind === "interpret") {
    try {
      const answer = await askJSON(prompts.orderPrompt((event.context || {}).heard), 120);
      state.ordersRead = (state.ordersRead || 0) + 1;
      return answer ? JSON.stringify({ actions: Array.isArray(answer.actions) ? answer.actions.slice(0, 4) : [] }) : "";
    } catch (error) { noteFailure("fleet order", activeModel(), error); return ""; }
  }
  // Ship fits for a corporation (Settings > Ship fits): JSON, not a chat line.
  if (event.kind === "fit-suggest") {
    try {
      // Fits are long answers: a big model gets minutes, not the usual decision time.
      const answer = await askJSON(prompts.fitPrompt(event.context || {}), 900, prompts.BASE_SYSTEM, Math.max(cfg.decisionTimeoutMs, FIT_TIMEOUT_MS));
      return answer && Array.isArray(answer.fits) ? JSON.stringify({ fits: answer.fits.slice(0, 3), note: String(answer.note || "").slice(0, 300) }) : "";
    } catch (error) { noteFailure("ship fits", activeModel(), error); return ""; }
  }
  ensurePersona(event);
  const model = chatModel();
  const corporationID = Number(event.persona && event.persona.corporationID) || 0;
  if (corporationID && typeof event.voice === "string") rememberVoice(corporationID, event.voice);
  let response;
  const system = prompts.systemPrompt(guideFor(corporationID));
  const promptText = prompts.chatPrompt(event, memoryFor(event));
  // A player talking to a bot may ask it to do something: offer the tools.
  // Only when what they said reads like a request: a tool call costs a second
  // round trip to the model, and most chat is just chat.
  const heard = String((event.context || {}).heard || "");
  if (TOOL_KINDS.has(String(event.kind)) && !noTools.has(model) && ASKS_FOR_ACTION.test(heard)) {
    try {
      const answer = await providers.chatWithTools(target(), {
        model, system, tools: GAME_TOOLS, maxTokens: 96, temperature: 0.9, timeoutMs: cfg.lineTimeoutMs,
        keepAlive: isOllama() ? cfg.keepAlive : undefined,
        prompt: `${promptText}\nIf they ask you to do something you have a tool for, call the tool and also answer them in one line.`,
      });
      const commands = toolCommands(event, answer.toolCalls);
      for (const command of commands) {
        state.pending.push(command);
        remember(state.recentDecisions, { type: command.type, corporationID, priorityIDs: [String(command.style || command.playerCharacterID || "")] });
      }
      state.toolCalls = (state.toolCalls || 0) + commands.length;
      response = answer.text || (commands.length ? "On it." : "");
    } catch (error) {
      // A model without tools answers 400: remember it and write plain lines.
      if (Number(error && error.status) === 400) noTools.add(model);
      else { noteFailure("chat line", model, error); return ""; }
    }
  }
  if (response === undefined || response === "") {
    // A line that timed out was usually queued behind a longer request on a
    // model that answers one at a time: try once more, with room to spare,
    // while the server is still waiting for it.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await complete({
          model,
          system,
          prompt: promptText,
          maxTokens: 96,
          temperature: 0.95,
          timeoutMs: attempt ? Math.max(cfg.lineTimeoutMs, 12_000) : cfg.lineTimeoutMs,
        });
        break;
      } catch (error) {
        const kind = noteFailure("chat line", model, error);
        if (attempt || kind !== "tooSlow") return "";
        state.lineRetries = (state.lineRetries || 0) + 1;
      }
    }
  }
  const speakerName = String((event.persona || {}).name || (event.context || {}).name || "");
  const heardText = String((event.context || {}).heard || "");
  let checked = cleanLine(response, speakerName, [], heardText);
  if (!checked.text && response) {
    // One more try, told what was wrong; a player may be waiting.
    try {
      const again = await complete({ model, system, prompt: `${promptText}\nYour last answer was unusable (${checked.why}). Write a different line.`, maxTokens: 96, temperature: 0.95, timeoutMs: cfg.lineTimeoutMs });
      checked = cleanLine(again, speakerName, [], heardText);
    } catch (error) { noteFailure("chat line", model, error); }
  }
  const text = checked.text;
  if (!text) return "";
  if (!filter.allowed(text)) {
    state.filtered += 1;
    return "";
  }
  memory.spoke(event.characterID, text);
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
function corporationOf(event) {
  const direct = Number(event.corporationID) || 0;
  if (direct) return direct;
  const bot = ((state.lastSnapshot && state.lastSnapshot.bots) || []).find((entry) => entry.characterID === Number(event.characterID));
  return bot ? Number(bot.corporationID) || 0 : 0;
}

function learn(events) {
  for (const event of events) {
    const corporationID = corporationOf(event);
    const who = (event.persona && event.persona.name) || event.botName || "a pilot";
    if (event.type === "attacked" && event.attackerCharacterID) {
      memory.attacked(event.characterID, event.attackerCharacterID, event.attackerName);
      memory.diary(event.characterID, `Attacked by ${event.attackerName || "a pilot"}${event.systemName ? ` in ${event.systemName}` : ""}.`);
      memory.corpLog(corporationID, `${who} was attacked by ${event.attackerName || "a pilot"}${event.systemName ? ` in ${event.systemName}` : ""}.`);
    }
    if (event.type === "loss" && event.killerCharacterID) {
      memory.killedBy(event.characterID, event.killerCharacterID, event.killerName);
      memory.diary(event.characterID, `Lost ${event.shipName ? `my ${event.shipName}` : "my ship"} to ${event.killerName || "a pilot"}${event.systemName ? ` in ${event.systemName}` : ""}.`);
      memory.corpLog(corporationID, `${who} lost a ship to ${event.killerName || "a pilot"}.`);
    }
    if (event.type === "kill" && event.victimCharacterID) {
      memory.killed(event.characterID, event.victimCharacterID, event.victimName);
      memory.diary(event.characterID, `Killed ${event.victimName || "a pilot"}${event.shipName ? `'s ${event.shipName}` : ""}${event.systemName ? ` in ${event.systemName}` : ""}.`);
      memory.corpLog(corporationID, `${who} killed ${event.victimName || "a pilot"}.`);
    }
    if (event.type === "sighting" && event.corporationID) {
      memory.sighting(event.corporationID, event.playerCharacterID, event.playerName, event.systemID);
      memory.corpLog(event.corporationID, `Hostile ${event.playerName || "pilot"} was seen near home.`);
    }
    if (event.type === "player-name" && event.playerCharacterID) {
      memory.notePlayer(event.playerCharacterID, event.characterName);
      memory.callMe(event.playerCharacterID, event.name || "");
    }
    if (event.type === "structure-attacked" && event.corporationID) {
      memory.corpLog(event.corporationID, `Our ${event.structureName || "structure"} was attacked by ${event.attackerName || "hostiles"}; ${event.defenders || 0} pilots went to defend it.`);
    }
    if (event.type === "structure-timer" && event.corporationID) {
      memory.corpLog(event.corporationID, `We formed up to defend the ${event.structureName || "structure"} timer.`);
    }
    if (event.type === "structure-threat" && event.corporationID) {
      memory.corpLog(event.corporationID, `Someone threatened our ${event.structureName || "structure"}: "${String(event.report || "").slice(0, 100)}".`);
    }
    if (event.type === "sighting" && event.corporationID && event.report) {
      memory.corpLog(event.corporationID, `Intel in chat: "${String(event.report).slice(0, 100)}".`);
    }
    if (event.type === "story") {
      life.noteStory(event);
      for (const id of event.corporationIDs || []) memory.corpLog(id, String(event.text || "").slice(0, 200));
    }
    if (event.type === "corp-voice" && event.corporationID) rememberVoice(event.corporationID, event.voice);
    if (event.type === "corp-guide-forget" && event.corporationID) {
      memory.forgetCorpGuide(event.corporationID);
      state.guidesVersion += 1;
    }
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
// How long a ship-fit answer may take (the server waits a little longer).
const FIT_TIMEOUT_MS = Math.min(600_000, Number(process.env.BRAIN_FIT_TIMEOUT_MS) || 210_000);

async function askJSON(promptText, maxTokens, system = prompts.BASE_SYSTEM, timeoutMs = cfg.decisionTimeoutMs) {
  if (isPaused()) return null;
  const text = await complete({ system, prompt: promptText, maxTokens, temperature: 0.4, json: true, timeoutMs });
  return providers.parseJSON(text);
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
      "Each pilot's corporation has standing orders (goals that last): lean toward work that serves them, without leaving the specialty behind.",
      "Pilots: " + JSON.stringify(batch.map((b) => ({ id: b.characterID, specialty: b.specialty, system: b.systemID, inSpace: b.inSpace, ship: b.ship || undefined, wallet: b.wallet || undefined,
        orders: ((snapshot.orders || {})[b.corporationID] || []).map((order) => order.text) }))),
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

// Each bot corporation is reviewed about once an hour: its priorities, up to
// three standing orders (orders set on the dashboard are locked and kept),
// a war and whether its capitals join fights. Balance over focus: every
// corporation keeps every job staffed; orders only weigh the mix.
// Ship styles the brain may pick for a bot corporation's combat pilots
// (playerBotCorpShipStylesRuntime BRAIN_MAKERS and WEAPONS).
const SHIP_MAKERS = ["amarr", "caldari", "gallente", "minmatar", "navy"];
const SHIP_WEAPONS = ["drones", "missiles", "projectiles", "hybrids", "lasers"];
const ORDER_IDS = ["expand", "industry", "economy", "trade", "planetary", "defend", "raid", "fleet", "stations"];
const CORP_REVIEW_MS = 60 * 60_000;
async function corpStrategy(snapshot) {
  state.corpReviewedAt = state.corpReviewedAt || new Map();
  const now = Date.now();
  const corporations = (snapshot.corporations || [])
    .filter((corp) => now - Number(state.corpReviewedAt.get(Number(corp.corporationID)) || 0) >= CORP_REVIEW_MS)
    // A few corporations a pass (a pass comes with every snapshot, about
    // twice a minute), so the hourly review never holds the model for long.
    .slice(0, 10)
    .map((corp) => ({ ...corp, orders: (snapshot.orders || {})[corp.corporationID] || [],
      industry: (snapshot.industry || {})[corp.corporationID] || null }));
  for (const corp of corporations) state.corpReviewedAt.set(Number(corp.corporationID), now);
  for (let index = 0; index < corporations.length; index += 5) {
    const batch = corporations.slice(index, index + 5);
    await chatIdle();
    const answer = await askJSON([
      "You run EVE Online corporations like player CEOs. For each corporation choose 2 to 4 priorities, most important first, and up to 3 standing orders.",
      `Priorities: ${PRIORITY_IDS.join(", ")}. A corporation under attack (hostile: true) should weigh security and patrols.`,
      `Standing orders: ${ORDER_IDS.join(", ")}. Keep the orders marked locked; choose the rest for what the corporation is doing and needs (its members by job, whether it is under attack). Prefer balance: at most one combat order (defend or raid) unless it is at war. Change an order only for a reason.`,
      "You may also declare war on a rival corporation (warOn: its id, from this list or the players' corporations) when it competes for space or trade or keeps killing your pilots, and say whether your capital ships should join fights near players (capitals: true or false). Leave them out when unsure.",
      "Corporations: " + JSON.stringify(batch),
      "Player corporations nearby: " + JSON.stringify([...new Set((snapshot.players || []).map((p) => p.corporationID))].slice(0, 30)),
      `Ship style: shipStyle shows what a corporation's combat pilots fly (styles), who chose it (source: race is a stand-in, brain is yours, user is a player's) and canChoose. Only when canChoose is true, choose one (shipStyle: 1 or 2 makers from ${SHIP_MAKERS.join(", ")}, plus at most one weapon from ${SHIP_WEAPONS.join(", ")}) that suits the corporation's race, members and fights; it is kept, so choose for the long run. A corporation that keeps losing ships may switch. Otherwise leave shipStyle out.`,
      "Industry pass: each corporation's industry shows what it has queued, what it still needs (needs: ships and modules its own pilots fly) and a priced shortlist of products. Queue up to 2 items to build (build: typeID and quantity, with a short why): what it needs first; when it needs nothing, the best products from its shortlist. Only typeIDs from its needs or products. Leave build empty when its queue already covers it.",
      "Politics (rare, for a reason): the universe right now: " + JSON.stringify(snapshot.story ? { coalitions: snapshot.story.coalitions, incursions: snapshot.story.incursions, recent: (snapshot.story.recent || []).slice(0, 5).map((row) => row.text) } : {}) +
        ". A corporation may band together with friendly corporations from this list against common enemies (coalitionWith: their ids, coalitionName: a name); a coalition becomes a real alliance in the game under that name, so name it like one, walk out of its coalition when it is betrayed or its allies are useless (leaveCoalition: true), or replace a failing CEO (replaceCeo: true, why). Leave these out unless the corporation's situation calls for them.",
      'Answer JSON only: {"corporations":[{"id":123,"priorities":["economy","security"],"orders":["industry","defend"],"build":[{"typeID":587,"quantity":5,"why":"replacement frigates"}],"shipStyle":["caldari","missiles"],"warOn":456,"capitals":false,"coalitionWith":[789],"coalitionName":"Northern Pact"}]}',
    ].join("\n"), 800);
    for (const corp of (answer && answer.corporations) || []) {
      if (Number(corp.warOn) > 0) {
        state.pending.push({ type: "declare-war", corporationID: Number(corp.id), targetCorporationID: Number(corp.warOn) });
        remember(state.recentDecisions, { type: "declare-war", corporationID: Number(corp.id), priorityIDs: [`war on ${corp.warOn}`] });
      }
      // Politics: coalitions with other corporations reviewed here, CEO changes.
      const reviewed = new Set(corporations.map((row) => Number(row.corporationID)));
      const partners = (Array.isArray(corp.coalitionWith) ? corp.coalitionWith : []).map(Number).filter((id) => reviewed.has(id) && id !== Number(corp.id)).slice(0, 4);
      if (partners.length || corp.leaveCoalition === true || corp.replaceCeo === true) {
        state.pending.push({ type: "corp-politics", corporationID: Number(corp.id), ...(partners.length ? { coalitionWith: partners, coalitionName: String(corp.coalitionName || "").slice(0, 40) } : {}),
          ...(corp.leaveCoalition === true ? { leaveCoalition: true } : {}), ...(corp.replaceCeo === true ? { replaceCeo: true, why: String(corp.why || "").slice(0, 60) } : {}) });
        remember(state.recentDecisions, { type: "corp-politics", corporationID: Number(corp.id), priorityIDs: partners.length ? partners.map(String) : [corp.leaveCoalition ? "leave coalition" : "new CEO"] });
      }
      if (typeof corp.capitals === "boolean") {
        state.pending.push({ type: "capital-commit", corporationID: Number(corp.id), commit: corp.capitals });
      }
      // Builds only from the corporation's own needs and shortlist.
      const known = batch.find((row) => Number(row.corporationID) === Number(corp.id));
      // A ship style only where the server says the corporation may choose.
      const style = (Array.isArray(corp.shipStyle) ? corp.shipStyle : []).map((id) => String(id).toLowerCase())
        .filter((id) => SHIP_MAKERS.includes(id) || SHIP_WEAPONS.includes(id)).slice(0, 3);
      if (known && known.shipStyle && known.shipStyle.canChoose === true && style.some((id) => SHIP_MAKERS.includes(id))) {
        state.pending.push({ type: "corp-ship-style", corporationID: Number(corp.id), styles: style });
        remember(state.recentDecisions, { type: "corp-ship-style", corporationID: Number(corp.id), priorityIDs: style });
      }
      const allowed = new Set([...((known && known.industry && known.industry.needs) || []), ...((known && known.industry && known.industry.products) || [])].map((row) => Number(row.typeID)));
      const build = (Array.isArray(corp.build) ? corp.build : [])
        .filter((row) => row && allowed.has(Number(row.typeID)))
        .slice(0, 2)
        .map((row) => ({ typeID: Number(row.typeID), quantity: Math.max(1, Math.min(100, Math.trunc(Number(row.quantity) || 1))), why: String(row.why || "").slice(0, 120) }));
      if (build.length) {
        state.pending.push({ type: "corp-industry", corporationID: Number(corp.id), build });
        remember(state.recentDecisions, { type: "corp-industry", corporationID: Number(corp.id), priorityIDs: build.map((row) => `${row.quantity}x${row.typeID}`) });
      }
      const orders = (Array.isArray(corp.orders) ? corp.orders : []).map(String).filter((id) => ORDER_IDS.includes(id)).slice(0, 3);
      if (orders.length) {
        state.pending.push({ type: "corp-orders", corporationID: Number(corp.id), orders });
        remember(state.recentDecisions, { type: "corp-orders", corporationID: Number(corp.id), priorityIDs: orders });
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
      "Pick the primary (an enemy entityID) and say whether to retreat (true only when losing badly, or when your corporation's rules say to leave).",
      'Answer JSON only: {"primary":123,"retreat":false}',
    ].join("\n"), 120, prompts.systemPrompt(guideFor(gang.corporationID)));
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

// Banter holds up: game facts in the prompt, a check for impossible claims,
// and a strict memory of what was already said (banter.js).
let banterGuardCache = null;
function banterGuard() {
  if (!banterGuardCache || banterGuardCache.store !== memory.banterStore()) banterGuardCache = banterRules.createGuard(memory.banterStore());
  return banterGuardCache;
}

// Conversations in Local (Luna, 2026-12-06): one line at a time, each
// written after reading the one before it, by any pilot in sight in that
// Local; a player who speaks joins in and is answered. A conversation ends
// when the brain says it has run its course, after CONVO_MAX_LINES lines, or
// when it goes quiet.
const CONVO_MAX_LINES = 8;
const CONVO_IDLE_MS = 10 * 60_000;
const CONVO_GAP_MS = [8_000, 20_000];
const CONVO_PLAYER_WAIT_MS = 20_000; // the server's own reply to a player lands first

function others(convo, bots, snapshot, speakerID) {
  const here = (snapshot.players || []).filter((p) => p.systemID === convo.systemID);
  const speaker = bots.find((bot) => bot.characterID === speakerID) || {};
  return [
    ...bots.filter((bot) => bot.characterID !== speakerID).map((bot) => ({ ...bot, corpmate: bot.corporationID && bot.corporationID === speaker.corporationID })),
    ...here.map((p) => ({ characterID: p.characterID, name: memory.preferred(p.characterID) || p.name, player: true })),
  ];
}

// Local lines said since the conversation's last line that are not its own
// (a player joining in, or another pilot's reply to them).
function absorb(convo, snapshot) {
  const log = ((snapshot.local || {})[convo.systemID]) || [];
  let player = null;
  for (const line of log) {
    const at = Number(line.at) || 0;
    if (!at || at <= convo.seenAt) continue;
    convo.seenAt = Math.max(convo.seenAt, at);
    // The conversation's own lines come back through Local: skip them.
    if (convo.lines.some((row) => row.text === line.text) || convo.speakers.has(Number(line.characterID) || 0)) continue;
    convo.lines.push({ from: line.from, characterID: Number(line.characterID) || 0, text: String(line.text || "").slice(0, 300), player: line.player === true });
    if (line.player === true) player = line.from;
  }
  if (player) {
    convo.toPlayer = player;
    convo.lastAt = Date.now();
    convo.nextAt = Math.max(convo.nextAt, Date.now() + CONVO_PLAYER_WAIT_MS);
  }
}

function pickSpeaker(convo, bots, random = Math.random) {
  const last = convo.lines[convo.lines.length - 1];
  const lastID = last ? last.characterID : 0;
  const pool = bots.filter((bot) => bot.characterID !== lastID);
  if (!pool.length) return null;
  if (last && last.to) {
    const named = pool.find((bot) => bot.name === last.to);
    if (named) return named;
  }
  const spoken = pool.filter((bot) => convo.speakers.has(bot.characterID));
  const fresh = pool.filter((bot) => !convo.speakers.has(bot.characterID));
  // Mostly those already talking; now and then someone else in Local joins.
  if (spoken.length && (!fresh.length || random() < 0.7)) return spoken[Math.floor(random() * spoken.length)];
  return fresh[Math.floor(random() * fresh.length)];
}

// One line from one pilot. Returns the line said, or "".
async function conversationLine(convo, bots, snapshot) {
  const guard = banterGuard();
  const speaker = pickSpeaker(convo, bots);
  if (!speaker) return "";
  const around = others(convo, bots, snapshot, speaker.characterID);
  const talking = around.filter((row) => convo.speakers.has(row.characterID) || convo.lines.some((line) => line.characterID === row.characterID));
  const first = !convo.lines.length;
  const news = (snapshot.story && snapshot.story.recent) || [];
  const topic = first && !convo.player ? (news.length && Math.random() < 0.25 ? `the news: ${news[Math.floor(Math.random() * Math.min(5, news.length))].text}` : "") : "";
  const ask = (note = "") => askJSON(`${prompts.conversationPrompt(speaker, {
    talk: convo.lines, others: around, local: (((snapshot.local || {})[convo.systemID]) || []).filter((line) => !convo.lines.some((row) => row.text === line.text)).slice(-10),
    recall: memory.recall(speaker.characterID, (talking.length ? talking : around).map((row) => ({ id: row.characterID, name: row.name }))),
    persona: memory.persona(speaker.characterID), player: first ? convo.player : null, toPlayer: convo.toPlayer || "",
    topic, facts: banterRules.FACTS, said: guard.recent(8), voice: guideFor(speaker.corporationID).voice,
  })}${note}`, 140, prompts.systemPrompt(guideFor(speaker.corporationID)));
  let answer = await ask();
  const names = around.map((row) => row.name);
  const lastText = convo.lines.length ? convo.lines[convo.lines.length - 1].text : "";
  let line = cleanLine(answer && answer.line, speaker.name, names, lastText);
  if (!line.text) {
    answer = await ask(`\nYour last answer was unusable (${line.why}). Write a different line.`);
    line = cleanLine(answer && answer.line, speaker.name, names, lastText);
  }
  if (!line.text || !filter.allowed(line.text)) { if (line.text) state.filtered += 1; return ""; }
  const kept = guard.accept([line.text], [speaker.name, ...around.map((row) => row.name)]);
  memory.touch();
  if (kept.length !== 1) { state.banterRejected += 1; return ""; }
  const to = String((answer && answer.to) || "").slice(0, 60);
  // A pilot joining in remembers what was said before it spoke, and those
  // who said it remember saying it to the newcomer.
  if (!convo.speakers.has(speaker.characterID)) {
    for (const before of convo.lines) {
      if (!before.characterID || before.player || before.characterID === speaker.characterID) continue;
      memory.said(speaker.characterID, before.characterID, before.from, before.text, before.from);
      memory.said(before.characterID, speaker.characterID, "you", before.text, speaker.name);
    }
  }
  convo.lines.push({ from: speaker.name, characterID: speaker.characterID, text: line.text, to });
  convo.speakers.add(speaker.characterID);
  convo.toPlayer = "";
  if (answer && answer.end === true) convo.ended = true;
  state.pending.push({ type: "say", characterID: speaker.characterID, text: line.text });
  remember(state.recentLines, { characterID: speaker.characterID, name: speaker.name, kind: "conversation", text: line.text });
  memory.spoke(speaker.characterID, line.text);
  // Everyone in it remembers the line, with each other pilot it was said to.
  for (const row of [speaker, ...talking]) {
    for (const other of [speaker, ...talking]) {
      if (other.characterID === row.characterID || row.player) continue;
      memory.said(row.characterID, other.characterID, row.characterID === speaker.characterID ? "you" : speaker.name, line.text, other.name);
    }
  }
  if (convo.player && line.text.toLowerCase().includes(String(convo.player.name || "").toLowerCase())) memory.gossip(convo.player.characterID, speaker.characterID, speaker.name, line.text);
  state.conversationLines = (state.conversationLines || 0) + 1;
  return line.text;
}

function finishConversation(convo) {
  state.conversations.delete(convo.systemID);
  const bots = convo.lines.filter((line) => line.characterID && !line.player);
  if (bots.length < 2) return;
  const names = [...new Set(convo.lines.map((line) => line.from))];
  for (const id of convo.speakers) {
    const me = convo.lines.find((line) => line.characterID === id);
    const withWhom = names.filter((name) => !me || name !== me.from);
    memory.diary(id, `Talked in Local with ${withWhom.join(", ") || "other pilots"}, starting with "${convo.lines[0].text.slice(0, 80)}".`);
  }
  state.conversationsDone = (state.conversationsDone || 0) + 1;
}

// Conversations where players can read Local, a line per system per pass.
async function banter(snapshot) {
  state.conversations ||= new Map();
  const playerSystems = new Set((snapshot.players || []).map((p) => p.systemID));
  const bySystem = new Map();
  for (const bot of snapshot.bots || []) {
    if (!playerSystems.has(bot.systemID)) continue;
    if (!bySystem.has(bot.systemID)) bySystem.set(bot.systemID, []);
    bySystem.get(bot.systemID).push(bot);
  }
  for (const convo of [...state.conversations.values()]) {
    if (!bySystem.has(convo.systemID) || convo.ended || convo.lines.filter((line) => !line.player).length >= CONVO_MAX_LINES || Date.now() - convo.lastAt > CONVO_IDLE_MS) finishConversation(convo);
  }
  for (const [systemID, bots] of bySystem) {
    let convo = state.conversations.get(systemID);
    if (convo) absorb(convo, snapshot);
    if (!convo) {
      // Chatter scales with the pilots in local: a busy system talks more.
      const every = BANTER_MS * Math.max(0.25, Math.min(2, 4 / Math.max(1, bots.length)));
      if (bots.length < 2 || Date.now() - Number(state.lastBanterBySystem.get(systemID) || 0) < every) continue;
      const here = (snapshot.players || []).filter((p) => p.systemID === systemID);
      // A player who is talking gets answered by the server, not talked over.
      if (here.some((p) => p.lastSpokeAgoMs != null && Number.isFinite(Number(p.lastSpokeAgoMs)) && Number(p.lastSpokeAgoMs) < BANTER_QUIET_MS)) continue;
      state.lastBanterBySystem.set(systemID, Date.now());
      const subject = here.length && Math.random() < 0.5 ? here[Math.floor(Math.random() * here.length)] : null;
      convo = {
        systemID, lines: [], speakers: new Set(), startedAt: Date.now(), lastAt: Date.now(), nextAt: 0, ended: false, toPlayer: "",
        seenAt: Math.max(0, ...(((snapshot.local || {})[systemID]) || []).map((line) => Number(line.at) || 0)),
        player: subject ? { characterID: subject.characterID, name: memory.preferred(subject.characterID) || subject.name || memory.playerName(subject.characterID) || "that pilot", facts: playerFacts(subject.characterID, bots.slice(0, 2)) } : null,
      };
      state.conversations.set(systemID, convo);
    }
    if (convo.busy || Date.now() < convo.nextAt) continue;
    convo.busy = true;
    try {
      const said = await conversationLine(convo, bots, snapshot);
      convo.lastAt = Date.now();
      convo.fails = said ? 0 : (convo.fails || 0) + 1;
      if (convo.fails >= 2) convo.ended = true;
      convo.nextAt = Date.now() + CONVO_GAP_MS[0] + Math.floor(Math.random() * (CONVO_GAP_MS[1] - CONVO_GAP_MS[0]));
    } finally { convo.busy = false; }
  }
}

// What happened to pilots in sight, for their diaries: a new job.
function noteJobs(snapshot) {
  state.lastJobs ||= new Map();
  for (const bot of snapshot.bots || []) {
    const kind = bot.job ? String(bot.job.kind || "") : "";
    const before = state.lastJobs.get(bot.characterID);
    if (before !== undefined && kind && kind !== before) memory.diary(bot.characterID, `Started ${kind} work${bot.ship ? ` in a ${bot.ship}` : ""}.`);
    state.lastJobs.set(bot.characterID, kind);
  }
  if (state.lastJobs.size > 10_000) state.lastJobs.clear();
}

// Older memories summed up, a couple a pass, so nothing is forgotten.
async function summarize(limit = 2) {
  for (const item of memory.summaryDue(limit)) {
    const answer = await askJSON(prompts.summaryPrompt(item), 220);
    const text = answer && typeof answer.summary === "string" ? answer.summary.replace(/\s+/g, " ").trim() : "";
    if (text && filter.allowed(text)) { memory.applySummary(item, text); state.summaries = (state.summaries || 0) + 1; }
  }
}

// What two bots know about a player, in plain words.
function playerFacts(playerID, bots) {
  const facts = [];
  const preferredName = memory.preferred(playerID);
  if (preferredName) facts.push(`They asked to be called ${preferredName}.`);
  for (const bot of bots) {
    const relation = memory.relation(bot.characterID, playerID);
    if (relation.kind === "attacked") facts.push(`They attacked ${bot.name} ${relation.attacks} time(s).`);
    if (relation.kind === "defeated") facts.push(`They killed ${bot.name} ${relation.killedBy} time(s).`);
    if (relation.kind === "victor") facts.push(`${bot.name} killed them ${relation.kills} time(s).`);
    const talk = memory.conversation(bot.characterID, playerID).slice(-2);
    for (const line of talk) facts.push(`${line.from === "you" ? bot.name : line.from} said to ${line.from === "you" ? "them" : bot.name}: "${line.text}"`);
  }
  for (const line of memory.gossipAbout(playerID, 2)) facts.push(`${line.from} said: "${line.text}"`);
  return facts.slice(0, 8);
}

// Each corporation's guide grows from what it went through: a couple of
// corporations every half hour, the ones with the most new to learn from.
async function growGuides(snapshot) {
  if (Date.now() - state.lastGuideAt < GUIDE_MS) return;
  state.lastGuideAt = Date.now();
  const rows = new Map((snapshot.corporations || []).map((row) => [Number(row.corporationID), row]));
  for (const id of state.voices.keys()) if (!rows.has(id)) rows.set(id, { corporationID: id });
  const due = [...rows.values()]
    .map((row) => ({ row, guide: memory.corpGuide(row.corporationID) }))
    .filter(({ guide }) => guide.newSince >= GUIDE_MIN_EVENTS)
    .sort((a, b) => b.guide.newSince - a.guide.newSince)
    .slice(0, GUIDE_BATCH);
  for (const { row, guide } of due) {
    const specialties = Object.entries(row.specialties || {}).sort((a, b) => b[1] - a[1]);
    const answer = await askJSON(prompts.guidePrompt({ ...row, name: row.name, specialty: specialties[0] && specialties[0][0], voice: state.voices.get(Number(row.corporationID)) }, guide), 500);
    const lessons = (answer && Array.isArray(answer.lessons) ? answer.lessons : [])
      .map((lesson) => clean(lesson)).filter((lesson) => lesson && filter.allowed(lesson)).slice(0, 8);
    if (!lessons.length) continue;
    memory.setCorpLessons(row.corporationID, lessons);
    state.guidesVersion += 1;
    state.guidesGrown += 1;
    remember(state.recentDecisions, { type: "corp-guide", corporationID: Number(row.corporationID), priorityIDs: lessons.slice(0, 2) });
  }
}

// The current burst of background thinking: { on, endsAt, nextAt }.
function burstWindow(now = Date.now()) {
  const every = Number(cfg.burstEveryMs) || 0;
  const length = Number(cfg.burstMs) || 0;
  if (every <= 0 || length >= every) return { on: true, endsAt: Infinity, nextAt: now };
  const into = now % every;
  const start = now - into;
  return into < length
    ? { on: true, endsAt: start + length, nextAt: now }
    : { on: false, endsAt: start + length, nextAt: start + every };
}

// A player spoke in local in the last two minutes: they are answered first,
// and the long background prompts wait for the next pass.
const TALKING_MS = 120_000;
function playersTalking(snapshot) {
  return (snapshot.players || []).some((p) => p.lastSpokeAgoMs != null &&
    Number.isFinite(Number(p.lastSpokeAgoMs)) && Number(p.lastSpokeAgoMs) < TALKING_MS);
}

async function think(snapshot) {
  if (state.thinking || isPaused() || !state.modelReady || !snapshot) return;
  state.thinking = true;
  try {
    // Fights and what players can see happen between bursts too: gang
    // calls (only while a gang is fighting) and the odd exchange between
    // bots in a player's local.
    noteJobs(snapshot);
    await chatIdle();
    await gangCalls(snapshot);
    if ((snapshot.players || []).length) {
      await chatIdle();
      await banter(snapshot);
    }
    const burst = burstWindow();
    state.burst = { on: burst.on, nextAt: Number.isFinite(burst.nextAt) ? new Date(burst.nextAt).toISOString() : null };
    if (!burst.on || playersTalking(snapshot)) return;
    state.bursts = (state.bursts || 0) + (state.lastBurstEndsAt === burst.endsAt ? 0 : 1);
    state.lastBurstEndsAt = burst.endsAt;
    if (Date.now() - state.lastJobsAt >= cfg.jobDecisionMs) {
      state.lastJobsAt = Date.now();
      await chatIdle();
      await chooseJobs(snapshot);
    }
    // Each corporation is reviewed hourly, a few a pass.
    if (Date.now() - state.lastCorpStrategyAt >= 60_000) {
      state.lastCorpStrategyAt = Date.now();
      await chatIdle();
      await corpStrategy(snapshot);
    }
    await chatIdle();
    await summarize();
    await chatIdle();
    await growGuides(snapshot);
    // The pilots' own lives fill the rest of the burst (life.js).
    await chatIdle();
    if (Date.now() < burst.endsAt) await life.run(snapshot, burst.endsAt);
  } catch (error) {
    noteFailure("decision", activeModel(), error);
  } finally {
    state.thinking = false;
  }
  if (state.pending.length > 2_000) state.pending.splice(0, state.pending.length - 2_000);
}

// Go quiet while another model (gemma4 by default) is loaded on the GPU.
async function checkPause() {
  // Only a shared Ollama GPU can be taken by another model.
  if (!isOllama()) { state.paused = false; state.pausedBy = null; return; }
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
    for (const [id, voice] of Object.entries(body.snapshot.voices || {})) rememberVoice(id, voice);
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
  // The learned guides go back to the server when they change (for the
  // corporation's chat command and the dashboard).
  const guides = state.guidesSent !== state.guidesVersion ? memory.guides() : undefined;
  state.guidesSent = state.guidesVersion;
  return { lines, commands, ...(guides ? { guides } : {}), brain: { online: state.modelReady && !isPaused(), pausedBy: state.manualPause ? "dashboard" : state.pausedBy, provider: cfg.provider || "ollama" } };
}

// The dashboard's view of the brain.
function overview() {
  return {
    model: activeModel(), chatModel: activeModel(), activeReason: state.activeReason || "", decisionModel: cfg.model, ollama: serverUrl(), provider: cfg.provider || "ollama", mode: cfg.mode, modelReady: state.modelReady, lastError: state.lastError || null,
    online: state.modelReady && !isPaused(), paused: isPaused(), pausedBy: state.manualPause ? "dashboard" : state.pausedBy,
    served: state.served, decided: state.decided, filtered: state.filtered, failed: state.failed, pending: state.pending.length,
    failures: state.failures, lastFailure: state.lastFailure, configuredChatModel: cfg.chatModel || cfg.model,
    speeds: Object.fromEntries(modelCandidates().map((model) => [model, speed.has(model) ? speed.get(model).ms : null])), lineTimeoutMs: cfg.lineTimeoutMs,
    memory: memory.stats(), memoryFile: memory.FILE,
    recentLines: state.recentLines.slice(-25).reverse(),
    banter: { conversations: state.conversations.size, lines: state.conversationLines, finished: state.conversationsDone, summaries: state.summaries, rejected: state.banterRejected, ...banterGuard().stats, remembered: (memory.banterStore().lines || []).length },
    recentDecisions: state.recentDecisions.slice(-25).reverse(),
    grudges: memory.topGrudges(20),
    guides: memory.guides().slice(0, 50), guidesGrown: state.guidesGrown, voices: state.voices.size,
    life: life ? life.stats : null,
    burst: { ...(state.burst || {}), everyMs: cfg.burstEveryMs, lengthMs: cfg.burstMs, bursts: state.bursts || 0 },
  };
}


async function testServer(body = {}) {
  const provider = providers.PROVIDERS.includes(body.provider) ? body.provider : (cfg.provider || "ollama");
  const mode = body.mode === "remote" ? "remote" : body.mode === "local" ? "local" : cfg.mode;
  const key = typeof body.apiKey === "string" && body.apiKey !== KEY_MASK ? body.apiKey.trim() : cfg.apiKey;
  const url = provider === "ollama"
    ? (mode === "remote" ? String(body.remoteUrl || cfg.remoteUrl || "").trim().replace(/\/+$/, "") : LOCAL_OLLAMA_URL)
    : providers.baseUrl({ provider, url: typeof body.apiUrl === "string" ? body.apiUrl : cfg.apiUrl });
  const where = { provider, url, apiKey: provider === "ollama" && mode !== "remote" ? "" : key };
  if (!/^https?:\/\/.+/i.test(url)) return { ok: false, provider, mode, url, error: "Enter an http(s) address." };
  // The Claude API and OpenAI's own need a key; a local OpenAI-compatible
  // server (vLLM, LM Studio, llama.cpp) often does not.
  if (!key && (provider === "anthropic" || url === providers.DEFAULT_URLS.openai)) return { ok: false, provider, mode, url, error: "This provider needs an API key." };
  const started = Date.now();
  let models = [];
  let listed = [];
  let listError = "";
  try {
    listed = await providers.listModels(where, 8_000, { capabilities: true });
    models = listed.map((m) => m.name).sort();
  } catch (error) {
    // An OpenAI-compatible server without a model list can still answer.
    if (provider === "ollama" || /401|403/.test(String(error.message))) {
      return { ok: false, provider, mode, url, ms: Date.now() - started,
        error: provider === "ollama" && mode === "local" ? `${error.message}. Is the local Ollama container running? (COMPOSE_PROFILES=local-brain or local-brain-gpu in .env, then rebuild)` : error.message };
    }
    listError = error.message;
  }
  // How long each chosen model takes to say one word: a model slower than the
  // line timeout means bots fall back to built-in lines.
  const timings = [];
  const fallbackModel = provider === "anthropic" ? ANTHROPIC_DEFAULT_MODEL : cfg.model;
  const wanted = [...new Set([body.model || fallbackModel, body.chatModel || cfg.chatModel || body.model || fallbackModel].filter(Boolean))];
  for (const name of wanted) {
    if (models.length && !models.some((m) => m.startsWith(name))) { timings.push({ model: name, ok: false, error: "not on this server" }); continue; }
    const t0 = Date.now();
    try {
      await providers.generate(where, { model: name, prompt: "o7", maxTokens: 4, timeoutMs: 60_000, keepAlive: provider === "ollama" ? cfg.keepAlive : undefined });
      timings.push({ model: name, ok: true, ms: Date.now() - t0 });
      if (url === serverUrl()) noteSpeed(name, Date.now() - t0);
    } catch (error) {
      timings.push({ model: name, ok: false, ms: Date.now() - t0, error: error.message });
    }
  }
  const fastest = timings.filter((row) => row.ok).sort((a, b) => a.ms - b.ms)[0];
  if (fastest && url === serverUrl() && modelCandidates().includes(fastest.model)) pickActive("the fastest on Test connection", fastest.model);
  const ok = timings.some((row) => row.ok) || (models.length > 0 && !timings.length);
  // Models that can call the bots' game tools; a server that does not say
  // what its models can do lists them all.
  const knows = listed.some((m) => m.tools !== null && m.tools !== undefined);
  const toolModels = knows ? listed.filter((m) => m.tools === true).map((m) => m.name).sort() : models;
  return { ok, provider, mode, url, ms: Date.now() - started, models: toolModels, allModels: models, toolsKnown: knows, timings, lineTimeoutMs: cfg.lineTimeoutMs, using: activeModel(), pinnedModel: cfg.pinnedModel || "",
    ...(listError ? { note: `No model list (${listError}).` } : {}), ...(ok ? {} : { error: (timings[0] && timings[0].error) || listError || "no answer" }) };
}

async function ensureModel() {
  if (state.pulling) return;
  state.pulling = true;
  try {
    let listed = [];
    try { listed = await providers.listModels(target(), 8_000); } catch (error) {
      // Ollama must answer; an API without a model list is tried directly.
      if (isOllama()) throw error;
      listed = [];
    }
    if (isOllama()) {
      for (const name of modelCandidates()) {
        const have = listed.some((m) => m.name.startsWith(name));
        if (!have && cfg.pullModel && cfg.mode === "local") {
          console.log(`[brain] pulling ${name} ...`);
          await ollama("/api/pull", { name, stream: false }, 60 * 60_000);
        }
      }
    }
    // One model for everything: the smaller of the two on disk, unless Test
    // connection already timed them (APIs give no sizes: the first is used).
    if (!state.activeModel) {
      const sizeOf = (name) => { for (const m of listed) if (m.name.startsWith(name)) return m.size || 1; return 0; };
      const present = isOllama() ? modelCandidates().filter((name) => sizeOf(name) > 0) : modelCandidates();
      const smallest = present.sort((a, b) => sizeOf(a) - sizeOf(b))[0] || cfg.model;
      pickActive(present.length > 1 ? "the smaller model" : "the only model", smallest);
    }
    // Warm it so the first line is fast.
    await timeModel(activeModel(), 300_000);
    state.modelReady = true;
    console.log(`[brain] model ${activeModel()} ready on ${isOllama() ? `${cfg.mode} Ollama` : cfg.provider} (${speed.get(activeModel()).ms} ms)`);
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
    return send(200, { ok: true, model: cfg.model, provider: cfg.provider || "ollama", mode: cfg.mode, ollama: serverUrl(), modelReady: state.modelReady, paused: state.paused, pausedBy: state.pausedBy,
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

// The life loop (life.js); created here, where its helpers live.
var life = require("./life").createLife({ askJSON: (...args) => askJSON(...args), chatIdle: (...args) => chatIdle(...args), memory, prompts, filter,
  clean: (text, max) => clean(text, max), state, remember, isPaused: () => isPaused() });

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => console.log(`[brain] listening on ${PORT}, model ${cfg.model} on ${isOllama() ? `${cfg.mode} Ollama` : cfg.provider}`));
  memory.load();
  setInterval(() => memory.save(), 30_000).unref();
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { memory.save(true); process.exit(0); });
  ensureModel();
  checkPause();
  setInterval(checkPause, 30_000).unref();
}

module.exports = { prompt, clean, decide, handleEvents, checkPause, chooseJobs, corpStrategy, banter, conversationLine, pickSpeaker, summarize, noteJobs, cleanLine, growGuides, playerFacts, overview, learn, memoryFor, state, target, complete, burstWindow, think,
  settings: { cfg, normalizeSettings, defaults, publicSettings, saveSettings, loadSettings, testServer, LOCAL_OLLAMA_URL } };
