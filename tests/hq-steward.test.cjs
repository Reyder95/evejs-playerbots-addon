"use strict";

// The HQ steward: one industry or trade pilot per bot corporation, kept by
// the director at the HQ; events move its next propaganda broadcast up.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const steward = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotHqStewardRuntime.js"));

function stub(members) {
  const d = steward._testing.deps;
  const saved = { ...d };
  d.bots = () => ({ getPlanningRoster: () => members, getBotByCharacterID: (id) => members.find((bot) => bot.characterID === id) || null });
  d.orders = () => ({ managedSpecialty: (id) => (id === 1 ? "industry" : ""), getOrders: () => [] });
  steward._testing.reset();
  return () => Object.assign(d, saved);
}

test("one steward per bot corporation, from a job it has more than one pilot in; none for player corporations", () => {
  const members = [
    { characterID: 10, corporationID: 1, specialty: "security" },
    { characterID: 11, corporationID: 1, specialty: "industry" },
    { characterID: 12, corporationID: 1, specialty: "industry" },
    { characterID: 13, corporationID: 1, specialty: "trade" },
    { characterID: 14, corporationID: 1, specialty: "planetary" },
    ...[20, 21, 22, 23, 24].map((id) => ({ characterID: id, corporationID: 2, specialty: "industry" })),
  ];
  const restore = stub(members);
  try {
    steward._testing.choose(Date.now());
    assert.equal(steward.stewardOf(1), 11);
    assert.equal(steward.stewardOf(2), 0, "a player corporation gets no steward");
    assert.equal(steward.isSteward(11), true);
    assert.equal(steward.isSteward(13), false, "the only trader keeps trading");
  } finally { restore(); }
});

test("a kill or a war moves the next broadcast up, no sooner than five minutes after the last", () => {
  const members = [11, 12, 13, 14, 15].map((id) => ({ characterID: id, corporationID: 1, specialty: "industry" }));
  const restore = stub(members);
  try {
    steward._testing.choose(Date.now());
    const note = steward._testing.noteFor(1);
    note.spokeAt = Date.now();
    note.nextSpeakAt = Date.now() + 40 * 60_000;
    assert.equal(steward.onCorpEvent(1, "we scored a kill"), true);
    assert.ok(note.nextSpeakAt <= Date.now() + 5 * 60_000 + 50);
    assert.deepEqual(note.events, ["we scored a kill"]);
    assert.equal(steward.onCorpEvent(2, "not ours"), false);
  } finally { restore(); }
});

// Famous science-fiction names roll a guide in that company's own voice,
// and every bot corporation's guide can be cleared and re-rolled at once.
{
  const { test: personaTest } = require("node:test");
  const personaAssert = require("node:assert/strict");
  const personaPath = require("node:path");
  const personaFs = require("node:fs");
  const overlay = personaPath.join(__dirname, "../integration/server/server/src/services/playerbots");
  personaTest("corporation guides follow the personality of a famous name", () => {
    const roll = require(personaPath.join(overlay, "playerBotCorpVoiceRollRuntime.js"));
    const names = require(personaPath.join(overlay, "playerBotSciFiCorporationNames.js")).NAMES;
    personaAssert.deepEqual(names.filter((name) => !roll.personaOf(name)), [], "every default name has a personality");
    const voice = (name, n = 0) => roll.rollVoice(name, n);
    personaAssert.equal(voice("Aperture Science").kind, "science");
    personaAssert.match(voice("Aperture Science").text, /science-first/);
    personaAssert.equal(voice("Tyrell Corporation").kind, "corporate");
    personaAssert.equal(voice("Buy n Large").kind, "corporate");
    personaAssert.match(voice("Buy n Large").text, /megastore cheer/);
    personaAssert.match(voice("Omni Consumer Products").text, /pro-cop/);
    // The personality stays through every re-roll; the rest of the guide varies.
    const rolls = new Set([0, 1, 2, 3, 4, 5].map((n) => voice("Omni Consumer Products", n).text));
    personaAssert.ok(rolls.size > 1);
    for (const text of rolls) personaAssert.match(text, /^Brash, all-American pro-cop bravado/);
    // Names nobody has heard of still read by their words.
    personaAssert.equal(voice("Halcyon Biolabs").kind, "science");
    personaAssert.equal(voice("Redwater Raiders").kind, "crude");
    personaAssert.ok(voice("Aperture Science").text.length <= 1200);
  });
  personaTest("clear and re-roll all is a dashboard action for bot corporations only", () => {
    const commands = personaFs.readFileSync(personaPath.join(overlay, "playerBotCorpCommands.js"), "utf8");
    personaAssert.match(commands, /"voices-fill", "voices-reroll"/);
    personaAssert.match(commands, /if \(name === "voices-reroll"\) \{[\s\S]{0,600}rollCorporationVoice\(corporationID, roll, \{ save: false \}\)[\s\S]{0,200}corpVoice\(\)\.flush\(\)/);
    personaAssert.match(commands, /if \(!orders\.managedSpecialty\(corporationID\)\) return \{ success: false, message: "Rolled guides are for bot corporations only/);
  });
}
