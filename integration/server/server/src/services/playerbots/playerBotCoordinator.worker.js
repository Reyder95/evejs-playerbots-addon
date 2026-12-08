"use strict";

// The coordinator process. Forked by playerBotCoordinatorProcessRuntime.js;
// talks over IPC only. It loads no game modules, so its planning never
// stalls the game server, and a crash here only pauses new projects.

const { createPlanner } = require("./playerBotCoordinatorPlanner");

const planner = createPlanner();

function send(message) {
  if (typeof process.send === "function" && process.connected) {
    try { process.send(message); } catch (_) { /* parent gone */ }
  }
}

process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  try {
    if (message.type === "world") {
      planner.apply(message.payload, message.bytes);
      const plan = planner.plan();
      send({ type: "plan", seq: message.seq, admit: plan.admit, waiting: plan.waiting, room: plan.room, status: planner.status() });
    } else if (message.type === "status") {
      send({ type: "status", status: planner.status() });
    }
  } catch (error) {
    send({ type: "error", message: String(error && error.message || error).slice(0, 300) });
  }
});

process.on("disconnect", () => process.exit(0));
send({ type: "ready", pid: process.pid });
