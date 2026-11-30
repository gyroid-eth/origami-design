import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreError, assertIdentifier, cloneJson, deepFreeze } from "./op_schema.mjs";
import { openDocumentHost } from "./document_store.mjs";
import {
  commandDescriptor,
  registryAuthorizationDecision,
  validateCommandArgs,
} from "./command_registry.mjs";

const IDENTITY_FIELDS = Object.freeze(["sessionId", "tabId", "machineEpoch", "restartGeneration", "runtimeContext"]);

function normalizedIdentity(identity = {}) {
  const value = {
    sessionId: String(identity.sessionId || ""),
    tabId: String(identity.tabId || ""),
    machineEpoch: String(identity.machineEpoch || ""),
    restartGeneration: Number(identity.restartGeneration),
    runtimeContext: String(identity.runtimeContext || ""),
  };
  if (!value.sessionId || !value.tabId || !value.machineEpoch || !Number.isInteger(value.restartGeneration) || value.restartGeneration < 0 || !value.runtimeContext) {
    throw new StoreError("invalid_capability_identity", "capability identity must bind sessionId/tabId/machineEpoch/restartGeneration/runtimeContext", 400);
  }
  return deepFreeze(value);
}

export function createCapabilityAuthority({ now = () => Date.now() } = {}) {
  const capabilities = new Map();

  function issue(kind, identity, { ttlMs = 5 * 60_000 } = {}) {
    const duration = Number(ttlMs);
    if (!Number.isFinite(duration) || !(duration > 0)) throw new StoreError("invalid_capability_ttl", "capability ttl must be finite and positive", 400);
    const token = `cap_${randomUUID()}`;
    capabilities.set(token, deepFreeze({ kind, identity: normalizedIdentity(identity), expiresAt: now() + duration }));
    return token;
  }

  function verify(token, expectedKind, identity) {
    if (!token) throw new StoreError("capability_required", `${expectedKind} capability is required`, 403, { expectedKind });
    const record = capabilities.get(token);
    if (!record) throw new StoreError("invalid_capability", "capability is unknown or revoked", 403, { expectedKind });
    if (now() >= record.expiresAt) {
      capabilities.delete(token);
      throw new StoreError("capability_expired", "capability expired", 403, { expectedKind });
    }
    if (record.kind !== expectedKind) throw new StoreError("capability_kind_mismatch", `expected ${expectedKind} capability`, 403, { expectedKind, actualKind: record.kind });
    const expectedIdentity = normalizedIdentity(identity);
    for (const field of IDENTITY_FIELDS) {
      if (record.identity[field] !== expectedIdentity[field]) {
        throw new StoreError("capability_identity_mismatch", `capability identity differs at ${field}`, 403, { field });
      }
    }
    return record.kind;
  }

  return Object.freeze({
    issueSession(identity, options) { return issue("session", identity, options); },
    issueEphemeralOwner(identity, options) { return issue("ephemeral-owner", identity, options); },
    issueInternalTest(identity, options) { return issue("internal-test", identity, options); },
    issueLegacyWorker(identity, options) { return issue("legacy-worker", identity, options); },
    verify,
    revoke(token) { return capabilities.delete(token); },
    activeCount() { return capabilities.size; },
  });
}

export class StoreClient {
  #host;
  #docId;
  #identity;
  #capabilityAuthority;
  #capabilityToken;
  #runtimeDispatcher;
  #closed = false;
  #modeGeneration = 0;

  constructor({
    host,
    docId,
    identity,
    capabilityAuthority,
    capabilityToken,
    runtimeDispatcher = null,
  }) {
    if (!host || typeof host.openDocument !== "function" || typeof host.dispatch !== "function") {
      throw new StoreError("invalid_store_host", "StoreClient requires a document host", 500);
    }
    this.#host = host;
    this.#docId = assertIdentifier(docId, "docId");
    this.#identity = normalizedIdentity(identity);
    this.#capabilityAuthority = capabilityAuthority;
    this.#capabilityToken = capabilityToken || null;
    this.#runtimeDispatcher = runtimeDispatcher;
    Object.freeze(this);
  }

  get docId() { return this.#docId; }
  get identity() { return this.#identity; }
  get modeGeneration() { return this.#modeGeneration; }

  #assertOpen() {
    if (this.#closed) throw new StoreError("store_client_closed", "store client is closed", 503);
  }

  #authorize(descriptor) {
    if (!this.#capabilityAuthority || typeof this.#capabilityAuthority.verify !== "function") {
      throw new StoreError("capability_authority_missing", "dispatch requires server-owned capability authority", 500);
    }
    const preliminary = registryAuthorizationDecision(descriptor, this.#identity.runtimeContext, null);
    const expectedKind = preliminary.expected
      || (descriptor.commandClass === "internal-test" ? "internal-test" : descriptor.commandClass === "legacy-worker" ? "legacy-worker" : "session");
    const capabilityKind = this.#capabilityAuthority.verify(this.#capabilityToken, expectedKind, this.#identity);
    const decision = registryAuthorizationDecision(descriptor, this.#identity.runtimeContext, capabilityKind);
    if (!decision.allowed) throw new StoreError(decision.code, `command ${descriptor.id} denied in ${this.#identity.runtimeContext}`, 403, { commandId: descriptor.id, runtimeContext: this.#identity.runtimeContext });
    return capabilityKind;
  }

  async dispatch(commandId, args = {}, options = {}) {
    this.#assertOpen();
    const descriptor = validateCommandArgs(commandId, args);
    this.#authorize(descriptor);
    const hasModeGeneration = Object.prototype.hasOwnProperty.call(options, "modeGeneration");
    const isRuntime = descriptor.effect !== "document" && descriptor.effect !== "lineage";
    if (isRuntime && !hasModeGeneration && this.#modeGeneration !== 0) {
      throw new StoreError(
        "stale_mode_generation",
        "runtime dispatch must carry the generation captured when its callback was created",
        409,
        { currentModeGeneration: this.#modeGeneration, modeGenerationRequired: true },
      );
    }
    const expectedGeneration = hasModeGeneration ? options.modeGeneration : this.#modeGeneration;
    if (expectedGeneration !== this.#modeGeneration) {
      throw new StoreError("stale_mode_generation", `mode generation ${expectedGeneration} is stale`, 409, { currentModeGeneration: this.#modeGeneration });
    }
    if (descriptor.effect === "document" || descriptor.effect === "lineage") {
      const store = await this.#host.openDocument(this.#docId);
      if (store.machineEpoch !== this.#identity.machineEpoch) {
        throw new StoreError("capability_identity_mismatch", "store epoch differs from capability identity", 403, { field: "machineEpoch" });
      }
      const heads = store.getHeads();
      const request = {
        commandId,
        clientRequestId: String(options.clientRequestId || `req_${randomUUID()}`),
        machineEpoch: this.#identity.machineEpoch,
        baseLogHead: cloneJson(options.baseLogHead ?? heads.logHead),
        baseDocumentHead: cloneJson(options.baseDocumentHead ?? heads.documentHead),
        args: cloneJson(args),
      };
      return this.#host.dispatch(this.#docId, request, {
        actor: { kind: "session", id: this.#identity.sessionId },
        source: { surface: this.#identity.runtimeContext, tabId: this.#identity.tabId, command: commandId },
      });
    }
    if (typeof this.#runtimeDispatcher !== "function") {
      throw new StoreError("runtime_dispatcher_missing", `runtime dispatcher is unavailable for ${commandId}`, 503, { commandId });
    }
    return this.#runtimeDispatcher(descriptor, cloneJson(args), deepFreeze({
      documentIdentity: { docId: this.#docId, machineEpoch: this.#identity.machineEpoch },
      sessionId: this.#identity.sessionId,
      tabId: this.#identity.tabId,
      restartGeneration: this.#identity.restartGeneration,
      modeGeneration: this.#modeGeneration,
      runtimeContext: this.#identity.runtimeContext,
    }));
  }

  dispatchRawWorker(message, options = {}) {
    return this.dispatch("org.origami.legacy.worker.send", { message }, options);
  }

  async getDocument() {
    this.#assertOpen();
    return this.#host.getDocument(this.#docId);
  }

  advanceModeGeneration() {
    this.#assertOpen();
    this.#modeGeneration += 1;
    return this.#modeGeneration;
  }

  close() {
    this.#closed = true;
  }
}

export async function createEphemeralStoreClient({
  document = {},
  docId = `doc_${randomUUID()}`,
  machineEpoch = `epoch_${randomUUID()}`,
  sessionId = `session_${randomUUID()}`,
  tabId = `headless_${randomUUID()}`,
  restartGeneration = 0,
  runtimeDispatcher = null,
  capabilityAuthority = createCapabilityAuthority(),
} = {}) {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-ephemeral-store-"));
  const host = await openDocumentHost({ storeDir, hostname: "ephemeral-headless" });
  let closed = false;
  try {
    await host.createDocument({ docId, machineEpoch, document });
    const identity = normalizedIdentity({ sessionId, tabId, machineEpoch, restartGeneration, runtimeContext: "ephemeral-headless" });
    const capabilityToken = capabilityAuthority.issueEphemeralOwner(identity);
    const client = new StoreClient({ host, docId, identity, capabilityAuthority, capabilityToken, runtimeDispatcher });
    return Object.freeze({
      client,
      storeDir,
      identity,
      async close() {
        if (closed) return;
        closed = true;
        capabilityAuthority.revoke(capabilityToken);
        client.close();
        await host.close();
        await rm(storeDir, { recursive: true, force: true });
      },
    });
  } catch (error) {
    await host.close().catch(() => {});
    await rm(storeDir, { recursive: true, force: true });
    throw error;
  }
}

export function createStoreClient(options) {
  return new StoreClient(options);
}
