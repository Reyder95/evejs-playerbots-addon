"use strict";

// In-game test commands (staff only): /playerbots test <diag|say|spawn|clear>
//
//   diag            what the bots in your system are doing and why: presence,
//                   simulation, jobs, the reaction loop, chat and brain state
//   say             the nearest bot speaks in local (tests the chat path)
//   spawn <role>    a bot of that role is outfitted (GM, charged ISK),
//                   brought to you and attacks you. Roles: brawler, sniper,
//                   kiter, tackle, drone, logi (a logistics pilot and a
//                   corpmate to repair), miner (a miner at your position)
//   doctrine [role] what the doctrine list produced (security, piracy, logistics)
//   gang            a bot corp near you forms a defense gang against you
//   capital <kind>  a carrier, fax, dread or titan comes to fight you
//   load [n|status] 5 min quiet readings, then n bot pairs fight for 5 min
//   war             gangs, capitals, today's losses and fast combat slots
//   clear           stop the test bots' fights and send them home

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  catalog: lazy("./playerBotFitCatalogRuntime"),
  gm: lazy("./playerBotGmOutfitRuntime"),
  fidelity: lazy("./playerBotFidelityRuntime"),
  fightBack: lazy("./playerBotFightBackRuntime"),
  chat: lazy("./playerBotChatRuntime"),
  bridge: lazy("./playerBotBrainBridge"),
  loop: lazy("./playerBotReactionLoop"),
  characters: lazy("../character/characterState"),
  registry: lazy("../inventory/itemTypeRegistry"),
  fitting: lazy("../fitting/liveFittingState"),
  transport: lazy("../chat/commands/transport"),
};

const ROLES = ["brawler", "sniper", "kiter", "tackle", "drone", "logi", "miner"];
const pending = new Map(); // botID -> { role, playerID, until, attack }
let poller = null;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function typeName(typeID) {
  return String((deps.registry().resolveItemByTypeID(positive(typeID)) || {}).name || "");
}

function roster() {
  const runtime = deps.bots();
  return typeof runtime.getPlanningRoster === "function" ? runtime.getPlanningRoster() : runtime.listBots();
}

function playerSystem(session) {
  return positive(session && (session.solarsystemid2 || session.solarsystemid));
}

// ------------------------------------------------------------------ diag
function diag(session) {
  const systemID = playerSystem(session);
  const lines = [`Playerbots test diag, system ${systemID || "?"}:`];
  let simulated = null;
  try { simulated = deps.fidelity().shouldSimulate(systemID, {}); } catch (error) { simulated = `error ${error.message}`; }
  lines.push(`- this system simulated (no live bots): ${simulated}`);
  const here = [];
  for (const bot of roster()) {
    const record = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
    if (positive(record.solarSystemID) !== systemID) continue;
    here.push({ bot, record });
  }
  lines.push(`- bots whose character is in this system: ${here.length}`);
  const counts = { session: 0, inSpace: 0, docked: 0, simulated: 0, noJob: 0 };
  const jobs = {};
  for (const { bot } of here) {
    let presence = null;
    try { presence = deps.space().getBotPresenceInfo(bot); } catch (_) { presence = null; }
    if (presence && presence.connected) counts.session += 1;
    if (presence && presence.inSpace) counts.inSpace += 1; else counts.docked += 1;
    const job = deps.operations().getOperation(bot.characterID);
    if (!job || !["active", "holding"].includes(job.status)) { counts.noJob += 1; continue; }
    if (String(job.stage || "").startsWith("sim-")) counts.simulated += 1;
    const key = `${job.kind}/${job.stage || "?"}`;
    jobs[key] = (jobs[key] || 0) + 1;
  }
  lines.push(`- connected ${counts.session}, in space ${counts.inSpace}, docked ${counts.docked}, simulated jobs ${counts.simulated}, no job ${counts.noJob}`);
  lines.push(`- jobs: ${Object.entries(jobs).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`);
  try {
    const loop = deps.loop().status();
    lines.push(`- reaction loop: ${loop.running ? "running" : "NOT running"}, ticks ${loop.ticks}, last error ${loop.lastError || "none"}`);
  } catch (error) { lines.push(`- reaction loop: missing (${error.message})`); }
  try {
    const status = deps.bridge().status();
    lines.push(`- brain: configured ${status.enabled}, online ${status.online}, paused ${status.paused}, listening ${status.listening}, heard ${status.heard || 0} local line(s) (raw local ${status.rawLocal || 0}, channel ${status.rawChannel || 0}, PMs ${status.pms || 0}; named ${status.named || 0}, replies ${status.replies || 0}, held back ${status.throttled || 0}, no bots ${status.noBots || 0}, model too slow ${status.lineTimeouts || 0}; last ${status.lastLocal || "-"}), sent ${status.sent || 0} event(s), last error ${status.lastError || "none"}`);
  } catch (error) { lines.push(`- brain bridge: error ${error.message}`); }
  try {
    const seen = require("./playerBotThreatSightingRuntime").stats;
    lines.push(`- threat sighting: scans ${seen.scans}, big ships sighted ${seen.sighted}, fled ${seen.fled}, engaged ${seen.engaged}${seen.last ? `; last ${seen.last.action} (ours ${seen.last.friendlyStrength} vs ${seen.last.threatStrength})` : ""}`);
  } catch (_) { /* optional */ }
  try {
    const recent = deps.chat()._testing.recent.slice(-4);
    lines.push(`- last bot lines: ${recent.length ? recent.map((entry) => `${entry.ok ? "ok" : "FAILED"} ${entry.kind} ${entry.name}${entry.ok ? ` (seen by ${Number(entry.heardBy) || 0})` : ""}${entry.error ? ` (${entry.error})` : ""}`).join("; ") : "none yet"}`);
  } catch (_) { /* older chat runtime */ }
  return lines.join("\n");
}

// ------------------------------------------------------------------- say
function nearestBot(session, filter = () => true) {
  const systemID = playerSystem(session);
  for (const bot of roster()) {
    const record = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
    if (positive(record.solarSystemID) === systemID && filter(bot)) return bot;
  }
  return null;
}

async function say(session) {
  const bot = nearestBot(session);
  if (!bot) return "No bot is in this system.";
  const line = await deps.chat()._testing.sayNow(bot, "reply", { attacker: session.characterName || "you", heard: "test" });
  return line.ok ? `${bot.characterName} said: ${line.text}` : `${bot.characterName} could not speak: ${line.error}`;
}

// ----------------------------------------------------------------- spawn
// A catalog fit whose modules make the wanted role.
function fitForRole(role) {
  const catalog = deps.catalog();
  const roleFits = {
    brawler: (names) => /Blaster|Pulse Laser|AutoCannon|Autocannon/.test(names) && !/Warp Scrambler|Stasis Webifier/.test(names),
    // Long-range guns or missiles; snipers often carry a MWD to reposition.
    sniper: (names) => /Railgun|Beam Laser|Tachyon|Artillery|Heavy Missile|Cruise Missile/.test(names) && !/Blaster|Pulse Laser|AutoCannon|Autocannon|Rocket/.test(names),
    kiter: (names) => /Microwarpdrive|MicroWarpdrive/.test(names) && /AutoCannon|Autocannon|Launcher/.test(names),
    tackle: (names) => /Warp Scrambler|Warp Disruptor|Stasis Webifier/.test(names),
    drone: (names, rung) => rung.weapons === 0 && rung.droneTypeIDs.length >= 4,
    logi: (names) => /Remote (Armor Repairer|Shield Booster)/.test(names),
    miner: (names) => /Miner|Mining Laser/.test(names),
  };
  const groups = {
    brawler: ["Assault Frigate", "Heavy Assault Cruiser", "Cruiser", "Destroyer"],
    sniper: ["Cruiser", "Attack Battlecruiser", "Combat Battlecruiser", "Destroyer", "Battleship", "Tactical Destroyer"],
    kiter: ["Assault Frigate", "Heavy Assault Cruiser", "Cruiser", "Frigate"],
    tackle: ["Interceptor", "Frigate", "Assault Frigate", "Interdictor"],
    drone: ["Cruiser", "Heavy Assault Cruiser", "Battleship"],
    logi: ["Logistics", "Logistics Frigate"],
    miner: ["Mining Barge", "Exhumer"],
  }[role];
  const index = catalog._testing.index();
  const asRole = role === "miner" ? "mining" : role === "logi" ? "trade" : "security";
  // T1 fits first; then any fit of the role (a test bot is outfitted by GM).
  for (const plainOnly of [true, false]) {
    for (const group of groups) {
      for (const entry of (index.get(group) || []).slice(0, 200)) {
        const rung = catalog._testing.rungFor(entry.index, 3, asRole) || catalog._testing.rungFor(entry.index, 2, asRole);
        if (!rung) continue;
        const names = rung.moduleTypeIDs.map(typeName).join("|");
        if (!roleFits[role](names, rung)) continue;
        if (plainOnly && ![rung.hullTypeID, ...rung.moduleTypeIDs, ...rung.droneTypeIDs].every(catalog._testing.plainTech)) continue;
        return rung;
      }
    }
  }
  return null;
}

// Bots recalled to a corp HQ may sit in an Upwell structure, not a station.
function dockedAt(record) {
  return positive(record && (record.stationID || record.structureID));
}

function pickBot(session, specialties, corporationID = 0) {
  const playerCorp = positive(session.corporationID || session.corpid);
  const candidates = roster().filter((bot) => specialties.includes(bot.specialty) &&
    positive(bot.corporationID) !== playerCorp && (!corporationID || positive(bot.corporationID) === corporationID) &&
    !pending.has(positive(bot.characterID)) && dockedAt(deps.characters().getCharacterRecord(positive(bot.characterID))));
  return candidates[Math.floor(Math.random() * Math.min(candidates.length, 50))] || null;
}

async function outfitForTest(bot, role, rung) {
  const record = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
  try { deps.operations().stopOperation(bot.characterName); } catch (_) { /* idle */ }
  const fitRole = role === "miner" ? "mining" : "security";
  const result = await deps.gm().outfit(bot, { role: fitRole, rung, stationID: dockedAt(record), catalog: false });
  return result;
}

async function spawn(session, role, chatHub, options) {
  if (!ROLES.includes(role)) return `Roles: ${ROLES.join(", ")}.`;
  if (!session || !session._space) return "Undock first: test bots come to you in space.";
  const rung = fitForRole(role);
  if (!rung) return `No catalog fit found for ${role}.`;
  const bot = pickBot(session, role === "miner" ? ["mining"] : ["security", "piracy"]);
  if (!bot) return "No idle docked bot found to use.";
  const result = await outfitForTest(bot, role, rung);
  if (!result || !result.success) return `Outfitting ${bot.characterName} failed: ${result && result.message}`;
  pending.set(positive(bot.characterID), { role, playerID: positive(session.characterID), until: Date.now() + 10 * 60_000,
    attack: role !== "miner" && role !== "logi", hullTypeID: positive(rung.hullTypeID), chatHub, options });
  let partner = null;
  if (role === "logi") {
    // A corpmate in a brawler for the logistics pilot to repair.
    const buddyFit = fitForRole("brawler");
    partner = buddyFit && pickBot(session, ["security", "piracy"], positive(bot.corporationID));
    if (partner) {
      const buddy = await outfitForTest(partner, "brawler", buddyFit);
      if (buddy && buddy.success) pending.set(positive(partner.characterID), { role: "logi-buddy", playerID: positive(session.characterID),
        until: Date.now() + 10 * 60_000, attack: true, hullTypeID: positive(buddyFit.hullTypeID), chatHub, options });
    }
  }
  startPoller();
  return `${bot.characterName} is being outfitted as ${role} in a ${rung.name}${partner ? `, with ${partner.characterName} as the corpmate to repair (attack that one)` : ""}. It comes to you once boarded (up to 10 minutes).`;
}

// Once a test bot has boarded its fit: undock, bring it to the player, fight.
function startPoller() {
  if (poller) return;
  poller = setInterval(() => {
    for (const [botID, test] of pending) {
      if (Date.now() > test.until) { pending.delete(botID); continue; }
      const bot = deps.bots().getBotByCharacterID(botID);
      const record = deps.characters().getCharacterRecord(botID) || {};
      if (!bot || positive(record.shipTypeID) !== test.hullTypeID) continue;
      const job = deps.operations().getOperation(botID);
      if (job && ["active", "holding"].includes(job.status) && job.kind === "upgrade") continue;
      const state = deps.space().getSpaceState(bot);
      if (!state.inSpace) {
        try { deps.space().undock(bot, { allowOverCapacityDeparture: true }); } catch (_) { /* retried */ }
        continue;
      }
      const playerSession = require("../chat/sessionRegistry").findSessionByCharacterID(test.playerID);
      if (!playerSession || !playerSession._space) continue;
      if (!test.brought) {
        try { deps.transport().handleTransportCommand(playerSession, `${botID} me`, test.chatHub, test.options || {}); } catch (_) { /* retried */ }
        test.brought = true;
        continue;
      }
      if (test.capital) {
        try { require("./playerBotCapitalRuntime")._testing.fight(bot, deps.space().getActorSpace(bot), test.capital, false); } catch (_) { /* capital step */ }
        const scene = require("../../space/runtime").getSceneForSession(playerSession);
        const ship = scene && scene.getShipEntityForSession(playerSession);
        if (ship && test.attack) require("./playerBotCombatStepRuntime").step(bot, positive(ship.itemID), { force: true });
      } else if (test.attack) {
        const scene = require("../../space/runtime").getSceneForSession(playerSession);
        const ship = scene && scene.getShipEntityForSession(playerSession);
        if (ship) deps.fightBack().engage(bot, positive(ship.itemID), { force: true });
      } else if (test.role === "logi") {
        try { require("./playerBotCombatStepRuntime").step(bot, positive((deps.space().getActorSpace(bot) || {}).entity?.itemID), { force: true }); } catch (_) { /* repair step */ }
      }
    }
    if (!pending.size) { clearInterval(poller); poller = null; }
  }, 4_000);
  if (poller.unref) poller.unref();
}

function clear() {
  const count = pending.size;
  for (const botID of pending.keys()) {
    const bot = deps.bots().getBotByCharacterID(botID);
    try { if (bot) deps.operations().stopOperation(bot.characterName); } catch (_) { /* idle */ }
  }
  pending.clear();
  return `Stopped ${count} test bot(s); they go back to work.`;
}

// What the doctrine list actually produced from the catalog, per tier and family.
function doctrine(role) {
  if (!["security", "piracy", "logistics"].includes(role)) return "Doctrine roles: security, piracy, logistics.";
  const table = deps.catalog().doctrine(role);
  const lines = [`${role} doctrine:`];
  table.forEach((row, index) => {
    const entries = Object.values(row);
    lines.push(`T${index + 1}: ${entries.length ? entries.map((rung) => {
      const cost = (() => { try { return Math.round(deps.gm().costOf(rung) / 1e6); } catch (_) { return "?"; } })();
      const ammo = rung.fitCargoPlan.map((entry) => typeName(entry.typeID)).filter(Boolean).slice(0, 3).join("/");
      return `${rung.family} ${rung.name.split(" (")[0]} ~${cost}M${ammo ? ` [${ammo}]` : ""}`;
    }).join("; ") : "NONE (hole: bots use another family or stay)"}`);
  });
  return lines.join("\n");
}

// A bot corp near you forms a defense gang against you.
function gangTest(session) {
  const systemID = playerSystem(session);
  const playerCorp = positive(session.corporationID || session.corpid);
  const counts = new Map();
  for (const bot of roster()) {
    if (!["security", "piracy"].includes(bot.specialty) || positive(bot.corporationID) === playerCorp) continue;
    counts.set(positive(bot.corporationID), (counts.get(positive(bot.corporationID)) || 0) + 1);
  }
  const gangs = require("./playerBotGangRuntime");
  for (const [corporationID] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 25)) {
    const gang = gangs.defend(corporationID, systemID, positive(session.characterID));
    if (gang) return `Gang ${gang.id} of corporation ${corporationID} formed against you: ${gang.members.map((m) => m.role).join(", ")}. It flies to system ${systemID}; the leader calls targets in its fleet chat.`;
  }
  return "No bot corporation could form a gang near you (needs 3+ fitted security/piracy pilots within 5 jumps). Try /playerbots test spawn first, or a busier system.";
}

// A capital of the kind is bought for a bot (GM, charged ISK), brought to you, and fights you.
async function capitalTest(session, kind, chatHub, options) {
  if (!["carrier", "fax", "dread", "titan"].includes(kind)) return "Kinds: carrier, fax, dread, titan.";
  if (!session || !session._space) return "Undock first.";
  const capitals = require("./playerBotCapitalRuntime");
  const rung = capitals.capitalRung(kind);
  if (!rung) return `No catalog fit found for a ${kind}.`;
  const bot = pickBot(session, ["security", "piracy"]);
  if (!bot) return "No idle docked bot found to use.";
  const result = await outfitForTest(bot, "security", rung);
  if (!result || !result.success) return `Outfitting ${bot.characterName} failed: ${result && result.message}`;
  pending.set(positive(bot.characterID), { role: kind, playerID: positive(session.characterID), until: Date.now() + 15 * 60_000,
    attack: kind !== "fax", hullTypeID: positive(rung.hullTypeID), chatHub, options, capital: kind });
  startPoller();
  return `${bot.characterName} is being outfitted with a ${rung.name}. It comes to you once boarded and fights by the ${kind} rules (siege, triage, fighters or doomsday).`;
}

// Load test: 5 minutes of quiet readings, then <pairs> bot pairs fight in
// your system for 5 minutes; /playerbots test load status reports.
const load = { phase: "idle", baseline: null, fight: null, pairs: [], startedAt: 0, report: "" };
function sampler() {
  const { monitorEventLoopDelay, performance } = require("node:perf_hooks");
  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  const start = performance.eventLoopUtilization();
  return () => {
    delay.disable();
    const used = performance.eventLoopUtilization(start);
    return { busyPct: Math.round(used.utilization * 1000) / 10, p95Ms: Math.round(delay.percentile(95) / 1e6), maxMs: Math.round(delay.max / 1e6) };
  };
}

function loadTest(session, argument, chatHub, options) {
  if (String(argument || "") === "status") return load.report || `Load test: ${load.phase}.`;
  if (load.phase !== "idle") return `A load test is already running (${load.phase}).`;
  if (!session || !session._space) return "Undock first: the fights happen around you.";
  const pairs = Math.max(1, Math.min(12, positive(argument) || 5));
  load.phase = "baseline";
  load.startedAt = Date.now();
  load.report = "";
  let stop = sampler();
  setTimeout(() => {
    load.baseline = stop();
    // Bring 2 x pairs armed bots from two corporations and set them on each other.
    const armed = roster().filter((bot) => ["security", "piracy"].includes(bot.specialty) && !pending.has(positive(bot.characterID)));
    const byCorp = new Map();
    for (const bot of armed) { const id = positive(bot.corporationID); if (!byCorp.has(id)) byCorp.set(id, []); byCorp.get(id).push(bot); }
    const corps = [...byCorp.values()].sort((a, b) => b.length - a.length);
    const left = (corps[0] || []).slice(0, pairs);
    const right = (corps[1] || []).slice(0, pairs);
    load.pairs = left.map((bot, index) => [bot, right[index]]).filter(([, other]) => other);
    for (const bot of load.pairs.flat()) {
      try { deps.operations().stopOperation(bot.characterName); } catch (_) { /* idle */ }
      try { if (!deps.space().getSpaceState(bot).inSpace) deps.space().undock(bot, { allowOverCapacityDeparture: true }); } catch (_) { /* retried */ }
    }
    load.phase = "fighting";
    stop = sampler();
    const brought = new Set();
    const beat = setInterval(() => {
      for (const [a, b] of load.pairs) {
        for (const bot of [a, b]) {
          const id = positive(bot.characterID);
          if (!brought.has(id) && deps.space().getSpaceState(bot).inSpace) {
            try { deps.transport().handleTransportCommand(session, `${id} me`, chatHub, options || {}); brought.add(id); } catch (_) { /* retried */ }
          }
        }
        try {
          const shipA = deps.space().getActorSpace(a).entity;
          const shipB = deps.space().getActorSpace(b).entity;
          if (shipA && shipB) {
            require("./playerBotCombatStepRuntime").step(a, positive(shipB.itemID));
            require("./playerBotCombatStepRuntime").step(b, positive(shipA.itemID));
          }
        } catch (_) { /* a ship is gone */ }
      }
    }, 2_000);
    if (beat.unref) beat.unref();
    setTimeout(() => {
      clearInterval(beat);
      load.fight = stop();
      load.phase = "idle";
      load.report = `Load test (${load.pairs.length} pairs, 5 min each): quiet main thread ${load.baseline.busyPct}% busy, lag p95 ${load.baseline.p95Ms} ms (max ${load.baseline.maxMs}); fighting ${load.fight.busyPct}% busy, p95 ${load.fight.p95Ms} ms (max ${load.fight.maxMs}). Difference ${Math.round((load.fight.busyPct - load.baseline.busyPct) * 10) / 10} points.`;
      for (const bot of load.pairs.flat()) { try { deps.operations().stopOperation(bot.characterName); } catch (_) { /* idle */ } }
    }, 5 * 60_000).unref?.();
  }, 5 * 60_000).unref?.();
  return `Load test started: 5 minutes of quiet readings, then ${pairs} bot pairs fight around you for 5 minutes. Check with /playerbots test load status.`;
}

// Wars, gangs, capitals and out-of-sight fights, server-wide.
function warStatus() {
  const lines = ["War status:"];
  try {
    const gangs = require("./playerBotGangRuntime").status();
    lines.push(`- gangs: ${gangs.length ? gangs.map((g) => `#${g.id} ${g.purpose} corp ${g.corporationID} in ${g.system} [${g.members.join(", ")}]${g.primary ? ` primary ${g.primary}` : ""}${g.retreating ? " leaving" : ""}`).join("; ") : "none"}`);
  } catch (error) { lines.push(`- gangs: error ${error.message}`); }
  try {
    const caps = require("./playerBotCapitalRuntime").status();
    lines.push(`- capitals: ${caps.length ? caps.map((c) => `${c.kind} corp ${c.corporationID}${c.lost ? " lost" : ""}`).join(", ") : "none yet"}`);
  } catch (error) { lines.push(`- capitals: error ${error.message}`); }
  try {
    const economy = require("./playerBotWarEconomyRuntime").overview().today || {};
    lines.push(`- today: ${economy.shipsLost || 0} lost, ${economy.kills || 0} kills, ammo ${Math.round((economy.ammoIsk || 0) / 1e6)}M, replacements ${Math.round((economy.replacementIsk || 0) / 1e6)}M`);
  } catch (error) { lines.push(`- economy: error ${error.message}`); }
  try {
    const step = require("./playerBotCombatStepRuntime")._testing;
    lines.push(`- fast combat slots in use: ${step.fastSlots.size} of 12; targets with damage incoming: ${step.incoming.size}`);
  } catch (_) { /* older step */ }
  return lines.join("\n");
}

// One bot in detail: work, last steps, where it is and how it moves.
function botInfo(query) {
  let bot = null;
  try { bot = deps.bots().resolveBot(query); } catch (_) { bot = null; }
  if (!bot) return `No bot matches "${query}".`;
  const id = positive(bot.characterID);
  const record = deps.characters().getCharacterRecord(id) || {};
  let presence = {};
  try { presence = deps.space().getBotPresenceInfo(bot) || {}; } catch (_) { presence = {}; }
  let online = false;
  try { online = deps.space().isBotConnectedForWork(id); } catch (_) { online = false; }
  const lines = [`${bot.characterName} (${id}), ${bot.specialty}, corp ${positive(bot.corporationID)}:`,
    `- system ${positive(record.solarSystemID)}, docked at ${positive(record.stationID || record.structureID) || "-"}, ship type ${positive(record.shipTypeID)}, connected ${Boolean(presence.connected)}, scheduled online ${online}, in space ${Boolean(presence.inSpace)}`];
  try {
    const attached = deps.space().getActorSpace(bot);
    const entity = attached && attached.entity;
    if (entity) {
      const speed = Math.round(Math.hypot(Number(entity.velocity?.x) || 0, Number(entity.velocity?.y) || 0, Number(entity.velocity?.z) || 0));
      lines.push(`- movement ${entity.mode || "?"} target ${positive(entity.targetEntityID || entity.followTargetID) || "-"} range ${Math.round(Number(entity.mode === "ORBIT" ? entity.orbitDistance : entity.followRange) || 0)} m, speed ${speed} m/s`);
    }
  } catch (_) { /* docked */ }
  const job = deps.operations().getOperation(id);
  if (!job) lines.push("- no job");
  else {
    lines.push(`- job ${job.kind}/${job.stage || "?"} status ${job.status}${job.name ? ` (${job.name})` : ""}${job.lastError ? `, error: ${job.lastError}` : ""}`);
    if (job.progressAtMs) lines.push(`- same stage for ${Math.round((Date.now() - Number(job.progressAtMs)) / 60_000)} min`);
    for (const entry of (job.history || []).slice(-4)) lines.push(`  ${String(entry.at || "").slice(11, 19)} [${entry.stage}] ${entry.message}`);
  }
  return lines.join("\n");
}

// The jobs most bots in your system are stuck in, with a sample of each.
function stuck(session) {
  const systemID = playerSystem(session);
  const groups = new Map();
  for (const bot of roster()) {
    const record = deps.characters().getCharacterRecord(positive(bot.characterID)) || {};
    if (systemID && positive(record.solarSystemID) !== systemID) continue;
    const job = deps.operations().getOperation(bot.characterID);
    if (!job || !["active", "holding"].includes(job.status)) continue;
    const key = `${job.kind}/${job.stage || "?"}/${job.status}`;
    if (!groups.has(key)) groups.set(key, { count: 0, sample: bot, job });
    groups.get(key).count += 1;
  }
  if (!groups.size) return "No active jobs here.";
  return [...groups].sort((a, b) => b[1].count - a[1].count).slice(0, 5).map(([key, group]) =>
    `${key} x${group.count}, e.g. ${group.sample.characterName}: ${group.job.lastError || group.job.lastAction || "-"}`).join("\n");
}

async function handle(session, argumentText, chatHub, options) {
  const [sub, ...rest] = String(argumentText || "").trim().split(/\s+/);
  if (sub === "diag") return diag(session);
  if (sub === "say") return say(session);
  if (sub === "spawn") return spawn(session, String(rest[0] || "").toLowerCase(), chatHub, options);
  if (sub === "clear") return clear();
  if (sub === "doctrine") return doctrine(String(rest[0] || "security").toLowerCase());
  if (sub === "gang") return gangTest(session);
  if (sub === "capital") return capitalTest(session, String(rest[0] || "").toLowerCase(), chatHub, options);
  if (sub === "load") return loadTest(session, rest[0], chatHub, options);
  if (sub === "war") return warStatus(session);
  if (sub === "bot") return rest.length ? botInfo(rest.join(" ")) : "Usage: /playerbots test bot <name>";
  if (sub === "stuck") return stuck(session);
  if (sub === "profile") return require("./playerBotProfilerRuntime").start(rest[0] || 60, "requested in game").message;
  if (sub === "heap") {
    const summary = await require("./playerBotProfilerRuntime").heapReport("requested in game");
    if (!summary) return "Heap report unavailable (see the server log).";
    return [`Heap ${summary.heapMb} of ${summary.limitMb} MB (${summary.percent}%), sampled over ${summary.sampledSinceMin} min. Kept by:`,
      ...summary.owners.slice(0, 8).map((row) => `${row.mb} MB ${row.key}`)].join("\n");
  }
  return "Usage: /playerbots test <diag | stuck | bot <name> | profile [seconds] | heap | say | doctrine [role] | spawn <role> | gang | capital <carrier|fax|dread|titan> | load [pairs|status] | war | clear>";
}

module.exports = { handle, pendingIDs: () => [...pending.keys()], _testing: { fitForRole, pending, deps } };
