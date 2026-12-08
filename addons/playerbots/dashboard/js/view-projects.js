// Projects: what fleets, corporations and alliances are working toward
// (the coordinator). Read-only for now: a plain verdict, then every project
// with its owner, steps and progress. Private projects of every corporation
// are shown here, marked private; the in-game news never shows them.

import { getJSON } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, verdict, stat, rel, devBlock, devToggle } from "./ui.js";
import { prefs } from "./prefs.js";

const panel = (iconName, title, text, body) =>
  `<div class="panel"><div class="panel-head"><h2>${icon(iconName)}${esc(title)}</h2><p>${esc(text)}</p></div>${body}</div>`;
const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const LEVEL = { fleet: "Fleet", corporation: "Corporation", alliance: "Alliance" };
const SOURCE = { rules: "the world", brain: "the brain", luna: "you", news: "the news" };
const STATUS = { queued: "Waiting for room", active: "Under way", paused: "Paused", done: "Done", failed: "Failed", cancelled: "Cancelled" };

function headline(data) {
  const c = data.coordinator || {};
  const projects = data.projects || [];
  const live = projects.filter((p) => p.status === "active" || p.status === "paused");
  const stalled = projects.filter((p) => (p.stepCounts || {}).stalled > 0 || p.overdue);
  if (!c.enabled) return verdict("idle", "The coordinator is off", "Bots work their jobs as usual. Set EVEJS_PLAYER_BOTS_COORDINATOR=1 and rebuild to try projects; they are still being built and do nothing yet.");
  if (!c.running) return verdict("warn", "The coordinator is starting or restarting", c.lastError ? `Last error: ${c.lastError}` : "New projects wait until it is back. Running jobs carry on.");
  if (c.store && c.store.settling) return verdict("idle", "Settling after a restart", `Project clocks start at ${new Date(c.store.settleEndsAt).toLocaleTimeString()}, an hour after the server came up.`);
  if (stalled.length) return verdict("warn", `${num(stalled.length)} project${stalled.length === 1 ? "" : "s"} stalled or overdue`, "They are retried with a growing wait, replanned after their deadline, and sent to their council if they keep failing.");
  if (!projects.length) return verdict("good", "The coordinator is running, with no projects yet", "Projects arrive in later updates: supply chains first, then structures, holding systems and wars.");
  return verdict("good", `${num(live.length)} project${live.length === 1 ? "" : "s"} under way`, "Steps go to pilots through the director, within its load limits.");
}

function projectRow(p) {
  const counts = p.stepCounts || {};
  const steps = (p.steps || []).length;
  return `<tr>
    <td>${esc(p.title)}<br><span class="muted small">${esc(p.template)}${p.visibility === "private" ? " · private" : ""}</span></td>
    <td>${esc(LEVEL[p.level] || p.level)}<br><span class="muted small">${esc(p.ownerName || "")}</span></td>
    <td>${esc(STATUS[p.status] || p.status)}${p.overdue ? ' <span class="muted small">(overdue)</span>' : ""}</td>
    <td>${num(p.progress || 0)}%<br><span class="muted small">${num(counts.done || 0)} of ${num(steps)} steps${counts.stalled ? `, ${num(counts.stalled)} stalled` : ""}</span></td>
    <td>${esc(SOURCE[p.source] || p.source)}</td>
    <td>${p.createdAt ? esc(rel(p.createdAt)) : ""}</td>
  </tr>`;
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: "Projects", href: "#projects" }]);
  const data = await getJSON("/api/projects");
  const c = data.coordinator || {};
  const projects = data.projects || [];
  const open = projects.filter((p) => !["done", "failed", "cancelled"].includes(p.status));
  const finished = projects.filter((p) => ["done", "failed", "cancelled"].includes(p.status));
  const caps = data.caps || {};
  const last = c.last || {};
  $("view").innerHTML = `${pageHead("list", "Projects", "What fleets, corporations and alliances are working toward, step by step.", devToggle(prefs().developer))}
    ${headline(data)}
    <div class="stats">
      ${stat("Under way", num(open.filter((p) => p.status === "active").length), "", "", "list")}
      ${stat("Waiting for room", num(open.filter((p) => p.status === "queued").length), "over the caps", "", "clock")}
      ${stat("Finished", num(finished.length), "", "", "history")}
      ${stat("Room left", num((last.room && last.room.projects) ?? (caps.server && caps.server.projects) ?? 0), `of ${num((caps.server && caps.server.projects) || 0)} projects`, "", "layers")}
    </div>
    ${panel("list", "Open projects", "Private ones are marked; only this page shows them.", open.length
      ? table(["Project", "Owner", "State", "Progress", "Started by", "Created"], open.map(projectRow))
      : emptyState("list", "No open projects", "Nothing for the coordinator to do yet."))}
    ${finished.length ? panel("history", "Finished", "The most recent.", table(["Project", "Owner", "State", "Progress", "Started by", "Created"], finished.slice(0, 50).map(projectRow))) : ""}
    <p class="muted small">Caps: a fleet runs 1 project; a corporation ${num((caps.corporation || {}).public || 0)} public and ${num((caps.corporation || {}).private || 0)} private; an alliance ${num((caps.alliance || {}).public || 0)} public and ${num((caps.alliance || {}).private || 0)} private. Your own projects don't count. Project clocks pause while the server is down and for the first hour after a start.</p>
    <p class="muted small">For the love of the Emperor, please open an issue on the linked GitHub if something is not working as intended, rather than reporting it in Discord.</p>
    ${prefs().developer ? devBlock("Coordinator", c) + devBlock("Projects", projects.slice(0, 50)) : ""}`;
}
