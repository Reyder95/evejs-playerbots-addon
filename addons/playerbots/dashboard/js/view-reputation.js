// Reputation: how bot corporations answer violence. Attacks by other
// corporations' pilots become grievances; repeat attacks mark the aggressor
// hostile (gate campers shoot it in low and null) and then bring a war. Also
// the bots' security status, the game's karma. You can mark, declare or
// forgive by hand.

import { getJSON, postJSON, corpCommand } from "./api.js";
import { $, esc, num, toast, pageHead, emptyState, notice, rel, icon } from "./ui.js";

let data = null;
let busy = false;

async function load() {
  data = await getJSON("/api/reputation");
}

function warLine(war) {
  return `${corp(war.declaredBy)} <span class="muted">declared war on</span> ${corp(war.against)}`;
}

function statusTag(row) {
  if (row.atWar && row.war) return `<span class="pill bad">${icon("target", { size: 13 })}At war${row.warID ? ` #${num(row.warID)}` : ""}</span><div class="muted small">${esc(row.war.declaredBy.name)} declared on ${esc(row.war.against.name)}</div>`;
  if (row.atWar) return `<span class="pill bad">${icon("target", { size: 13 })}At war${row.warID ? ` #${num(row.warID)}` : ""}</span>`;
  if (row.manual === "war") return `<span class="pill bad">War ordered</span>`;
  if (row.hostile) return `<span class="pill warn">Hostile${row.manual === "hostile" ? " (by hand)" : ""}</span>`;
  if (row.manual === "clear") return `<span class="pill">Forgiven</span>`;
  return `<span class="pill">Watching</span>`;
}

function corp(entry) {
  return `<strong>${esc(entry.name)}</strong>${entry.ticker ? ` <span class="muted">[${esc(entry.ticker)}]</span>` : ""}`;
}

// "Act as": which bot corporation marks, declares or forgives. The attacked
// corporation is the default; any bot corporation can take it up instead.
function actingSelect(row, index) {
  const options = (data.botCorporations || []).map((entry) =>
    `<option value="${entry.corporationID}"${entry.corporationID === row.victim.corporationID ? " selected" : ""}>${esc(entry.name)}${entry.ticker ? ` [${esc(entry.ticker)}]` : ""}</option>`);
  if (!(data.botCorporations || []).some((entry) => entry.corporationID === row.victim.corporationID)) {
    options.unshift(`<option value="${row.victim.corporationID}" selected>${esc(row.victim.name)}</option>`);
  }
  return `<label class="muted small">Act as <select data-acting="${index}">${options.join("")}</select></label>`;
}

function actions(row, index) {
  const ids = `data-row="${index}" data-target="${row.aggressor.corporationID}"`;
  const target = esc(row.aggressor.name);
  return [
    actingSelect(row, index),
    !row.hostile && !row.atWar ? `<button type="button" class="btn small" data-rep="hostile" ${ids}>Mark ${target} hostile</button>` : "",
    !row.atWar ? `<button type="button" class="btn small danger" data-rep="war" ${ids}>Declare war on ${target}</button>` : "",
    row.hostile || row.manual ? `<button type="button" class="btn small" data-rep="clear" ${ids}>Forgive ${target}</button>` : "",
  ].join(" ");
}

function warsPanel() {
  const wars = data.wars || [];
  return `<div class="panel"><div class="panel-head"><h2>${icon("target")}Wars</h2><p>Every open war a bot corporation is in. The first corporation declared it.</p></div>${wars.length
    ? `<div class="table-wrap"><table><thead><tr><th>War</th><th>Declared by</th><th></th><th>Against</th><th>Mutual</th></tr></thead><tbody>${wars.map((war) => `<tr>
      <td class="mono">#${num(war.warID)}</td><td>${corp(war.declaredBy)}${war.declaredBy.bot ? ` <span class="pill">Bot</span>` : ` <span class="pill warn">Players</span>`}</td>
      <td class="muted">declared war on</td>
      <td>${corp(war.against)}${war.against.bot ? ` <span class="pill">Bot</span>` : ` <span class="pill warn">Players</span>`}</td>
      <td>${war.mutual ? "Yes" : "No"}</td></tr>`).join("")}</tbody></table></div>`
    : `<div class="panel-body"><p class="muted">No open wars involve a bot corporation.</p></div>`}</div>`;
}

function grievanceTable() {
  if (!data.grievances.length) return emptyState("shield", "No grievances", "Nobody has attacked a bot corporation's pilots yet.");
  return `<div class="table-wrap"><table>
    <thead><tr><th>Attacked (bot corporation)</th><th>Attacker</th><th>Attacks today</th><th>All time</th><th>Status</th><th>Last attack</th><th>Action</th></tr></thead>
    <tbody>${data.grievances.map((row, index) => `<tr>
      <td>${corp(row.victim)}</td>
      <td>${corp(row.aggressor)}${row.byPerson ? ` <span class="pill">People</span>` : ""}</td>
      <td>${num(row.incidentsToday)}</td><td>${num(row.total)}</td>
      <td>${statusTag(row)}</td><td>${row.lastAt ? esc(rel(row.lastAt)) : "—"}</td>
      <td class="row-actions">${actions(row, index)}</td></tr>`).join("")}</tbody></table></div>`;
}

function securityList(title, rows, empty) {
  return `<div class="panel"><div class="panel-head"><h2>${title}</h2></div><div class="panel-body">${rows.length
    ? `<ul class="plain-list">${rows.map((row) => `<li><span>${esc(row.name)}</span> <span class="pill ${row.securityStatus < -2 ? "bad" : row.securityStatus < 0 ? "warn" : "good"}">${row.securityStatus.toFixed(2)}</span></li>`).join("")}</ul>`
    : `<p class="muted">${empty}</p>`}</div></div>`;
}

// Trade deals: two corporations order goods from each other; every delivery
// raises the standing between them.
let tradeActing = 0;
function tradeCorporations() {
  const seen = new Map();
  for (const entry of [...(data.playerCorporations || []), ...(data.botCorporations || [])]) if (!seen.has(entry.corporationID)) seen.set(entry.corporationID, entry);
  return [...seen.values()];
}

function tradePanel() {
  const trade = data.trade;
  if (!trade) return "";
  const corporations = tradeCorporations();
  if (!corporations.some((entry) => entry.corporationID === tradeActing)) tradeActing = (data.playerCorporations || [])[0]?.corporationID || corporations[0]?.corporationID || 0;
  const option = (entry, selected) => `<option value="${entry.corporationID}"${entry.corporationID === selected ? " selected" : ""}>${esc(entry.name)}${entry.ticker ? ` [${esc(entry.ticker)}]` : ""}</option>`;
  const isk = (value) => `${num(Math.round(Number(value) || 0))} ISK`;
  const mine = (deal) => deal.a.corporationID === tradeActing || deal.b.corporationID === tradeActing;
  const rows = (trade.deals || []).map((deal) => {
    const open = deal.orders.filter((order) => ["open", "assigned"].includes(order.status));
    const orders = open.length ? `<ul class="plain-list">${open.map((order) => `<li>${esc(order.buyer === deal.a.corporationID ? deal.a.name : deal.b.name)} ordered ${num(order.quantity)} ${esc(order.name)} at ${isk(order.unitPrice)}: ${num(order.delivered)} delivered${order.status === "assigned" ? `, <span class="pill">hauler on the way</span>` : ""}${order.buyer === tradeActing ? ` <button type="button" class="btn small ghost" data-deal="order-cancel" data-id="${deal.id}" data-order="${order.id}">Cancel</button>` : ""}</li>`).join("")}</ul>` : `<span class="muted">No open orders</span>`;
    const side = deal.a.corporationID === tradeActing ? deal.a : deal.b;
    const actions = !mine(deal) ? "" : deal.status === "proposed"
      ? (deal.b.corporationID === tradeActing
        ? `<button type="button" class="btn small primary" data-deal="accept" data-id="${deal.id}">Accept</button> <button type="button" class="btn small" data-deal="decline" data-id="${deal.id}">Decline</button>`
        : `<span class="muted">Waiting for their answer</span> <button type="button" class="btn small ghost" data-deal="end" data-id="${deal.id}">Withdraw</button>`)
      : `<div class="subform"><input class="field" type="text" placeholder="Item name or type ID" data-deal-item="${deal.id}" aria-label="Item to order"> <input class="field" type="number" min="1" placeholder="Qty" data-deal-qty="${deal.id}" aria-label="Quantity"> <button type="button" class="btn small primary" data-deal="order" data-id="${deal.id}">Order</button></div>
        <label class="muted small"><input type="checkbox" data-deal-auto="${deal.id}"${side.auto ? " checked" : ""}> Order automatically what we need</label>
        <button type="button" class="btn small danger" data-deal="end" data-id="${deal.id}">End deal</button>`;
    return `<tr><td>${corp(deal.a)} <span class="muted">and</span> ${corp(deal.b)}</td>
      <td>${deal.status === "active" ? `<span class="pill good">Open</span>` : `<span class="pill warn">Proposed by ${esc(deal.proposedBy === deal.a.corporationID ? deal.a.name : deal.b.name)}</span>`}</td>
      <td><span class="pill ${deal.standing >= trade.allyAt ? "good" : ""}">${num(deal.standing)} / 100</span></td>
      <td>${num(deal.deliveries)} <span class="muted small">(${isk(deal.value)})</span></td><td>${orders}</td><td class="row-actions">${actions}</td></tr>`;
  }).join("");
  const standings = (trade.standings || []).slice(0, 20).map((row) => `<li><span>${esc(row.a.name)} and ${esc(row.b.name)}</span> <span class="pill ${row.standing >= trade.allyAt ? "good" : ""}">${num(row.standing)}</span></li>`).join("");
  return `<div class="panel"><div class="panel-head"><h2>${icon("shield")}Trade deals</h2><p>Two corporations order goods from each other. The seller's haulers bring them to the buyer's headquarters with an escort and are paid from the buyer's wallet (market price plus ${num(Math.round((trade.markup - 1) * 100))}%). Every delivery raises their standing; at ${num(trade.allyAt)} they are brought into one alliance. Partners are not raided.</p></div>
    <div class="panel-body">
      ${trade.enabled ? "" : `<p class="muted">Trade deals are switched off on this server.</p>`}
      <div class="subform">
        <label>Act as <select class="field" data-trade="acting">${corporations.map((entry) => option(entry, tradeActing)).join("")}</select></label>
        <label>Open a deal with <select class="field" data-trade="target"><option value="0">Choose a corporation</option>${corporations.filter((entry) => entry.corporationID !== tradeActing).map((entry) => option(entry, 0)).join("")}</select></label>
        <button type="button" class="btn primary" data-trade="open">Open trade deal</button>
      </div>
    </div>
    ${rows ? `<div class="table-wrap"><table><thead><tr><th>Corporations</th><th>Status</th><th>Standing</th><th>Deliveries</th><th>Orders</th><th>For the corporation you act as</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<div class="panel-body"><p class="muted">No trade deals yet. Bot corporations open them with each other on their own, and propose them to player corporations.</p></div>`}
    ${standings ? `<div class="panel-body"><h3 class="section-label">Standing between corporations</h3><ul class="plain-list">${standings}</ul></div>` : ""}</div>`;
}

async function dealCommand(action, args) {
  if (busy || !tradeActing) return;
  busy = true;
  try {
    const result = await corpCommand(tradeActing, action, args);
    toast(result.message || "Done.", result.success === false ? "bad" : "good");
  } catch (error) {
    toast(String(error && error.message || error), "bad");
  } finally {
    busy = false;
  }
  await load();
  draw();
}

function bindTrade() {
  const view = $("view");
  const acting = view.querySelector('[data-trade="acting"]');
  if (acting) acting.addEventListener("change", () => { tradeActing = Number(acting.value) || 0; draw(); });
  const open = view.querySelector('[data-trade="open"]');
  if (open) open.addEventListener("click", () => {
    const target = Number(view.querySelector('[data-trade="target"]').value) || 0;
    if (!target) return toast("Choose the corporation to trade with.", "bad");
    void dealCommand("deal-open", { targetCorporationID: target });
  });
  for (const button of view.querySelectorAll("[data-deal]")) {
    button.addEventListener("click", () => {
      const dealID = Number(button.dataset.id);
      const kind = button.dataset.deal;
      if (kind === "order") {
        const item = view.querySelector(`[data-deal-item="${dealID}"]`).value.trim();
        const quantity = Math.trunc(Number(view.querySelector(`[data-deal-qty="${dealID}"]`).value) || 0);
        if (!item || quantity < 1) return toast("Enter an item and a quantity.", "bad");
        return void dealCommand("deal-order", { dealID, item, quantity });
      }
      if (kind === "order-cancel") return void dealCommand("deal-order-cancel", { dealID, orderID: Number(button.dataset.order) });
      return void dealCommand(`deal-${kind}`, { dealID });
    });
  }
  for (const box of view.querySelectorAll("[data-deal-auto]")) {
    box.addEventListener("change", () => void dealCommand("deal-auto", { dealID: Number(box.dataset.dealAuto), on: box.checked }));
  }
}

function draw() {
  const rules = data.rules || {};
  $("view").innerHTML = `${pageHead("shield", "Reputation", "Who attacked whom, who is hostile, and the bots' security status")}
    ${notice(`A corporation whose pilots are attacked ${num(rules.hostileAfter)} times in ${num(rules.windowHours)} hours marks the aggressor hostile for ${num(rules.hostileDays)} days; ${num(rules.warAfter)} attacks bring a war declaration (it needs a structure as war headquarters). Security pilots camp their headquarters' gates against war targets, criminals and, in low and null security space, hostile corporations.`, "info")}
    ${tradePanel()}
    ${warsPanel()}
    <div class="panel"><div class="panel-head"><h2>Grievances</h2><p>Who attacked which bot corporation. Actions are taken by the corporation chosen in "Act as".</p></div>${grievanceTable()}</div>
    <div class="rep-grid">${securityList("Outlaws (negative security status)", data.outlaws || [], "No bot has a negative security status.")}
    ${securityList("Upstanding pilots", data.paragons || [], "No bot has a high security status yet.")}</div>`;
  bindTrade();
  for (const button of document.querySelectorAll("[data-rep]")) {
    button.addEventListener("click", () => {
      const select = document.querySelector(`[data-acting="${button.dataset.row}"]`);
      command(button.dataset.rep, Number(select && select.value), Number(button.dataset.target));
    });
  }
}

async function command(action, corporationID, targetCorporationID) {
  if (busy) return;
  busy = true;
  try {
    const result = await postJSON("/api/reputation-command", { action, corporationID, targetCorporationID });
    toast(result.message || "Done.", result.success === false ? "bad" : "good");
    await load();
    draw();
  } catch (error) {
    toast(String(error && error.message || error), "bad");
  } finally {
    busy = false;
  }
}

export async function render(ctx) {
  if (ctx.fresh) {
    ctx.setCrumbs([{ label: "Reputation" }]);
    if (!data) $("view").innerHTML = pageHead("shield", "Reputation", "Loading…");
  }
  void ctx.loadSummary(false).catch(() => {});
  // A refresh must not wipe an order being typed.
  const typing = document.activeElement && $("view").contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName);
  if (typing && data) return;
  await load();
  draw();
}
