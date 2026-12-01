"use strict";

// Out of CPU or powergrid: the shortage is read the way the hold message
// shows it (the space runtime decodes the user error's name), so the fit is
// helped with implants or retired instead of holding on the same error.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const dir = path.resolve(__dirname, "../integration/server/server/src/services/playerbots");
const spacePath = path.join(dir, "playerBotSpaceRuntime.js");
require.cache[spacePath] = {
  id: spacePath, filename: spacePath, loaded: true,
  exports: { describeError: (error) => (error && error.decoded) || String(error && error.message || "") },
};
const { shortageOf } = require(path.join(dir, "playerBotImplantRuntime.js"));

test("shortage: a user error whose name is only in the decoded response", () => {
  const error = new Error("UserError");
  error.machoErrorResponse = { payload: Buffer.from([1, 2, 3]) };
  error.decoded = "NotEnoughCpu";
  assert.equal(shortageOf(error), "cpu");
  assert.equal(shortageOf(Object.assign(new Error("UserError"), { decoded: "NotEnoughPower" })), "power");
  assert.equal(shortageOf(new Error("NOT_ENOUGH_CPU")), "cpu");
  assert.equal(shortageOf(new Error("something else")), null);
});
