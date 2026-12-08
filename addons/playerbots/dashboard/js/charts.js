// Charts for changing numbers: line charts over time (with an optional
// reference line such as the living floor), stacked areas (the jobs mix) and
// grouped bars (by day). Plain SVG in the dashboard's colours; hovering a
// chart shows the values at that time.

import { esc, num } from "./ui.js";

const W = 640;
const MAX_POINTS = 240;

// Up to MAX_POINTS evenly spread samples (averaged buckets).
export function thin(samples, max = MAX_POINTS) {
  const rows = Array.isArray(samples) ? samples : [];
  if (rows.length <= max) return rows;
  const size = rows.length / max;
  const out = [];
  for (let i = 0; i < max; i += 1) {
    const bucket = rows.slice(Math.floor(i * size), Math.floor((i + 1) * size));
    if (!bucket.length) continue;
    const last = bucket[bucket.length - 1];
    const row = { ...last };
    for (const key of Object.keys(last)) {
      if (typeof last[key] === "number" && key !== "t") row[key] = bucket.reduce((sum, item) => sum + (Number(item[key]) || 0), 0) / bucket.length;
    }
    out.push(row);
  }
  return out;
}

function clock(t) {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function niceMax(value) {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (value <= step * power) return step * power;
  return 10 * power;
}

const fmtDefault = (value) => num(Math.round(value));

function frame({ height, max, fmt, times }) {
  const grid = [0, 0.5, 1].map((share) => {
    const y = height - 18 - share * (height - 28);
    return `<line class="grid" x1="38" x2="${W}" y1="${y}" y2="${y}"/><text class="tick" x="34" y="${y + 3}" text-anchor="end">${esc(fmt(max * share))}</text>`;
  }).join("");
  const n = times.length;
  const labels = n > 1 ? [0, Math.floor((n - 1) / 2), n - 1].map((index) => {
    const x = 38 + (index / (n - 1)) * (W - 38);
    return `<text class="tick" x="${x}" y="${height - 4}" text-anchor="${index === 0 ? "start" : index === n - 1 ? "end" : "middle"}">${clock(times[index])}</text>`;
  }).join("") : "";
  return grid + labels;
}

function legend(series, last, fmt) {
  return `<div class="chart-legend">${series.map((s) => `<span><i style="background:var(${s.color})"></i>${esc(s.label)} <b>${esc(fmt(Number(last[s.key]) || 0))}</b></span>`).join("")}</div>`;
}

// Data the hover read-out needs, on the svg.
function hoverData(rows, series, fmt) {
  const data = { t: rows.map((row) => row.t), s: series.map((s) => ({ label: s.label, color: s.color, v: rows.map((row) => fmt(Number(row[s.key]) || 0)) })) };
  return esc(JSON.stringify(data));
}

// Lines over time. series: [{ key, label, color: "--css-var", dashed?, area? }].
export function lineChart(samples, series, { height = 170, fmt = fmtDefault, title = "", sub = "", maxAtLeast = 0 } = {}) {
  const rows = thin(samples);
  if (rows.length < 2) return emptyChart(title, sub, height);
  const max = niceMax(Math.max(maxAtLeast, ...rows.flatMap((row) => series.map((s) => Number(row[s.key]) || 0))));
  const x = (index) => 38 + (index / (rows.length - 1)) * (W - 38);
  const y = (value) => height - 18 - (Math.min(value, max) / max) * (height - 28);
  const paths = series.map((s) => {
    const points = rows.map((row, index) => `${index ? "L" : "M"}${x(index).toFixed(1)} ${y(Number(row[s.key]) || 0).toFixed(1)}`).join("");
    const area = s.area ? `<path class="area" style="fill:var(${s.color})" d="${points}L${x(rows.length - 1)} ${height - 18}L38 ${height - 18}Z"/>` : "";
    return `${area}<path class="line${s.dashed ? " dashed" : ""}" style="stroke:var(${s.color})" d="${points}"/>`;
  }).join("");
  return chartBox(title, sub, legend(series, rows[rows.length - 1], fmt),
    `<svg class="chart" viewBox="0 0 ${W} ${height}" preserveAspectRatio="none" data-hover="${hoverData(rows, series, fmt)}">${frame({ height, max, fmt, times: rows.map((row) => row.t) })}${paths}<line class="cursor" x1="-10" x2="-10" y1="0" y2="${height - 18}"/></svg>`);
}

// Stacked areas over time, one band per key of row[field] (the jobs mix).
const BAND_COLORS = ["--st-working", "--st-travelling", "--violet", "--orange", "--warn", "--accent", "--bad", "--st-paused", "--good", "--st-standby"];
export function stackedChart(samples, field, { height = 190, title = "", sub = "", top = 8 } = {}) {
  const rows = thin(samples.map((row) => ({ t: row.t, ...Object.fromEntries(Object.entries(row[field] || {}).map(([key, value]) => [`k:${key}`, Number(value) || 0])) })));
  if (rows.length < 2) return emptyChart(title, sub, height);
  const totals = new Map();
  for (const row of rows) for (const [key, value] of Object.entries(row)) if (key.startsWith("k:")) totals.set(key, (totals.get(key) || 0) + value);
  const keys = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([key]) => key);
  const series = keys.map((key, index) => ({ key, label: key.slice(2), color: BAND_COLORS[index % BAND_COLORS.length] }));
  const max = niceMax(Math.max(...rows.map((row) => keys.reduce((sum, key) => sum + (Number(row[key]) || 0), 0))));
  const x = (index) => 38 + (index / (rows.length - 1)) * (W - 38);
  const y = (value) => height - 18 - (Math.min(value, max) / max) * (height - 28);
  const base = rows.map(() => 0);
  const bands = series.map((s) => {
    const lower = base.slice();
    rows.forEach((row, index) => { base[index] += Number(row[s.key]) || 0; });
    const top = rows.map((row, index) => `${index ? "L" : "M"}${x(index).toFixed(1)} ${y(base[index]).toFixed(1)}`).join("");
    const bottom = rows.map((row, index) => rows.length - 1 - index).map((index) => `L${x(index).toFixed(1)} ${y(lower[index]).toFixed(1)}`).join("");
    return `<path class="band" style="fill:var(${s.color})" d="${top}${bottom}Z"/>`;
  }).join("");
  return chartBox(title, sub, legend(series, rows[rows.length - 1], fmtDefault),
    `<svg class="chart" viewBox="0 0 ${W} ${height}" preserveAspectRatio="none" data-hover="${hoverData(rows, series, fmtDefault)}">${frame({ height, max, fmt: fmtDefault, times: rows.map((row) => row.t) })}${bands}<line class="cursor" x1="-10" x2="-10" y1="0" y2="${height - 18}"/></svg>`);
}

// Grouped bars by label (days). series: [{ key, label, color }].
export function barChart(rows, series, { height = 170, fmt = fmtDefault, title = "", sub = "", labelKey = "label" } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return emptyChart(title, sub, height);
  const max = niceMax(Math.max(...list.flatMap((row) => series.map((s) => Number(row[s.key]) || 0))));
  const slot = (W - 38) / list.length;
  const barW = Math.max(2, (slot * 0.8) / series.length);
  const bars = list.map((row, index) => series.map((s, k) => {
    const value = Number(row[s.key]) || 0;
    const h = (Math.min(value, max) / max) * (height - 28);
    const bx = 38 + index * slot + slot * 0.1 + k * barW;
    return `<rect style="fill:var(${s.color})" x="${bx.toFixed(1)}" y="${(height - 18 - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}"><title>${esc(`${row[labelKey]} · ${s.label}: ${fmt(value)}`)}</title></rect>`;
  }).join("")).join("");
  const grid = [0, 0.5, 1].map((share) => {
    const y = height - 18 - share * (height - 28);
    return `<line class="grid" x1="38" x2="${W}" y1="${y}" y2="${y}"/><text class="tick" x="34" y="${y + 3}" text-anchor="end">${esc(fmt(max * share))}</text>`;
  }).join("");
  const labels = list.map((row, index) => (list.length <= 8 || index % Math.ceil(list.length / 7) === 0)
    ? `<text class="tick" x="${38 + index * slot + slot / 2}" y="${height - 4}" text-anchor="middle">${esc(shortLabel(row[labelKey]))}</text>` : "").join("");
  const last = list[list.length - 1];
  return chartBox(title, sub, legend(series, last, fmt), `<svg class="chart bars" viewBox="0 0 ${W} ${height}" preserveAspectRatio="none">${grid}${bars}${labels}</svg>`);
}

// Days (2026-12-06) shown as 12-06; words cut to fit under a bar.
function shortLabel(value) {
  const text = String(value ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text.slice(5);
  return text.length > 12 ? `${text.slice(0, 11)}…` : text;
}

function chartBox(title, sub, legendHtml, svg) {
  return `<div class="chart-box">${title ? `<div class="chart-head"><h3>${esc(title)}</h3>${sub ? `<p>${esc(sub)}</p>` : ""}</div>` : ""}${legendHtml}${svg}</div>`;
}

function emptyChart(title, sub, height) {
  return chartBox(title, sub, "", `<div class="chart-empty" style="height:${height}px">Collecting data: the graph fills in over the next minutes.</div>`);
}

// One hover read-out for every line and stacked chart on the page.
let tip = null;
export function installChartHover() {
  if (installChartHover.done) return;
  installChartHover.done = true;
  tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  document.body.appendChild(tip);
  document.addEventListener("mousemove", (event) => {
    const svg = event.target && event.target.closest ? event.target.closest("svg.chart[data-hover]") : null;
    if (!svg) { tip.hidden = true; document.querySelectorAll("svg.chart .cursor").forEach((line) => line.setAttribute("x1", "-10") || line.setAttribute("x2", "-10")); return; }
    let data = svg._hover;
    if (!data) { try { data = svg._hover = JSON.parse(svg.dataset.hover); } catch (_) { return; } }
    const box = svg.getBoundingClientRect();
    const viewX = ((event.clientX - box.left) / box.width) * W;
    const n = data.t.length;
    const index = Math.max(0, Math.min(n - 1, Math.round(((viewX - 38) / (W - 38)) * (n - 1))));
    const cx = 38 + (index / Math.max(1, n - 1)) * (W - 38);
    const cursor = svg.querySelector(".cursor");
    if (cursor) { cursor.setAttribute("x1", cx); cursor.setAttribute("x2", cx); }
    tip.innerHTML = `<strong>${clock(data.t[index])}</strong>${data.s.map((s) => `<span><i style="background:var(${s.color})"></i>${esc(s.label)} <b>${esc(s.v[index])}</b></span>`).join("")}`;
    tip.hidden = false;
    const left = Math.min(window.innerWidth - tip.offsetWidth - 8, event.clientX + 14);
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${Math.max(8, event.clientY - tip.offsetHeight - 10)}px`;
  });
}

// The server's last 24 hours (one sample a minute), shared by every page and
// fetched at most every 30 seconds.
let historyCache = { at: 0, data: null, pending: null };
export async function loadHistory() {
  if (historyCache.data && Date.now() - historyCache.at < 30_000) return historyCache.data;
  if (historyCache.pending) return historyCache.pending;
  historyCache.pending = import("./api.js")
    .then(({ getJSON }) => getJSON("/api/history"))
    .then((data) => { historyCache = { at: Date.now(), data: (data && data.samples) || [], pending: null }; return historyCache.data; })
    .catch(() => { historyCache.pending = null; return historyCache.data || []; });
  return historyCache.pending;
}

// The population charts most pages share.
export function populationChart(samples, opts = {}) {
  return lineChart(samples, [
    { key: "online", label: "Online", color: "--st-travelling" },
    { key: "working", label: "Working", color: "--st-working", area: true },
    { key: "inSpace", label: "In space", color: "--violet" },
    { key: "floor", label: "Living floor", color: "--warn", dashed: true },
  ], { title: "Population, last 24 hours", sub: "Online as players see it, pilots working, pilots in space, and the living floor.", ...opts });
}
