const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;

export class WorkerAuthorityError extends Error {
  constructor(code, detail = code, extra = {}) {
    super(detail);
    this.name = "WorkerAuthorityError";
    this.code = code;
    Object.assign(this, extra);
  }
}

export function normalizeWorkerIdentity(raw) {
  if (!raw || typeof raw !== "object") throw new WorkerAuthorityError("worker_identity_required", "worker message requires committed document identity");
  const identity = {
    docId: String(raw.docId || ""),
    machineEpoch: String(raw.machineEpoch || ""),
    documentHash: String(raw.documentHash || ""),
    modeGeneration: Number(raw.modeGeneration),
  };
  if (!IDENTIFIER.test(identity.docId) || !IDENTIFIER.test(identity.machineEpoch)
      || !/^sha256:[0-9a-f]{64}$/.test(identity.documentHash)
      || !Number.isInteger(identity.modeGeneration) || identity.modeGeneration < 0) {
    throw new WorkerAuthorityError("invalid_worker_identity", "worker identity must bind docId/machineEpoch/documentHash/modeGeneration");
  }
  return Object.freeze(identity);
}

export function sameWorkerIdentity(left, right) {
  if (!left || !right) return false;
  return left.docId === right.docId
    && left.machineEpoch === right.machineEpoch
    && left.documentHash === right.documentHash
    && left.modeGeneration === right.modeGeneration;
}

const LEGACY_DOCUMENT_MESSAGES = new Set([
  "editEdge",
  "exportDocument",
  "setAnchors",
  "undoEdit",
  "redoEdit",
]);

export function createWorkerAuthorityGate() {
  let current = null;

  function authorize(message = {}) {
    if (!current && message.authority === undefined) return Object.freeze({ authorityMode: false, advanced: false });
    const incoming = normalizeWorkerIdentity(message.authority);
    if (!current) {
      if (message.type !== "loadModel" || message.compiledProjection !== true || message.authorityAdvance !== "committed-projection") {
        throw new WorkerAuthorityError("worker_authority_bootstrap_denied", "authority mode must start from a committed compiled projection");
      }
      current = incoming;
      return Object.freeze({ authorityMode: true, advanced: true, identity: current });
    }
    if (incoming.docId !== current.docId || incoming.machineEpoch !== current.machineEpoch) {
      throw new WorkerAuthorityError("worker_identity_mismatch", "worker message belongs to another document/epoch", { current, incoming });
    }
    if (incoming.modeGeneration < current.modeGeneration) {
      throw new WorkerAuthorityError("stale_worker_generation", "worker message generation is stale", { current, incoming });
    }
    const changed = !sameWorkerIdentity(incoming, current);
    if (changed) {
      if (message.authorityAdvance !== "committed-projection") {
        throw new WorkerAuthorityError("stale_worker_document", "worker message document identity is stale or uncommitted", { current, incoming });
      }
      current = incoming;
    }
    if (LEGACY_DOCUMENT_MESSAGES.has(message.type)
        || (message.type === "loadModel" && message.compiledProjection !== true)
        || (message.type === "rebuild" && message.source === "sheet")) {
      throw new WorkerAuthorityError("legacy_worker_message_forbidden", `${message.type} cannot mutate document authority in store mode`, { type: message.type });
    }
    return Object.freeze({ authorityMode: true, advanced: changed, identity: current });
  }

  function stamp(message) {
    if (!current || !message || typeof message !== "object") return message;
    return { ...message, authority: { ...current } };
  }

  return Object.freeze({
    authorize,
    stamp,
    get identity() { return current ? Object.freeze({ ...current }) : null; },
    get authorityMode() { return current !== null; },
  });
}
