import { dirname, join } from "node:path";
import {
  mkdir,
  open,
  readFile,
  rename,
  stat,
} from "node:fs/promises";
import {
  canonicalJson,
  cloneJson,
  hashJson,
  sha256Bytes,
} from "../store/op_schema.mjs";
import { defaultStoreDir } from "../store/document_store.mjs";

const LEDGER_SCHEMA = "org.origami.model-ledger";
const LEDGER_SCHEMA_VERSION = 1;
const EVENT_SCHEMA = "org.origami.model-ledger-event";
const EVENT_SCHEMA_VERSION = 1;
const CONTENT_ID_PREFIX = "ledger_";
const PROVENANCE_TIME_KEYS = new Set([
  "created_at",
  "createdAt",
  "exported_at",
  "exportedAt",
  "timestamp",
  "ts",
]);

// Regulation #22 implementation memo: every public operation names the lie it
// must make impossible. These strings are also surfaced by describe().
export const LEDGER_API_LIE_NOTES = Object.freeze({
  "ledger.list": "Could hide a durable row by serving a stale in-memory index; list is rebuilt from append-only ledger.jsonl at open and updated only after fsync.",
  "ledger.get": "Could return an entry whose payload blob is missing or corrupt; get verifies the CAS digest before returning payload.",
  "ledger.addCurrent": "Could return ok before payload and lineage are durable; CAS fsync precedes ledger append fsync and only then is success returned.",
  "ledger.fork": "Could claim an identity fork while changing payload bytes; a zero-op fork reuses the parent's exact payload_ref.",
  "ledger.remove": "Could report removal without recording it; removal is an append-only tombstone fsynced before the projection changes.",
  "ledger.evaluate": "Could call compliant execution os-fresh or claim evaluated with empty metrics; lane is retained verbatim and evaluated requires non-empty metrics.",
});

export class LedgerError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
    this.error = code;
    this.status = status;
    this.details = details;
  }
}

function fileExists(path) {
  return stat(path).then(() => true, (error) => {
    if (error?.code === "ENOENT") return false;
    throw error;
  });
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
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, path);
  await syncDirectory(dirname(path));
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

function stripProvenanceTimes(value, insideProvenance = false) {
  if (Array.isArray(value)) return value.map((item) => stripProvenanceTimes(item, insideProvenance));
  if (!value || typeof value !== "object") return value;
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    const nextInside = insideProvenance || key === "provenance";
    if (nextInside && PROVENANCE_TIME_KEYS.has(key)) continue;
    output[key] = stripProvenanceTimes(child, nextInside);
  }
  return output;
}

// The view sidecar rides in the payload but is NOT part of what the design is
// (2026-07-17, Shuto approved). The same sheet seen through glass, through a
// strain map, or from another camera is one design — so `view` is stripped before
// hashing, exactly like provenance timestamps. Were it inside identity, every
// camera nudge would mint a new ledger row and dedup would collapse into "the
// same design, over and over". The invariant is asserted directly in
// tests/test_ledger_core.mjs: same design + different view ⇒ same id.
export const IDENTITY_EXCLUDED_PAYLOAD_KEYS = Object.freeze(["view"]);

export function canonicalLedgerPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new LedgerError("invalid_ledger_payload", "ledger payload must be a JSON object");
  }
  if (payload.schema !== "origami_design_playground_v1") {
    throw new LedgerError("invalid_ledger_payload", "ledger payload must use schema origami_design_playground_v1");
  }
  const cloned = cloneJson(payload);
  for (const key of IDENTITY_EXCLUDED_PAYLOAD_KEYS) delete cloned[key];
  return stripProvenanceTimes(cloned);
}

// The view as stored beside the entry: read from the payload before it is
// canonicalised away, so the sidecar survives without ever touching the hash.
export function viewFromPayload(payload) {
  const view = payload?.view;
  if (!view || typeof view !== "object" || Array.isArray(view)) return null;
  return cloneJson(view);
}

export function payloadDigest(payload) {
  return sha256Bytes(Buffer.from(`${canonicalJson(canonicalLedgerPayload(payload))}\n`, "utf8"));
}

function normalizeOps(ops) {
  if (ops === undefined) return [];
  if (!Array.isArray(ops)) throw new LedgerError("invalid_ledger_ops", "ops must be an array");
  return cloneJson(ops);
}

function contentId({ parentId, payloadRef, ops }) {
  const digest = hashJson({
    schema: LEDGER_SCHEMA,
    schemaVersion: LEDGER_SCHEMA_VERSION,
    parent_id: parentId,
    payload_ref: payloadRef,
    ops,
  });
  return `${CONTENT_ID_PREFIX}${digest.slice("sha256:".length, "sha256:".length + 24)}`;
}

// The design's own name, snapshotted onto the entry at add time so list() can
// identify every row without reading N payload blobs. Derived from the payload
// (which IS content-hashed), so it never changes the entry's identity — and it is
// null, never a guess, when the payload does not carry one.
export function modelNameFromPayload(payload) {
  const name = payload?.name;
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  return trimmed || null;
}

function foldPercentFromPayload(payload) {
  const raw = payload?.current_state?.fold_progress ?? payload?.fold_progress;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 100);
}

// An unlabelled save used to be called "design" — which, as Shuto found by saving
// three of them (2026-07-17), identifies nothing: the whole table read "design".
// The design's name and how far it was folded are both already in the payload, so
// the default says what the row IS. "design" survives only as the last resort for
// a payload that carries neither; the fallback never invents a name.
function normalizeLabel(label, parentId, ops, payload) {
  const value = String(label || "").trim();
  if (value) return value;
  if (parentId) {
    const operation = ops[0]?.command || ops[0]?.type || "fork";
    return `${parentId}+${operation}`;
  }
  const name = modelNameFromPayload(payload);
  const fold = foldPercentFromPayload(payload);
  if (name && fold !== null) return `${name} @ fold ${fold}%`;
  if (name) return name;
  return "design";
}

function requiredFinite(value, key) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new LedgerError("invalid_evaluation_conditions", `conditions.${key} must be finite`);
  }
  return number;
}

export function normalizeEvaluationConditions(conditions) {
  if (!conditions || typeof conditions !== "object" || Array.isArray(conditions)) {
    throw new LedgerError("invalid_evaluation_conditions", "conditions must be an object");
  }
  const solverLane = String(conditions.solverLane || "");
  if (solverLane !== "compliant" && solverLane !== "os-fresh") {
    throw new LedgerError("invalid_solver_lane", "conditions.solverLane must be compliant or os-fresh");
  }
  const foldPath = conditions.foldPath;
  if (!Array.isArray(foldPath) || foldPath.length === 0) {
    throw new LedgerError("invalid_evaluation_conditions", "conditions.foldPath must be a non-empty array");
  }
  const normalizedFoldPath = foldPath.map((value, index) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > 1) {
      throw new LedgerError("invalid_evaluation_conditions", `conditions.foldPath[${index}] must be within [0,1]`);
    }
    return number;
  });
  if (normalizedFoldPath.at(-1) !== 0) {
    throw new LedgerError(
      "invalid_evaluation_conditions",
      "conditions.foldPath must end at 0 so fold0 recovery energy is measured without an unrecorded evaluator step",
    );
  }
  const gitSha = String(conditions.gitSha || "").trim();
  if (!gitSha) throw new LedgerError("invalid_evaluation_conditions", "conditions.gitSha is required");
  const anchors = conditions.anchors === undefined ? [] : conditions.anchors;
  if (!Array.isArray(anchors)) throw new LedgerError("invalid_evaluation_conditions", "conditions.anchors must be an array");
  return {
    solverLane,
    ka: requiredFinite(conditions.ka, "ka"),
    kc: requiredFinite(conditions.kc, "kc"),
    kb: requiredFinite(conditions.kb, "kb"),
    foldPath: normalizedFoldPath,
    anchors: cloneJson(anchors),
    gitSha,
  };
}

function normalizeObjectives(objectives) {
  if (objectives === undefined) return ["maxBarStrainPct", "foldEResidual", "flatFootprintRatio"];
  if (!Array.isArray(objectives) || objectives.some((value) => typeof value !== "string" || !value.trim())) {
    throw new LedgerError("invalid_evaluation_objectives", "objectives must be an array of non-empty strings");
  }
  return objectives.map((value) => value.trim());
}

function failedStatus(reason) {
  const text = String(reason || "").trim().replaceAll(")", "]");
  return `failed(${text || "unknown-evaluation-failure"})`;
}

function eventRow(type, data, now) {
  return {
    schema: EVENT_SCHEMA,
    schema_version: EVENT_SCHEMA_VERSION,
    type,
    accepted_at: new Date(now()).toISOString(),
    data: cloneJson(data),
  };
}

export class LedgerStore {
  #entries = new Map();
  #allBlobRefs = new Set();
  #queue = Promise.resolve();
  #closed = false;

  constructor({ storeDir = defaultStoreDir(), evaluator = null, now = () => Date.now() } = {}) {
    this.storeDir = storeDir;
    this.root = join(storeDir, "ledger");
    this.logPath = join(this.root, "ledger.jsonl");
    this.blobDir = join(this.root, "blobs", "sha256");
    this.evaluator = evaluator;
    this.now = now;
  }

  async open() {
    await mkdir(this.blobDir, { recursive: true });
    if (!(await fileExists(this.logPath))) return this;
    const text = await readFile(this.logPath, "utf8");
    for (const [index, line] of text.split("\n").entries()) {
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch (error) {
        throw new LedgerError("ledger_log_corrupt", `ledger.jsonl line ${index + 1}: ${error.message}`, 503);
      }
      this.#applyEvent(row, { replay: true });
    }
    for (const ref of this.#allBlobRefs) await this.getBlob(ref);
    return this;
  }

  #assertOpen() {
    if (this.#closed) throw new LedgerError("ledger_closed", "ledger store is closed", 503);
  }

  #serialize(task) {
    const run = this.#queue.then(async () => {
      this.#assertOpen();
      return task();
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  #applyEvent(row, { replay = false } = {}) {
    if (row?.schema !== EVENT_SCHEMA || row?.schema_version !== EVENT_SCHEMA_VERSION) {
      throw new LedgerError("ledger_log_schema_mismatch", "unsupported ledger event schema", 503);
    }
    const data = row.data || {};
    if (row.type === "entry.add") {
      const entry = cloneJson(data.entry);
      this.#entries.set(entry.id, entry);
      this.#allBlobRefs.add(entry.payload_ref);
      return;
    }
    if (row.type === "entry.evaluate") {
      const entry = this.#entries.get(data.id);
      if (!entry) throw new LedgerError("ledger_log_corrupt", `evaluation references missing entry ${data.id}`, 503);
      entry.eval = cloneJson(data.eval);
      if (data.eval?.positions_ref) this.#allBlobRefs.add(data.eval.positions_ref);
      return;
    }
    if (row.type === "entry.remove") {
      const entry = this.#entries.get(data.id);
      if (!entry) {
        if (replay) throw new LedgerError("ledger_log_corrupt", `remove references missing entry ${data.id}`, 503);
        return;
      }
      entry.removed_at = row.accepted_at;
      return;
    }
    throw new LedgerError("ledger_log_schema_mismatch", `unknown ledger event type ${row.type}`, 503);
  }

  async #append(type, data) {
    const row = eventRow(type, data, this.now);
    await durableAppend(this.logPath, `${canonicalJson(row)}\n`);
    this.#applyEvent(row);
    return row;
  }

  async putBlob(value) {
    const bytes = Buffer.from(`${canonicalJson(value)}\n`, "utf8");
    const ref = sha256Bytes(bytes);
    const path = join(this.blobDir, `${ref.slice("sha256:".length)}.json`);
    if (!(await fileExists(path))) {
      await durableWrite(path, bytes);
    }
    const verified = sha256Bytes(await readFile(path));
    if (verified !== ref) throw new LedgerError("ledger_blob_hash_mismatch", `CAS blob ${ref} failed verification`, 503);
    this.#allBlobRefs.add(ref);
    return ref;
  }

  async getBlob(ref) {
    if (typeof ref !== "string" || !/^sha256:[0-9a-f]{64}$/.test(ref)) {
      throw new LedgerError("invalid_blob_ref", "blob ref must be sha256:<hex>");
    }
    const path = join(this.blobDir, `${ref.slice("sha256:".length)}.json`);
    let bytes;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if (error?.code === "ENOENT") throw new LedgerError("ledger_blob_missing", `CAS blob ${ref} is missing`, 503);
      throw error;
    }
    if (sha256Bytes(bytes) !== ref) throw new LedgerError("ledger_blob_hash_mismatch", `CAS blob ${ref} failed verification`, 503);
    return JSON.parse(bytes.toString("utf8"));
  }

  async list({ includeRemoved = false } = {}) {
    this.#assertOpen();
    return Array.from(this.#entries.values())
      .filter((entry) => includeRemoved || !entry.removed_at)
      .map(cloneJson)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  }

  async get(id, { includePayload = false, includeRemoved = false } = {}) {
    this.#assertOpen();
    const entry = this.#entries.get(String(id));
    if (!entry || (!includeRemoved && entry.removed_at)) {
      throw new LedgerError("ledger_entry_not_found", `ledger entry ${id} was not found`, 404);
    }
    const result = { entry: cloneJson(entry) };
    if (includePayload) result.payload = await this.getBlob(entry.payload_ref);
    return result;
  }

  async addEntry({ payload, label = "", parent_id = null, parentId = parent_id, ops = [] } = {}) {
    return this.#serialize(async () => {
      const normalizedPayload = canonicalLedgerPayload(payload);
      const payloadRef = await this.putBlob(normalizedPayload);
      const normalizedParent = parentId === null || parentId === undefined ? null : String(parentId);
      const normalizedOps = normalizeOps(ops);
      if (normalizedParent) await this.get(normalizedParent);
      const id = contentId({ parentId: normalizedParent, payloadRef, ops: normalizedOps });
      const existing = this.#entries.get(id);
      if (existing && !existing.removed_at) return { entry: cloneJson(existing), created: false };
      if (existing?.removed_at) {
        throw new LedgerError("ledger_content_removed", `content-hash id ${id} was removed and cannot be silently resurrected`, 409);
      }
      const entry = {
        schema: LEDGER_SCHEMA,
        schema_version: LEDGER_SCHEMA_VERSION,
        id,
        parent_id: normalizedParent,
        label: normalizeLabel(label, normalizedParent, normalizedOps, normalizedPayload),
        // Snapshot, not identity: model_name is derived from the already-hashed
        // payload and is deliberately absent from contentId(), so adding it does
        // not renumber a single existing design. Entries written before this
        // field existed simply lack it — readers must treat that as "unknown"
        // and resolve it from the payload, never fill it in with a guess.
        model_name: modelNameFromPayload(normalizedPayload),
        // Sidecar, never identity: read from the raw payload because
        // canonicalLedgerPayload() has already stripped it out of the hashed
        // bytes. Null when the design was saved without a view — a row that
        // cannot offer "Restore view" must say so rather than restore a default
        // someone else's session happened to leave behind.
        view: viewFromPayload(payload),
        created_at: new Date(this.now()).toISOString(),
        payload_ref: payloadRef,
        ops: normalizedOps,
        eval: null,
      };
      await this.#append("entry.add", { entry });
      return { entry: cloneJson(entry), created: true };
    });
  }

  async fork(id, { label = "", ops = [], payload } = {}) {
    const parent = await this.get(id, { includePayload: true });
    return this.addEntry({
      payload: payload === undefined ? parent.payload : payload,
      parentId: parent.entry.id,
      label,
      ops,
    });
  }

  async remove(id) {
    return this.#serialize(async () => {
      const current = await this.get(id);
      await this.#append("entry.remove", { id: current.entry.id });
      return { id: current.entry.id, removed: true };
    });
  }

  async evaluate(id, { objectives, conditions } = {}) {
    const normalizedObjectives = normalizeObjectives(objectives);
    const normalizedConditions = normalizeEvaluationConditions(conditions);
    const current = await this.get(id, { includePayload: true });
    let result;
    try {
      if (typeof this.evaluator !== "function") {
        throw new LedgerError("ledger_evaluator_unavailable", "host-side ledger evaluator is unavailable", 503);
      }
      result = await this.evaluator({
        entry: current.entry,
        payload: current.payload,
        objectives: normalizedObjectives,
        conditions: normalizedConditions,
      });
    } catch (error) {
      result = {
        status: failedStatus(error?.code || error?.message || error),
        metrics: {},
        positions: null,
      };
    }
    const metrics = result?.metrics && typeof result.metrics === "object" && !Array.isArray(result.metrics)
      ? cloneJson(result.metrics)
      : {};
    let status = String(result?.status || "");
    if (status === "evaluated" && Object.keys(metrics).length === 0) {
      status = failedStatus("empty-metrics");
    }
    if (!status) status = failedStatus("missing-status");
    if (status.startsWith("failed(") && status.endsWith(")") === false) status = failedStatus(status);
    const positions = result?.positions === null || result?.positions === undefined
      ? null
      : cloneJson(result.positions);
    return this.#serialize(async () => {
      if (!this.#entries.has(current.entry.id)) {
        throw new LedgerError("ledger_entry_not_found", `ledger entry ${current.entry.id} was not found`, 404);
      }
      let positionsRef = null;
      if (positions !== null) positionsRef = await this.putBlob({ positions });
      const evaluation = {
        conditions: normalizedConditions,
        objectives: normalizedObjectives,
        metrics,
        positions_ref: positionsRef,
        status,
        evaluated_at: new Date(this.now()).toISOString(),
      };
      await this.#append("entry.evaluate", { id: current.entry.id, eval: evaluation });
      return this.get(current.entry.id, { includeRemoved: true });
    });
  }

  gcRoots() {
    this.#assertOpen();
    return Array.from(this.#allBlobRefs).sort();
  }

  async close() {
    await this.#queue;
    this.#closed = true;
  }
}

export async function openLedgerStore(options = {}) {
  return new LedgerStore(options).open();
}
