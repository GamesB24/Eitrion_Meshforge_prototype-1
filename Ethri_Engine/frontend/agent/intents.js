// @ts-check
// Per-body intent queue. Completion is emitted on the world bus by the companion executor.
// Original MIT code.

const DEFAULT_TIMEOUT = 20;

/**
 * @param {{ max?: number, now?: Function }} [opts]
 */
export function createIntentBook(opts = {}) {
  const max = opts.max || 8;
  let seq = 1;
  /** @type {Map<string, { id: string, bodyId: string, intent: object, started: number, timeout: number, cancelled: boolean }>} */
  const rows = new Map();

  function queued(bodyId) {
    let n = 0;
    for (const row of rows.values()) if (row.bodyId === bodyId && !row.cancelled) n += 1;
    return n;
  }

  function add(bodyId, intent, timeoutSec = DEFAULT_TIMEOUT) {
    if (queued(bodyId) >= max) {
      return { ok: false, code: 'RATE', message: 'The intent queue is full.', hint: 'wait for intent.done or send stop' };
    }
    const id = 'i_' + (seq++);
    rows.set(id, {
      id,
      bodyId,
      intent,
      started: opts.now ? opts.now() : 0,
      timeout: timeoutSec,
      cancelled: false,
    });
    return { ok: true, intentId: id };
  }

  function cancel(bodyId) {
    const ids = [];
    for (const row of rows.values()) {
      if (row.bodyId === bodyId) {
        row.cancelled = true;
        ids.push(row.id);
        rows.delete(row.id);
      }
    }
    return ids;
  }

  function complete(id) {
    rows.delete(id);
  }

  function timedOut(now) {
    const out = [];
    for (const row of rows.values()) {
      if (now - row.started > row.timeout) out.push(row);
    }
    return out;
  }

  return { add, cancel, complete, timedOut, get rows() { return rows; } };
}
