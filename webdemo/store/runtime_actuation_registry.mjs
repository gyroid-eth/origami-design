const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
}

function identifier(value, field) {
  const normalized = String(value || "");
  if (!IDENTIFIER.test(normalized)) throw new RuntimeActuationError("invalid_runtime_actuation", `${field} is invalid`, { field });
  return normalized;
}

function integer(value, field, { min = 0 } = {}) {
  const normalized = Number(value);
  if (!Number.isInteger(normalized) || normalized < min) {
    throw new RuntimeActuationError("invalid_runtime_actuation", `${field} must be an integer >= ${min}`, { field });
  }
  return normalized;
}

function finite(value, field, { min = -Infinity } = {}) {
  const normalized = Number(value);
  if (!Number.isFinite(normalized) || normalized < min) {
    throw new RuntimeActuationError("invalid_runtime_actuation", `${field} must be finite and >= ${min}`, { field });
  }
  return normalized;
}

function unitVector(value, field = "direction") {
  if (!Array.isArray(value) || value.length !== 3) throw new RuntimeActuationError("invalid_runtime_actuation", `${field} must contain three numbers`, { field });
  const vector = value.map((entry) => finite(entry, field));
  const norm = Math.hypot(...vector);
  if (!(norm > 0)) throw new RuntimeActuationError("invalid_runtime_actuation", `${field} must be non-zero`, { field });
  return vector.map((entry) => entry / norm);
}

function normalizeTermination(value, mode) {
  const raw = value ?? (mode === "hold" ? { kind: "explicit-release" } : { kind: "solver-steps", steps: 1 });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RuntimeActuationError("invalid_runtime_actuation", "termination must be an object");
  if (raw.kind === "explicit-release") return deepFreeze({ kind: "explicit-release" });
  if (raw.kind === "solver-steps") return deepFreeze({ kind: "solver-steps", steps: integer(raw.steps, "termination.steps", { min: 1 }) });
  throw new RuntimeActuationError("invalid_runtime_actuation", "termination.kind must be explicit-release or solver-steps");
}

function normalizeContext(raw) {
  if (!raw || typeof raw !== "object") throw new RuntimeActuationError("runtime_context_required", "runtime context is required");
  return deepFreeze({
    sessionId: identifier(raw.sessionId, "sessionId"),
    modeGeneration: integer(raw.modeGeneration, "modeGeneration"),
  });
}

export function normalizeForceApplyArgs(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RuntimeActuationError("invalid_runtime_actuation", "force args must be an object");
  const mode = String(raw.mode || "");
  if (!["impulse", "hold"].includes(mode)) throw new RuntimeActuationError("invalid_runtime_actuation", "mode must be impulse or hold");
  const space = String(raw.space || "world");
  if (!["world", "local"].includes(space)) throw new RuntimeActuationError("invalid_runtime_actuation", "space must be world or local");
  return deepFreeze({
    actuationId: identifier(raw.actuationId, "actuationId"),
    clientRequestId: identifier(raw.clientRequestId, "clientRequestId"),
    nodeId: identifier(raw.nodeId, "nodeId"),
    direction: unitVector(raw.direction),
    magnitude: finite(raw.magnitude, "magnitude", { min: 0 }),
    space,
    mode,
    termination: normalizeTermination(raw.termination, mode),
    iterations: integer(raw.iterations ?? 1, "iterations", { min: 1 }),
  });
}

export function normalizeForceReleaseArgs(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RuntimeActuationError("invalid_runtime_actuation", "release args must be an object");
  return deepFreeze({
    actuationId: identifier(raw.actuationId, "actuationId"),
    clientRequestId: identifier(raw.clientRequestId, "clientRequestId"),
    iterations: integer(raw.iterations ?? 1, "iterations", { min: 1 }),
  });
}

export class RuntimeActuationError extends Error {
  constructor(code, detail = code, extra = {}) {
    super(detail);
    this.name = "RuntimeActuationError";
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Session-memory authority for runtime force delivery. */
export function createRuntimeActuationRegistry({ sessionId, modeGeneration = 0 } = {}) {
  let currentSessionId = identifier(sessionId, "sessionId");
  let currentGeneration = integer(modeGeneration, "modeGeneration");
  let solverStep = 0;
  let closed = false;
  const deliveries = new Map();
  const actuations = new Map();

  function assertContext(raw) {
    const context = normalizeContext(raw);
    if (closed || context.sessionId !== currentSessionId || context.modeGeneration !== currentGeneration) {
      throw new RuntimeActuationError("stale_runtime_session", "runtime command belongs to a stale or closed session generation", {
        currentSessionId,
        currentModeGeneration: currentGeneration,
      });
    }
    return context;
  }

  function deliveryKey(context, args, kind) {
    return `${kind}:${context.sessionId}:${context.modeGeneration}:${args.actuationId}:${args.clientRequestId}`;
  }

  async function once(key, digest, executor) {
    const existing = deliveries.get(key);
    if (existing) {
      if (existing.digest !== digest) {
        throw new RuntimeActuationError("runtime_idempotency_key_reuse", "runtime delivery key was reused with another payload", { deliveryKey: key });
      }
      return cloneJson(await existing.promise);
    }
    const record = { digest, promise: null };
    record.promise = Promise.resolve().then(executor).then((receipt) => deepFreeze(cloneJson(receipt)));
    // Keep both success and failure promises for the generation lifetime. A retry
    // after a lost/ambiguous ack must never execute the physical effect twice.
    record.promise.catch(() => {});
    deliveries.set(key, record);
    return cloneJson(await record.promise);
  }

  async function apply(rawArgs, rawContext, applyEffect = async () => {}) {
    const context = assertContext(rawContext);
    const args = normalizeForceApplyArgs(rawArgs);
    const key = deliveryKey(context, args, "apply");
    const digest = stableJson(args);
    return once(key, digest, async () => {
      const prior = actuations.get(args.actuationId);
      if (prior && ["released", "expired"].includes(prior.status)) {
        throw new RuntimeActuationError("actuation_id_reuse", `actuation ${args.actuationId} already ended`, { actuationId: args.actuationId, status: prior.status });
      }
      if (prior && (prior.nodeId !== args.nodeId || prior.mode !== args.mode)) {
        throw new RuntimeActuationError("actuation_identity_mismatch", "an active actuation cannot change node or mode", { actuationId: args.actuationId });
      }
      await applyEffect(args, context);
      const expiresAtStep = args.termination.kind === "solver-steps" ? solverStep + args.termination.steps : undefined;
      const status = args.mode === "hold" ? "holding" : "applied";
      const actuation = {
        actuationId: args.actuationId,
        nodeId: args.nodeId,
        mode: args.mode,
        status,
        appliedStep: solverStep,
        expiresAtStep,
      };
      actuations.set(args.actuationId, actuation);
      return {
        actuationId: args.actuationId,
        status,
        appliedStep: solverStep,
        ...(expiresAtStep === undefined ? {} : { expiresAtStep }),
      };
    });
  }

  async function release(rawArgs, rawContext, releaseEffect = async () => {}) {
    const context = assertContext(rawContext);
    const args = normalizeForceReleaseArgs(rawArgs);
    const key = deliveryKey(context, args, "release");
    const digest = stableJson(args);
    return once(key, digest, async () => {
      const actuation = actuations.get(args.actuationId);
      const wasActive = actuation?.status === "holding";
      if (wasActive) await releaseEffect(args, context, cloneJson(actuation));
      if (actuation) {
        actuation.status = "released";
        actuation.releasedStep = solverStep;
      } else {
        actuations.set(args.actuationId, { actuationId: args.actuationId, status: "released", releasedStep: solverStep });
      }
      return {
        actuationId: args.actuationId,
        status: wasActive ? "released" : "already-released",
        releasedStep: solverStep,
      };
    });
  }

  async function advanceSolverSteps(count, expireEffect = async () => {}) {
    solverStep += integer(count, "solverSteps", { min: 0 });
    const receipts = [];
    for (const actuation of actuations.values()) {
      if (actuation.status !== "holding" || actuation.expiresAtStep === undefined || actuation.expiresAtStep > solverStep) continue;
      await expireEffect(cloneJson(actuation));
      actuation.status = "expired";
      actuation.releasedStep = solverStep;
      receipts.push(deepFreeze({ actuationId: actuation.actuationId, status: "expired", releasedStep: solverStep }));
    }
    return deepFreeze(receipts);
  }

  async function cleanupActive(reason, cleanupEffect = async () => {}) {
    const cleaned = [];
    for (const actuation of actuations.values()) {
      if (actuation.status !== "holding") continue;
      await cleanupEffect(cloneJson(actuation), reason);
      actuation.status = "released";
      actuation.releasedStep = solverStep;
      cleaned.push(deepFreeze({ actuationId: actuation.actuationId, status: "released", releasedStep: solverStep, reason }));
    }
    return deepFreeze(cleaned);
  }

  async function transitionGeneration(nextGeneration, cleanupEffect = async () => {}) {
    const next = integer(nextGeneration, "modeGeneration");
    if (next <= currentGeneration) throw new RuntimeActuationError("stale_runtime_session", "mode generation must advance monotonically");
    const cleaned = await cleanupActive("generation-change", cleanupEffect);
    currentGeneration = next;
    solverStep = 0;
    deliveries.clear();
    actuations.clear();
    return deepFreeze({ sessionId: currentSessionId, modeGeneration: currentGeneration, cleaned });
  }

  async function disconnect(cleanupEffect = async () => {}) {
    if (closed) return deepFreeze([]);
    const cleaned = await cleanupActive("disconnect", cleanupEffect);
    closed = true;
    return cleaned;
  }

  function snapshot() {
    return deepFreeze({
      sessionId: currentSessionId,
      modeGeneration: currentGeneration,
      solverStep,
      active: Array.from(actuations.values()).filter((item) => item.status === "holding").map(cloneJson),
      deliveryCount: deliveries.size,
      closed,
    });
  }

  return Object.freeze({
    apply,
    release,
    advanceSolverSteps,
    transitionGeneration,
    disconnect,
    snapshot,
    get sessionId() { return currentSessionId; },
    get modeGeneration() { return currentGeneration; },
  });
}
