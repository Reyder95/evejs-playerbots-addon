// War economy: what combat costs. Ships and ISK lost and destroyed, ammo and
// capital fuel spent, replacements and doctrine issues, survival by role and
// doctrine, plus the gangs and capitals in the field right now.

import { getJSON } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, stat } from "./ui.js";
import { barChart } from "./charts.js";

const panel = (iconName, title, text, body) =>
  `<div class="panel"><div class="panel-head"><h2>${icon(iconName)}${esc(title)}</h2><p>${esc(text)}</p></div>${body}</div>`;
const isk = (value) => `${num(Math.round((Number(value) || 0) / 1e6))}M`;
const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;

export async function render(ctx) {
  ctx.setCrumbs([{ label: "War economy", href: "#economy" }]);
  const data = await getJSON("/api/war-economy");
  const today = data.today || {};
  const survival = Object.entries(today.fights || {}).sort((a, b) => b[1].fights - a[1].fights);
  $("view").innerHTML = `${pageHead("target", "War economy", "What combat costs bot corporations: losses, kills, ammo, fuel and replacements, by day.")}
    <div class="stats">
      ${stat("Ships lost today", num(today.shipsLost || 0), isk(today.iskLost), "", "trash")}
      ${stat("Kills today", num(today.kills || 0), `${isk(today.iskDestroyed)} destroyed`, "", "target")}
      ${stat("Ammo", num(today.ammoUnits || 0), isk(today.ammoIsk), "", "cargo")}
      ${stat("Capital fuel", num(today.fuelUnits || 0), isk(today.fuelIsk), "", "bolt")}
      ${stat("Replacements", isk(today.replacementIsk), `${isk(today.issuedIsk)} doctrine issues`, "", "briefcase")}
    </div>
    <div class="chart-grid">
      ${barChart((data.days || []).slice().reverse().map((d) => ({ label: d.day, lost: (Number(d.iskLost) || 0) / 1e6, destroyed: (Number(d.iskDestroyed) || 0) / 1e6 })),
        [{ key: "lost", label: "ISK lost (M)", color: "--bad" }, { key: "destroyed", label: "ISK destroyed (M)", color: "--good" }],
        { title: "ISK lost and destroyed, by day", sub: "Bot corporations' losses against what they killed.", fmt: (v) => num(Math.round(v)) })}
      ${barChart((data.days || []).slice().reverse().map((d) => ({ label: d.day, lost: Number(d.shipsLost) || 0, kills: Number(d.kills) || 0 })),
        [{ key: "lost", label: "Ships lost", color: "--bad" }, { key: "kills", label: "Kills", color: "--good" }],
        { title: "Ships lost and kills, by day", sub: "" })}
    </div>
    ${panel("history", "By day", "The last two weeks.", (data.days || []).length ? table(["Day", "Lost", "ISK lost", "Kills", "ISK destroyed", "Ammo ISK", "Fuel ISK", "Replaced", "Issued"],
      data.days.map((d) => `<tr><td>${esc(d.day)}</td><td>${num(d.shipsLost)}</td><td>${isk(d.iskLost)}</td><td>${num(d.kills)}</td><td>${isk(d.iskDestroyed)}</td><td>${isk(d.ammoIsk)}</td><td>${isk(d.fuelIsk)}</td><td>${isk(d.replacementIsk)}</td><td>${isk(d.issuedIsk)}</td></tr>`))
      : emptyState("history", "No fights yet", "Numbers appear once bots fight."))}
    ${panel("users", "Corporations today", "Most ISK lost plus destroyed first.", (data.corporations || []).length ? table(["Corporation", "Lost", "ISK lost", "Kills", "ISK destroyed", "Ammo ISK", "Replaced"],
      data.corporations.map((c) => `<tr><td>${esc(c.name)}</td><td>${num(c.shipsLost)}</td><td>${isk(c.iskLost)}</td><td>${num(c.kills)}</td><td>${isk(c.iskDestroyed)}</td><td>${isk(c.ammoIsk)}</td><td>${isk(c.replacementIsk)}</td></tr>`))
      : emptyState("users", "No corporations yet", ""))}
    ${panel("shield", "Survival today", "Fights each role and doctrine family survived.", survival.length ? table(["Role / family", "Fights", "Survived", "Rate"],
      survival.map(([key, row]) => `<tr><td>${esc(key)}</td><td>${num(row.fights)}</td><td>${num(row.survived)}</td><td>${Math.round(100 * row.survived / Math.max(1, row.fights))}%</td></tr>`))
      : emptyState("shield", "No gang fights yet", ""))}
    ${panel("fleet", "Gangs in the field", "Corp gangs now: purpose, roles, primary and state.", (data.gangs || []).length ? table(["Gang", "Corp", "Purpose", "System", "Members", "Primary", "Tank", "State"],
      data.gangs.map((g) => `<tr><td>${g.id}</td><td>${esc(g.corporationName || g.corporationID)}</td><td>${esc(g.purpose)}</td><td>${esc(g.systemName || g.system)}</td><td>${esc(g.members.join(", "))}</td><td>${esc(g.primary || "")}</td><td>${num(g.tank ?? 100)}%</td><td>${g.retreating ? "leaving" : "fighting/patrolling"}</td></tr>`))
      : emptyState("fleet", "No gangs out", "Gangs form for patrols, defense, hunts and war targets."))}
    ${panel("target", "Capitals", "Capital ships owned by bot corporations.", (data.capitals || []).length ? table(["Corp", "Kind", "Pilot", "State"],
      data.capitals.map((c) => `<tr><td>${esc(c.corporationName || c.corporationID)}</td><td>${esc(c.kind)}</td><td>${esc(c.pilotName || c.pilotID)}</td><td>${c.lost ? "lost" : c.cautious ? "corp cautious" : "ready"}</td></tr>`))
      : emptyState("target", "No capitals yet", "Rich corporations buy them once their wallet holds 3x the price above a 20% reserve."))}`;
}
