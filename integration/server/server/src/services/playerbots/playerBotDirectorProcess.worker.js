"use strict";

// The director process. Forked by playerBotDirectorProcessRuntime.js; talks
// over IPC only. It loads no game modules, so a slow plan never stalls the
// game server, and a crash here only pauses new job assignments.

const { createPlanner } = require("./playerBotDirectorPlanner");

const planner = createPlanner();

function send(message) {
  if (typeof process.send === "function" && process.connected) {
    try { process.send(message); } catch (_) { /* parent gone */ }
  }
}

process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  try {
    if (message.type === "snapshot") {
      const ids = planner.plan(message.snapshot || {});
      send({ type: "plan", seq: message.seq, characterIDs: ids, status: planner.status(Number(message.snapshot && message.snapshot.now) || Date.now()) });
    } else if (message.type === "results") {
      planner.report(message.results, Number(message.now) || Date.now());
    } else if (message.type === "idle") {
      for (const id of Array.isArray(message.characterIDs) ? message.characterIDs : []) planner.noteIdle(id);
    } else if (message.type === "status") {
      send({ type: "status", status: planner.status() });
    }
  } catch (error) {
    send({ type: "error", message: String(error && error.message || error).slice(0, 300) });
  }
});

process.on("disconnect", () => process.exit(0));
send({ type: "ready", pid: process.pid });
