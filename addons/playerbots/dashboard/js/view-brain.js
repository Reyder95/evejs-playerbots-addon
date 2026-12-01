// Brain: the optional LLM container that writes bot chat and suggests work.
// Shows whether it is up, what it said and decided lately, who the bots
// hold grudges against, and a pause switch.

import { getJSON, postJSON } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, notice, stat, rel, verdict, devBlock, devToggle } from "./ui.js";
import { prefs } from "./prefs.js";

const panel = (iconName, title, text, body) =>
  `<div class="panel"><div class="panel-head"><h2>${icon(iconName)}${esc(title)}</h2><p>${esc(text)}</p></div>${body}</div>`;

let cached = null;
let cachedAt = 0;

function statusText(data) {
  if (!data.configured && data.configured !== undefined) return ["Not configured", "Set EVEJS_PLAYER_BOTS_BRAIN_URL=http://playerbots-brain:26010 in .env to turn it on, then pick a model server here."];
  if (data.reachable === false) return ["Unreachable", `The brain container did not answer: ${data.error || "no response"}.`];
  if (!data.modelReady) return ["Starting", `Waiting for ${data.model} on the ${data.mode === "remote" ? "remote" : "local"} Ollama (${data.ollama})${data.lastError ? `: ${data.lastError}` : ""}.`];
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

// Model server: the local Ollama container or a remote Ollama / Open WebUI.
let serverSettings = null;
let testedModels = [];

function modelOptions(current) {
  const names = [...new Set([...(testedModels || []), current].filter(Boolean))];
  return names.map((name) => `<option value="${esc(name)}"${name === current ? " selected" : ""}>${esc(name)}</option>`).join("");
}

function settingsPanel(cfg) {
  if (!cfg || cfg.configured === false) return "";
  if (cfg.reachable === false) return panel("settings", "Model server", "Where the brain's Ollama runs.", notice(`The brain did not answer: ${esc(cfg.error || "no response")}.`));
  const remote = cfg.mode === "remote";
  const body = `<form id="brain-server" class="panel-body" autocomplete="off">
    <div class="form-grid">
      <label class="check"><input type="radio" name="mode" value="local"${remote ? "" : " checked"}> <span><strong>Local Ollama container</strong><br><small>Runs in this compose project. Add <code>COMPOSE_PROFILES=local-brain</code> (CPU) or <code>local-brain-gpu</code> (NVIDIA GPU) to <code>.env</code> and rebuild once. Missing models are pulled into its volume.</small></span></label>
      <label class="check"><input type="radio" name="mode" value="remote"${remote ? " checked" : ""}> <span><strong>Remote Ollama</strong><br><small>An Ollama (<code>http://host:11434</code>) or Open WebUI (<code>http://host:3000/ollama</code>, with its API key) on another machine.</small></span></label>
    </div>
    <div class="form-grid mt-14" id="brain-remote"${remote ? "" : " hidden"}>
      <label>Address<input class="field" name="remoteUrl" type="url" placeholder="http://ollama-host.example:11434" value="${esc(cfg.remoteUrl || "")}"><small>Kept in the brain's own volume, not in the add-on.</small></label>
      <label>API key<input class="field" name="apiKey" type="password" placeholder="${cfg.apiKey ? "saved (leave as is to keep it)" : "only for Open WebUI"}" value="${esc(cfg.apiKey || "")}"><small>Never shown again once saved.</small></label>
    </div>
    <div class="form-grid mt-14">
      <label>Decision model<select class="field" name="model">${modelOptions(cfg.model)}</select><small>Job picks, corp strategy, personalities.</small></label>
      <label>Chat model<select class="field" name="chatModel"><option value="">Same as decisions</option>${modelOptions(cfg.chatModel)}</select><small>Only one model runs: the faster of the two (the smaller until Test connection times them).</small></label>
      <label>Line timeout (ms)<input class="field" name="lineTimeoutMs" type="number" min="1000" max="120000" step="500" value="${esc(cfg.lineTimeoutMs)}"><small>A line later than this falls back to a built-in one.</small></label>
      <label>Lines at once<input class="field" name="concurrency" type="number" min="1" max="16" step="1" value="${esc(cfg.concurrency)}"></label>
      <label>Keep loaded for<input class="field" name="keepAlive" type="text" value="${esc(cfg.keepAlive)}"><small>Ollama keep-alive, e.g. 10m.</small></label>
      <label>Go quiet when loaded<input class="field" name="pauseWhenLoaded" type="text" value="${esc(cfg.pauseWhenLoaded)}"><small>Comma list of models that own a shared GPU.</small></label>
    </div>
    <div class="save-bar mt-14"><span class="muted" id="brain-server-status">Now: ${esc(cfg.mode === "remote" ? "remote Ollama" : "local Ollama container")} · ${esc(cfg.url || "")}</span>
      <span class="actions"><button type="button" class="btn ghost" id="brain-test">${icon("refresh")}<span>Test connection</span></button><button type="submit" class="btn primary" id="brain-save">${icon("check")}<span>Save</span></button></span></div>
  </form>`;
  return panel("settings", "Model server", "Where the brain's Ollama runs. Changes apply at once.", body);
}

function readServerForm(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  for (const key of ["lineTimeoutMs", "concurrency"]) data[key] = Number(data[key]);
  return data;
}

function wireServerForm(ctx) {
  const form = document.getElementById("brain-server");
  if (!form) return;
  const status = document.getElementById("brain-server-status");
  for (const radio of form.querySelectorAll('input[name="mode"]')) {
    radio.addEventListener("change", () => { document.getElementById("brain-remote").hidden = form.mode.value !== "remote"; });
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
        for (const name of ["model", "chatModel"]) {
          const select = form[name];
          const current = select.value;
          select.innerHTML = `${name === "chatModel" ? '<option value="">Same as decisions</option>' : ""}${modelOptions(current)}`;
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
      setTimeout(() => render({ ...ctx, fresh: true }), 1500);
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
  const where = cfg ? (cfg.mode === "remote" ? `a remote Ollama (${cfg.url || "not set"})` : "the local Ollama container") : "an Ollama server";
  const how = panel("info", "How it works", "Bots always talk and act on their own; the brain makes them sound like people.", `<div class="panel-body"><div class="steps">
      <div class="step"><h3><span class="num">1</span>The game notices</h3><p>A bot is attacked, a player talks in local or names a bot, a ship dies, a player comes near.</p><small>Sent as small events about once a second; the game never waits for the brain.</small></div>
      <div class="step"><h3><span class="num">2</span>The brain writes</h3><p>It asks ${esc(where)} for one line in that bot's voice, using its personality and what it remembers about the player.</p><small>${cfg ? `One model for chat and decisions: the faster of ${esc(cfg.model)}${cfg.chatModel && cfg.chatModel !== cfg.model ? ` and ${esc(cfg.chatModel)}` : ""} · a line may take up to ${num(Math.round((cfg.lineTimeoutMs || 8000) / 1000))} s.` : "Pick the model server below."}</small></div>
      <div class="step"><h3><span class="num">3</span>Bots speak and act</h3><p>The line is said in local, corp chat or a private chat. Bots near players also get work suggestions and corp priorities.</p><small>Too slow, paused or off: the bot uses its own built-in line instead. Slurs are always filtered.</small></div>
    </div></div>`);
  $("view").innerHTML = `${pageHead("brain", "Brain", "The language model that writes bot chat, suggests work for bots near players, and keeps their memories.", `<span class="head-actions">${action}${devToggle(prefs().developer)}</span>`)}
    ${verdict(kind, label, detail)}
    ${how}
    ${ready ? `<div class="stats">
      ${stat("Lines written", num(data.served), "chat lines from the model", "", "brain")}
      ${stat("Decisions", num(data.decided), "work and corp priorities", "", "target")}
      ${stat("Too slow or failed", num(data.failed), failureHint(data), "", "alert")}
      ${stat("Lines blocked", num(data.filtered), "by the slur filter", "", "shield")}
      ${stat("Remembered", `${num(memory.bots)} bots`, `${num(memory.players)} pilots · ${num(memory.corps)} corps`, "", "users")}
    </div>
    ${failureNotice(data)}
    ${settingsPanel(serverSettings)}
    <h2 class="section-title">${icon("list", { size: 18 })}Logs</h2>
    ${panel("brain", "Recent chat", "The last lines the brain wrote, newest first.", linesTable(data.recentLines))}
    ${panel("target", "Recent decisions", "Work it picked for bots near players, and corporation priorities.", decisionsTable(data.recentDecisions))}
    ${panel("shield", "Grudges", "Pilots bots remember attacking or killing them. Bots are rude to them and their corporations hunt the killers.", grudgesTable(data.grudges))}` : ""}
    ${prefs().developer ? devBlock("Raw brain overview", data) + (cfg ? devBlock("Model server settings (key hidden)", cfg) : "") : ""}`;
  if (!ready || !document.getElementById("brain-server")) {
    const host = document.getElementById("view");
    if (serverSettings && serverSettings.configured !== false && !document.getElementById("brain-server")) host.insertAdjacentHTML("beforeend", settingsPanel(serverSettings));
  }
  wireServerForm(ctx);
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
