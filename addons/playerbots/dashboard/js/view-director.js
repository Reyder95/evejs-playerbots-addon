// Director: the separate process that gives idle bots work. Whether it runs,
// how fast it hands out jobs, the working cap it keeps under server load, the
// mix of jobs, and why bots are left without one. "In space" and "working,
// simulated" are shown apart: bots no player can see work without a ship in
// space.

import { getJSON, postJSON } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, stat, notice } from "./ui.js";
import { loadHistory, populationChart, lineChart } from "./charts.js";

const panel = (iconName, title, text, body) =>
  `<div class="panel"><div class="panel-head"><h2>${icon(iconName)}${esc(title)}</h2><p>${esc(text)}</p></div>${body}</div>`;
const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const ago = (iso) => {
  if (!iso) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return seconds < 90 ? `${seconds}s ago` : `${Math.round(seconds / 60)} min ago`;
};

let timer = null;

export async function render(ctx) {
  ctx.setCrumbs([{ label: "Director", href: "#director" }]);
  const [data, samples] = await Promise.all([getJSON("/api/director"), loadHistory()]);
  const worker = data.worker || {};
  const snapshot = data.snapshot || {};
  const batch = data.lastBatch || {};
  const minute = worker.lastMinute || {};
  const ten = worker.tenMinutes || {};
  const working = Number(snapshot.working) || 0;
  const simulated = Number(snapshot.simulated) || 0;
  const state = !data.enabled ? ["Off", "The in-server director gives out jobs and idle bots rotate online."]
    : data.running ? ["Running", `Process ${data.pid}, up since ${ago(data.startedAt)}; ${data.restarts || 0} restart(s).`]
      : ["Down", `No new jobs until it restarts${data.lastExit ? ` (last exit ${ago(data.lastExit.at)}, code ${data.lastExit.code})` : ""}.`];
  // Settings live on the Settings page (Work: Director process).
  const action = `<a class="btn" href="#settings/work">${icon("settings")}<span>Director settings</span></a>`;
  const kinds = Object.entries(snapshot.kinds || {}).sort((a, b) => b[1] - a[1]);
  const assignedKinds = Object.entries(worker.assignedKinds || {});
  $("view").innerHTML = `${pageHead("target", "Director", "The process that gives idle bots work: pace, working cap, job mix and why bots are left idle.", action)}
    ${notice(`<strong>${esc(state[0])}.</strong> ${esc(state[1])}${data.lastError ? ` Last error: ${esc(data.lastError)}` : ""}`, state[0] === "Running" ? "info" : "")}
    <div class="stats">
      ${stat("Working", num(working), `of ${num(snapshot.roster || 0)} bots`, "", "activity")}
      ${stat("In space", num(data.inSpace || 0), "bots players can see", "", "ship")}
      ${stat("Working, simulated", num(simulated), "far from players, no ship in space", "", "world")}
      ${stat("Online", num(data.online || 0), "holding a session: live work, near players or human-linked", "", "users")}
      ${stat("Working offline", num(snapshot.sleeping || 0), "between steps: docked, simulated or waiting; shown online", "", "moon")}
      ${stat("Working cap", num(worker.cap || 0), "follows server load, up to Work slots", "", "performance")}
    </div>
    <div class="chart-grid">
      ${populationChart(samples)}
      ${lineChart(samples, [
        { key: "tried", label: "Tried", color: "--st-paused" },
        { key: "assigned", label: "Got a job", color: "--st-working", area: true },
        { key: "nothing", label: "Nothing fits", color: "--bad" },
      ], { title: "Director, per minute", sub: "Pilots tried, given a job, and sent away with nothing." })}
    </div>
    <div class="stats">
      ${stat("Living floor", num(snapshot.minWorking || 0), `${num(worker.floorShortfall || 0)} short now`, "", "flag")}
      ${stat("Idle, ready", num(worker.readyIdle || 0), `${num(snapshot.idle || 0)} idle in all`, "", "pause")}
      ${stat("Waiting to retry", num(worker.backingOff || 0), "90 s, doubling on repeat failures", "", "history")}
      ${stat("Tried per tick", num(worker.perTick || 0), `every ${data.tickSeconds || 5} s`, "", "refresh")}
      ${stat("Jobs, last minute", num(minute.assigned || 0), `${num(minute.nothing || 0)} nothing fits · ${num(minute.failed || 0)} failed`, "", "check")}
      ${stat("Jobs, 10 minutes", num(ten.assigned || 0), `${num(ten.skipped || 0)} skipped`, "", "check")}
      ${stat("Holding", num(snapshot.holding || 0), `${num(snapshot.released || 0)} released after 20 min stuck`, "", "pause")}
    </div>
    ${panel("activity", "Last batch", "The last set of bots the process sent and what came of them.", batch.at ? table(["When", "Bots", "Got a job", "Nothing fits", "Failed", "Skipped", "Took"],
      [`<tr><td>${esc(ago(batch.at))}</td><td>${num(batch.size)}</td><td>${num(batch.assigned)}</td><td>${num(batch.nothing)}</td><td>${num(batch.failed)}</td><td>${num(batch.skipped)}</td><td>${num(batch.ms)} ms</td></tr>`])
      : emptyState("activity", "No batch yet", "The first plan comes a few seconds after the process starts."))}
    ${panel("briefcase", "Work now", "Running jobs by kind.", kinds.length ? table(["Kind", "Bots"], kinds.map(([kind, n]) => `<tr><td>${esc(kind)}</td><td>${num(n)}</td></tr>`))
      : emptyState("briefcase", "No jobs running", ""))}
    ${panel("check", "Jobs given, 10 minutes", "What the process handed out.", assignedKinds.length ? table(["Kind", "Jobs"], assignedKinds.map(([kind, n]) => `<tr><td>${esc(kind || "?")}</td><td>${num(n)}</td></tr>`))
      : emptyState("check", "None yet", ""))}
    ${panel("ship", "In space out of sight", `${num(snapshot.unseenTotal || 0)} pilots fly where no player can see them; these jobs and stages still run live there.`, Object.keys(snapshot.unseenInSpace || {}).length ? table(["Job / stage", "Pilots"], Object.entries(snapshot.unseenInSpace).map(([key, n]) => `<tr><td>${esc(key)}</td><td>${num(n)}</td></tr>`))
      : emptyState("ship", "None", "Every pilot out of sight is simulated."))}
    ${panel("layers", "Simulated vs live", "Per job kind and security band: what live runs taught (time, pay, loss rate) and what simulated runs did. Calibrated after 5 live runs; until then pay starts at 70% of the listed value.", (data.calibration || []).length ? table(["Job", "Band", "Live runs", "Live min", "Live ISK", "Live loss", "Sim runs", "Sim min", "Sim ISK", "Sim loss"],
      data.calibration.map((r) => `<tr><td>${esc(r.kind)}${r.calibrated ? "" : " *"}</td><td>${esc(({ high: "High-sec", low: "Low-sec", null: "Null-sec", wormhole: "Wormhole" })[r.band] || r.band)}</td><td>${num(r.liveRuns)}</td><td>${num(r.liveMinutes)}</td><td>${num(r.liveIsk)}</td><td>${(r.liveLossRate * 100).toFixed(1)}%</td><td>${num(r.simRuns)}</td><td>${num(r.simMinutesPerRun)}</td><td>${num(r.simIskPerRun)}</td><td>${(r.simLossRate * 100).toFixed(1)}%</td></tr>`))
      : emptyState("layers", "Nothing yet", "Rows appear as jobs run live or on paper. * not yet calibrated."))}
    ${panel("pause", "Why jobs are holding", "Jobs waiting on something, by kind and reason. One stuck on the same reason for 20 minutes is stopped so the pilot can take other work.", Object.keys(snapshot.holdReasons || {}).length ? table(["Kind: reason", "Jobs"], Object.entries(snapshot.holdReasons).map(([reason, n]) => `<tr><td>${esc(reason)}</td><td>${num(n)}</td></tr>`))
      : emptyState("pause", "Nothing holding", ""))}
    ${panel("alert", "Why bots got nothing", "Most common reasons, last 10 minutes.", (worker.topReasons || []).length ? table(["Reason", "Times"], worker.topReasons.map((r) => `<tr><td>${esc(r.reason)}</td><td>${num(r.n)}</td></tr>`))
      : emptyState("alert", "No misses", ""))}`;
  clearTimeout(timer);
  timer = setTimeout(() => { if (location.hash.startsWith("#director")) render(ctx).catch(() => {}); }, 10_000);
}
