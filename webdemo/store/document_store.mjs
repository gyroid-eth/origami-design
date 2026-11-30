import { existsSync } from "node:fs";
import { hostname as osHostname, homedir } from "node:os";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import {
  InjectedCrashError,
  LOG_SCHEMA,
  LOG_SCHEMA_VERSION,
  REGISTRY_BUILD_DIGEST,
  SNAPSHOT_SCHEMA,
  SNAPSHOT_SCHEMA_VERSION,
  StoreError,
  assertIdentifier,
  assertPlainObject,
  canonicalJson,
  cloneJson,
  deepFreeze,
  defaultDocument,
  hashJson,
  hashLogEntry,
  newId,
  requestDigest,
  sameHead,
  sha256Bytes,
  validateCommandRequest,
} from "./op_schema.mjs";
import {
  commandEffect,
  hasReducer,
  reduceCommand,
  validateCommandArgs,
  validateDocumentIntegrity,
} from "./reducers/index.mjs";

const COMMITTED_PROJECTIONS = new WeakSet();
const DEFAULT_STORE_SUBPATH = ["Library", "Application Support", "OrigamiDesign", "store"];

export function defaultStoreDir() {
  return process.env.ORIGAMI_STORE_DIR || join(homedir(), ...DEFAULT_STORE_SUBPATH);
}

function documentPaths(storeDir, docId, machineEpoch, rootOverride = null) {
  const root = rootOverride || join(storeDir, "documents", docId);
  const epoch = join(root, "epochs", machineEpoch);
  return {
    root,
    meta: join(root, "meta.json"),
    openMarker: join(root, "open-marker.json"),
    log: join(epoch, "ops.jsonl"),
    anchor: join(epoch, "committed-head.json"),
    snapshot: join(root, "materialized.json"),
    receiptIndex: join(root, "idempotency-index.json"),
    blobs: join(root, "blobs", "sha256"),
    handoff: join(root, "handoff"),
    auditReceipts: join(root, "audit-receipts"),
  };
}

async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function readJson(path, { optional = false } = {}) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (optional && error?.code === "ENOENT") return null;
    if (error instanceof SyntaxError) throw new StoreError("invalid_json_file", `${path}: ${error.message}`, 503, { path });
    throw error;
  }
}

async function syncDirectory(path) {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function durableWrite(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  const handle = await open(temp, "w", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, path);
  await syncDirectory(dirname(path));
}

async function durableWriteJson(path, value) {
  await durableWrite(path, `${canonicalJson(value)}\n`);
}

async function durableAppend(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const handle = await open(path, "a", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function receiptKey(machineEpoch, clientRequestId) {
  return `${machineEpoch}\u0000${clientRequestId}`;
}

function collectBlobRefs(value, refs = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectBlobRefs(item, refs);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key.endsWith("BlobRef") && typeof item === "string") refs.add(item);
      else collectBlobRefs(item, refs);
    }
  }
  return refs;
}

function assertExactKeys(value, allowedKeys, fieldName, code = "invalid_handoff") {
  assertPlainObject(value, fieldName);
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new StoreError(code, `${fieldName} has unknown field ${key}`, 422, { fieldName, field: key });
  }
  return value;
}

function validateAuditPayload(audit) {
  if (audit === null || audit === undefined) return [];
  assertExactKeys(audit, ["ancestryManifest", "receiptSegments"], "bundle.audit", "invalid_handoff_audit");
  if (!Array.isArray(audit.ancestryManifest) || !Array.isArray(audit.receiptSegments)) {
    throw new StoreError("invalid_handoff_audit", "audit manifest and receipt segments must be arrays", 422);
  }
  const manifests = new Map();
  for (const item of audit.ancestryManifest) {
    assertExactKeys(item, ["machineEpoch", "segmentDigest"], "bundle.audit.ancestryManifest[]", "invalid_handoff_audit");
    const epoch = assertIdentifier(item.machineEpoch, "audit manifest machineEpoch");
    if (manifests.has(epoch)) throw new StoreError("invalid_handoff_audit", `duplicate audit manifest epoch ${epoch}`, 422);
    manifests.set(epoch, item.segmentDigest);
  }
  const segments = new Map();
  for (const segment of audit.receiptSegments) {
    assertExactKeys(segment, ["machineEpoch", "receipts"], "bundle.audit.receiptSegments[]", "invalid_handoff_audit");
    const epoch = assertIdentifier(segment.machineEpoch, "audit segment machineEpoch");
    if (!Array.isArray(segment.receipts)) throw new StoreError("invalid_handoff_audit", `receipts for ${epoch} must be an array`, 422);
    if (segments.has(epoch)) throw new StoreError("invalid_handoff_audit", `duplicate audit segment epoch ${epoch}`, 422);
    for (const receipt of segment.receipts) {
      if (receipt?.idempotencyKey?.machineEpoch !== epoch) {
        throw new StoreError("invalid_handoff_audit", `receipt epoch does not match segment ${epoch}`, 422);
      }
    }
    const actualDigest = hashJson(segment.receipts);
    if (manifests.get(epoch) !== actualDigest) {
      throw new StoreError("handoff_audit_digest_mismatch", `audit segment ${epoch} digest does not match manifest`, 422, {
        machineEpoch: epoch,
        expectedDigest: manifests.get(epoch) || null,
        actualDigest,
      });
    }
    segments.set(epoch, cloneJson(segment));
  }
  if (manifests.size !== segments.size || Array.from(manifests.keys()).some((epoch) => !segments.has(epoch))) {
    throw new StoreError("invalid_handoff_audit", "audit manifest and receipt segment epochs differ", 422);
  }
  return Array.from(segments.values());
}

function validateHandoffMarker(bundle) {
  if (bundle.schema !== "org.origami.handoff-bundle" || bundle.schemaVersion !== 1) {
    throw new StoreError("unsupported_handoff_schema", "unsupported handoff bundle schema", 422);
  }
  const marker = assertExactKeys(bundle.openMarker, ["docId", "machineEpoch", "hostname", "openedAt", "parent"], "bundle.openMarker");
  const matches = marker.docId === bundle.docId
    && marker.machineEpoch === bundle.sourceMachineEpoch
    && marker.hostname === bundle.sourceHostname;
  if (!matches) {
    throw new StoreError("handoff_marker_mismatch", "handoff open marker identity does not match bundle source", 422, {
      openMarker: cloneJson(marker),
      docId: bundle.docId,
      sourceMachineEpoch: bundle.sourceMachineEpoch,
      sourceHostname: bundle.sourceHostname,
    });
  }
}

function projection(identity, document) {
  const value = deepFreeze({ identity: cloneJson(identity), document: cloneJson(document) });
  COMMITTED_PROJECTIONS.add(value);
  return value;
}

function canonicalClone(value) {
  return JSON.parse(canonicalJson(value));
}

function normalizePublicReceipt(receipt) {
  return deepFreeze({
    idempotencyKey: {
      docId: receipt.idempotencyKey.docId,
      machineEpoch: receipt.idempotencyKey.machineEpoch,
      clientRequestId: receipt.idempotencyKey.clientRequestId,
    },
    requestDigest: receipt.requestDigest,
    transactionId: receipt.transactionId,
    logHead: {
      machineEpoch: receipt.logHead.machineEpoch,
      logSeq: receipt.logHead.logSeq,
      entryHash: receipt.logHead.entryHash,
    },
    documentHead: canonicalClone(receipt.documentHead),
    durableResult: canonicalClone(receipt.durableResult),
    resultDigest: receipt.resultDigest,
    registryBuildDigest: receipt.registryBuildDigest,
  });
}

function publicReceipt(row) {
  return normalizePublicReceipt({
    idempotencyKey: {
      docId: row.docId,
      machineEpoch: row.machineEpoch,
      clientRequestId: row.clientRequestId,
    },
    requestDigest: row.requestDigest,
    transactionId: row.transactionId,
    logHead: {
      machineEpoch: row.machineEpoch,
      logSeq: row.logSeq,
      entryHash: row.entryHash,
    },
    documentHead: row.resultDocumentHead,
    durableResult: row.receipt.durableResult,
    resultDigest: row.receipt.resultDigest,
    registryBuildDigest: row.registryBuildDigest,
  });
}

function compareLogHead(expected, actual) {
  return sameHead(expected, actual);
}

function compareDocumentHead(expected, actual) {
  return sameHead(expected, actual);
}

async function logFingerprint(path) {
  try {
    const info = await stat(path);
    return { dev: info.dev, ino: info.ino, size: info.size };
  } catch (error) {
    if (error?.code === "ENOENT") return { dev: null, ino: null, size: 0 };
    throw error;
  }
}

export class DurableDocumentStore {
  constructor(host, meta, options = {}) {
    this.host = host;
    this.meta = cloneJson(meta);
    this.docId = meta.docId;
    this.machineEpoch = meta.machineEpoch;
    this.paths = documentPaths(host.storeDir, this.docId, this.machineEpoch);
    this.faultInjector = options.faultInjector || host.faultInjector || null;
    this.receipts = new Map();
    this.logHead = null;
    this.documentHead = null;
    this.currentProjection = null;
    this.quarantine = null;
    this.sourceReadOnly = meta.sourceReadOnly === true;
    this.closed = false;
    this.closing = false;
    this.queue = Promise.resolve();
    this.anchorBytes = null;
    this.logFileFingerprint = null;
    this.auditSegmentLoads = 0;
    this.derivedFailures = [];
  }

  get health() {
    return deepFreeze({
      status: this.quarantine ? "quarantined" : this.sourceReadOnly ? "read-only" : this.derivedFailures.length ? "degraded" : "ok",
      quarantine: this.quarantine ? cloneJson(this.quarantine) : null,
      sourceReadOnly: this.sourceReadOnly,
      derivedFailures: cloneJson(this.derivedFailures),
    });
  }

  getDocument() {
    if (!this.currentProjection) throw new StoreError("document_not_loaded", "document is not loaded", 503);
    if (!COMMITTED_PROJECTIONS.has(this.currentProjection)) {
      throw new StoreError("authority_violation", "projection was not published by the durable authority", 500);
    }
    return this.currentProjection;
  }

  getHeads() {
    return deepFreeze({ logHead: cloneJson(this.logHead), documentHead: cloneJson(this.documentHead) });
  }

  async _fault(boundary, details = {}) {
    if (!this.faultInjector) return false;
    const hit = await this.faultInjector(boundary, deepFreeze(cloneJson(details)));
    return hit === true;
  }

  async _crash(boundary, details = {}) {
    if (await this._fault(boundary, details)) throw new InjectedCrashError(boundary);
  }

  _setQuarantine(code, detail, extra = {}) {
    this.quarantine = { code, detail, ...cloneJson(extra) };
    return new StoreError(code, detail, 503, extra);
  }

  async _recover() {
    const anchor = await readJson(this.paths.anchor, { optional: true });
    const snapshot = await readJson(this.paths.snapshot, { optional: true });
    await mkdir(dirname(this.paths.log), { recursive: true });
    if (!(await fileExists(this.paths.log))) await durableWrite(this.paths.log, "");
    let bytes = await readFile(this.paths.log);
    const text = bytes.toString("utf8");
    const endsWithNewline = text.length === 0 || text.endsWith("\n");
    const lastNewline = text.lastIndexOf("\n");
    const completeText = endsWithNewline ? text : lastNewline >= 0 ? text.slice(0, lastNewline + 1) : "";
    const rawLines = completeText.split("\n").filter((line) => line.length > 0);
    const rows = [];
    let document = null;
    let previousHash = null;
    let documentRevision = -1;
    let lastDocumentLogSeq = -1;

    try {
      for (let index = 0; index < rawLines.length; index += 1) {
        const row = JSON.parse(rawLines[index]);
        if (row.logSchema !== LOG_SCHEMA || row.logSchemaVersion !== LOG_SCHEMA_VERSION) {
          throw new StoreError("unsupported_log_schema", `unsupported log schema at row ${index}`, 503);
        }
        if (row.docId !== this.docId || row.machineEpoch !== this.machineEpoch || row.logSeq !== index) {
          throw new StoreError("invalid_log_identity", `log identity/sequence mismatch at row ${index}`, 503);
        }
        if (row.registryBuildDigest !== REGISTRY_BUILD_DIGEST) {
          throw new StoreError("registry_build_mismatch", `registry/reducer build mismatch at row ${index}`, 503);
        }
        if (row.prevHash !== previousHash || hashLogEntry(row) !== row.entryHash) {
          throw new StoreError("hash_corruption", `hash chain mismatch at row ${index}`, 503, { logSeq: index });
        }
        if (!row.receipt || row.receipt.resultDigest !== hashJson(row.receipt.durableResult)) {
          throw new StoreError("receipt_corruption", `durable receipt mismatch at row ${index}`, 503);
        }
        if (index === 0) {
          if (row.ops?.[0]?.type !== "org.origami.document.create") {
            throw new StoreError("missing_genesis", "first transaction must create the document", 503);
          }
          document = validateDocumentIntegrity(defaultDocument(this.docId, row.ops[0].payload.document));
          documentRevision = 0;
          lastDocumentLogSeq = 0;
        } else {
          const op = row.ops?.[0];
          if (!op || !hasReducer(op.type)) {
            throw new StoreError("unknown_reducer", `missing reducer for ${op?.type || "unknown"}`, 503, { logSeq: index });
          }
          for (const ref of collectBlobRefs(op.payload)) await this.loadBlob(ref);
          const reduced = await reduceCommand(op.type, op.payload, document, { loadBlob: (ref) => this.loadBlob(ref) });
          if (hashJson(reduced.result || {}) !== row.receipt.resultDigest) {
            throw new StoreError("reducer_result_mismatch", `reducer result differs from durable receipt at row ${index}`, 503);
          }
          if (reduced.effect === "document") {
            document = reduced.document;
            documentRevision += 1;
            lastDocumentLogSeq = index;
          }
        }
        const expectedDocumentHead = {
          documentRevision,
          documentHash: hashJson(document),
          lastDocumentLogSeq,
        };
        if (!compareDocumentHead(expectedDocumentHead, row.resultDocumentHead)) {
          throw new StoreError("document_hash_mismatch", `document head mismatch at row ${index}`, 503);
        }
        previousHash = row.entryHash;
        rows.push(row);
        this.receipts.set(receiptKey(row.machineEpoch, row.clientRequestId), publicReceipt(row));
      }
    } catch (error) {
      this.quarantine = { code: error.code || "invalid_log", detail: error.message };
      document = snapshot?.document ? defaultDocument(this.docId, snapshot.document) : defaultDocument(this.docId);
    }

    if (!endsWithNewline && !this.quarantine) {
      const lastCompleteSeq = rows.length - 1;
      if (anchor && Number(anchor.logHead?.logSeq) > lastCompleteSeq) {
        this.quarantine = {
          code: "rollback_detected",
          detail: "committed-head anchor points into an incomplete or missing tail",
          anchorLogSeq: anchor.logHead?.logSeq,
          lastCompleteSeq,
        };
      } else {
        bytes = Buffer.from(completeText, "utf8");
        await durableWrite(this.paths.log, bytes);
      }
    }

    const lastRow = rows.at(-1) || null;
    if (!this.quarantine && !lastRow) {
      this.quarantine = { code: "missing_genesis", detail: "document log has no complete genesis transaction" };
      document = defaultDocument(this.docId);
    }

    if (lastRow) {
      const recoveredLogHead = { machineEpoch: this.machineEpoch, logSeq: lastRow.logSeq, entryHash: lastRow.entryHash };
      const recoveredDocumentHead = cloneJson(lastRow.resultDocumentHead);
      if (anchor && !this.quarantine) {
        const anchorSeq = Number(anchor.logHead?.logSeq);
        if (anchorSeq > lastRow.logSeq) {
          this.quarantine = {
            code: "rollback_detected",
            detail: "committed-head anchor is ahead of the valid log",
            anchorLogSeq: anchorSeq,
            logSeq: lastRow.logSeq,
          };
        } else if (anchorSeq === lastRow.logSeq && anchor.logHead?.entryHash !== lastRow.entryHash) {
          this.quarantine = { code: "anchor_hash_mismatch", detail: "anchor and log head hashes differ" };
        } else if (anchorSeq < lastRow.logSeq && !this.quarantine) {
          await durableWriteJson(this.paths.anchor, { logHead: recoveredLogHead, documentHead: recoveredDocumentHead });
        }
      } else if (!anchor && !this.quarantine) {
        await durableWriteJson(this.paths.anchor, { logHead: recoveredLogHead, documentHead: recoveredDocumentHead });
      }
      if (!this.quarantine && snapshot?.logHead && Number(snapshot.logHead.logSeq) > lastRow.logSeq) {
        this.quarantine = { code: "snapshot_rollback_detected", detail: "materialized snapshot is ahead of the log" };
      }
      this.logHead = recoveredLogHead;
      this.documentHead = recoveredDocumentHead;
      this.currentProjection = projection({
        docId: this.docId,
        machineEpoch: this.machineEpoch,
        ...recoveredDocumentHead,
      }, document);
    }

    this.anchorBytes = await readFile(this.paths.anchor, "utf8").catch(() => null);
    this.logFileFingerprint = await logFingerprint(this.paths.log);
    await this._writeDerived("receipt-index", () => this._writeReceiptIndex());
    return this;
  }

  async _writeReceiptIndex() {
    const rows = Array.from(this.receipts.values(), (receipt) => cloneJson(receipt));
    await durableWriteJson(this.paths.receiptIndex, {
      machineEpoch: this.machineEpoch,
      receipts: rows,
    });
  }

  async _writeDerived(kind, callback) {
    try {
      await callback();
      this.derivedFailures = this.derivedFailures.filter((failure) => failure.kind !== kind);
      return true;
    } catch (error) {
      this.derivedFailures = this.derivedFailures.filter((failure) => failure.kind !== kind);
      this.derivedFailures.push({
        kind,
        code: error?.code || error?.name || "derived_io_failure",
        detail: error?.message || String(error),
        retryable: true,
      });
      return false;
    }
  }

  async _verifyDiskUnchanged() {
    const anchorBytes = await readFile(this.paths.anchor, "utf8").catch(() => null);
    const fingerprint = await logFingerprint(this.paths.log);
    const changed = anchorBytes !== this.anchorBytes
      || fingerprint.dev !== this.logFileFingerprint?.dev
      || fingerprint.ino !== this.logFileFingerprint?.ino
      || fingerprint.size !== this.logFileFingerprint?.size;
    if (changed) {
      throw this._setQuarantine("external_store_mutation", "log or committed-head changed outside the writer host");
    }
  }

  async putBlob(value) {
    const bytes = Buffer.from(`${canonicalJson(value)}\n`, "utf8");
    const ref = sha256Bytes(bytes);
    const path = join(this.paths.blobs, `${ref.slice("sha256:".length)}.json`);
    if (!(await fileExists(path))) await durableWrite(path, bytes);
    const verify = sha256Bytes(await readFile(path));
    if (verify !== ref) throw this._setQuarantine("blob_hash_mismatch", `CAS blob ${ref} failed verification`, { ref });
    return ref;
  }

  async loadBlob(ref) {
    if (typeof ref !== "string" || !/^sha256:[0-9a-f]{64}$/.test(ref)) {
      throw new StoreError("invalid_blob_ref", "blob ref must be sha256:<hex>", 400);
    }
    const path = join(this.paths.blobs, `${ref.slice("sha256:".length)}.json`);
    const bytes = await readFile(path).catch((error) => {
      if (error?.code === "ENOENT") throw this._setQuarantine("missing_blob", `CAS blob ${ref} is missing`, { ref });
      throw error;
    });
    if (sha256Bytes(bytes) !== ref) throw this._setQuarantine("blob_hash_mismatch", `CAS blob ${ref} failed verification`, { ref });
    return JSON.parse(bytes.toString("utf8"));
  }

  async _stageArtifacts(commandId, args) {
    if (commandId !== "org.origami.import.replace" && commandId !== "org.origami.mo.candidate.accept") return cloneJson(args);
    const staged = cloneJson(args);
    let document = staged.document ?? staged.candidateDocument;
    if (!document && staged.externalArtifactPath) {
      document = JSON.parse(await readFile(staged.externalArtifactPath, "utf8"));
    }
    if (!document) throw new StoreError("missing_import_document", "import/accept requires document data", 400);
    staged.documentBlobRef = await this.putBlob(document);
    const source = staged.sourceArtifact ?? document;
    staged.sourceArtifactBlobRef = await this.putBlob(source);
    delete staged.document;
    delete staged.candidateDocument;
    delete staged.sourceArtifact;
    delete staged.externalArtifactPath;
    delete staged.temporaryLease;
    return staged;
  }

  dispatch(request, context = {}) {
    if (this.closed || this.closing) return Promise.reject(new StoreError("store_closed", "document store is closed", 503));
    const run = this.queue.then(() => this._dispatchInsideQueue(request, context));
    this.queue = run.catch(() => {});
    return run;
  }

  async _dispatchInsideQueue(rawRequest, context) {
    if (this.closed) throw new StoreError("store_closed", "document store is closed", 503);
    if (this.quarantine) throw new StoreError("store_quarantined", this.quarantine.detail, 503, { quarantine: cloneJson(this.quarantine) });
    if (this.sourceReadOnly) throw new StoreError("source_read_only", "handoff source is read-only", 409);
    await this._verifyDiskUnchanged();
    const request = validateCommandRequest(rawRequest);
    if (request.machineEpoch !== this.machineEpoch) {
      throw new StoreError("stale_epoch", `request epoch ${request.machineEpoch} is not current`, 409, { currentEpoch: this.machineEpoch });
    }
    if (!hasReducer(request.commandId)) throw new StoreError("unknown_reducer", `no reducer for ${request.commandId}`, 422);
    validateCommandArgs(request.commandId, request.args);
    const digest = requestDigest(request);
    const key = receiptKey(this.machineEpoch, request.clientRequestId);
    const prior = this.receipts.get(key);
    if (prior) {
      if (prior.requestDigest !== digest) throw new StoreError("idempotency_key_reuse", "idempotency key reused with a different payload", 409);
      return prior;
    }
    if (commandEffect(request.commandId) === "document" && !compareDocumentHead(request.baseDocumentHead, this.documentHead)) {
      throw new StoreError("document_conflict", "base document head is stale", 409, {
        baseDocumentHead: request.baseDocumentHead,
        currentDocumentHead: cloneJson(this.documentHead),
      });
    }
    if (request.baseLogHead && !compareLogHead(request.baseLogHead, this.logHead)) {
      throw new StoreError("log_conflict", "base log head is stale", 409, { currentLogHead: cloneJson(this.logHead) });
    }
    await this._crash("beforeReduce", { request });
    const stagedArgs = await this._stageArtifacts(request.commandId, request.args);
    const currentDocument = this.getDocument().document;
    const reduced = await reduceCommand(request.commandId, stagedArgs, currentDocument, { loadBlob: (ref) => this.loadBlob(ref) });
    const nextLogSeq = this.logHead.logSeq + 1;
    const nextDocumentRevision = reduced.effect === "document"
      ? this.documentHead.documentRevision + 1
      : this.documentHead.documentRevision;
    const nextDocument = reduced.effect === "document" ? reduced.document : currentDocument;
    const nextDocumentHead = {
      documentRevision: nextDocumentRevision,
      documentHash: reduced.effect === "document" ? hashJson(nextDocument) : this.documentHead.documentHash,
      lastDocumentLogSeq: reduced.effect === "document" ? nextLogSeq : this.documentHead.lastDocumentLogSeq,
    };
    const durableResult = cloneJson(reduced.result || {});
    const row = {
      logSchema: LOG_SCHEMA,
      logSchemaVersion: LOG_SCHEMA_VERSION,
      docId: this.docId,
      machineEpoch: this.machineEpoch,
      logSeq: nextLogSeq,
      baseLogHead: cloneJson(request.baseLogHead),
      baseDocumentHead: cloneJson(request.baseDocumentHead),
      resultDocumentHead: nextDocumentHead,
      clientRequestId: request.clientRequestId,
      requestDigest: digest,
      registryBuildDigest: REGISTRY_BUILD_DIGEST,
      transactionId: newId("txn"),
      acceptedAt: new Date().toISOString(),
      machineId: this.host.machine.machineId,
      actor: cloneJson(context.actor || { kind: "system", id: "twin-server" }),
      source: cloneJson(context.source || { surface: "host", command: request.commandId }),
      ops: [{ type: request.commandId, version: 1, payload: stagedArgs, extensions: {} }],
      receipt: {
        durableResult,
        resultDigest: hashJson(durableResult),
      },
      prevHash: this.logHead.entryHash,
      extensions: {},
    };
    row.entryHash = hashLogEntry(row);
    const line = `${canonicalJson(row)}\n`;

    await this._crash("beforeAppend", { logSeq: nextLogSeq });
    if (await this._fault("afterPartialWrite", { logSeq: nextLogSeq })) {
      await durableAppend(this.paths.log, line.slice(0, Math.max(1, Math.floor(line.length / 2))));
      throw new InjectedCrashError("afterPartialWrite");
    }
    await durableAppend(this.paths.log, line);
    await this._crash("afterLogFsync", { logSeq: nextLogSeq });
    const nextLogHead = { machineEpoch: this.machineEpoch, logSeq: nextLogSeq, entryHash: row.entryHash };
    await durableWriteJson(this.paths.anchor, { logHead: nextLogHead, documentHead: nextDocumentHead });
    await this._crash("afterAnchorFsync", { logSeq: nextLogSeq });

    const receipt = publicReceipt(row);
    this.logHead = nextLogHead;
    this.documentHead = nextDocumentHead;
    this.currentProjection = projection({ docId: this.docId, machineEpoch: this.machineEpoch, ...nextDocumentHead }, nextDocument);
    this.receipts.set(key, receipt);
    this.anchorBytes = await readFile(this.paths.anchor, "utf8");
    this.logFileFingerprint = await logFingerprint(this.paths.log);
    await this._crash("afterPublish", { logSeq: nextLogSeq });

    await this._writeDerived("snapshot", () => durableWriteJson(this.paths.snapshot, this._snapshotValue()));
    await this._crash("afterSnapshotRename", { logSeq: nextLogSeq });
    await this._writeDerived("receipt-index", () => this._writeReceiptIndex());
    await this._crash("beforeAck", { logSeq: nextLogSeq });
    return receipt;
  }

  _snapshotValue() {
    return {
      schema: SNAPSHOT_SCHEMA,
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      docId: this.docId,
      machineEpoch: this.machineEpoch,
      logHead: cloneJson(this.logHead),
      documentHead: cloneJson(this.documentHead),
      registryBuildDigest: REGISTRY_BUILD_DIGEST,
      document: cloneJson(this.getDocument().document),
    };
  }

  async getReceipt(epoch, clientRequestId) {
    assertIdentifier(epoch, "epoch");
    assertIdentifier(clientRequestId, "clientRequestId");
    if (epoch === this.machineEpoch) return this.receipts.get(receiptKey(epoch, clientRequestId)) || null;
    const path = join(this.paths.auditReceipts, `${epoch}.json`);
    const segment = await readJson(path, { optional: true });
    if (!segment) return null;
    this.auditSegmentLoads += 1;
    const receipt = segment.receipts.find((item) => item.idempotencyKey.clientRequestId === clientRequestId) || null;
    return receipt ? normalizePublicReceipt(receipt) : null;
  }

  async _auditPayloadForExport() {
    const byEpoch = new Map();
    const names = await readdir(this.paths.auditReceipts).catch((error) => {
      if (error?.code === "ENOENT") return [];
      throw error;
    });
    for (const name of names.filter((item) => item.endsWith(".json")).sort()) {
      const segment = await readJson(join(this.paths.auditReceipts, name));
      const epoch = assertIdentifier(segment.machineEpoch, "audit segment machineEpoch");
      if (byEpoch.has(epoch)) throw new StoreError("invalid_handoff_audit", `duplicate stored audit epoch ${epoch}`, 503);
      byEpoch.set(epoch, cloneJson(segment));
    }
    if (byEpoch.has(this.machineEpoch)) {
      throw new StoreError("invalid_handoff_audit", `current epoch ${this.machineEpoch} already exists in ancestry`, 503);
    }
    byEpoch.set(this.machineEpoch, {
      machineEpoch: this.machineEpoch,
      receipts: Array.from(this.receipts.values(), cloneJson),
    });
    const receiptSegments = Array.from(byEpoch.values()).sort((left, right) => left.machineEpoch.localeCompare(right.machineEpoch));
    const ancestryManifest = receiptSegments.map((segment) => ({
      machineEpoch: segment.machineEpoch,
      segmentDigest: hashJson(segment.receipts),
    }));
    const audit = { ancestryManifest, receiptSegments };
    validateAuditPayload(audit);
    return audit;
  }

  async exportHandoff({ includeAuditReceipts = false, handoffDir = this.host.handoffDir } = {}) {
    return this.dispatchQueueOnly(async () => {
      if (this.quarantine) throw new StoreError("store_quarantined", this.quarantine.detail, 503);
      const openMarker = await readJson(this.paths.openMarker, { optional: true });
      const payload = {
        schema: "org.origami.handoff-bundle",
        schemaVersion: 1,
        docId: this.docId,
        sourceMachineEpoch: this.machineEpoch,
        sourceHostname: this.host.hostname,
        parentLogHead: cloneJson(this.logHead),
        parentDocumentHead: cloneJson(this.documentHead),
        openMarker,
        document: cloneJson(this.getDocument().document),
        casBlobs: {},
        audit: includeAuditReceipts ? await this._auditPayloadForExport() : null,
      };
      const logRows = (await readFile(this.paths.log, "utf8")).trimEnd().split("\n").filter(Boolean).map(JSON.parse);
      for (const ref of collectBlobRefs(logRows)) payload.casBlobs[ref] = await this.loadBlob(ref);
      const bundle = { ...payload, bundleDigest: hashJson(payload) };
      const targetDir = handoffDir || this.paths.handoff;
      const path = join(targetDir, `${this.docId}-${this.machineEpoch}-${Date.now()}.bundle.json`);
      await durableWriteJson(path, bundle);
      await this._crash("afterHandoffBundleFsync", { path, bundleDigest: bundle.bundleDigest });
      this.sourceReadOnly = true;
      this.meta.sourceReadOnly = true;
      await durableWriteJson(this.paths.meta, this.meta);
      await unlink(this.paths.openMarker).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      });
      return { path, bundle: deepFreeze(cloneJson(bundle)) };
    });
  }

  dispatchQueueOnly(callback) {
    if (this.closed || this.closing) return Promise.reject(new StoreError("store_closed", "document store is closed", 503));
    const run = this.queue.then(callback);
    this.queue = run.catch(() => {});
    return run;
  }

  async close() {
    if (this.closed || this.closing) {
      await this.queue.catch(() => {});
      return;
    }
    this.closing = true;
    await this.queue.catch(() => {});
    this.closed = true;
  }
}

function resolveWriterLockCommand(lockfPath) {
  if (lockfPath !== undefined) {
    const isFlock = /(?:^|\/)flock$/.test(String(lockfPath));
    return {
      bin: lockfPath,
      args: (path) => (isFlock
        ? ["-n", "-E", "75", path, "/bin/sh", "-c", "printf READY >&3; cat"]
        : ["-kw", "-t", "0", path, "/bin/sh", "-c", "printf READY >&3; cat"]),
    };
  }
  if (existsSync("/usr/bin/lockf")) {
    return {
      bin: "/usr/bin/lockf",
      args: (path) => ["-kw", "-t", "0", path, "/bin/sh", "-c", "printf READY >&3; cat"],
    };
  }
  for (const flockBin of ["/usr/bin/flock", "/bin/flock"]) {
    if (existsSync(flockBin)) {
      return {
        bin: flockBin,
        args: (path) => ["-n", "-E", "75", path, "/bin/sh", "-c", "printf READY >&3; cat"],
      };
    }
  }
  return {
    bin: "/usr/bin/lockf",
    args: (path) => ["-kw", "-t", "0", path, "/bin/sh", "-c", "printf READY >&3; cat"],
  };
}

async function acquireWriterLock(storeDir, identity, { lockfPath } = {}) {
  await mkdir(storeDir, { recursive: true });
  const path = join(storeDir, "writer.lock");
  const helper = resolveWriterLockCommand(lockfPath);
  const resolvedLockfPath = helper.bin;
  // Advisory kernel lock (macOS lockf / Linux flock): released automatically if
  // the host crashes. The child holds the lock while reading stdin; a closed
  // parent pipe terminates it, so stale metadata never masquerades as a live lock.
  const processHandle = spawn(
    resolvedLockfPath,
    helper.args(path),
    { stdio: ["pipe", "ignore", "pipe", "pipe"] },
  );
  await new Promise((resolve, reject) => {
    let settled = false;
    const stderrChunks = [];
    let stderrBytes = 0;
    const stderrText = () => Buffer.concat(stderrChunks).toString("utf8").trim();
    processHandle.stderr.on("data", (chunk) => {
      if (stderrBytes >= 16_384) return;
      const bytes = Buffer.from(chunk).subarray(0, 16_384 - stderrBytes);
      stderrChunks.push(bytes);
      stderrBytes += bytes.length;
    });
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      processHandle.kill("SIGKILL");
      finish(reject, new StoreError("writer_lock_timeout", `timed out acquiring ${path}`, 503, {
        path,
        lockfPath: resolvedLockfPath,
        stderr: stderrText(),
      }));
    }, 5_000);
    processHandle.once("error", (error) => finish(reject, new StoreError(
      "writer_lock_unavailable",
      `failed to start writer lock helper ${resolvedLockfPath}: ${error.message}`,
      503,
      { path, lockfPath: resolvedLockfPath, spawnCode: error.code || null, stderr: stderrText() },
    )));
    processHandle.once("exit", (exitCode, signal) => {
      // macOS lockf(1) and Linux flock(1) with -E 75 report non-blocking
      // contention as exit code 75 (EX_TEMPFAIL). Other exits mean the helper
      // itself failed; calling those "held" sends an operator looking for a
      // lock owner that does not exist.
      if (exitCode === 75) {
        finish(reject, new StoreError("writer_lock_held", `store writer lock is already held: ${path}`, 423, {
          path,
          lockfPath: resolvedLockfPath,
          exitCode,
          signal,
          stderr: stderrText(),
        }));
        return;
      }
      finish(reject, new StoreError("writer_lock_unavailable", `writer lock helper ${resolvedLockfPath} failed`, 503, {
        path,
        lockfPath: resolvedLockfPath,
        exitCode,
        signal,
        stderr: stderrText(),
      }));
    });
    processHandle.stdio[3].once("data", (bytes) => {
      if (bytes.toString("utf8").includes("READY")) finish(resolve);
    });
  });
  const metadata = await open(path, "w", 0o600);
  try {
    await metadata.writeFile(`${canonicalJson(identity)}\n`);
    await metadata.sync();
  } finally {
    await metadata.close();
  }
  return { path, process: processHandle };
}

export class DurableDocumentHost {
  constructor(options = {}) {
    this.storeDir = options.storeDir || defaultStoreDir();
    this.hostname = options.hostname || osHostname();
    this.handoffDir = options.handoffDir || null;
    this.faultInjector = options.faultInjector || null;
    this.lockfPath = options.lockfPath || "/usr/bin/lockf";
    this.machine = null;
    this.lock = null;
    this.documents = new Map();
    this.closed = false;
    this.closing = false;
    this.queue = Promise.resolve();
    this.closePromise = null;
  }

  async open() {
    const identity = { pid: process.pid, hostname: this.hostname, instanceNonce: newId("host"), startedAt: new Date().toISOString() };
    this.lock = await acquireWriterLock(this.storeDir, identity, { lockfPath: this.lockfPath });
    const machinePath = join(this.storeDir, "machine.json");
    this.machine = await readJson(machinePath, { optional: true });
    if (!this.machine) {
      this.machine = { machineId: newId("machine"), hostname: this.hostname, createdAt: new Date().toISOString() };
      await durableWriteJson(machinePath, this.machine);
    }
    await durableWriteJson(join(this.storeDir, "host-instance.json"), identity);
    const documentsRoot = join(this.storeDir, "documents");
    const names = await readdir(documentsRoot).catch((error) => {
      if (error?.code === "ENOENT") return [];
      throw error;
    });
    await Promise.all(names.filter((name) => name.startsWith(".create-")).map((name) => rm(join(documentsRoot, name), { recursive: true, force: true })));
    return this;
  }

  _assertOpenAndLocked() {
    if (this.closed || this.closing || !this.lock || this.lock.process.exitCode !== null) {
      throw new StoreError("host_closed", "document host is closed or no longer owns the writer lock", 503);
    }
  }

  _enqueue(callback) {
    try {
      this._assertOpenAndLocked();
    } catch (error) {
      return Promise.reject(error);
    }
    const run = this.queue.then(() => {
      if (this.closed || !this.lock || this.lock.process.exitCode !== null) {
        throw new StoreError("host_closed", "document host is closed or no longer owns the writer lock", 503);
      }
      return callback();
    });
    this.queue = run.catch(() => {});
    return run;
  }

  listDocuments() {
    return this._enqueue(() => this._listDocumentsInsideQueue());
  }

  async _listDocumentsInsideQueue() {
    const root = join(this.storeDir, "documents");
    const names = await readdir(root).catch((error) => {
      if (error?.code === "ENOENT") return [];
      throw error;
    });
    const results = [];
    for (const docId of names.filter((name) => !name.startsWith("."))) {
      const meta = await readJson(join(root, docId, "meta.json"), { optional: true });
      if (meta) results.push({ ...meta, health: this.documents.get(docId)?.health || null });
    }
    return results.sort((a, b) => a.docId.localeCompare(b.docId));
  }

  createDocument(options = {}) {
    return this._enqueue(() => this._createDocumentInsideQueue(options));
  }

  async _createDocumentInsideQueue({
    docId = newId("doc"),
    machineEpoch = newId("epoch"),
    document = {},
    clientRequestId = newId("req"),
    parent = null,
    casBlobs = {},
    auditSegments = [],
  } = {}) {
    assertIdentifier(docId, "docId");
    assertIdentifier(machineEpoch, "machineEpoch");
    const finalPaths = documentPaths(this.storeDir, docId, machineEpoch);
    if (await fileExists(finalPaths.root)) {
      const existingMeta = await readJson(finalPaths.meta, { optional: true });
      const recoverablePartial = !existingMeta || (
        existingMeta.docId === docId
        && existingMeta.machineEpoch === machineEpoch
        && (!(await fileExists(finalPaths.log)) || !(await fileExists(finalPaths.anchor)))
      );
      if (!recoverablePartial) throw new StoreError("document_exists", `document ${docId} already exists`, 409);
      this.documents.delete(docId);
      await rm(finalPaths.root, { recursive: true, force: true });
    }
    const documentsRoot = join(this.storeDir, "documents");
    await mkdir(documentsRoot, { recursive: true });
    const stageRoot = join(documentsRoot, `.create-${docId}-${machineEpoch}-${newId("stage")}`);
    await mkdir(stageRoot, { recursive: false, mode: 0o700 });
    const paths = documentPaths(this.storeDir, docId, machineEpoch, stageRoot);
    let published = false;
    try {
      const materialized = validateDocumentIntegrity(defaultDocument(docId, document));
      const documentHead = { documentRevision: 0, documentHash: hashJson(materialized), lastDocumentLogSeq: 0 };
      const row = {
        logSchema: LOG_SCHEMA,
        logSchemaVersion: LOG_SCHEMA_VERSION,
        docId,
        machineEpoch,
        logSeq: 0,
        baseLogHead: null,
        baseDocumentHead: null,
        resultDocumentHead: documentHead,
        clientRequestId,
        requestDigest: hashJson({ commandId: "org.origami.document.create", machineEpoch, document: materialized }),
        registryBuildDigest: REGISTRY_BUILD_DIGEST,
        transactionId: newId("txn"),
        acceptedAt: new Date().toISOString(),
        machineId: this.machine.machineId,
        actor: { kind: "system", id: "document-host" },
        source: { surface: "host", command: "org.origami.document.create" },
        ops: [{ type: "org.origami.document.create", version: 1, payload: { document: materialized }, extensions: {} }],
        receipt: { durableResult: { created: true, docId }, resultDigest: hashJson({ created: true, docId }) },
        prevHash: null,
        extensions: {},
      };
      row.entryHash = hashLogEntry(row);
      const meta = { docId, machineEpoch, hostname: this.hostname, parent, sourceReadOnly: false };
      await durableWriteJson(paths.meta, meta);
      await durableWrite(paths.log, `${canonicalJson(row)}\n`);
      const logHead = { machineEpoch, logSeq: 0, entryHash: row.entryHash };
      await durableWriteJson(paths.anchor, { logHead, documentHead });
      await durableWriteJson(paths.openMarker, { docId, machineEpoch, hostname: this.hostname, openedAt: new Date().toISOString(), parent });
      await durableWriteJson(paths.snapshot, {
        schema: SNAPSHOT_SCHEMA,
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        docId,
        machineEpoch,
        logHead,
        documentHead,
        registryBuildDigest: REGISTRY_BUILD_DIGEST,
        document: materialized,
      });
      for (const [ref, value] of Object.entries(casBlobs)) {
        const bytes = Buffer.from(`${canonicalJson(value)}\n`, "utf8");
        if (sha256Bytes(bytes) !== ref) throw new StoreError("handoff_blob_mismatch", `handoff CAS blob ${ref} failed verification`, 422);
        await durableWrite(join(paths.blobs, `${ref.slice("sha256:".length)}.json`), bytes);
      }
      for (const segment of auditSegments) {
        await durableWriteJson(join(paths.auditReceipts, `${segment.machineEpoch}.json`), segment);
      }
      await syncDirectory(stageRoot);
      await rename(stageRoot, finalPaths.root);
      await syncDirectory(documentsRoot);
      published = true;
      return this._openDocumentInsideQueue(docId);
    } finally {
      if (!published) await rm(stageRoot, { recursive: true, force: true }).catch(() => {});
    }
  }

  openDocument(docId) {
    return this._enqueue(() => this._openDocumentInsideQueue(docId));
  }

  async _openDocumentInsideQueue(docId) {
    assertIdentifier(docId, "docId");
    if (this.documents.has(docId)) return this.documents.get(docId);
    const root = join(this.storeDir, "documents", docId);
    const meta = await readJson(join(root, "meta.json"), { optional: true });
    if (!meta) throw new StoreError("document_not_found", `document ${docId} not found`, 404);
    const store = new DurableDocumentStore(this, meta);
    await store._recover();
    this.documents.set(docId, store);
    return store;
  }

  async dispatch(docId, request, context = {}) {
    return (await this.openDocument(docId)).dispatch(request, context);
  }

  async getDocument(docId) {
    const store = await this.openDocument(docId);
    return { ...store.getDocument(), heads: store.getHeads(), health: store.health };
  }

  async exportHandoff(docId, options = {}) {
    return (await this.openDocument(docId)).exportHandoff(options);
  }

  importHandoff(bundle) {
    return this._enqueue(() => this._importHandoffInsideQueue(bundle));
  }

  async _importHandoffInsideQueue(rawBundle) {
    if (!rawBundle || typeof rawBundle !== "object") throw new StoreError("invalid_handoff", "handoff bundle must be an object", 400);
    const bundle = cloneJson(rawBundle);
    assertExactKeys(bundle, [
      "schema", "schemaVersion", "docId", "sourceMachineEpoch", "sourceHostname", "parentLogHead",
      "parentDocumentHead", "openMarker", "document", "casBlobs", "audit", "bundleDigest",
    ], "bundle");
    const { bundleDigest, ...payload } = bundle;
    if (hashJson(payload) !== bundleDigest) throw new StoreError("handoff_digest_mismatch", "handoff bundle digest mismatch", 422);
    const docId = assertIdentifier(bundle.docId, "bundle.docId");
    assertIdentifier(bundle.sourceMachineEpoch, "bundle.sourceMachineEpoch");
    if (typeof bundle.sourceHostname !== "string" || bundle.sourceHostname.length === 0) {
      throw new StoreError("invalid_handoff", "bundle.sourceHostname must be non-empty", 422);
    }
    assertPlainObject(bundle.parentLogHead, "bundle.parentLogHead");
    assertPlainObject(bundle.parentDocumentHead, "bundle.parentDocumentHead");
    defaultDocument(docId, assertPlainObject(bundle.document, "bundle.document"));
    validateHandoffMarker(bundle);
    const auditSegments = validateAuditPayload(bundle.audit);
    assertPlainObject(bundle.casBlobs, "bundle.casBlobs");
    for (const [ref, value] of Object.entries(bundle.casBlobs || {})) {
      const expected = sha256Bytes(Buffer.from(`${canonicalJson(value)}\n`, "utf8"));
      if (expected !== ref) throw new StoreError("handoff_blob_mismatch", `handoff CAS blob ${ref} failed verification`, 422);
    }
    if (await fileExists(join(this.storeDir, "documents", docId, "meta.json"))) {
      const existing = await this._openDocumentInsideQueue(docId);
      existing.quarantine = {
        code: "handoff_conflict",
        detail: "same document already exists on this host",
        sourceHostname: bundle.sourceHostname,
        firstDivergentHead: cloneJson(bundle.parentLogHead),
      };
      throw new StoreError("handoff_conflict", "same/divergent document epoch detected", 409, { quarantine: existing.quarantine });
    }
    const machineEpoch = newId("epoch");
    return this._createDocumentInsideQueue({
      docId,
      machineEpoch,
      document: bundle.document,
      parent: {
        machineEpoch: bundle.sourceMachineEpoch,
        logHead: cloneJson(bundle.parentLogHead),
        documentHead: cloneJson(bundle.parentDocumentHead),
        hostname: bundle.sourceHostname,
      },
      casBlobs: bundle.casBlobs,
      auditSegments,
    });
  }

  close() {
    if (this.closePromise) return this.closePromise;
    if (this.closed) return Promise.resolve();
    this.closing = true;
    const run = this.queue.then(() => this._closeInsideQueue());
    this.queue = run.catch(() => {});
    this.closePromise = run;
    return run;
  }

  async _closeInsideQueue() {
    await Promise.all(Array.from(this.documents.values(), (store) => store.close()));
    if (this.lock) {
      const processHandle = this.lock.process;
      const exited = new Promise((resolve) => processHandle.once("exit", resolve));
      processHandle.stdin.end();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1_000))]);
      if (processHandle.exitCode === null) {
        processHandle.kill("SIGKILL");
        await exited;
      }
      await unlink(this.lock.path).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      });
      this.lock = null;
    }
    this.closed = true;
  }

  async abort() {
    await this.close();
  }
}

export async function openDocumentHost(options = {}) {
  return new DurableDocumentHost(options).open();
}

export async function resetStoreForTests(storeDir) {
  await rm(storeDir, { recursive: true, force: true });
}
