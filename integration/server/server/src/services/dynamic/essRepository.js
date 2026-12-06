"use strict";

// ESS owns banks and settlement intents; wallet and item receipts stay with
// their respective authorities. Always read detached state across an await.
const { createTableRepository } = require("../../gameStore/tableRepository");
const repository = createTableRepository("service:dynamic");
const TABLE_NAME = "dynamicResourceRuntime";
function check(result) {
  if (!result?.success) throw new Error(result?.errorMsg || "ESS_STORE_FAILED");
  return result.data;
}
function read() {
  repository.ensureTable(TABLE_NAME);
  return { version: 1, systems: {}, funding: {}, settlements: {}, unlocks: {}, losses: {}, ...structuredClone(check(repository.read(TABLE_NAME, "/")) || {}) };
}
function write(next) {
  check(repository.write(TABLE_NAME, "/", next));
}
function mutate(callback) {
  const next = read();
  const result = callback(next);
  write(next);
  return result;
}
// One system's bank, detached (evejs-performance): read() copies every
// system's bank, and a scene lookup only wants its own.
function readSystem(solarSystemID) {
  repository.ensureTable(TABLE_NAME);
  const root = check(repository.read(TABLE_NAME, "/")) || {};
  const source = root.systems && root.systems[String(solarSystemID)];
  return source ? structuredClone(source) : null;
}
module.exports = { TABLE_NAME, read, readSystem, write, mutate, check };
