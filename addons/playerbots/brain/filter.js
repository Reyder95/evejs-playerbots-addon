"use strict";

// Last check on every model-written line before a bot says it. Swearing and
// insults pass; slurs do not. A line that matches is dropped and the bot uses
// a built-in line instead. Extra patterns, one regular expression per line,
// can be added in BRAIN_BLOCKLIST_FILE.

const fs = require("node:fs");

// Slur stems with common letter swaps (written as patterns, not words).
const BUILT_IN = [
  "n[i1!|][gq]{2,}(?:[e3]r|[a@]h?|uh|az|s)?",
  "f[a@4][gq]{1,2}(?:[o0]t|[i1]t|s)?\\b",
  "r[e3]t[a@4]rd",
  "k[i1y]k[e3]s?\\b",
  "sp[i1]c[sk]?\\b",
  "ch[i1]nks?\\b",
  "tr[a@4]nn(?:y|[i1][e3]s?)",
  "w[e3]tb[a@4]cks?",
  "g[o0]{2}ks?\\b",
  "c[o0]{2}ns?\\b",
  "d[y][k]{1,2}[e3]s?\\b",
];

function load() {
  const patterns = [...BUILT_IN];
  const file = process.env.BRAIN_BLOCKLIST_FILE;
  if (file) {
    try {
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) patterns.push(trimmed);
      }
    } catch (_) { /* no extra list */ }
  }
  return patterns.map((pattern) => {
    try { return new RegExp(`\\b${pattern}`, "i"); } catch (_) { return null; }
  }).filter(Boolean);
}

const PATTERNS = load();

function allowed(text) {
  const value = String(text || "");
  return !PATTERNS.some((pattern) => pattern.test(value));
}

module.exports = { allowed };
