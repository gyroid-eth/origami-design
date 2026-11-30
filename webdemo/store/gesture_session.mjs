const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;

// Provisional until Shuto's real-mouse gate. Keep every feel-sensitive gesture
// value here so lifecycle plumbing can land without pretending these are tuned.
export const GESTURE_TUNING_PROVISIONAL = Object.freeze({
  updateCoalesceWindowMs: 0,
  movementDeadbandPx: 0,
  commitMovementThresholdPx: 0,
  maxLifetimeMs: 30_000,
});

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function identifier(value, field) {
  const normalized = String(value || "");
  if (!IDENTIFIER.test(normalized)) throw new GestureSessionError("invalid_gesture", `${field} is invalid`, { field });
  return normalized;
}

function positiveDuration(value, field) {
  const normalized = Number(value);
  if (!Number.isFinite(normalized) || normalized <= 0) {
    throw new GestureSessionError("invalid_gesture", `${field} must be finite and positive`, { field });
  }
  return normalized;
}

function defaultIdFactory() {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `gesture_${uuid || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`}`;
}

export class GestureSessionError extends Error {
  constructor(code, detail = code, extra = {}) {
    super(detail);
    this.name = "GestureSessionError";
    this.code = code;
    Object.assign(this, extra);
  }
}

/**
 * Browser-safe coalescing registry. It owns only gesture drafts; the supplied
 * commit callback remains the sole path that may append a durable transaction.
 */
export function createGestureSessionRegistry({ now = () => Date.now(), idFactory = defaultIdFactory } = {}) {
  const sessions = new Map();

  function snapshot(record) {
    return deepFreeze(cloneJson({
      gestureId: record.gestureId,
      commandId: record.commandId,
      coalesceKey: record.coalesceKey,
      baseHeads: record.baseHeads,
      args: record.args,
      updateCount: record.updateCount,
      startedAt: record.startedAt,
      expiresAt: record.expiresAt,
      status: record.status,
      cancelPolicy: record.cancelPolicy,
    }));
  }

  function requireActive(gestureId) {
    const id = identifier(gestureId, "gestureId");
    const record = sessions.get(id);
    if (!record) throw new GestureSessionError("unknown_gesture", `gesture ${id} does not exist`, { gestureId: id });
    if (now() >= record.expiresAt) {
      sessions.delete(id);
      throw new GestureSessionError("gesture_expired", `gesture ${id} expired without a commit`, { gestureId: id });
    }
    if (record.status !== "active") throw new GestureSessionError("gesture_not_active", `gesture ${id} is ${record.status}`, { gestureId: id, status: record.status });
    return record;
  }

  function begin({
    commandId,
    args = {},
    baseHeads,
    coalesceKey,
    maxLifetimeMs = GESTURE_TUNING_PROVISIONAL.maxLifetimeMs,
    cancelPolicy = "discard",
  } = {}) {
    const gestureId = identifier(idFactory(), "gestureId");
    const normalizedCommandId = identifier(commandId, "commandId");
    if (!baseHeads || typeof baseHeads !== "object") throw new GestureSessionError("invalid_gesture", "baseHeads are required");
    if (cancelPolicy !== "discard") throw new GestureSessionError("invalid_gesture", "only discard cancelPolicy is supported");
    const startedAt = now();
    const record = {
      gestureId,
      commandId: normalizedCommandId,
      coalesceKey: identifier(coalesceKey || normalizedCommandId, "coalesceKey"),
      baseHeads: cloneJson(baseHeads),
      args: cloneJson(args),
      updateCount: 0,
      startedAt,
      expiresAt: startedAt + positiveDuration(maxLifetimeMs, "maxLifetimeMs"),
      status: "active",
      cancelPolicy,
      commitPromise: null,
    };
    sessions.set(gestureId, record);
    return snapshot(record);
  }

  function update(gestureId, args, { coalesceKey } = {}) {
    const record = requireActive(gestureId);
    if (coalesceKey !== undefined && identifier(coalesceKey, "coalesceKey") !== record.coalesceKey) {
      throw new GestureSessionError("gesture_coalesce_key_mismatch", "gesture update used another coalesce key", { gestureId: record.gestureId });
    }
    record.args = cloneJson(args);
    record.updateCount += 1;
    return snapshot(record);
  }

  async function commit(gestureId, commitCommand) {
    const record = requireActive(gestureId);
    if (typeof commitCommand !== "function") throw new GestureSessionError("invalid_gesture_commit", "commit callback is required");
    record.status = "committing";
    const command = deepFreeze(cloneJson({
      gestureId: record.gestureId,
      commandId: record.commandId,
      args: record.args,
      baseHeads: record.baseHeads,
      updateCount: record.updateCount,
    }));
    record.commitPromise = Promise.resolve().then(() => commitCommand(command));
    try {
      const result = await record.commitPromise;
      record.status = "committed";
      sessions.delete(record.gestureId);
      return deepFreeze({ command, result });
    } catch (error) {
      // A CAS/precondition conflict must retain the final draft so the caller can
      // inspect, retry with an explicit rebase, or cancel it. It must never append
      // a second transaction implicitly.
      record.status = "active";
      record.commitPromise = null;
      error.gesture = snapshot(record);
      throw error;
    }
  }

  function cancel(gestureId, reason = "cancel") {
    const record = requireActive(gestureId);
    record.status = "cancelled";
    sessions.delete(record.gestureId);
    return deepFreeze({ gestureId: record.gestureId, status: "cancelled", reason: String(reason), committedTransactions: 0 });
  }

  function expire() {
    const expired = [];
    for (const record of sessions.values()) {
      if (record.status === "active" && now() >= record.expiresAt) {
        sessions.delete(record.gestureId);
        expired.push(deepFreeze({ gestureId: record.gestureId, status: "expired", committedTransactions: 0 }));
      }
    }
    return deepFreeze(expired);
  }

  function close(reason = "disconnect") {
    const cancelled = [];
    for (const record of sessions.values()) {
      if (record.status !== "active") continue;
      cancelled.push(deepFreeze({ gestureId: record.gestureId, status: "cancelled", reason: String(reason), committedTransactions: 0 }));
    }
    sessions.clear();
    return deepFreeze(cancelled);
  }

  return Object.freeze({
    begin,
    update,
    commit,
    cancel,
    expire,
    close,
    get(gestureId) { return snapshot(requireActive(gestureId)); },
    get activeCount() { return sessions.size; },
  });
}
