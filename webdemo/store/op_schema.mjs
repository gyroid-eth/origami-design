import { createHash, randomUUID } from "node:crypto";

export const LOG_SCHEMA = "org.origami.oplog";
export const LOG_SCHEMA_VERSION = 1;
export const SNAPSHOT_SCHEMA = "org.origami.store-snapshot";
export const SNAPSHOT_SCHEMA_VERSION = 1;
export const REGISTRY_BUILD_DIGEST = "sha256:m5-slice1-registry-v2";

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,160}$/;

export class StoreError extends Error {
  constructor(code, detail = code, status = 422, extra = {}) {
    super(detail);
    this.name = "StoreError";
    this.code = code;
    this.status = status;
    Object.assign(this, extra);
  }
}

export class InjectedCrashError extends StoreError {
  constructor(boundary) {
    super("injected_crash", `injected crash at ${boundary}`, 599, { boundary });
    this.name = "InjectedCrashError";
  }
}

export function assertIdentifier(value, fieldName) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new StoreError("invalid_identifier", `${fieldName} must match ${ID_PATTERN}`, 400, { fieldName });
  }
  return value;
}

export function assertPlainObject(value, fieldName = "value") {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new StoreError("invalid_object", `${fieldName} must be a plain JSON object`, 400, { fieldName });
  }
  return value;
}

function assertUnicodeScalars(value, path) {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new StoreError("invalid_unicode", `${path} contains an unpaired high surrogate`, 400, { path, index });
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new StoreError("invalid_unicode", `${path} contains an unpaired low surrogate`, 400, { path, index });
    }
  }
}

function assertJsonValue(value, path = "$") {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string") {
    assertUnicodeScalars(value, path);
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new StoreError("non_finite_json", `${path} must be finite`, 400);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonValue(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, item] of Object.entries(value)) {
      assertUnicodeScalars(key, `${path} key`);
      if (item === undefined || typeof item === "function" || typeof item === "symbol" || typeof item === "bigint") {
        throw new StoreError("invalid_json_value", `${path}.${key} is not JSON`, 400);
      }
      assertJsonValue(item, `${path}.${key}`);
    }
    return;
  }
  throw new StoreError("invalid_json_value", `${path} is not JSON`, 400);
}

function canonicalNumber(value) {
  if (!Number.isFinite(value)) throw new StoreError("non_finite_json", "canonical JSON rejects NaN and Infinity", 400);
  if (Object.is(value, -0)) return "0";
  return JSON.stringify(value);
}

function canonicalValue(value) {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") return canonicalNumber(value);
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalValue(value[key])}`).join(",")}}`;
}

// RFC 8785-compatible for the JSON data model used by the store. JavaScript's
// JSON number/string serialization supplies the ECMAScript primitives required
// by JCS; keys are ordered by UTF-16 code units as the RFC specifies.
export function canonicalJson(value) {
  assertJsonValue(value);
  return canonicalValue(value);
}

export function cloneJson(value) {
  assertJsonValue(value);
  return structuredClone(value);
}

export function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

export function sha256Bytes(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function hashJson(value) {
  return sha256Bytes(Buffer.from(canonicalJson(value), "utf8"));
}

export function hashLogEntry(entry) {
  const withoutHash = { ...entry };
  delete withoutHash.entryHash;
  return hashJson(withoutHash);
}

export function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

export function normalizeHead(value, fieldName) {
  if (value === null || value === undefined) return null;
  assertPlainObject(value, fieldName);
  return cloneJson(value);
}

const COMMAND_KEYS = new Set([
  "commandId",
  "clientRequestId",
  "machineEpoch",
  "baseLogHead",
  "baseDocumentHead",
  "args",
]);

export function validateCommandRequest(request) {
  assertPlainObject(request, "request");
  for (const key of Object.keys(request)) {
    if (!COMMAND_KEYS.has(key)) throw new StoreError("unknown_command_field", `unknown command field: ${key}`, 400, { field: key });
  }
  const commandId = assertIdentifier(request.commandId, "commandId");
  const clientRequestId = assertIdentifier(request.clientRequestId, "clientRequestId");
  const machineEpoch = assertIdentifier(request.machineEpoch, "machineEpoch");
  const args = request.args === undefined ? {} : assertPlainObject(request.args, "args");
  return {
    commandId,
    clientRequestId,
    machineEpoch,
    baseLogHead: normalizeHead(request.baseLogHead, "baseLogHead"),
    baseDocumentHead: normalizeHead(request.baseDocumentHead, "baseDocumentHead"),
    args: cloneJson(args),
  };
}

export function requestDigest(request) {
  return hashJson({
    commandId: request.commandId,
    machineEpoch: request.machineEpoch,
    baseLogHead: request.baseLogHead,
    baseDocumentHead: request.baseDocumentHead,
    args: request.args,
  });
}

export function defaultDocument(docId, initial = {}) {
  assertIdentifier(docId, "docId");
  assertPlainObject(initial, "initial document");
  const document = cloneJson(initial);
  document.schema = document.schema || "org.origami.document";
  document.schemaVersion = document.schemaVersion || 1;
  document.docId = docId;
  document.metadata = document.metadata || {};
  document.geometry = document.geometry || { verticesById: {}, edgesById: {}, facesById: {} };
  document.geometry.verticesById = document.geometry.verticesById || {};
  document.geometry.edgesById = document.geometry.edgesById || {};
  document.geometry.facesById = document.geometry.facesById || {};
  document.semantics = document.semantics || { edgesById: {} };
  document.semantics.edgesById = document.semantics.edgesById || {};
  document.materials = document.materials || {};
  document.constraints = document.constraints || { anchorsById: {}, threadsById: {} };
  document.constraints.anchorsById = document.constraints.anchorsById || {};
  document.constraints.threadsById = document.constraints.threadsById || {};
  document.topology = document.topology || { weldPairsById: {} };
  document.topology.weldPairsById = document.topology.weldPairsById || {};
  document.parameters = document.parameters || {};
  document.extensions = document.extensions || {};
  return document;
}

export function sameHead(left, right) {
  if (left === null || right === null) return left === right;
  return canonicalJson(left) === canonicalJson(right);
}
