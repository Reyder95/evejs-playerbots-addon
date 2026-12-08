// Brain: the optional LLM container that writes bot chat and suggests work.
// Shows whether it is up, what it said and decided lately, who the bots
// hold grudges against, and a pause switch.

import { getJSON, postJSON } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, notice, stat, rel, verdict, devBlock, devToggle } from "./ui.js";
import { prefs } from "./prefs.js";
import { setupPanel, wireSetup } from "./brain-setup.js";

const panel = (iconName, title, text, body) =>
  `<div class="panel"><div class="panel-head"><h2>${icon(iconName)}${esc(title)}</h2><p>${esc(text)}</p></div>${body}</div>`;

let cached = null;
let cachedAt = 0;

function statusText(data) {
  if (!data.configured && data.configured !== undefined) return ["Not configured", "Set EVEJS_PLAYER_BOTS_BRAIN_URL=http://playerbots-brain:26010 in .env to turn it on, then pick a model server here."];
  if (data.reachable === false) return ["Unreachable", `The brain container did not answer: ${data.error || "no response"}.`];
  if (!data.modelReady) return ["Starting", `Waiting for ${data.model} on ${providerLabel(data)} (${data.ollama})${data.lastError ? `: ${data.lastError}` : ""}.`];
  if (data.paused) return ["Paused", data.pausedBy === "dashboard" ? "Paused here. Bots use their built-in lines." : `Paused because ${data.pausedBy || "another model"} is loaded on the GPU. Bots use their built-in lines.`];
  if (Number(data.failed) > 0 && !Number(data.served) && !Number(data.decided)) return ["Not answering", `Connected, but none of its ${data.failed} requests came back in time. Bots use their built-in lines; see the reason below.`];
  return ["Online", `${data.model} writes chat and makes decisions${data.activeReason ? ` (${data.activeReason})` : ""}. One model at a time, so the GPU never swaps.`];
}

function linesTable(rows) {
  if (!rows || !rows.length) return emptyState("brain", "No lines yet", "Bots ask the brain when a player attacks, speaks or comes near.");
  return `<div class="table-wrap"><table><thead><tr><th>When</th><th>Pilot</th><th>Kind</th><th>Line</th></tr></thead><tbody>${rows.map((row) =>
    `<tr><td>${esc(rel(row.at))}</td><td>${esc(row.name || row.characterID)}</td><td>${esc(row.kind)}</td><td>${esc(row.text)}</td></tr>`).join("")}</tbody></table></div>`;
}

function decisionsTable(rows) {
  if (!rows || !rows.length) return emptyState("brain", "No decisions yet", "Job picks run every few minutes for bots near players; corp strategy every 15 minutes.");
  return `<div class="table-wrap"><table><thead><tr><th>When</th><th>Decision</th><th>Detail</th></tr></thead><tbody>${rows.map((row) =>
    `<tr><td>${esc(rel(row.at))}</td><td>${esc(row.type)}</td><td>${row.type === "assign"
      ? `pilot ${esc(row.characterID)} → ${esc(row.kind)}`
      : `corp ${esc(row.corporationID)} → ${esc((row.priorityIDs || []).join(", "))}`}</td></tr>`).join("")}</tbody></table></div>`;
}

function grudgesTable(rows) {
  if (!rows || !rows.length) return emptyState("shield", "No grudges", "Bots remember pilots who attack or kill them.");
  return `<div class="table-wrap"><table><thead><tr><th>Bot</th><th>Pilot</th><th>Attacks</th><th>Killed the bot</th><th>Bot's kills</th><th>Last</th></tr></thead><tbody>${rows.map((row) =>
    `<tr><td>${esc(row.botID)}</td><td>${esc(row.playerName || row.playerID)}</td><td>${num(row.attacks)}</td><td>${num(row.killedBy)}</td><td>${num(row.kills)}</td><td>${esc(row.lastAt ? rel(new Date(row.lastAt).toISOString()) : "")}</td></tr>`).join("")}</tbody></table></div>`;
}

// What the brain learned for each corporation: its guide grows from what the
// corporation goes through (Corporations page: the leadership's own guide).
function guidesTable(rows) {
  if (!rows || !rows.length) return emptyState("brain", "No corporation guides yet", "The brain writes lessons for a corporation once it has been through a few fights, losses or sightings. It checks every half hour.");
  return `<div class="table-wrap"><table><thead><tr><th>Corporation</th><th>Lessons</th><th>Revised</th></tr></thead><tbody>${rows.map((row) =>
    `<tr><td>${esc(row.corporationID)}</td><td>${(row.lessons || []).map((lesson) => esc(lesson)).join("<br>")}</td><td>${esc(row.revisedAt ? rel(new Date(row.revisedAt).toISOString()) : "")}</td></tr>`).join("")}</tbody></table></div>`;
}

// Model server: the local Ollama container, a remote Ollama / Open WebUI, an
// OpenAI-compatible API or the Claude API.
let serverSettings = null;
let testedModels = [];

const PROVIDER_LABELS = { ollama: "Ollama", openai: "an OpenAI-compatible API", anthropic: "the Claude API" };
function providerLabel(cfg) {
  const provider = (cfg && cfg.provider) || "ollama";
  if (provider !== "ollama") return PROVIDER_LABELS[provider] || provider;
  return cfg && cfg.mode === "remote" ? "the remote Ollama" : "the local Ollama";
}

function modelOptions(current) {
  const names = [...new Set([...(testedModels || []), current].filter(Boolean))];
  return names.map((name) => `<option value="${esc(name)}"${name === current ? " selected" : ""}>${esc(name)}</option>`).join("");
}

// Which parts of the form apply to the chosen provider.
function showServerParts(form) {
  const provider = form.provider ? form.provider.value || "ollama" : "ollama";
  const remote = form.mode && form.mode.value === "remote";
  const set = (id, visible) => { const node = document.getElementById(id); if (node) node.hidden = !visible; };
  set("brain-ollama", provider === "ollama");
  set("brain-remote", provider === "ollama" && remote);
  set("brain-api", provider !== "ollama");
  set("brain-key", provider !== "ollama" || remote);
}

function settingsPanel(cfg) {
  if (!cfg || cfg.configured === false) return "";
  if (cfg.reachable === false) return panel("settings", "Model server", "Where the brain's words come from.", notice(`The brain did not answer: ${esc(cfg.error || "no response")}.`));
  const remote = cfg.mode === "remote";
  const provider = cfg.provider || "ollama";
  const urls = cfg.defaultUrls || {};
  const body = `<form id="brain-server" class="panel-body" autocomplete="off">
    <div class="form-grid">
      <label class="check"><input type="radio" name="provider" value="ollama"${provider === "ollama" ? " checked" : ""}> <span><strong>Ollama</strong><br><small>A local Ollama container or one on another machine.</small></span></label>
      <label class="check"><input type="radio" name="provider" value="openai"${provider === "openai" ? " checked" : ""}> <span><strong>OpenAI-compatible API</strong><br><small>OpenAI, or any server that speaks its chat API (vLLM, LM Studio, llama.cpp, OpenRouter…).</small></span></label>
      <label class="check"><input type="radio" name="provider" value="anthropic"${provider === "anthropic" ? " checked" : ""}> <span><strong>Claude API</strong><br><small>Anthropic's API. Its fastest model keeps chat in time.</small></span></label>
    </div>
    <div class="form-grid mt-14" id="brain-ollama"${provider === "ollama" ? "" : " hidden"}>
      <label class="check"><input type="radio" name="mode" value="local"${remote ? "" : " checked"}> <span><strong>Local Ollama container</strong><br><small>Runs in this compose project. Add <code>COMPOSE_PROFILES=local-brain</code> (CPU) or <code>local-brain-gpu</code> (NVIDIA GPU) to <code>.env</code> and rebuild once. Missing models are pulled into its volume.</small></span></label>
      <label class="check"><input type="radio" name="mode" value="remote"${remote ? " checked" : ""}> <span><strong>Remote Ollama</strong><br><small>An Ollama (<code>http://host:11434</code>) or Open WebUI (<code>http://host:3000/ollama</code>, with its API key) on another machine.</small></span></label>
    </div>
    <div class="form-grid mt-14" id="brain-remote"${provider === "ollama" && remote ? "" : " hidden"}>
      <label>Address<input class="field" name="remoteUrl" type="url" placeholder="http://ollama-host.example:11434" value="${esc(cfg.remoteUrl || "")}"><small>Kept in the brain's own volume, not in the add-on.</small></label>
    </div>
    <div class="form-grid mt-14" id="brain-api"${provider === "ollama" ? " hidden" : ""}>
      <label>API address<input class="field" name="apiUrl" type="url" placeholder="${esc(provider === "anthropic" ? urls.anthropic || "https://api.anthropic.com" : urls.openai || "https://api.openai.com/v1")}" value="${esc(cfg.apiUrl || "")}"><small>Leave empty for the provider's own address. Kept in the brain's own volume.</small></label>
    </div>
    <div class="form-grid mt-14" id="brain-key"${provider !== "ollama" || remote ? "" : " hidden"}>
      <label>API key<input class="field" name="apiKey" type="password" placeholder="${cfg.apiKey ? "saved (leave as is to keep it)" : provider === "ollama" ? "only for Open WebUI" : "required"}" value="${esc(cfg.apiKey || "")}"><small>Never shown again once saved, and never part of the add-on.</small></label>
    </div>
    <div class="form-grid mt-14">
      <label>Decision model<input class="field" name="model" list="brain-models" value="${esc(cfg.model || "")}"><small>Job picks, corp strategy, personalities, corporation guides. Pick from Test connection or type a name.</small></label>
      <label>Chat model<input class="field" name="chatModel" list="brain-models" placeholder="Same as decisions" value="${esc(cfg.chatModel || "")}"><small>Only one model runs: the faster of the two (the smaller until Test connection times them).</small></label>
      <datalist id="brain-models">${modelOptions("")}</datalist>
      <label>Use this model<select class="field" name="pinnedModel" id="brain-pinned"><option value="">Fastest (automatic)</option>${modelOptions(cfg.pinnedModel || "")}</select><small>Pick a model by hand to override "fastest first"; it stays until you set this back to automatic. Only models that can use the bots' game tools are listed (Test connection fills the list).</small></label>
      <label>Line timeout (ms)<input class="field" name="lineTimeoutMs" type="number" min="1000" max="120000" step="500" value="${esc(cfg.lineTimeoutMs)}"><small>A line later than this falls back to a built-in one.</small></label>
      <label>Lines at once<input class="field" name="concurrency" type="number" min="1" max="16" step="1" value="${esc(cfg.concurrency)}"></label>
      <label>Think in bursts of (min)<input class="field" name="burstMinutes" type="number" min="0" max="60" step="1" value="${esc(Math.round((Number(cfg.burstMs) || 0) / 60_000))}"><small>Background thinking (pilots' lives, news, corporation reviews, job picks) runs this long…</small></label>
      <label>Every (min)<input class="field" name="burstEveryMinutes" type="number" min="0" max="1440" step="1" value="${esc(Math.round((Number(cfg.burstEveryMs) || 0) / 60_000))}"><small>…out of every this many minutes, so the GPU rests in between. 0 thinks all the time. Chat is always answered.</small></label>
      <label>Keep loaded for<input class="field" name="keepAlive" type="text" value="${esc(cfg.keepAlive)}"><small>Ollama keep-alive, e.g. 10m.</small></label>
      <label>Go quiet when loaded<input class="field" name="pauseWhenLoaded" type="text" value="${esc(cfg.pauseWhenLoaded)}"><small>Comma list of models that own a shared GPU.</small></label>
    </div>
    <div class="save-bar mt-14"><span class="muted" id="brain-server-status">Now: ${esc(provider === "ollama" ? (cfg.mode === "remote" ? "remote Ollama" : "local Ollama container") : PROVIDER_LABELS[provider] || provider)} · ${esc(cfg.url || "")}</span>
      <span class="actions"><button type="button" class="btn ghost" id="brain-test">${icon("refresh")}<span>Test connection</span></button><button type="submit" class="btn primary" id="brain-save">${icon("check")}<span>Save</span></button></span></div>
  </form>`;
  return panel("settings", "Model server", "Where the brain's words come from. Changes apply at once.", body);
}

function readServerForm(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  for (const key of ["lineTimeoutMs", "concurrency"]) data[key] = Number(data[key]);
  if (data.burstMinutes !== undefined) data.burstMs = Math.round(Number(data.burstMinutes) * 60_000);
  if (data.burstEveryMinutes !== undefined) data.burstEveryMs = Math.round(Number(data.burstEveryMinutes) * 60_000);
  delete data.burstMinutes;
  delete data.burstEveryMinutes;
  return data;
}

function wireServerForm(ctx, onSaved = null) {
  const form = document.getElementById("brain-server");
  if (!form) return;
  const status = document.getElementById("brain-server-status");
  for (const radio of form.querySelectorAll('input[name="mode"], input[name="provider"]')) {
    radio.addEventListener("change", () => showServerParts(form));
  }
  document.getElementById("brain-test").addEventListener("click", async () => {
    status.textContent = "Testing…";
    try {
      const result = await postJSON("/api/brain-test", readServerForm(form));
      if (result && result.ok) {
        testedModels = result.models || [];
        const limit = Number(result.lineTimeoutMs) || 8000;
        const speed = (result.timings || []).map((row) => row.ok
          ? `${row.model} answered in ${(row.ms / 1000).toFixed(1)} s${row.ms > limit ? " (slower than the line timeout)" : ""}`
          : `${row.model}: ${row.error || "no answer"}`).join("; ");
        status.textContent = `Answered in ${result.ms} ms with ${testedModels.length} model(s).${speed ? ` ${speed}.` : ""}${result.using ? ` Using ${result.using}.` : ""} Pick them and save.`;
        const list = document.getElementById("brain-models");
        if (list) list.innerHTML = modelOptions("");
        const pinned = document.getElementById("brain-pinned");
        if (pinned) pinned.innerHTML = `<option value="">Fastest (automatic)</option>${modelOptions(result.pinnedModel || pinned.value || "")}`;
        if (result.toolsKnown && result.allModels && result.allModels.length > testedModels.length) {
          status.textContent += ` ${result.allModels.length - testedModels.length} model(s) without tool support are hidden.`;
        }
      } else {
        status.textContent = `No answer: ${result && result.error || "unknown error"}`;
      }
    } catch (error) { status.textContent = `No answer: ${error.message}`; }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "Saving…";
    try {
      const result = await postJSON("/api/brain-settings", readServerForm(form));
      if (result && result.error) { status.textContent = result.error; return; }
      serverSettings = result;
      cached = null;
      status.textContent = "Saved. The brain is checking the model on the new server.";
      setTimeout(() => (onSaved ? onSaved() : render({ ...ctx, fresh: true })), 1500);
    } catch (error) { status.textContent = `Not saved: ${error.message}`; }
  });
}

const FAILURE_WORDS = { tooSlow: "too slow", refused: "refused by the server", unreachable: "server unreachable", other: "other errors" };
function failureHint(data) {
  const rows = Object.entries(data.failures || {}).filter(([, n]) => Number(n) > 0).sort((a, b) => b[1] - a[1]);
  return rows.length ? rows.map(([kind, n]) => `${num(n)} ${FAILURE_WORDS[kind] || kind}`).join(" · ") : "built-in lines used instead";
}
// Why the last call failed, in words, and what the brain did about it.
function failureNotice(data) {
  const last = data.lastFailure;
  const parts = [];
  if (last) {
    const why = last.kind === "tooSlow" ? `took longer than ${num(Math.round((data.lineTimeoutMs || 8000) / 1000))} s`
      : last.kind === "unreachable" ? "could not reach the model server"
        : last.kind === "refused" ? `was refused (${esc(last.message)})` : esc(last.message);
    parts.push(`Last failure ${esc(rel(last.at))}: a ${esc(last.what)} on <b>${esc(last.model)}</b> ${why}.`);
  }
  const speeds = Object.entries(data.speeds || {});
  if (speeds.length > 1) {
    parts.push(`${esc(data.model)} does all the work (${speeds.map(([model, ms]) => `${esc(model)} ${ms === null ? "not timed" : `${(ms / 1000).toFixed(1)} s`}`).join(", ")}). Test connection times both and keeps the faster.`);
  }
  return parts.length ? notice(parts.join(" "), !last ? "info" : data.served ? "" : "error") : "";
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: "Brain", href: "#brain" }]);
  if (!cached || ctx.fresh || Date.now() - cachedAt > 10_000) {
    [cached, serverSettings] = await Promise.all([getJSON("/api/brain"), getJSON("/api/brain-settings").catch(() => null)]);
    cachedAt = Date.now();
  }
  const data = cached || {};
  const [label, detail] = statusText(data);
  const ready = data.configured !== false && data.reachable !== false;
  const action = ready && data.modelReady
    ? `<button class="btn" id="brain-pause" data-paused="${data.pausedBy === "dashboard" ? "1" : "0"}">${data.pausedBy === "dashboard" ? "Resume" : "Pause"}</button>`
    : "";
  const memory = data.memory || {};
  const kind = label === "Online" ? "good" : label === "Paused" || label === "Starting" ? "warn" : label === "Not configured" ? "idle" : "bad";
  const cfg = serverSettings && serverSettings.configured !== false && serverSettings.reachable !== false ? serverSettings : null;
  const where = cfg ? ((cfg.provider || "ollama") !== "ollama" ? `${PROVIDER_LABELS[cfg.provider] || cfg.provider} (${cfg.url || "not set"})` : cfg.mode === "remote" ? `a remote Ollama (${cfg.url || "not set"})` : "the local Ollama container") : "a model server";
  const how = panel("info", "How it works", "Bots always talk and act on their own; the brain makes them sound like people.", `<div class="panel-body"><div class="steps">
      <div class="step"><h3><span class="num">1</span>The game notices</h3><p>A bot is attacked, a player talks in local or names a bot, a ship dies, a player comes near.</p><small>Sent as small events about once a second; the game never waits for the brain.</small></div>
      <div class="step"><h3><span class="num">2</span>The brain writes</h3><p>It asks ${esc(where)} for one line in that bot's voice, using its personality and what it remembers about the player.</p><small>${cfg ? `One model for chat and decisions: the faster of ${esc(cfg.model)}${cfg.chatModel && cfg.chatModel !== cfg.model ? ` and ${esc(cfg.chatModel)}` : ""} · a line may take up to ${num(Math.round((cfg.lineTimeoutMs || 8000) / 1000))} s.` : "Pick the model server below."}</small></div>
      <div class="step"><h3><span class="num">3</span>Bots speak and act</h3><p>The line is said in local, corp chat or a private chat. Bots near players also get work suggestions and corp priorities.</p><small>Too slow, paused or off: the bot uses its own built-in line instead. Slurs are always filtered.</small></div>
    </div></div>`);
  $("view").innerHTML = `${pageHead("brain", "Brain", "The language model that writes bot chat, suggests work for bots near players, and keeps their memories.", `<span class="head-actions">${action}${devToggle(prefs().developer)}</span>`)}
    ${verdict(kind, label, detail)}
    ${label === "Online" ? `<details class="advanced panel"><summary>${icon("sparkle", { size: 16 })}Set up the brain again</summary>${setupPanel()}</details>` : setupPanel({ open: true })}
    ${how}
    ${ready ? `<div class="stats">
      ${stat("Lines written", num(data.served), "chat lines from the model", "", "brain")}
      ${stat("Decisions", num(data.decided), "work and corp priorities", "", "target")}
      ${stat("Too slow or failed", num(data.failed), failureHint(data), "", "alert")}
      ${stat("Lines blocked", num(data.filtered), "by the slur filter", "", "shield")}
      ${stat("Remembered", `${num(memory.bots)} bots`, `${num(memory.players)} pilots · ${num(memory.corps)} corps`, "", "users")}
    </div>
    ${failureNotice(data)}
    ${notice(`The model server, models, timeouts and thinking bursts are set on <a href="#settings/brain">Settings → News and brain</a>.`, "info")}
    <h2 class="section-title">${icon("list", { size: 18 })}Logs</h2>
    ${panel("brain", "Recent chat", "The last lines the brain wrote, newest first.", linesTable(data.recentLines))}
    ${panel("target", "Recent decisions", "Work it picked for bots near players, and corporation priorities.", decisionsTable(data.recentDecisions))}
    ${panel("shield", "Grudges", "Pilots bots remember attacking or killing them. Bots are rude to them and their corporations hunt the killers.", grudgesTable(data.grudges))}
    ${panel("brain", "Corporation guides", "Lessons the brain learned for each corporation: how its pilots talk and how they handle danger. They grow on their own.", guidesTable(data.guides))}` : ""}
    ${prefs().developer ? devBlock("Raw brain overview", data) + (cfg ? devBlock("Model server settings (key hidden)", cfg) : "") : ""}`;
  if (!ready && serverSettings && serverSettings.configured !== false) {
    document.getElementById("view").insertAdjacentHTML("beforeend", notice(`Set up the model server on <a href="#settings/brain">Settings → News and brain</a>.`, "info"));
  }
  wireSetup(document.getElementById("view"), () => { cached = null; render({ ...ctx, fresh: true }); });
  const button = document.getElementById("brain-pause");
  if (button) {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await postJSON("/api/brain-pause", { paused: button.dataset.paused !== "1" }); } catch (_) { /* shown on refresh */ }
      cached = null;
      render({ ...ctx, fresh: true });
    });
  }
}

// The model server form, drawn into the Settings page's News and brain section.
export async function renderBrainSettings(host) {
  if (!host) return;
  let cfg = null;
  try { cfg = await getJSON("/api/brain-settings"); } catch (error) {
    host.innerHTML = panel("settings", "Model server", "Where the brain's words come from.", notice(`The brain did not answer: ${esc(error.message)}.`));
    return;
  }
  serverSettings = cfg;
  host.innerHTML = settingsPanel(cfg) || panel("settings", "Model server", "Where the brain's words come from.", notice("The brain is not set up in this installation.", "info"));
  wireServerForm({}, () => renderBrainSettings(host));
}
