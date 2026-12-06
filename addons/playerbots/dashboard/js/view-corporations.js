// Corporations: list of bot corporations and a detail page per corporation
// with its HQ, orders, priorities, roster and command log.

import { getJSON, postJSON, corpCommand, botCommand } from "./api.js";
import { $, esc, num, stateBar, stateTag, when, toast, confirmDialog, coalesce, replaceKeepingFocus, corpLogo, corporationLogos, hasCorporationLogo, setCorporationLogos, pageHead, icon, emptyState, notice, skeleton, STATE_ORDER, STATE_LABELS } from "./ui.js";
import { remember } from "./prefs.js";
import { createRoster, loadRoster, rosterHtml, bindRoster } from "./roster.js";

let ctxRef = null;
let listSort = "size";
let detail = null;
let roster = null;
let priorityDraft = null;
let priorityDirty = false;
let hqDraft = "";
let shipsJob = "security";
let shipsDraft = "";
let voiceDraft = null;
let workMode = "auto";
let workTrips = 1;
let listFilter = "";
let detailTab = "overview";

function statesFor(counts = {}) {
  return STATE_ORDER.map((id) => ({ id, label: STATE_LABELS[id], count: Number(counts[id]) || 0 }));
}

// ------------------------------------------------------------------ list

function corpAvatar(c, size = 40) {
  return corpLogo(c.corporationID, size) || `<span class="corp-logo ph" style="width:${size}px;height:${size}px">${esc((c.ticker || "?").slice(0, 3))}</span>`;
}

function listRows(corps) {
  return corps.map((c) => `<tr class="clickable" data-corp="${c.corporationID}" tabindex="0">
      <td><div class="corp-name">${corpAvatar(c)}<span><strong>${esc(c.corporationName)}</strong> <span class="muted">[${esc(c.ticker)}]</span><span class="sub">${esc(c.allianceName || "No alliance")} · ${esc((c.specialties || []).join(", "))}</span></span></div></td>
      <td class="num"><strong>${num(c.botCount)}</strong><span class="sub">${num(c.memberCount)} / ${c.memberLimit ? num(c.memberLimit) : "∞"} members</span></td>
      <td class="minw-180">${stateBar(statesFor(c.stateCounts), { small: true })}<span class="sub">${STATE_ORDER.filter((s) => (c.stateCounts || {})[s]).map((s) => `${STATE_LABELS[s]} ${num(c.stateCounts[s])}`).join(" · ")}</span></td>
      <td>${c.topActivity ? `${esc(c.topActivity.label)} <span class="muted">${num(c.topActivity.count)}</span>` : `<span class="muted">—</span>`}</td>
      <td><div class="chips">${(c.priorities || []).map((p) => `<span class="chip">${esc(p.label)}</span>`).join("") || `<span class="muted">Default order</span>`}</div></td>
      <td>${c.held ? `<span class="state warn">Recalled to HQ</span>` : c.recalledPilots ? `<span class="state warn">${num(c.recalledPilots)} recalled</span>` : `<span class="muted">—</span>`}</td>
    </tr>`).join("");
}

async function renderList(fresh) {
  const summary = await ctxRef.loadSummary(false);
  if (fresh) ctxRef.setCrumbs([{ label: "Corporations" }]);
  const all = [...(summary.corporations || [])].filter((c) => c.botCount > 0);
  const words = listFilter.toLowerCase().split(/\s+/).filter(Boolean);
  const corps = all.filter((c) => words.every((word) => `${c.corporationName} ${c.ticker} ${c.allianceName || ""} ${(c.specialties || []).join(" ")}`.toLowerCase().includes(word)));
  const idle = (c) => { const s = c.stateCounts || {}; const total = Object.values(s).reduce((a, b) => a + b, 0) || 1; return ((s.idle || 0) + (s.paused || 0) + (s.standby || 0) + (s.cooling || 0)) / total; };
  corps.sort(listSort === "name" ? (a, b) => a.corporationName.localeCompare(b.corporationName)
    : listSort === "idle" ? (a, b) => idle(b) - idle(a) || b.botCount - a.botCount
      : (a, b) => b.botCount - a.botCount || a.corporationName.localeCompare(b.corporationName));
  const table = `<div class="table-wrap"><table>
    <thead><tr><th>Corporation</th><th class="num">Pilots</th><th>What they are doing</th><th>Top job</th><th>Priorities</th><th>Orders</th></tr></thead>
    <tbody>${listRows(corps)}</tbody></table></div>
    ${corps.length ? "" : all.length ? emptyState("search", "No corporation matches", "Try another name or ticker.") : emptyState("corporations", "No bot corporations yet", "They are founded as the roster is seeded.")}`;
  if (!fresh && $("corp-list")) {
    $("corp-list").innerHTML = table;
    $("corp-count").textContent = `${num(all.length)} bot corporations · ${num(all.reduce((sum, c) => sum + c.botCount, 0))} pilots. Open one to see its pilots and give orders.`;
    return;
  }
  $("view").innerHTML = `
  ${pageHead("corporations", "Corporations", `<span id="corp-count">${num(all.length)} bot corporations · ${num(all.reduce((sum, c) => sum + c.botCount, 0))} pilots. Open one to see its pilots and give orders.</span>`)}
  <div class="panel">
    <div class="panel-head"><div class="toolbar">
      <input class="field" type="search" id="corp-filter" placeholder="Find a corporation, ticker or alliance" value="${esc(listFilter)}" aria-label="Find a corporation" class="minw-280">
      <select class="field" id="corp-sort" aria-label="Sort by"><option value="size"${listSort === "size" ? " selected" : ""}>Most pilots</option><option value="idle"${listSort === "idle" ? " selected" : ""}>Most not working</option><option value="name"${listSort === "name" ? " selected" : ""}>Name</option></select>
    </div></div>
    <div id="corp-list">${table}</div>
  </div>`;
  $("corp-sort").addEventListener("change", (event) => { listSort = event.target.value; void renderList(false); });
  $("corp-filter").addEventListener("input", (event) => { listFilter = event.target.value; void renderList(false); });
  const open = (row) => { if (row) location.hash = `#corporations/${row.dataset.corp}`; };
  $("corp-list").addEventListener("click", (event) => open(event.target.closest("[data-corp]")));
  $("corp-list").addEventListener("keydown", (event) => { if (event.key === "Enter") open(event.target.closest("[data-corp]")); });
}

// ---------------------------------------------------------------- detail

function orderLabel(o) {
  if (o.kind === "recall") {
    const who = o.scope === "selected" ? `${num(o.pilots || o.total)} selected pilot(s)` : "whole corporation";
    if (o.status === "running") return [`travelling`, `Recalling (${o.scope === "selected" ? "selected pilots" : "whole corporation"})`];
    if (o.status === "holding") return ["paused", `Holding at HQ: ${who}${o.released ? `, ${num(o.released)} released` : ""}`];
    if (o.status === "expired") return ["holding", `Recall timed out: ${who}`];
    return ["idle", `Recall ${o.status}: ${who}`];
  }
  if (o.status === "running") return ["working", `Work order: ${o.mode}`];
  return ["idle", `Work order saved (${o.mode}), ${num(o.pending)} pilot(s) still to start`];
}

function ordersHtml() {
  const orders = detail.orders || [];
  return `<div class="panel-head"><div><h2>${icon("bolt")}Orders</h2><p>For the whole corporation. Select pilots on the Pilots tab to order just them. Recall and work orders survive a server restart.</p></div></div>
  <div class="panel-body">
    <div class="actions">
      <button class="btn primary" type="button" data-corp-act="recall">${icon("home")}<span>Recall all to HQ</span></button>
      <button class="btn" type="button" data-corp-act="pause">${icon("pause")}<span>Pause all</span></button>
      <button class="btn" type="button" data-corp-act="resume">${icon("play")}<span>Resume all</span></button>
      ${orders.length ? `<button class="btn ghost" type="button" data-corp-act="cancel">${icon("close")}<span>Cancel orders</span></button>` : ""}
    </div>
    <div class="subform">
      <button class="btn primary" type="button" data-corp-act="work">${icon("briefcase")}<span>Send to work</span></button>
      <select class="field" data-corp-arg="mode" aria-label="Work mode">${[["auto", "Auto (by specialty)"], ["mine", "Mine"], ["pi", "PI setup"], ["explore", "Explore wormholes"], ["director", "Hand back to director"]].map(([value, label]) => `<option value="${value}"${value === workMode ? " selected" : ""}>${label}</option>`).join("")}</select>
      <label class="muted">trips <input class="field w-60" type="number" min="1" max="20" value="${esc(workTrips)}" data-corp-arg="trips"></label>
    </div>
    <div class="order-rows">${orders.map((o) => `<div class="strip order-row">
      ${stateTag(...orderLabel(o))}
      ${o.status === "running" && o.total ? `<span><b>${num(o.done)}</b> of <b>${num(o.total)}</b> done</span>` : ""}
      ${o.status !== "running" && o.held ? `<span><b>${num(o.held)}</b> docked and held</span>` : ""}
      ${o.status === "running" && o.pending ? `<span><b>${num(o.pending)}</b> pending</span>` : ""}
      ${o.failed ? `<span><b>${num(o.failed)}</b> failed${o.failures ? ` (${esc(o.failures)})` : ""}</span>` : ""}
      ${o.destination ? `<span>to ${esc(o.destination)}</span>` : ""}
      ${o.startedAt ? `<span>ordered ${when(o.startedAt)}</span>` : ""}
    </div>`).join("") || `<p class="muted mt-4">No orders in force. The director decides what these pilots do${detail.autowork && detail.autowork.enabled === false ? " (autonomous work is off server-wide)" : ""}.</p>`}</div>
  </div>`;
}

function hqHtml() {
  const hq = detail.headquarters || {};
  const c = detail.corporation;
  const candidates = detail.headquartersCandidates || [];
  return `<div class="panel-head"><div><h2>${icon("home")}Headquarters</h2><p>Where recalls go and work starts from</p></div></div>
  <div class="panel-body">
    ${hq.error ? notice(esc(hq.error), "error") : `<p class="mb-4"><strong>${esc(hq.name || `${hq.kind} ${hq.stationID}`)}</strong></p><p class="muted m-0">${esc(hq.kind === "structure" ? "Corporation structure" : "NPC station")} in ${esc(hq.systemName || `system ${hq.systemID}`)}${hq.saved ? " · set from the dashboard or chat" : " · the corporation's own HQ"}</p>`}
    <div class="subform">
      ${candidates.length ? `<select class="field" data-hq="pick"><option value="">Choose a corporation structure…</option>${candidates.map((s) => `<option value="${s.structureID}"${s.dockingOnline ? "" : " disabled"}>${esc(s.name)} · ${esc(s.systemName || s.solarSystemID)}${s.dockingOnline ? "" : " (no docking)"}</option>`).join("")}</select>` : ""}
      <input class="field" type="number" min="1" placeholder="or station / structure ID" data-hq="id" class="w-200" value="${esc(hqDraft)}">
      <button class="btn" type="button" data-hq="set">${icon("map-pin")}<span>Set HQ</span></button>
      ${detail.savedHeadquartersID ? `<button class="btn ghost" type="button" data-hq="clear">Use the corporation's own HQ${c.homeStationName ? ` (${esc(c.homeStationName)})` : ""}</button>` : ""}
    </div>
    ${detail.deposit ? `<h3 class="section-label">Mining and PI output</h3>
      <p class="mb-8"><strong>${detail.deposit.enabled ? `Deposited to ${esc(detail.deposit.label)}` : "Sold on the market"}</strong> <span class="muted">${detail.deposit.explicit ? "(set by hand)" : "(automatic)"}</span></p>
      <div class="subform"><select class="field" data-deposit="mode" aria-label="Change where output goes"><option value="">Change where it goes…</option><option value="on">Deposit at HQ</option><option value="off">Sell</option><option value="auto">Automatic</option><option value="hangar">Deposit to one hangar division…</option><option value="deliveries">Deposit to Corporation Deliveries (not visible in EveJS)</option></select>
      <label class="muted">division <input class="field" type="number" min="1" max="7" value="${detail.deposit.division || 1}" data-deposit="division" class="w-60"></label></div>` : ""}
    ${detail.news ? `<h3 class="section-label">Galactic News</h3>
      <label><input type="checkbox" data-news-bulletins${detail.news.bulletins ? " checked" : ""}> <span>Post Galactic News on the corporation bulletin board (a bot member with bulletin rights posts it)</span></label>` : ""}
  </div>`;
}

// What kind of ships the corporation flies, per job (real community fits).
function shipsHtml() {
  const info = detail.shipStyles;
  if (!info) return `<div class="panel-head"><div><h2>${icon("ship")}Ship style</h2></div></div><div class="panel-body"><p class="muted">Not available on this server.</p></div>`;
  const jobLabel = { all: "Every job", combat: "Combat (security, piracy, sovereignty)", security: "Security", piracy: "Piracy", mining: "Mining", hauling: "Hauling" };
  const choices = [...info.makers.map((m) => [m.id, `${m.label} ships`]), ...info.weapons.map((w) => [w.id, `with ${w.label}`])];
  return `<div class="panel-head"><div><h2>${icon("ship")}Ship style</h2><p>What kind of ships its pilots fly. They get real community fits on those hulls and train the skills those fits need.</p></div></div>
  <div class="panel-body">
    ${info.current.length ? info.current.map((row) => `<div class="strip order-row"><strong>${esc(row.text)}</strong>${row.source === "race" ? "" : `<button class="btn small ghost" type="button" data-ships="clear" data-job="${esc(row.job)}" aria-label="Clear ${esc(row.job)}" title="${row.source === "brain" ? "Let the corporation choose again" : "Back to the usual doctrine"}">${icon("close", { size: 16 })}</button>`}</div>`).join("")
      : `<p class="muted mb-8">The usual doctrine: pilots fly what their race, skills and wallet suggest.</p>`}
    <div class="subform">
      <select class="field" data-ships="job" aria-label="Job">${info.jobs.map((job) => `<option value="${esc(job)}"${job === shipsJob ? " selected" : ""}>${esc(jobLabel[job] || job)}</option>`).join("")}</select>
      <input class="field minw-280" type="text" list="ship-style-choices" data-ships="styles" placeholder="e.g. concord, or caldari missiles" value="${esc(shipsDraft)}" aria-label="Ship styles">
      <datalist id="ship-style-choices">${choices.map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join("")}</datalist>
      <button class="btn primary" type="button" data-ships="set">${icon("check")}<span>Set</span></button>
    </div>
    <p class="muted small mt-4">Makers: ${esc(info.makers.map((m) => m.id).join(", "))}. Weapons: ${esc(info.weapons.map((w) => w.id).join(", "))}. Combine a maker and a weapon, e.g. <code>gallente drones</code>. Security and piracy pilots fly only the named makers' hulls: in another maker's ship they go home and switch. Pilots switch at their next refit. Bot corporations without a setting choose their own (their race until then); yours is never changed.</p>
  </div>`;
}

// The corporation's brain guide: what its leadership wrote, and what the brain learned.
function voiceHtml() {
  const info = detail.voice;
  if (!info) return `<div class="panel-head"><div><h2>${icon("brain")}Brain guide</h2></div></div><div class="panel-body"><p class="muted">Not available on this server.</p></div>`;
  const text = voiceDraft === null ? info.voice || "" : voiceDraft;
  return `<div class="panel-head"><div><h2>${icon("brain")}Brain guide</h2><p>How this corporation's pilots talk to each other and to strangers, and how they handle danger.</p></div></div>
  <div class="panel-body">
    <textarea class="field" rows="5" maxlength="1200" data-voice="text" placeholder="e.g. We are polite to strangers and call each other by first names. Call for help at the first shot; leave when outnumbered three to one.">${esc(text)}</textarea>
    <div class="subform">
      <button class="btn primary" type="button" data-voice="set">${icon("check")}<span>Save guide</span></button>
      ${detail.standing ? `<button class="btn ghost" type="button" data-voice="roll">${icon("refresh")}<span>Roll from name</span></button>` : ""}
      ${detail.standing ? `<button class="btn ghost" type="button" data-voice="fill">Fill empty guides</button>` : ""}
      ${detail.standing ? `<button class="btn ghost" type="button" data-voice="reroll-all">Clear and re-roll all</button>` : ""}
      ${info.voice ? `<button class="btn ghost" type="button" data-voice="clear">Clear guide</button>` : ""}
      ${info.lessons.length ? `<button class="btn ghost" type="button" data-voice="forget">Forget what it learned</button>` : ""}
    </div>
    <h3 class="section-label">What the brain learned</h3>
    ${info.lessons.length ? `<ul class="mt-4">${info.lessons.map((lesson) => `<li>${esc(lesson)}</li>`).join("")}</ul>${info.revisedAt ? `<p class="muted small">Revised ${when(new Date(info.revisedAt).toISOString())}.</p>` : ""}`
      : `<p class="muted">Nothing yet. The brain writes lessons after the corporation has been through a few fights, losses or sightings.</p>`}
  </div>`;
}

// Standing orders: up to three lasting goals that shape the job mix, the
// work order and the brain (bot corporations only).
// Ship SKINs: one row per hull the corporation's pilots fly, with the SKINs
// that hull can wear.
function skinsHtml() {
  const info = detail.skins;
  if (!info) return "";
  const rows = info.hulls.map((hull) => {
    const options = [`<option value="0">Plain hull</option>`].concat(hull.skins.map((skin) =>
      `<option value="${skin.skinID}"${skin.skinID === hull.selected ? " selected" : ""}>${esc(skin.name)}</option>`)).join("");
    return `<tr><td>${esc(hull.name)}</td><td class="muted">${num(hull.pilots)} flying</td><td>${hull.skins.length
      ? `<select class="field" data-skin="${hull.typeID}" aria-label="SKIN for ${esc(hull.name)}">${options}</select>`
      : `<span class="muted">No SKINs for this hull</span>`}</td></tr>`;
  }).join("");
  return `<h3>Ship SKINs</h3>
    <p class="muted">Pick a SKIN for a hull and every bot of this corporation flying it wears it, within a few minutes.</p>
    ${info.enabled ? "" : `<p class="muted">Corporation SKINs are switched off on this server.</p>`}
    <label><input type="checkbox" data-skin-emblems${info.emblems ? " checked" : ""}> <span>Show corporation and alliance emblems on SKINned ships</span></label>
    ${rows ? `<div class="table-wrap mt-4"><table><thead><tr><th>Ship</th><th>Pilots</th><th>SKIN</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<p class="muted mt-4">No ships to list yet. Hulls appear here once this corporation's pilots are flying them.</p>`}`;
}

// Hiring: buy new pilots for the corporation; they join in the nightly seeding.
let hireDraft = "";
function hiringHtml() {
  const info = detail.hiring;
  if (!info) return "";
  const wanted = Math.max(0, Math.trunc(Number(hireDraft) || 0));
  const isk = (value) => `${num(Math.round(Number(value) || 0))} ISK`;
  const history = (info.history || []).map((row) => `<li>${esc(when(new Date(row.at).toISOString()))}: ${num(row.joined)} joined, ${isk(row.paid)} charged${row.note ? ` <span class="muted">(${esc(row.note)})</span>` : ""}</li>`).join("");
  return `<h3>Hiring</h3>
    <p class="muted">Order new pilots for this corporation. They are created together with every other order in one nightly seeding, from ${String(info.windowHour).padStart(2, "0")}:00 server time once no player is online; every bot pauses while it runs. Each pilot is paid for from the corporation wallet as it joins.</p>
    ${info.enabled ? "" : `<p class="muted">Hiring is switched off on this server.</p>`}
    <div class="corp-metrics"><div><b>${isk(info.each)}</b><span>per pilot at ${num(info.members)} members</span></div><div><b>${isk(info.balance)}</b><span>corporation wallet</span></div><div><b>${num(info.queued)}</b><span>pilots queued</span></div></div>
    <div class="subform mt-4">
      <label>New pilots <input class="field" type="number" min="1" max="${info.maxOrder}" step="1" data-hire="quantity" value="${esc(hireDraft)}" placeholder="e.g. 25"></label>
      <button class="btn primary" type="button" data-hire="place">${icon("users")}<span>Place hire order</span></button>
      ${info.queued ? `<button class="btn ghost" type="button" data-hire="cancel">Cancel queued order</button>` : ""}
    </div>
    <p class="muted small" data-hire-total>${wanted ? `${num(wanted)} pilots would cost ${isk(wanted * info.each)}.` : ""} Room under the member limit: ${num(info.room)}. At most ${num(info.perNight)} join a night; the rest carry over.</p>
    ${info.note ? `<p class="muted small">Last night: ${esc(info.note)}.</p>` : ""}
    ${history ? `<h3 class="section-label">Recent hires</h3><ul class="plain-list">${history}</ul>` : ""}`;
}

let standingDraft = null;
function standingHtml() {
  const info = detail.standing;
  if (!info) return `<div class="panel-head"><div><h2>${icon("flag")}Standing orders</h2></div></div><div class="panel-body"><p class="muted">Standing orders are for bot corporations; a player corporation runs itself.</p></div>`;
  const current = standingDraft || info.orders.map((order) => order.id || order.text);
  const options = (value) => `<option value="">None</option>${info.catalog.map((entry) => `<option value="${esc(entry.id)}"${entry.id === value ? " selected" : ""}>${esc(entry.label)}</option>`).join("")}` +
    (value && !info.catalog.some((entry) => entry.id === value) ? `<option value="${esc(value)}" selected>${esc(value)}</option>` : "");
  const rows = [0, 1, 2].map((index) => `<label>Order ${index + 1}<select class="field" data-standing="${index}">${options(current[index] || "")}</select></label>`).join("");
  const who = info.orders.map((order) => `${esc(order.text)} <span class="muted small">(${order.locked ? "set here, the brain keeps it" : order.setBy === "brain" ? "set by the brain" : order.setBy === "founding" ? "from its founding" : esc(order.setBy)})</span>`);
  const targets = info.targets ? Object.entries(info.targets).filter(([, count]) => count > 0).map(([job, count]) => `${esc(job)} ${num(count)}`).join(" · ") : "";
  return `<div class="panel-head"><div><h2>${icon("flag")}Standing orders</h2><p>Up to ${num(info.max)} lasting goals. They weigh the job mix (every job keeps at least one pilot), lead the work order and steer the brain, which reviews bot corporations hourly and leaves orders set here alone.</p></div></div>
  <div class="panel-body">
    ${who.length ? `<ul class="mt-4">${who.map((line) => `<li>${line}</li>`).join("")}</ul>` : `<p class="muted">No standing orders.</p>`}
    <div class="form-grid mt-14">${rows}</div>
    <div class="subform">
      <button class="btn primary" type="button" data-standing="save">${icon("check")}<span>Save orders</span></button>
      ${info.orders.length ? `<button class="btn ghost" type="button" data-standing="clear">Clear orders</button>` : ""}
    </div>
    ${targets ? `<p class="muted small mt-4">Job mix it is working toward: ${targets}.</p>` : ""}
    ${info.brainAt ? `<p class="muted small">Brain review ${when(info.brainAt)}.</p>` : ""}
  </div>`;
}

function prioritiesHtml(options) {
  const draft = priorityDraft;
  const labels = new Map(options.map((o) => [String(o.id), o.label]));
  const completed = new Map((detail.corporation.priorities || []).map((p) => [String(p.id), p.completedTasks]));
  const unused = options.filter((o) => !draft.includes(String(o.id)));
  const changed = JSON.stringify(draft) !== JSON.stringify((detail.corporation.priorityIDs || []).map(String));
  return `<div class="panel-head"><div><h2>${icon("flag")}Priorities</h2><p>The director serves this corporation's pilots in this order</p></div>${changed ? `<button class="btn primary small" type="button" data-prio="save">${icon("check", { size: 16 })}<span>Save priorities</span></button>` : ""}</div>
  <div class="panel-body">
    ${draft.map((id, index) => `<div class="prio-row"><span class="prio-index">${index + 1}</span><strong>${esc(labels.get(id) || id)}</strong><span class="muted num small">${num(completed.get(id) || 0)} done</span>
      <button class="btn small ghost" type="button" data-prio="up" data-index="${index}" ${index === 0 ? "disabled" : ""} aria-label="Move up" title="Move up">${icon("arrow-up", { size: 16 })}</button>
      <button class="btn small ghost" type="button" data-prio="down" data-index="${index}" ${index === draft.length - 1 ? "disabled" : ""} aria-label="Move down" title="Move down">${icon("arrow-down", { size: 16 })}</button>
      <button class="btn small ghost" type="button" data-prio="remove" data-index="${index}" aria-label="Remove" title="Remove">${icon("close", { size: 16 })}</button></div>`).join("") || `<p class="muted mb-8">None set: the director uses its normal order.</p>`}
    ${unused.length ? `<select class="field" data-prio="add" class="mt-10" aria-label="Add a priority"><option value="">+ Add a priority…</option>${unused.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join("")}</select>` : ""}
  </div>`;
}

function selectionActions() {
  const b = (act, iconName, label) => `<button class="btn small" type="button" data-sel="${act}">${icon(iconName, { size: 16 })}<span>${label}</span></button>`;
  return [b("recall", "home", "Recall to HQ"), b("work", "briefcase", "Send to work"), b("pause", "pause", "Pause"), b("resume", "play", "Resume"),
    b("stop", "stop", "Stop operation"), b("mine", "ore", "Mine"), b("colony", "planet", "PI colony"), b("explore", "link", "Explore"), b("combat", "target", "Combat patrol"), b("upgrade", "upgrade", "Upgrade ship")].join("");
}

// ------------------------------------------------------------------ logo

let logoDraft = null;

function logoHtml(c) {
  const has = hasCorporationLogo(c.corporationID);
  const current = has
    ? `<div class="logo-preview">${corpLogo(c.corporationID, 128, "corp-logo xl")}<span class="muted">Current logo</span></div>`
    : `<div class="logo-preview"><span class="corp-logo xl ph">${esc((c.ticker || "?").slice(0, 3))}</span><span class="muted">No logo yet. The game shows the corporation's emblem.</span></div>`;
  const draft = logoDraft && logoDraft.corporationID === c.corporationID
    ? `<div class="logo-preview"><img class="corp-logo xl" src="${esc(logoDraft.preview)}" alt=""><span class="muted">New logo, not saved</span></div>`
    : "";
  const note = corporationLogos.inGame
    ? "Players see a new logo in game the next time they log in."
    : "Players only see it in game once the corporation-logo add-on (evejs-corporation-logos) is installed on the server. The dashboard shows it either way.";
  return `<div class="panel-head"><div><h2>${icon("image")}Logo</h2><p>A picture for this corporation, shown here and in game in place of its emblem</p></div>
    <span class="pill ${corporationLogos.inGame ? "good" : ""}">${icon(corporationLogos.inGame ? "check" : "info", { size: 16 })}${corporationLogos.inGame ? "In-game add-on installed" : "Dashboard only"}</span></div>
  <div class="panel-body">
    <div class="logo-row">${current}${draft}</div>
    <div class="actions">
      <label class="btn">${icon("image")}<span>Choose image…</span><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-logo="file" hidden></label>
      ${draft ? `<button class="btn primary" type="button" data-logo="save">${icon("check")}<span>Save logo</span></button><button class="btn" type="button" data-logo="discard">${icon("close")}<span>Discard</span></button>` : ""}
      ${has && !draft ? `<button class="btn danger" type="button" data-logo="remove">${icon("trash")}<span>Remove logo</span></button>` : ""}
    </div>
    <p class="muted small mt-12">PNG, JPEG, WebP or GIF. A square picture of at least 256 × 256 looks best; other shapes are centred on a transparent background. ${esc(note)}</p>
    <p class="small mt-8"><a href="https://github.com/ubermidas/evejs-corporation-logos" target="_blank" rel="noopener noreferrer" class="link-strong">${icon("external", { size: 14 })} About the corporation-logo add-on</a></p>
  </div>`;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The file could not be read."));
    reader.onload = () => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("This file is not an image the browser can open."));
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// Square PNGs at every logo size, largest first, each scaled from the one
// above it so small sizes stay sharp.
function logoSizes(image) {
  const sizes = [...(corporationLogos.sizes.length ? corporationLogos.sizes : [32, 64, 128, 256, 512, 1024])].sort((a, b) => b - a);
  const images = {};
  let source = image;
  let sourceWidth = image.naturalWidth || image.width;
  let sourceHeight = image.naturalHeight || image.height;
  let preview = "";
  for (const size of sizes) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    const scale = Math.min(size / sourceWidth, size / sourceHeight);
    const width = Math.round(sourceWidth * scale);
    const height = Math.round(sourceHeight * scale);
    context.drawImage(source, Math.round((size - width) / 2), Math.round((size - height) / 2), width, height);
    const url = canvas.toDataURL("image/png");
    images[String(size)] = url.slice(url.indexOf(",") + 1);
    if (size === 256) preview = url;
    source = canvas;
    sourceWidth = size;
    sourceHeight = size;
  }
  const largest = images[String(sizes[0])] || "";
  if (largest.length * 0.75 > 2 * 1024 * 1024) throw new Error("This picture is too detailed: its 1024 × 1024 PNG is over 2 MB. Try a simpler image.");
  return { images, preview };
}

async function refreshLogos() {
  try {
    setCorporationLogos(await getJSON("/api/corporation-logos"));
  } catch {
    // An older server without logo support: keep what we have.
  }
}

function drawLogo() {
  if (detail && $("corp-logo")) $("corp-logo").innerHTML = logoHtml(detail.corporation);
}

function bindLogo() {
  $("corp-logo").addEventListener("change", async (event) => {
    if (event.target.dataset.logo !== "file") return;
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error("Choose an image smaller than 20 MB.");
      const { images, preview } = logoSizes(await loadImage(file));
      logoDraft = { corporationID: detail.corporation.corporationID, images, preview };
    } catch (error) {
      toast(error.message, "bad");
    }
    drawLogo();
  });
  $("corp-logo").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-logo]");
    if (!button) return;
    const c = detail.corporation;
    const action = button.dataset.logo;
    if (action === "discard") {
      logoDraft = null;
      return void drawLogo();
    }
    try {
      let result;
      if (action === "save" && logoDraft) {
        button.disabled = true;
        result = await postJSON("/api/corporation-logo", { corporationID: c.corporationID, images: logoDraft.images });
        logoDraft = null;
      } else if (action === "remove") {
        if (!(await confirmDialog("Remove logo", `Remove the logo of ${c.corporationName}? The game shows its emblem again after players next log in.`, "Remove logo"))) return;
        result = await postJSON("/api/corporation-logo", { corporationID: c.corporationID, remove: true });
      } else {
        return;
      }
      toast(result.message, "good");
    } catch (error) {
      toast(error.message, "bad");
    }
    await refreshLogos();
    await drawDetail(false);
  });
}

function logHtml() {
  const log = detail.log || [];
  return `<div class="panel-head"><div><h2>${icon("list")}Command log</h2><p>Orders from the dashboard and chat, newest first</p></div></div>
  ${log.length ? `<ul class="log">${log.map((row) => `<li><div class="log-meta">${when(row.at)} · ${esc(row.source)} · <strong>${esc(row.action)}</strong>${row.success === false ? ' <span class="state bad">Refused</span>' : ""}</div><div>${esc(row.message)}</div></li>`).join("")}</ul>` : emptyState("list", "No orders yet", "Orders from this page and from chat appear here.")}`;
}

function drawTabs() {
  if (!$("corp-tabs") || !detail) return;
  const c = detail.corporation;
  const tabs = [["overview", "Overview", "corporations", ""], ["pilots", "Pilots", "users", num(c.botCount)], ["skins", "Ship SKINs", "ship", detail.skins ? num(detail.skins.hulls.filter((hull) => hull.selected).length) : ""], ["logo", "Logo", "image", ""], ["log", "Command log", "list", num((detail.log || []).length)]];
  $("corp-tabs").innerHTML = tabs.map(([id, label, iconName, count]) => `<button type="button" data-tab="${id}" class="${id === detailTab ? "active" : ""}" aria-pressed="${id === detailTab}">${icon(iconName, { size: 18 })}${label}${count ? `<span class="tab-count">${count}</span>` : ""}</button>`).join("");
}

const drawDetail = coalesce(async (reloadRoster) => {
  const id = Number(ctxRef.param);
  const [summary, data] = await Promise.all([ctxRef.loadSummary(false), getJSON(`/api/corporation?corporationID=${id}`), reloadRoster ? loadRoster(roster) : null]);
  if (!$("corp-roster") || Number(ctxRef.param) !== id) return;
  detail = data;
  const c = data.corporation;
  if (!priorityDirty) priorityDraft = (c.priorityIDs || []).map(String);
  ctxRef.setCrumbs([{ label: "Corporations", href: "#corporations" }, { label: c.corporationName }]);
  remember({ href: `#corporations/${c.corporationID}`, label: `${c.corporationName} [${c.ticker}]`, kind: "corporation" });
  const working = Number((c.stateCounts || {}).working) || 0;
  $("corp-head").innerHTML = `<div class="corp-header">
      ${corpLogo(c.corporationID, 96, "corp-logo xl corp-avatar") || `<span class="corp-logo xl ph corp-avatar">${esc((c.ticker || "?").slice(0, 3))}</span>`}
      <div class="corp-header-text">
        <h1>${esc(c.corporationName)} <span class="ticker">${esc(c.ticker)}</span>${c.held ? `<span class="pill warn">${icon("home", { size: 15 })}Recalled to HQ</span>` : c.recalledPilots ? `<span class="pill warn">${icon("home", { size: 15 })}${num(c.recalledPilots)} pilot(s) recalled</span>` : ""}</h1>
        <div class="handle">${esc(c.allianceName || "No alliance")}</div>
        <div class="profile-line">
          <span>${icon("briefcase")}${esc((c.specialties || []).join(", ") || "No specialty")}</span>
          ${c.topActivity ? `<span>${icon("activity")}Top job: ${esc(c.topActivity.label)} (${num(c.topActivity.count)})</span>` : ""}
        </div>
      </div>
      <div class="corp-metrics"><div><b>${num(c.botCount)}</b><span>Pilots</span></div><div><b>${num(working)}</b><span>Working</span></div><div><b>${num(c.memberCount)}</b><span>of ${c.memberLimit ? num(c.memberLimit) : "∞"} members</span></div></div>
    </div>`;
  drawTabs();
  $("corp-status").innerHTML = `<div class="panel-head"><div><h2>${icon("layers")}What its pilots are doing</h2><p>Click a state to filter the pilot list</p></div>${c.topActivity ? `<span class="muted">Top job: <strong>${esc(c.topActivity.label)}</strong> (${num(c.topActivity.count)})</span>` : ""}</div><div class="panel-body">${stateBar(statesFor(c.stateCounts), { selected: [...roster.states] })}</div>`;
  $("corp-orders").innerHTML = ordersHtml();
  if (!$("corp-logo").contains(document.activeElement)) $("corp-logo").innerHTML = logoHtml(c);
  replaceKeepingFocus($("corp-hq"), hqHtml());
  $("corp-prio").innerHTML = prioritiesHtml(summary.corporationPriorityOptions || []);
  replaceKeepingFocus($("corp-ships"), shipsHtml());
  replaceKeepingFocus($("corp-voice"), voiceHtml());
  if ($("corp-standing")) replaceKeepingFocus($("corp-standing"), standingHtml());
  if ($("corp-skins") && !$("corp-skins").contains(document.activeElement)) $("corp-skins").innerHTML = skinsHtml();
  if ($("corp-hiring") && !$("corp-hiring").contains(document.activeElement)) $("corp-hiring").innerHTML = hiringHtml();
  replaceKeepingFocus($("corp-roster"), rosterHtml(roster, { specialties: [...new Set([...(summary.roster?.specialties || []), ...(c.specialties || [])])].sort(), selectionActions: selectionActions() }));
  $("corp-log").innerHTML = logHtml();
});

async function runCorp(action, args, confirmText) {
  if (confirmText && !(await confirmDialog("Confirm order", confirmText, "Send order"))) return;
  try {
    const result = await corpCommand(detail.corporation.corporationID, action, args);
    toast(result.message, result.success === false ? "bad" : "good");
  } catch (error) {
    toast(error.message, "bad");
  }
  ctxRef.store.summaryAt = 0;
  await drawDetail(true);
}

async function runSelection(action) {
  const ids = [...roster.selected];
  if (!ids.length) return;
  const c = detail.corporation;
  if (action === "recall" || action === "work") {
    const args = { characterIDs: ids };
    let modeLabel = "";
    if (action === "work") {
      const mode = $("corp-orders").querySelector('[data-corp-arg="mode"]');
      args.mode = mode ? mode.value : "auto";
      args.trips = Number(($("corp-orders").querySelector('[data-corp-arg="trips"]') || {}).value) || 1;
      modeLabel = mode ? ` (${mode.selectedOptions[0].textContent})` : "";
    }
    return runCorp(action, args, action === "recall"
      ? `Recall ${num(ids.length)} selected pilot(s) of ${c.corporationName} to the HQ? They stop their work, dock there and stay paused until sent to work or resumed.`
      : `Send ${num(ids.length)} selected pilot(s) of ${c.corporationName} to work${modeLabel}? The mode and trips are taken from the Orders panel on the Overview tab.`);
  }
  const args = {};
  const labels = { pause: "Pause", resume: "Resume", stop: "Stop the current operation of", mine: "Start mining for", colony: "Start PI colony setup for", explore: "Start exploration trips for", combat: "Start a combat patrol for", upgrade: "Start a ship upgrade for" };
  if (ids.length > 5 && !(await confirmDialog("Confirm order", `${labels[action] || action} ${num(ids.length)} pilots?`, "Send order"))) return;
  const result = await botCommand(ids, action, args);
  toast(result.message, result.ok ? "good" : "bad");
  ctxRef.store.summaryAt = 0;
  await drawDetail(true);
}

async function renderDetail(fresh) {
  if (fresh || !$("corp-roster")) {
    const id = Number(ctxRef.param);
    if (!roster || Number(roster.corporationID) !== id) {
      roster = createRoster({ corporationID: id, selectable: true });
      priorityDraft = null;
      priorityDirty = false;
      hqDraft = "";
    }
    $("view").innerHTML = `<div id="corp-head">${skeleton(1)}</div>
      <nav class="tabs" id="corp-tabs" aria-label="Corporation sections"></nav>
      <div class="corp-tabs" id="corp-sections" data-active="${esc(detailTab)}">
        <div class="tab-overview"><div id="corp-status" class="panel"></div>
          <div class="grid-2 top"><div id="corp-orders" class="panel"></div><div id="corp-hq" class="panel"></div></div>
          <div class="grid-2 top"><div id="corp-standing" class="panel"></div><div id="corp-prio" class="panel"></div></div>
          <div class="grid-2 top"><div id="corp-ships" class="panel"></div><div id="corp-voice" class="panel"></div></div>
          <div id="corp-hiring" class="panel"></div></div>
        <div class="tab-skins"><div id="corp-skins" class="panel"></div></div>
        <div class="tab-pilots"><div id="corp-roster" class="panel"></div></div>
        <div class="tab-logo"><div id="corp-logo" class="panel"></div></div>
        <div class="tab-log"><div id="corp-log" class="panel"></div></div>
      </div>`;
    $("corp-tabs").addEventListener("click", (event) => {
      const tab = event.target.closest("[data-tab]");
      if (!tab) return;
      detailTab = tab.dataset.tab;
      $("corp-sections").dataset.active = detailTab;
      drawTabs();
    });
    bindRoster($("corp-roster"), roster, (reload) => drawDetail(reload));
    if (logoDraft && logoDraft.corporationID !== id) logoDraft = null;
    bindLogo();
    $("corp-roster").addEventListener("click", (event) => {
      const button = event.target.closest("[data-sel]");
      if (button) void runSelection(button.dataset.sel);
    });
    $("corp-status").addEventListener("click", (event) => {
      const button = event.target.closest("[data-state]");
      if (!button) return;
      const state = button.dataset.state;
      if (roster.states.size === 1 && roster.states.has(state)) roster.states.clear();
      else { roster.states.clear(); roster.states.add(state); }
      roster.page = 0;
      void drawDetail(true);
    });
    $("corp-orders").addEventListener("click", (event) => {
      const button = event.target.closest("[data-corp-act]");
      if (!button) return;
      const action = button.dataset.corpAct;
      const c = detail.corporation;
      const arg = (name) => $("corp-orders").querySelector(`[data-corp-arg="${name}"]`);
      const hq = detail.headquarters && !detail.headquarters.error ? detail.headquarters.name || "the HQ" : "the HQ";
      if (action === "recall") return void runCorp("recall", {}, `Recall all ${num(c.botCount)} ${c.corporationName} pilots to ${hq}? They stop their work, fly there, dock and stay paused until you send them to work.`);
      if (action === "work") {
        const mode = arg("mode").value;
        return void runCorp("work", { mode, trips: Number(arg("trips").value) || 1 }, `Send all ${num(c.botCount)} ${c.corporationName} pilots to work (${arg("mode").selectedOptions[0].textContent})? This releases any recall hold.`);
      }
      if (action === "pause") return void runCorp("pause", {}, `Pause all ${num(c.botCount)} ${c.corporationName} pilots? Their operations wait where they are and the director gives them no new work until you resume them.`);
      if (action === "resume") return void runCorp("resume", {}, `Resume all ${num(c.botCount)} ${c.corporationName} pilots? This also lifts any recall hold, so the director can give them work again.`);
      if (action === "cancel") return void runCorp("cancel", {}, "Cancel this corporation's recall or work order? Pilots keep their current pause state.");
    });
    $("corp-hq").addEventListener("click", (event) => {
      const button = event.target.closest("[data-hq]");
      if (!button || button.tagName !== "BUTTON") return;
      if (button.dataset.hq === "clear") return void runCorp("hq-clear", {}, null);
      const picked = $("corp-hq").querySelector('[data-hq="pick"]');
      const typed = $("corp-hq").querySelector('[data-hq="id"]');
      const target = Number(typed.value) || Number(picked && picked.value) || 0;
      if (!target) return toast("Choose a structure or type a station or structure ID.", "bad");
      hqDraft = "";
      void runCorp("hq-set", { target }, null);
    });
    $("corp-orders").addEventListener("change", (event) => {
      if (event.target.dataset.corpArg === "mode") workMode = event.target.value;
      if (event.target.dataset.corpArg === "trips") workTrips = Math.max(1, Math.min(20, Number(event.target.value) || 1));
    });
    $("corp-ships").addEventListener("click", (event) => {
      const button = event.target.closest("[data-ships]");
      if (!button || button.tagName !== "BUTTON") return;
      if (button.dataset.ships === "clear") return void runCorp("ships-clear", { job: button.dataset.job }, null);
      const styles = shipsDraft.split(/[\s,]+/).filter(Boolean);
      if (!styles.length) return toast("Name at least one ship style, e.g. concord.", "bad");
      shipsDraft = "";
      void runCorp("ships-set", { job: shipsJob, styles }, null);
    });
    $("corp-ships").addEventListener("input", (event) => {
      if (event.target.dataset.ships === "styles") shipsDraft = event.target.value;
    });
    $("corp-ships").addEventListener("change", (event) => {
      if (event.target.dataset.ships === "job") shipsJob = event.target.value;
    });
    $("corp-voice").addEventListener("input", (event) => {
      if (event.target.dataset.voice === "text") voiceDraft = event.target.value;
    });
    $("corp-voice").addEventListener("click", (event) => {
      const button = event.target.closest("[data-voice]");
      if (!button || button.tagName !== "BUTTON") return;
      const kind = button.dataset.voice;
      if (kind === "set") {
        const text = String(voiceDraft === null ? (detail.voice && detail.voice.voice) || "" : voiceDraft).trim();
        if (!text) return toast("Write the guide first.", "bad");
        voiceDraft = null;
        return void runCorp("voice-set", { text }, null);
      }
      if (kind === "roll") { voiceDraft = null; return void runCorp("voice-roll", { roll: Date.now() }, detail.voice && detail.voice.voice ? "Replace this corporation's guide with a new one rolled from its name?" : null); }
      if (kind === "reroll-all") { voiceDraft = null; return void runCorp("voices-reroll", { roll: Date.now() }, "Clear the guide of EVERY bot corporation and roll each a new one from its name? Guides you wrote by hand for bot corporations are replaced. Player corporations are left alone."); }
      if (kind === "fill") return void runCorp("voices-fill", {}, "Roll a guide from the name for every bot corporation that has none? Player corporations are left alone.");
      if (kind === "clear") { voiceDraft = null; return void runCorp("voice-clear", {}, "Clear this corporation's brain guide? Its pilots go back to the brain's own judgement."); }
      if (kind === "forget") return void runCorp("voice-forget", {}, "Forget everything the brain learned for this corporation? It starts learning again from new fights and sightings.");
    });
    $("corp-standing").addEventListener("change", (event) => {
      const index = event.target.dataset.standing;
      if (!/^[0-2]$/.test(String(index || ""))) return;
      const current = standingDraft || (detail.standing ? detail.standing.orders.map((order) => order.id || order.text) : []);
      standingDraft = [0, 1, 2].map((i) => (String(i) === index ? event.target.value : current[i] || ""));
    });
    $("corp-standing").addEventListener("click", (event) => {
      const button = event.target.closest("[data-standing]");
      if (!button || button.tagName !== "BUTTON") return;
      if (button.dataset.standing === "save") {
        const orders = (standingDraft || (detail.standing ? detail.standing.orders.map((order) => order.id || order.text) : [])).filter(Boolean);
        standingDraft = null;
        return void runCorp("orders-set", { orders: [...new Set(orders)] }, null);
      }
      if (button.dataset.standing === "clear") { standingDraft = null; return void runCorp("orders-clear", {}, "Clear this corporation's standing orders? The brain may set new ones at its next review."); }
    });
    $("corp-hiring").addEventListener("input", (event) => {
      if (event.target.dataset.hire !== "quantity") return;
      hireDraft = event.target.value;
      const info = detail.hiring || {};
      const wanted = Math.max(0, Math.trunc(Number(hireDraft) || 0));
      const total = $("corp-hiring").querySelector("[data-hire-total]");
      if (total) total.textContent = `${wanted ? `${num(wanted)} pilots would cost ${num(wanted * Number(info.each || 0))} ISK. ` : ""}Room under the member limit: ${num(info.room)}. At most ${num(info.perNight)} join a night; the rest carry over.`;
    });
    $("corp-hiring").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-hire]");
      if (!button) return;
      if (button.dataset.hire === "cancel") return void runCorp("hire-cancel", {}, "Cancel this corporation's queued hire order?");
      const quantity = Math.trunc(Number(hireDraft) || 0);
      if (quantity < 1) return toast("Enter how many pilots to hire.", "bad");
      const each = Number((detail.hiring || {}).each) || 0;
      hireDraft = "";
      document.activeElement && document.activeElement.blur();
      return void runCorp("hire", { quantity }, `Order ${num(quantity)} new pilots for about ${num(quantity * each)} ISK from the corporation wallet? They join in the next nightly seeding.`);
    });
    $("corp-skins").addEventListener("change", (event) => {
      const target = event.target;
      if (target.dataset.skin) { target.blur(); return void runCorp("skins-set", { typeID: Number(target.dataset.skin), skinID: Number(target.value) || 0 }, null); }
      if ("skinEmblems" in target.dataset) { target.blur(); return void runCorp("skins-emblems", { on: target.checked }, null); }
    });
    $("corp-hq").addEventListener("input", (event) => {
      if (event.target.dataset.hq === "id") hqDraft = event.target.value;
    });
    $("corp-hq").addEventListener("change", (event) => {
      if ("newsBulletins" in event.target.dataset) { event.target.blur(); return void runCorp("news-bulletins", { on: event.target.checked }, null); }
      if (event.target.dataset.deposit !== "mode" || !event.target.value) return;
      const division = Number($("corp-hq").querySelector('[data-deposit="division"]').value) || 1;
      void runCorp("deposit", { deposit: event.target.value, division }, null);
    });
    $("corp-prio").addEventListener("click", async (event) => {
      const button = event.target.closest("[data-prio]");
      if (!button || button.tagName !== "BUTTON") return;
      const index = Number(button.dataset.index);
      const kind = button.dataset.prio;
      if (kind === "up" && index > 0) [priorityDraft[index - 1], priorityDraft[index]] = [priorityDraft[index], priorityDraft[index - 1]];
      if (kind === "down" && index < priorityDraft.length - 1) [priorityDraft[index + 1], priorityDraft[index]] = [priorityDraft[index], priorityDraft[index + 1]];
      if (kind === "remove") priorityDraft.splice(index, 1);
      if (["up", "down", "remove"].includes(kind)) priorityDirty = true;
      if (kind === "save") {
        try {
          const data = await postJSON("/api/corporation-priorities", { corporationID: detail.corporation.corporationID, priorityIDs: priorityDraft });
          if (data.success !== true) throw new Error(data.message || "Not saved.");
          toast("Priorities saved.", "good");
          priorityDirty = false;
          ctxRef.store.summaryAt = 0;
          return void drawDetail(false);
        } catch (error) { return toast(error.message, "bad"); }
      }
      const summary = await ctxRef.loadSummary(false);
      $("corp-prio").innerHTML = prioritiesHtml(summary.corporationPriorityOptions || []);
    });
    $("corp-prio").addEventListener("change", async (event) => {
      if (event.target.dataset.prio !== "add" || !event.target.value) return;
      priorityDraft.push(event.target.value);
      priorityDirty = true;
      const summary = await ctxRef.loadSummary(false);
      $("corp-prio").innerHTML = prioritiesHtml(summary.corporationPriorityOptions || []);
    });
  }
  await drawDetail(true);
}

export async function render(ctx) {
  ctxRef = ctx;
  if (ctx.param) return renderDetail(ctx.fresh);
  return renderList(ctx.fresh);
}
