"use strict";

// The slur check for words players give the bots to say: names players ask
// to be called, and corporation guides. It is the brain add-on's own filter
// (addons/playerbots/brain/filter.js, never removed), found next to the
// server in both the Docker and the native layout. When it cannot be found
// nothing passes: a player-chosen word is never spoken unchecked.

const path = require("node:path");

const CANDIDATES = [
  // Installed: <EveJS>/server/src/services/playerbots -> <EveJS>/addons/...
  path.resolve(__dirname, "../../../../addons/playerbots/brain/filter.js"),
  // This repository: integration/server/server/src/services/playerbots.
  path.resolve(__dirname, "../../../../../../addons/playerbots/brain/filter.js"),
];

let loaded;
function filter() {
  if (loaded !== undefined) return loaded;
  loaded = null;
  for (const file of CANDIDATES) {
    try {
      const candidate = require(file);
      if (candidate && typeof candidate.allowed === "function") { loaded = candidate; break; }
    } catch (_) { /* next layout */ }
  }
  return loaded;
}

function available() {
  return Boolean(filter());
}

function allowed(text) {
  const check = filter();
  if (!check) return false;
  try { return check.allowed(String(text || "")) === true; } catch (_) { return false; }
}

module.exports = { allowed, available, _testing: { CANDIDATES, set(value) { loaded = value; }, reset() { loaded = undefined; } } };
