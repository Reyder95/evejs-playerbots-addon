"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Read the native market daemon's storage setting rather than hard-coding a
// second path. Its CLI resolves database_path against externalservices/market-server.
function resolveMarketDatabase(repoRoot, env = process.env) {
  const override = String(env.EVEJS_PLAYERBOTS_MARKET_DB || "").trim();
  if (override) return path.resolve(repoRoot, override);
  const marketRoot = path.join(repoRoot, "externalservices", "market-server");
  const configOverride = String(env.EVEJS_PLAYERBOTS_MARKET_CONFIG || "").trim();
  const configFile = configOverride
    ? path.resolve(repoRoot, configOverride)
    : path.join(marketRoot, "config", "market-server.local.toml");
  if (configOverride || fs.existsSync(configFile)) {
    const source = fs.readFileSync(configFile, "utf8").replace(/^\uFEFF/, "");
    const section = source.match(/^\s*\[storage\]\s*(?:#.*)?$([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/m);
    const setting = section && section[1].match(/^\s*database_path\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?$/m);
    if (!setting) throw new Error("No supported [storage].database_path in " + configFile);
    const value = setting[1].startsWith("'") ? setting[1].slice(1, -1) : JSON.parse(setting[1]);
    if (!value.trim()) throw new Error("Empty market database_path in " + configFile);
    return path.resolve(marketRoot, value);
  }
  const legacy = path.join(env.EVEJS_DATA_ROOT || path.join(repoRoot, "_local"), "market", "market.sqlite");
  if (fs.existsSync(legacy)) return legacy;
  return path.join(marketRoot, "data", "generated", "market.sqlite");
}

function createMarketReader(options) {
  const repoRoot = path.resolve(options.repoRoot);
  const env = options.env || process.env;
  const now = options.now || Date.now;
  const openDatabase = options.openDatabase || ((file) => new (require("node:sqlite").DatabaseSync)(file, { readOnly: true }));
  const warn = options.warn || (() => {});
  let database = null;
  let view = null;
  let failure = null;
  let retryAt = 0;
  let logAt = -Infinity;
  const statements = new Map();

  function close() {
    if (database && database.isOpen !== false) database.close();
    database = view = null;
    statements.clear();
  }

  function open() {
    if (database && database.isOpen !== false) return view;
    if (failure && now() < retryAt) throw failure;
    let pending;
    try {
      const file = resolveMarketDatabase(repoRoot, env);
      pending = openDatabase(file);
      pending.prepare("SELECT order_id, owner_id, state, bid, vol_remaining FROM market_orders LIMIT 0").all();
      pending.prepare("SELECT station_id, type_id, quantity, region_id FROM seed_stock LIMIT 0").all();
      database = pending;
      const isRealSqlite = Boolean(
        database &&
        (database.isRealSqlite === true || database.constructor?.name === "DatabaseSync"),
      );
      statements.clear();
      view = {
        isRealSqlite,
        filePath: !options.openDatabase && isRealSqlite ? file : null,
        prepare(sql) {
          let statement = statements.get(sql);
          if (!statement) {
            statement = database.prepare(sql);
            if (statements.size >= 128) statements.delete(statements.keys().next().value);
            statements.set(sql, statement);
          }
          return statement;
        },
      };
      failure = null;
      return view;
    } catch (error) {
      try { pending?.close(); } catch (_) { /* preserve the original error */ }
      database = view = null;
      failure = error;
      retryAt = now() + 5_000;
      if (now() - logAt >= 30_000) {
        logAt = now();
        // A read-only open of the market's WAL database fails with "unable
        // to open database file" while the market daemon is stopped (it
        // removes its shared-memory file on exit); it opens once the
        // daemon is back.
        if (/unable to open database file/i.test(String(error && error.message))) error.message += " (the market daemon is stopped or still starting)";
        warn(`[PlayerBots] Market planning database unavailable; retry in 5s: ${error.message}`);
      }
      throw error;
    }
  }

  return { open, close };
}

module.exports = { resolveMarketDatabase, createMarketReader };
