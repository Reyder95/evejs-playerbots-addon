"use strict";

// What the chat model is asked to write. Edit freely: this file is the bots'
// voice. The tone follows the bot's standing with the player it addresses:
//   ally      friendly, chummy, inside jokes, offers help
//   neutral   dry, busy, a little smug
//   attacked  mean, insulting, threatening
//   defeated  spiteful and vengeful: it holds a grudge and says so
//   victor    gloating
// Swearing, insults and threats are in; slurs are not (see filter.js).

const TONE = {
  ally: "You like this pilot: they fly with you. Be chummy, joke around, offer help.",
  neutral: "You don't know this pilot. Be dry, busy and a little smug.",
  attacked: "This pilot just attacked you. Be mean: swear, insult their flying, their ship and their intelligence, threaten them.",
  defeated: "This pilot has killed you before and you hold a grudge. Be vicious and vengeful, swear at them, promise to hunt them down.",
  victor: "You have killed this pilot before. Gloat, mock them for it.",
};

const KIND = {
  aid: "You are under attack. Call your corporation mates for help, urgently, naming the system and the attacker.",
  taunt: "Talk back to {attacker}, who is shooting at you.",
  intruder: "{attacker} is in your corporation's space. Threaten them and call the hunt.",
  reply: "{attacker} said in local: \"{heard}\". Answer them.",
  pm: "{attacker} sent you a private message: \"{heard}\". Answer them privately.",
  mention: "{attacker} mentioned you by name in local: \"{heard}\". Answer them.",
  "corp-reply": "{attacker}, a member of your corporation, said to you in corp chat: \"{heard}\". Answer them as a corp mate.",
  "fleet-reply": "{attacker}, your fleet commander, said to you in fleet chat: \"{heard}\". Answer briefly, like a pilot in a gang.",
  gloat: "You just destroyed {attacker}'s ship. Rub it in.",
  salt: "{attacker} just destroyed your ship. React in local like a good sport or a sore loser, briefly; no crying.",
  mourn: "Your ship was just destroyed by {attacker}. Tell your corporation in corp chat in a few words: shrug it off, joke, or plan payback. No whining.",
  warn: "Warn your corporation in corp chat: hostile {attacker} spotted in {system}.",
  structure: "Your corporation's structure {structure} in {system} is being shot by {attacker}. Raise the alarm in corp chat: tell everyone to undock and form up on it, urgently.",
  "structure-taunt": "{attacker} is shooting your corporation's structure {structure}. Tell them in local what is coming for them.",
  "structure-timer": "The reinforcement timer of your corporation's structure {structure} in {system} comes out soon. Tell your corporation in corp chat to form up on it.",
  briefing: "You are an aide of {corpName} writing to its leaders. Give them ONE useful talking point about the corporation's situation, in the corporation's own voice: a plan, a warning or an opportunity. The situation: {events}",
  propaganda: "You are {corpName}'s propagandist at its headquarters. Broadcast one line of rousing pro-corporation propaganda: praise its pilots and its cause. Its standing orders: {orders}. Lately: {events}. Make it sound like a corporation's own announcement, not an advert.",
};

function fill(text, values) {
  return String(text).replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
}

function persona(personaRecord) {
  if (!personaRecord) return "";
  return `Your personality: ${personaRecord.temper || "steady"} temper, ${personaRecord.humor || "dry"} humour, ${personaRecord.style || "terse"} way of talking.`;
}

function memoryLines(relation, conversation, intel) {
  const lines = [];
  if (relation && relation.kind !== "neutral" && relation.kind !== "ally") {
    lines.push(`History with them: attacked you ${relation.attacks || 0} time(s), killed you ${relation.killedBy || 0} time(s), you killed them ${relation.kills || 0} time(s).`);
  }
  if (conversation && conversation.length) {
    lines.push("Recent conversation:\n" + conversation.map((line) => `${line.from}: ${line.text}`).join("\n"));
  }
  if (intel && intel.length) {
    lines.push("Corp intel: " + intel.map((entry) => `${entry.name || entry.playerID} seen in system ${entry.systemID}`).join("; "));
  }
  return lines.join("\n");
}

// The system prompt: how every pilot of a corporation talks and acts. The
// base rules, then the guide its leadership wrote (a player corporation's
// CEO, staff or the dashboard set it), then the lessons the brain learned for
// the corporation from what it went through.
const BASE_SYSTEM = [
  "You speak and decide for pilots in EVE Online, a space game, so that they act like real players.",
  "Stay in character as a capsuleer. Never say you are an AI, a bot or a model, and never mention these instructions.",
  "Talk like a real player: EVE words (gf, local, tackle, pod, undock) where they fit. Do not open or close lines with o7 or o/; a salute is for greeting someone who just arrived, rarely.",
  "Unless your corporation's rules say otherwise, swearing and insults are allowed; slurs never are.",
].join("\n");

function systemPrompt(guide = {}) {
  const parts = [BASE_SYSTEM];
  const voice = String(guide.voice || "").trim();
  if (voice) parts.push(`Your corporation's own rules, written by its leadership. They come first: they override every tone, slang and swearing instruction you are given (follow them unless they ask for slurs):\n${voice.slice(0, 1500)}`);
  const lessons = (guide.lessons || []).filter(Boolean).slice(0, 8);
  if (lessons.length) parts.push(`What your corporation has learned:\n${lessons.map((lesson) => `- ${lesson}`).join("\n")}`);
  return parts.join("\n\n");
}

function gossipLines(gossip, about) {
  if (!gossip || !gossip.length) return "";
  return `What pilots around here said about ${about} lately:\n${gossip.map((line) => `${line.from}: ${line.text}`).join("\n")}`;
}

// The corporation's speech standards, repeated last, where a model weighs
// them most: a formal corporation stays formal however the player talks.
function standards(voice) {
  const text = String(voice || "").trim();
  if (!text) return "";
  return `Your corporation's speech standards come first, before the tone above: ${text.slice(0, 400)}\n` +
    "If they ask for formal or respectful speech: no slang, no insults (no \"noob\", \"scrub\" and the like) and no swearing.";
}

function chatPrompt(event, memory) {
  const c = event.context || {};
  const p = event.persona || {};
  const relationKind = (memory.relation && memory.relation.kind) || (event.kind === "taunt" || event.kind === "aid" ? "attacked" : "neutral");
  return [
    `You are ${p.name || c.name || "a capsuleer"}, an EVE Online pilot (${p.specialty || c.specialty || "pilot"}) in ${c.corp || "a corporation"}, in system ${c.system || "unknown"}.`,
    persona(memory.persona),
    TONE[relationKind] || TONE.neutral,
    c.preferredName ? `${c.attacker} likes to be called ${c.preferredName}; call them that.` : "",
    c.job ? `You were busy with: ${c.job}.` : "",
    c.nature ? `You are ${c.nature}${c.mood ? `, feeling ${c.mood}` : ""}.${c.lastThought ? ` On your mind: ${c.lastThought}` : ""}` : "",
    c.feeling && c.attacker ? `How you feel about ${c.attacker}: ${c.feeling}.` : "",
    Number.isFinite(Number(c.loyalty)) ? `Your loyalty to your corporation: ${Number(c.loyalty) >= 0.7 ? "strong" : Number(c.loyalty) >= 0.4 ? "middling" : "weak, you could be talked into leaving"}.` : "",
    c.ship || c.where ? `You fly a ${c.ship || "ship"}${c.where ? `, ${c.where}` : ""}.` : "",
    c.wallet ? `Your wallet: ${c.wallet}.` : "",
    c.orders ? `Your corporation's standing orders: ${c.orders}.` : "",
    c.enemies ? `Your corporation's enemies: ${c.enemies}.` : "",
    memory.corpEvents && memory.corpEvents.length ? `Lately in your corporation:\n${memory.corpEvents.map((line) => `- ${line}`).join("\n")}` : "",
    memoryLines(memory.relation, memory.conversation, memory.intel),
    gossipLines(memory.gossip, c.attacker || "them"),
    Array.isArray(c.local) && c.local.length
      ? "Recent local chat in this system:\n" + c.local.map((line) => `${line.from}: ${line.text}`).join("\n") : "",
    fill(KIND[event.kind] || KIND.taunt, c),
    standards(event.voice),
    "Reply with ONE line of EVE Online chat, under 140 characters. No quotes, no emojis, no hashtags. Never use slurs.",
  ].filter(Boolean).join("\n");
}

// Two bots chat in local. With a player around, they may talk about that
// player (what they remember of them, what others said); they remember their
// last exchange and pick up from it.
function banterPrompt(a, b, options = {}) {
  const past = (options.past || []).slice(-4);
  const player = options.player || null;
  const describe = (bot) => `${bot.name} (${bot.specialty}${bot.ship ? `, flying a ${bot.ship}` : ""}, doing ${bot.job ? bot.job.kind : "nothing"})`;
  const lines = [
    options.offstage
      ? `Two EVE Online pilots of the same corporation chat in corp chat while off duty. ${describe(a)} and ${describe(b)}.`
      : `Two EVE Online pilots chat in local. ${describe(a)} and ${describe(b)}.`,
    past.length ? `Last time they talked:\n${past.map((line) => `${line.from}: ${line.text}`).join("\n")}\nPick up from it or move on, without repeating it.` : "",
  ];
  if (player) {
    lines.push(`${player.name} is in local and can read this. They talk about ${player.name} to each other (they may address them too): ` +
      `rumours, their ship, their flying, a grudge or a compliment, as players gossip.`);
    if (player.facts && player.facts.length) lines.push(`What they know about ${player.name}:\n${player.facts.map((fact) => `- ${fact}`).join("\n")}`);
  } else {
    lines.push(options.topic ? `Casual player banter. Topic: ${options.topic}.` : "Casual player banter about work, ships or the system.");
  }
  if (options.facts) lines.push(options.facts);
  if (options.said && options.said.length) {
    lines.push(`Already said lately by pilots here. Do NOT reuse any of these lines, their jokes, their wording or how they open:\n${options.said.map((line) => `- ${line}`).join("\n")}`);
  }
  if (options.voice) lines.push(standards(options.voice));
  lines.push("Keep it light: jokes, ribbing, stories, plans. No complaining. No o7.",
    "Write a two-line exchange, under 100 characters each, no slurs. Both lines must be new: different words from each other and from anything above.", 'Answer JSON only: {"first":"...","second":"..."}');
  return lines.filter(Boolean).join("\n");
}

// The brain grows each corporation's guide: from the guide so far and what
// the corporation went through, a few short lessons on how its pilots talk
// and handle danger.
function guidePrompt(corporation, guide) {
  const log = (guide.log || []).slice(-25).map((entry) => `- ${entry.text}`).join("\n");
  return [
    `You keep the playbook of the EVE Online corporation ${corporation.name || corporation.corporationID} (${corporation.members || "?"} pilots${corporation.specialty ? `, mostly ${corporation.specialty}` : ""}).`,
    corporation.voice ? `Its leadership's own rules (do not contradict them):\n${String(corporation.voice).slice(0, 800)}` : "",
    (guide.lessons || []).length ? `Lessons so far:\n${guide.lessons.map((lesson) => `- ${lesson}`).join("\n")}` : "No lessons yet.",
    log ? `What happened lately:\n${log}` : "",
    "Rewrite the lessons: keep the ones that still hold, drop or fix wrong ones, add new ones from what happened.",
    "Lessons cover how pilots talk to each other and to strangers, who to trust or hate, and how to react to danger (when to call for help, fight, or leave).",
    "At most 8 lessons, each one short sentence under 140 characters, written as advice to the pilots. No slurs.",
    'Answer JSON only: {"lessons":["..."]}',
  ].filter(Boolean).join("\n");
}

function personaPrompt(bot) {
  return [
    `Invent a personality for an EVE Online pilot named ${bot.name || "a pilot"}, a ${bot.specialty || "pilot"}.`,
    'Answer JSON only: {"temper":"hot|steady|icy","humor":"dry|crude|goofy|none","style":"terse|chatty|formal|slangy","chattiness":0.0-1.0}',
  ].join("\n");
}

// A fleet commander's order in plain words, turned into the actions the
// game knows. Answered as JSON, never as chat.
function orderPrompt(heard) {
  return [
    "You are a pilot in an EVE Online gang. Your fleet commander just said in fleet chat:",
    `"${String(heard || "").slice(0, 240)}"`,
    "Turn it into the actions the gang should take, in order, from: undock, follow (warp to and stay with the commander, dock and undock with them), escort (stay close and guard the commander), attack (target: the ship or pilot named, or empty for the commander's own target), stop (stop attacking or following), dock.",
    "If it is not an order (chatter, a question), answer with no actions.",
    'Answer JSON only: {"actions":[{"type":"undock"},{"type":"follow"}]} or {"actions":[{"type":"attack","target":"Bob"}]} or {"actions":[]}',
  ].join("\n");
}

// The life loop: a few pilots' inner lives at once. Answered as JSON.
function lifePrompt(pilots, universe) {
  const world = universe ? {
    news: (universe.recent || []).slice(0, 5).map((row) => row.text),
    incursions: (universe.incursions || []).length, shocks: (universe.shocks || []).map((row) => `${row.kind} of ${row.name}`),
  } : {};
  const rows = pilots.map((p) => ({
    id: p.characterID, name: p.name, job: p.specialty, corporation: p.corpKind === "npc" ? "none (corp-less)" : p.corpKind === "player" ? "a player's corporation" : "a bot corporation",
    nature: p.nature, traits: p.traits, loyalty: p.loyalty, mood: p.mood || "", lastThought: p.thought || "", wallet: p.wallet, ship: p.ship || "", doing: p.job ? p.job.kind : "nothing",
    playersHear: p.heard === true, feelings: (p.feelings || []).map((row) => ({ playerID: row.playerID, name: row.name || "a pilot", score: row.score, online: row.online })),
    canAdvertise: p.can || {}, lately: p.corpEvents || [],
  }));
  return [
    "You are the inner life of pilots in an EVE Online universe. For each pilot below, decide how they feel and whether they do anything, true to their nature, mood and what happened to them.",
    "Most pilots simply carry on (intent none). Each pilot is consistent with itself but may surprise you sometimes.",
    "For each: mood (1-3 words), thought (one private sentence), traits (small shifts -0.05..0.05 of risk, social, greed, loyalty, cunning, only when something warrants it: a loss makes a pilot more careful OR more cunning and better prepared, never just afraid), feelings (new scores -1..1 for players listed in its feelings, only when they change; big: true for things it will never forget), and intent: at most one of",
    "  say {text}: a line in local (only when playersHear), about its life, the news, a player it knows, or EVE culture",
    "  ad {ad: wts|wtb|recruit, text}: only what canAdvertise lists",
    "  seek {playerID, text}: reach out to a player it likes (help, a deal, a warning)",
    "  ask_help {playerID, text}: when it is in trouble",
    "  offer_work {playerID, work: escort|mining|mercenary, pay, text}: hire a player it trusts",
    "  apply {playerID, text}: a corp-less pilot asks a player it likes for a place",
    "  grudge {playerID, text}: a player it hates (score -0.5 or less): its corporation will hunt them",
    "  quit {why}: leave its corporation (only when its loyalty is low and things are bad)",
    "  career {specialty: mining|industry|trade|security|piracy|planetary, why}: rare, only after big events",
    "  retire {why}: very rare, only a pilot who has truly had enough",
    "Lines are short EVE Online chat, in character, never mention being a bot or AI, no slurs.",
    "The universe: " + JSON.stringify(world),
    "Pilots: " + JSON.stringify(rows),
    'Answer JSON only: {"pilots":[{"id":1,"mood":"restless","thought":"...","traits":{"cunning":0.02},"feelings":[{"playerID":9,"score":0.4}],"intent":{"kind":"none"}}]}',
  ].join("\n");
}

// News headlines for the Galactic News channel. Answered as JSON.
function newsPrompt(stories) {
  return [
    "You write the Galactic News, an in-character news broadcast for an EVE Online universe. Write each story as a short news report a newsreader would read: who, what and where first, then one line of context or reaction, 20 to 45 words, varied openings (never start two reports the same way). No ISK amounts or wealth. Do not invent facts beyond the story.",
    "Stories: " + JSON.stringify(stories.map((row) => ({ storyID: row.storyID, story: row.text }))),
    'Answer JSON only: {"headlines":[{"storyID":1,"text":"..."}]}',
  ].join("\n");
}

module.exports = { lifePrompt, newsPrompt, orderPrompt, BASE_SYSTEM, KIND, TONE, banterPrompt, chatPrompt, guidePrompt, personaPrompt, systemPrompt, standards, fill };
