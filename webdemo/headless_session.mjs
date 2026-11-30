// headless_session.mjs — HEADLESS-0 (DESIGN_realtime_general_platform §6.0)
//
// Drives webdemo/solver.js *through the existing playground worker* from a plain
// Node process (worker_threads) — no Chrome, no DOM. The model is the file of
// record, the solver runs in Node, and Chrome is demoted to human view + visual
// gate. This means a Chrome disconnect never stalls an AI design loop.
//
// solver.js is import-only here: we never touch it. We wrap the already-proven
// worker message protocol (see test_playground_worker_live.mjs) and promote it
// to a first-class API with a *semantic address* surface (C1 / B-address seam):
// every external handle is a semantic id (v_*, e_*); canonical solver indices are
// read-advisory only and resolved exclusively from playgroundModel.nodes/edges.
//
// NOTE on coordinate spaces (S4, SilverNewton): `getState().address.*.position`
// is the *realized 3D* configuration (post-weld, post-solve) — it is the input to
// the PHYSICAL authenticity gate (②: energy / realized dihedral / rigidity), NOT the
// structural gate. The structural gate (Kawasaki/Maekawa/orientability) needs the
// flat 2D developable CP coords + edges_vertices + weld_pairs, a different space;
// consume it via C1's typedModel→design adapter, not from these positions.
//
// Owned by B-session (NobleMaxwell). Parity test: tests/test_ui_api_parity.mjs.

import { Worker } from "node:worker_threads";
import { readFile } from "node:fs/promises";
import { StoreError } from "./store/op_schema.mjs";
import { createEphemeralStoreClient } from "./store/store_client.mjs";
import { WORKER_MESSAGE_MIGRATION } from "./store/write_migration_manifest.mjs";
import { buildModelLibrary, findLibraryModel, presetLibraryModels } from "./model_library.mjs";
import { cpLinesFromPattern } from "./playground_cp_edit.js";
import { cpSelectableGeometry } from "./cp_selection_model.js";
import { canonicalEdgeId, canonicalFaceId, canonicalNodeId } from "./playground_selection.js";
import { serializePlaygroundExport } from "./playground_export.js";
import {
  foldPercentToFoldDepth,
  foldPercentToRestAngleDeg,
} from "./playground_core.js";
// C1 / B-address (webdemo/address.mjs, owner RainyTuring) is the *authoritative*
// builder of the external `state.address` contract — weld-stable, alias-aware,
// parent-gated (msg 2577). We adopt it as the single source of truth for getState's
// read surface and keep buildAddressBook() below only as a zero-dependency fallback.
import { buildExternalAddress, extractTypedModel, ADDRESS_SCHEMA_VERSION } from "./address.mjs";

const WORKER_URL = new URL("./playground_worker.js", import.meta.url).href;

// S3 (SilverNewton): the schema version has a single home in address.mjs; we
// re-export C1's constant rather than declaring a second copy that could drift.
export { ADDRESS_SCHEMA_VERSION };

// The worker module assumes a DOM-style `self` with onmessage/postMessage. This
// harness adapts worker_threads to that contract (identical to the live test).
const HARNESS = `
  import { parentPort } from "node:worker_threads";
  const bridge = { onmessage: null, postMessage: (message) => parentPort.postMessage(message) };
  globalThis.self = bridge;
  parentPort.on("message", (data) => bridge.onmessage?.({ data }));
  await import(${JSON.stringify(WORKER_URL)});
`;

const DEFAULT_PARAMS = Object.freeze({
  rows: 3,
  cols: 3,
  a: 1.0,
  b: 1.2,
  angleDeg: 60,
  axialStiffness: 30,
  creaseStiffness: 0.9,
  facetStiffness: 0.9,
  discretization: "single",
  iterationsPerStep: 24,
});

const DEFAULT_NUMERIC_GATE_STEPS = Object.freeze([0.4, 0.5, 0.55, 0.9, 0.92]);
const DEFAULT_NUMERIC_MAX_EDGE_STRAIN = 0.02;
const DEFAULT_NUMERIC_MAX_RESIDUAL_DEG = 30;

function foldParams(foldPercent, extra = {}) {
  const fp = Number(foldPercent);
  return {
    ...DEFAULT_PARAMS,
    ...extra,
    foldPercent: fp,
    foldDepth: foldPercentToFoldDepth(fp),
    restAngleDeg: foldPercentToRestAngleDeg(fp),
  };
}

function progressParams(foldPercent, extra = {}) {
  const fp = Number(foldPercent);
  return {
    ...extra,
    foldPercent: fp,
    foldProgress: fp,
    foldDepth: foldPercentToFoldDepth(fp),
    restDepth: fp,
    restAngleDeg: foldPercentToRestAngleDeg(fp),
  };
}

function cpPatternFromPayload(payload) {
  const nodes = (payload?.nodes || []).map((node, index) => {
    const canonical = Number(node?.canonical_index ?? node?.canonicalIndex ?? index);
    return {
      ...node,
      id: String(node?.id ?? `v_${index}`),
      canonical_index: canonical,
      selectionId: canonicalNodeId(canonical),
      dev: [Number(node?.dev?.[0] ?? node?.rest3d?.[0] ?? 0), Number(node?.dev?.[1] ?? node?.rest3d?.[1] ?? 0)],
    };
  });
  const nodeIdByCanonical = new Map(nodes.map((node) => [node.canonical_index, node.id]));
  const edges = (payload?.edges || []).map((edge, index) => {
    const canonical = (edge?.canonical || []).map(Number);
    return {
      ...edge,
      id: String(edge?.id ?? `e_${index}`),
      vertices: (edge?.vertices || []).map(String),
      canonical,
      selectionId: canonicalEdgeId(canonical) || String(edge?.id ?? `e_${index}`),
      assignment: String(edge?.assignment || "U"),
      role: String(edge?.role || (edge?.assignment === "B" ? "boundary" : edge?.assignment === "F" ? "facet" : "crease")),
    };
  });
  const faces = (payload?.model?.triangles || []).map((canonical, index) => ({
    id: canonicalFaceId(index),
    selectionId: canonicalFaceId(index),
    index,
    canonical: canonical.map(Number),
    vertices: canonical.map((node) => nodeIdByCanonical.get(Number(node))).filter(Boolean),
  }));
  return { name: payload?.name || "imported_model", nodes, edges, faces };
}

async function readPlaygroundJson(path) {
  const url = path instanceof URL ? path : new URL(String(path), import.meta.url);
  return JSON.parse(await readFile(url, "utf8"));
}

async function readOptionalPlaygroundJson(path, fallback) {
  try { return await readPlaygroundJson(path); }
  catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

let headlessLibraryModelsPromise = null;

export async function listHeadlessLibraryModels() {
  if (!headlessLibraryModelsPromise) {
    headlessLibraryModelsPromise = (async () => {
      const [manifest, local, html] = await Promise.all([
        readPlaygroundJson("./data/os_model_manifest.json"),
        readOptionalPlaygroundJson("./data/local_models.json", { models: [] }),
        readFile(new URL("./playground.html", import.meta.url), "utf8"),
      ]);
      const presetSelect = html.match(/<select\s+id="modelPreset"[^>]*>([\s\S]*?)<\/select>/)?.[1] || "";
      const presetOptions = [...presetSelect.matchAll(/<option\s+value="([^"]+)"[^>]*>([^<]+)<\/option>/g)]
        .map((match) => ({ path: match[1], label: match[2].trim() }));
      return buildModelLibrary({
        manifestModels: manifest.models || [],
        localModels: local.models || [],
        presetModels: presetLibraryModels(presetOptions),
        extraModels: [{
          name: "miura_svg_demo",
          source: "playground",
          status: "ready",
          vert_count: null,
          heavy: false,
          category: "Demo",
          load_path: "./data/_demo_miura_svg.playground.json",
          origin: "gallery-demo",
        }],
      });
    })().catch((error) => {
      headlessLibraryModelsPromise = null;
      throw error;
    });
  }
  return headlessLibraryModelsPromise;
}

function canonicalEdgeKey(pair) {
  if (!pair || pair.length < 2) return null;
  const a = Number(pair[0]);
  const b = Number(pair[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function numericPositions(state) {
  const positions = ArrayBuffer.isView(state?.positions) ? Array.from(state.positions) : state?.positions;
  return Array.isArray(positions) ? positions.map(Number) : [];
}

function maxAbsPosition(positions) {
  let maxAbs = 0;
  for (const value of positions) {
    const n = Number(value);
    if (!Number.isFinite(n)) return Infinity;
    maxAbs = Math.max(maxAbs, Math.abs(n));
  }
  return maxAbs;
}

function span3d(positions) {
  if (positions.length < 3) return 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return Infinity;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  return Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
}

function finiteMetric(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function metricBars(state, referencePayload = null) {
  const candidates = [
    state?.playgroundModel?.model?.bars,
    referencePayload?.model?.bars,
    state?.bars,
  ];
  return candidates.find((bars) => Array.isArray(bars) && bars.length > 0) || [];
}

function metricTriangles(state, referencePayload = null) {
  const candidates = [
    state?.triangles,
    state?.playgroundModel?.model?.triangles,
    referencePayload?.model?.triangles,
  ];
  return candidates.find((triangles) => Array.isArray(triangles) && triangles.length > 0) || [];
}

function triangleArea(positions, tri) {
  if (!Array.isArray(tri) || tri.length < 3) return NaN;
  const ia = 3 * Number(tri[0]);
  const ib = 3 * Number(tri[1]);
  const ic = 3 * Number(tri[2]);
  const ax = positions[ia];
  const ay = positions[ia + 1];
  const az = positions[ia + 2];
  const bx = positions[ib];
  const by = positions[ib + 1];
  const bz = positions[ib + 2];
  const cx = positions[ic];
  const cy = positions[ic + 1];
  const cz = positions[ic + 2];
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  return 0.5 * Math.hypot(nx, ny, nz);
}

export function foldNumericMetrics(state, referencePayload = null) {
  const positions = numericPositions(state);
  const nodeCount = positions.length / 3;
  const bars = metricBars(state, referencePayload);
  const triangles = metricTriangles(state, referencePayload);
  let geometricMaxEdgeStrain = 0;
  let maxEdgeStretch = 1;
  let minEdgeStretch = 1;
  let invalidEdges = 0;
  let measuredEdges = 0;

  for (const bar of bars) {
    const i = Number(bar.i ?? bar[0]);
    const j = Number(bar.j ?? bar[1]);
    const length0 = Number(bar.length0 ?? bar.restLength ?? bar.l0);
    const ai = 3 * i;
    const bi = 3 * j;
    const length = Math.hypot(
      positions[ai] - positions[bi],
      positions[ai + 1] - positions[bi + 1],
      positions[ai + 2] - positions[bi + 2],
    );
    if (!Number.isInteger(i) || !Number.isInteger(j) || i < 0 || j < 0
      || ai + 2 >= positions.length || bi + 2 >= positions.length
      || !Number.isFinite(length) || !(length0 > 0)) {
      invalidEdges += 1;
      continue;
    }
    const stretch = length / length0;
    if (!Number.isFinite(stretch)) {
      invalidEdges += 1;
      continue;
    }
    measuredEdges += 1;
    maxEdgeStretch = Math.max(maxEdgeStretch, stretch);
    minEdgeStretch = Math.min(minEdgeStretch, stretch);
    geometricMaxEdgeStrain = Math.max(geometricMaxEdgeStrain, Math.abs(stretch - 1));
  }

  let minTriangleArea = Infinity;
  let maxTriangleArea = 0;
  let invalidTriangles = 0;
  for (const tri of triangles) {
    const area = triangleArea(positions, tri);
    if (!Number.isFinite(area)) {
      invalidTriangles += 1;
      continue;
    }
    minTriangleArea = Math.min(minTriangleArea, area);
    maxTriangleArea = Math.max(maxTriangleArea, area);
  }
  if (minTriangleArea === Infinity) minTriangleArea = 0;

  const foldDrive = state?.foldDrive || state?.energyDiagnostics?.foldDrive || null;
  const foldInfeasible = state?.foldInfeasible || state?.energyDiagnostics?.foldInfeasible || null;
  const workerMaxBarStrain = finiteMetric(state?.maxBarStrain, state?.integrity?.max_bar_strain);
  const foldDriveMaxBarStrain = finiteMetric(foldDrive?.maxBarStrain, foldInfeasible?.maxBarStrain);
  const maxEdgeStrain = Math.max(
    geometricMaxEdgeStrain,
    Number(workerMaxBarStrain) || 0,
    Number(foldDriveMaxBarStrain) || 0,
  );
  const maxFaceStrain = finiteMetric(state?.maxFaceStrain);
  const maxCreaseResidual = finiteMetric(state?.maxCreaseResidual);
  const maxFacetBend = finiteMetric(state?.maxFacetBend, foldDrive?.maxFacetBendDeg, foldInfeasible?.maxFacetBendDeg);
  const driverMaxResidualDeg = finiteMetric(foldDrive?.driverMaxResidualDeg, foldDrive?.maxFacetBendDeg, foldInfeasible?.maxFacetBendDeg);
  const residualCandidates = [
    driverMaxResidualDeg,
    maxFaceStrain,
    maxCreaseResidual,
    maxFacetBend,
  ].map(Number).filter(Number.isFinite);
  const maxResidualDeg = residualCandidates.length ? Math.max(...residualCandidates) : null;

  return {
    nodeCount,
    positionCount: positions.length,
    positionsFinite: positions.length > 0 && positions.every(Number.isFinite),
    maxAbsPosition: maxAbsPosition(positions),
    span: span3d(positions),
    edgeCount: bars.length,
    measuredEdges,
    invalidEdges,
    maxEdgeStrain,
    geometricMaxEdgeStrain,
    workerMaxBarStrain,
    foldDriveMaxBarStrain,
    maxEdgeStretch,
    minEdgeStretch,
    triangleCount: triangles.length,
    invalidTriangles,
    minTriangleArea,
    maxTriangleArea,
    maxFaceStrain,
    maxCreaseResidual,
    maxFacetBend,
    driverMaxResidualDeg,
    maxResidualDeg,
    energy: state?.energy ?? null,
    converged: driveConverged(state),
    importedDevelopableFold: state?.importedDevelopableFold ?? null,
    foldDriveDriver: foldDrive?.driver ?? null,
    foldDriveVerified: foldDrive?.verified ?? null,
    foldDriveFailed: foldDrive?.failed ?? null,
    foldInfeasible: Boolean(foldInfeasible),
  };
}

export function assertFoldNumericMetrics(metrics, options = {}) {
  const maxEdgeStrainLimit = Number(options.maxEdgeStrainLimit ?? DEFAULT_NUMERIC_MAX_EDGE_STRAIN);
  const maxResidualDegLimit = Number(options.maxResidualDegLimit ?? options.maxFaceResidualDegLimit ?? DEFAULT_NUMERIC_MAX_RESIDUAL_DEG);
  const maxAbsPositionLimit = Number(options.maxAbsPositionLimit ?? 1.0e6);
  const minMeasuredEdges = Number(options.minMeasuredEdges ?? 1);
  const requireConverged = options.requireConverged !== false;
  const requireFoldDriveVerified = options.requireFoldDriveVerified !== false;
  const errors = [];
  if (requireConverged && metrics.converged !== true) errors.push("worker did not converge");
  if (metrics.foldDriveFailed === true) errors.push(`foldDrive failed (${metrics.foldDriveDriver || "unknown driver"})`);
  if (metrics.foldInfeasible === true) errors.push("fold marked infeasible");
  if (requireFoldDriveVerified && metrics.importedDevelopableFold === true && metrics.foldDriveVerified === false) {
    errors.push(`foldDrive did not verify (${metrics.foldDriveDriver || "unknown driver"})`);
  }
  if (!metrics.positionsFinite) errors.push("positions contain NaN/Inf or are empty");
  if (!Number.isInteger(metrics.nodeCount) || metrics.nodeCount <= 0) errors.push(`invalid nodeCount ${metrics.nodeCount}`);
  if (!(metrics.measuredEdges >= minMeasuredEdges)) errors.push(`measuredEdges ${metrics.measuredEdges} < ${minMeasuredEdges}`);
  if (metrics.invalidEdges !== 0) errors.push(`invalidEdges ${metrics.invalidEdges}`);
  if (metrics.invalidTriangles !== 0) errors.push(`invalidTriangles ${metrics.invalidTriangles}`);
  if (!(Number.isFinite(metrics.maxAbsPosition) && metrics.maxAbsPosition <= maxAbsPositionLimit)) {
    errors.push(`maxAbsPosition ${metrics.maxAbsPosition} > ${maxAbsPositionLimit}`);
  }
  if (!(Number.isFinite(metrics.maxEdgeStrain) && metrics.maxEdgeStrain <= maxEdgeStrainLimit)) {
    errors.push(`maxEdgeStrain ${metrics.maxEdgeStrain} > ${maxEdgeStrainLimit}`);
  }
  if (!(Number.isFinite(Number(metrics.maxResidualDeg)) && Number(metrics.maxResidualDeg) <= maxResidualDegLimit)) {
    errors.push(`maxResidualDeg ${metrics.maxResidualDeg} > ${maxResidualDegLimit}`);
  }
  if (errors.length) throw new Error(`fold numeric gate failed: ${errors.join("; ")}`);
  return true;
}

function peakMetric(samples, key) {
  let best = null;
  for (const sample of samples || []) {
    const value = Number(sample?.metrics?.[key]);
    if (!Number.isFinite(value)) continue;
    if (!best || value > best.value) best = { fp: sample.fp, value };
  }
  return best || { fp: null, value: null };
}

export function foldNumericGateSummary(result) {
  const samples = result?.samples || [];
  return {
    modelPath: result?.modelPath ?? null,
    sampleFps: samples.map((row) => row.fp),
    maxEdgeStrain: peakMetric(samples, "maxEdgeStrain"),
    maxEdgeStretch: peakMetric(samples, "maxEdgeStretch"),
    maxResidualDeg: peakMetric(samples, "maxResidualDeg"),
    maxFaceStrain: peakMetric(samples, "maxFaceStrain"),
    maxCreaseResidual: peakMetric(samples, "maxCreaseResidual"),
    maxFacetBend: peakMetric(samples, "maxFacetBend"),
  };
}

export function foldNumericRelativeComparison(badResult, goodResult) {
  const bad = foldNumericGateSummary(badResult);
  const good = foldNumericGateSummary(goodResult);
  const ratio = (badPeak, goodPeak) => {
    const a = Number(badPeak?.value);
    const b = Number(goodPeak?.value);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return a / Math.max(b, 1.0e-12);
  };
  return {
    bad,
    good,
    ratios: {
      maxEdgeStrain: ratio(bad.maxEdgeStrain, good.maxEdgeStrain),
      maxResidualDeg: ratio(bad.maxResidualDeg, good.maxResidualDeg),
      maxFaceStrain: ratio(bad.maxFaceStrain, good.maxFaceStrain),
      maxCreaseResidual: ratio(bad.maxCreaseResidual, good.maxCreaseResidual),
      maxFacetBend: ratio(bad.maxFacetBend, good.maxFacetBend),
    },
  };
}

export function assertFoldNumericRelativeGate(comparison, options = {}) {
  const minEdgeRatio = Number(options.minEdgeRatio ?? 2.0);
  const minResidualRatio = Number(options.minResidualRatio ?? 2.0);
  const errors = [];
  const edgeRatio = Number(comparison?.ratios?.maxEdgeStrain);
  const residualRatio = Number(comparison?.ratios?.maxResidualDeg);
  if (!(Number.isFinite(edgeRatio) && edgeRatio >= minEdgeRatio)) {
    errors.push(`edge strain ratio ${edgeRatio} < ${minEdgeRatio}`);
  }
  if (!(Number.isFinite(residualRatio) && residualRatio >= minResidualRatio)) {
    errors.push(`residual ratio ${residualRatio} < ${minResidualRatio}`);
  }
  if (errors.length) throw new Error(`fold numeric relative gate failed: ${errors.join("; ")}`);
  return true;
}

function wrapDeg(value) {
  const angle = Number(value);
  if (!Number.isFinite(angle)) return NaN;
  return Math.atan2(
    Math.sin(angle * Math.PI / 180),
    Math.cos(angle * Math.PI / 180),
  ) * 180 / Math.PI;
}

function branchIdFromHinges(hinges = [], flatThresholdDeg = 5) {
  return hinges
    .filter((row) => row?.kind !== "facet_bend")
    .map((row) => {
      const theta = Number(row?.thetaDeg);
      if (!Number.isFinite(theta)) return "?";
      if (Math.abs(theta) < flatThresholdDeg) return "0";
      return theta > 0 ? "+" : "-";
    })
    .join("");
}

function driveConverged(state) {
  return state?.success !== false;
}

function normalizeLedgerBaseUrl(value) {
  const base = String(value || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  try {
    return new URL(base).href.replace(/\/+$/, "");
  } catch {
    throw new StoreError("invalid_ledger_url", "ledgerBaseUrl must be an absolute HTTP URL", 400);
  }
}

async function ledgerHttpRequest(baseUrl, path, { method = "GET", body } = {}) {
  if (!baseUrl) {
    throw new StoreError(
      "ledger_host_unavailable",
      "ledger HTTP facade requires ledgerBaseUrl; local filesystem fallback is forbidden",
      503,
    );
  }
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new StoreError("ledger_host_unreachable", `ledger host is unreachable: ${error?.message || error}`, 503);
  }
  const text = await response.text();
  let payload = null;
  if (text.trim()) {
    try { payload = JSON.parse(text); }
    catch { throw new StoreError("ledger_invalid_response", `ledger host returned non-JSON (${response.status})`, 502); }
  }
  if (!response.ok) {
    throw new StoreError(
      payload?.error || "ledger_http_error",
      payload?.detail || `ledger HTTP ${response.status}`,
      response.status,
      payload,
    );
  }
  return payload;
}

async function settleLedgerEvaluation(session, { maxPasses = 120, iterations = 48 } = {}) {
  let state = session.getState();
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const gradient = typeof state?.gradientNorm === "number" ? state.gradientNorm : NaN;
    if (state?.success !== false && Number.isFinite(gradient) && gradient < 1.0e-3) return state;
    await session.step(iterations);
    state = session.getState();
  }
  const gradient = Number(state?.gradientNorm);
  throw new StoreError(
    "ledger_evaluation_not_converged",
    `compliant evaluation did not converge (gradient=${Number.isFinite(gradient) ? gradient : "unavailable"})`,
    422,
  );
}

export async function evaluateLedgerPayload({ payload, objectives = [], conditions } = {}) {
  if (conditions?.solverLane === "os-fresh") {
    return {
      status: "failed(os-fresh-runner-unavailable-v0)",
      metrics: {},
      positions: null,
    };
  }
  if (conditions?.solverLane !== "compliant") {
    throw new StoreError("invalid_solver_lane", "ledger evaluator accepts compliant or os-fresh only", 400);
  }
  const session = new HeadlessSession();
  const params = {
    axialStiffness: Number(conditions.ka),
    creaseStiffness: Number(conditions.kc),
    facetStiffness: Number(conditions.kb),
    iterationsPerStep: 48,
  };
  try {
    await session.loadDocument(payload, params);
    await settleLedgerEvaluation(session);
    if (Array.isArray(conditions.anchors) && conditions.anchors.length) {
      await session.setAnchors(conditions.anchors);
      await settleLedgerEvaluation(session);
    }
    let maxBarStrainPct = 0;
    for (const foldProgress of conditions.foldPath) {
      await session.applyParams({
        ...params,
        foldProgress,
        foldPercent: foldProgress,
        restDepth: foldProgress,
      }, { iterations: params.iterationsPerStep });
      const state = await settleLedgerEvaluation(session);
      const strain = Number(state.maxBarStrainPct);
      if (!Number.isFinite(strain)) {
        throw new StoreError("ledger_metric_unavailable", "maxBarStrainPct is unavailable after compliant evaluation", 422);
      }
      maxBarStrainPct = Math.max(maxBarStrainPct, strain);
    }
    const fold0 = await settleLedgerEvaluation(session);
    for (const [conditionKey, stateKey] of [
      ["ka", "axialStiffness"],
      ["kc", "creaseStiffness"],
      ["kb", "facetStiffness"],
    ]) {
      const expected = Number(conditions[conditionKey]);
      const effective = Number(fold0?.params?.[stateKey]);
      const tolerance = 1.0e-12 * Math.max(1, Math.abs(expected));
      if (!Number.isFinite(effective) || Math.abs(effective - expected) > tolerance) {
        throw new StoreError(
          "ledger_effective_conditions_mismatch",
          `effective ${stateKey}=${effective} differs from recorded ${conditionKey}=${expected}`,
          422,
        );
      }
    }
    const foldEResidual = Number(fold0.energy);
    if (!Number.isFinite(foldEResidual)) {
      throw new StoreError("ledger_metric_unavailable", "fold0 residual energy is unavailable", 422);
    }
    const requested = new Set(objectives);
    return {
      status: "evaluated",
      metrics: {
        // LedgerEntry v0 canonical names (snake_case) plus the live-state camel
        // aliases used throughout playgroundAPI. They carry identical numbers.
        max_bar_strain_pct: maxBarStrainPct,
        maxBarStrainPct,
        clean: maxBarStrainPct <= 2,
        fold_e_residual: foldEResidual,
        foldEResidual,
        trulyFlat: foldEResidual < 1.0e-6,
        flat_footprint_ratio: null,
        flatFootprintRatio: null,
        flatFootprintStatus: requested.has("flatFootprintRatio")
          ? "pending(v0-cli-adapter-unavailable)"
          : "pending(not-requested)",
      },
      positions: numericPositions(fold0),
    };
  } finally {
    await session.close();
  }
}

export function createLedgerEvaluationPool({ concurrency = 2, evaluator = evaluateLedgerPayload } = {}) {
  const limit = Math.max(1, Math.trunc(Number(concurrency) || 1));
  const queue = [];
  let active = 0;
  let closed = false;

  function pump() {
    while (!closed && active < limit && queue.length) {
      const task = queue.shift();
      active += 1;
      Promise.resolve()
        .then(() => evaluator(task.input))
        .then(task.resolve, task.reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    }
  }

  return Object.freeze({
    evaluate(input) {
      if (closed) return Promise.reject(new StoreError("ledger_evaluator_closed", "ledger evaluation pool is closed", 503));
      return new Promise((resolve, reject) => {
        queue.push({ input, resolve, reject });
        pump();
      });
    },
    close() {
      closed = true;
      while (queue.length) {
        queue.shift().reject(new StoreError("ledger_evaluator_closed", "ledger evaluation pool is closed", 503));
      }
    },
    get active() { return active; },
    get queued() { return queue.length; },
  });
}

/**
 * Build the semantic-address view of a worker state. This is the *sole external
 * address contract* proposed to B-address (RainyTuring):
 *   - vertices keyed by semantic id (v_*), canonical_index read-advisory only
 *   - edges keyed by semantic id (e_*), joined to the live hinge diagnostics
 *   - anchors carry the owning vertex id
 * Maps are derived only from playgroundModel.nodes/.edges — never `id == index`.
 */
function buildAddressBook(state) {
  const model = state?.playgroundModel;
  const positions = state?.positions || [];
  const nodes = model?.nodes || [];
  const edges = model?.edges || [];

  const idToCanonical = new Map();
  const canonicalToId = new Map();
  const vertices = nodes.map((node) => {
    const ci = Number(node.canonical_index);
    idToCanonical.set(node.id, ci);
    canonicalToId.set(ci, node.id);
    return {
      id: node.id,
      canonical_index: ci,
      position: [positions[3 * ci], positions[3 * ci + 1], positions[3 * ci + 2]],
    };
  });

  // Join semantic edges to live hinge rows by canonical edge key.
  const hingeByKey = new Map();
  for (const row of state?.hinges || []) {
    const key = canonicalEdgeKey(row.edge);
    if (key) hingeByKey.set(key, row);
  }
  const edgeIdToSelector = new Map();
  const addrEdges = edges.map((edge) => {
    const key = canonicalEdgeKey(edge.canonical);
    const hinge = key ? hingeByKey.get(key) : null;
    edgeIdToSelector.set(edge.id, { id: edge.id, canonical: edge.canonical });
    return {
      id: edge.id,
      assignment: edge.assignment,
      role: edge.role,
      canonical: edge.canonical ? edge.canonical.map(Number) : null,
      hingeIndex: hinge ? hinge.index : null,
      thetaDeg: hinge ? hinge.thetaDeg : null,
      restDeg: hinge ? hinge.restDeg : null,
      residualAbsDeg: hinge ? hinge.residualAbsDeg : null,
      isSimulationHinge: edge.is_simulation_hinge !== false,
    };
  });

  const anchors = (state?.anchors || []).map((anchor) => ({
    id: canonicalToId.get(Number(anchor.node)) ?? null,
    canonical_index: Number(anchor.node),
    axes: anchor.axes ? anchor.axes.slice() : [1, 1, 1],
  }));

  return {
    schemaVersion: ADDRESS_SCHEMA_VERSION,
    vertices,
    edges: addrEdges,
    anchors,
    anchorMode: state?.anchorMode ?? null,
    _idToCanonical: idToCanonical,
    _edgeIdToSelector: edgeIdToSelector,
  };
}

function s1Error(message) {
  const err = new Error(`S1 canonical-consistency: ${message}`);
  err.__s1 = true; // marks a real numbering divergence — must not be swallowed
  return err;
}

// S1 (SilverNewton / SilverPascal, parent-endorsed msg 2597/2605): verify the
// external address's canonical numbering agrees with how the worker ACTUALLY
// indexes positions and hinges. This is COMPLEMENTARY to C1's own
// assertCanonicalConsistency (address.mjs), which checks C1-recompute vs the
// payload's precomputed numbering. Mine is the C1-output ↔ live-worker check: a
// divergence between C1's numbering and the worker's would read the wrong position
// slot silently. Three checks, the latter two of which fire even on welded json
// (where original_to_canonical is not surfaced by the worker's compacted payload):
//   1. exact: when original_to_canonical is present (sheet path), recomputed
//      canonical_index == worker authoritative for every vertex id.
//   2. range: every canonical_index lands inside the worker's position array.
//   3. hinge alignment: every non-degenerate crease/seam edge resolves to a real
//      worker hinge — if C1's edge numbering diverged from the worker's, the join
//      by canonical key would miss and hingeIndex would be null.
function assertAddressWorkerConsistency(state, address, authoritativeO2C = null) {
  const ncanon = (state?.positions?.length ?? 0) / 3;
  if (!Number.isInteger(ncanon)) throw s1Error("positions length is not a multiple of 3");

  // Authoritative original→canonical numbering: prefer the sheet path's live
  // model.original_to_canonical, else the caller-supplied one (the loaded payload's
  // precomputed numbering — the only authority on the welded json path, since the
  // worker's compacted playgroundModel strips the model block).
  const o2c = (Array.isArray(state?.playgroundModel?.model?.original_to_canonical)
    && state.playgroundModel.model.original_to_canonical.length > 0)
    ? state.playgroundModel.model.original_to_canonical
    : authoritativeO2C;

  if (Array.isArray(o2c) && o2c.length > 0) {
    // (1a) per-vertex: recomputed canonical_index == authoritative for each id.
    const origById = new Map();
    for (const node of state.playgroundModel.nodes || []) {
      const orig = Number(node.original_index);
      if (Number.isInteger(orig)) origById.set(node.id, orig);
    }
    for (const v of address.vertices || []) {
      const orig = origById.get(v.id);
      if (orig == null) continue;
      const authoritative = o2c[orig];
      if (authoritative !== v.canonical_index) {
        throw s1Error(`vertex ${v.id}: worker canonical ${authoritative} != recomputed ${v.canonical_index}`);
      }
    }

    // (1b) exact array check (parent wire-up msg 2612): C1's exposed recompute
    // (addressBook.originalToCanonical) must equal the authoritative numbering
    // element-for-element. This fires on the welded json path too — the exact ①
    // check, no longer only the range+hinge surrogate.
    const c1o2c = address?.addressBook?.originalToCanonical;
    if (Array.isArray(c1o2c)) {
      if (c1o2c.length !== o2c.length) {
        throw s1Error(`addressBook.originalToCanonical length ${c1o2c.length} != authoritative ${o2c.length}`);
      }
      for (let i = 0; i < o2c.length; i += 1) {
        if (c1o2c[i] !== o2c[i]) {
          throw s1Error(`original_to_canonical[${i}]: authoritative ${o2c[i]} != C1 recompute ${c1o2c[i]}`);
        }
      }
    }
  }

  // (2) range check — fires on every path including welded json.
  for (const v of address.vertices || []) {
    if (!(v.canonical_index >= 0 && v.canonical_index < ncanon)) {
      throw s1Error(`vertex ${v.id}: canonical_index ${v.canonical_index} out of range [0,${ncanon})`);
    }
  }
  for (const e of address.edges || []) {
    if (!e.canonical) continue;
    for (const c of e.canonical) {
      if (!(c >= 0 && c < ncanon)) {
        throw s1Error(`edge ${e.id}: canonical endpoint ${c} out of range [0,${ncanon})`);
      }
    }
  }

  // (3) hinge alignment — catches numbering divergence on welded models even
  // without original_to_canonical. A non-degenerate crease/seam must have a hinge.
  for (const e of address.edges || []) {
    const isCrease = e.role === "crease" || e.role === "seam";
    if (isCrease && e.degenerate !== true && e.hingeIndex == null) {
      throw s1Error(`edge ${e.id} (${e.role}, canonical ${JSON.stringify(e.canonical)}) resolved to no worker hinge — C1 numbering likely diverged from the worker`);
    }
  }
}

export class HeadlessSession {
  #worker;
  #authorityMode;
  #runtimeContext;
  #storeClient;
  #ownedStoreClose;
  #ledgerBaseUrl;

  constructor(options = {}) {
    this.#worker = new Worker(
      new URL(`data:text/javascript,${encodeURIComponent(HARNESS)}`),
      { type: "module", execArgv: [] },
    );
    this._pending = null;
    this._queued = [];
    this._snapEvents = [];
    this._lastState = null;
    // PLAN_self_intersection_contact P3 (A1 parity): {count, pairs} | null. Unlike the
    // browser (which auto-triggers on the settle rising-edge / model load), headless
    // callers drive relax explicitly via step() ("1 message = 1 relax pass" — CLAUDE.md),
    // so there is no automatic settle-edge here; call checkSelfIntersections() once the
    // caller's own convergence loop is done. getState().selfIntersections mirrors
    // playgroundAPI.getState().selfIntersections in shape either way.
    this._lastSelfIntersections = null;
    this._loadedPayload = null; // raw doc payload (authoritative o2c for welded json)
    this._closed = false;
    this._chromeAttached = false; // headless by construction: never true.
    this.#authorityMode = options.authorityMode === true || Boolean(options.storeClient);
    this.#runtimeContext = String(options.runtimeContext || (this.#authorityMode ? "headless" : "legacy-worker-harness"));
    this.#storeClient = options.storeClient || null;
    this.#ownedStoreClose = null;
    this.#ledgerBaseUrl = normalizeLedgerBaseUrl(options.ledgerBaseUrl || process.env.ORIGAMI_TWIN_URL || null);

    this.#worker.on("message", (data) => this._onMessage(data));
    this.#worker.on("error", (error) => {
      if (this._pending) {
        const { reject } = this._pending;
        this._pending = null;
        reject(error);
      }
    });
  }

  _onMessage(data) {
    if (data && data.type === "snap") {
      this._snapEvents.push(data);
      return;
    }
    if (this._pending) {
      const { resolve } = this._pending;
      this._pending = null;
      resolve(data);
      return;
    }
    this._queued.push(data);
  }

  #attachStoreClient(storeClient, ownedStoreClose = null) {
    if (this.#storeClient) throw new StoreError("store_client_already_attached", "headless session already has a store client", 409);
    this.#storeClient = storeClient;
    this.#ownedStoreClose = ownedStoreClose;
    this.#authorityMode = true;
  }

  #authorityStamp(message) {
    if (!this.#storeClient) return { ...message };
    return {
      ...message,
      storeAuthority: {
        documentIdentity: { docId: this.#storeClient.docId, machineEpoch: this.#storeClient.identity.machineEpoch },
        sessionId: this.#storeClient.identity.sessionId,
        tabId: this.#storeClient.identity.tabId,
        restartGeneration: this.#storeClient.identity.restartGeneration,
        modeGeneration: this.#storeClient.modeGeneration,
      },
    };
  }

  #sendWorker(message, { registryAuthorized = false } = {}) {
    if (this._closed) return Promise.reject(new Error("session closed"));
    const classification = WORKER_MESSAGE_MIGRATION[message?.type];
    if (this.#authorityMode) {
      if (!classification) {
        return Promise.reject(new StoreError("unclassified_worker_message", `worker message is not inventoried: ${message?.type}`, 403));
      }
      if (!registryAuthorized) {
        const code = classification === "deny" ? "legacy_worker_message_forbidden" : "worker_message_requires_registry";
        return Promise.reject(new StoreError(code, `worker message ${message.type} must pass command-registry authorization`, 403, { messageType: message.type }));
      }
      message = this.#authorityStamp(message);
    }
    return new Promise((resolve, reject) => {
      const settle = (data) => {
        if (data && data.type === "error") {
          reject(new Error(data.message || "worker error"));
          return;
        }
        if (data?.type === "state") this._lastState = data;
        resolve(data);
      };
      if (this._queued.length > 0) {
        settle(this._queued.shift());
        return;
      }
      this._pending = { resolve: settle, reject };
      this.#worker.postMessage(message);
    });
  }

  // Public raw worker access remains available only for the explicit legacy
  // harness. Authority-mode callers must use dispatchCommand().
  send(message) {
    if (this.#authorityMode) {
      if (this.#runtimeContext === "legacy-worker-harness" && this.#storeClient) {
        return this.#storeClient.dispatchRawWorker(message);
      }
      return Promise.reject(new StoreError("legacy_worker_message_forbidden", "HeadlessSession.send() is disabled in authority mode", 403, { messageType: message?.type || null }));
    }
    return this.#sendWorker(message);
  }

  async #dispatchRegistryRuntime(descriptor, args, context) {
    if (descriptor.id === "org.origami.legacy.worker.send") {
      return this.#sendWorker(args.message, { registryAuthorized: true });
    }
    if (descriptor.id === "org.origami.test.fold.step") {
      const fp = Math.max(0, Math.min(1, Number(args.fp ?? 0)));
      const iterationsPerStep = Math.max(1, Math.floor(Number(args.iterationsPerStep ?? 24)));
      return this.#sendWorker({
        type: "rebuild",
        params: progressParams(fp, { iterationsPerStep }),
        preservePositions: true,
        iterations: iterationsPerStep,
        registryContext: context,
      }, { registryAuthorized: true });
    }
    if (descriptor.workerMessageType === "step") {
      return this.#sendWorker({ type: "step", iterations: args.iterations, registryContext: context }, { registryAuthorized: true });
    }
    if (descriptor.workerMessageType === "checkSelfIntersections") {
      return this.#sendWorker({ type: "checkSelfIntersections", registryContext: context }, { registryAuthorized: true });
    }
    if (descriptor.id === "org.origami.sim.node.force.apply") {
      return this.#sendWorker({
        type: "drag",
        iterations: args.iterations,
        runtimeCommand: {
          commandId: descriptor.id,
          args,
          context: { sessionId: context.sessionId, modeGeneration: context.modeGeneration },
        },
        registryContext: context,
      }, { registryAuthorized: true });
    }
    if (descriptor.id === "org.origami.sim.node.force.release") {
      return this.#sendWorker({
        type: "release",
        iterations: args.iterations,
        runtimeCommand: {
          commandId: descriptor.id,
          args,
          context: { sessionId: context.sessionId, modeGeneration: context.modeGeneration },
        },
        registryContext: context,
      }, { registryAuthorized: true });
    }
    throw new StoreError("runtime_command_not_connected", `S2a has no worker adapter for ${descriptor.id}`, 501, { commandId: descriptor.id });
  }

  dispatchCommand(commandId, args = {}, options = {}) {
    if (!this.#storeClient) return Promise.reject(new StoreError("store_client_missing", "authority dispatch requires a store client", 503));
    return this.#storeClient.dispatch(commandId, args, options);
  }

  getDocumentProjection() {
    if (!this.#storeClient) return Promise.reject(new StoreError("store_client_missing", "authority dispatch requires a store client", 503));
    return this.#storeClient.getDocument();
  }

  receive() {
    if (this._closed) return Promise.reject(new Error("session closed"));
    return new Promise((resolve, reject) => {
      const settle = (data) => {
        if (data && data.type === "error") {
          reject(new Error(data.message || "worker error"));
          return;
        }
        if (data?.type === "state") this._lastState = data;
        resolve(data);
      };
      if (this._queued.length > 0) {
        settle(this._queued.shift());
        return;
      }
      this._pending = { resolve: settle, reject };
    });
  }

  // PLAN_self_intersection_contact P3: on-demand non-adjacent-panel tri-tri check
  // (webdemo/geometry_contact.js, parity-tested against scripts/geometry_contact.py).
  // Mirrors playgroundAPI.getSelfIntersections() — call after your own step()
  // convergence loop settles; caches onto getState().selfIntersections.
  async checkSelfIntersections() {
    const data = await this.#sendWorker({ type: "checkSelfIntersections" });
    this._lastSelfIntersections = { count: data.count, pairs: data.pairs };
    return this._lastSelfIntersections;
  }

  async _sendWithTimeout(message, timeoutMs, label = message?.type || "worker message") {
    const limit = Number(timeoutMs);
    if (!(limit > 0)) return this.#sendWorker(message);
    let timer = null;
    let timedOut = false;
    try {
      return await Promise.race([
        this.#sendWorker(message),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error(`${label} timed out after ${limit} ms`));
          }, limit);
        }),
      ]);
    } catch (error) {
      if (timedOut) {
        this._pending = null;
        this._queued.length = 0;
        this._closed = true;
        try { await this.#worker.terminate(); } catch (_) { /* already stopped */ }
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ---- semantic-id resolution (read-only joins on playgroundModel) ----
  _addressBook() {
    if (!this._lastState) throw new Error("no state yet; load a model first");
    return buildAddressBook(this._lastState);
  }

  _resolveNode(address) {
    if (typeof address === "number" && Number.isInteger(address)) return address;
    const book = this._addressBook();
    const ci = book._idToCanonical.get(String(address));
    if (ci == null) throw new Error(`unknown vertex address: ${address}`);
    return ci;
  }

  _resolveEdge(address) {
    if (address && typeof address === "object") return address; // already a selector
    const book = this._addressBook();
    const selector = book._edgeIdToSelector.get(String(address));
    if (!selector) throw new Error(`unknown edge address: ${address}`);
    return selector;
  }

  // ---- high-level commands (API path: maps to the same worker messages the UI posts) ----

  /** Build a parametric sheet (rebuild source:sheet). foldPercent in [0,1]. */
  async loadSheet(foldPercent = 1, overrides = {}) {
    this._loadedPayload = null; // sheet path exposes its own o2c; drop any stale doc payload
    const params = foldParams(foldPercent, overrides);
    return this.#sendWorker({
      type: "rebuild",
      source: "sheet",
      params,
      preservePositions: false,
      initialState: overrides.initialState || "open",
      iterations: params.iterationsPerStep,
    });
  }

  /** Load a playground document payload (loadModel). */
  async loadDocument(payload, params = {}) {
    // Retain the raw payload: its model.original_to_canonical is the authoritative
    // numbering for the welded json path (the worker's compacted state drops it),
    // used by getState's exact S1 check.
    this._loadedPayload = payload;
    const message = { type: "loadModel", payload, params };
    const iterations = Number(params.iterationsPerStep);
    if (Number.isFinite(iterations)) message.iterations = iterations;
    return this.#sendWorker(message);
  }

  exportJson(options = {}) {
    if (!this._loadedPayload || !this._lastState) throw new Error("no document loaded");
    return serializePlaygroundExport(this._loadedPayload, this.getState(), {
      exportedFrom: options.exportedFrom || this._loadedPayload.name || "headless",
      exportedAt: options.exportedAt || new Date().toISOString(),
    });
  }

  ["ledger.list"]() {
    return ledgerHttpRequest(this.#ledgerBaseUrl, "/ledger").then((result) => result.entries);
  }

  ["ledger.get"](id) {
    return ledgerHttpRequest(this.#ledgerBaseUrl, `/ledger/${encodeURIComponent(String(id))}`);
  }

  async ["ledger.addCurrent"](label = "") {
    const payload = this.exportJson();
    return ledgerHttpRequest(this.#ledgerBaseUrl, "/ledger/entries", {
      method: "POST",
      body: { payload, label },
    });
  }

  async ["ledger.fork"](id, options = {}) {
    const request = options && typeof options === "object" ? { ...options } : {};
    if (request.payload === undefined && this._loadedPayload && this._lastState) {
      request.payload = this.exportJson();
    }
    return ledgerHttpRequest(this.#ledgerBaseUrl, `/ledger/${encodeURIComponent(String(id))}/fork`, {
      method: "POST",
      body: request,
    });
  }

  ["ledger.remove"](id) {
    return ledgerHttpRequest(this.#ledgerBaseUrl, `/ledger/${encodeURIComponent(String(id))}/remove`, {
      method: "POST",
      body: {},
    });
  }

  ["ledger.evaluate"](id, options = {}) {
    return ledgerHttpRequest(this.#ledgerBaseUrl, `/ledger/${encodeURIComponent(String(id))}/evaluate`, {
      method: "POST",
      body: options && typeof options === "object" ? options : {},
    });
  }

  /** Load a playground JSON preset by URL/path relative to this module. */
  async loadModelPreset(path, params = {}) {
    const payload = await readPlaygroundJson(path);
    return this.loadDocument(payload, params);
  }

  async listLibraryModels() {
    return listHeadlessLibraryModels();
  }

  async loadLibraryModel(name, params = {}) {
    const entry = findLibraryModel(await this.listLibraryModels(), name);
    if (entry.parametric) return this.loadSheet(0, params);
    const payload = await readPlaygroundJson(entry.load_path);
    payload.default_progress = 0;
    return this.loadDocument(payload, params);
  }

  async rebuild(foldPercent, { preservePositions = true, initialState = "auto", ...overrides } = {}) {
    const params = foldParams(foldPercent, overrides);
    return this.#sendWorker({ type: "rebuild", source: "sheet", params, preservePositions, initialState, iterations: params.iterationsPerStep });
  }

  async testFoldStep(options = {}) {
    const fp = Math.max(0, Math.min(1, Number(options.fp ?? options.foldProgress ?? 0)));
    const iterationsPerStep = Math.max(1, Math.floor(Number(options.iterationsPerStep ?? 24)));
    const timeoutMs = Number(options.stepTimeoutMs ?? options.maxMs ?? 0);
    const started = performance.now();
    const state = await this._sendWithTimeout({
      type: "rebuild",
      params: progressParams(fp, { iterationsPerStep }),
      preservePositions: options.preservePositions !== false,
      iterations: iterationsPerStep,
    }, timeoutMs, `testFoldStep fp=${fp}`);
    const metrics = foldNumericMetrics(state, this._loadedPayload);
    return {
      fp,
      elapsedMs: performance.now() - started,
      maxMs: Number(options.maxMs ?? null),
      strain: metrics.maxFaceStrain,
      converged: metrics.converged,
      pending: Boolean(this._pending),
      metrics,
    };
  }

  async runFoldNumericGate(options = {}) {
    const modelPath = options.modelPath || "./data/converted/miura-ori.json";
    const steps = Array.isArray(options.steps) && options.steps.length
      ? options.steps.map(Number)
      : Array.from(DEFAULT_NUMERIC_GATE_STEPS);
    const iterationsPerStep = Math.max(1, Math.floor(Number(options.iterationsPerStep ?? 24)));
    const payload = await readPlaygroundJson(modelPath);
    const samples = [];
    const assertEach = options.assert !== false;
    const gateOptions = {
      maxEdgeStrainLimit: options.maxEdgeStrainLimit,
      maxResidualDegLimit: options.maxResidualDegLimit ?? options.maxFaceResidualDegLimit,
      maxAbsPositionLimit: options.maxAbsPositionLimit,
      minMeasuredEdges: options.minMeasuredEdges,
      requireConverged: options.requireConverged,
      requireFoldDriveVerified: options.requireFoldDriveVerified,
    };

    const stepTimeoutMs = Number(options.stepTimeoutMs ?? 5000);
    this._loadedPayload = payload;
    await this._sendWithTimeout({
      type: "loadModel",
      payload,
      params: progressParams(0, { iterationsPerStep }),
      iterations: iterationsPerStep,
    }, stepTimeoutMs, `loadModel ${modelPath}`);
    for (let index = 0; index < steps.length; index += 1) {
      const fp = Math.max(0, Math.min(1, Number(steps[index])));
      const started = performance.now();
      const state = await this._sendWithTimeout({
        type: "rebuild",
        params: progressParams(fp, { iterationsPerStep }),
        preservePositions: true,
        iterations: iterationsPerStep,
      }, stepTimeoutMs, `rebuild fp=${fp}`);
      const metrics = foldNumericMetrics(state, payload);
      if (assertEach) assertFoldNumericMetrics(metrics, gateOptions);
      samples.push({
        fp,
        elapsedMs: performance.now() - started,
        metrics,
      });
    }
    const result = {
      ok: true,
      modelPath,
      iterationsPerStep,
      samples,
      maxEdgeStrain: Math.max(...samples.map((row) => row.metrics.maxEdgeStrain)),
      maxResidualDeg: Math.max(...samples.map((row) => Number(row.metrics.maxResidualDeg) || 0)),
      maxFacetBend: Math.max(...samples.map((row) => Number(row.metrics.maxFacetBend) || 0)),
      maxFaceStrain: Math.max(...samples.map((row) => Number(row.metrics.maxFaceStrain) || 0)),
    };
    result.summary = foldNumericGateSummary(result);
    return result;
  }

  async step(iterations) {
    return this.#sendWorker({ type: "step", iterations });
  }

  /**
   * Generic mechanics/geometry param update (A2 parity with the browser's
   * playgroundAPI.applyParams). Sends a partial params object through the same
   * "rebuild" message the worker already merges onto its retained params — this
   * works identically for parametric sheets (buildModel) and imported documents
   * (rebuildDocumentModel), since both merge `{...params, ...rawParams}` (see
   * playground_worker.js normalizeParams / rebuildDocumentModel). No full-params
   * snapshot is required; a bare `{axialStiffness: 1000}` is sufficient.
   */
  async applyParams(partial = {}, options = {}) {
    const message = {
      type: "rebuild",
      source: options.source || "mechanics",
      params: { ...partial },
      preservePositions: options.preservePositions !== false,
      initialState: options.initialState || "auto",
    };
    if (options.iterations !== undefined) message.iterations = options.iterations;
    await this.#sendWorker(message);
    return this.getState();
  }

  /** Stiffness-only convenience wrapper (parity with playgroundAPI.setStiffness). */
  async setStiffness(partial = {}) {
    const stiffness = {};
    if (partial.axialStiffness != null) stiffness.axialStiffness = partial.axialStiffness;
    if (partial.creaseStiffness != null) stiffness.creaseStiffness = partial.creaseStiffness;
    if (partial.facetStiffness != null) stiffness.facetStiffness = partial.facetStiffness;
    return this.applyParams(stiffness);
  }

  async reset(foldPercent = 0, initialState = "open") {
    return this.#sendWorker({ type: "reset", params: foldParams(foldPercent), initialState });
  }

  _driveResult(edgeAddress, resolvedEdge, requestedDeg, state) {
    const view = this.getState();
    const requestedKey = canonicalEdgeKey(resolvedEdge?.canonical);
    const requestedId = resolvedEdge?.id != null ? String(resolvedEdge.id) : String(edgeAddress);
    const edge = (view.address?.edges || []).find((row) => (
      row.id === requestedId
      || (requestedKey && canonicalEdgeKey(row.canonical) === requestedKey)
    ));
    if (!edge) throw new Error(`drive result missing edge address: ${requestedId}`);
    if (edge.hingeIndex == null || !Number.isFinite(Number(edge.thetaDeg))) {
      throw new Error(`edge address is not a live simulation hinge: ${requestedId}`);
    }
    const realisedDeg = Number(edge.thetaDeg);
    const residualDeg = wrapDeg(realisedDeg - requestedDeg);
    return {
      ok: true,
      edgeAddress: edge.id,
      requestedDeg,
      realisedDeg,
      residualDeg,
      branchId: branchIdFromHinges(state?.hinges || []),
      energy: Number(state?.energy),
      converged: driveConverged(state),
    };
  }

  /** Flip M/V or set target angle on a crease, addressed by semantic edge id. */
  async editEdge(edgeAddress, operation = "flip", value = null, iterations) {
    const resolvedEdge = this._resolveEdge(edgeAddress);
    if (operation === "drive") {
      const requestedDeg = Number(value);
      if (!Number.isFinite(requestedDeg)) throw new Error("drive target angle must be finite");
      const message = { type: "editEdge", operation: "setTargetAngle", edge: resolvedEdge, targetFoldAngleDeg: requestedDeg };
      if (iterations !== undefined) message.iterations = iterations;
      const state = await this.#sendWorker(message);
      return this._driveResult(edgeAddress, resolvedEdge, requestedDeg, state);
    }

    const message = { type: "editEdge", operation, edge: resolvedEdge };
    if (value !== null && value !== undefined) message.targetFoldAngleDeg = value;
    if (iterations !== undefined) message.iterations = iterations;
    return this.#sendWorker(message);
  }

  async undoEdit() { return this.#sendWorker({ type: "undoEdit" }); }
  async redoEdit() { return this.#sendWorker({ type: "redoEdit" }); }

  /** Pin nodes. Accepts [{id|node, axes}] — semantic vertex ids resolved to canonical. */
  async setAnchors(anchors, anchorVersion) {
    let resolved = anchors;
    if (Array.isArray(anchors)) {
      resolved = anchors.map((a) => ({ node: this._resolveNode(a.id ?? a.node), axes: a.axes }));
    }
    const message = { type: "setAnchors", anchors: resolved };
    if (anchorVersion !== undefined) message.anchorVersion = anchorVersion;
    return this.#sendWorker(message);
  }

  /** Drag a node to a 3D position, addressed by semantic vertex id (or canonical int). */
  async drag(nodeAddress, position, iterations) {
    return this.#sendWorker({ type: "drag", node: this._resolveNode(nodeAddress), position, iterations });
  }

  async release(iterations) { return this.#sendWorker({ type: "release", iterations }); }

  async foldWeldClose(options = {}) {
    const stageA = await this.#sendWorker({ type: "foldWeldClose", ...options });
    if (stageA?.type === "foldWeldClose:error") {
      throw new Error(stageA.message || "foldWeldClose stage A failed");
    }
    if (stageA?.type !== "foldWeldClose:stageA") {
      throw new Error(`foldWeldClose expected stageA, got ${stageA?.type}`);
    }
    const stageB = await this.receive();
    if (stageB?.type === "foldWeldClose:error") {
      throw new Error(stageB.message || "foldWeldClose stage B failed");
    }
    if (stageB?.type !== "foldWeldClose:stageB") {
      throw new Error(`foldWeldClose expected stageB, got ${stageB?.type}`);
    }
    return { stageA, stageB };
  }

  /**
   * The external read surface. Returns the raw worker state (internal fields kept
   * for backward compat) augmented with `address`: the semantic-id contract.
   */
  getState() {
    if (!this._lastState) throw new Error("no state yet; load a model first");
    const state = this._lastState;
    let address;
    try {
      // Authoritative path: C1's weld-stable, alias-aware external address. Since
      // address.mjs gained live-anchor priority (RainyTuring, 29/29), buildExternalAddress
      // already surfaces the worker's effective pins from snapshot.anchors — no override.
      address = buildExternalAddress(state, extractTypedModel(state.playgroundModel));
      if (address.source == null) address.source = "c1"; // S2 builder marker
      // anchorMode (user vs default) is worker metadata, not part of the address
      // builder's contract; surface it as a small B-session augmentation.
      address.anchorMode = state.anchorMode ?? null;
      // S1: the two numbering systems (C1 recompute vs the worker's actual canonical
      // indexing of positions/hinges) must agree, or positions are silently wrong and
      // parity stays green on the same error (CLAUDE #8, API edition). Loud fail.
      assertAddressWorkerConsistency(state, address, this._loadedPayload?.model?.original_to_canonical ?? null);
    } catch (error) {
      if (error && error.__s1) throw error; // never swallow a real divergence
      // Fallback: local builder (e.g. payloads not in playground_v1 schema).
      const book = buildAddressBook(state);
      const { _idToCanonical, _edgeIdToSelector, ...rest } = book;
      address = rest;
      address.source = "fallback"; // S2: distinguishable from the c1 alias-aware path
    }
    // R1 (NobleEuler): surface the basin discriminator + completion signals at the
    // top level so the HEADLESS getState has the SAME shape as the browser
    // playgroundAPI.getState() (A1 parity). branchId reuses the existing
    // branchIdFromHinges() (sign-set over simulation-hinge dihedrals, 5° flat
    // deadband='0') — byte-identical to the browser's driveMockBranch and the drive
    // seam's id. converged = the worker step's solver settled flag; pending = a
    // worker request is in flight (always false here since send() awaits completion,
    // but surfaced for shape parity with the browser). Pure description — no
    // semantics change; the raw worker fields are still spread untouched.
    return {
      ...state,
      address,
      branchId: branchIdFromHinges(state?.hinges || []),
      converged: driveConverged(state),
      pending: Boolean(this._pending),
      // PLAN_self_intersection_contact P3 (A1 parity): null until checkSelfIntersections()
      // has been called at least once for the current state; see that method's doc for why
      // headless has no automatic settle-edge trigger the way the browser does.
      selfIntersections: this._lastSelfIntersections,
      // ⑫ 共同注視 (B): same `ui` shape as the browser playgroundAPI.getState() (A1
      // parity). The headless session has no pointer/selection UI, so these are
      // always empty/null — but a co-gaze reader consuming both surfaces can rely on
      // the field always being present rather than branching on which session it is.
      ui: { selectedNodes: [], selectedEdges: [], selectedFaces: [], hover: null },
    };
  }

  /** Flat CP read surface, byte-compatible with the browser's selectable geometry. */
  getCpLines() {
    // The raw loaded document retains model.triangles + flat dev coordinates;
    // worker state may omit those structural CP fields after normalization.
    const payload = this._loadedPayload || this._lastState?.playgroundModel;
    if (!payload) throw new Error("no state yet; load a model first");
    const pattern = cpPatternFromPayload(payload);
    const selectable = cpSelectableGeometry(pattern);
    return {
      mode: false,
      dirty: false,
      readOnly: Boolean(payload?.interaction_hints?.welded_closed),
      readOnlyReason: payload?.interaction_hints?.welded_closed ? "welded_cp_read_only" : null,
      unavailableReason: null,
      seamEdgeIds: [],
      operations: [],
      preview: null,
      vertices: selectable.vertices,
      faces: selectable.faces,
      lines: cpLinesFromPattern(pattern).map((line) => ({ ...line, vertexIds: line.vertexIds.slice() })),
    };
  }

  snapEvents() { return this._snapEvents.slice(); }

  /** True only if a real Chrome view is attached. Headless sessions are always false. */
  get chromeAttached() { return this._chromeAttached; }

  async close() {
    let workerError = null;
    if (!this._closed) {
      this._closed = true;
      try { await this.#worker.terminate(); } catch (error) { workerError = error; }
    }
    const closeOwnedStore = this.#ownedStoreClose;
    this.#ownedStoreClose = null;
    if (closeOwnedStore) await closeOwnedStore();
    if (workerError) throw workerError;
  }

  static async createEphemeral(options = {}) {
    const session = new HeadlessSession({ authorityMode: true, runtimeContext: "ephemeral-headless" });
    try {
      const ephemeral = await createEphemeralStoreClient({
        ...options,
        runtimeDispatcher: (descriptor, args, context) => session.#dispatchRegistryRuntime(descriptor, args, context),
      });
      session.#attachStoreClient(ephemeral.client, () => ephemeral.close());
      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  }
}

export async function createSession(options) {
  return new HeadlessSession(options);
}

export async function createEphemeralSession(options = {}) {
  return HeadlessSession.createEphemeral(options);
}

export { buildAddressBook, canonicalEdgeKey, foldParams, DEFAULT_PARAMS, assertAddressWorkerConsistency };
