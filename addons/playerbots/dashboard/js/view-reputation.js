// Reputation: how bot corporations answer violence. Attacks by other
// corporations' pilots become grievances; repeat attacks mark the aggressor
// hostile (gate campers shoot it in low and null) and then bring a war. Also
// the bots' security status, the game's karma. You can mark, declare or
// forgive by hand.

import { getJSON, postJSON } from "./api.js";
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

function draw() {
  const rules = data.rules || {};
  $("view").innerHTML = `${pageHead("shield", "Reputation", "Who attacked whom, who is hostile, and the bots' security status")}
    ${notice(`A corporation whose pilots are attacked ${num(rules.hostileAfter)} times in ${num(rules.windowHours)} hours marks the aggressor hostile for ${num(rules.hostileDays)} days; ${num(rules.warAfter)} attacks bring a war declaration (it needs a structure as war headquarters). Security pilots camp their headquarters' gates against war targets, criminals and, in low and null security space, hostile corporations.`, "info")}
    ${warsPanel()}
    <div class="panel"><div class="panel-head"><h2>Grievances</h2><p>Who attacked which bot corporation. Actions are taken by the corporation chosen in "Act as".</p></div>${grievanceTable()}</div>
    <div class="rep-grid">${securityList("Outlaws (negative security status)", data.outlaws || [], "No bot has a negative security status.")}
    ${securityList("Upstanding pilots", data.paragons || [], "No bot has a high security status yet.")}</div>`;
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
  await load();
  draw();
}
