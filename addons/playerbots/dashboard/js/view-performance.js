// Performance: is the server keeping up, and where does its time go?
// A plain verdict first, then four health cards, then what the game thread
// spends its time on in everyday words. The detailed tables are for
// developers (the Developer details switch). Telemetry is read only while
// this page is open.

import { getJSON } from "./api.js";
import { $, esc, num, ms, stat, emptyRow, pageHead, icon, notice, sparkline, verdict, meter, devBlock, devToggle } from "./ui.js";
import { prefs } from "./prefs.js";
import { loadHistory, lineChart } from "./charts.js";

// Recent readings while this page is open, for the trend lines.
const history = { p95: [], cpu: [], heap: [], steps: [] };
function track(key, value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return;
  history[key].push(n);
  if (history[key].length > 30) history[key].shift();
}

const mib = (bytes) => `${num(Math.round(Number(bytes || 0) / 1_048_576))} MiB`;
const pct = (value) => value === null || value === undefined || !Number.isFinite(Number(value)) ? "—" : `${Number(value).toFixed(0)}%`;

// Everyday names for the measured parts of the game thread.
function workLabel(key) {
  const k = String(key);
  if (k.startsWith("scheduler.job.playerbots.industry.cycle-step")) return "Bot jobs (work steps)";
  if (k.startsWith("scheduler.job.playerbots.navigation")) return "Bot travel (route steps)";
  if (k.startsWith("scheduler.job.playerbots.director")) return "Director thinking";
  if (k.startsWith("scheduler.job.")) return `Scheduled: ${k.slice(14)}`;
  if (k.startsWith("director.pass")) return k.includes(".stage.") ? `Director: ${k.split(".stage.")[1]}` : "Director passes";
  if (k.startsWith("autonomy.")) return "Bot upkeep";
  if (k.startsWith("dashboard.")) return "This dashboard";
  return k;
}

function processMetric(processes, id, label) {
  const walk = (nodes) => { for (const n of nodes || []) { if (n.id === id) return n; const found = walk(n.children); if (found) return found; } return null; };
  const node = processes && walk(processes.tree);
  const metric = node && (node.metrics || []).find((m) => m.label === label);
  return metric ? Number(metric.value) : null;
}

// The server's health over the last 24 hours.
function healthCharts(samples) {
  return `<div class="chart-grid">
    ${lineChart(samples, [{ key: "lagP95", label: "Tick lag p95", color: "--bad", area: true }], { title: "Lag, last 24 hours", sub: "How late the event loop runs (p95). Under 500 ms feels smooth.", fmt: (v) => ms(v) })}
    ${lineChart(samples, [{ key: "heapMb", label: "Heap", color: "--violet", area: true }], { title: "Memory, last 24 hours", sub: "JavaScript heap in use. Flat is healthy; a steady climb is a leak.", fmt: (v) => `${num(Math.round(v))} MB` })}
    ${lineChart(samples, [{ key: "sessions", label: "Bot sessions", color: "--st-travelling" }, { key: "humans", label: "Players", color: "--good" }], { title: "Live sessions, last 24 hours", sub: "Bots running as real game sessions, and players online." })}
  </div>`;
}

function html(data, processes, samples = []) {
  const loop = data.eventLoop || {};
  const current = loop.current || {};
  const cpu = data.cpu || {};
  const memory = data.memory || {};
  const gc = (data.gc && data.gc.recent) || {};
  const scene = data.scene || {};
  const scheduler = data.scheduler || {};
  const queue = scheduler.queue || {};
  const lateness = scheduler.lateness || {};
  const tick = data.spaceTick || {};
  const p95 = Number(current.p95Ms) || 0;
  const heapPct = Number(memory.heapUsedOfLimitPercent) || 0;
  const steps = processMetric(processes, "scheduler", "steps/min");
  const lateS = processMetric(processes, "scheduler", "late");
  track("p95", p95);
  track("cpu", cpu.process && cpu.process.totalPercent);
  track("heap", heapPct);
  if (steps !== null) track("steps", steps);

  const problems = [];
  if (p95 > 1_000) problems.push(`the game loop is held up (${ms(p95)} at worst in most moments), so players feel lag`);
  else if (p95 > 250) problems.push(`the game loop is a little slow (${ms(p95)})`);
  if (heapPct > 85) problems.push(`memory is at ${heapPct}% of its limit`);
  if (lateS !== null && lateS > 120) problems.push(`bot work starts ${num(lateS)} s late on average`);
  const head = !problems.length
    ? verdict("good", "Smooth", `The game loop answers in ${ms(p95)}, memory is at ${heapPct}% of its limit${steps !== null ? `, and bots run ${num(steps)} work steps a minute` : ""}.`)
    : verdict(p95 > 1_000 || heapPct > 85 ? "bad" : "warn", p95 > 1_000 ? "Struggling" : "Busy", `${problems.join("; ")}.`.replace(/^./, (c) => c.toUpperCase()));

  const work = Object.entries(data.work || {}).filter(([key]) => !key.includes(".stage."));
  const total = work.reduce((sum, [, row]) => sum + (Number(row.totalMs) || Number(row.averageMs) * Number(row.samples) || 0), 0);
  const top = work.map(([key, row]) => [key, Number(row.totalMs) || Number(row.averageMs) * Number(row.samples) || 0])
    .sort((a, b) => b[1] - a[1]).slice(0, 7);

  const cards = `<div class="stats">
    ${stat("Game loop delay", ms(p95), p95 <= 250 ? "smooth (under 250 ms)" : p95 <= 1000 ? "noticeable" : "players feel lag", p95 <= 250 ? "green" : p95 <= 1000 ? "amber" : "red", "clock", sparkline(history.p95))}
    ${stat("CPU", pct(cpu.process && cpu.process.totalPercent), `game thread ${pct(cpu.mainThread && cpu.mainThread.totalPercent)} of one core`, "cyan", "cpu", sparkline(history.cpu))}
    ${stat("Memory", `${heapPct}%`, `${mib(memory.heapUsedBytes)} of ${mib(memory.heapSizeLimitBytes)}`, heapPct > 85 ? "red" : heapPct > 75 ? "amber" : "violet", "memory", sparkline(history.heap))}
    ${stat("Bot work", steps === null ? "—" : `${num(steps)}/min`, lateS === null ? "steps a minute" : lateS > 120 ? `starting ${num(lateS)} s late` : "starting on time", lateS !== null && lateS > 120 ? "amber" : "green", "briefcase", sparkline(history.steps))}
  </div>`;

  const where = `<div class="panel"><div class="panel-head"><div><h2>${icon("layers")}Where the game thread's time goes</h2><p>Share of measured time in the last few minutes, biggest first</p></div></div>
    <div class="panel-body meters">${top.length ? top.map(([key, value]) => meter(workLabel(key), Math.round(value / 1000), Math.round(total / 1000), { display: `${total ? Math.round(value * 100 / total) : 0}%`, hint: `${num(Math.round(value / 1000))} s of measured time` })).join("") : `<p class="muted">Nothing measured yet.</p>`}</div></div>`;

  const space = `<div class="panel strip">
    <span>${icon("ship", { size: 16 })}Bot ships in space <b>${num(scene.botsInSpace)}</b> in ${num(scene.systemsWithBotsInSpace)} systems</span>
    <span>${icon("alert", { size: 16 })}Long space ticks <b>${num(tick.stalls)}</b> of ${num(tick.ticks)}${tick.longestMs ? ` (longest ${esc(ms(tick.longestMs))})` : ""}</span>
    <span>${icon("memory", { size: 16 })}Garbage collection p95 <b>${esc(ms(gc.p95DurationMs))}</b></span>
  </div>`;

  // Developer details: the full tables.
  const scanned = Boolean(queue.byType);
  const types = [...new Set([...Object.keys(queue.byType || {}), ...Object.keys(lateness)])].sort();
  const allWork = Object.entries(data.work || {}).sort((a, b) => Number(b[1].p95Ms || 0) - Number(a[1].p95Ms || 0)).slice(0, 30);
  const dispatch = scheduler.dispatch;
  const developer = `<div class="dev-only">
    <div class="panel"><div class="panel-head"><div><h2>${icon("clock")}Scheduled work</h2><p>${dispatch ? `${num(dispatch.active)} of ${num(dispatch.maxConcurrent)} slots in use, ${num(dispatch.queued)} waiting. ` : ""}${scanned ? "" : "Queue counts need EVEJS_PLAYER_BOTS_TELEMETRY_QUEUE_SCAN=1; start delay is always measured."}</p></div></div>
      <div class="table-wrap"><table><thead><tr><th>Job type</th><th class="num">Scheduled</th><th class="num">Running</th><th class="num">Due now</th><th class="num">Start delay p95</th><th class="num">Start delay max</th></tr></thead><tbody>
      ${types.map((type) => { const row = (queue.byType || {})[type] || {}; const late = lateness[type] || {}; return `<tr><td class="mono">${esc(type)}</td><td class="num">${scanned ? num(row.scheduled) : "—"}</td><td class="num">${scanned ? num(row.running) : "—"}</td><td class="num">${scanned ? num(row.due) : "—"}</td><td class="num">${late.samples ? esc(ms(late.p95Ms)) : "—"}</td><td class="num">${late.samples ? esc(ms(late.maximumMs)) : "—"}</td></tr>`; }).join("") || emptyRow(6, "No scheduled work has started yet.")}
      </tbody></table></div></div>
    <div class="panel"><div class="panel-head"><div><h2>${icon("cpu")}Every measured pass</h2><p>Slowest first</p></div></div>
      <div class="table-wrap"><table><thead><tr><th>Part</th><th class="num">Runs</th><th class="num">Average</th><th class="num">p95</th><th class="num">Longest</th></tr></thead><tbody>
      ${allWork.map(([name, row]) => `<tr><td class="mono">${esc(name)}</td><td class="num">${num(row.samples)}</td><td class="num">${esc(ms(row.averageMs))}</td><td class="num">${esc(ms(row.p95Ms))}</td><td class="num">${esc(ms(row.maximumMs))}</td></tr>`).join("") || emptyRow(5, "Nothing measured yet.")}
      </tbody></table></div></div>
    <div class="panel"><div class="panel-head"><div><h2>${icon("alert")}Long space ticks</h2></div></div>
      <div class="table-wrap"><table><thead><tr><th>When</th><th class="num">Held for</th><th class="num">Started late</th><th>Slowest systems</th></tr></thead><tbody>
      ${(tick.recent || []).map((row) => `<tr><td>${esc(String(row.at || "").slice(11, 19))}</td><td class="num">${esc(ms(row.durationMs))}</td><td class="num">${esc(ms(row.startedLateMs))}</td><td class="mono">${esc((row.slowestScenes || []).map((s) => `${s.solarSystemID}: ${ms(s.workMs)} (${num(s.botSessions)} bots)`).join(" · "))}</td></tr>`).join("") || emptyRow(4, "No long ticks recorded.")}
      </tbody></table></div></div>
    ${devBlock("Raw telemetry", data)}
  </div>`;

  return `${pageHead("performance", "Performance", "Is the server keeping up, and where does its time go?", devToggle(prefs().developer))}
    ${head}${cards}${healthCharts(samples)}${where}${space}${developer}`;
}

export async function render() {
  try {
    const [data, processes, samples] = await Promise.all([getJSON("/api/telemetry"), getJSON("/api/processes").catch(() => null), loadHistory()]);
    $("view").innerHTML = html(data || {}, processes, samples);
  } catch (error) {
    $("view").innerHTML = `${pageHead("performance", "Performance")}${notice(`Telemetry is unavailable: ${esc(error.message)}`, "error")}`;
  }
}
