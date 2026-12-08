"use strict";

// Projects and their steps (coordinator, Stage 0; Luna, 2026-12-08).
//
// A project is a goal of a fleet, corporation or alliance (or one of Luna's
// own from the dashboard), broken into steps of known types. This module only
// keeps them: one gameStore row, written in a batch every SAVE_EVERY_MS and at
// once on milestones and failures.
//
// Project clocks pause while the server is down and during the first hour
// after a start (the settle hour), so deadlines and council reviews never run
// out while the bots are still waking up. `clock()` is that paused time in ms.
// On a restart, steps that were in flight go back to pending and keep their
// retry counts.

const ROW = "/_playerBotProjects";
const SAVE_EVERY_MS = 60_000;
const SETTLE_MS = 60 * 60_000;
const MAX_TICK_GAP_MS = 2 * 60_000;
const MAX_FINISHED = 200;

const LEVELS = Object.freeze(["fleet", "corporation", "alliance"]);
const VISIBILITY = Object.freeze(["public", "private"]);
const SOURCES = Object.freeze(["rules", "brain", "luna", "news"]);
const STEP_TYPES = Object.freeze(["fly", "buy", "build", "haul", "fight", "hold"]);
const PROJECT_STATUS = Object.freeze(["queued", "active", "paused", "done", "failed", "cancelled"]);
const STEP_STATUS = Object.freeze(["pending", "in-flight", "done", "failed", "stalled"]);
const FINISHED = new Set(["done", "failed", "cancelled"]);

const lazy = (file) => { let cached; return () => (cached ||= require(file)); };
const deps = {
  repo: () => require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true }),
  feature: lazy("./playerBotFeatureLog"),
};

let data = null; // { seq, projects: { id: project }, steps: { id: step }, clock: { activeMs } }
let bootAt = Date.now();
let lastTickAt = 0;
let lastSaveAt = 0;
let dirty = false;

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function blank() {
  return { seq: 0, projects: {}, steps: {}, clock: { activeMs: 0 } };
}

function load() {
  if (data) return data;
  data = blank();
  try {
    const store = deps.repo();
    store.ensureTable("playerBots");
    const result = store.read("playerBots", ROW);
    if (result && result.success && result.data && typeof result.data === "object") {
      data = { ...blank(), ...result.data, clock: { activeMs: Math.max(0, Number(result.data.clock && result.data.clock.activeMs) || 0) } };
    }
  } catch (_) { /* fresh */ }
  // A restart: steps in flight go back to pending, keeping their retries.
  let requeued = 0;
  for (const step of Object.values(data.steps)) {
    if (step && step.status === "in-flight") {
      step.status = "pending";
      step.characterID = 0;
      requeued += 1;
    }
  }
  if (requeued) {
    dirty = true;
    note("requeued", `${requeued} step(s) in flight at shutdown are pending again`);
  }
  return data;
}

function note(event, text) {
  try { deps.feature().note("projects", event, text); } catch (_) { /* log is a bonus */ }
}

function save(force = false, now = Date.now()) {
  if (!data || !dirty) return false;
  if (!force && now - lastSaveAt < SAVE_EVERY_MS) return false;
  lastSaveAt = now;
  dirty = false;
  try { deps.repo().write("playerBots", ROW, data); return true; } catch (_) { dirty = true; return false; }
}

// Advance the project clock; called on the coordinator's tick. Nothing moves
// during the settle hour, and a gap longer than MAX_TICK_GAP_MS (a frozen
// loop) counts as that much only.
function tick(now = Date.now()) {
  load();
  if (now - bootAt < SETTLE_MS) { lastTickAt = 0; return clock(); }
  if (lastTickAt) {
    data.clock.activeMs += Math.max(0, Math.min(now - lastTickAt, MAX_TICK_GAP_MS));
    dirty = true;
  }
  lastTickAt = now;
  save(false, now);
  return clock();
}

function clock() {
  return Math.round(Number(load().clock.activeMs) || 0);
}

function settling(now = Date.now()) {
  return now - bootAt < SETTLE_MS;
}

function clean(text, max = 120) {
  return String(text || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

// Make a project. Returns { success, project } or { success: false, message }.
// spec: { title, level, ownerCorporationID, allianceID, fleetID, template,
//   visibility, source, budgetIsk, deadlineHours (0 or none: no deadline),
//   priority, steps: [{ type, role, title, params }] }
function createProject(spec = {}) {
  load();
  const level = String(spec.level || "");
  if (!LEVELS.includes(level)) return { success: false, message: `Unknown level "${clean(level, 20)}".` };
  const source = String(spec.source || "rules");
  if (!SOURCES.includes(source)) return { success: false, message: `Unknown source "${clean(source, 20)}".` };
  const visibility = String(spec.visibility || "public");
  if (!VISIBILITY.includes(visibility)) return { success: false, message: `Unknown visibility "${clean(visibility, 20)}".` };
  const steps = Array.isArray(spec.steps) ? spec.steps : [];
  if (!steps.length) return { success: false, message: "A project needs at least one step." };
  // Parts that fit no step type are rejected with a reason.
  const unknown = steps.filter((step) => !STEP_TYPES.includes(String(step && step.type || "")));
  if (unknown.length) return { success: false, message: `No step type for: ${unknown.map((step) => clean(step && (step.title || step.type), 40)).join(", ")}.` };
  const owner = level === "alliance" ? positive(spec.allianceID) : level === "fleet" ? positive(spec.fleetID) : positive(spec.ownerCorporationID);
  if (!owner) return { success: false, message: `A ${level} project needs its ${level === "alliance" ? "alliance" : level === "fleet" ? "fleet" : "corporation"}.` };
  data.seq += 1;
  const id = `P${data.seq}`;
  const now = clock();
  const deadlineHours = Math.max(0, Number(spec.deadlineHours) || 0);
  const project = {
    id,
    title: clean(spec.title || spec.template || "Project"),
    template: clean(spec.template || "free-form", 40),
    level,
    ownerCorporationID: positive(spec.ownerCorporationID),
    allianceID: positive(spec.allianceID),
    fleetID: positive(spec.fleetID),
    visibility,
    source,
    // Luna's projects skip the caps and the council: they start at once.
    status: source === "luna" ? "active" : "queued",
    priority: Math.max(0, Math.min(100, Number(spec.priority) || 50)),
    budgetIsk: Math.max(0, Math.round(Number(spec.budgetIsk) || 0)),
    spentIsk: 0,
    createdAt: new Date().toISOString(),
    createdClock: now,
    deadlineClock: deadlineHours ? now + Math.round(deadlineHours * 3_600_000) : 0,
    stepIDs: [],
    history: [],
  };
  steps.forEach((step, index) => {
    const stepID = `${id}.${index + 1}`;
    data.steps[stepID] = {
      id: stepID,
      projectID: id,
      order: index + 1,
      type: String(step.type),
      role: clean(step.role || "", 30),
      title: clean(step.title || step.type, 80),
      params: step.params && typeof step.params === "object" ? JSON.parse(JSON.stringify(step.params)) : {},
      status: "pending",
      retries: 0,
      characterID: 0,
      updatedClock: now,
    };
    project.stepIDs.push(stepID);
  });
  data.projects[id] = project;
  record(project, `Created (${source}, ${visibility}).`);
  dirty = true;
  save(true);
  note("created", `${id} ${project.title} (${level} ${owner}, ${source}, ${visibility})`);
  return { success: true, project: view(project) };
}

function record(project, message) {
  project.history.push({ at: new Date().toISOString(), clock: clock(), message: clean(message, 200) });
  if (project.history.length > 30) project.history.splice(0, project.history.length - 30);
}

// Change a project's status. Milestones and failures are saved at once.
function setStatus(projectID, status, reason = "") {
  load();
  const project = data.projects[String(projectID)];
  if (!project) return { success: false, message: "No such project." };
  if (!PROJECT_STATUS.includes(status)) return { success: false, message: `Unknown status "${clean(status, 20)}".` };
  if (project.status === status) return { success: true, project: view(project) };
  const before = project.status;
  project.status = status;
  record(project, `${before} → ${status}${reason ? `: ${reason}` : ""}`);
  dirty = true;
  save(true);
  note(status === "active" && before === "queued" ? "started" : status, `${project.id} ${project.title}${reason ? `: ${clean(reason, 120)}` : ""}`);
  if (FINISHED.has(status)) trimFinished();
  return { success: true, project: view(project) };
}

// Keep the most recent finished projects only.
function trimFinished() {
  const finished = Object.values(data.projects).filter((project) => FINISHED.has(project.status))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  for (const project of finished.slice(MAX_FINISHED)) {
    for (const stepID of project.stepIDs || []) delete data.steps[stepID];
    delete data.projects[project.id];
  }
}

function view(project) {
  const steps = (project.stepIDs || []).map((stepID) => data.steps[stepID]).filter(Boolean);
  const counts = {};
  for (const step of steps) counts[step.status] = (counts[step.status] || 0) + 1;
  return {
    ...project,
    history: [...project.history],
    steps: steps.map((step) => ({ ...step, params: { ...step.params } })),
    stepCounts: counts,
    progress: steps.length ? Math.round(100 * (counts.done || 0) / steps.length) : 0,
    overdue: Boolean(project.deadlineClock && clock() > project.deadlineClock && !FINISHED.has(project.status)),
  };
}

function list() {
  load();
  return Object.values(data.projects).map(view);
}

// Small rows for the coordinator's snapshot (never the step parameters).
function summaries() {
  load();
  return Object.values(data.projects).filter((project) => !FINISHED.has(project.status)).map((project) => ({
    id: project.id,
    level: project.level,
    ownerCorporationID: project.ownerCorporationID,
    allianceID: project.allianceID,
    fleetID: project.fleetID,
    visibility: project.visibility,
    source: project.source,
    status: project.status,
    priority: project.priority,
    steps: (project.stepIDs || []).length,
    stepsInFlight: (project.stepIDs || []).filter((stepID) => data.steps[stepID] && data.steps[stepID].status === "in-flight").length,
  }));
}

function status(now = Date.now()) {
  load();
  const byStatus = {};
  for (const project of Object.values(data.projects)) byStatus[project.status] = (byStatus[project.status] || 0) + 1;
  return { projects: Object.keys(data.projects).length, steps: Object.keys(data.steps).length, byStatus, clockMs: clock(),
    settling: settling(now), settleEndsAt: new Date(bootAt + SETTLE_MS).toISOString() };
}

module.exports = {
  LEVELS,
  SOURCES,
  STEP_TYPES,
  STEP_STATUS,
  createProject,
  setStatus,
  list,
  summaries,
  tick,
  clock,
  settling,
  save,
  status,
  _testing: {
    deps,
    // The next call loads the row again through deps.repo.
    reset({ bootedAt = Date.now() } = {}) {
      data = null;
      bootAt = bootedAt;
      lastTickAt = 0;
      lastSaveAt = 0;
      dirty = false;
    },
    raw: () => data,
    SETTLE_MS,
    MAX_TICK_GAP_MS,
  },
};
