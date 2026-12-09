"use strict";

// Luna, 2026-12-08: two security Enforcers came to help her in a belt, used
// only their drones, never fired a gun, and left their drones in space when
// they retreated. Responders now fight through the combat step (guns, tackle,
// drones, orbit at weapons' reach), a gun ship with no drones still fights,
// and a retreating pilot calls its drones home and waits for them a few
// seconds unless it is scrambled or deep in its armor.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../integration/server/server/src/services/playerbots");
const adapter = fs.readFileSync(path.join(root, "playerBotLocalDefenseAdapter.js"), "utf8");
const stepSource = fs.readFileSync(path.join(root, "playerBotCombatStepRuntime.js"), "utf8");

function body(text, start, end) {
  return text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)));
}

test("responders fight through the combat step before any drone-range approach", () => {
  const advance = body(adapter, "async function advance(", "function cancelIncident(");
  const stepAt = advance.indexOf('require("./playerBotCombatStepRuntime").step(bot, event.attackerID)');
  assert.ok(stepAt > 0, "the combat step runs for responders");
  const approachAt = advance.indexOf("space().approach(bot, target.itemID, Math.max(1000, range * 0.6))");
  assert.ok(approachAt > stepAt, "the step comes first");
  assert.match(advance, /const moving = stepped\.handled === true \|\| stepped\.throttled === true;/);
  assert.match(advance, /if \(!moving && active\.length\) \{/, "the drone-range approach only when the step did not move the ship");
  // An unknown drone range no longer means "approach to zero metres".
  assert.match(advance, /Number\(fit\.droneAttackRange\) \|\| 15000/);
  assert.doesNotMatch(advance, /Number\(fit\.droneAttackRange\) \|\| 0/);
});

test("a ship with guns but no drones still fights; firing counts as engaged", () => {
  const advance = body(adapter, "async function advance(", "function cancelIncident(");
  assert.match(advance, /if \(launched\.success\) active = launched\.drones;\s*else if \(!hasWeapons\(modules\)\) \{/);
  assert.match(advance, /const engaged = Number\(stepped\.fired\) > 0 \|\|/);
});

test("a retreating pilot calls its drones home and waits for them only when it can", () => {
  const grace = body(adapter, "function canWaitForDrones(", "// Whether the ship has any gun");
  const can = new Function(`${grace}; return canWaitForDrones;`)();
  assert.equal(can({ conditionState: { shieldCharge: 0, armorDamage: 0.4, damage: 0 } }, {}), true);
  assert.equal(can({ conditionState: { armorDamage: 0.7, damage: 0 } }, {}), false, "deep in its armor");
  assert.equal(can({ conditionState: { armorDamage: 1, damage: 0.1 } }, {}), false, "into the hull");
  assert.equal(can({ conditionState: {} }, { warpScrambleStatus: 1 }), false, "scrambled: it leaves the drones");
  assert.match(adapter, /const DRONE_GRACE_MS = 8000;/);
  const withdraw = body(stepSource, 'if (verdict.action !== "continue") {', "if (isDry(");
  assert.match(withdraw, /deps\.drones\(\)\.commandReturnBay\(attached\.session/, "the combat step recalls drones as it withdraws");
});
