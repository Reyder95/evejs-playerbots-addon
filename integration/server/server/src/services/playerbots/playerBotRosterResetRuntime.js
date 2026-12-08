"use strict";

// "Delete all bots": removes every playerbot so the roster can be seeded
// again from scratch. Autonomous work and seeding are switched off first.
// Each pilot then has its market orders cancelled (returning buy-order
// escrow), its operation and industry cycle closed, its actor session taken
// off line, its roster record removed, and its character deleted through the
// normal EveJS character deletion, which hands its assets to its player
// corporation. A bot CEO goes last in its corporation: once it is the only
// member left it resigns, and the game liquidates the corporation (closed,
// offices and alliance cleared) before the CEO is deleted. EveJS refuses to
// delete a corporation's CEO, and that refusal used to go unnoticed, leaving
// "ghost" corporations with a CEO that was no longer a bot (kroryan#51).
// Bot-run corporations left without members stop being reused, so new bots
// found new corporations. Human characters and human-led corporations are not
// touched.
//
// Work runs in small batches between server ticks. Progress is stored in the
// playerBots table, and a reset interrupted by a restart resumes when asked
// for its status or started again.

function flushRowsSyncOrTable(targetRepo, table, rowKeys) {
  if (Array.isArray(rowKeys) && rowKeys.length > 0) {
    if (targetRepo && typeof targetRepo.flushRowsSync === "function") {
      try {
        return targetRepo.flushRowsSync(table, rowKeys);
      } catch (err) {
        if (err && err.code === "GAMESTORE_SAVE_CALL_REFUSED") {
          return { success: true, flushed: false, deferredToGroupSave: true };
        }
        throw err;
      }
    }
    if (targetRepo && targetRepo.domain === "service:playerbots") {
      try {
        const gs = require("../../gameStore");
        if (
          gs &&
          typeof gs.flushRowsSync === "function" &&
          typeof gs.read === "function" &&
          targetRepo.read(table, "/").data === gs.read(table, "/").data
        ) {
          return gs.flushRowsSync(table, rowKeys);
        }
      } catch (err) {
        if (err && err.code === "GAMESTORE_SAVE_CALL_REFUSED") {
          return { success: true, flushed: false, deferredToGroupSave: true };
        }
      }
    }
  }
  try {
    return targetRepo.flushTableSync(table);
  } catch (err) {
    if (err && err.code === "GAMESTORE_SAVE_CALL_REFUSED") {
      return { success: true, flushed: false, deferredToGroupSave: true };
    }
    throw err;
  }
}

function cascadeRemoveBotRecords(targetRepo, tableName, rawCharacterID) {
  const id = Math.trunc(Number(rawCharacterID) || 0);
  if (!Number.isSafeInteger(id) || id <= 0 || !targetRepo) return [];
  const perBotRowKeys = [
    `_playerBotDirectorBot_${id}`,
    `_playerBotInterrupt_${id}`,
    `_playerBotSkillEvo_${id}`,
    `_localDefenseDecision_${id}`,
  ];
  for (const key of perBotRowKeys) {
    try {
      targetRepo.remove(tableName, `/${key}`);
    } catch (_) {}
  }
  try {
    targetRepo.remove(tableName, `/_combatProgress/${id}`);
    const cp = targetRepo.read(tableName, "/_combatProgress");
    if (
      cp &&
      cp.success &&
      cp.data &&
      typeof cp.data === "object" &&
      Object.prototype.hasOwnProperty.call(cp.data, String(id))
    ) {
      const nextCp = { ...cp.data };
      delete nextCp[String(id)];
      targetRepo.write(tableName, "/_combatProgress", nextCp);
    }
  } catch (_) {}
  try {
    const histTable = "playerBotOperationHistory";
    if (typeof targetRepo.ensureTable === "function") targetRepo.ensureTable(histTable);
    const removedHistKeys = [String(id)];
    targetRepo.remove(histTable, `/${id}`);
    const allHist = targetRepo.read(histTable, "/");
    if (allHist && allHist.success && allHist.data && typeof allHist.data === "object") {
      for (const [hKey, hEntry] of Object.entries(allHist.data)) {
        if (hKey !== String(id) && hEntry && Number(hEntry.characterID) === id) {
          targetRepo.remove(histTable, `/${hKey}`);
          removedHistKeys.push(hKey);
        }
      }
    }
    flushRowsSyncOrTable(targetRepo, histTable, removedHistKeys);
  } catch (_) {}
  try { require("./playerBotInterruptRuntime").forgetPilot?.(id); } catch (_) {}
  try { require("./playerBotCombatProgressRuntime").forgetPilot?.(id); } catch (_) {}
  try { require("./playerBotDirectorRuntime").forgetRemovedPilotDirectorState?.(id); } catch (_) {}
  try { require("./playerBotOperationRuntime").forgetRemovedPilotOperationHistory?.(id); } catch (_) {}
  try {
    const fitSkills = require("./playerBotFitSkills");
    fitSkills._testing?.evoStateCache?.delete?.(id);
    fitSkills._testing?.lastCheckedAt?.delete?.(id);
  } catch (_) {}
  try { require("./playerBotFitCatalogRuntime").forget?.({ characterID: id }); } catch (_) {}
  const extraFlushedKeys = [];
  try {
    const cf = targetRepo.read(tableName, "/_playerBotCatalogFits");
    if (
      cf &&
      cf.success &&
      cf.data &&
      typeof cf.data === "object" &&
      Object.prototype.hasOwnProperty.call(cf.data, String(id))
    ) {
      const nextCf = { ...cf.data };
      delete nextCf[String(id)];
      targetRepo.write(tableName, "/_playerBotCatalogFits", nextCf);
      extraFlushedKeys.push("_playerBotCatalogFits");
    }
  } catch (_) {}
  return [
    ...perBotRowKeys,
    `_combatProgress\u001f${id}`,
    "_combatProgress",
    ...extraFlushedKeys,
  ];
}

const TABLE = "playerBots";
const STATE_PATH = "/_rosterReset";
const CONFIRMATION = "DELETE ALL BOTS";
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 250;
const MAX_ATTEMPTS = 5;
const MAX_WAITS = 200;

let running = false;

function defaultDeps() {
  const repo = require("../../gameStore/tableRepository").createTableRepository("service:playerbots", { strict: true });
  return {
    repo,
    playerBots: () => require("./playerBotRuntime"),
    configuration: () => require("./playerBotConfigurationRuntime"),
    director: () => require("./playerBotDirectorRuntime"),
    operations: () => require("./playerBotOperationRuntime"),
    cycles: () => require("./playerBotIndustryCycleRuntime"),
    space: () => require("./playerBotSpaceRuntime"),
    economy: () => require("./playerBotEconomyRuntime"),
    market: () => new (require("../market/marketProxyService"))(),
    characters: () => require("../character/characterState"),
    deletion: () => require("../character/characterDeletionRuntime"),
    corporations: () => require("../corporation/corporationState"),
    corporationRuntime: () => require("../corporation/corporationRuntimeState"),
    registry: () => new (require("../corporation/corpRegistryRuntime"))(),
    log: () => require("../../utils/logger"),
    schedule: (callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      if (typeof timer.unref === "function") timer.unref();
    },
    now: () => Date.now(),
  };
}

let deps = defaultDeps();

function configure(overrides = {}) {
  deps = { ...defaultDeps(), ...overrides };
  running = false;
}

function readState() {
  deps.repo.ensureTable(TABLE);
  const result = deps.repo.read(TABLE, STATE_PATH);
  return result.success && result.data && typeof result.data === "object" ? { ...result.data } : null;
}

function writeState(state) {
  deps.repo.ensureTable(TABLE);
  deps.repo.write(TABLE, STATE_PATH, state);
  flushRowsSyncOrTable(deps.repo, TABLE, ["_rosterReset"]);
  return state;
}

function publicState(state) {
  if (!state) return { status: "idle" };
  return {
    status: state.status,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt || null,
    total: state.total,
    removed: state.removed,
    remaining: (state.pending || []).length,
    failed: (state.failures || []).length,
    failures: (state.failures || []).slice(-10),
    corporationsReleased: state.corporationsReleased || 0,
    seedAfterReset: state.seedAfterReset === true,
  };
}

function getStatus() {
  const state = readState();
  // A restart interrupted a reset: carry on with what is left.
  if (state && state.status === "running" && !running) scheduleBatch();
  return publicState(state);
}

function startReset(options = {}) {
  if (String(options.confirmation || "").trim() !== CONFIRMATION) {
    return { success: false, message: `Type ${CONFIRMATION} to confirm.` };
  }
  const existing = readState();
  if (existing && existing.status === "running") {
    if (!running) scheduleBatch();
    return { success: true, state: publicState(existing), message: "A roster reset is already running." };
  }
  const configuration = deps.configuration();
  const switchedOff = configuration.updateSettings({ autoworkEnabled: false, rosterSeedEnabled: false });
  if (!switchedOff.success) return { success: false, message: switchedOff.message };
  setDirectorEnabled(false);
  try {
    require("./playerBotWildfireRuntime").noteRosterReset();
  } catch (_) {
    // The roster reset does not depend on it.
  }
  const listed = deps.playerBots().listBots();
  const corporationIDs = [...new Set(listed.map((bot) => Number(bot.corporationID)).filter(Boolean))];
  // CEOs last: each closes its corporation once its members are gone.
  const ceoIDs = new Set(corporationIDs.map((id) => Number((deps.corporations().getCorporationRecord(id) || {}).ceoID) || 0).filter(Boolean));
  const bots = [...listed.filter((bot) => !ceoIDs.has(Number(bot.characterID))), ...listed.filter((bot) => ceoIDs.has(Number(bot.characterID)))];
  const state = writeState({
    status: "running",
    startedAt: new Date(deps.now()).toISOString(),
    total: bots.length,
    removed: 0,
    pending: bots.map((bot) => ({ characterID: Number(bot.characterID), characterName: bot.characterName, attempts: 0 })),
    failures: [],
    corporationIDs,
    corporationsReleased: 0,
    seedAfterReset: options.seedAfterReset === true,
  });
  scheduleBatch();
  return { success: true, state: publicState(state), message: `Removing ${bots.length} playerbot(s).` };
}

function setDirectorEnabled(enabled) {
  try {
    const director = deps.director();
    if (typeof director.setEnabled === "function") director.setEnabled(enabled);
  } catch (error) {
    warn(`Roster reset could not ${enabled ? "resume" : "pause"} the director: ${error.message}`);
  }
}

function scheduleBatch() {
  if (running) return;
  running = true;
  deps.schedule(() => { runBatch().catch((error) => warn(`Roster reset batch failed: ${error.message}`)); }, BATCH_DELAY_MS);
}

function warn(message) {
  try { deps.log().warn(`[PlayerBots] ${message}`); } catch (_) { /* logger unavailable */ }
}

async function runBatch() {
  const state = readState();
  if (!state || state.status !== "running") { running = false; return; }
  const batch = state.pending.splice(0, BATCH_SIZE);
  for (const entry of batch) {
    let outcome;
    try {
      outcome = await removePilot(entry.characterID);
    } catch (error) {
      outcome = { success: false, message: String(error && error.message || error).slice(0, 180) };
    }
    if (outcome.success) {
      state.removed += 1;
      continue;
    }
    // A CEO waiting for its members is not a failed attempt.
    if (outcome.wait) {
      entry.waits = (Number(entry.waits) || 0) + 1;
      entry.message = outcome.message;
      if (entry.waits <= MAX_WAITS) { state.pending.push(entry); continue; }
    }
    entry.attempts += 1;
    entry.message = outcome.message;
    if (entry.attempts >= MAX_ATTEMPTS) state.failures.push(entry);
    else state.pending.push(entry);
  }
  if (!state.pending.length) {
    state.corporationsReleased = releaseEmptyCorporations(state.corporationIDs || []);
    state.status = "done";
    state.finishedAt = new Date(deps.now()).toISOString();
    writeState(state);
    running = false;
    if (state.seedAfterReset) {
      deps.configuration().updateSettings({ autoworkEnabled: true, rosterSeedEnabled: true });
      setDirectorEnabled(true);
    }
    try {
      deps.log().info(`[PlayerBots] Roster reset finished: ${state.removed} of ${state.total} pilot(s) removed, ${state.failures.length} failed, ${state.corporationsReleased} corporation(s) released.`);
    } catch (_) { /* logger unavailable */ }
    return;
  }
  writeState(state);
  running = false;
  scheduleBatch();
}

async function removePilot(characterID) {
  const bots = deps.playerBots();
  const bot = (typeof bots.getBotByCharacterID === "function" ? bots.getBotByCharacterID(characterID) : null) ||
    { characterID, characterName: `Bot ${characterID}` };
  const space = deps.space();
  let character = deps.characters().getCharacterRecord(characterID);
  if (character && !character.isDeleted) {
    const closing = await closeOwnCorporation(bot, character);
    if (closing) return closing;
    character = deps.characters().getCharacterRecord(characterID) || character;
  }
  if (character && !character.isDeleted) {
    // Cancel orders while the pilot still has a session to act with.
    const orders = deps.economy().listOpenOrdersForOwner(characterID);
    if (orders.length) {
      const session = space.getActorSession(bot);
      const market = deps.market();
      for (const order of orders) {
        try {
          await market.Handle_CancelCharOrder([Number(order.order_id)], session);
        } catch (error) {
          warn(`Roster reset could not cancel order ${order.order_id} of ${characterID}: ${String(error && error.message || error).slice(0, 120)}`);
        }
      }
    }
  }
  deps.operations().retireOperationForRemovedPilot(characterID, "The pilot was removed by a roster reset.");
  deps.cycles().retireCycleForRemovedPilot(characterID, "The pilot was removed by a roster reset.");
  bots.removeBotRecord(characterID);
  if (deps && deps.repo) {
    const numericPilotID = Math.trunc(Number(characterID) || 0);
    if (numericPilotID > 0) {
      const cascadedRows = cascadeRemoveBotRecords(deps.repo, TABLE, numericPilotID);
      flushRowsSyncOrTable(deps.repo, TABLE, [String(numericPilotID), ...cascadedRows]);
    }
  }
  space.releaseActor(characterID);
  if (!character || character.isDeleted) return { success: true };
  // Bots are removed at once; the biomass timer is for human players.
  const update = deps.characters().updateCharacterRecord(characterID, (record) => ({
    ...record,
    deletePrepareDateTime: String((BigInt(deps.now() - 60_000) * 10_000n) + 116_444_736_000_000_000n),
  }));
  if (!update || update.success === false) return { success: false, message: "Could not queue the character for deletion." };
  try {
    const deleted = deps.deletion().deleteCharacter(characterID, Number(character.accountId) || 0);
    // EveJS answers a refusal (CanNotDeleteCEO) instead of throwing it.
    if (deleted && deleted.success === false) return { success: false, message: String(deleted.errorMsg || "The character could not be deleted.").slice(0, 180) };
  } catch (error) {
    return { success: false, message: String(error && error.message || error).slice(0, 180) };
  }
  return { success: true };
}

// The pilot is the CEO of a player corporation: hand it to a human member if
// there is one, else close it once the pilot is its last member. Returns null
// when the pilot may be deleted now, or an outcome to retry later.
async function closeOwnCorporation(bot, character) {
  const corporationID = Number(character.corporationID) || 0;
  const corporations = deps.corporations();
  const corporation = corporationID ? corporations.getCorporationRecord(corporationID) : null;
  if (!corporation || corporation.isNPC === true || corporation.deleted || Number(corporation.ceoID) !== Number(bot.characterID)) return null;
  const bots = deps.playerBots();
  const others = (corporations.getCharacterIDsInCorporation(corporationID) || []).map(Number)
    .filter((id) => id && id !== Number(bot.characterID))
    .filter((id) => { const record = deps.characters().getCharacterRecord(id); return record && !record.isDeleted && !record.deletedAt; });
  const humans = others.filter((id) => !(typeof bots.hasBotProfile === "function" && bots.hasBotProfile(id)));
  if (others.length > humans.length) return { success: false, wait: true, message: `CEO of ${corporation.corporationName || corporationID}: waiting for its ${others.length - humans.length} bot member(s) to be removed.` };
  // A liquidation already asked for settles on its own: wait, never ask twice.
  if (liquidating.has(corporationID)) return { success: false, wait: true, message: `${corporation.corporationName || corporationID}: its liquidation is still settling.` };
  let session;
  try { session = bots.createBotSession(bot, character); } catch (error) { return { success: false, message: `No session to resign as CEO: ${String(error && error.message || error).slice(0, 120)}` }; }
  try {
    if (!humans.length) liquidating.add(corporationID);
    await Promise.resolve(deps.registry().Handle_ResignFromCEO(humans.length ? [humans[0]] : [], session));
  } catch (error) {
    liquidating.delete(corporationID);
    return { success: false, message: `Could not resign as CEO of ${corporation.corporationName || corporationID}: ${String(error && error.message || error).slice(0, 120)}` };
  }
  const after = corporations.getCorporationRecord(corporationID) || {};
  const stillCeo = Number(after.ceoID) === Number(bot.characterID) && !after.deleted &&
    Number((deps.characters().getCharacterRecord(bot.characterID) || {}).corporationID) === corporationID;
  if (stillCeo) return { success: false, wait: liquidating.has(corporationID), message: `${corporation.corporationName || corporationID} is not closed yet; its liquidation is still pending.` };
  liquidating.delete(corporationID);
  return null;
}
const liquidating = new Set(); // corporationIDs whose bot CEO resigned to close them

// A bot-run corporation with no members left stops being found by its
// founding marker, so the next seeding run founds a new one instead of
// joining a corporation whose CEO no longer exists.
function releaseEmptyCorporations(corporationIDs) {
  let released = 0;
  const corporations = deps.corporations();
  const runtime = deps.corporationRuntime();
  for (const corporationID of corporationIDs) {
    const record = corporations.getCorporationRecord(corporationID);
    if (!record || record.isNPC === true || !record.foundingOperationID) continue;
    const members = typeof runtime.listCorporationMembers === "function"
      ? runtime.listCorporationMembers(corporationID).filter((member) => member && member.deleted !== true && Number(member.deleted) !== 1)
      : [];
    const living = members.filter((member) => {
      const character = deps.characters().getCharacterRecord(member.characterID);
      return character && !character.isDeleted && Number(character.corporationID) === Number(corporationID);
    });
    if (living.length) continue;
    const result = runtime.updateCorporationRecord(corporationID, {
      // EveJS 261125.3's corporation profile has no field for the old ID.
      foundingOperationID: null,
    });
    if (result && result.success !== false) released += 1;
  }
  return released;
}

module.exports = {
  CONFIRMATION,
  configure,
  getStatus,
  startReset,
  _testing: { removePilot, releaseEmptyCorporations, runBatch, readState, closeOwnCorporation },
};
