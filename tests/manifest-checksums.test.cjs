"use strict";

// The installer refuses files whose checksum differs from
// integration/manifest.json. A source change without a package rebuild
// (tools/playerbots/build-addon-package.py) breaks every install.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "integration/manifest.json"), "utf8"));
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test("every overlay file matches its manifest checksum", () => {
  const stale = Object.entries(manifest.files)
    .filter(([file, entry]) => sha(path.join(root, "integration/server", file)) !== entry.overlaySha256)
    .map(([file]) => file);
  assert.deepEqual(stale, [], "rebuild the package: python3 tools/playerbots/build-addon-package.py");
});

test("every add-on file matches its manifest checksum", () => {
  const stale = Object.entries(manifest.addonFiles)
    .filter(([file, expected]) => fs.existsSync(path.join(root, file)) && sha(path.join(root, file)) !== expected)
    .map(([file]) => file);
  assert.deepEqual(stale, [], "rebuild the package: python3 tools/playerbots/build-addon-package.py");
});
