"use strict";

// The director process's planner: which idle bots to try for work, when, and
// in what order. It holds no game state; the server sends a snapshot every
// few seconds and gets back the bots to try. Pure, so it runs (and is tested)
// outside the server.
//
// - Pace: every idle bot tried within FILL_SECONDS (15 min) of going idle.
// - Even mix: the specialty with the smallest share of its pilots working
//   goes next, round robin.
// - Retry: 90 s after a failure or "nothing fits", doubling for a bot that
//   keeps failing, at most 30 min.
// - Near a player: tried first, again within 90 s however often it failed,
//   and a few a tick even when the working cap is full.
// - Load: the working cap follows the server's tick lag, up to the Work
//   slots setting.

// Every idle pilot is tried within 10 minutes; a batch of at least 10 spreads
// the pass's fixed cost (roster indexes, capacity, about half a second).
const FILL_SECONDS = 10 * 60;
const MIN_PER_TICK = 10;
// Up to 1,440 jobs a minute (25,000 pilots within the 15-minute fill); a slow
// last batch halves the next one.
const MAX_PER_TICK = 120;
// Below the floor, the missing pilots are sent to work within this time
// whatever the lag (Luna, 2026-12-06: make SURE the floor holds).
const FLOOR_FILL_SECONDS = 10 * 60;
const BASE_RETRY_MS = 90_000;
const MAX_RETRY_MS = 30 * 60_000;
const SKIP_RETRY_MS = 30_000;
// A pilot where a player can see it is tried again within a minute and a
// half however often it has failed, and up to NEAR_OVER_CAP of them a tick
// are tried even when the working cap is full: none should look dead.
const NEAR_RETRY_MS = 90_000;
const NEAR_OVER_CAP = 10;
// The cap moves once every CAP_EVERY ticks (30 s) on tick lag alone: process
// CPU counts every core and sat above any fixed line, so the cap fell to its
// floor and stayed there.
const MIN_CAP = 200;
const LAG_HIGH_MS = 500;
const CAP_EVERY = 6;
const HISTORY_MS = 10 * 60_000;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function createPlanner(options = {}) {
  const random = typeof options.random === "function" ? options.random : Math.random;
  const bots = new Map(); // id -> { failures, nextTryAt, lastTriedAt, idleSince }
  const urgent = new Set(); // bots that just finished a job
  const inFlight = new Map(); // id -> plannedAt
  const history = []; // { at, outcome, kind, reason }
  let cap = null;
  let lastScale = null;
  let lastSnapshot = null;
  let lastPlan = { at: 0, size: 0, perTick: 0 };
  let lastFloor = 0;
  let floorFillSeconds = FLOOR_FILL_SECONDS;
  let maxPerTick = MAX_PER_TICK;
  let lagHalveFactor = 3;
  let ticks = 0;

  function entry(id) {
    let row = bots.get(id);
    if (!row) {
      row = { failures: 0, nextTryAt: 0, lastTriedAt: 0, idleSince: 0 };
      bots.set(id, row);
    }
    return row;
  }

  function adjustCap(snapshot) {
    const maxOnline = Math.max(1, positive(snapshot.maxOnline) || 300);
    if (cap === null) cap = maxOnline;
    const load = snapshot.load || {};
    const lag = Number(load.eventLoopP95Ms) || 0;
    // Dashboard settings: Lag limit and Cap floor.
    const lagHigh = positive(snapshot.lagLimitMs) || LAG_HIGH_MS;
    const lagLow = Math.round(lagHigh * 0.4);
    // Under the autoscale its own floor (autoscale.floor, 500 by default)
    // replaces the Cap floor setting, so the cap can come down to what the
    // server keeps up with.
    const autoFloor = snapshot.autoscale && snapshot.autoscale.enabled ? positive(snapshot.autoscale.floor) : 0;
    const floor = Math.min(maxOnline, autoFloor || positive(snapshot.capFloor) || MIN_CAP);
    lastFloor = floor;
    floorFillSeconds = positive(snapshot.autoscale && snapshot.autoscale.floorFillSeconds) || FLOOR_FILL_SECONDS;
    maxPerTick = positive(snapshot.autoscale && snapshot.autoscale.maxPerTick) || MAX_PER_TICK;
    lagHalveFactor = positive(snapshot.autoscale && snapshot.autoscale.lagHalveFactor) || 3;
    const auto = snapshot.autoscale && snapshot.autoscale.enabled ? snapshot.autoscale : null;
    if (ticks % CAP_EVERY === 0) {
      if (auto) {
        // As many pilots as the server keeps up with (Luna, 2026-12-05):
        // players feel no lag (event loop p95 under autoscale.lagMs) and bot
        // jobs start on time (lateness under autoscale.latenessMs). Either
        // one failing cuts the cap below what is working now; both well
        // inside lets it grow.
        // Late jobs count only while the game thread is busy too: with the
        // event loop idle, lateness comes from elsewhere (the scheduler's own
        // queue), and cutting pilots does not help; the first live night cut
        // the cap to its floor that way while the server sat 70% idle.
        const lateness = Number(snapshot.latenessMs) || 0;
        const busy = lag > auto.lagMs * 0.5;
        const over = load.pauseLowPriorityWork === true || lag > auto.lagMs || (busy && lateness > auto.latenessMs);
        const under = !busy;
        const working = positive(snapshot.working);
        if (over) cap = Math.max(floor, Math.floor(Math.min(cap, working || cap) * 0.9));
        else if (under) cap = Math.ceil(cap * 1.1) + 20;
        lastScale = { at: Number(snapshot.now) || Date.now(), lag, lateness, over, under };
      } else if (load.pauseLowPriorityWork === true || lag > lagHigh) {
        cap = Math.max(floor, Math.floor(cap * 0.9));
      } else if (lag < lagLow) {
        cap = Math.ceil(cap * 1.1) + 20;
      }
    }
    cap = Math.max(floor, Math.min(maxOnline, cap));
    return cap;
  }

  // snapshot: { now, tickSeconds, maxOnline, load, working, idle: [{ id, specialty }],
  //   workingBySpecialty: { specialty: n } }
  function plan(snapshot) {
    ticks += 1;
    lastSnapshot = snapshot;
    const now = Number(snapshot.now) || Date.now();
    const tickSeconds = Math.max(1, Number(snapshot.tickSeconds) || 5);
    const limit = adjustCap(snapshot);
    const idle = Array.isArray(snapshot.idle) ? snapshot.idle : [];
    const idleIDs = new Set();
    for (const bot of idle) {
      const id = positive(bot.id);
      if (!id) continue;
      idleIDs.add(id);
      const row = entry(id);
      if (!row.idleSince) row.idleSince = now;
    }
    // Bots that went to work (or left the roster) start fresh next time.
    for (const [id, row] of bots) {
      if (!idleIDs.has(id)) {
        row.idleSince = 0;
        if (!inFlight.has(id)) {
          row.failures = 0;
          if (bots.size > 30_000 && row.nextTryAt <= now && now - row.lastTriedAt > 600_000) {
            bots.delete(id);
            urgent.delete(id);
          }
        }
      }
    }
    if (urgent.size > 30_000) urgent.clear();
    for (const [id, at] of inFlight) if (now - at > 120_000) inFlight.delete(id);
    for (const bot of idle) {
      const id = positive(bot.id);
      if (!id) continue;
      const row = entry(id);
      row.near = bot.near === true;
      // Arrived near a player while backing off: the wait shrinks to the near limit.
      if (row.near && row.nextTryAt - now > NEAR_RETRY_MS) row.nextTryAt = now + NEAR_RETRY_MS;
    }
    const ready = idle.filter((bot) => {
      const id = positive(bot.id);
      return id && !inFlight.has(id) && entry(id).nextTryAt <= now;
    });
    const nearReady = ready.reduce((count, bot) => count + Number(bot.near === true), 0);
    // The cap bounds running work. Sessions are bounded separately (Max
    // online); working pilots out of sight hold none between steps.
    const headroom = Math.max(0, limit - positive(snapshot.working));
    const pace = Math.ceil(ready.length / (FILL_SECONDS / tickSeconds));
    let perTick = Math.min(Math.max(headroom, Math.min(nearReady, NEAR_OVER_CAP)), ready.length, maxPerTick, Math.max(MIN_PER_TICK, pace));
    // A busy server (tick lag over the limit) halves the next batch, down to
    // MIN_PER_TICK. A batch's wall time is mostly waiting (saves, travel
    // plans), which costs the server nothing, so it only trims a batch that
    // ran over a minute: throttling on it held the director at 2 a tick.
    const lag = Number(snapshot.load && snapshot.load.eventLoopP95Ms) || 0;
    const lagHigh = positive(snapshot.lagLimitMs) || LAG_HIGH_MS;
    if (lag > lagHigh) perTick = Math.min(perTick, Math.max(MIN_PER_TICK, Math.floor(perTick / 2)));
    const lastMs = Number(snapshot.lastBatchMs) || 0;
    if (lastMs > 60_000) perTick = Math.min(perTick, Math.max(MIN_PER_TICK, Math.floor(perTick / 2)));
    // The floor holds: below it, the lag throttles above do not apply and the
    // shortfall is filled within FLOOR_FILL_SECONDS. Pilots out of sight work
    // on paper, so this costs little; the CPU limit is the cap above the floor.
    const shortfall = Math.max(0, Math.min(lastFloor, limit) - positive(snapshot.working));
    if (shortfall > 0) {
      // Paced on the whole floor, so the last pilots come as fast as the first.
      // Paced on the hit rate too: most tries come back with nothing or are
      // passed over (live 2026-12-06: 1 in 4 assigned), so the batch grows
      // until the floor fills in FLOOR_FILL_SECONDS.
      const tried = history.length;
      const hits = history.filter((item) => item.outcome === "assigned").length;
      const hitRate = tried >= 40 ? Math.max(0.15, hits / tried) : 1;
      const floorPace = Math.ceil(Math.min(lastFloor, limit) / Math.max(1, floorFillSeconds / tickSeconds) / hitRate);
      perTick = Math.min(ready.length, maxPerTick, Math.max(perTick, MIN_PER_TICK, Math.min(shortfall, floorPace)));
      // A server in real trouble (tick lag three times the limit) still
      // halves the batch: players notice that lag before an empty system.
      if (lag > lagHigh * lagHalveFactor) perTick = Math.min(perTick, Math.max(MIN_PER_TICK, Math.floor(perTick / 2)));
    }
    lastPlan = { at: now, size: 0, perTick, headroom, ready: ready.length, shortfall };
    if (perTick <= 0) return [];

    const chosen = [];
    const taken = new Set();
    for (const bot of ready) {
      const id = positive(bot.id);
      if (urgent.has(id) && chosen.length < perTick) { chosen.push(id); taken.add(id); urgent.delete(id); }
    }
    // Idle pilots where a player can see them go next: a pilot sitting docked
    // near a player is the one that looks dead.
    for (const bot of ready) {
      const id = positive(bot.id);
      if (bot.near === true && !taken.has(id) && chosen.length < perTick) { chosen.push(id); taken.add(id); }
    }
    // Even mix: queue per specialty, longest idle first.
    const queues = new Map();
    for (const bot of ready) {
      const id = positive(bot.id);
      if (taken.has(id)) continue;
      const key = String(bot.specialty || "other");
      if (!queues.has(key)) queues.set(key, []);
      queues.get(key).push(id);
    }
    for (const list of queues.values()) {
      for (let i = list.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        const tmp = list[i];
        list[i] = list[j];
        list[j] = tmp;
      }
      list.sort((a, b) => (entry(a).lastTriedAt - entry(b).lastTriedAt) || (entry(a).idleSince - entry(b).idleSince));
    }
    const rosterBySpecialty = snapshot.rosterBySpecialty || {};
    const working = { ...(snapshot.workingBySpecialty || {}) };
    const share = (key) => (Number(working[key]) || 0) / Math.max(1, Number(rosterBySpecialty[key]) || 1);
    const rosterCorp = snapshot.rosterByCorp || {};
    const workingCorp = { ...(snapshot.workingByCorp || {}) };
    const corpOf = new Map();
    for (const bot of ready) if (positive(bot.corporationID)) corpOf.set(positive(bot.id), String(positive(bot.corporationID)));
    const corpShare = (corp) => (corp ? (Number(workingCorp[corp]) || 0) / Math.max(1, Number(rosterCorp[corp]) || 1) : 1);
    while (chosen.length < perTick && queues.size) {
      let best = null;
      for (const [key, list] of queues) {
        if (!list.length) { queues.delete(key); continue; }
        if (best === null || share(key) < share(best)) best = key;
      }
      if (best === null) break;
      // Within the specialty: the bot whose corporation has the smallest
      // share of its pilots working (longest idle breaks ties, as queued).
      const list = queues.get(best);
      let pick = 0;
      if (corpOf.size) {
        let low = Infinity;
        for (let index = 0; index < list.length; index += 1) {
          const value = corpShare(corpOf.get(list[index]));
          if (value < low) { low = value; pick = index; }
        }
      }
      const id = list.splice(pick, 1)[0];
      chosen.push(id);
      working[best] = (Number(working[best]) || 0) + 1;
      const corp = corpOf.get(id);
      if (corp) workingCorp[corp] = (Number(workingCorp[corp]) || 0) + 1;
    }
    for (const id of chosen) {
      inFlight.set(id, now);
      entry(id).lastTriedAt = now;
    }
    lastPlan.size = chosen.length;
    return chosen;
  }

  // results: [{ id, outcome: assigned|nothing|failed|skipped, kind, reason }]
  function report(results, now = Date.now()) {
    for (const result of Array.isArray(results) ? results : []) {
      const id = positive(result.id);
      if (!id) continue;
      inFlight.delete(id);
      const row = entry(id);
      if (result.outcome === "assigned") {
        row.failures = 0;
        row.nextTryAt = 0;
        row.idleSince = 0;
      } else if (result.outcome === "skipped") {
        row.nextTryAt = now + SKIP_RETRY_MS;
      } else {
        row.failures += 1;
        const delay = Math.min(row.near ? NEAR_RETRY_MS : MAX_RETRY_MS, BASE_RETRY_MS * 2 ** (row.failures - 1));
        row.nextTryAt = now + Math.round(delay * (0.85 + random() * 0.3));
      }
      history.push({ at: now, outcome: String(result.outcome || "skipped"), kind: String(result.kind || ""), reason: String(result.reason || "").slice(0, 120) });
    }
    while (history.length && now - history[0].at > HISTORY_MS) history.shift();
    if (history.length > 20_000) history.splice(0, history.length - 20_000);
  }

  function noteIdle(id) {
    id = positive(id);
    if (!id) return;
    urgent.add(id);
    const row = entry(id);
    row.nextTryAt = 0;
    row.failures = 0;
  }

  function status(now = Date.now()) {
    const recent = history.filter((item) => now - item.at <= 60_000);
    const count = (list, outcome) => list.filter((item) => item.outcome === outcome).length;
    const reasons = new Map();
    const kinds = new Map();
    for (const item of history) {
      if (item.outcome === "assigned") kinds.set(item.kind, (kinds.get(item.kind) || 0) + 1);
      else if (item.reason) reasons.set(item.reason, (reasons.get(item.reason) || 0) + 1);
    }
    let backingOff = 0;
    for (const row of bots.values()) if (row.idleSince && row.nextTryAt > now) backingOff += 1;
    return {
      ticks,
      cap,
      scale: lastScale,
      perTick: lastPlan.perTick || 0,
      readyIdle: lastPlan.ready || 0,
      headroom: lastPlan.headroom || 0,
      lastPlanSize: lastPlan.size || 0,
      floorShortfall: lastPlan.shortfall || 0,
      inFlight: inFlight.size,
      urgent: urgent.size,
      backingOff,
      lastMinute: { assigned: count(recent, "assigned"), nothing: count(recent, "nothing"), failed: count(recent, "failed"), skipped: count(recent, "skipped") },
      tenMinutes: { assigned: count(history, "assigned"), nothing: count(history, "nothing"), failed: count(history, "failed"), skipped: count(history, "skipped") },
      assignedKinds: Object.fromEntries([...kinds].sort((a, b) => b[1] - a[1]).slice(0, 12)),
      topReasons: [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([reason, n]) => ({ reason, n })),
      snapshotAt: lastSnapshot ? lastSnapshot.now : null,
    };
  }

  return { plan, report, noteIdle, status, _state: { bots, urgent, inFlight, history } };
}

module.exports = { createPlanner, FILL_SECONDS, BASE_RETRY_MS, MAX_RETRY_MS };
