"use strict";

const TABLE = "playerBotOperationHistory";
const DAY_MS = 24 * 60 * 60 * 1000;
const INTERVAL_MS = 60_000;
const BATCH_SIZE = 200;

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function archivedTime(record) {
  const value = Date.parse(record?.archivedAt || record?.completedAt || record?.updatedAt || record?.createdAt || "");
  return Number.isFinite(value) ? value : 0;
}

function older(left, right) {
  return left.at < right.at || (left.at === right.at && left.id < right.id);
}

// A bounded min-heap keeps only the newest records. Old archives contribute an
// ID to the deletion list, not a second copy of their JSON or a sortable row.
function keepNewest(heap, id, at, limit) {
  if (heap.length < limit) {
    const row = { id, at };
    let index = heap.length;
    heap.push(row);
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (!older(row, heap[parent])) break;
      heap[index] = heap[parent];
      index = parent;
    }
    heap[index] = row;
    return null;
  }
  if (at < heap[0].at || (at === heap[0].at && id <= heap[0].id)) return id;
  const evicted = heap[0].id;
  const row = heap[0];
  row.id = id;
  row.at = at;
  let index = 0;
  while (index * 2 + 1 < heap.length) {
    let child = index * 2 + 1;
    if (child + 1 < heap.length && older(heap[child + 1], heap[child])) child++;
    if (!older(heap[child], row)) break;
    heap[index] = heap[child];
    index = child;
  }
  heap[index] = row;
  return evicted;
}

function createRetention({
  repo,
  readHistory,
  invalidate,
  onError,
  env = process.env,
  now = Date.now,
  yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve)),
}) {
  const days = positiveInteger(env.EVEJS_PLAYER_BOTS_OPERATION_HISTORY_DAYS, 7);
  const maximum = positiveInteger(env.EVEJS_PLAYER_BOTS_OPERATION_HISTORY_MAX_RECORDS, 50_000);
  let pending = null;
  let nextRunAt = 0;
  let needsFlush = false;

  async function flushDurable() {
    if (!needsFlush) return;
    if (env.EVEJS_MOD_EVEJS_PLAYERBOTS_DURABLE_ASYNC_FLUSH !== "0" &&
        repo && typeof repo.flushTableDurable === "function") {
      const result = await repo.flushTableDurable(TABLE);
      if (!result?.success) throw new Error(result?.errorMsg || "PLAYERBOT_HISTORY_PRUNE_FLUSH_FAILED");
      needsFlush = false;
      return;
    }
    const result = repo.flushTableSync(TABLE);
    if (!result?.success) throw new Error(result?.errorMsg || "PLAYERBOT_HISTORY_PRUNE_FLUSH_FAILED");
    needsFlush = false;
  }

  async function run() {
    // A failed durability barrier is retried even when its rows are already
    // absent from the in-memory table on the next maintenance pass.
    await flushDurable();
    const cutoff = now() - days * DAY_MS;
    const history = readHistory();
    const heap = [];
    const candidates = [];
    let overflow = false;
    let scanned = 0;
    for (const id in history) {
      const at = archivedTime(history[id]);
      if (at < cutoff) candidates.push(id);
      else {
        const evicted = keepNewest(heap, id, at, maximum);
        if (evicted !== null) {
          candidates.push(evicted);
          overflow = true;
        }
      }
      if (++scanned % BATCH_SIZE === 0) await yieldToEventLoop();
    }
    const boundary = overflow ? heap[0] : null;
    let removed = 0;
    for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
      const current = readHistory();
      let changed = false;
      try {
        const end = Math.min(offset + BATCH_SIZE, candidates.length);
        for (let index = offset; index < end; index++) {
          const id = candidates[index];
          const record = current[id];
          if (!record) continue;
          const at = archivedTime(record);
          // Archival can continue while maintenance is parked. A refreshed row
          // must not be deleted using the earlier selection's timestamp.
          if (at >= cutoff && (!boundary || at > boundary.at || (at === boundary.at && id >= boundary.id))) continue;
          const result = repo.remove(TABLE, `/${id}`);
          if (!result?.success) throw new Error(result?.errorMsg || "PLAYERBOT_HISTORY_PRUNE_REMOVE_FAILED");
          needsFlush = changed = true;
          removed++;
        }
      } finally {
        if (changed) {
          invalidate();
          await flushDurable();
        }
      }
      if (offset + BATCH_SIZE < candidates.length) await yieldToEventLoop();
    }
    nextRunAt = now() + INTERVAL_MS;
    return { removed };
  }

  function prune() {
    if (pending) return pending;
    if (now() < nextRunAt) return Promise.resolve({ removed: 0 });
    pending = run().finally(() => { pending = null; });
    return pending;
  }

  function request() {
    if (!pending && now() >= nextRunAt) prune().catch(onError);
  }

  return { prune, request };
}

module.exports = { createRetention };
