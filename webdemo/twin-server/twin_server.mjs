import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { openDocumentHost } from "../store/document_store.mjs";
import { openLedgerStore } from "../ledger/ledger_store.mjs";
import { createLedgerEvaluationPool } from "../headless_session.mjs";

export const TWIN_PORT = 8740;
export const TWIN_HOST = "127.0.0.1";
export const TWIN_STATE_DIR = "/tmp/origami-twin";
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
// ⑬ recordings (session.webm etc.) are much bigger than any state snapshot.
export const MAX_RECORDING_BODY_BYTES = 300 * 1024 * 1024;
// project_root/runs — same directory every other run artifact (analyze certify,
// print kits, twin_recorder.py sessions) already lands in.
export const RUNS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../runs");
export const STALE_AFTER_MS = 10_000;
export const PRUNE_AFTER_MS = 5 * 60_000;
export const MAX_COMMAND_QUEUE = 32;
export const COMMAND_TTL_MS = 10_000;
export const COMMAND_EXECUTION_TTL_MS = 30_000;
export const COMMAND_RESULT_PRUNE_MS = 5 * 60_000;
export const COMMAND_WAIT_DEFAULT_MS = 25_000;
export const COMMAND_WAIT_MAX_MS = 30_000;
export const SUMMARY_HISTORY_LIMIT = 32;
export const WAIT_SETTLE_TIMEOUT_MS = 30_000;
export const WAIT_SETTLE_MAX_TIMEOUT_MS = 120_000;
export const FRESH_IMAGE_TIMEOUT_MS = 8_000;
export const FRESH_IMAGE_MAX_TIMEOUT_MS = 30_000;
export const TWIN_SERVER_BUILD = "twin-server-v2-2026-07-15";
export const TWIN_FEATURES = [
  "persistentSnapshots",
  "commandQueue",
  "commandLongPoll",
  "commandExecutionLease",
  "boundedBarrierStep",
  "recordings",
  "summaryProjection",
  "compactProjection",
  "waitSettle",
  "freshCommandSummary",
  "staticEtags",
  "documentStoreDormant",
  "snapshotVisibility",
  "freshPixelSnapshots",
  "modelLedger",
];

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let commandSerial = 0;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "content-type,if-none-match",
  "Access-Control-Expose-Headers": "etag,x-twin-wait-result,x-twin-command-mode,x-twin-fresh,x-twin-visibility,x-twin-snapshot-hidden,x-twin-snapshot-stale,x-twin-image-stale,x-twin-pixel-uniform,x-twin-pixel-warning,x-twin-capture-ts",
};

function responseHeaders(extra = {}) {
  return {
    ...CORS_HEADERS,
    "Cache-Control": "no-store",
    ...extra,
  };
}

function send(res, status, body = "", headers = {}) {
  res.writeHead(status, responseHeaders(headers));
  res.end(body);
}

function sendJson(res, status, value, headers = {}) {
  send(res, status, `${JSON.stringify(value, null, 2)}\n`, {
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });
}

function sendPng(res, buffer, headers = {}) {
  send(res, 200, buffer, {
    "Content-Type": "image/png",
    "Content-Length": String(buffer.length),
    ...headers,
  });
}

function httpError(status, error, detail) {
  const err = new Error(detail || error);
  err.status = status;
  err.error = error;
  return err;
}

function decodeTabId(rawId) {
  let id;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    throw httpError(400, "invalid_tab_id", "tab id is not valid URI encoding");
  }
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) {
    throw httpError(400, "invalid_tab_id", "tab id must match /^[A-Za-z0-9_.:-]{1,128}$/");
  }
  return id;
}

function decodeCommandId(rawId) {
  let id;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    throw httpError(400, "invalid_command_id", "command id is not valid URI encoding");
  }
  if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(id)) {
    throw httpError(400, "invalid_command_id", "command id must match /^[A-Za-z0-9_.:-]{1,160}$/");
  }
  return id;
}

// ⑬ recording session ids look like "20260706-142500_ui_rec" — same charset as
// tab ids, just no reason to reuse decodeTabId's error strings.
function decodeSessionId(rawId) {
  let id;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    throw httpError(400, "invalid_session_id", "session id is not valid URI encoding");
  }
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) {
    throw httpError(400, "invalid_session_id", "session id must match /^[A-Za-z0-9_.:-]{1,128}$/");
  }
  return id;
}

// Relative file path under a recording session dir, e.g. "samples.jsonl" or
// "positions/ev000_pre_frame42.json". Rejects absolute paths, empty/./.. segments,
// and anything outside the plain filename charset — this is the traversal gate.
function decodeRecordingRelPath(rawPath) {
  let path;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    throw httpError(400, "invalid_path", "path is not valid URI encoding");
  }
  if (!/^[A-Za-z0-9_.\/-]{1,256}$/.test(path)) {
    throw httpError(400, "invalid_path", "path must match /^[A-Za-z0-9_.\\/-]{1,256}$/");
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw httpError(400, "invalid_path", "path must not contain empty, '.', or '..' segments");
  }
  return segments.join("/");
}

function splitPath(pathname) {
  return pathname.split("/").filter(Boolean);
}

async function readRequestBodyBuffer(req, limitBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) {
      throw httpError(413, "body_too_large", `request body exceeds ${limitBytes} bytes`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readRequestBody(req, limitBytes = MAX_BODY_BYTES) {
  return (await readRequestBodyBuffer(req, limitBytes)).toString("utf8");
}

function parseJsonBody(text) {
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw httpError(400, "invalid_json", "request body must be a JSON object");
    }
    return value;
  } catch (error) {
    if (error?.status) throw error;
    throw httpError(400, "invalid_json", error?.message || "invalid JSON");
  }
}

function snapshotPath(stateDir, id) {
  return join(stateDir, `${id}.json`);
}

async function writeSnapshot(stateDir, snapshot) {
  await mkdir(stateDir, { recursive: true });
  const finalPath = snapshotPath(stateDir, snapshot.id);
  // Several browser snapshot pushes can overlap (regular state, canvas and
  // full-page capture). A millisecond timestamp is not unique enough here:
  // same-ms writers renamed the same temp file and the losers returned 500
  // ENOENT. Give every atomic write its own path.
  const tmpPath = `${finalPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    await rename(tmpPath, finalPath);
  } catch (error) {
    try {
      await unlink(tmpPath);
    } catch (cleanupError) {
      if (cleanupError?.code !== "ENOENT") error.cleanupError = cleanupError;
    }
    throw error;
  }
}

async function removeSnapshotFile(stateDir, id) {
  try {
    await unlink(snapshotPath(stateDir, id));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

// ⑬ session recorder: write (or append) one file under runsDir/<session>/<relPath>.
// relPath is pre-validated by decodeRecordingRelPath (no absolute paths, no ../).
// The realpath-prefix check is a second, independent gate against traversal —
// decodeRecordingRelPath should already reject anything that could escape, but a
// filesystem write is exactly the kind of operation worth defending in depth.
async function writeRecordingFile(runsDir, sessionId, relPath, buffer, { append = false } = {}) {
  const sessionDir = resolve(runsDir, sessionId);
  const target = resolve(sessionDir, relPath);
  if (target !== sessionDir && !target.startsWith(sessionDir + "/")) {
    throw httpError(400, "invalid_path", "path escapes the recording session directory");
  }
  await mkdir(dirname(target), { recursive: true });
  if (append) await appendFile(target, buffer);
  else await writeFile(target, buffer);
  return target;
}

function decodePngDataUrl(value, fieldName) {
  if (typeof value !== "string" || value.length === 0) {
    throw httpError(404, `${fieldName}_not_found`, `${fieldName} is not present on this snapshot`);
  }
  const comma = value.indexOf(",");
  if (comma === -1) throw httpError(422, "invalid_png_data_url", `${fieldName} is not a data URL`);

  const meta = value.slice(0, comma).toLowerCase();
  if (!meta.startsWith("data:image/png") || !meta.includes(";base64")) {
    throw httpError(422, "invalid_png_data_url", `${fieldName} must be a PNG base64 data URL`);
  }

  const base64 = value.slice(comma + 1).replace(/\s/g, "");
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length < PNG_SIGNATURE.length || !buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw httpError(422, "invalid_png_data_url", `${fieldName} did not decode to PNG bytes`);
  }
  return buffer;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Canvas toDataURL() emits 8-bit, non-interlaced PNGs. Decode that common path
// with Node built-ins so a single-colour/blank frame can never pass silently.
// Unsupported PNG variants remain readable, but are reported as analysis=unknown.
export function inspectPngUniformity(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { uniform: null, supported: false, reason: "invalid-png" };
  }
  let offset = 8;
  let ihdr = null;
  const idat = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > buffer.length) return { uniform: null, supported: false, reason: "truncated-png" };
    if (type === "IHDR") ihdr = buffer.subarray(start, end);
    if (type === "IDAT") idat.push(buffer.subarray(start, end));
    offset = end + 4;
    if (type === "IEND") break;
  }
  if (!ihdr || ihdr.length !== 13 || !idat.length) return { uniform: null, supported: false, reason: "missing-png-chunks" };
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  const interlace = ihdr[12];
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!width || !height || bitDepth !== 8 || !channels || interlace !== 0) {
    return { uniform: null, supported: false, reason: "unsupported-png-layout", width, height, bitDepth, colorType, interlace };
  }
  let inflated;
  try {
    inflated = inflateSync(Buffer.concat(idat));
  } catch {
    return { uniform: null, supported: false, reason: "invalid-png-deflate", width, height };
  }
  const stride = width * channels;
  if (inflated.length !== height * (stride + 1)) {
    return { uniform: null, supported: false, reason: "unexpected-png-size", width, height };
  }
  const previous = Buffer.alloc(stride);
  const current = Buffer.alloc(stride);
  let firstPixel = null;
  let uniform = true;
  let sourceOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[sourceOffset++];
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[sourceOffset++];
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      if (filter === 0) current[x] = raw;
      else if (filter === 1) current[x] = (raw + left) & 0xff;
      else if (filter === 2) current[x] = (raw + up) & 0xff;
      else if (filter === 3) current[x] = (raw + Math.floor((left + up) / 2)) & 0xff;
      else if (filter === 4) current[x] = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      else return { uniform: null, supported: false, reason: "unsupported-png-filter", width, height, filter };
    }
    for (let x = 0; x < stride; x += channels) {
      const pixel = current.subarray(x, x + channels);
      if (!firstPixel) firstPixel = Buffer.from(pixel);
      else if (!pixel.equals(firstPixel)) uniform = false;
    }
    current.copy(previous);
  }
  return { uniform, supported: true, width, height, colorType, channels };
}

function imageKey(fieldName) {
  return fieldName === "canvasPNG" ? "canvas" : fieldName === "cpPNG" ? "cp" : "page";
}

function imageDescriptor(snapshot, fieldName, now = Date.now()) {
  const metadata = snapshot?.imageMeta?.[fieldName] || {};
  const visibility = metadata.visibility ?? snapshot?.visibility ?? null;
  const hidden = visibility === "hidden";
  const snapshotStale = now - Number(snapshot?.lastSeen || 0) > STALE_AFTER_MS;
  const forcedRender = metadata.forcedRender === true;
  const staleReasons = [];
  if (snapshotStale) staleReasons.push("snapshot-timeout");
  if (hidden && !forcedRender) staleReasons.push("hidden-source");
  return {
    available: hasProvidedCanvasField(snapshot?.[fieldName]),
    visibility,
    hidden,
    stale: staleReasons.length > 0,
    staleReasons,
    forcedRender,
    captureTs: metadata.ts ?? snapshot?.ts ?? null,
    receivedAt: metadata.receivedAt ?? snapshot?.lastSeen ?? null,
    revision: Number(metadata.revision || 0),
  };
}

function imageDescriptors(snapshot, now = Date.now()) {
  return Object.fromEntries(["canvasPNG", "cpPNG", "fullPagePNG"].map((fieldName) => [
    imageKey(fieldName),
    imageDescriptor(snapshot, fieldName, now),
  ]));
}

function registryEntry(snapshot, now = Date.now()) {
  const lastSeen = Number(snapshot.lastSeen || 0);
  const hidden = snapshot.visibility === "hidden";
  return {
    id: snapshot.id,
    model: snapshot.model ?? null,
    url: snapshot.url ?? null,
    visibility: snapshot.visibility ?? null,
    frame: snapshot.frame ?? null,
    ts: snapshot.ts ?? null,
    lastSeen,
    hidden,
    stale: now - lastSeen > STALE_AFTER_MS,
    images: imageDescriptors(snapshot, now),
    // ㉓ (Shuto直接要望): a human clicking the tab-id chip POSTs here so an AI
    // watching GET /tabs can tell WHICH tab a human is pointing at right now —
    // "most recent pingedAt" across several concurrently-open tabs is the pointer.
    pingedAt: snapshot.pingedAt ?? null,
  };
}

function hasProvidedCanvasField(value) {
  return value !== undefined && value !== null && value !== "";
}

function mergeSnapshot(id, previous, payload, now = Date.now()) {
  const snapshot = {
    ...(previous || {}),
    ...payload,
    id,
    lastSeen: now,
  };

  const imageMeta = { ...(previous?.imageMeta || {}) };

  for (const fieldName of ["canvasPNG", "cpPNG", "fullPagePNG"]) {
    if (hasProvidedCanvasField(payload[fieldName])) {
      snapshot[fieldName] = payload[fieldName];
      const previousRevision = Number(previous?.imageMeta?.[fieldName]?.revision || 0);
      imageMeta[fieldName] = {
        revision: previousRevision + 1,
        ts: Number.isFinite(Number(payload.ts)) ? Number(payload.ts) : now,
        receivedAt: now,
        visibility: payload.visibility ?? snapshot.visibility ?? null,
        forcedRender: false,
      };
    } else if (previous && hasProvidedCanvasField(previous[fieldName])) {
      snapshot[fieldName] = previous[fieldName];
    } else {
      delete snapshot[fieldName];
    }
  }

  snapshot.imageMeta = imageMeta;

  return snapshot;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function quantile(sortedValues, fraction) {
  if (!sortedValues.length) return null;
  if (sortedValues.length === 1) return sortedValues[0];
  const index = Math.max(0, Math.min(1, fraction)) * (sortedValues.length - 1);
  const low = Math.floor(index);
  const high = Math.ceil(index);
  if (low === high) return sortedValues[low];
  const weight = index - low;
  return sortedValues[low] * (1 - weight) + sortedValues[high] * weight;
}

function hingeResidualRows(state) {
  const diagnostics = Array.isArray(state?.energyDiagnostics?.hinges)
    ? state.energyDiagnostics.hinges
      .map((row) => ({
        kind: row?.kind ?? null,
        edge: Array.isArray(row?.edge) ? row.edge.slice() : null,
        residualDeg: Math.abs(Number(row?.residualDeg ?? row?.residualAbsDeg)),
      }))
      .filter((row) => Number.isFinite(row.residualDeg))
    : [];
  if (diagnostics.length) return diagnostics;
  return (Array.isArray(state?.nodeHingeResidualDeg) ? state.nodeHingeResidualDeg : [])
    .map((value, node) => ({ node, residualDeg: Math.abs(Number(value)) }))
    .filter((row) => Number.isFinite(row.residualDeg));
}

function barStrainRows(state) {
  return (Array.isArray(state?.energyDiagnostics?.bars) ? state.energyDiagnostics.bars : [])
    .map((row) => {
      const length = Number(row?.length);
      const restLength = Number(row?.restLength);
      if (!Number.isFinite(length) || !(restLength > 1.0e-12)) return null;
      const signedStrainPct = (100 * (length - restLength)) / restLength;
      return {
        edge: Array.isArray(row?.edge) ? row.edge.slice() : null,
        strainPct: Math.abs(signedStrainPct),
        tensionPct: Math.max(0, signedStrainPct),
      };
    })
    .filter(Boolean);
}

function maxBarTensionPct(state) {
  const rows = barStrainRows(state);
  return rows.length ? Math.max(...rows.map((row) => row.tensionPct)) : null;
}

function residualQuantiles(state) {
  const values = hingeResidualRows(state)
    .map((row) => row.residualDeg)
    .sort((a, b) => a - b);
  const scalarMax = finiteOrNull(state?.maxHingeResidualDeg ?? state?.maxFaceStrain);
  if (!values.length && scalarMax !== null) values.push(Math.abs(scalarMax));
  return {
    p50: quantile(values, 0.50),
    p90: quantile(values, 0.90),
    max: values.length ? values[values.length - 1] : null,
  };
}

function weldGapValue(state) {
  return finiteOrNull(
    state?.weldGap
      ?? state?.weldGapPreview?.seamMaxGap
      ?? state?.softSpring?.maxGap,
  );
}

function basinValue(state) {
  return state?.basin
    ?? state?.snap?.basin
    ?? state?.lastSnapEvent?.basin
    ?? state?.lastSnapEvent?.toBasin
    ?? null;
}

function makeStaticResource(value) {
  if (value === undefined || value === null) return null;
  const body = `${JSON.stringify(value)}\n`;
  const digest = createHash("sha256").update(body).digest("base64url");
  return {
    body,
    bytes: Buffer.byteLength(body),
    etag: `"sha256-${digest}"`,
  };
}

function etagMatches(header, etag) {
  if (!header) return false;
  return String(header).split(",").map((value) => value.trim()).some((value) => value === "*" || value === etag);
}

function waitSettleTimeoutMs(rawValue) {
  if (rawValue === null || rawValue === "") return WAIT_SETTLE_TIMEOUT_MS;
  const seconds = Number(rawValue);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw httpError(400, "invalid_timeout", "timeout must be a non-negative number of seconds");
  }
  return Math.min(WAIT_SETTLE_MAX_TIMEOUT_MS, seconds * 1000);
}

function commandWaitTimeoutMs(rawValue) {
  if (rawValue === "") return COMMAND_WAIT_DEFAULT_MS;
  const seconds = Number(rawValue);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw httpError(400, "invalid_wait", "command wait must be a positive number of seconds");
  }
  return Math.min(COMMAND_WAIT_MAX_MS, seconds * 1000);
}

function freshImageTimeoutMs(rawValue) {
  if (rawValue === null || rawValue === "") return FRESH_IMAGE_TIMEOUT_MS;
  const seconds = Number(rawValue);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw httpError(400, "invalid_timeout", "fresh image timeout must be a positive number of seconds");
  }
  return Math.min(FRESH_IMAGE_MAX_TIMEOUT_MS, seconds * 1000);
}

function pngObservationHeaders(snapshot, fieldName, analysis, { fresh = false } = {}) {
  const descriptor = imageDescriptor(snapshot, fieldName);
  const warnings = descriptor.staleReasons.slice();
  if (analysis.uniform === true) warnings.push("uniform-image");
  if (analysis.uniform === null) warnings.push("pixel-analysis-unavailable");
  return {
    "X-Twin-Fresh": fresh ? "1" : "0",
    "X-Twin-Visibility": descriptor.visibility || "unknown",
    "X-Twin-Snapshot-Hidden": descriptor.hidden ? "1" : "0",
    "X-Twin-Snapshot-Stale": registryEntry(snapshot).stale ? "1" : "0",
    "X-Twin-Image-Stale": descriptor.stale ? "1" : "0",
    "X-Twin-Pixel-Uniform": analysis.uniform === null ? "unknown" : analysis.uniform ? "1" : "0",
    "X-Twin-Pixel-Warning": warnings.length ? warnings.join(",") : "none",
    "X-Twin-Capture-Ts": String(descriptor.captureTs ?? "unknown"),
  };
}

function isSettled(snapshot) {
  return snapshot?.state?.converged === true && snapshot?.state?.pending === false;
}

function makeCommandId() {
  commandSerial = (commandSerial + 1) % Number.MAX_SAFE_INTEGER;
  return `cmd-${Date.now().toString(36)}-${commandSerial.toString(36)}`;
}

function commandResultPayload(record) {
  const payload = {
    cmdId: record.cmdId,
    status: record.status,
    createdTs: record.createdTs,
    updatedTs: record.updatedTs,
    dispatchedTs: record.dispatchedTs ?? null,
    phase: record.phase ?? null,
    expiresTs: record.expiresTs ?? null,
  };
  if (record.status === "done") payload.result = record.result;
  if (record.status === "error") payload.error = record.error || "command_error";
  return payload;
}

function validateCommandPayload(payload) {
  const method = payload.method;
  if (typeof method !== "string" || method.trim() === "") {
    throw httpError(400, "invalid_command", "command method must be a non-empty string");
  }
  const args = payload.args === undefined ? [] : payload.args;
  if (!Array.isArray(args)) {
    throw httpError(400, "invalid_command", "command args must be an array when provided");
  }
  return { method, args };
}

export function createTwinServer({
  stateDir = TWIN_STATE_DIR,
  runsDir = RUNS_DIR,
  maxQueuedCommands = MAX_COMMAND_QUEUE,
  commandTtlMs = COMMAND_TTL_MS,
  commandExecutionTtlMs = COMMAND_EXECUTION_TTL_MS,
  commandResultPruneMs = COMMAND_RESULT_PRUNE_MS,
  summaryHistoryLimit = SUMMARY_HISTORY_LIMIT,
  documentStoreEnabled = process.env.ORIGAMI_STORE_MODE === "1",
  documentStoreDir = process.env.ORIGAMI_STORE_DIR,
  documentHost = null,
  ledgerStoreDir = documentStoreDir,
  ledgerStore = null,
  ledgerEvaluator = null,
  ledgerEvaluationConcurrency = 2,
} = {}) {
  const snapshots = new Map();
  const commandQueues = new Map();
  const commandResults = new Map();
  const summaryHistories = new Map();
  const staticResources = new Map();
  const settleWaiters = new Map();
  const commandWaiters = new Map();
  let storeHost = documentHost;
  let ownsStoreHost = false;
  let modelLedger = ledgerStore;
  let ownsLedgerStore = false;
  let ledgerOpenPromise = null;
  const ledgerEvaluationPool = ledgerEvaluator
    ? null
    : createLedgerEvaluationPool({ concurrency: ledgerEvaluationConcurrency });

  function staticResourcesFor(id) {
    return staticResources.get(id) || { pattern: null, playgroundModel: null };
  }

  function updateStaticResources(id, snapshot) {
    const state = snapshot?.state || {};
    const resources = {
      pattern: makeStaticResource(state.pattern),
      playgroundModel: makeStaticResource(state.playgroundModel),
    };
    staticResources.set(id, resources);
    return resources;
  }

  function recordSummarySample(id, snapshot) {
    const state = snapshot?.state;
    if (!state || typeof state !== "object") return;
    const history = summaryHistories.get(id) || [];
    history.push({
      ts: finiteOrNull(snapshot.ts ?? snapshot.lastSeen),
      energy: finiteOrNull(state.energy),
      residualDeg: finiteOrNull(state.maxHingeResidualDeg ?? state.maxFaceStrain),
      tensionPct: maxBarTensionPct(state),
    });
    const limit = Math.max(1, Math.trunc(Number(summaryHistoryLimit) || SUMMARY_HISTORY_LIMIT));
    if (history.length > limit) history.splice(0, history.length - limit);
    summaryHistories.set(id, history);
  }

  function staticDescriptor(id, fieldName, resource) {
    if (!resource) return null;
    return {
      href: `/tab/${encodeURIComponent(id)}/${fieldName}`,
      etag: resource.etag,
      bytes: resource.bytes,
    };
  }

  function summaryFor(id, { verbose = false } = {}) {
    const snapshot = snapshots.get(id);
    if (!snapshot) return null;
    const state = snapshot.state || {};
    const resources = staticResourcesFor(id);
    const maxFaceStrain = finiteOrNull(state.maxFaceStrain ?? state.maxHingeResidualDeg);
    const maxHingeResidualDeg = finiteOrNull(state.maxHingeResidualDeg ?? state.maxFaceStrain);
    const preview = state.weldGapPreview || {};
    const summary = {
      schema: "origami-twin-summary-v1",
      id,
      model: snapshot.model ?? null,
      ts: finiteOrNull(snapshot.ts),
      lastSeen: finiteOrNull(snapshot.lastSeen),
      stale: registryEntry(snapshot).stale,
      params: state.params && typeof state.params === "object" ? state.params : {},
      energy: finiteOrNull(state.energy),
      maxFaceStrain,
      maxHingeResidualDeg,
      maxBarStrainPct: finiteOrNull(state.maxBarStrainPct),
      maxBarTensionPct: maxBarTensionPct(state),
      residualQuantilesDeg: residualQuantiles(state),
      weldGap: weldGapValue(state),
      weldGapLimit: finiteOrNull(preview.limit),
      weldable: typeof preview.weldable === "boolean" ? preview.weldable : null,
      branchId: state.branchId ?? null,
      basin: basinValue(state),
      converged: state.converged === null || state.converged === undefined ? null : state.converged === true,
      pending: state.pending === null || state.pending === undefined ? null : state.pending === true,
      units: {
        maxFaceStrain: "deg — legacy name for max hinge residual; NOT deformation",
        maxHingeResidualDeg: "deg",
        maxBarStrainPct: "% absolute axial bar strain",
        maxBarTensionPct: "% tensile axial bar strain (compression excluded)",
        weldGap: "model length unit",
      },
      history: {
        capacity: Math.max(1, Math.trunc(Number(summaryHistoryLimit) || SUMMARY_HISTORY_LIMIT)),
        samples: (summaryHistories.get(id) || []).map((sample) => ({ ...sample })),
      },
      static: {
        pattern: staticDescriptor(id, "pattern", resources.pattern),
        playgroundModel: staticDescriptor(id, "playgroundModel", resources.playgroundModel),
      },
    };
    if (verbose) {
      summary.perEdge = {
        hingeResiduals: hingeResidualRows(state),
        barStrains: barStrainRows(state),
      };
    }
    return summary;
  }

  function compactFor(id) {
    const snapshot = snapshots.get(id);
    if (!snapshot) return null;
    const state = snapshot.state || {};
    const params = state.params && typeof state.params === "object" ? state.params : {};
    const snap = state.snap && typeof state.snap === "object" ? state.snap : {};
    const lastSnapEvent = state.lastSnapEvent && typeof state.lastSnapEvent === "object" ? state.lastSnapEvent : null;
    const drive = state.selectionDrive && typeof state.selectionDrive === "object" ? state.selectionDrive : {};
    const driveNodes = Array.isArray(drive.nodes) ? drive.nodes : [];
    const selectedNodes = Array.isArray(state.selectedNodes)
      ? state.selectedNodes
      : Array.isArray(state?.ui?.selectedNodes) ? state.ui.selectedNodes : [];
    const maxNodeIds = 128;
    const compactParams = {};
    for (const key of [
      "foldProgress", "foldPercent", "restDepth", "axialStiffness", "creaseStiffness",
      "facetStiffness", "foldAngleScale", "stiffnessSource", "stiffnessMismatch",
    ]) {
      if (params[key] !== undefined) compactParams[key] = params[key];
    }
    return {
      schema: "origami-twin-compact-v1",
      id,
      model: snapshot.model ?? null,
      ts: finiteOrNull(snapshot.ts),
      lastSeen: finiteOrNull(snapshot.lastSeen),
      stale: registryEntry(snapshot).stale,
      params: compactParams,
      energy: finiteOrNull(state.energy),
      topHeight: finiteOrNull(snap.topHeight ?? state.topHeight),
      branchId: state.branchId ?? null,
      basin: basinValue(state),
      pending: state.pending == null ? null : state.pending === true,
      converged: state.converged == null ? null : state.converged === true,
      settled: state.settled == null ? null : state.settled === true,
      idle: {
        stepPosts: finiteOrNull(state?.idle?.stepPosts),
        lastGradient: finiteOrNull(state?.idle?.lastGradient),
        stalled: state?.idle?.stalled == null ? null : state.idle.stalled === true,
        stallReason: state?.idle?.stallReason ?? null,
      },
      hold: {
        snapActive: Boolean(state.snapActive ?? state?.idle?.snapActive),
        nodeHold: Boolean(state.nodeHold ?? state?.idle?.nodeHold ?? drive.active),
        released: !(state.snapActive ?? state?.idle?.snapActive) && !(state.nodeHold ?? state?.idle?.nodeHold ?? drive.active),
      },
      snap: {
        basin: snap.basin ?? null,
        reason: snap.reason ?? null,
        energy: finiteOrNull(snap.energy),
        topHeight: finiteOrNull(snap.topHeight),
        eventCount: finiteOrNull(state.snapEventCount),
        lastEvent: lastSnapEvent ? {
          snapId: lastSnapEvent.snapId ?? null,
          phase: lastSnapEvent.phase ?? null,
          basin: lastSnapEvent.basin ?? lastSnapEvent.toBasin ?? null,
          wellChange: lastSnapEvent.wellChange === true,
          energy: finiteOrNull(lastSnapEvent.energy),
          topHeight: finiteOrNull(lastSnapEvent.topHeight),
          receivedAt: lastSnapEvent.receivedAt ?? null,
          flippedCreaseCount: Array.isArray(lastSnapEvent.flippedCreases) ? lastSnapEvent.flippedCreases.length : null,
        } : null,
      },
      drive: {
        active: drive.active === true,
        phase: drive.phase ?? null,
        pending: drive.pending === true,
        nodes: driveNodes.slice(0, maxNodeIds),
        nodeCount: driveNodes.length,
        nodesTruncated: driveNodes.length > maxNodeIds,
        usedDirection: Array.isArray(drive.usedDirection) ? drive.usedDirection.slice(0, 3) : null,
        distance: finiteOrNull(drive.distance),
        delta: finiteOrNull(drive.delta),
        target: finiteOrNull(drive.target),
        iterations: finiteOrNull(drive.iterations),
        startedAt: drive.startedAt ?? null,
        releasedAt: drive.releasedAt ?? null,
      },
      selection: {
        nodes: selectedNodes.slice(0, maxNodeIds),
        nodeCount: selectedNodes.length,
        nodesTruncated: selectedNodes.length > maxNodeIds,
      },
      strain: {
        maxBarStrainPct: finiteOrNull(state.maxBarStrainPct),
        maxBarTensionPct: maxBarTensionPct(state),
        maxHingeResidualDeg: finiteOrNull(state.maxHingeResidualDeg ?? state.maxFaceStrain),
      },
      weldGap: weldGapValue(state),
    };
  }

  function projectionFor(id, { view = "summary", verbose = false } = {}) {
    return view === "compact" ? compactFor(id) : summaryFor(id, { verbose });
  }

  function removeSettleWaiter(id, waiter) {
    const waiters = settleWaiters.get(id);
    if (!waiters) return;
    waiters.delete(waiter);
    if (!waiters.size) settleWaiters.delete(id);
  }

  function beginWaitSettle(id, req, res, timeoutMs, { view = "summary", verbose = false } = {}) {
    const waiters = settleWaiters.get(id) || new Set();
    settleWaiters.set(id, waiters);
    let finished = false;
    let timer = null;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      removeSettleWaiter(id, finish);
      if (res.destroyed || res.writableEnded) return;
      const summary = projectionFor(id, { view, verbose });
      if (!summary) sendJson(res, 404, { error: "tab_not_found", id });
      else sendJson(res, 200, summary, { "X-Twin-Wait-Result": result });
    };
    waiters.add(finish);
    timer = setTimeout(() => finish("timeout"), timeoutMs);
    res.once("close", () => {
      if (!res.writableEnded) {
        finished = true;
        if (timer) clearTimeout(timer);
        removeSettleWaiter(id, finish);
      }
    });
  }

  function notifySettleWaiters(id, snapshot) {
    if (!tabIsSettled(id, snapshot)) return;
    for (const finish of Array.from(settleWaiters.get(id) || [])) finish("settled");
  }

  function tabIsSettled(id, snapshot = snapshots.get(id)) {
    const queued = commandQueues.get(id);
    if (queued?.length) return false;
    const results = commandResults.get(id);
    if (results && Array.from(results.values()).some((record) => record.status === "pending")) return false;
    const latestCommandDispatch = results
      ? Math.max(0, ...Array.from(results.values(), (record) => Number(record.dispatchedTs || record.createdTs || 0)))
      : 0;
    // Freshness starts when the browser TAKES the command, not when it later
    // POSTs command_result. Async workflows publish their final settled state
    // immediately before command_result; comparing against updatedTs falsely
    // required one extra heartbeat (especially visible after release()).
    if (latestCommandDispatch > Number(snapshot?.lastSeen || 0)) return false;
    return isSettled(snapshot);
  }

  function resultMapFor(id) {
    let results = commandResults.get(id);
    if (!results) {
      results = new Map();
      commandResults.set(id, results);
    }
    return results;
  }

  function queueFor(id) {
    let queue = commandQueues.get(id);
    if (!queue) {
      queue = [];
      commandQueues.set(id, queue);
    }
    return queue;
  }

  function removeCommandWaiter(id, waiter) {
    const waiters = commandWaiters.get(id);
    if (!waiters) return;
    waiters.delete(waiter);
    if (!waiters.size) commandWaiters.delete(id);
  }

  function beginCommandWait(id, req, res, timeoutMs) {
    const waiters = commandWaiters.get(id) || new Set();
    commandWaiters.set(id, waiters);
    let finished = false;
    let timer = null;
    const finish = (result, status = 200, extra = {}) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      removeCommandWaiter(id, finish);
      if (res.destroyed || res.writableEnded) return;
      const payload = status === 200 ? takePendingCommands(id) : { commands: [], discarded: [], ...extra };
      sendJson(res, status, payload, {
        "X-Twin-Command-Mode": "longpoll",
        "X-Twin-Wait-Result": result,
      });
    };
    waiters.add(finish);
    timer = setTimeout(() => finish("timeout"), timeoutMs);
    timer.unref?.();
    const abandon = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      removeCommandWaiter(id, finish);
    };
    req.once("aborted", abandon);
    res.once("close", () => {
      if (!res.writableEnded) abandon();
    });
  }

  function notifyCommandWaiter(id) {
    const waiter = commandWaiters.get(id)?.values().next().value;
    if (waiter) waiter("command");
  }

  function cancelCommandWaiters(id, result, status = 503) {
    const ids = id == null ? Array.from(commandWaiters.keys()) : [id];
    for (const waiterId of ids) {
      for (const finish of Array.from(commandWaiters.get(waiterId) || [])) {
        finish(result, status, { error: result, id: waiterId });
      }
    }
  }

  function finalizeCommand(id, cmdId, status, patch = {}, now = Date.now()) {
    const results = resultMapFor(id);
    const current = results.get(cmdId) || { cmdId, status: "pending", createdTs: now };
    const next = {
      ...current,
      ...patch,
      cmdId,
      status,
      updatedTs: now,
    };
    results.set(cmdId, next);
    return next;
  }

  function discardCommand(id, command, reason, now = Date.now()) {
    const record = finalizeCommand(
      id,
      command.cmdId,
      "error",
      { error: reason, createdTs: command.createdTs },
      now,
    );
    return { cmdId: command.cmdId, reason, status: record.status };
  }

  function pruneCommandState(now = Date.now()) {
    const discarded = [];
    for (const [id, queue] of commandQueues) {
      const kept = [];
      for (const command of queue) {
        if (now > Number(command.expiresTs || 0)) {
          discarded.push(discardCommand(id, command, "command_expired", now));
        } else {
          kept.push(command);
        }
      }
      if (kept.length) commandQueues.set(id, kept);
      else commandQueues.delete(id);
    }
    for (const [id, results] of commandResults) {
      for (const [cmdId, record] of results) {
        if (record.status === "pending" && now > Number(record.expiresTs || 0)) {
          finalizeCommand(id, cmdId, "error", { error: "command_expired", phase: record.phase }, now);
          continue;
        }
        if (
          record.status !== "pending"
          && now - Number(record.updatedTs || record.createdTs || 0) > commandResultPruneMs
        ) {
          results.delete(cmdId);
        }
      }
      if (!results.size) commandResults.delete(id);
    }
    return discarded;
  }

  function enqueueCommand(id, payload, now = Date.now()) {
    const { method, args } = validateCommandPayload(payload);
    const discarded = pruneCommandState(now);
    const queue = queueFor(id);
    while (queue.length >= maxQueuedCommands) {
      discarded.push(discardCommand(id, queue.shift(), "queue_limit_exceeded", now));
    }
    const command = {
      cmdId: makeCommandId(),
      method,
      args,
      createdTs: now,
      expiresTs: now + commandTtlMs,
    };
    queue.push(command);
    finalizeCommand(id, command.cmdId, "pending", {
      createdTs: command.createdTs,
      expiresTs: command.expiresTs,
      phase: "queued",
    }, now);
    notifyCommandWaiter(id);
    return { command, queueLength: queue.length, discarded };
  }

  function takePendingCommands(id, now = Date.now()) {
    const discarded = pruneCommandState(now);
    const queue = commandQueues.get(id) || [];
    commandQueues.delete(id);
    const commands = queue.filter((command) => now <= Number(command.expiresTs || 0));
    const results = commandResults.get(id);
    for (const command of commands) {
      const record = results?.get(command.cmdId);
      if (record?.status === "pending") {
        results.set(command.cmdId, {
          ...record,
          dispatchedTs: now,
          updatedTs: now,
          expiresTs: now + commandExecutionTtlMs,
          phase: "dispatched",
        });
      }
    }
    return {
      commands,
      discarded,
    };
  }

  function getCommandRecord(id, cmdId, now = Date.now()) {
    pruneCommandState(now);
    const record = commandResults.get(id)?.get(cmdId);
    if (!record) return null;
    return record;
  }

  function removeQueuedCommand(id, cmdId) {
    const queue = commandQueues.get(id);
    if (!queue) return;
    const kept = queue.filter((command) => command.cmdId !== cmdId);
    if (kept.length) commandQueues.set(id, kept);
    else commandQueues.delete(id);
  }

  async function waitForFreshImage(id, fieldName, timeoutMs) {
    const initial = snapshots.get(id);
    if (!initial) throw httpError(404, "tab_not_found", `tab ${id} is not registered`);
    const baselineRevision = Number(initial.imageMeta?.[fieldName]?.revision || 0);
    const { command } = enqueueCommand(id, { method: "testRenderPNG", args: [] });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const record = getCommandRecord(id, command.cmdId);
      if (record?.status === "error") {
        throw httpError(502, "fresh_render_command_failed", String(record.error || "testRenderPNG failed"));
      }
      const snapshot = snapshots.get(id);
      const revision = Number(snapshot?.imageMeta?.[fieldName]?.revision || 0);
      const receivedAt = Number(snapshot?.imageMeta?.[fieldName]?.receivedAt || 0);
      const commandFinishedAt = Number(record?.updatedTs || 0);
      if (
        record?.status === "done"
        && snapshot
        && revision > baselineRevision
        && receivedAt >= commandFinishedAt
        && hasProvidedCanvasField(snapshot[fieldName])
      ) {
        const buffer = decodePngDataUrl(snapshot[fieldName], fieldName);
        const analysis = inspectPngUniformity(buffer);
        if (analysis.uniform === true) {
          throw httpError(422, "fresh_image_uniform", `${imageKey(fieldName)} remained a single-colour image after testRenderPNG`);
        }
        snapshot.imageMeta[fieldName] = {
          ...snapshot.imageMeta[fieldName],
          forcedRender: true,
          forcedCommandId: command.cmdId,
          forcedAt: Date.now(),
        };
        await writeSnapshot(stateDir, snapshot);
        return { snapshot, buffer, analysis, command };
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    }
    removeQueuedCommand(id, command.cmdId);
    const record = getCommandRecord(id, command.cmdId);
    if (record?.status === "pending") {
      finalizeCommand(id, command.cmdId, "error", { error: "fresh_image_timeout" }, Date.now());
    }
    throw httpError(504, "fresh_image_timeout", `${imageKey(fieldName)} did not receive a new pixel push within ${timeoutMs}ms`);
  }

  async function pruneOldSnapshots(now = Date.now()) {
    const removals = [];
    for (const [id, snapshot] of snapshots) {
      if (now - Number(snapshot.lastSeen || 0) > PRUNE_AFTER_MS) {
        cancelCommandWaiters(id, "tab_pruned", 410);
        snapshots.delete(id);
        commandQueues.delete(id);
        commandResults.delete(id);
        summaryHistories.delete(id);
        staticResources.delete(id);
        removals.push(removeSnapshotFile(stateDir, id));
      }
    }
    await Promise.all(removals);
  }

  async function loadSnapshots() {
    await mkdir(stateDir, { recursive: true });
    const files = await readdir(stateDir);
    const now = Date.now();
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const text = await readFile(join(stateDir, file), "utf8");
        const snapshot = JSON.parse(text);
        if (!snapshot || typeof snapshot !== "object") continue;
        decodeTabId(encodeURIComponent(String(snapshot.id || "")));
        snapshot.lastSeen = Number(snapshot.lastSeen || 0);
        if (now - snapshot.lastSeen > PRUNE_AFTER_MS) {
          await removeSnapshotFile(stateDir, snapshot.id);
          continue;
        }
        snapshots.set(snapshot.id, snapshot);
        updateStaticResources(snapshot.id, snapshot);
        recordSummarySample(snapshot.id, snapshot);
      } catch (error) {
        console.warn(`Skipping bad twin snapshot ${file}: ${error?.message || error}`);
      }
    }
    if (documentStoreEnabled && !storeHost) {
      storeHost = await openDocumentHost({ storeDir: documentStoreDir });
      ownsStoreHost = true;
    }
  }

  async function closeDocumentHost() {
    if (ownsStoreHost && storeHost) await storeHost.close();
    storeHost = null;
    ownsStoreHost = false;
  }

  async function ensureLedgerStore() {
    if (modelLedger) return modelLedger;
    if (!ledgerOpenPromise) {
      ledgerOpenPromise = openLedgerStore({
        storeDir: ledgerStoreDir,
        evaluator: ledgerEvaluator || ((input) => ledgerEvaluationPool.evaluate(input)),
      }).then((opened) => {
        modelLedger = opened;
        ownsLedgerStore = true;
        return opened;
      }).catch((error) => {
        ledgerOpenPromise = null;
        throw error;
      });
    }
    return ledgerOpenPromise;
  }

  async function closeLedgerStore() {
    ledgerEvaluationPool?.close();
    if (ownsLedgerStore && modelLedger) await modelLedger.close();
    modelLedger = null;
    ownsLedgerStore = false;
    ledgerOpenPromise = null;
  }

  async function handle(req, res) {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const parts = splitPath(url.pathname);

    try {
      if (req.method === "OPTIONS") {
        send(res, 204);
        return;
      }

      if (req.method === "GET" && parts.length === 1 && parts[0] === "health") {
        await pruneOldSnapshots();
        sendJson(res, 200, {
          status: "ok",
          tabs: snapshots.size,
          build: TWIN_SERVER_BUILD,
          features: documentStoreEnabled
            ? [...TWIN_FEATURES.filter((feature) => feature !== "documentStoreDormant"), "documentStore"]
            : TWIN_FEATURES,
          documentStore: documentStoreEnabled ? "enabled" : "dormant",
          port: TWIN_PORT,
          uptime: process.uptime(),
        });
        return;
      }

      if (req.method === "GET" && parts.length === 1 && parts[0] === "tabs") {
        const now = Date.now();
        await pruneOldSnapshots(now);
        sendJson(
          res,
          200,
          Array.from(snapshots.values())
            .map((snapshot) => registryEntry(snapshot, now))
            .sort((a, b) => String(a.id).localeCompare(String(b.id))),
        );
        return;
      }

      if (parts[0] === "ledger") {
        const ledger = await ensureLedgerStore();
        if (req.method === "GET" && parts.length === 1) {
          sendJson(res, 200, { entries: await ledger.list(), gcRoots: ledger.gcRoots() });
          return;
        }
        if (req.method === "POST" && parts.length === 2 && parts[1] === "entries") {
          const payload = parseJsonBody(await readRequestBody(req));
          const result = await ledger.addEntry(payload);
          sendJson(res, result.created ? 201 : 200, result);
          return;
        }
        if (parts.length >= 2) {
          const id = decodeCommandId(parts[1]);
          if (req.method === "GET" && parts.length === 2) {
            sendJson(res, 200, await ledger.get(id, { includePayload: true }));
            return;
          }
          if (req.method === "POST" && parts.length === 3 && parts[2] === "fork") {
            const payload = parseJsonBody(await readRequestBody(req));
            const result = await ledger.fork(id, payload);
            sendJson(res, result.created ? 201 : 200, result);
            return;
          }
          if (req.method === "POST" && parts.length === 3 && parts[2] === "remove") {
            parseJsonBody(await readRequestBody(req));
            sendJson(res, 200, await ledger.remove(id));
            return;
          }
          if (req.method === "POST" && parts.length === 3 && parts[2] === "evaluate") {
            const payload = parseJsonBody(await readRequestBody(req));
            sendJson(res, 200, await ledger.evaluate(id, payload));
            return;
          }
        }
        sendJson(res, 405, { error: "method_not_allowed" });
        return;
      }

      if (parts[0] === "documents") {
        if (!documentStoreEnabled || !storeHost) {
          sendJson(res, 404, { error: "document_store_disabled" });
          return;
        }

        if (req.method === "GET" && parts.length === 1) {
          sendJson(res, 200, { documents: await storeHost.listDocuments() });
          return;
        }

        if (req.method === "POST" && parts.length === 1) {
          const payload = parseJsonBody(await readRequestBody(req));
          const store = await storeHost.createDocument(payload);
          sendJson(res, 201, { ...store.getDocument(), heads: store.getHeads(), health: store.health });
          return;
        }

        if (parts.length >= 2) {
          const docId = decodeCommandId(parts[1]);
          if ((req.method === "PUT" || req.method === "PATCH") && parts.length === 2) {
            sendJson(res, 405, { error: "snapshot_write_forbidden", detail: "use POST /documents/:id/transactions" });
            return;
          }
          if (req.method === "GET" && parts.length === 2) {
            sendJson(res, 200, await storeHost.getDocument(docId));
            return;
          }
          if (req.method === "POST" && parts.length === 3 && parts[2] === "transactions") {
            const payload = parseJsonBody(await readRequestBody(req));
            const receipt = await storeHost.dispatch(docId, payload, {
              actor: { kind: "agent", id: "twin-http" },
              source: { surface: "twin", command: payload.commandId || null },
            });
            sendJson(res, 200, receipt);
            return;
          }
          if (req.method === "POST" && parts.length === 4 && parts[2] === "handoff" && parts[3] === "export") {
            const payload = parseJsonBody(await readRequestBody(req));
            const exported = await storeHost.exportHandoff(docId, { includeAuditReceipts: payload.includeAuditReceipts === true });
            sendJson(res, 200, { path: exported.path, bundle: exported.bundle });
            return;
          }
          if (req.method === "POST" && parts.length === 4 && parts[2] === "handoff" && parts[3] === "import") {
            const payload = parseJsonBody(await readRequestBody(req));
            if (payload.bundle?.docId !== docId) throw httpError(400, "invalid_handoff", "path docId and bundle docId differ");
            const store = await storeHost.importHandoff(payload.bundle);
            sendJson(res, 201, { ...store.getDocument(), heads: store.getHeads(), health: store.health });
            return;
          }
          if (req.method === "GET" && parts.length === 5 && parts[2] === "receipts") {
            const store = await storeHost.openDocument(docId);
            const receipt = await store.getReceipt(parts[3], parts[4]);
            if (!receipt) sendJson(res, 404, { error: "receipt_not_found" });
            else sendJson(res, 200, receipt);
            return;
          }
        }

        sendJson(res, 405, { error: "method_not_allowed" });
        return;
      }

      if (parts.length >= 2 && parts[0] === "tab") {
        const id = decodeTabId(parts[1]);

        if (req.method === "GET" && parts.length === 3 && parts[2] === "summary") {
          const summary = summaryFor(id, { verbose: url.searchParams.get("verbose") === "1" });
          if (!summary) sendJson(res, 404, { error: "tab_not_found", id });
          else sendJson(res, 200, summary);
          return;
        }

        if (req.method === "GET" && parts.length === 3 && parts[2] === "compact") {
          const compact = compactFor(id);
          if (!compact) sendJson(res, 404, { error: "tab_not_found", id });
          else sendJson(res, 200, compact);
          return;
        }

        if (req.method === "GET" && parts.length === 3 && parts[2] === "waitSettle") {
          const snapshot = snapshots.get(id);
          if (!snapshot) {
            sendJson(res, 404, { error: "tab_not_found", id });
            return;
          }
          const verbose = url.searchParams.get("verbose") === "1";
          const view = url.searchParams.get("view") || "summary";
          if (view !== "summary" && view !== "compact") {
            sendJson(res, 400, { error: "invalid_view", detail: "view must be summary or compact" });
            return;
          }
          const timeoutMs = waitSettleTimeoutMs(url.searchParams.get("timeout"));
          if (tabIsSettled(id, snapshot)) {
            sendJson(res, 200, projectionFor(id, { view, verbose }), { "X-Twin-Wait-Result": "settled" });
          } else {
            beginWaitSettle(id, req, res, timeoutMs, { view, verbose });
          }
          return;
        }

        if (
          req.method === "GET"
          && parts.length === 3
          && (parts[2] === "pattern" || parts[2] === "playgroundModel")
        ) {
          if (!snapshots.has(id)) {
            sendJson(res, 404, { error: "tab_not_found", id });
            return;
          }
          const resource = staticResourcesFor(id)[parts[2]];
          if (!resource) {
            sendJson(res, 404, { error: "static_field_not_found", id, field: parts[2] });
            return;
          }
          const headers = {
            ETag: resource.etag,
            "Cache-Control": "private, max-age=0, must-revalidate",
          };
          if (etagMatches(req.headers["if-none-match"], resource.etag)) {
            send(res, 304, "", headers);
          } else {
            send(res, 200, resource.body, {
              ...headers,
              "Content-Type": "application/json; charset=utf-8",
              "Content-Length": String(resource.bytes),
            });
          }
          return;
        }

        if (req.method === "POST" && parts.length === 3 && parts[2] === "command") {
          const payload = parseJsonBody(await readRequestBody(req));
          const { command, queueLength, discarded } = enqueueCommand(id, payload);
          sendJson(res, 200, {
            cmdId: command.cmdId,
            queued: true,
            status: "pending",
            queueLength,
            expiresTs: command.expiresTs,
            discarded,
          });
          return;
        }

        if (req.method === "GET" && parts.length === 4 && parts[2] === "commands" && parts[3] === "pending") {
          const { commands, discarded } = takePendingCommands(id);
          if (commands.length || discarded.length || !url.searchParams.has("wait")) {
            sendJson(res, 200, { commands, discarded }, {
              "X-Twin-Command-Mode": url.searchParams.has("wait") ? "longpoll" : "interval",
              "X-Twin-Wait-Result": commands.length ? "command" : "immediate",
            });
          } else {
            beginCommandWait(id, req, res, commandWaitTimeoutMs(url.searchParams.get("wait")));
          }
          return;
        }

        if (req.method === "POST" && parts.length === 3 && parts[2] === "command_result") {
          const payload = parseJsonBody(await readRequestBody(req));
          const cmdId = decodeCommandId(String(payload.cmdId || ""));
          const record = getCommandRecord(id, cmdId);
          if (!record) {
            sendJson(res, 404, { error: "command_not_found", cmdId });
            return;
          }
          if (record.status !== "pending") {
            sendJson(res, 409, { error: "command_already_final", ...commandResultPayload(record) });
            return;
          }
          const ok = payload.ok === true;
          const next = ok
            ? finalizeCommand(id, cmdId, "done", { result: payload.result }, Date.now())
            : finalizeCommand(id, cmdId, "error", { error: String(payload.error || "command_failed") }, Date.now());
          sendJson(res, 200, { ok: true, ...commandResultPayload(next) });
          notifySettleWaiters(id, snapshots.get(id));
          return;
        }

        if (req.method === "GET" && parts.length === 4 && parts[2] === "command") {
          const cmdId = decodeCommandId(parts[3]);
          const record = getCommandRecord(id, cmdId);
          if (!record) {
            sendJson(res, 404, { error: "command_not_found", cmdId });
            return;
          }
          sendJson(res, 200, commandResultPayload(record));
          return;
        }

        if (req.method === "POST" && parts.length === 2) {
          const payload = parseJsonBody(await readRequestBody(req));
          const snapshot = mergeSnapshot(id, snapshots.get(id), payload);
          await writeSnapshot(stateDir, snapshot);
          snapshots.set(id, snapshot);
          updateStaticResources(id, snapshot);
          recordSummarySample(id, snapshot);
          sendJson(res, 200, { ok: true, id, lastSeen: snapshot.lastSeen });
          notifySettleWaiters(id, snapshot);
          return;
        }

        // ㉓: human->AI "I'm pointing at this tab" signal. Only a tab that has
        // already pushed at least one snapshot can be pinged — pinging an unknown
        // id is a client bug (stale tabId, wrong twin URL), not a thing to paper
        // over by creating a snapshot-less tab entry.
        if (req.method === "POST" && parts.length === 3 && parts[2] === "ping") {
          const previous = snapshots.get(id);
          if (!previous) {
            sendJson(res, 404, { error: "tab_not_found", id });
            return;
          }
          const now = Date.now();
          const snapshot = { ...previous, pingedAt: now };
          await writeSnapshot(stateDir, snapshot);
          snapshots.set(id, snapshot);
          sendJson(res, 200, { ok: true, id, pingedAt: now });
          return;
        }

        if (req.method === "GET" && parts.length === 2) {
          const snapshot = snapshots.get(id);
          if (!snapshot) {
            sendJson(res, 404, { error: "tab_not_found", id });
            return;
          }
          const entry = registryEntry(snapshot);
          sendJson(res, 200, {
            ...snapshot,
            hidden: entry.hidden,
            stale: entry.stale,
            images: entry.images,
          });
          return;
        }

        if (req.method === "GET" && parts.length === 3 && (parts[2] === "canvas.png" || parts[2] === "cp.png" || parts[2] === "page.png")) {
          const snapshot = snapshots.get(id);
          if (!snapshot) {
            sendJson(res, 404, { error: "tab_not_found", id });
            return;
          }
          const fieldName = parts[2] === "canvas.png" ? "canvasPNG" : parts[2] === "cp.png" ? "cpPNG" : "fullPagePNG";
          if (url.searchParams.get("fresh") === "1") {
            const fresh = await waitForFreshImage(id, fieldName, freshImageTimeoutMs(url.searchParams.get("timeout")));
            sendPng(res, fresh.buffer, pngObservationHeaders(fresh.snapshot, fieldName, fresh.analysis, { fresh: true }));
            return;
          }
          const buffer = decodePngDataUrl(snapshot[fieldName], fieldName);
          const analysis = inspectPngUniformity(buffer);
          sendPng(res, buffer, pngObservationHeaders(snapshot, fieldName, analysis));
          return;
        }

        sendJson(res, 405, { error: "method_not_allowed" });
        return;
      }

      // ⑬ UI session recorder: playground.html uploads samples.jsonl/events.jsonl/
      // positions/*.json/canvas/*.png/session.webm here as they're produced, so a
      // browser crash mid-session loses only the last unflushed buffer, not everything.
      if (req.method === "POST" && parts.length === 3 && parts[0] === "recordings" && parts[2] === "file") {
        const sessionId = decodeSessionId(parts[1]);
        const rawPath = url.searchParams.get("path") || "";
        if (!rawPath) throw httpError(400, "missing_path", "?path=<relative file path> is required");
        const relPath = decodeRecordingRelPath(rawPath);
        const append = url.searchParams.get("append") === "1";
        const body = await readRequestBodyBuffer(req, MAX_RECORDING_BODY_BYTES);
        const written = await writeRecordingFile(runsDir, sessionId, relPath, body, { append });
        sendJson(res, 200, { ok: true, sessionId, path: relPath, bytes: body.length, append, file: written });
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      sendJson(res, error?.status || 500, {
        error: error?.error || error?.code || "internal_error",
        detail: error?.message || String(error),
        ...(error?.quarantine ? { quarantine: error.quarantine } : {}),
      });
    }
  }

  const server = createServer(handle);
  const nativeClose = server.close.bind(server);
  server.close = (...args) => {
    // `http.Server.close()` otherwise waits for a 25 s long-poll to finish,
    // retaining its timer and response. Resolve every waiter first so graceful
    // restarts are immediate; abrupt disconnects are cleaned by res.close above.
    cancelCommandWaiters(null, "server_closed", 503);
    return nativeClose(...args);
  };
  server.once("close", () => {
    cancelCommandWaiters(null, "server_closed", 503);
    closeDocumentHost().catch((error) => console.error(error));
    closeLedgerStore().catch((error) => console.error(error));
  });
  return {
    server,
    handle,
    loadSnapshots,
    pruneOldSnapshots,
    snapshots,
    commandQueues,
    commandResults,
    summaryHistories,
    staticResources,
    settleWaiters,
    commandWaiters,
    cancelCommandWaiters,
    runsDir,
    get documentHost() {
      return storeHost;
    },
    closeDocumentHost,
    get ledgerStore() {
      return modelLedger;
    },
    ensureLedgerStore,
    closeLedgerStore,
  };
}

export async function startTwinServer({
  host = TWIN_HOST,
  port = TWIN_PORT,
  stateDir = TWIN_STATE_DIR,
  runsDir = RUNS_DIR,
  documentStoreEnabled = process.env.ORIGAMI_STORE_MODE === "1",
  documentStoreDir = process.env.ORIGAMI_STORE_DIR,
} = {}) {
  const twin = createTwinServer({ stateDir, runsDir, documentStoreEnabled, documentStoreDir });
  await twin.loadSnapshots();
  const { server } = twin;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      const pruneTimer = setInterval(() => {
        twin.pruneOldSnapshots().catch((error) => console.error(error));
      }, 30_000);
      pruneTimer.unref();
      resolve({ ...twin, host, port, stateDir, runsDir });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { host, port, stateDir, runsDir: startedRunsDir } = await startTwinServer();
  console.log(`origami twin server listening on http://${host}:${port} -> ${stateDir} (recordings -> ${startedRunsDir})`);
}
