// One-click brain setup for the Brain page, and a short guided setup for
// everyone who wants a say: this PC, another PC, or an API key. It tests the
// model server, keeps the fastest model that can use the bots' game tools,
// and saves. With no Ollama anywhere it turns on the local Ollama container
// in .env (rebuild once) and picks a model the brain downloads by itself.

import { postJSON } from "./api.js";
import { esc, icon, notice } from "./ui.js";

const HOST_OLLAMA = "http://host.docker.internal:11434";
// Models with tool support that the brain pulls when none is installed.
const MODEL_GPU = "qwen2.5:14b";
const MODEL_CPU = "qwen2.5:3b";
// Preferred models when several are installed, best first.
const PREFERRED = [/qwen3/i, /qwen2\.5/i, /mistral-small/i, /llama3\.[123]/i, /gemma3/i];

function pick(models, timings) {
  const fast = (timings || []).filter((row) => row.ok).sort((a, b) => a.ms - b.ms)[0];
  if (fast) return fast.model;
  for (const pattern of PREFERRED) {
    const found = (models || []).find((name) => pattern.test(name));
    if (found) return found;
  }
  return (models || [])[0] || "";
}

let log = [];
function say(host, text, kind = "") {
  log.push({ text, kind });
  const box = host.querySelector("#brain-setup-log");
  if (box) box.innerHTML = log.map((row) => `<li class="${row.kind}">${esc(row.text)}</li>`).join("");
}

async function test(settings) {
  try { return await postJSON("/api/brain-test", settings); } catch (error) { return { ok: false, error: error.message }; }
}

async function save(host, settings, model, onDone) {
  const body = { ...settings, model, chatModel: "", pinnedModel: "" };
  say(host, `Saving: ${model} on ${settings.provider === "ollama" ? (settings.mode === "remote" ? settings.remoteUrl : "the local Ollama container") : settings.provider}.`);
  try {
    const result = await postJSON("/api/brain-settings", body);
    if (result && result.error) { say(host, `Not saved: ${result.error}`, "bad"); return false; }
  } catch (error) { say(host, `Not saved: ${error.message}`, "bad"); return false; }
  say(host, "Done. The brain is loading the model; bots start using it within a minute.", "good");
  if (onDone) setTimeout(onDone, 2000);
  return true;
}

// An Ollama server answered: keep its fastest tool model, or have the brain
// download one.
async function useOllama(host, settings, result, gpuGuess, onDone) {
  const models = result.models || [];
  let model = pick(models, result.timings);
  if (!model) {
    model = gpuGuess ? MODEL_GPU : MODEL_CPU;
    say(host, `No model with tool support is installed; the brain will download ${model} (a few GB, once).`);
  } else {
    say(host, `Found ${models.length} model(s) with tool support; using ${model}.`);
  }
  return save(host, settings, model, onDone);
}

async function automatic(host, onDone) {
  say(host, "Looking for the local Ollama container…");
  const local = { provider: "ollama", mode: "local" };
  let result = await test(local);
  if (result.ok || (result.models || []).length) return useOllama(host, local, result, true, onDone);
  say(host, "Not running. Looking for Ollama installed on this PC…");
  const onHost = { provider: "ollama", mode: "remote", remoteUrl: HOST_OLLAMA };
  result = await test(onHost);
  if (result.ok || (result.models || []).length) return useOllama(host, onHost, result, true, onDone);
  say(host, "No Ollama found on this PC.", "warn");
  showStep(host, "nollama");
  return false;
}

async function enableContainer(host, gpu, onDone) {
  say(host, `Turning on the local Ollama container (${gpu ? "NVIDIA GPU" : "CPU"})…`);
  let result;
  try { result = await postJSON("/api/brain-profile", { gpu }); } catch (error) { result = { ok: false, error: error.message }; }
  if (!result || !result.ok) { say(host, (result && result.error) || "Could not change .env.", "bad"); return; }
  say(host, `.env now has ${result.line}.`, "good");
  // Saved now, so the brain uses the container as soon as it exists.
  await save(host, { provider: "ollama", mode: "local" }, gpu ? MODEL_GPU : MODEL_CPU, null);
  say(host, `Run RebuildPlayerbots.bat once. The container starts and the brain downloads ${gpu ? MODEL_GPU : MODEL_CPU} by itself (a few GB, once); then the bots talk.`, "good");
  if (onDone) setTimeout(onDone, 4000);
}

function showStep(host, step) {
  for (const part of host.querySelectorAll("[data-setup-step]")) part.hidden = part.dataset.setupStep !== step;
}

export function setupPanel({ open = false } = {}) {
  return `<div class="panel" id="brain-setup"><div class="panel-head"><div><h2>${icon("sparkle")}Set up the brain</h2>
    <p>One click finds a model server and picks a model for you. Or tell it where your model runs.</p></div></div>
    <div class="panel-body">
      <div class="toolbar">
        <button type="button" class="btn primary" data-setup="auto">${icon("sparkle")}<span>Set up automatically</span></button>
        <button type="button" class="btn ghost" data-setup="this">${icon("cpu")}<span>On this PC</span></button>
        <button type="button" class="btn ghost" data-setup="other">${icon("world")}<span>On another PC</span></button>
        <button type="button" class="btn ghost" data-setup="api">${icon("link")}<span>With an API key</span></button>
        <a class="btn ghost" href="#settings/brain">${icon("settings")}<span>All brain settings</span></a>
      </div>
      <div data-setup-step="nollama" hidden class="mt-14">${notice("No Ollama is running. Does this PC have an NVIDIA graphics card? The brain then runs on it (much faster).", "info")}
        <div class="toolbar"><button type="button" class="btn primary" data-setup="gpu">${icon("bolt")}<span>Yes, use the GPU</span></button><button type="button" class="btn" data-setup="cpu">${icon("cpu")}<span>No, use the CPU</span></button></div></div>
      <div data-setup-step="other" hidden class="mt-14"><div class="form-grid">
        <label>Ollama address<input class="field" id="setup-url" type="url" placeholder="http://192.168.1.20:11434"><small>An Ollama (port 11434) or Open WebUI (http://host:3000/ollama, with its API key below).</small></label>
        <label>API key (Open WebUI only)<input class="field" id="setup-url-key" type="password" autocomplete="off"></label>
      </div><div class="toolbar"><button type="button" class="btn primary" data-setup="other-go">${icon("check")}<span>Test and use</span></button></div></div>
      <div data-setup-step="api" hidden class="mt-14"><div class="form-grid">
        <label>Provider<select class="field" id="setup-provider"><option value="anthropic">Claude API</option><option value="openai">OpenAI or compatible</option></select></label>
        <label>API key<input class="field" id="setup-key" type="password" autocomplete="off"><small>Kept in the brain's own volume, never shown again.</small></label>
        <label>Address (OpenAI-compatible only)<input class="field" id="setup-api-url" type="url" placeholder="https://api.openai.com/v1"></label>
      </div><div class="toolbar"><button type="button" class="btn primary" data-setup="api-go">${icon("check")}<span>Test and use</span></button></div></div>
      <ul class="setup-log" id="brain-setup-log"></ul>
    </div>${open ? "" : ""}</div>`;
}

export function wireSetup(host, onDone) {
  const panel = host.querySelector("#brain-setup");
  if (!panel) return;
  panel.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-setup]");
    if (!button) return;
    const action = button.dataset.setup;
    if (["auto", "this", "gpu", "cpu", "other-go", "api-go"].includes(action)) { log = []; say(panel, "Starting…"); }
    for (const control of panel.querySelectorAll("button[data-setup]")) control.disabled = true;
    try {
      if (action === "auto" || action === "this") { showStep(panel, ""); await automatic(panel, onDone); }
      else if (action === "gpu" || action === "cpu") await enableContainer(panel, action === "gpu", onDone);
      else if (action === "other") showStep(panel, "other");
      else if (action === "api") showStep(panel, "api");
      else if (action === "other-go") {
        const url = String(panel.querySelector("#setup-url").value || "").trim();
        const settings = { provider: "ollama", mode: "remote", remoteUrl: url, apiKey: String(panel.querySelector("#setup-url-key").value || "") };
        say(panel, `Testing ${url}…`);
        const result = await test(settings);
        if (result.ok || (result.models || []).length) await useOllama(panel, settings, result, true, onDone);
        else say(panel, `No answer: ${result.error || "unknown error"}`, "bad");
      } else if (action === "api-go") {
        const provider = panel.querySelector("#setup-provider").value;
        const settings = { provider, apiKey: String(panel.querySelector("#setup-key").value || ""), apiUrl: provider === "openai" ? String(panel.querySelector("#setup-api-url").value || "").trim() : "" };
        say(panel, "Testing the API…");
        const result = await test(settings);
        if (!result.ok && !(result.models || []).length) say(panel, `No answer: ${result.error || "unknown error"}`, "bad");
        else {
          const model = provider === "anthropic" ? (pick(result.models, result.timings) || "claude-haiku-5-5") : pick(result.models, result.timings);
          if (!model) say(panel, "The API answered but listed no models; enter one under All brain settings.", "warn");
          else await save(panel, settings, model, onDone);
        }
      }
    } finally {
      for (const control of panel.querySelectorAll("button[data-setup]")) control.disabled = false;
    }
  });
}
