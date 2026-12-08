"use strict";

// The coordinator's mind (Stage 0; Luna, 2026-12-08). Runs in the
// coordinator process and loads no game modules: it keeps the world from the
// server's 60-second snapshots (a full one first, then only what changed) and
// decides which queued projects may start under the caps.
//
// Caps (balanced, decided 2026-12-08):
//   fleet 1; corporation 2 public and 3 private; alliance 2 public and 1
//   private; server-wide 300 active projects and 1,500 steps in flight.
// Above them new projects wait in the queue. Luna's projects never count.

const DEFAULT_CAPS = Object.freeze({
  fleet: Object.freeze({ public: 1, private: 1, total: 1 }),
  corporation: Object.freeze({ public: 2, private: 3 }),
  alliance: Object.freeze({ public: 2, private: 1 }),
  server: Object.freeze({ projects: 300, stepsInFlight: 1_500 }),
});

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function ownerKey(project) {
  if (project.level === "alliance") return `alliance:${positive(project.allianceID)}`;
  if (project.level === "fleet") return `fleet:${positive(project.fleetID)}`;
  return `corporation:${positive(project.ownerCorporationID)}`;
}

// Which queued projects may start now. projects: the snapshot's summaries.
// Returns { admit: [ids], waiting: { id: reason }, room: { projects, steps } }.
function admit(projects = [], caps = DEFAULT_CAPS) {
  const live = (project) => project.status === "active" || project.status === "paused";
  const counted = projects.filter((project) => project.source !== "luna");
  let activeProjects = counted.filter(live).length;
  const stepsInFlight = counted.reduce((sum, project) => sum + (Number(project.stepsInFlight) || 0), 0);
  const perOwner = new Map(); // ownerKey -> { public, private, total }
  for (const project of counted.filter(live)) {
    const key = ownerKey(project);
    const row = perOwner.get(key) || { public: 0, private: 0, total: 0 };
    row[project.visibility === "private" ? "private" : "public"] += 1;
    row.total += 1;
    perOwner.set(key, row);
  }
  const queued = projects.filter((project) => project.status === "queued")
    .sort((a, b) => Number(b.source === "luna") - Number(a.source === "luna") ||
      (Number(b.priority) || 0) - (Number(a.priority) || 0) || String(a.id).localeCompare(String(b.id), "en", { numeric: true }));
  const out = { admit: [], waiting: {}, room: { projects: 0, steps: 0 } };
  for (const project of queued) {
    if (project.source === "luna") { out.admit.push(project.id); continue; }
    if (activeProjects >= caps.server.projects) { out.waiting[project.id] = "server-wide project cap"; continue; }
    const levelCaps = caps[project.level] || caps.corporation;
    const key = ownerKey(project);
    const row = perOwner.get(key) || { public: 0, private: 0, total: 0 };
    const side = project.visibility === "private" ? "private" : "public";
    if (row[side] >= levelCaps[side] || (levelCaps.total && row.total >= levelCaps.total)) {
      out.waiting[project.id] = `${project.level} ${side} cap`;
      continue;
    }
    row[side] += 1;
    row.total += 1;
    perOwner.set(key, row);
    activeProjects += 1;
    out.admit.push(project.id);
  }
  out.room = { projects: Math.max(0, caps.server.projects - activeProjects), steps: Math.max(0, caps.server.stepsInFlight - stepsInFlight) };
  return out;
}

// Apply a full snapshot or a delta: { full: true, world } or
// { full: false, set: { "key" | "key.sub": value }, remove: ["key.sub"] }.
function applyMessage(world, message) {
  if (!message || typeof message !== "object") return world;
  if (message.full) return message.world && typeof message.world === "object" ? JSON.parse(JSON.stringify(message.world)) : {};
  const next = world || {};
  for (const [path, value] of Object.entries(message.set || {})) {
    const [top, sub] = path.split(".");
    if (sub === undefined) next[top] = value;
    else {
      if (!next[top] || typeof next[top] !== "object" || Array.isArray(next[top])) next[top] = {};
      next[top][sub] = value;
    }
  }
  for (const path of message.remove || []) {
    const [top, sub] = String(path).split(".");
    if (sub === undefined) delete next[top];
    else if (next[top] && typeof next[top] === "object") delete next[top][sub];
  }
  return next;
}

function createPlanner({ caps = DEFAULT_CAPS } = {}) {
  let world = null;
  let lastPlan = { admit: [], waiting: {}, room: { projects: caps.server.projects, steps: caps.server.stepsInFlight } };
  const stats = { snapshots: 0, deltas: 0, lastBytes: 0, lastAt: 0, admitted: 0 };
  return {
    apply(message, bytes = 0) {
      world = applyMessage(world, message);
      if (message && message.full) stats.snapshots += 1; else stats.deltas += 1;
      stats.lastBytes = Number(bytes) || 0;
      stats.lastAt = Number(world && world.now) || Date.now();
      return world;
    },
    plan() {
      if (!world) return lastPlan;
      lastPlan = admit(Array.isArray(world.projects) ? world.projects : [], caps);
      stats.admitted += lastPlan.admit.length;
      return lastPlan;
    },
    status() {
      const corps = world && world.corps ? Object.keys(world.corps).length : 0;
      return { ...stats, corps, playerAreas: world && Array.isArray(world.playerAreas) ? world.playerAreas.length : 0,
        waiting: Object.keys(lastPlan.waiting).length, room: lastPlan.room };
    },
    world: () => world,
  };
}

module.exports = { DEFAULT_CAPS, admit, applyMessage, createPlanner, ownerKey };
