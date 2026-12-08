"use strict";

// Feature log: one tagged line per event, rate-limited per feature, and a
// summary of the counts for the overnight review.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

const lines = [];
const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (/utils[\\/]logger$/.test(request)) return { info: (line) => lines.push(line), warn: (line) => lines.push(line) };
  return realLoad.call(this, request, parent, isMain);
};
const featureLog = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotFeatureLog.js"));

test("events are tagged, counted, rate-limited and summarized", () => {
  featureLog._testing.reset();
  lines.length = 0;
  featureLog.note("corp-market", "open", "corporation 10 at 60000001");
  assert.equal(lines[0], "[PlayerBots] [Feature:corp-market] open: corporation 10 at 60000001");
  for (let i = 0; i < 40; i += 1) featureLog.note("mining", "laser-skip", `#${i}`);
  assert.equal(lines.filter((line) => line.includes("[Feature:mining]")).length, 30, "30 lines a minute per feature");
  featureLog.summarize();
  const summary = JSON.parse(lines.at(-1).replace("[PlayerBots] [FeatureSummary] ", ""));
  assert.equal(summary.mining["laser-skip"], 40);
  assert.equal(summary.mining["(not logged, rate limit)"], 10);
  assert.equal(summary["corp-market"].open, 1);
});
