import { createGestureSessionRegistry, GESTURE_TUNING_PROVISIONAL } from "./gesture_session.mjs";

const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;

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
  if (!IDENTIFIER.test(normalized)) throw new BrowserStoreError("invalid_identifier", `${field} is invalid`, 400, { field });
  return normalized;
}

function requestId() {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `req_${uuid}`;
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

export class BrowserStoreError extends Error {
  constructor(code, detail = code, status = 500, extra = {}) {
    super(detail);
    this.name = "BrowserStoreError";
    this.code = code;
    this.status = status;
    Object.assign(this, extra);
  }
}

export class BrowserDocumentFacade {
  #baseUrl;
  #docId;
  #machineEpoch;
  #tabId;
  #fetch;
  #projection = null;
  #connected = false;
  #closed = false;
  #queue = Promise.resolve();
  #gestures;

  constructor({
    baseUrl,
    docId,
    machineEpoch,
    tabId,
    fetchImpl = globalThis.fetch,
    gestureNow,
    gestureIdFactory,
  } = {}) {
    if (typeof fetchImpl !== "function") throw new BrowserStoreError("fetch_unavailable", "browser store facade requires fetch", 500);
    this.#baseUrl = String(baseUrl || "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(this.#baseUrl)) throw new BrowserStoreError("invalid_store_url", "baseUrl must be http(s)", 400);
    this.#docId = identifier(docId, "docId");
    this.#machineEpoch = identifier(machineEpoch, "machineEpoch");
    this.#tabId = identifier(tabId, "tabId");
    this.#gestures = createGestureSessionRegistry({ now: gestureNow, idFactory: gestureIdFactory });
    // Chrome's native fetch is Web-IDL branded: extracting it into a field and
    // invoking it as this.#fetch() makes the facade instance the receiver and
    // throws "Illegal invocation". Always restore the global receiver; injected
    // test fetches use the same call contract.
    this.#fetch = (...args) => Reflect.apply(fetchImpl, globalThis, args);
    Object.freeze(this);
  }

  get identity() {
    return deepFreeze({ docId: this.#docId, machineEpoch: this.#machineEpoch, tabId: this.#tabId });
  }

  get connected() { return this.#connected && !this.#closed; }

  get projection() {
    return this.#projection ? deepFreeze(cloneJson(this.#projection)) : null;
  }

  #assertOpen() {
    if (this.#closed) throw new BrowserStoreError("browser_store_closed", "browser document facade is closed", 503);
  }

  async #request(path, { method = "GET", body } = {}) {
    this.#assertOpen();
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let payload = null;
    try { payload = text.trim() ? JSON.parse(text) : null; } catch {}
    if (!response.ok) {
      throw new BrowserStoreError(
        payload?.error || "store_http_error",
        payload?.detail || `${method} ${path} failed with ${response.status}`,
        response.status,
        { payload },
      );
    }
    return payload;
  }

  #acceptProjection(projection) {
    const identity = projection?.identity;
    if (!identity || identity.docId !== this.#docId) {
      throw new BrowserStoreError("document_identity_mismatch", "store returned another document", 409);
    }
    if (identity.machineEpoch !== this.#machineEpoch) {
      throw new BrowserStoreError("stale_epoch", "store document epoch differs from browser identity", 409, {
        currentEpoch: identity.machineEpoch,
      });
    }
    this.#projection = deepFreeze(cloneJson(projection));
    return this.projection;
  }

  async connect({ initialDocument = {} } = {}) {
    this.#assertOpen();
    const health = await this.#request("/health");
    if (health?.documentStore !== "enabled") {
      throw new BrowserStoreError("document_store_disabled", "twin document store is not enabled", 503);
    }
    let projection;
    try {
      projection = await this.#request(`/documents/${encodeURIComponent(this.#docId)}`);
    } catch (error) {
      if (error?.status !== 404) throw error;
      try {
        projection = await this.#request("/documents", {
          method: "POST",
          body: { docId: this.#docId, machineEpoch: this.#machineEpoch, document: cloneJson(initialDocument) },
        });
      } catch (createError) {
        if (createError?.status !== 409) throw createError;
        projection = await this.#request(`/documents/${encodeURIComponent(this.#docId)}`);
      }
    }
    this.#acceptProjection(projection);
    this.#connected = true;
    return this.projection;
  }

  refresh() {
    this.#assertOpen();
    return this.#enqueue(async () => this.#acceptProjection(
      await this.#request(`/documents/${encodeURIComponent(this.#docId)}`),
    ));
  }

  #enqueue(callback) {
    const operation = this.#queue.then(callback);
    this.#queue = operation.catch(() => {});
    return operation;
  }

  dispatch(commandId, args = {}, options = {}) {
    this.#assertOpen();
    if (!this.#connected) return Promise.reject(new BrowserStoreError("browser_store_not_connected", "connect before dispatch", 503));
    const draft = deepFreeze({ commandId: identifier(commandId, "commandId"), args: cloneJson(args) });
    return this.#enqueue(async () => {
      const current = this.#acceptProjection(await this.#request(`/documents/${encodeURIComponent(this.#docId)}`));
      const clientRequestId = identifier(options.clientRequestId || requestId(), "clientRequestId");
      const baseHeads = options.baseHeads ? deepFreeze(cloneJson(options.baseHeads)) : current.heads;
      let receipt;
      try {
        receipt = await this.#request(`/documents/${encodeURIComponent(this.#docId)}/transactions`, {
          method: "POST",
          body: {
            commandId: draft.commandId,
            clientRequestId,
            machineEpoch: this.#machineEpoch,
            baseLogHead: baseHeads.logHead,
            baseDocumentHead: baseHeads.documentHead,
            args: cloneJson(draft.args),
          },
        });
      } catch (error) {
        if (error?.status === 409) {
          error.draft = draft;
          error.baseHeads = deepFreeze(cloneJson(baseHeads));
          try { error.currentProjection = this.#acceptProjection(await this.#request(`/documents/${encodeURIComponent(this.#docId)}`)); } catch {}
        }
        throw error;
      }
      const projection = this.#acceptProjection(await this.#request(`/documents/${encodeURIComponent(this.#docId)}`));
      if (receipt?.logHead) {
        const receiptSeq = Number(receipt.logHead.logSeq);
        const projectionSeq = Number(projection.heads.logHead.logSeq);
        const exactHeadMismatch = receiptSeq === projectionSeq
          && receipt.logHead.entryHash !== projection.heads.logHead.entryHash;
        if (projectionSeq < receiptSeq || exactHeadMismatch) {
          throw new BrowserStoreError("receipt_projection_mismatch", "refreshed projection does not contain the committed receipt", 503);
        }
      }
      return deepFreeze({ receipt: cloneJson(receipt), projection });
    });
  }

  importDocument(document, options = {}) {
    return this.dispatch("org.origami.import.replace", { document: cloneJson(document) }, options);
  }

  setParameters(patch, options = {}) {
    return this.dispatch("org.origami.document.parameters.set", { patch: cloneJson(patch) }, options);
  }

  beginGesture(commandId, args = {}, {
    coalesceKey,
    maxLifetimeMs = GESTURE_TUNING_PROVISIONAL.maxLifetimeMs,
    cancelPolicy = "discard",
  } = {}) {
    this.#assertOpen();
    if (!this.#connected) return Promise.reject(new BrowserStoreError("browser_store_not_connected", "connect before beginning a gesture", 503));
    return this.#enqueue(async () => {
      const current = this.#acceptProjection(await this.#request(`/documents/${encodeURIComponent(this.#docId)}`));
      return this.#gestures.begin({
        commandId,
        args,
        baseHeads: current.heads,
        coalesceKey,
        maxLifetimeMs,
        cancelPolicy,
      });
    });
  }

  updateGesture(gestureId, args, options = {}) {
    this.#assertOpen();
    return this.#gestures.update(gestureId, args, options);
  }

  commitGesture(gestureId, { clientRequestId } = {}) {
    this.#assertOpen();
    return this.#gestures.commit(gestureId, (command) => this.dispatch(command.commandId, command.args, {
      clientRequestId,
      baseHeads: command.baseHeads,
    }));
  }

  cancelGesture(gestureId, reason = "cancel") {
    this.#assertOpen();
    return this.#gestures.cancel(gestureId, reason);
  }

  expireGestures() {
    this.#assertOpen();
    return this.#gestures.expire();
  }

  cancelAllGestures(reason = "cancel-all") {
    this.#assertOpen();
    return this.#gestures.close(reason);
  }

  get activeGestureCount() { return this.#gestures.activeCount; }

  close() {
    this.#gestures.close("facade-close");
    this.#closed = true;
    this.#connected = false;
    this.#projection = null;
  }
}

export function createBrowserDocumentFacade(options) {
  return new BrowserDocumentFacade(options);
}
