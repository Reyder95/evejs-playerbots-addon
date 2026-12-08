// Industry: one corporation's production at a glance, and its build queue.
// Pick a corporation; see what it is building (targets, jobs by state, what
// it still needs mined, gathered or bought, what it sold) and queue items to
// build. Queued items come before anything else: bots build the whole tree,
// miners and PI pilots deliver raw materials, the rest is bought with corp
// funds, and the finished items stay in the corporation hangar (Industry).

import { getJSON, corpCommand } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, stat, verdict, devBlock, devToggle, toast, confirmDialog, when } from "./ui.js";
import { prefs, setPref } from "./prefs.js";

const panel = (iconName, title, text, body, id = "") =>
  `<div class="panel"${id ? ` id="${id}"` : ""}><div class="panel-head"><div><h2>${icon(iconName)}${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ""}</div></div><div class="panel-body">${body}</div></div>`;
const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const STATUS = { queued: "waiting for a builder", claimed: "being prepared", running: "in the factory", done: "done", bought: "bought instead", building: "building", waiting: "waiting on purchases" };

let selected = 0;
let ctxRef = null;
let catalog = null; // { categories: [{ id, name, groups: [{ id, name, items: [{ typeID, name }] }] }] }
const pick = { category: 0, group: 0, typeID: 0 };

// Names for categories the server labels only by number.
const CATEGORY_NAMES = { 2: "Containers", 3: "Stations", 5: "Accessories", 9: "Blueprints", 25: "Asteroids", 30: "Apparel", 34: "Ancient relics", 66: "Structure modules" };

async function loadCatalog() {
  if (catalog && catalog.categories && catalog.categories.length) return catalog;
  try { catalog = await getJSON("/api/industry-catalog"); } catch (_) { catalog = { categories: [] }; }
  for (const category of (catalog && catalog.categories) || []) {
    if (/^Category \d+$/.test(String(category.name)) && CATEGORY_NAMES[category.id]) category.name = CATEGORY_NAMES[category.id];
  }
  if (catalog && catalog.categories) catalog.categories.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return catalog;
}

// Fits: ship class > hull > fit. The first class lists the fits on this
// corporation's ladders (flown rungs first); the rest is every hull with a
// community fit.
const fitPick = { group: "", hull: 0, key: "" };
let corpFitList = [];
function fitGroups() {
  const groups = [];
  if (corpFitList.length) {
    const hulls = new Map();
    for (const fit of corpFitList) {
      if (!hulls.has(fit.hullName)) hulls.set(fit.hullName, { typeID: fit.hullName, name: fit.hullName, fits: [] });
      hulls.get(fit.hullName).fits.push({ key: fit.key, name: `${fit.name} (${fit.role})` });
    }
    groups.push({ name: "This corporation's ladders", hulls: [...hulls.values()] });
  }
  return [...groups, ...((catalog && catalog.fits) || [])];
}
function fitPickerHtml() {
  const groups = fitGroups();
  const group = groups.find((entry) => entry.name === fitPick.group) || null;
  const hull = group ? group.hulls.find((entry) => String(entry.typeID) === String(fitPick.hull)) || null : null;
  const option = (value, label, current) => `<option value="${esc(value)}"${String(value) === String(current) ? " selected" : ""}>${esc(label)}</option>`;
  return `<select class="field" data-fit="group" aria-label="Ship class"><option value="">Ship class…</option>${groups.map((entry) => option(entry.name, entry.name, fitPick.group)).join("")}</select>
    <select class="field" data-fit="hull" aria-label="Ship"${group ? "" : " disabled"}><option value="0">Ship…</option>${group ? group.hulls.map((entry) => option(entry.typeID, entry.name, fitPick.hull)).join("") : ""}</select>
    <select class="field" data-fit="key" aria-label="Fit"${hull ? "" : " disabled"}><option value="">Fit…</option>${hull ? hull.fits.map((entry) => option(entry.key, entry.name, fitPick.key)).join("") : ""}</select>`;
}

function pickerHtml() {
  const categories = (catalog && catalog.categories) || [];
  const category = categories.find((entry) => entry.id === pick.category) || null;
  const group = category ? category.groups.find((entry) => entry.id === pick.group) || null : null;
  const option = (value, label, current) => `<option value="${value}"${value === current ? " selected" : ""}>${esc(label)}</option>`;
  return `<select class="field" data-pick="category" aria-label="Category"><option value="0">Category…</option>${categories.map((entry) => option(entry.id, entry.name, pick.category)).join("")}</select>
    <select class="field" data-pick="group" aria-label="Group"${category ? "" : " disabled"}><option value="0">Group…</option>${category ? category.groups.map((entry) => option(entry.id, entry.name, pick.group)).join("") : ""}</select>
    <select class="field" data-pick="item" aria-label="Item"${group ? "" : " disabled"}><option value="0">Item…</option>${group ? group.items.map((entry) => option(entry.typeID, entry.name, pick.typeID)).join("") : ""}</select>`;
}

function corporations(store) {
  const list = ((store.summary && store.summary.corporations) || []).filter((corp) => corp.botCount > 0);
  return list.sort((a, b) => String(a.corporationName || "").localeCompare(String(b.corporationName || "")));
}

function queueHtml(industry) {
  const queue = industry.queue || [];
  const rows = queue.map((entry, index) => `<tr>
      <td>${index + 1}</td><td>${esc(entry.name)}${entry.fit ? ` <span class="muted small">(${esc(entry.fit)})</span>` : ""}${entry.setBy === "brain" ? ` <span class="muted small" title="${esc(entry.why || "")}">· the brain</span>` : ""}</td><td>${num(entry.quantity)}</td>
      <td>${num(entry.built || 0)}${entry.baseline ? ` <span class="muted small">(+${num(entry.baseline)} held before)</span>` : ""}</td><td>${esc(STATUS[entry.status] || entry.status)}</td>
      <td class="actions">
        <button class="btn ghost small" type="button" data-queue="up" data-id="${entry.id}" ${index === 0 ? "disabled" : ""} title="Earlier">↑</button>
        <button class="btn ghost small" type="button" data-queue="down" data-id="${entry.id}" ${index === queue.length - 1 ? "disabled" : ""} title="Later">↓</button>
        <button class="btn ghost small" type="button" data-queue="remove" data-id="${entry.id}">${icon("trash")}<span>Remove</span></button>
      </td></tr>`);
  corpFitList = industry.fits || [];
  return `<form class="subform" id="industry-add">
      <span id="industry-picker">${pickerHtml()}</span>
      <input class="field" name="quantity" type="number" min="1" max="100000" value="1" required style="max-width:8rem" aria-label="Quantity">
      <button class="btn primary" type="submit">${icon("plus")}<span>Add to queue</span></button>
    </form>
    <form class="subform" id="industry-fit">
      <span id="industry-fit-picker">${fitPickerHtml()}</span>
      <input class="field" name="quantity" type="number" min="1" max="50" value="1" required style="max-width:6rem" aria-label="Copies">
      <button class="btn ghost" type="submit">${icon("ship")}<span>Queue whole fit</span></button>
    </form>
    <div class="subform">
      ${queue.some((entry) => entry.status === "done") ? `<button class="btn ghost" type="button" data-queue="clear-done">Clear finished</button>` : ""}
      ${queue.length ? `<button class="btn ghost" type="button" data-queue="clear">Clear queue</button>` : ""}
    </div>
    ${queue.length ? table(["#", "Item", "Wanted", "Built", "State", ""], rows)
      : `<p class="muted mt-4">Nothing queued. The corporation builds for its own pilots' ships and for profit until you add something.</p>`}
    <p class="muted small mt-4">At most ${num(industry.maxQueue || 20)} open items. Queued items come first, top to bottom; finished items stay in the corporation hangar at headquarters (Industry) and are never sold. What the hangar already held when you queued an item is not counted: the queue builds new ones.</p>`;
}

function verdictFor(industry, corp) {
  if (!industry || !industry.enabled) return verdict("idle", "Industry chains are off", "EVEJS_PLAYER_BOTS_INDUSTRY_CHAINS=0 on this server.");
  if (!industry.botRun && !industry.botMembers) return verdict("idle", "A player corporation without bot members", "Its queue is a list only: no bots are in it to build.");
  if (!industry.botRun && !(industry.queue || []).some((entry) => entry.status !== "done")) return verdict("idle", "A player corporation", `Its ${num(industry.botMembers)} bot member(s) build what you queue here, with its wallet and hangars.`);
  if (!industry.plannedAt) return verdict("warn", "No plan yet", industry.problem || "The plan is being worked out; this page shows it within a minute.");
  const running = (industry.counts.running || 0) + (industry.counts.claimed || 0);
  const queued = industry.counts.queued || 0;
  const open = (industry.queue || []).filter((entry) => entry.status !== "done").length;
  if (running) return verdict("good", `${num(running)} job(s) under way`, `${num(industry.builders)} builder(s) active, ${num(queued)} job(s) waiting${open ? `, ${num(open)} queued item(s)` : ""}.`);
  if (queued) return verdict("warn", `${num(queued)} job(s) waiting for builders`, "Industry pilots pick them up between jobs; others help when the backlog grows.");
  return verdict("idle", "Nothing to build right now", `${corp ? corp.corporationName : "The corporation"} has what it needs. Queue something to build.`);
}

async function draw(fresh = false) {
  const store = ctxRef.store;
  // Opened straight from a link, the page can draw before the summary has
  // loaded: wait for it, or the corporation list is empty.
  if (!store.summary && typeof ctxRef.loadSummary === "function") {
    try { await ctxRef.loadSummary(); } catch (_) { /* shown as no corporations */ }
  }
  const list = corporations(store);
  if (!selected || !list.some((corp) => corp.corporationID === selected)) selected = Number(prefs().industryCorp) || (list[0] && list[0].corporationID) || 0;
  if (!list.some((corp) => corp.corporationID === selected) && list[0]) selected = list[0].corporationID;
  const corp = list.find((entry) => entry.corporationID === selected) || null;
  const picker = `<select class="field" id="industry-corp" aria-label="Corporation">${list.map((entry) =>
    `<option value="${entry.corporationID}"${entry.corporationID === selected ? " selected" : ""}>${esc(entry.corporationName || entry.corporationID)} (${num(entry.botCount)})</option>`).join("")}</select>`;
  const head = pageHead("briefcase", "Industry", "What a corporation is building, what it still needs, and its build queue.",
    `<span class="head-actions">${picker}${devToggle(prefs().developer)}</span>`);
  if (!corp) {
    $("view").innerHTML = `${head}${emptyState("briefcase", "No corporations yet", "Corporations appear once bots join them.")}`;
    return;
  }
  const [detail] = await Promise.all([getJSON(`/api/corporation?corporationID=${selected}`), loadCatalog()]);
  const industry = detail.industry || { enabled: false, queue: [], jobs: [], counts: {}, targets: [], raw: [], buy: [], history: [], sold: [] };
  const jobRows = (industry.jobs || []).filter((job) => job.status !== "done" || prefs().developer).slice(0, 80).map((job) =>
    `<tr><td>${esc(job.name)}</td><td>${esc(job.activity)}</td><td>${num(job.runs)}</td><td>${num(job.units)}</td><td>${esc(STATUS[job.status] || job.status)}</td><td>${esc(job.targetName)}${job.reason ? ` <span class="muted small">(${esc(job.reason)})</span>` : ""}</td></tr>`);
  const needs = (rows) => rows.length ? table(["Item", "Quantity"], rows.map((row) => `<tr><td>${esc(row.name)}</td><td>${num(row.quantity)}</td></tr>`)) : `<p class="muted">Nothing.</p>`;
  $("view").innerHTML = `${head}
    ${verdictFor(industry, corp)}
    <div class="stats">
      ${stat("Targets", num((industry.targets || []).length), industry.plannedAt ? `planned ${when(industry.plannedAt)}` : "no plan yet", "", "target")}
      ${stat("Under way", num((industry.counts.running || 0) + (industry.counts.claimed || 0)), `${num(industry.counts.queued || 0)} waiting`, "", "briefcase")}
      ${stat("Builders", num(industry.builders || 0), "active in the last 10 minutes", "", "users")}
      ${stat("Queue", num((industry.queue || []).filter((entry) => entry.status !== "done").length), `${num((industry.queue || []).filter((entry) => entry.status === "done").length)} finished`, "", "cargo")}
    </div>
    ${panel("cargo", "Build queue", industry.botRun ? "Items this corporation builds before anything else. The brain adds what the corporation needs, or profitable products when it needs nothing, once an hour." : "Items this player corporation's bot members build, with its wallet and hangars.", queueHtml(industry), "industry-queue")}
    ${industry.botRun ? `<div class="grid-2 top">
      ${panel("users", "Needed", "Ships and modules on its pilots' ladders, still to build.", (industry.needs || []).length ? table(["Item", "Units"], industry.needs.map((row) => `<tr><td>${esc(row.name)}</td><td>${num(row.units)}</td></tr>`)) : `<p class="muted">Nothing needed.</p>`)}
      ${panel("target", "Profitable products", "The brain picks from these when nothing is needed.", (industry.shortlist || []).length ? table(["Item", "Margin", "Unit cost"], industry.shortlist.map((row) => `<tr><td>${esc(row.name)}</td><td>${Math.round((row.margin || 0) * 100)}%</td><td>${num(row.unitCost)}</td></tr>`)) : `<p class="muted">Not priced yet.</p>`)}
    </div>` : ""}
    ${panel("target", "Targets", "What the current plan builds and why: queue, doctrine (members' ships) or profit.",
      (industry.targets || []).length ? table(["Item", "Units", "Why", "Jobs"], industry.targets.map((target) =>
        `<tr><td>${esc(target.name)}</td><td>${num(target.units)}</td><td>${esc(target.reason)}</td><td>${num(target.jobs || 0)}</td></tr>`)) : `<p class="muted">No targets.</p>`)}
    ${panel("briefcase", "Jobs", "Deepest first: reactions and components, invention, then the product.",
      jobRows.length ? table(["Product", "Activity", "Runs", "Units", "State", "For"], jobRows) : `<p class="muted">No open jobs.</p>`)}
    <div class="grid-2 top">
      ${panel("ore", "Raw materials needed", "Miners and PI pilots deliver these to headquarters; builders buy any shortfall.", needs(industry.raw || []))}
      ${panel("cargo", "Bought instead", "What the corporation cannot build here; builders buy it with corp funds.", needs(industry.buy || []))}
    </div>
    <div class="grid-2 top">
      ${panel("history", "Plan log", "", (industry.history || []).length ? `<ul>${industry.history.map((row) => `<li><span class="muted small">${when(row.at)}</span> ${esc(row.message)}</li>`).join("")}</ul>` : `<p class="muted">Nothing yet.</p>`)}
      ${panel("list", "Sold", "Doctrine and profit items listed at headquarters.", (industry.sold || []).length ? table(["Item", "Quantity", "Price"], industry.sold.map((row) =>
        `<tr><td>${esc(row.name)}</td><td>${num(row.quantity)}</td><td>${num(Math.round(row.price))}</td></tr>`)) : `<p class="muted">Nothing sold yet.</p>`)}
    </div>
    <p class="muted small">For the love of the Emperor, please open an issue on the linked GitHub if something is not working as intended, rather than reporting it in Discord.</p>
    ${prefs().developer ? devBlock("Raw industry overview", industry) : ""}`;
  wire();
  void fresh;
}

async function run(action, args, confirmText) {
  if (confirmText && !(await confirmDialog("Confirm", confirmText, "Yes"))) return;
  try {
    const result = await corpCommand(selected, action, args);
    toast(result.message, result.success === false ? "bad" : "good");
  } catch (error) { toast(error.message, "bad"); }
  await draw(true);
}

function wire() {
  // Named apart from the module's item pick: a local "pick" here hid it, so
  // the category dropdown wrote onto this select and never moved on.
  const corpSelect = $("industry-corp");
  if (corpSelect) corpSelect.addEventListener("change", () => { selected = Number(corpSelect.value) || 0; pick.category = 0; pick.group = 0; pick.typeID = 0; fitPick.group = ""; fitPick.hull = 0; fitPick.key = ""; try { setPref("industryCorp", selected); } catch (_) { /* per-viewer only */ } void draw(true); });
  const form = $("industry-add");
  if (form) {
    form.addEventListener("change", (event) => {
      const kind = event.target.dataset.pick;
      if (!kind) return;
      const value = Number(event.target.value) || 0;
      if (kind === "category") { pick.category = value; pick.group = 0; pick.typeID = 0; }
      if (kind === "group") { pick.group = value; pick.typeID = 0; }
      if (kind === "item") { pick.typeID = value; return; }
      $("industry-picker").innerHTML = pickerHtml();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!pick.typeID) return toast("Choose a category, a group and an item.", "bad");
      const data = Object.fromEntries(new FormData(form).entries());
      void run("industry-queue-add", { item: String(pick.typeID), quantity: Number(data.quantity) || 1 });
    });
  }
  const fitForm = $("industry-fit");
  if (fitForm) {
    fitForm.addEventListener("change", (event) => {
      const kind = event.target.dataset.fit;
      if (!kind) return;
      if (kind === "group") { fitPick.group = event.target.value; fitPick.hull = 0; fitPick.key = ""; }
      if (kind === "hull") { fitPick.hull = event.target.value; fitPick.key = ""; }
      if (kind === "key") { fitPick.key = event.target.value; return; }
      $("industry-fit-picker").innerHTML = fitPickerHtml();
    });
    fitForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!fitPick.key) return toast("Choose a ship class, a ship and a fit.", "bad");
      const data = Object.fromEntries(new FormData(fitForm).entries());
      void run("industry-queue-fit", { fitKey: fitPick.key, quantity: Number(data.quantity) || 1 });
    });
  }
  const queue = $("industry-queue");
  if (queue) queue.addEventListener("click", (event) => {
    const button = event.target.closest("[data-queue]");
    if (!button || button.tagName !== "BUTTON") return;
    const kind = button.dataset.queue;
    const entryID = Number(button.dataset.id) || 0;
    if (kind === "up" || kind === "down") return void run("industry-queue-move", { entryID, direction: kind });
    if (kind === "remove") return void run("industry-queue-remove", { entryID });
    if (kind === "clear-done") return void run("industry-queue-clear", { onlyDone: true });
    if (kind === "clear") return void run("industry-queue-clear", {}, "Clear this corporation's whole build queue? Jobs already running finish.");
  });
}

export async function render(ctx) {
  ctxRef = ctx;
  ctx.setCrumbs([{ label: "Industry", href: "#industry" }]);
  if (ctx.param && Number(ctx.param)) selected = Number(ctx.param);
  await draw(ctx.fresh);
}
