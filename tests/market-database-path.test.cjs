"use strict";

// In Docker the server must read the database the market daemon serves
// (docker/market-server.toml), not the host-side default the local config names.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveMarketDatabase } = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotMarketDatabase.js"));

test("the compose override points the server at the Docker daemon's own market config", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "market-path-"));
  try {
    fs.mkdirSync(path.join(root, "docker"));
    fs.mkdirSync(path.join(root, "externalservices/market-server/config"), { recursive: true });
    fs.writeFileSync(path.join(root, "docker/market-server.toml"), '[storage]\ndatabase_path = "/var/lib/evejs/market/market.sqlite"\n');
    fs.writeFileSync(path.join(root, "externalservices/market-server/config/market-server.local.toml"), '[storage]\ndatabase_path = "data/generated/market.sqlite"\n');
    assert.equal(resolveMarketDatabase(root, {}), path.join(root, "externalservices/market-server/data/generated/market.sqlite"), "without the setting: the host default");
    assert.equal(resolveMarketDatabase(root, { EVEJS_PLAYERBOTS_MARKET_CONFIG: path.join(root, "docker/market-server.toml") }), "/var/lib/evejs/market/market.sqlite");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  const override = fs.readFileSync(path.join(__dirname, "../addons/playerbots/compose.override.yaml"), "utf8");
  assert.match(override, /EVEJS_PLAYERBOTS_MARKET_CONFIG: \$\{EVEJS_PLAYERBOTS_MARKET_CONFIG:-\/app\/docker\/market-server\.toml\}/);
});
