// Settings > Ship fits: per corporation, its ship style (makers and weapons)
// and its own fits for each role, entered by hand, imported from EVE (EFT or
// ship DNA) or suggested by the brain. Pilots of that corporation buy and fly
// these instead of the usual ladder.

import { getJSON, postJSON } from "./api.js";
import { esc, isk, toast, confirmDialog, icon } from "./ui.js";

const ROLE_LABEL = { mining: "Mining", trade: "Hauling (trade)", exploration: "Exploration", security: "Security (ratting)", piracy: "Piracy", sovereignty: "Sovereignty", logistics: "Logistics", "mining-command": "Mining command", "ore-hauler": "Mining command: ore hauler", salvage: "Salvage" };
const JOB_LABEL = { all: "Every job", combat: "Combat (security, piracy, sovereignty)", security: "Security", piracy: "Piracy", mining: "Mining", hauling: "Hauling" };

let host = null;
let loadSummaryRef = null;
let corporationID = 0;
let role = "mining";
let data = null;
let pollTimer = null;
let shipsJob = "all";

function wantedCorp() {
  try { return Number(sessionStorage.getItem("shipFitsCorp")) || 0; } catch { return 0; }
}
function rememberCorp(id) {
  try { sessionStorage.setItem("shipFitsCorp", String(id)); } catch { /* this visit only */ }
}

function fitText(rung) {
  const drones = rung.drones && rung.drones.length ? ` · drones: ${rung.drones.join(", ")}` : "";
  const counts = new Map();
  for (const name of rung.charges || []) counts.set(name, (counts.get(name) || 0) + 1);
  const charges = counts.size ? ` · charges: ${[...counts].map(([name, n]) => `${n}x ${name}`).join(", ")}` : "";
  return `${rung.modules.join(", ") || "no modules"}${drones}${charges}`;
}

function rungRow(rung, index, editable) {
  const source = { brain: "Brain", import: "Imported", manual: "By hand" }[rung.source] || "";
  return `<tr><td>${index + 1}</td><td><strong>${esc(rung.hull)}</strong>${rung.name ? `<span class="sub">${esc(rung.name)}</span>` : ""}</td>
    <td class="small">${esc(fitText(rung))}</td><td class="num">${rung.minBalance ? isk(rung.minBalance) : "—"}</td>
    <td>${editable ? `<span class="muted small">${esc(source)}</span>` : ""}</td>
    <td class="actions">${editable ? `<button type="button" class="btn small ghost" data-fit="up" data-index="${index}" aria-label="Move up" title="Earlier in the ladder"${index ? "" : " disabled"}>${icon("upgrade", { size: 16 })}</button><button type="button" class="btn small ghost" data-fit="remove" data-index="${index}" aria-label="Remove">${icon("close", { size: 16 })}</button>` : ""}</td></tr>`;
}

function styleHtml(info) {
  if (!info) return "";
  const choices = [...info.makers.map((m) => [m.id, `${m.label} ships`]), ...info.weapons.map((w) => [w.id, `with ${w.label}`])];
  return `<div class="panel"><div class="panel-head"><div><h2>${icon("ship")}Ship style</h2><p>The makers and weapons this corporation's pilots fly. They get real community fits on those hulls. A role with its own fits below uses those instead.</p></div></div>
  <div class="panel-body">
    ${info.current.length ? info.current.map((row) => `<div class="strip order-row"><strong>${esc(row.text)}</strong>${row.source === "race" ? "" : `<button class="btn small ghost" type="button" data-style="clear" data-job="${esc(row.job)}" aria-label="Clear ${esc(row.job)}">${icon("close", { size: 16 })}</button>`}</div>`).join("")
      : `<p class="muted mb-8">The usual doctrine: pilots fly what their race, skills and wallet suggest.</p>`}
    <div class="subform">
      <select class="field" data-style="job" aria-label="Job">${info.jobs.map((job) => `<option value="${esc(job)}"${job === shipsJob ? " selected" : ""}>${esc(JOB_LABEL[job] || job)}</option>`).join("")}</select>
      <input class="field minw-280" type="text" list="fit-style-choices" data-style="styles" placeholder="e.g. gallente drones, or concord" aria-label="Ship makers and weapons">
      <datalist id="fit-style-choices">${choices.map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join("")}</datalist>
      <button class="btn primary" type="button" data-style="set">${icon("check")}<span>Set</span></button>
    </div>
    <p class="muted small mt-4">Makers (factions): ${esc(info.makers.map((m) => m.id).join(", "))}. Weapons: ${esc(info.weapons.map((w) => w.id).join(", "))}. Security and piracy pilots fly only the named makers' hulls. Bot corporations without a setting choose their own; yours is never changed.</p>
    <div class="toolbar mt-10"><button type="button" class="btn" data-fit="reroll-all">${icon("brain")}<span>Reroll every role from this style</span></button>
      <span class="muted small">The brain suggests new fits for each role, one role at a time; nothing changes until you add them.</span></div>
  </div></div>`;
}

function suggestionHtml(entry) {
  const s = entry.suggestion;
  if (!s) return "";
  if (s.status === "queued") return `<div class="notice info mt-10">${icon("brain")} Waiting its turn for the brain.</div>`;
  if (s.status === "thinking") return `<div class="notice info mt-10">${icon("brain")} The brain is choosing fits${s.request ? ` for “${esc(s.request)}”` : ""}… (asked ${esc(new Date(s.at).toLocaleTimeString())})</div>`;
  if (s.status === "failed") return `<div class="notice bad mt-10">${esc(s.error || "The brain gave no fits.")} <button type="button" class="btn small ghost" data-fit="reroll">Try again</button> <button type="button" class="btn small ghost" data-fit="dismiss">Dismiss</button></div>`;
  return `<div class="panel mt-10"><div class="panel-head"><div><h2>${icon("brain")}Suggested by the brain</h2><p>${s.request ? `For “${esc(s.request)}”. ` : ""}${esc(s.note || "Checked against the game data, a pilot's CPU and powergrid, and the ship style.")}</p></div></div>
    <div class="panel-body"><table class="table"><thead><tr><th></th><th>Hull</th><th>Fit</th><th class="num">Wallet</th><th>Check</th></tr></thead><tbody>
    ${s.fits.map((fit, index) => {
      const ok = !fit.unknown.length && fit.fitsCpuPg !== false && fit.matchesStyle !== false;
      const base = fit.unknown.length ? `Unknown ship: ${fit.unknown.join(", ")}` : fit.fitsCpuPg === false ? "Over CPU or powergrid" : fit.matchesStyle === false ? "Not the style asked for" : fit.fitsCpuPg === true ? "Fits" : "Not checked";
      const check = (fit.leftOut || []).length ? `${base} (left out, not in the game: ${fit.leftOut.join(", ")})` : base;
      return `<tr><td><input type="checkbox" data-pick="${index}"${ok ? " checked" : " disabled"} aria-label="Use this fit"></td><td><strong>${esc(fit.hull)}</strong><span class="sub">${esc(fit.name)}</span></td><td class="small">${esc(fitText(fit))}</td><td class="num">${fit.minBalance ? isk(fit.minBalance) : "—"}</td><td><span class="state ${ok ? "good" : "bad"}">${esc(check)}</span></td></tr>`;
    }).join("")}</tbody></table>
    <div class="toolbar mt-10"><button type="button" class="btn primary" data-fit="accept">${icon("check")}<span>Add the ticked fits</span></button><button type="button" class="btn" data-fit="replace">${icon("refresh")}<span>Replace the ladder with them</span></button><button type="button" class="btn ghost" data-fit="reroll">${icon("brain")}<span>Reroll</span></button><button type="button" class="btn ghost" data-fit="dismiss">Dismiss</button></div></div></div>`;
}

function rolesHtml() {
  const entry = data.roles.find((row) => row.role === role) || data.roles[0];
  const own = entry.corp || [];
  const usualRows = entry.replaceUsual ? "" : (entry.usual || []).map((rung, index) => rungRow({ ...rung, drones: [] }, index, false)).join("");
  return `<div class="panel"><div class="panel-head"><div><h2>${icon("list")}Fits by role</h2><p>The corporation's own fits are added to the usual ladder, cheapest first: pilots buy the best fit they can fly and afford, then climb. Replace keeps only the corporation's fits. Every fit is bought on the market (or built by the corporation) and needs the skills. Up to ${data.maxRungs} corporation fits per role.</p></div></div>
  <div class="panel-body">
    <nav class="tabs" aria-label="Roles">${data.roles.map((row) => `<button type="button" data-role="${esc(row.role)}" class="${row.role === role ? "active" : ""}" aria-pressed="${row.role === role}">${esc(ROLE_LABEL[row.role] || row.role)}${row.corp.length ? ` <span class="chip">${row.corp.length}</span>` : ""}</button>`).join("")}</nav>
    <p class="muted small mt-10">Set to fly: ${entry.styleText ? esc(entry.styleText) : "anything (no ship style for this role)"}.</p>
    <h3 class="section-label">This corporation's fits</h3>
    <table class="table"><thead><tr><th>#</th><th>Hull</th><th>Fit</th><th class="num">Wallet first</th><th></th><th></th></tr></thead><tbody>
      ${own.length ? own.map((rung, index) => rungRow(rung, index, true)).join("") : `<tr><td colspan="6" class="muted">None yet: pilots fly the usual ladder below.</td></tr>`}
    </tbody></table>
    ${own.length ? `<div class="toolbar mt-10">
      <label class="check"><input type="checkbox" data-fit="replace-usual"${entry.replaceUsual ? " checked" : ""}> Replace the usual ladder (fly only the corporation's fits)</label>
      <button type="button" class="btn ghost" data-fit="clear">${icon("refresh")}<span>Remove the corporation's fits</span></button></div>` : ""}
    <h3 class="section-label">${entry.replaceUsual ? "Usual ladder (replaced)" : "Usual ladder (kept)"}</h3>
    ${entry.replaceUsual ? `<p class="muted small">Not flown while the corporation's fits replace it.</p>` : `<table class="table"><thead><tr><th>#</th><th>Hull</th><th>Fit</th><th class="num">Wallet first</th><th></th><th></th></tr></thead><tbody>${usualRows || `<tr><td colspan="6" class="muted">No usual ladder for this role.</td></tr>`}</tbody></table>`}
    ${suggestionHtml(entry)}
    <div class="form-grid mt-14">
      <label class="stack wide">Ask the brain for fits, in your own words
        <textarea class="field" rows="2" id="fit-request" maxlength="300" placeholder="e.g. I want CONCORD ships with autocannons for security"></textarea></label>
    </div>
    <div class="toolbar mt-10">
      <button type="button" class="btn primary" data-fit="request">${icon("brain")}<span>Build these</span></button>
      <button type="button" class="btn" data-fit="reroll">${icon("refresh")}<span>Reroll from the ship style</span></button>
    </div>
    <p class="muted small mt-4">Name makers (CONCORD, Gallente, navy, Guristas…), weapons (autocannons, drones, missiles…) and a role (security, mining, hauling…); without a role it is for the tab you are on. Fits that are not what you asked for are marked and cannot be added. Adding them also sets that role's ship style. The brain needs to be set up (News and brain).</p>
    <div class="form-grid mt-14">
      <label class="stack wide">Import a fit from EVE (EFT text from the fitting window's Copy, or ship DNA)
        <textarea class="field" rows="7" id="fit-import" spellcheck="false" placeholder="[Venture, Starter]&#10;Miner I&#10;Miner I&#10;1MN Afterburner I&#10;&#10;Hobgoblin I x2"></textarea></label>
      <label class="stack">Wallet first (M ISK)<input class="field" type="number" min="0" step="1" id="fit-min" value="0"></label>
    </div>
    <div class="toolbar mt-10">
      <button type="button" class="btn primary" data-fit="import">${icon("check")}<span>Add imported fit</span></button>
    </div>
  </div></div>`;
}

const CAPITAL_LABEL = { freighter: "Freighter", "jump-freighter": "Jump freighter", rorqual: "Rorqual", carrier: "Carrier", fax: "Force auxiliary", dread: "Dreadnought", super: "Supercarrier", titan: "Titan" };

function capitalsHtml(info) {
  if (!info) return "";
  const rows = Object.entries(info.kinds).map(([kind, state]) => `<tr><td>${esc(CAPITAL_LABEL[kind] || kind)}</td><td class="${state === "allowed" ? "" : "muted"}">${esc(state === "allowed" ? "Allowed" : state)}</td></tr>`).join("");
  return `<div class="panel"><div class="panel-head"><div><h2>${icon("ship")}Capitals</h2><p>Freighters, Rorquals, carriers, dreadnoughts, force auxiliaries, supercarriers and titans this corporation may fly. They defend home and structures; carriers rat around home.</p></div></div>
  <div class="panel-body">
    <div class="subform">
      <label class="small" for="cap-limit">Capital limit</label>
      <input class="field" id="cap-limit" type="number" min="0" max="200" step="1" value="${Number(info.limit)}" aria-label="Capital limit">
      <button class="btn primary" type="button" data-fit="capital-limit">${icon("check")}<span>Set</span></button>
      <span class="muted small">${Number(info.flying)} flying now · ${Number(info.members)} pilots · default ${Number(info.defaultLimit)}</span>
    </div>
    <div class="table-wrap mt-10"><table class="table"><tbody>${rows}</tbody></table></div>
  </div></div>`;
}

function draw() {
  if (!host || !host.isConnected) return;
  host.innerHTML = data ? `${styleHtml(data.shipStyles)}${capitalsHtml(data.capitals)}${rolesHtml()}` : `<p class="muted">Choose a corporation.</p>`;
  const thinking = data && data.roles.some((row) => row.suggestion && ["thinking", "queued"].includes(row.suggestion.status));
  clearTimeout(pollTimer);
  if (thinking) pollTimer = setTimeout(() => void load(), 5_000);
}

async function load() {
  if (!corporationID || !host || !host.isConnected) return;
  try { data = await getJSON(`/api/ship-fits?corporationID=${corporationID}`); } catch (error) { host.innerHTML = `<p class="muted">Ship fits are not available: ${esc(error.message)}</p>`; return; }
  draw();
}

async function run(body, after = null) {
  try {
    const result = await postJSON("/api/ship-fits", { corporationID, role, ...body });
    toast(result.message || "Done.", "good");
    // A request that names another role opens that role.
    if (result.role && result.role !== role) role = result.role;
    if (after) after();
  } catch (error) { toast(error.message, "bad"); }
  await load();
}

async function corp(action, args) {
  try {
    const result = await postJSON("/api/corp-command", { corporationID, action, args });
    toast(result.message || "Done.", "good");
  } catch (error) { toast(error.message, "bad"); }
  await load();
}

function wire() {
  host.addEventListener("click", async (event) => {
    const roleButton = event.target.closest("[data-role]");
    if (roleButton) { role = roleButton.dataset.role; return void draw(); }
    const style = event.target.closest("button[data-style]");
    if (style) {
      if (style.dataset.style === "clear") return void corp("ships-clear", { job: style.dataset.job });
      const styles = String(host.querySelector('[data-style="styles"]').value || "").split(/[\s,]+/).filter(Boolean);
      if (!styles.length) return toast("Name at least one maker or weapon, e.g. gallente.", "bad");
      return void corp("ships-set", { job: shipsJob, styles });
    }
    const button = event.target.closest("button[data-fit]");
    if (!button) return;
    const entry = data.roles.find((row) => row.role === role);
    const own = (entry && entry.corp) || [];
    const action = button.dataset.fit;
    if (action === "import") {
      const text = host.querySelector("#fit-import").value;
      if (!text.trim()) return toast("Paste a fit first.", "bad");
      return void run({ action: "import", text, minBalanceM: Number(host.querySelector("#fit-min").value) || 0 });
    }
    if (action === "capital-limit") return void run({ action: "capital-limit", limit: Number(host.querySelector("#cap-limit").value) });
    if (action === "reroll") return void run({ action: "suggest", reroll: true });
    if (action === "reroll-all") return void run({ action: "reroll-all" });
    if (action === "request") {
      const request = host.querySelector("#fit-request").value.trim();
      if (!request) return toast("Say what you want, e.g. CONCORD ships with autocannons for security.", "bad");
      return void run({ action: "suggest", request });
    }
    if (action === "dismiss") return void run({ action: "dismiss" });
    if (action === "accept" || action === "replace") {
      const indexes = [...host.querySelectorAll("[data-pick]:checked")].map((box) => Number(box.dataset.pick));
      if (!indexes.length) return toast("Tick at least one fit.", "bad");
      if (action === "replace" && own.length && !(await confirmDialog("Replace fits", `Replace this corporation's ${ROLE_LABEL[role] || role} fits with the ticked ones?`, "Replace"))) return;
      return void run({ action: "accept", indexes, replace: action === "replace" });
    }
    if (action === "clear") {
      if (!(await confirmDialog("Remove fits", `Remove this corporation's ${ROLE_LABEL[role] || role} fits? Pilots fly the usual ladder from their next refit.`, "Remove fits"))) return;
      return void run({ action: "clear" });
    }
    const index = Number(button.dataset.index);
    const rungs = own.slice();
    if (action === "remove") rungs.splice(index, 1);
    if (action === "up" && index > 0) [rungs[index - 1], rungs[index]] = [rungs[index], rungs[index - 1]];
    return void run({ action: "set", rungs });
  });
  host.addEventListener("change", (event) => {
    if (event.target.dataset.style === "job") shipsJob = event.target.value;
    if (event.target.dataset.fit === "replace-usual") void run({ action: "replace-usual", replace: event.target.checked });
  });
}

export async function renderShipFits(target, loadSummary) {
  host = target;
  loadSummaryRef = loadSummary;
  if (!host) return;
  let corps = [];
  try { corps = [...((await loadSummaryRef(false)).corporations || [])].filter((c) => c.botCount > 0).sort((a, b) => a.corporationName.localeCompare(b.corporationName)); } catch { corps = []; }
  if (!corps.length) { host.innerHTML = `<p class="muted">No bot corporations yet.</p>`; return; }
  const wanted = wantedCorp();
  corporationID = corps.some((c) => c.corporationID === wanted) ? wanted : corporationID && corps.some((c) => c.corporationID === corporationID) ? corporationID : corps[0].corporationID;
  const shell = document.createElement("div");
  shell.innerHTML = `<div class="toolbar mb-8"><label class="stack">Corporation<select class="field minw-280" id="fit-corp">${corps.map((c) => `<option value="${c.corporationID}"${c.corporationID === corporationID ? " selected" : ""}>${esc(c.corporationName)} [${esc(c.ticker)}]</option>`).join("")}</select></label></div><div id="fit-body"></div>`;
  host.replaceChildren(shell);
  shell.querySelector("#fit-corp").addEventListener("change", (event) => {
    corporationID = Number(event.target.value) || 0;
    rememberCorp(corporationID);
    data = null;
    void load();
  });
  host = shell.querySelector("#fit-body");
  wire();
  await load();
}
