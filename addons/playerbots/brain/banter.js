"use strict";

// Banter that holds up: what pilots may claim about the game, and a strict
// memory of what was already said.
//
// - FACTS goes into every banter prompt, so the model talks about ships and
//   space the way the game works.
// - plausible(line) drops a line that claims something no ship or pilot can
//   do (a dreadnought bombarding a planet, walking around a station, ...).
// - The repeat guard keeps the last MAX_LINES banter lines (in the brain's
//   memory, so a restart does not forget them) and refuses a new line that
//   is the same, nearly the same (shared words), reuses a run of four words,
//   or opens the way one of the last OPENERS lines opened.
// - Topics rotate: each exchange is given one, never one of the last
//   TOPIC_MEMORY used.

const MAX_LINES = 400;
const OPENERS = 60;
const TOPIC_MEMORY = 14;
const SIMILAR = 0.5; // share of meaningful words two lines have in common
const RUN = 4; // words in a row

const FACTS = [
  "Stay inside how EVE Online really works:",
  "- Ships never land on, enter or fire at planets or moons. There is no orbital bombardment for any ship, dreadnoughts included.",
  "- Dreadnoughts go into siege to shoot structures and other capitals; carriers and supercarriers fight with fighters; force auxiliaries repair; titans bridge fleets and fire doomsdays at ships and structures only.",
  "- Capitals cannot use stargates into high security space and travel by jump drive from a cynosural field. Subcapitals use stargates.",
  "- Pilots are capsuleers: they never leave the pod or ship, do not walk in stations, carry no handguns and have no crew talk worth mentioning. A lost ship leaves the pilot in a capsule; a lost capsule wakes them in a clone.",
  "- Mining ships mine asteroids, ice and gas in space, and moon ore in belts a refinery's moon drill pulls up. Nobody mines a planet's surface; planets are worked remotely through planetary industry and customs offices.",
  "- CONCORD punishes crime in high security space only; low security has gate and station guns; null security has neither. Local chat shows who is in the system, except in wormholes.",
  "- Weapons: lasers, hybrids (blasters, railguns), projectiles (autocannons, artillery), missiles, drones, smartbombs, bombs from stealth bombers. No boarding parties, no ramming, no shields that last forever.",
  "- Money is ISK. Markets are in stations and structures; Jita is the biggest hub. Travel is warp within a system and stargates or jump drives between them.",
  "Talk only about your own ship, job and system as given, or about things that fit these rules. When unsure whether something exists in the game, do not mention it.",
].join("\n");

// Claims no pilot would make. Kept narrow: each is wrong in every context.
const IMPOSSIBLE = [
  /orbital\s+(bombard|strike|drop|laser|cannon)/i,
  /bombard(ed|ing|ment)?\s+(the\s+)?(planet|moon|surface|colony|city)/i,
  /(glass(ed|ing)?|nuk(e|ed|ing))\s+(the\s+|a\s+|that\s+)?(planet|moon|colony|surface|city)/i,
  /land(ed|ing|s)?\s+(on|at)\s+(the\s+|a\s+|that\s+)?(planet|moon|surface)/i,
  /(dread(nought)?s?|titans?|carriers?|battleships?)\b[^.!?]{0,40}\b(planet|surface)\b[^.!?]{0,20}\b(fire|shoot|shell|bomb|siege)/i,
  /\b(sieg(e|ed|ing)|shell(ed|ing)?)\s+(the\s+|a\s+|that\s+)?(planet|moon|surface|colony)/i,
  /board(ed|ing)\s+(party|parties|their\s+ship|the\s+ship)/i,
  /\b(marines|ground\s+troops|infantry|landing\s+party)\b/i,
  /\bwalk(ed|ing)?\s+(around|through|into)\s+(the\s+)?(station|bar|hangar|market)/i,
  /\b(hyperspace|hyperdrive|warp\s+core\s+breach|photon\s+torpedo|phaser|lightsaber|teleport(ed|ing)?)\b/i,
  /\bram(med|ming)\s+(him|her|them|it|the|their)\b/i,
  /mining\s+(the\s+)?(planet|planet's\s+surface|surface)/i,
  /\b(my|the|our)\s+crew\s+(said|says|told|mutin)/i,
];

function plausible(line) {
  const text = String(line || "");
  return !IMPOSSIBLE.some((pattern) => pattern.test(text));
}

// Things pilots talk about, all of them real parts of the game. {ship} and
// {job} are filled from the speaker when known.
const TOPICS = [
  "what the market is paying for ore and minerals this week",
  "a fitting choice on your {ship}: tank, range or speed",
  "the last agent mission one of you ran and how it paid",
  "a gate camp someone ran into on the way here",
  "whose turn it is to haul to the trade hub",
  "skill training queues and the skill one of you is waiting on",
  "an asteroid belt that was stripped bare before you got there",
  "a close call with rats in a belt or anomaly",
  "the corporation's standing orders and whether they make sense",
  "blueprints, build times and who is hogging the manufacturing slots",
  "planetary industry: extractor cycles and a customs office tax",
  "which ship one of you is saving ISK for next",
  "ammo: what you loaded and what you should have loaded",
  "drones that got left behind in space",
  "a pilot in local with a suspicious ship",
  "the trip through low security and who scouts it",
  "insurance payouts and the ship one of you lost",
  "the corporation hangar and who left it in a mess",
  "wormholes, and why neither of you is going in one",
  "a killmail one of you saw: an expensive ship with a bad fit",
  "station services: repairs, refining yield, the clone bay",
  "war targets and whether the war is worth it",
  "the corporation's headquarters and its defences",
  "how boring or how good the current {job} work is",
  "security status and a pilot who ruined theirs",
  "sovereignty: who holds the nearest null security systems",
  "faction and Tech II modules one of you cannot afford",
  "the jump from frigates to cruisers, or cruisers to battleships",
  "ice and gas: who has the skills to harvest them",
  "fleet commanders, good and terrible",
  "salvage and loot from the last wreck field",
  "contracts: a courier job with a collateral that looks like a scam",
  "the difference between what the fit said on paper and in a fight",
  "capacitor running dry at the worst moment",
  "the long warp across this system",
  "bookmarks and safe spots worth having here",
];

const STOP = new Set(("a an the and or but so to of in on at for with from by is are was were be been it its this that these those i you he she we they me my your our their " +
  "not no yes just very really still then than as if do does did have has had will would can could should about up out off over into im dont thats youre got get").split(" "));

function words(line) {
  return String(line || "").toLowerCase().replace(/[^a-z0-9\s']/g, " ").replace(/'/g, "").split(/\s+/).filter(Boolean);
}

function meaningful(list) {
  return list.filter((word) => word.length > 2 && !STOP.has(word));
}

function runs(list, size = RUN) {
  const out = new Set();
  for (let index = 0; index + size <= list.length; index += 1) out.add(list.slice(index, index + size).join(" "));
  return out;
}

// store: { lines: [{ text, at }], topics: [index] }, kept by the caller
// (the brain's memory). Names in `ignore` (the speakers, a player) do not
// count as shared words.
function createGuard(store = {}) {
  store.lines = Array.isArray(store.lines) ? store.lines : [];
  store.topics = Array.isArray(store.topics) ? store.topics : [];
  let index = store.lines.map((entry) => digest(entry.text));
  const stats = { accepted: 0, repeats: 0, implausible: 0 };

  function digest(text, ignore = []) {
    const skip = new Set(ignore.flatMap((name) => words(name)));
    const all = words(text).filter((word) => !skip.has(word));
    return { exact: all.join(" "), set: new Set(meaningful(all)), runs: runs(all), opener: all.slice(0, 3).join(" ") };
  }

  // null when the line is new; otherwise why it was refused.
  function repeatOf(text, ignore = []) {
    const mine = digest(text, ignore);
    if (!mine.exact) return "empty";
    for (let i = index.length - 1; i >= 0; i -= 1) {
      const other = index[i];
      if (other.exact === mine.exact) return "same line";
      for (const run of mine.runs) if (other.runs.has(run)) return "same phrase";
      if (mine.set.size >= 3 && other.set.size >= 3) {
        let shared = 0;
        for (const word of mine.set) if (other.set.has(word)) shared += 1;
        if (shared / Math.min(mine.set.size, other.set.size) >= SIMILAR && shared >= 3) return "same words";
      }
      if (index.length - i <= OPENERS && mine.opener && mine.opener.split(" ").length === 3 && other.opener === mine.opener) return "same opening";
    }
    return null;
  }

  function note(text) {
    store.lines.push({ text: String(text).slice(0, 200), at: Date.now() });
    index.push(digest(text));
    if (store.lines.length > MAX_LINES) {
      store.lines.splice(0, store.lines.length - MAX_LINES);
      index = index.slice(-MAX_LINES);
    }
  }

  // Both lines of an exchange, or neither: [] when either is implausible or
  // a repeat (of earlier banter or of the other line).
  function accept(lines, ignore = []) {
    const kept = [];
    for (const text of lines) {
      if (!plausible(text)) { stats.implausible += 1; return []; }
      if (repeatOf(text, ignore)) { stats.repeats += 1; return []; }
      kept.push(text);
    }
    if (kept.length === 2) {
      const [a, b] = kept.map((text) => digest(text, ignore));
      if (a.exact === b.exact || [...a.runs].some((run) => b.runs.has(run))) { stats.repeats += 1; return []; }
    }
    for (const text of kept) note(text);
    stats.accepted += kept.length;
    return kept;
  }

  function topic(values = {}, random = Math.random) {
    const recent = new Set(store.topics.slice(-TOPIC_MEMORY));
    const open = TOPICS.map((_, i) => i).filter((i) => !recent.has(i));
    const pick = open[Math.floor(random() * open.length)] ?? 0;
    store.topics.push(pick);
    if (store.topics.length > TOPIC_MEMORY * 2) store.topics.splice(0, store.topics.length - TOPIC_MEMORY * 2);
    return TOPICS[pick].replace("{ship}", values.ship || "ship").replace("{job}", values.job || "current");
  }

  // The latest lines, for the prompt's "already said" list.
  const recent = (limit = 8) => store.lines.slice(-limit).map((entry) => entry.text);

  return { accept, note, recent, repeatOf, topic, stats, store };
}

module.exports = { FACTS, TOPICS, createGuard, plausible, _testing: { words, IMPOSSIBLE } };
