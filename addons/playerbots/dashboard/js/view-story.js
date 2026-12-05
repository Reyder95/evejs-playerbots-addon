// Story: the living universe (docs/living-universe.md). What happened, as
// the Galactic News and the corporations' bulletins tell it, the events
// running now (pirate incursions, market shocks), the coalitions, and what
// the pilots' own lives have been up to.

import { getJSON } from "./api.js";
import { $, esc, num, pageHead, emptyState, rel } from "./ui.js";

let cached = null;
let cachedAt = 0;

const KIND_LABELS = {
  incursion: "Incursion", market: "Market", politics: "Politics", absorbed: "Corporations", ceo: "Corporations", kill: "Kill",
  quit: "Pilots", retire: "Pilots", career: "Pilots", rich: "Pilots", broke: "Pilots", recruit: "Recruitment", work: "Work", grudge: "Grudge",
};

function stars(importance) {
  return importance >= 3 ? `<span class="pill bad">Headline</span>` : importance >= 2 ? `<span class="pill warn">News</span>` : "";
}

function logPanel(log) {
  if (!log.length) return emptyState("history", "Nothing yet", "Stories appear as pilots live, fight, trade and fall out.");
  return `<div class="panel"><div class="panel-head"><h2>Timeline</h2><p>Newest first. News and headlines also go to the Galactic News channel, by mail to the players they involve, and into the bot corporations' bulletins.</p></div>
    <div class="table-wrap"><table><thead><tr><th>When</th><th>What</th><th>Story</th><th></th></tr></thead><tbody>${log.map((entry) => `<tr>
      <td class="muted small">${esc(rel(entry.at))}</td><td>${esc(KIND_LABELS[entry.kind] || entry.kind)}</td><td>${esc(entry.text)}</td><td>${stars(entry.importance)}</td></tr>`).join("")}</tbody></table></div></div>`;
}

function nowPanel(data) {
  const incursions = data.incursions || [];
  const shocks = data.shocks || [];
  const coalitions = data.coalitions || [];
  const rows = [
    ...incursions.map((entry) => `<li><strong>Pirate incursion</strong>: ${num(entry.corps.length)} corporation(s), until ${esc(new Date(entry.until).toLocaleString())}</li>`),
    ...shocks.map((entry) => `<li><strong>${esc(entry.kind === "shortage" ? "Shortage" : "Glut")}</strong> of ${esc(entry.name)}, until ${esc(new Date(entry.until).toLocaleString())}</li>`),
    ...coalitions.map((entry) => `<li><strong>${esc(entry.name)}</strong>: ${num(entry.members.length)} corporations</li>`),
  ];
  return `<div class="panel"><div class="panel-head"><h2>Happening now</h2></div>${rows.length ? `<ul>${rows.join("")}</ul>` : `<p class="muted">No incursion, market shock or coalition right now.</p>`}</div>`;
}

function livesPanel(data) {
  const life = data.life || {};
  const social = data.social || {};
  const status = data.status || {};
  const cell = (label, value) => `<div class="stat"><div class="muted small">${esc(label)}</div><div class="big">${num(value)}</div></div>`;
  return `<div class="panel"><div class="panel-head"><h2>Pilots' lives</h2><p>Decided by the brain's life loop and checked by the server.</p></div><div class="stats">
    ${cell("Life decisions", life.lifeCommands)}${cell("Pilots with history", life.pilotsWithHistory)}${cell("Quit a corp", life.quits)}${cell("Changed career", life.careers)}${cell("Retired", life.retired)}
    ${cell("Ads posted", social.ads)}${cell("Reached out", social.seeks)}${cell("Joined players", social.joinedPlayers)}${cell("Jobs paid", social.jobsPaid)}${cell("Grudges", social.grudges)}
    ${cell("Stories", status.recorded)}${cell("News posted", status.news)}${cell("Absorbed corps", status.absorbed)}${cell("New CEOs", status.ceosReplaced)}</div>
    ${status.newsRoom ? `<p class="muted small">News channel: Galactic News (${esc(status.newsRoom)}).</p>` : `<p class="muted small">The Galactic News channel appears with the first story.</p>`}</div>`;
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: "Story", href: "#story" }]);
  if (!cached || ctx.fresh || Date.now() - cachedAt > 30_000) {
    cached = await getJSON("/api/story");
    cachedAt = Date.now();
  }
  $("view").innerHTML = `${pageHead("history", "Story", "The living universe: what happened, what is happening, and what the pilots are up to.")}${nowPanel(cached)}${livesPanel(cached)}${logPanel(cached.log || [])}`;
}
