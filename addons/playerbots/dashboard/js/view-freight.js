// Freight: goods on the move. Every pilot carrying cargo on a job (haulers,
// traders, miners heading home, explorers bringing loot back) with what is in
// its hold, where it is and where it is going, plus the corporations' public
// convoys. Read from the game's items; values at the Jita reference price.

import { getJSON } from "./api.js";
import { $, esc, num, isk, pageHead, emptyState, stat } from "./ui.js";
import { icon } from "./icons.js";
import { openPilot } from "./drawer.js";
import { barChart } from "./charts.js";

const JOB_LABELS = {
  "trade-run": "Trade run", courier: "Courier", "alliance-courier": "Alliance courier", convoy: "Convoy", haul: "Hauling", deliver: "Delivery",
  sell: "Selling", industry: "Industry", "industry-chain": "Production chain", "pi-collect": "PI collection", colony: "PI setup", gather: "Gathering",
  mine: "Mining", explore: "Exploration", upgrade: "Ship purchase", relocate: "Relocation",
};
const label = (job) => JOB_LABELS[job] || job;
const m3 = (value) => `${num(Math.round(Number(value) || 0))} m³`;

let filter = "";

// The three most valuable stacks; the rest in the tooltip.
function cargo(items, more) {
  const list = items || [];
  const rest = list.slice(3);
  const hidden = rest.length + (more || 0);
  const title = rest.map((item) => `${num(item.quantity)} × ${item.name}`).join("\n");
  return `<div class="cargo-list">${list.slice(0, 3).map((item) => `<span class="pill" title="${esc(`${num(item.quantity)} × ${item.name} · ${m3(item.volume)} · ${isk(item.value)}`)}">${num(item.quantity)} × ${esc(item.name)}</span>`).join("")}${hidden ? `<span class="pill" title="${esc(title)}">+${num(hidden)} more</span>` : ""}</div>`;
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: "Freight", href: "#freight" }]);
  const data = await getJSON("/api/freight");
  const carriers = data.carriers || [];
  const jobs = Object.entries(data.byJob || {}).sort((a, b) => b[1].value - a[1].value);
  const shown = filter ? carriers.filter((row) => row.job === filter) : carriers;
  const convoys = data.convoys || [];
  const underway = convoys.filter((convoy) => convoy.status === "underway" || convoy.status === "posted");
  $("view").innerHTML = `${pageHead("cargo", "Freight", "Goods on the move: what every pilot is carrying on its job, and the corporations' convoys.")}
    <div class="stats">
      ${stat("Pilots carrying", num(data.totals && data.totals.pilots), `${num(Math.round((data.totals && data.totals.volume) || 0))} m³ in holds`, "", "cargo")}
      ${stat("Cargo value", isk(data.totals && data.totals.value), "At the Jita reference price", "", "performance")}
      ${stat("Convoys open", num(underway.length), `${isk(underway.reduce((sum, convoy) => sum + (Number(convoy.value) || 0), 0))} on contract`, "", "flag")}
    </div>
    <div class="chart-grid">
      ${barChart(jobs.map(([job, row]) => ({ label: label(job), value: row.value / 1e6 })),
        [{ key: "value", label: "Value (M ISK)", color: "--accent" }],
        { title: "Cargo value by job", sub: "What each kind of job is carrying now, in millions of ISK.", fmt: (v) => num(Math.round(v)), labelKey: "label" })}
      ${barChart(jobs.map(([job, row]) => ({ label: label(job), pilots: row.pilots })),
        [{ key: "pilots", label: "Pilots", color: "--violet" }],
        { title: "Pilots carrying, by job", sub: "How many pilots on each kind of job have cargo aboard.", labelKey: "label" })}
    </div>
    <div class="panel"><div class="panel-head"><h2>${icon("cargo")}In holds now</h2>
      <p>Pilots on a job with cargo aboard, most valuable first. Click a pilot for its details.</p>
      <div class="chips">${[["", "All"], ...jobs.map(([job, row]) => [job, `${label(job)} · ${num(row.pilots)}`])].map(([job, text]) =>
        `<button class="chip${filter === job ? " on" : ""}" type="button" data-job="${esc(job)}">${esc(text)}</button>`).join("")}</div></div>
      ${shown.length ? `<div class="table-wrap"><table id="freight-table"><thead><tr><th>Pilot</th><th>Job</th><th>Route</th><th>Cargo</th><th class="num">Value</th></tr></thead><tbody>
        ${shown.map((row) => `<tr data-pilot="${row.characterID}" class="clickable">
          <td><a href="#" data-pilot="${row.characterID}">${esc(row.name)}</a><div class="sub">${esc(row.ship)}</div></td>
          <td>${esc(label(row.job))}<div class="sub">${esc(row.stage)}${row.status === "holding" ? " · holding" : ""}</div></td>
          <td>${esc(row.systemName)} <span class="muted">${row.docked ? "(docked)" : "(in space)"}</span>${row.to && (row.to.systemName || row.to.locationName) ? `<div class="sub" title="${esc(row.to.locationName || "")}">→ ${esc(row.to.systemName || row.to.locationName)}${row.to.locationName && row.to.systemName ? ` · ${esc(row.to.locationName)}` : ""}</div>` : ""}</td>
          <td>${cargo(row.items, row.moreItems)}</td>
          <td class="num">${isk(row.value)}<div class="sub">${num(Math.round(row.volume))} m³</div></td></tr>`).join("")}
      </tbody></table></div>${data.moreCarriers ? `<p class="sub">${num(data.moreCarriers)} more pilots with smaller loads are not listed.</p>` : ""}`
      : emptyState("cargo", "Nothing in transit", filter ? "No pilot on this job is carrying anything right now." : "No pilot on a job is carrying cargo right now.")}
    </div>
    <div class="panel"><div class="panel-head"><h2>${icon("flag")}Convoys</h2>
      <p>Public courier contracts posted by bot corporations. Underway convoys are flying their route and can be intercepted.</p></div>
      ${convoys.length ? `<div class="table-wrap"><table><thead><tr><th>Contract</th><th>Status</th><th>From</th><th>To</th><th class="num">Jumps</th><th class="num">m³</th><th class="num">Value</th><th>Posted</th></tr></thead><tbody>
        ${convoys.map((convoy) => `<tr><td>${num(convoy.contractID)}</td><td><span class="pill${convoy.status === "underway" ? " warn" : ""}">${esc(convoy.status)}</span></td>
          <td>${esc(convoy.fromSystemName)}</td><td>${esc(convoy.toSystemName)}</td><td class="num">${num(Array.isArray(convoy.route) ? Math.max(0, convoy.route.length - 1) : 0)}</td>
          <td class="num">${num(Math.round(convoy.volume || 0))}</td><td class="num">${isk(convoy.value)}</td><td>${esc(new Date(convoy.postedAt).toLocaleString())}</td></tr>`).join("")}
      </tbody></table></div>` : emptyState("flag", "No convoys", "Bot corporations post a few public courier contracts per region when they have goods to move.")}
    </div>`;
  $("view").querySelectorAll("[data-job]").forEach((button) => button.addEventListener("click", () => { filter = button.dataset.job; void render(ctx); }));
  const table = $("freight-table");
  if (table) table.addEventListener("click", (event) => {
    const row = event.target.closest("[data-pilot]");
    if (row) { event.preventDefault(); void openPilot(Number(row.dataset.pilot)); }
  });
}
