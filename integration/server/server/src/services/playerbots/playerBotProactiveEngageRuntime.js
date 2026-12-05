"use strict";

// Security and piracy pilots in space shoot first at what they may lawfully
// shoot, without waiting to be shot:
//
//   war targets, criminal and suspect pilots    anywhere (Crimewatch)
//   corporations marked hostile                 low and null security only
//   rats (pirate NPCs)                          in their corporation's space
//                                               (within HOME_JUMPS of home or
//                                               its claims)
//
// Intruders in claimed nullsec are hunted by playerBotFightBackRuntime
// (scanIntruders). Only idle pilots and pilots on a combat job take part; a
// combat job gets the target as its defensive target (it locks, shoots and
// resumes its work after). Jobs that already hunt what this would find are
// left alone: war, gate camps and nullsec fights pick their own players,
// ratting jobs their own rats. Hurt, unarmed and warping pilots are skipped.
// Every reaction beat (4 s) looks at up to PER_BEAT pilots, round robin.
// EVEJS_PLAYER_BOTS_PROACTIVE=0 turns it off.

const PER_BEAT = 40;
const SIGHT_METERS = 100_000;
const HOME_JUMPS = 5;
const PLAYER_MODES = new Set(["war", "gate-camp", "nullsec-conflict"]);
const RAT_MODES = new Set(["security", "piracy"]);

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  bots: lazy("./playerBotRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  operations: lazy("./playerBotOperationRuntime"),
  fightBack: lazy("./playerBotFightBackRuntime"),
  combat: lazy("./playerBotCombatRuntime"),
  policy: lazy("./playerBotCombatPolicy"),
  life: lazy("./playerBotLifeRuntime"),
};

const state = { cursor: 0, engaged: 0, lastBeatAt: 0, lastTarget: new Map() }; // characterID -> { targetID, at }

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_PROACTIVE || "1").trim() !== "0";
}

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function healthy(entity) {
  const condition = (entity && entity.conditionState) || {};
  return Number(condition.shieldCharge ?? 1) > 0.25 || 1 - Number(condition.armorDamage ?? 0) > 0.5;
}

function alive(entity) {
  return Boolean(entity && entity.destroying !== true && entity.destructionState !== "destroying");
}

function distance(a, b) {
  if (!a || !b || !a.position || !b.position) return Infinity;
  return Math.hypot(Number(a.position.x) - Number(b.position.x), Number(a.position.y) - Number(b.position.y),
    Number(a.position.z) - Number(b.position.z));
}

function activeOperation(characterID) {
  const operations = deps.operations();
  const operation = typeof operations.peekOperation === "function" ? operations.peekOperation(characterID) : operations.getOperation(characterID);
  return operation && ["active", "holding"].includes(operation.status) ? operation : null;
}

// The pilots to look at this beat: security and piracy pilots in space.
function candidates() {
  const space = deps.space();
  if (typeof space.inSpaceActors !== "function") return [];
  const ids = [...space.inSpaceActors().keys()];
  if (!ids.length) return [];
  const out = [];
  const bots = deps.bots();
  let seen = 0;
  for (; seen < ids.length && out.length < PER_BEAT; seen += 1) {
    const id = ids[(state.cursor + seen) % ids.length];
    const bot = bots.getBotByCharacterID(positive(id));
    if (bot && (bot.specialty === "security" || bot.specialty === "piracy") && bot.status !== "paused" && bot.autonomyPaused !== true) out.push(bot);
  }
  state.cursor = (state.cursor + seen) % ids.length;
  return out;
}

// The target a pilot should take, or null. { entity, kind: "player" | "rat" }
function chooseTarget(bot, attached, operation) {
  const { scene, session, entity } = attached;
  const mode = operation ? String(operation.mode || "") : "";
  const wantPlayers = !operation || !PLAYER_MODES.has(mode);
  const wantRats = !operation || !RAT_MODES.has(mode);
  if (!wantPlayers && !wantRats) return null;
  let visible = [];
  try { visible = typeof scene.getVisibleEntitiesForSession === "function" ? scene.getVisibleEntitiesForSession(session) || [] : []; } catch (_) { visible = []; }
  const policy = deps.policy();
  const near = visible.filter((other) => other && other !== entity && String(other.kind || "").toLowerCase() === "ship" && alive(other) &&
    distance(entity, other) <= SIGHT_METERS);
  if (!near.length) return null;
  if (wantPlayers) {
    const pilots = near.filter((other) => other.session);
    if (pilots.length) {
      let context = null;
      try { context = deps.combat().getCombatContext(bot, scene, entity, { mode: "gate-camp" }); } catch (_) { context = null; }
      if (context) {
        const lawful = pilots.filter((other) => { try { return policy.isEligibleGateCampTarget(other, context); } catch (_) { return false; } })
          .sort((a, b) => distance(entity, a) - distance(entity, b));
        // Bold pilots take the fight; careful ones often let it pass.
        let bold = 1;
        try { bold = 0.35 + 0.65 * deps.life().traits(bot.characterID).risk; } catch (_) { bold = 1; }
        if (lawful.length && Math.random() < bold) return { entity: lawful[0], kind: "player" };
      }
    }
  }
  if (wantRats) {
    let home = false;
    try { home = deps.fightBack().nearHome(positive(bot.corporationID), positive(scene.systemID), HOME_JUMPS); } catch (_) { home = false; }
    if (!home && operation && positive(operation.patrolSystemID) === positive(scene.systemID)) home = true;
    if (home) {
      const rats = near.filter((other) => { try { return policy.isPirateNpc(other); } catch (_) { return false; } })
        .sort((a, b) => distance(entity, a) - distance(entity, b));
      if (rats.length) return { entity: rats[0], kind: "rat" };
    }
  }
  return null;
}

function engagePilot(bot, now) {
  let attached;
  try { attached = deps.space().getActorSpace(bot); } catch (_) { return false; }
  if (!attached || !attached.scene || !attached.entity || !attached.session) return false;
  if (attached.entity.mode === "WARP" || attached.session._transitionState || !healthy(attached.entity)) return false;
  const operation = activeOperation(bot.characterID);
  // Only idle pilots and combat jobs; a combat job already defending keeps at it.
  if (operation && (operation.kind !== "combat" || positive(operation.defensiveTargetID))) return false;
  // Already fighting (refreshFights keeps it going).
  const last = state.lastTarget.get(positive(bot.characterID));
  if (last && alive(attached.scene.getEntityByID(last.targetID))) return false;
  const target = chooseTarget(bot, attached, operation);
  if (!target) return false;
  const targetID = positive(target.entity.itemID);
  if (operation) {
    try {
      deps.operations().setDefensiveCombatTarget(bot.characterID, targetID,
        target.kind === "rat" ? "rats in corporation space" : "lawful target on sight");
    } catch (_) { /* engaged below */ }
  }
  let result = null;
  try { result = deps.fightBack().engage(bot, targetID, { force: true }); } catch (_) { result = null; }
  if (!result || result.engaged !== true) return false;
  state.lastTarget.set(positive(bot.characterID), { targetID, at: now });
  if (state.lastTarget.size > 10_000) state.lastTarget.delete(state.lastTarget.keys().next().value);
  return true;
}

// Pilots already fighting a target this sweep chose: keep them locked and
// firing (new ammo, a new volley after a reload, drones back on it) every
// beat while the target lives; forget them when it is gone or they docked.
const REFRESH_MAX = 300;
function refreshFights(now) {
  const bots = deps.bots();
  let kept = 0;
  for (const [characterID, last] of [...state.lastTarget]) {
    if (kept >= REFRESH_MAX) break;
    const bot = bots.getBotByCharacterID(characterID);
    let attached = null;
    try { attached = bot ? deps.space().getActorSpace(bot) : null; } catch (_) { attached = null; }
    const target = attached && attached.scene ? attached.scene.getEntityByID(last.targetID) : null;
    if (!bot || !attached || !attached.entity || !alive(target) || distance(attached.entity, target) > SIGHT_METERS * 1.5) {
      state.lastTarget.delete(characterID);
      continue;
    }
    const operation = activeOperation(characterID);
    if (operation && operation.kind !== "combat") { state.lastTarget.delete(characterID); continue; }
    kept += 1;
    try { deps.fightBack().engage(bot, last.targetID); } catch (_) { /* next beat */ }
  }
  return kept;
}

// One reaction beat. Returns how many pilots opened fire.
function sweep(now = Date.now()) {
  if (!enabled()) return 0;
  state.lastBeatAt = now;
  refreshFights(now);
  let engaged = 0;
  for (const bot of candidates()) {
    try { if (engagePilot(bot, now)) engaged += 1; } catch (_) { /* next pilot */ }
  }
  state.engaged += engaged;
  return engaged;
}

function status() {
  return { enabled: enabled(), engaged: state.engaged, lastBeatAt: state.lastBeatAt, tracked: state.lastTarget.size };
}

module.exports = {
  status,
  sweep,
  _testing: { deps, state, chooseTarget, engagePilot, candidates, refreshFights, reset() { state.cursor = 0; state.engaged = 0; state.lastBeatAt = 0; state.lastTarget.clear(); } },
};
