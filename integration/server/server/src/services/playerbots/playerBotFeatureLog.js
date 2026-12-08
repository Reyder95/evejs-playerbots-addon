"use strict";

// One log line per feature event, for the overnight review (Luna,
// 2026-12-07): `[PlayerBots] [Feature:<name>] <event>: <text>`, plus a
// summary of every feature's counts every SUMMARY_MS:
// `[PlayerBots] [FeatureSummary] {"corp-market":{"opened":3,...},...}`.
// Each feature writes at most PER_MINUTE lines a minute; the rest are only
// counted (the summary says how many were held back), so a busy feature never
// floods the log or slows the game thread.

const SUMMARY_MS = 30 * 60_000;
const PER_MINUTE = 30;
const counts = new Map(); // feature -> Map(event -> count)
const minute = new Map(); // feature -> { at, lines, held }
let lastSummaryAt = Date.now();
// Gauges: numbers read at summary time (scene and bot-session counts), so the
// overnight review sees them trend. name -> () => object
const gauges = new Map();

function gauge(name, read) {
  if (typeof read === "function") gauges.set(String(name).slice(0, 40), read);
}

function logger() {
  try { return require("../../utils/logger"); } catch (_) { return null; }
}

function count(feature, event) {
  if (!counts.has(feature)) counts.set(feature, new Map());
  const events = counts.get(feature);
  events.set(event, (events.get(event) || 0) + 1);
}

// note("corp-market", "opened", "text", "info" | "warn")
function note(feature, event, text = "", level = "info") {
  const name = String(feature || "misc").slice(0, 40);
  const what = String(event || "event").slice(0, 40);
  count(name, what);
  const now = Date.now();
  const window = minute.get(name) || { at: now, lines: 0, held: 0 };
  if (now - window.at >= 60_000) { window.at = now; window.lines = 0; }
  if (window.lines < PER_MINUTE) {
    window.lines += 1;
    const log = logger();
    try { if (log) log[level === "warn" ? "warn" : "info"](`[PlayerBots] [Feature:${name}] ${what}: ${String(text).slice(0, 300)}`); } catch (_) { /* quiet */ }
  } else {
    window.held += 1;
  }
  minute.set(name, window);
  if (now - lastSummaryAt >= SUMMARY_MS) summarize(now);
}

function snapshot() {
  const out = {};
  for (const [feature, events] of counts) {
    out[feature] = Object.fromEntries(events);
    const held = (minute.get(feature) || {}).held || 0;
    if (held) out[feature]["(not logged, rate limit)"] = held;
  }
  for (const [name, read] of gauges) {
    try { out[`gauge:${name}`] = read(); } catch (_) { /* a gauge is a bonus */ }
  }
  return out;
}

function summarize(now = Date.now()) {
  lastSummaryAt = now;
  const log = logger();
  try { if (log) log.info(`[PlayerBots] [FeatureSummary] ${JSON.stringify(snapshot())}`); } catch (_) { /* quiet */ }
}

// From the director's pass: writes the summary when it is due even on a
// quiet night with no new events.
function maybeSummarize(now = Date.now()) {
  if (now - lastSummaryAt >= SUMMARY_MS) summarize(now);
}

module.exports = { note, gauge, snapshot, summarize, maybeSummarize, _testing: { reset() { counts.clear(); minute.clear(); gauges.clear(); lastSummaryAt = Date.now(); } } };
