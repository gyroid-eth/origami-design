import { makeMiuraSheet } from "./sheetgen.js";
import {
  modelFromCanonical,
  modelFromFold,
  solve,
  components,
  hingeDiagnostics,
  integrity,
  signedDihedral,
  barStrains,
  analyticGradientFull,
  normalizeLinearConstraints,
  projectLinearConstraintsToFreeDofs,
  enforceLinearConstraintPositions,
} from "./solver.js";
import { relax, foldDriveRamp, FoldDriveCrumpleError } from "./dynamics.mjs";
import { deriveSeamWeldPairs, deriveSeamWeldPairsFromEdges } from "./seam_derive.mjs";
import { runtimeRestAngleForHinge } from "./runtime_rest.mjs";
import { countSelfIntersections } from "./geometry_contact.js";
import {
  applySymmetryBreakNudge,
  attachSoftSprings,
  computeSoftSpringForces,
  createSoftSpringState,
  detachSoftSprings,
  forcesToFlatArray,
  getSpringState,
  setSoftSpringContraction,
  setSoftSpringPairs,
  setSoftSpringTension,
  softSpringPairDistances,
} from "./playground_soft_spring.js";
import {
  defaultProgressFromPlaygroundPayload,
  defaultAnchorsFromPlaygroundPayload,
  effectiveAnchors,
  flatFoldLockActive,
  flatFoldPositions,
  foldPercentToFoldDepth,
  foldPercentToRestAngleDeg,
  nearFlatBlend,
  normalizeFoldProgress,
  normalizeAnchors,
  normalizePinAxes,
  PIN_AXES,
  openFoldLockActive,
} from "./playground_core.js";
import { createWorkerAuthorityGate } from "./store/worker_authority.mjs";
import { assertWorkerMessageHandlerCoverage, workerMessageDescriptor } from "./worker_message_protocol.js";
import { applyTopologyWeld } from "./store/reducers/topology_weld.mjs";
import { createRuntimeActuationRegistry } from "./store/runtime_actuation_registry.mjs";

const workerAuthority = createWorkerAuthorityGate();
let runtimeActuationRegistry = null;
const nativeWorkerPostMessage = self.postMessage.bind(self);
self.postMessage = (message, transfer) => {
  const stamped = workerAuthority.stamp(message);
  if (transfer === undefined) return nativeWorkerPostMessage(stamped);
  return nativeWorkerPostMessage(stamped, transfer);
};

let gpuFoldToSettle = null;
let gpuFoldIncrementalToSettle = null;
let gpuCreateLiveFoldSession = null;
let gpuFoldLoadError = null;
let gpuFoldForceCpu = false;
try {
  const gpuDriver = await import("./gpu_fold_driver.mjs");
  gpuFoldToSettle = gpuDriver.foldToSettle;
  gpuFoldIncrementalToSettle = gpuDriver.foldIncrementalToSettle;
  gpuCreateLiveFoldSession = gpuDriver.createLiveFoldSession;
} catch (error) {
  gpuFoldLoadError = error?.message || String(error);
}

const DEFAULT_PARAMS = {
  rows: 3,
  cols: 3,
  a: 1.0,
  b: 1.2,
  angleDeg: 60.0,
  foldPercent: 0.75,
  foldDepth: foldPercentToFoldDepth(0.75),
  restAngleDeg: foldPercentToRestAngleDeg(0.75),
  axialStiffness: 30.0,
  creaseStiffness: 0.9,
  facetStiffness: 0.9,
  discretization: "single",
  iterationsPerStep: 24,
};

function finiteStiffnessValue(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function stiffnessParamsFromPayload(payload, fallback = DEFAULT_PARAMS) {
  const params = {
    axialStiffness: Number(fallback.axialStiffness ?? DEFAULT_PARAMS.axialStiffness),
    creaseStiffness: Number(fallback.creaseStiffness ?? DEFAULT_PARAMS.creaseStiffness),
    facetStiffness: Number(fallback.facetStiffness ?? DEFAULT_PARAMS.facetStiffness),
  };
  const stiffness = payload?.stiffness;
  if (!stiffness || typeof stiffness !== "object") return params;
  const axial = finiteStiffnessValue(stiffness.axial ?? stiffness.axialStiffness ?? stiffness.axial_stiffness);
  const crease = finiteStiffnessValue(stiffness.crease ?? stiffness.creaseStiffness ?? stiffness.crease_stiffness);
  const facet = finiteStiffnessValue(stiffness.facet ?? stiffness.facetStiffness ?? stiffness.facet_stiffness);
  if (axial != null) params.axialStiffness = axial;
  if (crease != null) params.creaseStiffness = crease;
  if (facet != null) params.facetStiffness = facet;
  return params;
}

function stiffnessScale(active, base, key) {
  const current = finiteStiffnessValue(active?.[key]);
  const reference = finiteStiffnessValue(base?.[key]);
  return current != null && reference != null ? current / reference : 1.0;
}

let params = { ...DEFAULT_PARAMS };
let modelSource = "sheet";
// R2-A positive allowlist for adaptive-critical damping (fail-closed): true ONLY when the
// current model was produced by the parametric plain-Miura generator (buildModel, defect-free
// smooth monotone fold). Cleared for any loaded payload / checkpoint restore. The L2051
// sheet-fold relax enables adaptive-critical only when this is true (in addition to
// familyTargetActive) so a future parametric-DEFECT (multistable) sheet — which is content-
// indistinguishable from a clean sheet (the beta product has flat_singular_rest=true / no
// bistability marker) — can never silently receive the over-damping lever. See H1 audit.
// Initialized FALSE (fail-closed): only buildModel flips it true, and the worker bootstraps via
// buildModel(DEFAULT_PARAMS) before any relax runs, so the parametric sheet still gets adaptive.
let sheetIsSmoothMonotone = false;
// MVP-b (fail-closed): TRUE only for a LOADED plain developable that folds from flat toward the ±180
// flat-fold singularity and has NO snap/bistable/welded/compliant interaction. Such a model is folded
// via the generic clean-fold driver (fold target capped to FLAT_FOLD_CAP + dynamics.foldDriveRamp
// continuation) instead of a one-shot rest-spring relax. Snap/Kresling/beta-snap-lock (push_candidates),
// welded-closed, compliant, and the parametric sheet (buildModel) all leave this false. Set only in
// loadPlaygroundPayload; cleared by buildModel / restoreEditCheckpoint.
let importedDevelopableFold = false;
let lastEffectiveFoldProgress = null;     // model-build fold target after the FLAT_FOLD_CAP clamp (observability)
let lastFoldDriveResult = null;           // { rampSteps, maxFacetBendDeg, maxBarStrain, verified } from foldDriveRamp
let lastRealizedFoldProgress = null;       // realised imported-developable target represented by current positions
let foldFrameStreamingEnabled = false;     // per-message opt-in: live GPU fold frames before final state
let foldFrameStreamingMinIntervalMs = 15;  // default app throttle; harnesses may lower explicitly
let gpuLiveFoldSession = null;             // live preview only; final correctness remains gpu_fold_driver batch
let gpuLiveFoldSignature = null;
let lastLiveFoldResult = null;
let importedFoldInfeasible = null;         // safe-aborted imported target; blocks follow-up CPU postStep loops until target changes
let lastRuntimeRestCommit = null;
let loadedPayload = null;
let loadedModelTemplate = null;
let loadedDefaultProgress = 1.0;
let playgroundModel = null;
let creaseRepresentation = "simple";
let creaseRepresentationAllowed = ["simple"];
// Parametric Miura sheets expose a family-consistent target model; realised
// coordinates still come only from the generic dynamics.relax() path.
let sheetHingeFamilies = null;
let fold = null;
let model = null;
let positions = null;
let flatTarget = null;
let defaultAnchors = [];
let userAnchorSeed = [];
let userAnchors = null;
let anchorVersion = 0;
let internalNodes = [];
let dragConstraint = null;
let lastResult = null;
let relaxRunCount = 0;
let editHistory = [];
let editRedoStack = [];
let snapSession = null;
let snapEventCount = 0;
let lastSnapEvent = null;
const DEFAULT_SOFT_SPRING_PARAMS = Object.freeze({
  tension: 0,
  stiffness: 1,
  targetLength: 0,
  contraction: 0,
  maxForce: 200,
});
let softSpringState = createSoftSpringState({
  attached: false,
  // contraction is the primary reel-in control (0 = full rest-length gap, 1 = rest
  // length pulled in to targetLength/0): default 0 so attach() starts with slack,
  // then the caller ramps contraction toward 1 to close the gap.
  params: DEFAULT_SOFT_SPRING_PARAMS,
});

function resetSoftSpringForModelReplacement() {
  softSpringState = createSoftSpringState({
    attached: false,
    params: DEFAULT_SOFT_SPRING_PARAMS,
    pairs: [],
  });
}

function softSpringTopologyKey(source = model) {
  if (!source) return null;
  const bars = (source.bars || []).map((bar) => `${Number(bar.i)},${Number(bar.j)}`).join(";");
  const triangles = (source.triangles || []).map((triangle) => Array.from(triangle, Number).join(",")).join(";");
  return `${Number(source.nodeCount)}|${bars}|${triangles}`;
}
// Structural identity of a soft-spring pair endpoint spec, independent of restLength/
// attached/force-tuning fields. Used to decide whether a re-attach with the same pair
// id still refers to the SAME node/edge endpoints (inherit restLength) or has been
// reused for a structurally different pair (must get a fresh restLength instead).
function softSpringPairReferenceKey(pair) {
  return JSON.stringify({
    edges: pair?.edges ?? null,
    edgeA: pair?.edgeA ?? null,
    edgeB: pair?.edgeB ?? null,
    nodes: pair?.nodes ?? null,
    nodeA: pair?.nodeA ?? null,
    nodeB: pair?.nodeB ?? null,
    a: pair?.a ?? null,
    b: pair?.b ?? null,
    from: pair?.from ?? null,
    to: pair?.to ?? null,
    edgeIds: pair?.edgeIds ?? null,
  });
}

// Structural fix (weld correctness): a seam pair expressed as two boundary EDGES
// (`pair.edges = [edgeA, edgeB]`) previously anchored the spring to the EDGE
// MIDPOINTS. Midpoints touching does not mean the individual corresponding nodes
// touch (tests/test_weld_structure.mjs quantified a ~6x residual endpoint gap vs
// midpoint gap on a real folded seam) — a weld needs the actual node pairs to
// coincide. Expand each edge-pair into its two corresponding NODE-to-node springs,
// reusing seam_derive.mjs's deriveSeamWeldPairs — the parent-ruled single home for
// folded-proximity node correspondence (worker must not reimplement this rule
// inline; same function already backs foldWeldClose's own node-pair resolution).
// Pairs already expressed as node pairs (`pair.nodes`) pass through unchanged.
//
// A seam is often a CHAIN of adjacent boundary edges (e.g. a waterbomb zipper),
// where consecutive edge-pairs share an endpoint node. deriveSeamWeldPairs resolves
// each edge-pair's own two node-correspondences independently and — checked directly
// against this fixture — agrees with its neighbors on a shared node's target (no
// contradictory double-booking). But because the SAME physical node-to-node joint is
// then derived twice (once from each of its two neighboring edge-pairs), a naive
// expansion creates two separate spring entries for that one joint — doubling its
// effective pull force relative to non-shared joints and unevenly stretching the
// mesh at the transition (measured: 19.8% seam-adjacent bar strain despite a
// near-zero average endpoint gap). Deduplicate by the resolved node pair (order-
// independent) so each physical joint gets exactly one spring.  The dedup must run
// after ALL inputs have node endpoints: UI-authored pairs already carry both
// `edges` and `nodes`, so limiting it to edges-only expansion lets duplicate shared
// joints pass through and doubles their force.
function softSpringResolvedNodePair(pair) {
  let refs = null;
  if (Array.isArray(pair?.nodes) && pair.nodes.length === 2) refs = pair.nodes;
  else if (pair?.nodeA !== undefined && pair?.nodeB !== undefined) refs = [pair.nodeA, pair.nodeB];
  else if (pair?.a !== undefined && pair?.b !== undefined) refs = [pair.a, pair.b];
  else if (pair?.from !== undefined && pair?.to !== undefined) refs = [pair.from, pair.to];
  else if (Array.isArray(pair) && pair.length === 2) refs = pair;
  if (!refs) return null;
  const a = Number(refs[0]);
  const b = Number(refs[1]);
  return Number.isInteger(a) && a >= 0 && Number.isInteger(b) && b >= 0 ? [a, b] : null;
}

function softSpringJointKey(pair) {
  const nodes = softSpringResolvedNodePair(pair);
  return nodes ? nodes.slice().sort((a, b) => a - b).join(",") : null;
}

function expandSeamPairsToNodeEndpoints(pairs, currentPositions) {
  const flatPositions = Array.from(currentPositions || []);
  const candidates = [];
  for (const [pairIndex, pair] of (pairs || []).entries()) {
    const edges = pair?.edges;
    if (!softSpringResolvedNodePair(pair)
      && Array.isArray(edges) && edges.length === 2
      && Array.isArray(edges[0]) && Array.isArray(edges[1])) {
      const derivedNodePairs = deriveSeamWeldPairs(edges[0], edges[1], flatPositions);
      const { edges: _omitEdges, ...rest } = pair;
      for (const nodePair of derivedNodePairs) {
        candidates.push({
          pair: { ...rest, nodes: nodePair },
          derived: true,
          sourceId: pair.id ?? `seam${pairIndex}`,
        });
      }
    } else {
      candidates.push({ pair, derived: false, sourceId: null });
    }
  }

  const seenJoints = new Set();
  const out = [];
  let derivedIndex = 0;
  for (const candidate of candidates) {
    const jointKey = softSpringJointKey(candidate.pair);
    if (jointKey && seenJoints.has(jointKey)) continue;
    if (jointKey) seenJoints.add(jointKey);
    out.push(candidate.derived
      ? { ...candidate.pair, id: `${candidate.sourceId}#${derivedIndex++}` }
      : candidate.pair);
  }
  return out;
}

// Observability wrapper around playground_soft_spring.getSpringState(): the module's
// own state snapshot only carries restLength (set once on attach), so an external
// reader has no way to see how far a pair has actually contracted. This adds the
// live currentLength per pair (from current positions) and a top-level maxGap/meanGap
// over currently-active pairs, without duplicating the module's force/geometry math.
function softSpringObservabilityState(state, currentPositions) {
  const base = getSpringState(state);
  if (base.pairs.length === 0 || !currentPositions || currentPositions.length === 0) {
    return { ...base, maxGap: null, meanGap: null, warnings: [] };
  }
  const distances = softSpringPairDistances({ pairs: base.pairs, positions: currentPositions });
  const activeGaps = [];
  base.pairs = base.pairs.map((pair, index) => {
    const currentLength = Number.isFinite(distances[index]?.length) ? distances[index].length : null;
    if (base.attached === true && pair.attached !== false && Number.isFinite(currentLength)) {
      activeGaps.push(currentLength);
    }
    return { ...pair, currentLength };
  });
  return {
    ...base,
    maxGap: activeGaps.length ? Math.max(...activeGaps) : null,
    meanGap: activeGaps.length ? activeGaps.reduce((sum, value) => sum + value, 0) / activeGaps.length : null,
    warnings: distances
      .filter((distance) => distance?.warning)
      .map((distance) => ({
        pairIndex: distance.index,
        pairId: distance.id,
        ...distance.warning,
      })),
  };
}

const EDIT_HISTORY_LIMIT = 80;
const SNAP_SIGN_EPS_DEG = 4.0;
const SNAP_CONFIG_TOL_FRACTION = 0.015;
const SNAP_CONFIG_TOL_MIN = 1.0e-3;
const SNAP_ENERGY_DROP_ABS = 1.0;
const SNAP_ENERGY_DROP_FACTOR = 10.0;
const RELEASE_RELAX_GRAD_TOLERANCE = 1.0e-2;
const RELEASE_RELAX_MAX_PASSES = 36;
const RELEASE_RELAX_STAGNANT_PASSES = 3;
const RELEASE_RELAX_MIN_DROP = 1.0e-4;
const RELEASE_RELAX_REL_DROP = 1.0e-8;
const SHEET_COHERENT_SEED_FRACTION = 0.01;
// MVP-b generic clean-fold driver (imported developables). A single-layer bar-hinge cannot represent the
// fully-flat ±180 fold (degenerate co-planar overlap), so foldProgress=1.0 of a ±180-target imported
// FOLD is an unreachable singularity that crumples (de-risk: fp<=0.98 clean / fp=1.0 the only crumple,
// size-independent). So the imported developable fold target is capped just below the singularity, and
// the fold is driven by dynamics.foldDriveRamp (self-verifying creasePercent continuation) instead of a
// one-shot rest-spring relax (which crumples large frustrated sheets).
const FLAT_FOLD_CAP = 0.97;
const IMPORTED_DEVELOPABLE_SINGULAR_DEG = 150.0; // crease rest must target the ±180 regime to be capped+driven
const IMPORTED_DEVELOPABLE_FLAT_TOL = 1.0e-3;    // thinnest-axis range / span: flat-developable detector
const RUNTIME_FOLDWELD_PRESEAM_GAP_REL_LIMIT = 0.55;
const RUNTIME_FOLDWELD_STAGE_A_GAP_REL_LIMIT = 0.35;
const RUNTIME_FOLDWELD_REST_ENERGY_TOL_PER_NODE = 1.0e-5;
// Post-relax stage-B acceptance: max |bar strain| (fraction) the welded solve may
// leave before we refuse to promote. Isometric closures (tube/cone) land ~0; the
// 2026-07-11 earwig over-gap weld would have shown tens of % here.
const RUNTIME_FOLDWELD_STAGE_B_MAX_BAR_STRAIN = 0.05;
const SHEET_RAMP_STEP = 0.05;
const SHEET_TARGET_CACHE_LIMIT = 24;
const SHEET_TARGET_ENERGY_TOL = 3.0e-4;
const SHEET_TARGET_FIXED_POINT_PASSES = 16;
const SHEET_TARGET_AXIAL_STIFFNESS = 50.0;
const SHEET_TARGET_ZIGZAG_STIFFNESS = 0.05;
const SHEET_TARGET_FACET_STIFFNESS = 5.0;
const SHEET_RELAX_RESIDUAL_STOP_DEG = 0.5;
const SHEET_RELAX_RESIDUAL_STOP_EVERY = 250;
const SHEET_SETTLED_MAX_CREASE_RESIDUAL_DEG = SHEET_RELAX_RESIDUAL_STOP_DEG;
const SHEET_SETTLED_MAX_FACET_BEND_DEG = 2.0;
const SHEET_SETTLED_MAX_BAR_STRAIN = 1.0e-2;
const SHEET_SETTLED_MAX_ENERGY = 2.0e-2;
const SHEET_SETTLED_MAX_GRADIENT = 1.0e-4;

const sheetTargetCache = new Map();

function clamp01(value) {
  return Math.max(0, Math.min(1, Number(value)));
}

function clampInt(value, low, high) {
  return Math.max(low, Math.min(high, Math.round(Number(value))));
}

function cleanAnchors(values) {
  if (!model) return [];
  return normalizeAnchors(values, model.nodeCount);
}

function resetSnapDetector() {
  snapSession = null;
  lastSnapEvent = null;
}

function normalizeParams(raw = {}) {
  const next = { ...params, ...raw };
  next.rows = clampInt(next.rows, 1, 7);
  next.cols = clampInt(next.cols, 1, 7);
  next.a = Math.max(0.1, Number(next.a));
  next.b = Math.max(0.1, Number(next.b));
  next.angleDeg = Math.max(25, Math.min(80, Number(next.angleDeg)));
  const rawProgress = raw.foldPercent
    ?? raw.fold_percent
    ?? raw.foldProgress
    ?? raw.fold_progress
    ?? raw.restDepth
    ?? raw.rest_depth;
  next.foldPercent = clamp01(
    rawProgress
      ?? next.foldPercent
      ?? next.fold_percent
      ?? next.foldProgress
      ?? next.fold_progress
      ?? next.restDepth
      ?? next.rest_depth
      ?? (Number(next.restAngleDeg) / 178.0),
  );
  next.foldProgress = next.foldPercent;
  next.restDepth = next.foldPercent;
  const rawHasFoldPercent = rawProgress != null;
  next.restAngleDeg = rawHasFoldPercent && raw.restAngleDeg == null
    ? foldPercentToRestAngleDeg(next.foldPercent)
    : Math.max(0, Math.min(178, Number(next.restAngleDeg ?? foldPercentToRestAngleDeg(next.foldPercent))));
  next.foldDepth = rawHasFoldPercent && raw.foldDepth == null
    ? foldPercentToFoldDepth(next.foldPercent)
    : Math.max(0, Math.min(0.75, Number(next.foldDepth)));
  next.axialStiffness = Math.max(0.1, Number(next.axialStiffness));
  next.creaseStiffness = Math.max(0.01, Number(next.creaseStiffness));
  next.facetStiffness = Math.max(0.01, Number(next.facetStiffness));
  next.iterationsPerStep = clampInt(next.iterationsPerStep, 1, 40);
  next.discretization = next.discretization === "x" ? "x" : "single";
  return next;
}

function nodeIndex(row, col) {
  return row * (params.cols + 1) + col;
}

function computeAnchors() {
  const bottomLeft = nodeIndex(0, 0);
  return bottomLeft < model.nodeCount ? [{ node: bottomLeft, axes: PIN_AXES.full.slice() }] : [];
}

function computeInternalNodes() {
  return Array.from({ length: model.nodeCount }, (_, node) => node);
}

function cloneJson(value) {
  return value == null ? null : JSON.parse(JSON.stringify(value));
}

function modelEdgeKey(edge) {
  if (!Array.isArray(edge) || edge.length < 2) return null;
  const a = Number(edge[0]);
  const b = Number(edge[1]);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function positionsRmsDistance(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let total = 0.0;
  for (let index = 0; index < a.length; index += 1) total += (a[index] - b[index]) ** 2;
  return Math.sqrt(total / Math.max(a.length, 1));
}

function positionsMaxAbsDistance(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let out = 0.0;
  for (let index = 0; index < a.length; index += 1) out = Math.max(out, Math.abs(a[index] - b[index]));
  return out;
}

function modelSpan(values = positions) {
  if (!values?.length) return 1.0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < values.length; index += 3) {
    minX = Math.min(minX, values[index]);
    maxX = Math.max(maxX, values[index]);
    minY = Math.min(minY, values[index + 1]);
    maxY = Math.max(maxY, values[index + 1]);
    minZ = Math.min(minZ, values[index + 2]);
    maxZ = Math.max(maxZ, values[index + 2]);
  }
  return Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1.0);
}

function totalDriverIters(perStep = []) {
  return perStep.reduce((sum, row) => sum + (Number(row.iters) || 0), 0);
}

const IMPORTED_GPU_WALL_MS_SMALL = 15000;
const IMPORTED_GPU_WALL_MS_LARGE = 30000;
const IMPORTED_CPU_FALLBACK_NODE_LIMIT = 256;

function importedGpuWallMs(targetModel) {
  if (targetModel.nodeCount > IMPORTED_CPU_FALLBACK_NODE_LIMIT && targetModel.nodeCount < 1000) {
    return IMPORTED_GPU_WALL_MS_SMALL;
  }
  return IMPORTED_GPU_WALL_MS_LARGE;
}

function importedCpuFallbackAllowed(targetModel) {
  return targetModel.nodeCount <= IMPORTED_CPU_FALLBACK_NODE_LIMIT;
}

function importedFoldInfeasibleActive(targetProgress = importedTargetProgress()) {
  return importedFoldInfeasible
    && Number.isFinite(importedFoldInfeasible.targetProgress)
    && Math.abs(targetProgress - importedFoldInfeasible.targetProgress) <= 1.0e-9;
}

function importedInfeasibleNoopResult(targetModel, targetProgress) {
  const pos = new Float64Array(positions);
  const c = components(targetModel, pos);
  return {
    positions: pos,
    converged: false,
    success: false,
    iterations: 0,
    energy: c.axial + c.crease + c.facet_bend,
    components: c,
    gradientRms: Infinity,
    gradientNorm: Infinity,
    damping: "adaptive-critical",
    driver: "gpu_fold_driver",
    gpuMode: importedFoldInfeasible?.mode || "full",
    gpuFoldFailed: true,
    foldInfeasible: true,
    targetProgress,
  };
}

function finiteMedian(values) {
  const clean = values.filter((value) => Number.isFinite(value)).slice().sort((a, b) => a - b);
  if (clean.length === 0) return 0.0;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : 0.5 * (clean[mid - 1] + clean[mid]);
}

function creaseSignRows(sourcePositions = positions) {
  return hingeDiagnostics(model, sourcePositions)
    .filter((row) => row.kind !== "facet_bend")
    .map((row) => {
      let sign = 0;
      if (row.thetaDeg > SNAP_SIGN_EPS_DEG) sign = 1;
      if (row.thetaDeg < -SNAP_SIGN_EPS_DEG) sign = -1;
      return {
        index: row.index,
        edge: row.edge.slice(),
        sign,
        thetaDeg: row.thetaDeg,
        assignment: row.assignment,
      };
    });
}

function startSnapSession(constraints) {
  if (!model || !positions || snapSession) return;
  const energyNow = (() => {
    const c = components(model, positions);
    return c.axial + c.crease + c.facet_bend;
  })();
  snapSession = {
    id: snapEventCount + 1,
    nodes: (constraints || []).map((constraint) => constraint.node),
    startPositions: new Float64Array(positions),
    startSigns: creaseSignRows(positions),
    previousEnergy: energyNow,
    recentDrops: [],
    emitted: false,
    span: modelSpan(positions),
  };
}

function flippedCreasesFromSession(currentSigns) {
  if (!snapSession) return [];
  const startByIndex = new Map(snapSession.startSigns.map((row) => [row.index, row]));
  return currentSigns.flatMap((row) => {
    const start = startByIndex.get(row.index);
    if (!start || start.sign === 0 || row.sign === 0 || row.sign !== -start.sign) return [];
    return [{
      index: row.index,
      edge: row.edge.slice(),
      fromSign: start.sign,
      toSign: row.sign,
      thetaDeg: row.thetaDeg,
      startThetaDeg: start.thetaDeg,
      assignment: row.assignment,
    }];
  });
}

function incidentFlippedCreases(flippedCreases) {
  if (!snapSession?.nodes?.length) return [];
  const nodes = new Set(snapSession.nodes);
  return flippedCreases.filter((row) => row.edge.some((node) => nodes.has(node)));
}

function referencePushSessionActive() {
  const pushNodes = (playgroundModel?.push_candidates || [])
    .map((candidate) => Number(candidate.node))
    .filter((node) => Number.isInteger(node));
  if (!pushNodes.length || !snapSession?.nodes?.length) return false;
  const pushSet = new Set(pushNodes);
  return snapSession.nodes.some((node) => pushSet.has(node));
}

function detectSnapEvent(state, phase, energyBefore) {
  if (!snapSession || !state || !positions) return null;
  const energyAfter = Number(state.energy);
  const energyDrop = Number.isFinite(energyBefore) && Number.isFinite(energyAfter) ? energyBefore - energyAfter : 0.0;
  const currentSigns = creaseSignRows(positions);
  const flippedCreases = flippedCreasesFromSession(currentSigns);
  const incident = incidentFlippedCreases(flippedCreases);
  const configDistance = positionsRmsDistance(snapSession.startPositions, positions);
  const configTol = Math.max(SNAP_CONFIG_TOL_MIN, snapSession.span * SNAP_CONFIG_TOL_FRACTION);
  const wellChanged = phase === "release" && configDistance > configTol;
  if (snapSession.emitted) {
    if (phase === "release" && lastSnapEvent) {
      lastSnapEvent = {
        ...lastSnapEvent,
        configDistance,
        configTolerance: configTol,
        wellChanged,
        layers: { ...lastSnapEvent.layers, wellChange: wellChanged },
      };
    }
    return null;
  }
  const baselineDrop = Math.max(SNAP_ENERGY_DROP_ABS, finiteMedian(snapSession.recentDrops) * SNAP_ENERGY_DROP_FACTOR);
  const energyDropLayer = energyDrop > baselineDrop;
  const realCreaseCount = snapSession.startSigns.filter((row) => row.sign !== 0).length;
  const flipThreshold = Math.max(2, Math.ceil(realCreaseCount * 0.5));
  const signFlipLayer = flippedCreases.length >= flipThreshold;
  const referencePushLayer = referencePushSessionActive() && phase === "release" && wellChanged;
  const shouldEmit = (signFlipLayer && (energyDropLayer || wellChanged)) || referencePushLayer;
  snapSession.recentDrops.push(Math.max(0, Math.abs(energyDrop)));
  if (snapSession.recentDrops.length > 9) snapSession.recentDrops.shift();
  if (!shouldEmit) return null;
  snapSession.emitted = true;
  snapEventCount += 1;
  lastSnapEvent = {
    type: "snap",
    snapId: snapEventCount,
    phase,
    nodes: snapSession.nodes.slice(),
    flippedCreases,
    incidentFlippedCreases: incident,
    dE: energyDrop,
    energyBefore,
    energyAfter,
    energyDropThreshold: baselineDrop,
    configDistance,
    configTolerance: configTol,
    wellChanged,
    layers: {
      signFlip: signFlipLayer,
      energyDrop: energyDropLayer,
      wellChange: wellChanged,
      referencePush: referencePushLayer,
    },
  };
  return lastSnapEvent;
}

function postState(state, snapEvent = null) {
  if (snapEvent) self.postMessage(snapEvent);
  self.postMessage(state);
}

function postFoldFrame(framePositions, foldProgress, meta = {}) {
  const positionsOut = framePositions instanceof Float32Array
    ? framePositions
    : Float32Array.from(framePositions || []);
  const message = {
    type: "foldFrame",
    requestId: meta.requestId ?? null,
    positions: positionsOut,
    foldProgress,
    iters: Number.isFinite(meta.iters) ? meta.iters : null,
    source: meta.source || null,
    liveDampingEnabled: meta.liveDampingEnabled === true,
    frameSteps: Number.isFinite(meta.frameSteps) ? meta.frameSteps : null,
    frameCount: Number.isFinite(meta.frameCount) ? meta.frameCount : null,
  };
  try {
    self.postMessage(message, [positionsOut.buffer]);
  } catch {
    self.postMessage(message);
  }
}

async function withFoldFrameStreaming(enabled, fn, minIntervalMs = 15) {
  const previous = foldFrameStreamingEnabled;
  const previousMinIntervalMs = foldFrameStreamingMinIntervalMs;
  foldFrameStreamingEnabled = Boolean(enabled);
  foldFrameStreamingMinIntervalMs = Math.max(0, Number(minIntervalMs) || 0);
  try {
    return await fn();
  } finally {
    foldFrameStreamingEnabled = previous;
    foldFrameStreamingMinIntervalMs = previousMinIntervalMs;
  }
}

function cloneModelWithProgress(source, progress = 1.0, stiffnessParams = DEFAULT_PARAMS, baseStiffnessParams = DEFAULT_PARAMS) {
  const axialScale = stiffnessScale(stiffnessParams, baseStiffnessParams, "axialStiffness");
  const creaseScale = stiffnessScale(stiffnessParams, baseStiffnessParams, "creaseStiffness");
  const facetScale = stiffnessScale(stiffnessParams, baseStiffnessParams, "facetStiffness");
  return {
    ...source,
    positions0: new Float64Array(source.positions0),
    originalPositions: new Float64Array(source.originalPositions),
    originalToCanonical: Array.from(source.originalToCanonical || []),
    bars: source.bars.map((bar) => ({ ...bar, stiffness: bar.stiffness * axialScale })),
    hinges: source.hinges.map((hinge, index) => ({
      ...hinge,
      edge: hinge.edge.slice(),
      faceA: hinge.faceA.slice(),
      faceB: hinge.faceB.slice(),
      restAngle: runtimeRestAngleForHinge(hinge, index, {
        progress,
        representation: source.metadata?.representation,
      }),
      stiffness: hinge.stiffness * (hinge.kind === "facet_bend" ? facetScale : creaseScale),
    })),
    triangles: source.triangles.map((tri) => tri.slice()),
    weldPairs: source.weldPairs.map((pair) => pair.slice()),
    preweldGaps: source.preweldGaps.slice(),
    metadata: {
      ...source.metadata,
      fold_progress: progress,
      axial_stiffness: Number(stiffnessParams?.axialStiffness ?? source.metadata?.axial_stiffness ?? DEFAULT_PARAMS.axialStiffness),
      crease_stiffness: Number(stiffnessParams?.creaseStiffness ?? source.metadata?.crease_stiffness ?? DEFAULT_PARAMS.creaseStiffness),
      facet_stiffness: Number(stiffnessParams?.facetStiffness ?? source.metadata?.facet_stiffness ?? DEFAULT_PARAMS.facetStiffness),
    },
  };
}

// ---------------------------------------------------------------------------
// Parametric sheet target model.
//
// The worker no longer installs pre-folded special-case coordinates. It only builds a target
// rest-angle model, and all realised coordinates are produced by dynamics.relax().
// The unedited Miura sheet still needs a family-consistent target: scaling both
// crease families by one progress value is geometrically inconsistent and reproduces
// the old ~132 degree stall. Edited/imported documents keep their own target angles.
// ---------------------------------------------------------------------------

// Classify each crease hinge of a flat Miura template as axial (horizontal edge,
// same row: |dy|~0) or zigzag (rib edge spanning adjacent rows: |dy|~rowStep);
// facet_bend diagonals are "facet". Uses the FLAT template positions0 geometry, so
// it is independent of how the payload labelled families.
function classifySheetHinges(template) {
  const p0 = template.positions0;
  let maxDy = 0;
  for (const hinge of template.hinges) {
    if (hinge.kind === "facet_bend") continue;
    maxDy = Math.max(maxDy, Math.abs(p0[3 * hinge.edge[0] + 1] - p0[3 * hinge.edge[1] + 1]));
  }
  const threshold = Math.max(1.0e-6, maxDy * 0.5);
  return template.hinges.map((hinge) => {
    if (hinge.kind === "facet_bend") return "facet";
    const dy = Math.abs(p0[3 * hinge.edge[0] + 1] - p0[3 * hinge.edge[1] + 1]);
    return dy < threshold ? "axial" : "zigzag";
  });
}

function refreshSheetClassification() {
  sheetHingeFamilies = (modelSource === "sheet" && loadedModelTemplate && sheetIsUnedited())
    ? classifySheetHinges(loadedModelTemplate)
    : null;
}

// A live document gets the parametric sheet target only while it is the unedited
// generated Miura sheet. Any playground edit falls back to document rest angles.
function sheetIsUnedited() {
  if (modelSource !== "sheet" || !loadedPayload) return false;
  if (loadedPayload.model?.metadata?.edited_in_playground) return false;
  if ((loadedPayload.provenance?.playground_edits || []).length) return false;
  return true;
}

function hydrateLegacySheetDesignRests(template, payload) {
  const creaseHinges = template.hinges.filter((hinge) => hinge.kind !== "facet_bend");
  const maxStoredRest = creaseHinges.reduce(
    (maximum, hinge) => Math.max(maximum, Math.abs(Number(hinge.restAngle) || 0)),
    0,
  );
  // Current exports preserve design_rest_angle. Hydrate only the old direct
  // snapshots whose effective fold-0 rest was serialized as zero for every
  // crease while the full design angles survived in the CP edge layer.
  if (creaseHinges.length === 0 || maxStoredRest > 1.0e-12) return template;

  const targetByEdge = new Map();
  for (const edge of payload?.edges || []) {
    const assignment = String(edge.assignment || "");
    const targetDeg = Number(edge.target_fold_angle_deg ?? edge.targetFoldAngleDeg);
    const key = modelEdgeKey(edge.canonical);
    if (!key || !Number.isFinite(targetDeg) || (assignment !== "M" && assignment !== "V")) continue;
    targetByEdge.set(key, { assignment, restAngle: targetDeg * Math.PI / 180.0 });
  }
  if (targetByEdge.size === 0) return template;

  let hydratedCount = 0;
  const hinges = template.hinges.map((hinge) => {
    if (hinge.kind === "facet_bend") return hinge;
    const target = targetByEdge.get(modelEdgeKey(hinge.edge));
    if (!target) return hinge;
    hydratedCount += 1;
    return { ...hinge, restAngle: target.restAngle, assignment: target.assignment };
  });
  if (hydratedCount === 0) return template;
  return {
    ...template,
    hinges,
    metadata: {
      ...template.metadata,
      design_rest_source: "edges_target_fold_angle_deg",
      design_rest_hydrated_count: hydratedCount,
    },
  };
}

function modelFromPlaygroundPayload(payload) {
  return modelFromCanonical(payload.model, {
    // Only legacy sheet snapshots need the Python FOLD-converter ordering that
    // old JS exports omitted. JSON/OS/compliant assets already encode their
    // runtime convention; reordering those would change existing equilibria.
    orientCreaseFaces: modelSource === "sheet",
  });
}

function sheetTargetCacheKey(template, progress, alphaDeg, creaseStiffness, facetStiffness) {
  return [
    template.nodeCount,
    template.hinges.length,
    progress.toFixed(6),
    Number(alphaDeg).toFixed(6),
    Number(creaseStiffness).toFixed(6),
    Number(facetStiffness).toFixed(6),
  ].join("|");
}

function rememberSheetTarget(key, value) {
  sheetTargetCache.set(key, value);
  while (sheetTargetCache.size > SHEET_TARGET_CACHE_LIMIT) {
    const oldest = sheetTargetCache.keys().next().value;
    sheetTargetCache.delete(oldest);
  }
}

function cloneTargetModel(source) {
  return {
    ...source,
    positions0: new Float64Array(source.positions0),
    originalPositions: new Float64Array(source.originalPositions),
    originalToCanonical: Array.from(source.originalToCanonical || []),
    bars: source.bars.map((bar) => ({ ...bar })),
    hinges: source.hinges.map((hinge) => ({
      ...hinge,
      edge: hinge.edge.slice(),
      faceA: hinge.faceA.slice(),
      faceB: hinge.faceB.slice(),
    })),
    triangles: source.triangles.map((tri) => tri.slice()),
    weldPairs: source.weldPairs.map((pair) => pair.slice()),
    preweldGaps: source.preweldGaps.slice(),
    metadata: { ...source.metadata },
  };
}

function modelWithRestFromCoords(template, coords, creaseStiffness, facetStiffness, progress) {
  void creaseStiffness;
  void facetStiffness;
  return {
    ...template,
    positions0: new Float64Array(template.positions0),
    originalPositions: new Float64Array(template.originalPositions),
    originalToCanonical: Array.from(template.originalToCanonical || []),
    bars: template.bars.map((bar) => ({ ...bar })),
    hinges: template.hinges.map((hinge) => {
      const base = { ...hinge, edge: hinge.edge.slice(), faceA: hinge.faceA.slice(), faceB: hinge.faceB.slice() };
      return {
        ...base,
        restAngle: signedDihedral(coords, hinge.faceA, hinge.faceB, hinge.edge),
        stiffness: hinge.stiffness,
      };
    }),
    triangles: template.triangles.map((tri) => tri.slice()),
    weldPairs: template.weldPairs.map((pair) => pair.slice()),
    preweldGaps: template.preweldGaps.slice(),
    metadata: { ...template.metadata, fold_progress: progress, target_rest: "relaxed_per_hinge" },
  };
}

function sheetTargetGenerationModel(template, families, targetAxialRad, p) {
  return {
    ...template,
    hinges: template.hinges.map((hinge, index) => {
      const family = families[index];
      if (family === "axial") {
        return {
          ...hinge,
          restAngle: Math.sign(hinge.restAngle || 1) * Math.abs(targetAxialRad) * p,
          stiffness: SHEET_TARGET_AXIAL_STIFFNESS,
        };
      }
      if (family === "zigzag") return { ...hinge, restAngle: 0.0, stiffness: SHEET_TARGET_ZIGZAG_STIFFNESS };
      return { ...hinge, restAngle: 0.0, stiffness: SHEET_TARGET_FACET_STIFFNESS };
    }),
  };
}

function consistentSheetTargetModel(template, families, progress, creaseStiffness, facetStiffness) {
  const targetAxialRad = 178.0 * progress * Math.PI / 180.0;
  const steps = template.nodeCount >= 36 ? 30 : Math.max(8, Math.ceil(20 * progress));
  let coords = new Float64Array(template.positions0);
  for (let step = 1; step <= steps; step += 1) {
    const p = step / steps;
    const genModel = sheetTargetGenerationModel(template, families, targetAxialRad, p);
    const result = solve(genModel, {
      initialPositions: coords,
      fixedDofs: [0, 1, 2],
      maxIterations: step === steps ? 300 : 120,
      tolerance: 1.0e-11,
      stepSize: 0.1,
    });
    coords = new Float64Array(result.positions);
  }

  let target = modelWithRestFromCoords(template, coords, creaseStiffness, facetStiffness, progress);
  for (let pass = 0; pass < SHEET_TARGET_FIXED_POINT_PASSES; pass += 1) {
    const c = components(target, coords);
    if (c.axial + c.crease + c.facet_bend < SHEET_TARGET_ENERGY_TOL) break;
    const result = solve(target, {
      initialPositions: coords,
      fixedDofs: [0, 1, 2],
      maxIterations: 2000,
      tolerance: 1.0e-12,
      stepSize: 0.15,
    });
    coords = new Float64Array(result.positions);
    target = modelWithRestFromCoords(template, coords, creaseStiffness, facetStiffness, progress);
  }
  return target;
}

function parametricSheetTargetModel(template, families, progress, alphaDeg, creaseStiffness, facetStiffness) {
  if (template.nodeCount >= 36 && progress > 1.0e-6 && progress < 0.995) {
    const key = sheetTargetCacheKey(template, progress, alphaDeg, creaseStiffness, facetStiffness);
    const cached = sheetTargetCache.get(key);
    if (cached) return cloneTargetModel(cached);
    const target = consistentSheetTargetModel(template, families, progress, creaseStiffness, facetStiffness);
    rememberSheetTarget(key, cloneTargetModel(target));
    return target;
  }
  return {
    ...template,
    positions0: new Float64Array(template.positions0),
    originalPositions: new Float64Array(template.originalPositions),
    originalToCanonical: Array.from(template.originalToCanonical || []),
    bars: template.bars.map((bar) => ({ ...bar })),
    hinges: template.hinges.map((hinge, index) => {
      const base = { ...hinge, edge: hinge.edge.slice(), faceA: hinge.faceA.slice(), faceB: hinge.faceB.slice() };
      return {
        ...base,
        restAngle: runtimeRestAngleForHinge(hinge, index, { progress, families, alphaDeg }),
        stiffness: hinge.stiffness,
      };
    }),
    triangles: template.triangles.map((tri) => tri.slice()),
    weldPairs: template.weldPairs.map((pair) => pair.slice()),
    preweldGaps: template.preweldGaps.slice(),
    metadata: { ...template.metadata, fold_progress: progress },
  };
}

function shortestModelBarLength(source = model) {
  let shortest = Infinity;
  for (const bar of source?.bars || []) shortest = Math.min(shortest, Number(bar.length0));
  return Number.isFinite(shortest) ? shortest : 1.0;
}

function sheetCoherentSeedVector(fraction = SHEET_COHERENT_SEED_FRACTION) {
  if (modelSource !== "sheet" || !model || !loadedPayload) return null;
  const amp = fraction * shortestModelBarLength(model);
  const vector = new Float64Array(model.nodeCount * 3);
  let count = 0;
  for (const node of loadedPayload.nodes || []) {
    const match = /^v_r(\d+)_c(\d+)$/.exec(String(node.id || ""));
    const canonical = Number(node.canonical_index);
    if (!match || !Number.isInteger(canonical) || canonical < 0 || canonical >= model.nodeCount) continue;
    const parity = (Number(match[1]) + Number(match[2])) % 2 === 0 ? 1 : -1;
    vector[3 * canonical + 2] = parity * amp;
    count += 1;
  }
  return count > 0 ? vector : null;
}

function sheetFamilyTargetActive() {
  return modelSource === "sheet"
    && sheetHingeFamilies
    && sheetIsUnedited()
    && !openFoldLockActive(params.foldPercent)
    && !flatFoldLockActive(params.foldPercent);
}

function sheetFamilyTargetSettled(state) {
  if (!state) return false;
  const crease = Number(state.maxCreaseResidual);
  const facet = Number(state.maxFacetBend);
  const bar = Number(state.integrity?.max_bar_strain);
  const energy = Number(state.energy);
  const gradient = Number(state.gradientNorm);
  return Number.isFinite(crease)
    && Number.isFinite(facet)
    && Number.isFinite(bar)
    && Number.isFinite(energy)
    && Number.isFinite(gradient)
    && crease <= SHEET_SETTLED_MAX_CREASE_RESIDUAL_DEG
    && facet <= SHEET_SETTLED_MAX_FACET_BEND_DEG
    && bar <= SHEET_SETTLED_MAX_BAR_STRAIN
    && energy <= SHEET_SETTLED_MAX_ENERGY
    && gradient <= SHEET_SETTLED_MAX_GRADIENT;
}

function flattenPositionRows(rows) {
  if (rows instanceof Float64Array) return new Float64Array(rows);
  if (!Array.isArray(rows)) return new Float64Array(rows || []);
  if (rows.length > 0 && Array.isArray(rows[0])) {
    const flat = new Float64Array(rows.length * 3);
    rows.forEach((row, index) => {
      flat[3 * index] = Number(row[0]);
      flat[3 * index + 1] = Number(row[1]);
      flat[3 * index + 2] = Number(row[2] || 0);
    });
    return flat;
  }
  return Float64Array.from(rows.map(Number));
}

function unflattenPositionRows(flatInput) {
  const flat = flattenPositionRows(flatInput);
  const rows = [];
  for (let index = 0; index < flat.length; index += 3) {
    rows.push([flat[index], flat[index + 1], flat[index + 2]]);
  }
  return rows;
}

function totalModelEnergy(sourceModel, sourcePositions) {
  const c = components(sourceModel, sourcePositions);
  return c.axial + c.crease + c.facet_bend;
}

function maxAbsBarStrain(sourceModel, sourcePositions) {
  return barStrains(sourceModel, sourcePositions)
    .reduce((acc, value) => Math.max(acc, Math.abs(value)), 0);
}

function bboxDimensions(positionsInput) {
  const flat = flattenPositionRows(positionsInput);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < flat.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], flat[index + axis]);
      max[axis] = Math.max(max[axis], flat[index + axis]);
    }
  }
  if (!Number.isFinite(min[0])) return [0, 0, 0];
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

function centeredPointRows(positionsInput) {
  const flat = flattenPositionRows(positionsInput);
  const count = Math.floor(flat.length / 3);
  const centroid = [0, 0, 0];
  for (let index = 0; index < flat.length; index += 3) {
    centroid[0] += flat[index];
    centroid[1] += flat[index + 1];
    centroid[2] += flat[index + 2];
  }
  if (count > 0) for (let axis = 0; axis < 3; axis += 1) centroid[axis] /= count;
  const points = [];
  for (let index = 0; index < flat.length; index += 3) {
    points.push([
      flat[index] - centroid[0],
      flat[index + 1] - centroid[1],
      flat[index + 2] - centroid[2],
    ]);
  }
  return { points, count, centroid };
}

function covariance3(moving, target) {
  const h = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let index = 0; index < moving.length; index += 1) {
    const a = moving[index];
    const b = target[index];
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) h[row][col] += a[row] * b[col];
    }
  }
  return h;
}

function hornMatrix(h) {
  const [hxx, hxy, hxz] = h[0];
  const [hyx, hyy, hyz] = h[1];
  const [hzx, hzy, hzz] = h[2];
  const trace = hxx + hyy + hzz;
  return [
    [trace, hyz - hzy, hzx - hxz, hxy - hyx],
    [hyz - hzy, hxx - hyy - hzz, hxy + hyx, hzx + hxz],
    [hzx - hxz, hxy + hyx, -hxx + hyy - hzz, hyz + hzy],
    [hxy - hyx, hzx + hxz, hyz + hzy, -hxx - hyy + hzz],
  ];
}

function matVec4(matrix, vector) {
  return matrix.map((row) => row.reduce((sum, value, index) => sum + value * vector[index], 0));
}

function normalize4(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2], vector[3]);
  return length <= 1.0e-12 ? [1, 0, 0, 0] : vector.map((value) => value / length);
}

function rayleigh4(matrix, vector) {
  const mv = matVec4(matrix, vector);
  return vector.reduce((sum, value, index) => sum + value * mv[index], 0);
}

function largestQuaternion(matrix) {
  const starts = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [0.5, 0.5, 0.5, 0.5]];
  let best = starts[0];
  let bestValue = -Infinity;
  for (const start of starts) {
    let q = normalize4(start);
    for (let iter = 0; iter < 80; iter += 1) q = normalize4(matVec4(matrix, q));
    const value = rayleigh4(matrix, q);
    if (value > bestValue) {
      bestValue = value;
      best = q;
    }
  }
  return best;
}

function rotationFromQuaternion(qInput) {
  const [w, x, y, z] = normalize4(qInput);
  return [
    [1 - 2 * y * y - 2 * z * z, 2 * x * y - 2 * z * w, 2 * x * z + 2 * y * w],
    [2 * x * y + 2 * z * w, 1 - 2 * x * x - 2 * z * z, 2 * y * z - 2 * x * w],
    [2 * x * z - 2 * y * w, 2 * y * z + 2 * x * w, 1 - 2 * x * x - 2 * y * y],
  ];
}

function transpose3(matrix) {
  return [
    [matrix[0][0], matrix[1][0], matrix[2][0]],
    [matrix[0][1], matrix[1][1], matrix[2][1]],
    [matrix[0][2], matrix[1][2], matrix[2][2]],
  ];
}

function applyRotation(matrix, point3) {
  return [
    matrix[0][0] * point3[0] + matrix[0][1] * point3[1] + matrix[0][2] * point3[2],
    matrix[1][0] * point3[0] + matrix[1][1] * point3[1] + matrix[1][2] * point3[2],
    matrix[2][0] * point3[0] + matrix[2][1] * point3[1] + matrix[2][2] * point3[2],
  ];
}

function rmsForRotation(matrix, moving, target) {
  let sumSq = 0;
  for (let index = 0; index < moving.length; index += 1) {
    const p = applyRotation(matrix, moving[index]);
    const q = target[index];
    sumSq += (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
  }
  return Math.sqrt(sumSq / Math.max(moving.length, 1));
}

function kabschRms(movingPositions, targetPositions) {
  const moving = centeredPointRows(movingPositions);
  const target = centeredPointRows(targetPositions);
  if (moving.count !== target.count) throw new Error(`Kabsch point mismatch ${moving.count} vs ${target.count}`);
  const rotation = rotationFromQuaternion(largestQuaternion(hornMatrix(covariance3(moving.points, target.points))));
  const rms = Math.min(
    rmsForRotation(rotation, moving.points, target.points),
    rmsForRotation(transpose3(rotation), moving.points, target.points),
  );
  const scale = Math.max(...bboxDimensions(targetPositions), 1.0e-12);
  return { rms, rms_rel: rms / scale, scale };
}

function alignPointRowsToTargetFrame(movingPositions, targetPositions, fitIndices = null) {
  const movingRows = unflattenPositionRows(movingPositions);
  const targetRows = unflattenPositionRows(targetPositions);
  if (movingRows.length !== targetRows.length) {
    throw new Error(`frame alignment point mismatch ${movingRows.length} vs ${targetRows.length}`);
  }
  const indices = Array.isArray(fitIndices) && fitIndices.length >= 3
    ? fitIndices.map(Number)
    : movingRows.map((_, index) => index);
  const moving = centeredPointRows(indices.map((index) => movingRows[index]));
  const target = centeredPointRows(indices.map((index) => targetRows[index]));
  const candidate = rotationFromQuaternion(largestQuaternion(hornMatrix(covariance3(moving.points, target.points))));
  const inverse = transpose3(candidate);
  const candidateRms = rmsForRotation(candidate, moving.points, target.points);
  const inverseRms = rmsForRotation(inverse, moving.points, target.points);
  const rotation = candidateRms <= inverseRms ? candidate : inverse;
  const rms = Math.min(candidateRms, inverseRms);
  const rotatedMovingCentroid = applyRotation(rotation, moving.centroid);
  const translation = target.centroid.map((value, axis) => value - rotatedMovingCentroid[axis]);
  const rows = movingRows.map((point3) => {
    const rotated = applyRotation(rotation, point3);
    return rotated.map((value, axis) => value + translation[axis]);
  });
  const scale = Math.max(...bboxDimensions(indices.map((index) => targetRows[index])), 1.0e-12);
  return { rows, rms, rms_rel: rms / scale, scale, fit_count: indices.length };
}

function setEmbeddingRestAngles(targetModel, embeddingPositions) {
  const flat = flattenPositionRows(embeddingPositions);
  for (const hinge of targetModel.hinges) {
    hinge.restAngle = hinge.kind === "facet_bend"
      ? 0.0
      : signedDihedral(flat, hinge.faceA, hinge.faceB, hinge.edge);
  }
  return targetModel;
}

function canonicalAverageRows(originalPositions, originalToCanonical) {
  const rows = unflattenPositionRows(originalPositions);
  const nodeCount = Math.max(...originalToCanonical) + 1;
  const sums = Array.from({ length: nodeCount }, () => [0, 0, 0]);
  const counts = Array.from({ length: nodeCount }, () => 0);
  for (let original = 0; original < originalToCanonical.length; original += 1) {
    const canonical = Number(originalToCanonical[original]);
    for (let axis = 0; axis < 3; axis += 1) sums[canonical][axis] += rows[original][axis];
    counts[canonical] += 1;
  }
  return sums.map((row, index) => row.map((value) => value / Math.max(counts[index], 1)));
}

function seamGapRows(originalPositions, weldPairs) {
  const rows = unflattenPositionRows(originalPositions);
  let max = 0;
  const pairs = [];
  for (const [a, b] of weldPairs) {
    const pa = rows[a];
    const pb = rows[b];
    const gap = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
    max = Math.max(max, gap);
    pairs.push({ pair: [a, b], gap, points: [pa.slice(), pb.slice()] });
  }
  return { max, pairs };
}

function normalizePointRows(values, label) {
  if (!Array.isArray(values) && !(values instanceof Float64Array)) {
    throw new Error(`${label} must be a 3D position array`);
  }
  const rows = unflattenPositionRows(values);
  for (const [index, row] of rows.entries()) {
    if (row.length !== 3 || row.some((value) => !Number.isFinite(Number(value)))) {
      throw new Error(`${label}[${index}] must be finite xyz`);
    }
  }
  return rows.map((row) => row.map(Number));
}

function foldWeldEmbeddingRows(payload, field) {
  const value = payload?.[field]
    ?? payload?.model?.[field]
    ?? payload?.interaction_hints?.fold_weld_close?.[field];
  return value == null ? null : normalizePointRows(value, field);
}

function foldWeldPointSpan(rows) {
  const [dx, dy, dz] = bboxDimensions(rows);
  return Math.max(Math.hypot(dx, dy, dz), 1.0);
}

function runtimeFoldWeldGapLimit(rows, relLimit) {
  return Math.max(1.0e-6, foldWeldPointSpan(rows) * relLimit);
}

function assertRuntimeFoldWeldStateReady() {
  if (!positions || positions.length === 0) {
    throw foldWeldCloseError("A", "cannot weld this imported model because no folded runtime positions are available yet");
  }
  if (lastResult?.success === false || lastResult?.foldInfeasible || lastResult?.gpuFoldFailed) {
    throw foldWeldCloseError("A", "cannot weld this imported model because the current fold state did not settle cleanly");
  }
  if (importedDevelopableFold && importedFoldInfeasibleActive(importedTargetProgress())) {
    throw foldWeldCloseError("A", "cannot weld this imported model because folded embedding generation failed for the current fold target");
  }
  if (importedDevelopableFold) {
    const targetProgress = importedTargetProgress();
    if (targetProgress > 1.0e-9
        && (!Number.isFinite(lastRealizedFoldProgress) || Math.abs(lastRealizedFoldProgress - targetProgress) > 1.0e-6)) {
      throw foldWeldCloseError("A", "cannot weld while the imported fold state is stale; wait until the current fold solve finishes");
    }
  }
}

function originalRowsFromCanonicalFoldWeldRows(payload, flatRows, canonicalRows, label) {
  const current = normalizePointRows(canonicalRows, label);
  const maps = payloadNodeMaps(payload);
  const nodes = payload?.nodes || [];
  if (nodes.length === 0) {
    if (current.length !== flatRows.length) {
      throw foldWeldCloseError("A", `${label} have ${current.length} nodes but flat development has ${flatRows.length}`);
    }
    return current;
  }
  const rows = Array.from({ length: flatRows.length }, () => null);
  for (const [nodeIndex, node] of nodes.entries()) {
    const id = String(node.id ?? `v_${nodeIndex}`);
    const original = maps.originalById.get(id);
    const canonical = maps.canonicalById.get(id);
    if (!Number.isInteger(original) || original < 0 || original >= rows.length) {
      throw foldWeldCloseError("A", `node ${id} has invalid original index for ${label}`);
    }
    if (!Number.isInteger(canonical) || canonical < 0 || canonical >= current.length) {
      throw foldWeldCloseError("A", `node ${id} has invalid canonical index for ${label}`);
    }
    rows[original] = current[canonical].slice();
  }
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index] == null) {
      if (index < current.length) rows[index] = current[index].slice();
      else throw foldWeldCloseError("A", `${label} are missing original node ${index}`);
    }
  }
  return normalizePointRows(rows, label);
}

function runtimeFoldWeldEmbeddingRows(payload, flatRows) {
  assertRuntimeFoldWeldStateReady();
  const current = normalizePointRows(positions, "current folded positions");
  return originalRowsFromCanonicalFoldWeldRows(payload, flatRows, current, "runtime folded embedding");
}

function messageLiveFoldWeldEmbeddingRows(payload, flatRows, message = {}) {
  const raw = message.liveFoldedPositions
    ?? message.livePositions
    ?? message.currentPositions
    ?? message.current_state?.positions
    ?? message.currentState?.positions
    ?? null;
  if (raw == null) return null;
  const canonical = flattenCurrentStatePositions(raw, payload, loadedModelTemplate);
  const rows = normalizePointRows(canonical, "live folded positions");
  return originalRowsFromCanonicalFoldWeldRows(payload, flatRows, rows, "live folded embedding");
}

function isRuntimeFoldWeldEmbeddingSource(source) {
  return source === "runtime" || source === "live-message";
}

function assertRuntimeFoldWeldSeamCloseEnough(fixture, seamGap, relLimit, label) {
  if (!isRuntimeFoldWeldEmbeddingSource(fixture.embeddingSource)) return;
  const limit = runtimeFoldWeldGapLimit(fixture.folded, relLimit);
  if (seamGap.max > limit) {
    throw foldWeldCloseError(
      "A",
      `this model cannot be welded at the current fold angle: selected ends are not close enough (${label} seam gap ${seamGap.max.toPrecision(4)} > ${limit.toPrecision(4)}). Fold further or choose a different fold%.`,
    );
  }
}

function foldWeldInterpolatedRows(flatRows, foldedRows, progress) {
  if (!Array.isArray(foldedRows) || foldedRows.length !== flatRows.length) return null;
  const t = Math.max(0, Math.min(1, Number(progress) || 0));
  return flatRows.map((row, index) => {
    const target = foldedRows[index];
    if (!Array.isArray(target) || target.length !== 3) {
      throw foldWeldCloseError("A", `x_folded_embedding[${index}] must be finite xyz`);
    }
    return [
      row[0] + (Number(target[0]) - row[0]) * t,
      row[1] + (Number(target[1]) - row[1]) * t,
      row[2] + (Number(target[2]) - row[2]) * t,
    ];
  });
}

function loadedFoldWeldGapPreview(message = {}) {
  if (!loadedPayload || !loadedModelTemplate) {
    throw foldWeldCloseError("A", "foldWeldGapPreview requires a loaded model document");
  }
  const flat = normalizePointRows(
    loadedPayload.x_flat_development
      ?? loadedPayload.model?.original_positions
      ?? loadedPayload.model?.positions0,
    "flat development",
  );
  const maps = payloadNodeMaps(loadedPayload);
  const explicitFolded = foldWeldEmbeddingRows(loadedPayload, "x_folded_embedding");
  const previewProgress = foldProgressFromParams(message.params || params, loadedPayload);
  const liveFolded = explicitFolded ? null : messageLiveFoldWeldEmbeddingRows(loadedPayload, flat, message);
  const folded = foldWeldInterpolatedRows(flat, explicitFolded, previewProgress)
    ?? liveFolded
    ?? runtimeFoldWeldEmbeddingRows(loadedPayload, flat);
  const embeddingSource = explicitFolded ? "payload-progress" : liveFolded ? "live-message" : "runtime";
  const weldSpec = message.seamPairs != null
    ? resolveLoadedWeldPairs(loadedPayload, message.seamPairs, maps, folded)
    : (message.weldEdges != null || defaultFoldWeldEdges(loadedPayload) != null)
      ? resolveLoadedWeldEdges(loadedPayload, message.weldEdges ?? null, maps, folded)
      : resolveLoadedWeldPairs(loadedPayload, null, maps, folded);
  const seamGap = seamGapRows(folded, weldSpec.weldPairs);
  const limit = runtimeFoldWeldGapLimit(folded, RUNTIME_FOLDWELD_PRESEAM_GAP_REL_LIMIT);
  return {
    type: "foldWeldGapPreview",
    requestId: message.requestId ?? null,
    ok: true,
    embeddingSource,
    foldProgress: previewProgress,
    relLimit: RUNTIME_FOLDWELD_PRESEAM_GAP_REL_LIMIT,
    limit,
    seamMaxGap: seamGap.max,
    seamGaps: seamGap.pairs,
    weldable: seamGap.max <= limit,
    weldPairs: weldSpec.weldPairs,
    seamEdges: weldSpec.resolvedEdges,
  };
}

function payloadNodeMaps(payload) {
  const nodes = payload?.nodes || [];
  const byId = new Map();
  const originalById = new Map();
  const canonicalById = new Map();
  for (const [index, node] of nodes.entries()) {
    const id = String(node.id ?? `v_${index}`);
    const original = Number(node.original_index ?? node.originalIndex ?? index);
    const canonical = Number(node.canonical_index ?? node.canonicalIndex ?? original);
    byId.set(id, node);
    originalById.set(id, original);
    canonicalById.set(id, canonical);
  }
  return { byId, originalById, canonicalById };
}

function canonicalEdgeKey(pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  const a = Number(pair[0]);
  const b = Number(pair[1]);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) return null;
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function edgeOriginalVertices(edge, maps) {
  const values = edge?.vertices || edge?.original_vertices || edge?.originalVertices;
  if (Array.isArray(values) && values.length === 2) {
    return values.map((value) => {
      if (typeof value === "string") {
        if (!maps.originalById.has(value)) throw new Error(`edge ${edge.id} references unknown vertex ${value}`);
        return maps.originalById.get(value);
      }
      return Number(value);
    });
  }
  const canonical = edge?.canonical;
  if (Array.isArray(canonical) && canonical.length === 2) return canonical.map(Number);
  throw new Error(`edge ${edge?.id ?? "(unknown)"} has no resolvable vertices`);
}

function point2(row) {
  return [Number(row?.[0] || 0), Number(row?.[1] || 0)];
}

function dot2(a, b) {
  return a[0] * b[0] + a[1] * b[1];
}

function normalize2(v) {
  const length = Math.hypot(v[0], v[1]);
  return length > 1.0e-12 ? [v[0] / length, v[1] / length] : [1, 0];
}

function stripCylinderClosureEmbeddingRows(flatRows, weldPairs) {
  if (!Array.isArray(weldPairs) || weldPairs.length === 0) {
    throw foldWeldCloseError("A", "explicit topology weld requires at least one node pair");
  }
  const avg = [0, 0];
  for (const [a, b] of weldPairs) {
    const pa = point2(flatRows[a]);
    const pb = point2(flatRows[b]);
    avg[0] += pb[0] - pa[0];
    avg[1] += pb[1] - pa[1];
  }
  const closure = normalize2(avg);
  const axis = [-closure[1], closure[0]];
  let sumA = 0;
  let sumB = 0;
  for (const [a, b] of weldPairs) {
    sumA += dot2(point2(flatRows[a]), closure);
    sumB += dot2(point2(flatRows[b]), closure);
  }
  const uA = sumA / weldPairs.length;
  const uB = sumB / weldPairs.length;
  let u0 = uA;
  let width = uB - uA;
  if (!(Math.abs(width) > 1.0e-9)) {
    const coords = flatRows.map((row) => dot2(point2(row), closure));
    u0 = Math.min(...coords);
    width = Math.max(...coords) - u0;
  }
  if (!(Math.abs(width) > 1.0e-9)) {
    throw foldWeldCloseError("A", "explicit topology weld could not infer a strip closure direction");
  }
  const radius = Math.abs(width) / (2 * Math.PI);
  const rows = flatRows.map((row) => {
    const p = point2(row);
    const theta = 2 * Math.PI * (dot2(p, closure) - u0) / width;
    return [radius * Math.cos(theta), dot2(p, axis), radius * Math.sin(theta)];
  });
  const anchorDelta = [
    Number(flatRows[0]?.[0] || 0) - rows[0][0],
    Number(flatRows[0]?.[1] || 0) - rows[0][1],
    Number(flatRows[0]?.[2] || 0) - rows[0][2],
  ];
  return rows.map((row) => [
    row[0] + anchorDelta[0],
    row[1] + anchorDelta[1],
    row[2] + anchorDelta[2],
  ]);
}

function edgeCanonicalVertices(edge, maps) {
  if (Array.isArray(edge?.canonical) && edge.canonical.length === 2) return edge.canonical.map(Number);
  const values = edge?.vertices || edge?.original_vertices || edge?.originalVertices;
  if (Array.isArray(values) && values.length === 2) {
    return values.map((value) => {
      if (typeof value === "string") {
        if (!maps.canonicalById.has(value)) throw new Error(`edge ${edge.id} references unknown vertex ${value}`);
        return maps.canonicalById.get(value);
      }
      return Number(value);
    });
  }
  throw new Error(`edge ${edge?.id ?? "(unknown)"} has no resolvable canonical vertices`);
}

function payloadEdgeLookup(payload, maps) {
  const byId = new Map();
  const byCanonical = new Map();
  for (const [index, raw] of (payload?.edges || []).entries()) {
    const edge = { ...raw, id: String(raw.id ?? `e_${String(index).padStart(3, "0")}`) };
    byId.set(edge.id, edge);
    const key = canonicalEdgeKey(edgeCanonicalVertices(edge, maps));
    if (key) byCanonical.set(key, edge);
  }
  return { byId, byCanonical };
}

function resolveFoldWeldEdge(selector, lookup, specName = "seamPairs") {
  if (typeof selector === "string") {
    const edge = lookup.byId.get(selector);
    if (!edge) throw new Error(`${specName} references unknown edge id ${selector}`);
    return edge;
  }
  if (Array.isArray(selector)) {
    const key = canonicalEdgeKey(selector);
    const edge = key ? lookup.byCanonical.get(key) : null;
    if (!edge) throw new Error(`${specName} references unknown canonical edge [${selector}]`);
    return edge;
  }
  if (selector && typeof selector === "object") {
    if (selector.id != null) return resolveFoldWeldEdge(String(selector.id), lookup, specName);
    if (selector.canonical != null) return resolveFoldWeldEdge(selector.canonical, lookup, specName);
  }
  throw new Error(`${specName} must contain edge ids or canonical node-pairs`);
}

function defaultFoldWeldSeamPairs(payload) {
  return payload?.interaction_hints?.fold_weld_close?.default_seam_pairs
    ?? payload?.interaction_hints?.fold_weld_close?.seam_pairs
    ?? payload?.weld_records?.[0]?.edge_pairs
    ?? null;
}

function defaultFoldWeldEdges(payload) {
  return payload?.interaction_hints?.fold_weld_close?.default_weld_edges
    ?? payload?.interaction_hints?.fold_weld_close?.weld_edges
    ?? payload?.weld_records?.[0]?.weld_edges
    ?? null;
}

function validateDerivedWeldPairs(rawPairs) {
  if (!Array.isArray(rawPairs) || rawPairs.length === 0) {
    throw new Error("deriveSeamWeldPairs must return one or more node pairs");
  }
  return rawPairs.map((pair, index) => {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new Error(`deriveSeamWeldPairs pair ${index} must be [nodeA,nodeB]`);
    }
    const a = Number(pair[0]);
    const b = Number(pair[1]);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) {
      throw new Error(`deriveSeamWeldPairs pair ${index} has invalid node ids`);
    }
    return [a, b];
  });
}

// Adjacent seam edges share endpoint nodes, so deriving per edge-pair produces the
// SAME physical node joint twice. Every consumer that turns weldPairs into forces
// (stage A seam springs) or constraints must see each joint once — a duplicate
// doubles that joint's pull and unevenly stretches the mesh (the soft-spring path
// measured 19.8% seam-adjacent bar strain from exactly this; the un-deduped auto
// weld path showed the same ~20% signature on 2026-07-11).
function dedupeWeldPairs(weldPairs) {
  const seen = new Set();
  const out = [];
  for (const pair of weldPairs) {
    const key = pair[0] < pair[1] ? `${pair[0]},${pair[1]}` : `${pair[1]},${pair[0]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pair);
  }
  return out;
}

function resolveLoadedWeldPairs(payload, seamPairs, maps, foldedRows) {
  const requested = seamPairs ?? defaultFoldWeldSeamPairs(payload);
  if (!Array.isArray(requested) || requested.length === 0) {
    throw new Error("foldWeldClose requires seamPairs from two selected boundary edges");
  }
  const lookup = payloadEdgeLookup(payload, maps);
  const weldPairs = [];
  const resolvedEdges = [];
  for (const pair of requested) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new Error("each seamPairs entry must be [edgeA, edgeB]");
    }
    const edgeA = resolveFoldWeldEdge(pair[0], lookup);
    const edgeB = resolveFoldWeldEdge(pair[1], lookup);
    resolvedEdges.push([edgeA.id, edgeB.id]);
    const derived = deriveSeamWeldPairs(
      edgeOriginalVertices(edgeA, maps),
      edgeOriginalVertices(edgeB, maps),
      foldedRows,
    );
    for (const weldPair of validateDerivedWeldPairs(derived)) weldPairs.push(weldPair);
  }
  return { weldPairs: dedupeWeldPairs(weldPairs), resolvedEdges };
}

function orderedExplicitEdgeChain(edges, maps, flatRows, label) {
  const adjacency = new Map();
  const add = (a, b) => {
    if (!adjacency.has(a)) adjacency.set(a, []);
    adjacency.get(a).push(b);
  };
  for (const edge of edges) {
    const [a, b] = edgeOriginalVertices(edge, maps);
    add(a, b);
    add(b, a);
  }
  const endpoints = Array.from(adjacency.entries())
    .filter(([, neighbors]) => neighbors.length === 1)
    .map(([node]) => node);
  if (endpoints.length !== 2) {
    throw new Error(`explicitEdgePairs ${label} must form one open boundary chain`);
  }
  const vertices = Array.from(adjacency.keys());
  const xs = vertices.map((node) => Number(flatRows[node]?.[0] || 0));
  const ys = vertices.map((node) => Number(flatRows[node]?.[1] || 0));
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const axis = spanX >= spanY ? 0 : 1;
  const start = endpoints.slice().sort((a, b) => Number(flatRows[a]?.[axis] || 0) - Number(flatRows[b]?.[axis] || 0))[0];
  const sequence = [start];
  let previous = null;
  let current = start;
  while (true) {
    const next = (adjacency.get(current) || []).find((node) => node !== previous);
    if (next == null) break;
    sequence.push(next);
    previous = current;
    current = next;
  }
  if (sequence.length !== edges.length + 1) {
    throw new Error(`explicitEdgePairs ${label} chain has ${sequence.length} vertices for ${edges.length} edges`);
  }
  return sequence;
}

function pushUniqueWeldPair(out, seen, pair) {
  const key = pair[0] < pair[1] ? `${pair[0]},${pair[1]}` : `${pair[1]},${pair[0]}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(pair);
}

function resolveExplicitEdgePairs(payload, explicitEdgePairs, maps, flatRows, proximityRows = null) {
  if (!Array.isArray(explicitEdgePairs) || explicitEdgePairs.length === 0) {
    throw new Error("foldWeldClose explicitEdgePairs requires one or more [edgeA, edgeB] pairs");
  }
  const lookup = payloadEdgeLookup(payload, maps);
  const weldPairs = [];
  const seen = new Set();
  const resolvedEdges = [];
  const edgesA = [];
  const edgesB = [];
  for (const pair of explicitEdgePairs) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new Error("each explicitEdgePairs entry must be [edgeA, edgeB]");
    }
    const edgeA = resolveFoldWeldEdge(pair[0], lookup, "explicitEdgePairs");
    const edgeB = resolveFoldWeldEdge(pair[1], lookup, "explicitEdgePairs");
    edgesA.push(edgeA);
    edgesB.push(edgeB);
    resolvedEdges.push([edgeA.id, edgeB.id]);
  }
  // Per-pair independent seams (earwig-style disjoint slits, incl. shared-vertex
  // pinch pairs): each declared pair is its own 2-edge seam, resolved by proximity
  // (seam_derive, identity pairs dropped). Used when the pairs do NOT form the one
  // contiguous boundary chain the in-order resolver below requires.
  const derivePairsIndependently = () => {
    const rows = proximityRows ?? flatRows;
    for (let index = 0; index < edgesA.length; index += 1) {
      const derived = deriveSeamWeldPairs(
        edgeOriginalVertices(edgesA[index], maps),
        edgeOriginalVertices(edgesB[index], maps),
        rows,
      );
      for (const weldPair of derived) pushUniqueWeldPair(weldPairs, seen, weldPair);
    }
  };
  if (explicitEdgePairs.length > 1) {
    let chained = null;
    try {
      const chainA = orderedExplicitEdgeChain(edgesA, maps, flatRows, "A");
      const chainB = orderedExplicitEdgeChain(edgesB, maps, flatRows, "B");
      if (chainA.length !== chainB.length) {
        throw new Error(`explicitEdgePairs chains have different vertex counts (${chainA.length} vs ${chainB.length})`);
      }
      chained = { chainA, chainB };
    } catch {
      chained = null; // not one contiguous seam — treat as independent per-pair seams
    }
    if (chained) {
      for (let index = 0; index < chained.chainA.length; index += 1) {
        pushUniqueWeldPair(weldPairs, seen, [chained.chainA[index], chained.chainB[index]]);
      }
    } else {
      derivePairsIndependently();
    }
  } else {
    const edgeA = edgesA[0];
    const edgeB = edgesB[0];
    const a = edgeOriginalVertices(edgeA, maps);
    const b = edgeOriginalVertices(edgeB, maps);
    if (a.some((node) => b.includes(node))) {
      // Shared-vertex (pinch) pair: naive in-order [a0,b0],[a1,b1] would weld the
      // hub vertex onto a free end. Proximity derivation handles it correctly.
      derivePairsIndependently();
    } else {
      for (const weldPair of [[a[0], b[0]], [a[1], b[1]]]) {
        pushUniqueWeldPair(weldPairs, seen, weldPair);
      }
    }
  }
  if (weldPairs.length === 0) throw new Error("explicitEdgePairs produced no weld node pairs");
  return { weldPairs, resolvedEdges };
}

function validateDerivedSeams(rawSeams, selectedEdges) {
  if (!Array.isArray(rawSeams) || rawSeams.length === 0) {
    throw new Error("deriveSeamWeldPairsFromEdges must return one or more seams");
  }
  return rawSeams.map((seam, seamIndex) => {
    if (!seam || typeof seam !== "object") {
      throw new Error(`deriveSeamWeldPairsFromEdges seam ${seamIndex} must be an object`);
    }
    if (!Array.isArray(seam.edgeIndices) || seam.edgeIndices.length !== 2) {
      throw new Error(`deriveSeamWeldPairsFromEdges seam ${seamIndex} must include edgeIndices [i,j]`);
    }
    const edgeIndices = seam.edgeIndices.map((value) => Number(value));
    for (const edgeIndex of edgeIndices) {
      if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= selectedEdges.length) {
        throw new Error(`deriveSeamWeldPairsFromEdges seam ${seamIndex} references invalid edge index ${edgeIndex}`);
      }
    }
    return {
      edgeIndices,
      weldPairs: validateDerivedWeldPairs(seam.weldPairs),
    };
  });
}

function resolveLoadedWeldEdges(payload, weldEdges, maps, foldedRows) {
  const requested = weldEdges ?? defaultFoldWeldEdges(payload);
  if (!Array.isArray(requested) || requested.length < 2 || requested.length % 2 !== 0) {
    throw new Error("foldWeldClose requires weldEdges as an even-length array of two or more selected boundary edges");
  }
  const lookup = payloadEdgeLookup(payload, maps);
  const selectedEdges = requested.map((selector) => resolveFoldWeldEdge(selector, lookup, "weldEdges"));
  const selectedOriginalEdges = selectedEdges.map((edge) => edgeOriginalVertices(edge, maps));
  const seams = validateDerivedSeams(
    deriveSeamWeldPairsFromEdges(selectedOriginalEdges, foldedRows),
    selectedEdges,
  );
  const weldPairs = [];
  const resolvedEdges = [];
  for (const seam of seams) {
    resolvedEdges.push(seam.edgeIndices.map((edgeIndex) => selectedEdges[edgeIndex].id));
    for (const weldPair of seam.weldPairs) weldPairs.push(weldPair);
  }
  return { weldPairs: dedupeWeldPairs(weldPairs), resolvedEdges };
}

function payloadFacesVertices(payload, maps) {
  const rawFaces = payload?.faces_vertices
    ?? payload?.interaction_hints?.fold_weld_close?.faces_vertices
    ?? payload?.faces
    ?? payload?.model?.faces_vertices
    ?? payload?.model?.triangles;
  if (!Array.isArray(rawFaces) || rawFaces.length === 0) {
    throw new Error("foldWeldClose loaded document requires faces_vertices");
  }
  return rawFaces.map((face, faceIndex) => {
    const values = Array.isArray(face) ? face : face?.vertices;
    if (!Array.isArray(values) || values.length < 3) throw new Error(`face ${faceIndex} must list vertices`);
    return values.map((value) => {
      if (typeof value === "string") {
        if (!maps.originalById.has(value)) throw new Error(`face ${faceIndex} references unknown vertex ${value}`);
        return maps.originalById.get(value);
      }
      return Number(value);
    });
  });
}

function payloadFoldDoc(payload, foldedRows, maps) {
  const edgeIds = [];
  const edgesVertices = [];
  const edgesAssignment = [];
  const edgesFoldAngle = [];
  for (const [index, edge] of (payload?.edges || []).entries()) {
    const id = String(edge.id ?? `e_${String(index).padStart(3, "0")}`);
    edgeIds.push(id);
    edgesVertices.push(edgeOriginalVertices(edge, maps));
    edgesAssignment.push(String(edge.assignment || "U"));
    edgesFoldAngle.push(Number(edge.target_fold_angle_deg ?? edge.targetFoldAngleDeg ?? 0));
  }
  if (edgesVertices.length === 0) throw new Error("foldWeldClose loaded document requires edges");
  return {
    vertices_coords: foldedRows,
    edges_vertices: edgesVertices,
    edges_assignment: edgesAssignment,
    edges_foldAngle: edgesFoldAngle,
    faces_vertices: payloadFacesVertices(payload, maps),
    x_origami_design_vertex_ids: (payload.nodes || []).map((node, index) => String(node.id ?? `v_${index}`)),
    x_origami_design_edge_ids: edgeIds,
  };
}

function payloadFoldWeldStiffness(payload) {
  const stiffness = payload?.stiffness || {};
  return {
    axialStiffness: Number(stiffness.axial ?? stiffness.axialStiffness ?? 30.0),
    creaseStiffness: Number(stiffness.crease ?? stiffness.creaseStiffness ?? 0.8),
    facetStiffness: Number(stiffness.facet ?? stiffness.facetStiffness ?? 0.8),
  };
}

function loadedFoldWeldFixture(message = {}) {
  if (!loadedPayload || !loadedModelTemplate) {
    throw foldWeldCloseError("A", "foldWeldClose v2 requires a loadModel document first");
  }
  const flat = normalizePointRows(
    loadedPayload.x_flat_development
      ?? loadedPayload.model?.original_positions
      ?? loadedPayload.model?.positions0,
    "flat development",
  );
  const maps = payloadNodeMaps(loadedPayload);
  const explicitTopology = message.explicitEdgePairs != null;
  let folded = null;
  let seedTarget = null;
  let embeddingSource = "runtime";
  let embeddingFrameSource = "runtime";
  let embeddingFrameRmsRel = null;
  let weldSpec = null;
  if (explicitTopology) {
    const explicitFolded = foldWeldEmbeddingRows(loadedPayload, "x_folded_embedding");
    const liveFolded = messageLiveFoldWeldEmbeddingRows(loadedPayload, flat, message);
    const aligned = explicitFolded && liveFolded
      ? alignPointRowsToTargetFrame(explicitFolded, liveFolded)
      : null;
    const payloadFolded = aligned?.rows ?? explicitFolded;
    // Proximity rows for the per-pair independent fallback: best available folded
    // embedding, else the flat development (pinch pairs stay correct at flat — the
    // shared vertex contributes distance 0 regardless of embedding).
    weldSpec = resolveExplicitEdgePairs(loadedPayload, message.explicitEdgePairs, maps, flat, payloadFolded ?? liveFolded ?? flat);
    folded = payloadFolded ?? liveFolded ?? stripCylinderClosureEmbeddingRows(flat, weldSpec.weldPairs);
    seedTarget = foldWeldEmbeddingRows(loadedPayload, "x_smooth_embedding") ?? folded;
    embeddingSource = explicitFolded ? "payload" : liveFolded ? "live-message" : "explicit_topology";
    embeddingFrameSource = aligned ? "live-message" : embeddingSource;
    embeddingFrameRmsRel = aligned?.rms_rel ?? null;
  } else {
    const explicitFolded = foldWeldEmbeddingRows(loadedPayload, "x_folded_embedding");
    const liveFolded = messageLiveFoldWeldEmbeddingRows(loadedPayload, flat, message);
    const aligned = explicitFolded && liveFolded
      ? alignPointRowsToTargetFrame(explicitFolded, liveFolded)
      : null;
    folded = aligned?.rows ?? explicitFolded ?? liveFolded ?? runtimeFoldWeldEmbeddingRows(loadedPayload, flat);
    embeddingSource = explicitFolded ? "payload" : liveFolded ? "live-message" : "runtime";
    embeddingFrameSource = aligned ? "live-message" : embeddingSource;
    embeddingFrameRmsRel = aligned?.rms_rel ?? null;
    const explicitSeedTarget = foldWeldEmbeddingRows(loadedPayload, "x_smooth_embedding");
    seedTarget = explicitSeedTarget ?? folded;
    weldSpec = message.seamPairs != null
      ? resolveLoadedWeldPairs(loadedPayload, message.seamPairs, maps, folded)
      : (message.weldEdges != null || defaultFoldWeldEdges(loadedPayload) != null)
        ? resolveLoadedWeldEdges(loadedPayload, message.weldEdges ?? null, maps, folded)
        : resolveLoadedWeldPairs(loadedPayload, null, maps, folded);
  }
  if (flat.length !== folded.length || seedTarget.length !== folded.length) {
    throw foldWeldCloseError("A", "flat/folded/seed embedding node counts must match");
  }
  const { weldPairs, resolvedEdges } = weldSpec;
  const fixture = {
    name: loadedPayload.name || "loaded_model",
    flat,
    folded,
    seedTarget,
    embeddingSource,
    embeddingFrameSource,
    embeddingFrameRmsRel,
    explicitTopology,
    foldDoc: payloadFoldDoc(loadedPayload, folded, maps),
    weldPairs,
    seamEdges: resolvedEdges,
    stiffness: payloadFoldWeldStiffness(loadedPayload),
  };
  assertRuntimeFoldWeldSeamCloseEnough(
    fixture,
    seamGapRows(folded, weldPairs),
    RUNTIME_FOLDWELD_PRESEAM_GAP_REL_LIMIT,
    "pre-relax",
  );
  return fixture;
}

function displacementSeedVector(flatPositions, targetPositions, fraction) {
  const flat = flattenPositionRows(flatPositions);
  const target = flattenPositionRows(targetPositions);
  if (flat.length !== target.length) throw new Error("seed target length mismatch");
  const vector = new Float64Array(flat.length);
  for (let index = 0; index < flat.length; index += 1) vector[index] = fraction * (target[index] - flat[index]);
  return vector;
}

function modelBarsForMessage(sourceModel) {
  return sourceModel.bars.map((bar) => ({ i: bar.i, j: bar.j, source: bar.source }));
}

function modelHingesForMessage(sourceModel, sourcePositions) {
  return hingeDiagnostics(sourceModel, sourcePositions).map((row) => ({
    index: row.index,
    edge: row.edge,
    kind: row.kind,
    assignment: row.kind === "facet_bend" ? "F" : row.assignment,
    thetaDeg: row.thetaDeg,
    restDeg: row.restDeg,
    residualAbsDeg: row.residualAbsDeg,
  }));
}

function cloneFoldWeldFoldDoc(foldDoc) {
  return {
    ...foldDoc,
    vertices_coords: (foldDoc.vertices_coords || []).map((row) => row.slice()),
    edges_vertices: (foldDoc.edges_vertices || []).map((edge) => edge.slice()),
    edges_assignment: Array.from(foldDoc.edges_assignment || []),
    edges_foldAngle: Array.from(foldDoc.edges_foldAngle || []),
    faces_vertices: (foldDoc.faces_vertices || []).map((face) => face.slice()),
    x_origami_design_vertex_ids: Array.from(foldDoc.x_origami_design_vertex_ids || []),
    x_origami_design_edge_ids: Array.from(foldDoc.x_origami_design_edge_ids || []),
  };
}

function foldWeldSeamEdgeIndices(fixture) {
  const ids = fixture.foldDoc.x_origami_design_edge_ids || [];
  const indexById = new Map(ids.map((id, index) => [String(id), index]));
  const indices = new Set();
  for (const seam of fixture.seamEdges || []) {
    for (const edgeId of seam || []) {
      const index = indexById.get(String(edgeId));
      if (Number.isInteger(index)) indices.add(index);
    }
  }
  return indices;
}

function canonicalEdgeKeyForFoldEdge(foldDoc, runtimeModel, edgeIndex) {
  const pair = foldDoc.edges_vertices?.[edgeIndex];
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const a0 = Number(pair[0]);
  const b0 = Number(pair[1]);
  const map = runtimeModel.originalToCanonical || [];
  const a = Number.isInteger(map[a0]) ? map[a0] : a0;
  const b = Number.isInteger(map[b0]) ? map[b0] : b0;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) return null;
  return edgeKeyForNodes(a, b);
}

function isFoldAssignment(value) {
  return value === "M" || value === "V";
}

function assignmentForSignedTarget(targetDeg, fallback = "M") {
  const angle = Number(targetDeg);
  if (angle < 0) return "M";
  if (angle > 0) return "V";
  return isFoldAssignment(fallback) ? fallback : "M";
}

function sanitizeFoldWeldSeamTargetDeg(targetDeg, assignment, fallbackAbsDeg = 180) {
  const cleanAssignment = isFoldAssignment(assignment) ? assignment : assignmentForSignedTarget(targetDeg, "M");
  const fallbackAbs = Math.min(180, Math.max(1.0e-6, Math.abs(Number(fallbackAbsDeg)) || 180));
  const rawAbs = Math.abs(Number(targetDeg));
  const abs = Math.min(180, Math.max(1.0e-6, Number.isFinite(rawAbs) && rawAbs > 1.0e-9 ? rawAbs : fallbackAbs));
  return cleanAssignment === "M" ? -abs : abs;
}

function foldEdgeDirectionFromRows(foldDoc, edgeIndex, rows) {
  const pair = foldDoc.edges_vertices?.[edgeIndex];
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const a = Number(pair[0]);
  const b = Number(pair[1]);
  const pa = rows?.[a];
  const pb = rows?.[b];
  if (!pa || !pb) return null;
  const v = [
    Number(pb[0]) - Number(pa[0]),
    Number(pb[1]) - Number(pa[1]),
    Number(pb[2] ?? 0) - Number(pa[2] ?? 0),
  ];
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 1.0e-9 ? v.map((value) => value / length) : null;
}

function maxParallelScore(direction, references) {
  if (!direction || !references?.length) return 0;
  let best = 0;
  for (const ref of references) {
    const dot = Math.abs(direction[0] * ref[0] + direction[1] * ref[1] + direction[2] * ref[2]);
    best = Math.max(best, dot);
  }
  return best;
}

function median(values) {
  const rows = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!rows.length) return null;
  const mid = Math.floor(rows.length / 2);
  return rows.length % 2 ? rows[mid] : 0.5 * (rows[mid - 1] + rows[mid]);
}

function directCpSeamTargetFromEdges(foldDoc, edgeIndices) {
  const rows = [];
  for (const edgeIndex of edgeIndices) {
    const assignment = String(foldDoc.edges_assignment?.[edgeIndex] || "U");
    const targetDeg = Number(foldDoc.edges_foldAngle?.[edgeIndex]);
    if (!isFoldAssignment(assignment) || !Number.isFinite(targetDeg) || Math.abs(targetDeg) <= 1.0e-9) continue;
    rows.push({ assignment, targetDeg });
  }
  if (!rows.length) return null;
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.assignment)) groups.set(row.assignment, []);
    groups.get(row.assignment).push(row);
  }
  const ranked = Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length);
  const assignment = ranked[0][0];
  const targets = ranked[0][1].map((row) => sanitizeFoldWeldSeamTargetDeg(row.targetDeg, assignment));
  return {
    assignment,
    targetDeg: median(targets) ?? sanitizeFoldWeldSeamTargetDeg(null, assignment),
    source: "cp_boundary_assignment",
    candidate_count: rows.length,
  };
}

function patternContinuationSeamTarget(fixture, seamEdgeIndices, allSeamEdgeIndices) {
  const foldDoc = fixture.foldDoc;
  const flatRows = fixture.flat || foldDoc.vertices_coords || [];
  const seamDirs = edgeIndicesToSortedArray(seamEdgeIndices)
    .map((edgeIndex) => foldEdgeDirectionFromRows(foldDoc, edgeIndex, flatRows))
    .filter(Boolean);
  if (!seamDirs.length) return null;
  const seamSet = allSeamEdgeIndices instanceof Set ? allSeamEdgeIndices : new Set(allSeamEdgeIndices || []);
  const candidates = [];
  for (let edgeIndex = 0; edgeIndex < (foldDoc.edges_vertices || []).length; edgeIndex += 1) {
    if (seamSet.has(edgeIndex)) continue;
    const assignment = String(foldDoc.edges_assignment?.[edgeIndex] || "U");
    if (!isFoldAssignment(assignment)) continue;
    const targetDeg = Number(foldDoc.edges_foldAngle?.[edgeIndex]);
    if (!Number.isFinite(targetDeg) || Math.abs(targetDeg) <= 1.0e-9) continue;
    const direction = foldEdgeDirectionFromRows(foldDoc, edgeIndex, flatRows);
    const score = maxParallelScore(direction, seamDirs);
    if (score < 0.94) continue;
    candidates.push({ edgeIndex, assignment, targetDeg, score });
  }
  if (!candidates.length) return null;
  const groups = new Map();
  for (const row of candidates) {
    if (!groups.has(row.assignment)) groups.set(row.assignment, []);
    groups.get(row.assignment).push(row);
  }
  const ranked = Array.from(groups.entries()).sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    const avgA = a[1].reduce((sum, row) => sum + row.score, 0) / a[1].length;
    const avgB = b[1].reduce((sum, row) => sum + row.score, 0) / b[1].length;
    return avgB - avgA;
  });
  const assignment = ranked[0][0];
  const rows = ranked[0][1];
  const absTarget = median(rows.map((row) => Math.abs(row.targetDeg))) ?? 180;
  return {
    assignment,
    targetDeg: sanitizeFoldWeldSeamTargetDeg(absTarget, assignment),
    source: "pattern_continuation_parallel_internal_creases",
    candidate_count: rows.length,
    max_parallel_score: rows.reduce((best, row) => Math.max(best, row.score), 0),
  };
}

function edgeIndicesToSortedArray(values) {
  return Array.from(values || []).map(Number).filter(Number.isInteger).sort((a, b) => a - b);
}

function foldDocWithInheritedFoldWeldSeamTargets(fixture, message, stiffness) {
  const seamEdgeIndices = foldWeldSeamEdgeIndices(fixture);
  const weldProgress = foldProgressFromParams(message.params || message, loadedPayload);
  const progressForContinuity = Math.max(Math.abs(weldProgress), 1.0e-6);
  if (seamEdgeIndices.size === 0) {
    return {
      foldDoc: fixture.foldDoc,
      weldProgress,
      progressForContinuity,
      seamTargets: [],
      unresolvedSeamEdges: [],
    };
  }

  const topologyModel = modelFromFold(fixture.foldDoc, {
    ...stiffness,
    weldPairs: fixture.weldPairs,
  });
  const edgeIds = fixture.foldDoc.x_origami_design_edge_ids || [];
  const edgeIndicesByKey = new Map();
  for (const edgeIndex of seamEdgeIndices) {
    const key = canonicalEdgeKeyForFoldEdge(fixture.foldDoc, topologyModel, edgeIndex);
    if (!key) continue;
    if (!edgeIndicesByKey.has(key)) edgeIndicesByKey.set(key, []);
    edgeIndicesByKey.get(key).push(edgeIndex);
  }

  const foldDoc = cloneFoldWeldFoldDoc(fixture.foldDoc);
  const seamTargets = [];
  const unresolvedSeamEdges = [];
  for (const [key, edgeIndices] of edgeIndicesByKey.entries()) {
    const direct = directCpSeamTargetFromEdges(fixture.foldDoc, edgeIndices);
    const pattern = direct ?? patternContinuationSeamTarget(fixture, edgeIndices, seamEdgeIndices);
    if (!pattern) {
      unresolvedSeamEdges.push({
        edge_key: key,
        edge_indices: edgeIndices.slice(),
        edge_ids: edgeIndices.map((index) => edgeIds[index] ?? `edge:${index}`),
        reason: "no CP boundary assignment or same-direction internal crease target",
      });
      continue;
    }
    const assignment = isFoldAssignment(pattern.assignment) ? pattern.assignment : assignmentForSignedTarget(pattern.targetDeg);
    const targetDeg = sanitizeFoldWeldSeamTargetDeg(pattern.targetDeg, assignment);
    for (const edgeIndex of edgeIndices) {
      foldDoc.edges_assignment[edgeIndex] = assignment;
      foldDoc.edges_foldAngle[edgeIndex] = targetDeg;
    }
    seamTargets.push({
      edge_key: key,
      edge_indices: edgeIndices.slice(),
      edge_ids: edgeIndices.map((index) => edgeIds[index] ?? `edge:${index}`),
      assignment,
      weld_progress: weldProgress,
      target_source: pattern.source,
      target_fold_angle_deg: targetDeg,
      target_candidate_count: pattern.candidate_count ?? 0,
      max_parallel_score: pattern.max_parallel_score ?? null,
    });
  }

  const probeModel = modelFromFold(foldDoc, {
    ...stiffness,
    weldPairs: fixture.weldPairs,
  });
  const probeRows = canonicalAverageRows(fixture.folded, probeModel.originalToCanonical);
  const probePositions = flattenPositionRows(probeRows);
  const hingeByKey = new Map();
  for (const row of hingeDiagnostics(probeModel, probePositions)) {
    if (row.kind === "facet_bend") continue;
    const key = modelEdgeKey(row.edge);
    if (key && edgeIndicesByKey.has(key)) hingeByKey.set(key, row);
  }
  for (const target of seamTargets) {
    const hinge = hingeByKey.get(target.edge_key);
    target.embedding_theta_deg = Number.isFinite(hinge?.thetaDeg) ? hinge.thetaDeg : null;
    target.continuity_residual_deg = Number.isFinite(hinge?.thetaDeg)
      ? Math.abs(hinge.thetaDeg - target.target_fold_angle_deg * weldProgress)
      : null;
  }
  for (const [key, edgeIndices] of edgeIndicesByKey.entries()) {
    if (seamTargets.some((target) => target.edge_key === key)) continue;
    const hinge = hingeByKey.get(key);
    const safeProgress = Math.abs(weldProgress) >= 1.0e-3 ? weldProgress : null;
    if (!hinge || !Number.isFinite(hinge.thetaDeg) || safeProgress == null) {
      unresolvedSeamEdges.push({
        edge_key: key,
        edge_indices: edgeIndices.slice(),
        edge_ids: edgeIndices.map((index) => edgeIds[index] ?? `edge:${index}`),
        reason: safeProgress == null ? "embedding fallback disabled at near-zero weld progress" : "no probe hinge",
      });
      continue;
    }
    const rawTarget = hinge.thetaDeg / safeProgress;
    const assignment = assignmentForSignedTarget(rawTarget);
    const targetDeg = sanitizeFoldWeldSeamTargetDeg(rawTarget, assignment);
    for (const edgeIndex of edgeIndices) {
      foldDoc.edges_assignment[edgeIndex] = assignment;
      foldDoc.edges_foldAngle[edgeIndex] = targetDeg;
    }
    seamTargets.push({
      edge_key: key,
      edge_indices: edgeIndices.slice(),
      edge_ids: edgeIndices.map((index) => edgeIds[index] ?? `edge:${index}`),
      assignment,
      weld_progress: weldProgress,
      target_source: "embedding_theta_final_fallback",
      embedding_theta_deg: hinge.thetaDeg,
      target_fold_angle_deg: targetDeg,
      continuity_residual_deg: Math.abs(hinge.thetaDeg - targetDeg * weldProgress),
    });
  }

  return {
    foldDoc,
    weldProgress,
    progressForContinuity,
    seamTargets,
    unresolvedSeamEdges,
  };
}

function foldWeldSeamTargetReport(inheritance) {
  return {
    weldProgress: inheritance?.weldProgress ?? null,
    progressForContinuity: inheritance?.progressForContinuity ?? null,
    seamTargets: cloneJson(inheritance?.seamTargets || []),
    unresolvedSeamEdges: cloneJson(inheritance?.unresolvedSeamEdges || []),
  };
}

function runtimeModelWithFoldWeldSeamTargets(source, seamTargets = []) {
  const targetByKey = new Map();
  for (const target of seamTargets || []) {
    const key = target?.edge_key;
    const targetDeg = Number(target?.target_fold_angle_deg);
    if (key && Number.isFinite(targetDeg)) targetByKey.set(key, targetDeg * Math.PI / 180.0);
  }
  const withSeamTargets = {
    ...source,
    positions0: new Float64Array(source.positions0),
    originalPositions: new Float64Array(source.originalPositions),
    originalToCanonical: Array.from(source.originalToCanonical || []),
    bars: source.bars.map((bar) => ({ ...bar })),
    hinges: source.hinges.map((hinge) => {
      const key = modelEdgeKey(hinge.edge);
      return {
        ...hinge,
        edge: hinge.edge.slice(),
        faceA: hinge.faceA.slice(),
        faceB: hinge.faceB.slice(),
        restAngle: targetByKey.has(key) ? targetByKey.get(key) : hinge.restAngle,
      };
    }),
    triangles: source.triangles.map((tri) => tri.slice()),
    weldPairs: source.weldPairs.map((pair) => pair.slice()),
    preweldGaps: source.preweldGaps.slice(),
    metadata: { ...source.metadata },
  };
  return withSeamTargets;
}

function foldWeldCloseError(stage, message) {
  const error = new Error(message);
  error.stage = stage;
  return error;
}

function runFoldWeldClose(message = {}) {
  if ((message.embedding || "folded") !== "folded") {
    throw foldWeldCloseError("A", "foldWeldClose v2 only supports embedding:\"folded\"");
  }
  if ((message.hingeRest || "embedding") !== "embedding") {
    throw foldWeldCloseError("A", "foldWeldClose v2 only supports hingeRest:\"embedding\"");
  }

  const fixture = loadedFoldWeldFixture(message);
  const explicitTopology = Boolean(fixture.explicitTopology);
  const seedFrac = Number(message.seedFrac ?? (explicitTopology ? 0.9 : 0.1));
  if (!Number.isFinite(seedFrac)) throw foldWeldCloseError("A", "seedFrac must be finite");
  const stiffness = fixture.stiffness;
  const openModel = setEmbeddingRestAngles(modelFromFold(fixture.foldDoc, {
    ...stiffness,
    weldPairs: [],
  }), fixture.folded);
  const foldedFlat = flattenPositionRows(fixture.folded);
  const foldedEnergy = totalModelEnergy(openModel, foldedFlat);
  const runtimeEmbedding = isRuntimeFoldWeldEmbeddingSource(fixture.embeddingSource);
  const foldedEnergyTol = runtimeEmbedding
    ? Math.max(1.0e-9, RUNTIME_FOLDWELD_REST_ENERGY_TOL_PER_NODE * fixture.folded.length)
    : 1.0e-9;
  if (foldedEnergy > foldedEnergyTol) {
    throw foldWeldCloseError("A", `consistent-rest sanity failed for open folded model: energy=${foldedEnergy}`);
  }
  const flat = flattenPositionRows(fixture.flat);
  const openInitialPositions = runtimeEmbedding ? foldedFlat : flat;
  const seedVector = runtimeEmbedding ? null : Array.from(displacementSeedVector(fixture.flat, fixture.seedTarget, seedFrac));
  const requestedMaxIterations = Number(message.maxIterations);
  const openMaxIterations = Number.isFinite(requestedMaxIterations)
    ? requestedMaxIterations
    : explicitTopology ? 80000 : runtimeEmbedding ? 12000 : 30000;
  const openRelax = relax(openModel, {
    initialPositions: openInitialPositions,
    fixedDofs: [0, 1, 2],
    seed: runtimeEmbedding
      ? { kind: "none" }
      : { id: Math.round(seedFrac * 1.0e6), kind: "displacement", fraction: seedFrac, vector: seedVector },
    damping: "viscous",
    viscous: 0.2,
    dtSafety: 0.8,
    residualStopDeg: 0.5,
    residualStopEvery: 250,
    gradTol: 1.0e-6,
    keTol: 1.0e-9,
    maxIterations: openMaxIterations,
  });
  const openPositions = Array.from(openRelax.positions);
  const seamGap = seamGapRows(openPositions, fixture.weldPairs);
  assertRuntimeFoldWeldSeamCloseEnough(
    fixture,
    seamGap,
    RUNTIME_FOLDWELD_STAGE_A_GAP_REL_LIMIT,
    "stage A",
  );
  const stageA = {
    type: "foldWeldClose:stageA",
    requestId: message.requestId ?? null,
    fixture: fixture.name,
    seamEdges: fixture.seamEdges,
    weldPairs: fixture.weldPairs,
    positions: openPositions,
    seamMaxGap: seamGap.max,
    seamGaps: seamGap.pairs,
    energy: openRelax.energy,
    maxBarStrain: openRelax.maxBarStrain ?? maxAbsBarStrain(openModel, openRelax.positions),
    iterations: openRelax.iterations,
    residualStopped: openRelax.residualStopped,
    converged: openRelax.converged,
    maxResidualDeg: openRelax.maxResidualDeg,
    embeddingSource: fixture.embeddingSource,
    embeddingFrameSource: fixture.embeddingFrameSource,
    embeddingFrameRmsRel: fixture.embeddingFrameRmsRel,
    explicitTopology,
    bars: modelBarsForMessage(openModel),
    triangles: openModel.triangles.map((tri) => tri.slice()),
    hinges: modelHingesForMessage(openModel, openRelax.positions),
  };
  self.postMessage(stageA);

  const seamTargetInheritance = foldDocWithInheritedFoldWeldSeamTargets(fixture, message, stiffness);
  const closedFixture = {
    ...fixture,
    foldDoc: seamTargetInheritance.foldDoc,
    foldWeldProgress: seamTargetInheritance.weldProgress,
    seamTargetInheritance: foldWeldSeamTargetReport(seamTargetInheritance),
  };
  const closedTemplate = modelFromFold(closedFixture.foldDoc, {
    ...stiffness,
    weldPairs: closedFixture.weldPairs,
  });
  const closedFoldedRows = canonicalAverageRows(fixture.folded, closedTemplate.originalToCanonical);
  const closedModel = setEmbeddingRestAngles(closedTemplate, closedFoldedRows);
  // NOTE (2026-07-11, material-rest change): bars now keep their MATERIAL rest
  // lengths (solver.js modelFromFold measures original, pre-weld-average endpoints),
  // so an open seam legitimately carries axial energy at the averaged embedding —
  // the pre-relax "consistent-rest sanity" (energy≈0 at positions0) was an identity
  // of the old bake-rest-from-embedding scheme, not a physical check, and it is the
  // relax below whose job is to close that seam. The acceptance gate moved to AFTER
  // the relax: if the closed solve cannot reach a low-bar-strain state, the weld is
  // materially incompatible (or the seam was too far open to converge) and we refuse
  // loudly instead of promoting stretched geometry (earwig +224% incident).
  const closedInitialRows = canonicalAverageRows(openRelax.positions, closedModel.originalToCanonical);
  const closedInitial = flattenPositionRows(closedInitialRows);
  const requestedStageBMaxIterations = Number(message.stageBMaxIterations ?? message.maxIterations);
  // Material rests (2026-07-11): stage B now genuinely closes the seam against the
  // bars' true rest lengths instead of inheriting a rest baked from the averaged
  // embedding (which made this relax a near no-op). That is real work — the old
  // 12k auto budget stalls mid-closure on live imported seams, so both paths get
  // the explicit budget.
  const closedMaxIterations = Number.isFinite(requestedStageBMaxIterations)
    ? requestedStageBMaxIterations
    : 80000;
  const closedRelax = relax(closedModel, {
    initialPositions: closedInitial,
    fixedDofs: [0, 1, 2],
    seed: { kind: "none" },
    damping: "viscous",
    viscous: 0.2,
    dtSafety: 0.8,
    residualStopDeg: 0.5,
    residualStopEvery: 250,
    gradTol: 1.0e-6,
    keTol: 1.0e-9,
    maxIterations: closedMaxIterations,
  });
  // Closing a topology introduces rotational zero modes. The solve is physically
  // gauge-invariant, so it may converge to an equivalent pose in a different
  // world frame (the 136deg Kresling / 115deg prism jump). Restore the live
  // pre-weld gauge after solving; this changes no bar length, dihedral, strain,
  // or energy, and makes the topology operation frame-neutral.
  const weldedOriginalNodes = new Set(closedFixture.weldPairs.flatMap((pair) => pair.map(Number)));
  const weldedCanonicalNodes = new Set(Array.from(weldedOriginalNodes, (original) => closedModel.originalToCanonical[original]));
  const nonWeldCanonicalNodes = Array.from(
    { length: closedModel.positions0.length / 3 },
    (_, index) => index,
  ).filter((index) => !weldedCanonicalNodes.has(index));
  const closedFrameRestore = alignPointRowsToTargetFrame(
    closedRelax.positions,
    closedModel.positions0,
    nonWeldCanonicalNodes,
  );
  const closedPositions = flattenPositionRows(closedFrameRestore.rows);
  const closedEnergy = totalModelEnergy(closedModel, closedPositions);
  const closedMaxBarStrain = maxAbsBarStrain(closedModel, closedPositions);
  if (closedMaxBarStrain > RUNTIME_FOLDWELD_STAGE_B_MAX_BAR_STRAIN) {
    throw foldWeldCloseError("B", `welded solve left ${(closedMaxBarStrain * 100).toFixed(1)}% bar strain `
      + `(limit ${(RUNTIME_FOLDWELD_STAGE_B_MAX_BAR_STRAIN * 100).toFixed(0)}%): the material cannot reach this `
      + "closed shape without stretching. Fold and/or pull the seam closer (small per-pair gap) before "
      + "welding, then retry — refusing to promote stretched geometry.");
  }
  const kabsch = kabschRms(closedPositions, closedModel.positions0);
  const topologyWeld = topologyWeldProposalFromClosedModel(
    closedFixture,
    closedModel,
    closedPositions,
    message.requestId,
    {
      energy: closedEnergy,
      maxBarStrain: closedMaxBarStrain,
      kabschRelVsStatic: kabsch.rms_rel,
      converged: closedRelax.converged,
      maxResidualDeg: closedRelax.maxResidualDeg,
    },
  );
  const stageB = {
    type: "foldWeldClose:stageB",
    requestId: message.requestId ?? null,
    fixture: fixture.name,
    seamEdges: fixture.seamEdges,
    weldPairs: fixture.weldPairs,
    positions: Array.from(closedPositions),
    energy: closedEnergy,
    maxBarStrain: closedMaxBarStrain,
    kabschRelVsStatic: kabsch.rms_rel,
    kabschRms: kabsch.rms,
    kabschScale: kabsch.scale,
    iterations: closedRelax.iterations,
    residualStopped: closedRelax.residualStopped,
    converged: closedRelax.converged,
    maxResidualDeg: closedRelax.maxResidualDeg,
    embeddingSource: fixture.embeddingSource,
    embeddingFrameSource: fixture.embeddingFrameSource,
    embeddingFrameRmsRel: fixture.embeddingFrameRmsRel,
    worldFrameRestoreRmsRel: closedFrameRestore.rms_rel,
    explicitTopology,
    seamTargetInheritance: closedFixture.seamTargetInheritance,
    bars: modelBarsForMessage(closedModel),
    triangles: closedModel.triangles.map((tri) => tri.slice()),
    hinges: modelHingesForMessage(closedModel, closedPositions),
    // 案A (weld-view): a loadable welded payload the browser feeds straight into
    // loadPlaygroundPayload() to promote the closed solid to an editable model (picking/anchors).
    // Additive — consumers that ignore it keep the legacy stageB preview behaviour.
    // force-neutral weld (msg 4359): ship closedModel (embedding theta = rest for
    // EVERY hinge, seam included — same treatment as the internal hinges above),
    // not a seam-overwritten variant. runtimeModelWithFoldWeldSeamTargets used to
    // rebake the 14 seam hinges' rest back to the raw design target_fold_angle_deg
    // (often ~-180 deg) instead of their actual embedding dihedral (~34 deg at the
    // fixture's weld state) — a 2-convention mix invisible to stage B's own
    // acceptance check (which correctly measured closedModel/closedRelax) but baked
    // into the shipped payload's model.hinges[].restAngle, so the browser's next
    // relax pass saw a ~146 deg seam residual and drove a collapse. The raw design
    // target is not lost: edges[].target_fold_angle_deg (below, from
    // foldDoc.edges_foldAngle) still carries it as metadata for a future driven
    // fold schedule; it just no longer doubles as this model's physical rest.
    // Store mode commits this proposal through the pure topology reducer. The
    // legacy payload is derived by that same reducer for store-OFF compatibility;
    // the worker never asks the store to replace authority with a completed blob.
    weldProposal: topologyWeld.proposal,
    weldPrimitives: topologyWeld.primitives,
    weldDiagnostics: topologyWeld.diagnostics,
    ...(workerAuthority.authorityMode ? {} : { weldedPayload: topologyWeld.document }),
  };
  self.postMessage(stageB);
}

function compactPlaygroundPayload(payload) {
  if (!payload) return null;
  return {
    schema: payload.schema,
    schema_version: payload.schema_version,
    name: payload.name || "imported_model",
    description: payload.description || "",
    default_progress: defaultProgressFromPlaygroundPayload(payload),
    units: cloneJson(payload.units || {}),
    stiffness: cloneJson(payload.stiffness || {}),
    vertex_class: payload.provenance?.vertex_class || payload.provenance?.bistability?.vertex_class || null,
    topology: cloneJson(payload.topology || null),
    nodes: cloneJson(payload.nodes || []),
    edges: cloneJson(payload.edges || []),
    weld_records: cloneJson(payload.weld_records || []),
    anchors: cloneJson(payload.anchors || []),
    push_candidates: cloneJson(payload.push_candidates || []),
    interaction_hints: cloneJson(payload.interaction_hints || {}),
    // force-neutral weld observability (msg 4370): without these, state.playgroundModel
    // silently drops the weld-close snapshot's hingeResiduals/totalEnergy at all 4
    // compactPlaygroundPayload() call sites, breaking the browser's priority (weld-time
    // snapshot) read path down to its live-hinges fallback.
    hingeResiduals: cloneJson(payload.hingeResiduals || null),
    totalEnergy: Number.isFinite(payload.totalEnergy) ? payload.totalEnergy : null,
  };
}

function normalizedHingeObservability() {
  const designModel = loadedModelTemplate;
  const effectiveModel = model;
  if (!designModel || !effectiveModel) {
    return { hinges: [], reason: "normalized_model_unavailable" };
  }
  const designHinges = Array.isArray(designModel.hinges) ? designModel.hinges : [];
  const effectiveHinges = Array.isArray(effectiveModel.hinges) ? effectiveModel.hinges : [];
  if (designHinges.length === 0) {
    return { hinges: [], reason: "normalized_model_has_no_hinges" };
  }
  if (designHinges.length !== effectiveHinges.length) {
    return {
      hinges: [],
      reason: `normalized_hinge_count_mismatch:${designHinges.length}:${effectiveHinges.length}`,
    };
  }
  const documentEdgeIdByCanonical = new Map();
  for (const edge of playgroundModel?.edges || []) {
    const key = modelEdgeKey(edge?.canonical);
    if (key && edge?.id != null && !documentEdgeIdByCanonical.has(key)) {
      documentEdgeIdByCanonical.set(key, String(edge.id));
    }
  }
  const hinges = [];
  for (let index = 0; index < designHinges.length; index += 1) {
    const design = designHinges[index];
    const effective = effectiveHinges[index];
    const designKey = modelEdgeKey(design.edge);
    const effectiveKey = modelEdgeKey(effective.edge);
    if (!designKey || designKey !== effectiveKey || design.kind !== effective.kind) {
      return { hinges: [], reason: `normalized_hinge_alignment_mismatch:${index}` };
    }
    const designRestRad = Number(design.restAngle);
    const effectiveRestRad = Number(effective.restAngle);
    if (!Number.isFinite(designRestRad) || !Number.isFinite(effectiveRestRad)) {
      return { hinges: [], reason: `normalized_hinge_rest_nonfinite:${index}` };
    }
    const canonicalId = `canonical-edge:${designKey}`;
    hinges.push({
      index,
      edge_id: documentEdgeIdByCanonical.get(designKey) ?? canonicalId,
      canonical_id: canonicalId,
      canonical_edge: designKey,
      edge: design.edge.slice(),
      kind: design.kind,
      assignment: design.kind === "facet_bend"
        ? "F"
        : (design.assignment ?? effective.assignment ?? null),
      design_rest_angle_deg: designRestRad * 180.0 / Math.PI,
      effective_rest_angle_deg: effectiveRestRad * 180.0 / Math.PI,
      source: design.source ?? effective.source ?? null,
    });
  }
  return { hinges, reason: null };
}

function playgroundModelForSnapshot() {
  if (!playgroundModel) return null;
  const observed = normalizedHingeObservability();
  return {
    ...playgroundModel,
    hinges: observed.hinges,
    hinges_reason: observed.reason,
    hinges_source: "worker_normalized_model",
  };
}

function applySuggestedNudge(target, hints = {}) {
  if (!hints.flat_singular_rest) return;
  const amplitude = Number(hints.suggested_nudge_amplitude || 0);
  if (!Number.isFinite(amplitude) || amplitude <= 0) return;
  for (let node = 0; node < target.length / 3; node += 1) {
    const wave = Math.sin((node + 1) * 12.9898) * 0.5 + Math.sin((node + 3) * 4.1414) * 0.5;
    target[3 * node + 2] += amplitude * 0.5 * wave;
  }
}

function foldProgressFromParams(rawParams = {}, payload = loadedPayload) {
  return normalizeFoldProgress(
    rawParams.foldProgress
      ?? rawParams.fold_progress
      ?? rawParams.foldPercent
      ?? rawParams.fold_percent
      ?? rawParams.restDepth
      ?? rawParams.rest_depth,
    defaultProgressFromPlaygroundPayload(payload),
  );
}

function currentStateParamsFromPayload(payload) {
  const state = payload?.current_state || payload?.currentState || {};
  const stateParams = state?.params && typeof state.params === "object" ? state.params : {};
  const out = {};
  for (const source of [payload?.params, stateParams, payload, state]) {
    if (!source || typeof source !== "object") continue;
    for (const key of [
      "foldProgress", "fold_progress", "foldPercent", "fold_percent",
      "restAngleScale", "rest_angle_scale", "restDepth", "rest_depth",
      "axialStiffness", "creaseStiffness", "facetStiffness",
      "creaseRepresentation", "crease_representation",
    ]) {
      if (source[key] != null && out[key] == null) out[key] = source[key];
    }
  }
  return out;
}

function rawCurrentStatePositions(payload) {
  const state = payload?.current_state || payload?.currentState || {};
  return state.positions ?? state.canonical_positions ?? state.relaxed_3d ?? null;
}

function flattenCurrentStatePositions(raw, payload, template) {
  if (raw == null) return null;
  const nodeCount = template.nodeCount;
  if (ArrayBuffer.isView(raw) || (Array.isArray(raw) && raw.every((value) => !Array.isArray(value)))) {
    const flat = Array.from(raw, Number);
    if (flat.length !== nodeCount * 3) {
      throw new Error(`current_state.positions: expected ${nodeCount * 3} coordinates, got ${flat.length}`);
    }
    if (flat.some((value) => !Number.isFinite(value))) {
      throw new Error("current_state.positions: non-finite coordinate");
    }
    return new Float64Array(flat);
  }
  if (!Array.isArray(raw) || raw.some((point) => !Array.isArray(point) || point.length < 2)) {
    throw new Error("current_state.positions: expected flat coordinates or node coordinate rows");
  }
  const rows = raw.map((point) => [
    Number(point[0]),
    Number(point[1]),
    Number(point[2] ?? 0),
  ]);
  if (rows.some((point) => point.some((value) => !Number.isFinite(value)))) {
    throw new Error("current_state.positions: non-finite coordinate");
  }
  if (rows.length === nodeCount) {
    return new Float64Array(rows.flat());
  }
  const payloadNodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
  if (rows.length === payloadNodes.length) {
    const out = new Float64Array(nodeCount * 3);
    const counts = new Float64Array(nodeCount);
    for (let index = 0; index < payloadNodes.length; index += 1) {
      const canonical = Number(payloadNodes[index]?.canonical_index ?? payloadNodes[index]?.canonicalIndex ?? index);
      if (!Number.isInteger(canonical) || canonical < 0 || canonical >= nodeCount) continue;
      out[3 * canonical] += rows[index][0];
      out[3 * canonical + 1] += rows[index][1];
      out[3 * canonical + 2] += rows[index][2];
      counts[canonical] += 1;
    }
    for (let node = 0; node < nodeCount; node += 1) {
      const count = counts[node];
      if (count <= 0) throw new Error(`current_state.positions: missing canonical node ${node}`);
      out[3 * node] /= count;
      out[3 * node + 1] /= count;
      out[3 * node + 2] /= count;
    }
    return out;
  }
  throw new Error(`current_state.positions: expected ${nodeCount} canonical rows, got ${rows.length}`);
}

function currentStateAnchorsFromPayload(payload, nodeCount) {
  const state = payload?.current_state || payload?.currentState || {};
  const explicitMode = state.anchorMode ?? state.anchor_mode ?? null;
  if (explicitMode === "default") return null;
  if (explicitMode === "user") {
    if (Array.isArray(state.userAnchors)) return normalizeAnchors(state.userAnchors, nodeCount);
    if (Array.isArray(state.anchors)) return normalizeAnchors(state.anchors, nodeCount);
    throw new Error("current_state anchorMode=user requires userAnchors or anchors");
  }
  if (Array.isArray(state.userAnchors)) return normalizeAnchors(state.userAnchors, nodeCount);
  if (Array.isArray(state.anchors)) return normalizeAnchors(state.anchors, nodeCount);
  return null;
}

function rebuildDocumentModel(rawParams = {}, preservePositions = true) {
  if (!loadedModelTemplate) return;
  const previous = positions;
  const foldProgress = foldProgressFromParams(rawParams, loadedPayload);
  params = {
    ...params,
    ...rawParams,
    modelSource,
    modelName: playgroundModel?.name || "imported_model",
    foldPercent: foldProgress,
    foldProgress,
    foldDepth: foldProgress,
    restDepth: foldProgress,
    defaultProgress: loadedDefaultProgress,
    restAngleScale: foldProgress,
  };
  if (sheetHingeFamilies && sheetIsUnedited()) {
    model = parametricSheetTargetModel(
      loadedModelTemplate,
      sheetHingeFamilies,
      foldProgress,
      Number(params.angleDeg) || 60.0,
      params.creaseStiffness,
      params.facetStiffness,
    );
  } else {
    // MVP-b: an imported plain developable folds toward the ±180 flat-fold singularity (unreachable for
    // a single-layer bar-hinge). Cap the build target just below it so the model never carries a
    // ±180 rest (fp=1.0 crumple). Other loaded payloads (snap/welded/compliant) are unchanged.
    const targetProgress = importedDevelopableFold ? Math.min(foldProgress, FLAT_FOLD_CAP) : foldProgress;
    lastEffectiveFoldProgress = targetProgress;
    model = cloneModelWithProgress(
      loadedModelTemplate,
      targetProgress,
      params,
      stiffnessParamsFromPayload(loadedPayload),
    );
  }
  positions = previous && preservePositions && previous.length === model.positions0.length
    ? new Float64Array(previous)
    : new Float64Array(model.positions0);
  if (!preservePositions || !previous || previous.length !== model.positions0.length) {
    lastRealizedFoldProgress = null;
    importedFoldInfeasible = null;
  }
  lastRuntimeRestCommit = null;
  if (!preservePositions) applySuggestedNudge(positions, loadedPayload?.interaction_hints || {});
  internalNodes = computeInternalNodes();
  dragConstraint = null;
  lastResult = null;
  resetSnapDetector();
}

function runtimeFoldParamsFromMessage(message = {}) {
  if (message.runtimeRestParams && typeof message.runtimeRestParams === "object") return message.runtimeRestParams;
  if (message.params && typeof message.params === "object") return message.params;
  const out = {};
  for (const key of [
    "foldProgress", "fold_progress", "foldPercent", "fold_percent",
    "restAngleScale", "rest_angle_scale", "restDepth", "rest_depth",
    "axialStiffness", "creaseStiffness", "facetStiffness",
    "creaseRepresentation", "crease_representation",
  ]) {
    if (message[key] != null) out[key] = message[key];
  }
  return out;
}

function maybeCommitRuntimeRestFromSeed(message = {}, source = "seed") {
  if (message.seedReason !== "os-live-held" || message.seedPositions == null) return false;
  commitRuntimeFoldState({
    source,
    positions: message.seedPositions,
    params: runtimeFoldParamsFromMessage(message),
  });
  return true;
}

function commitRuntimeFoldState(message = {}) {
  if (!loadedModelTemplate || !loadedPayload || !model) {
    throw new Error("no loaded document to commit runtime fold state");
  }
  const rawParams = runtimeFoldParamsFromMessage(message);
  const foldProgress = foldProgressFromParams(rawParams, loadedPayload);
  const effectiveProgress = importedDevelopableFold ? Math.min(foldProgress, FLAT_FOLD_CAP) : foldProgress;
  params = {
    ...params,
    ...rawParams,
    modelSource,
    modelName: playgroundModel?.name || "imported_model",
    foldPercent: foldProgress,
    foldProgress,
    foldDepth: foldProgress,
    restDepth: foldProgress,
    defaultProgress: loadedDefaultProgress,
    restAngleScale: foldProgress,
  };
  if (sheetHingeFamilies && sheetIsUnedited()) {
    model = parametricSheetTargetModel(
      loadedModelTemplate,
      sheetHingeFamilies,
      foldProgress,
      Number(params.angleDeg) || 60.0,
      params.creaseStiffness,
      params.facetStiffness,
    );
  } else {
    model = cloneModelWithProgress(
      loadedModelTemplate,
      effectiveProgress,
      params,
      stiffnessParamsFromPayload(loadedPayload),
    );
  }
  const rawPositions = message.positions
    ?? message.seedPositions
    ?? message.currentPositions
    ?? message.current_state?.positions
    ?? null;
  if (rawPositions != null) {
    positions = flattenCurrentStatePositions(rawPositions, loadedPayload, loadedModelTemplate);
  } else if (!positions || positions.length !== model.positions0.length) {
    positions = new Float64Array(model.positions0);
  } else {
    positions = new Float64Array(positions);
  }
  internalNodes = computeInternalNodes();
  dragConstraint = null;
  lastEffectiveFoldProgress = effectiveProgress;
  lastRealizedFoldProgress = effectiveProgress;
  importedFoldInfeasible = null;
  lastFoldDriveResult = {
    rampSteps: 0,
    maxFacetBendDeg: null,
    maxBarStrain: null,
    branchId: null,
    verified: true,
    failed: false,
    driver: "runtime_rest_commit",
    mode: "target_progress_rest",
    startProgress: null,
    targetProgress: effectiveProgress,
  };
  const c = components(model, positions);
  lastResult = {
    positions: new Float64Array(positions),
    converged: true,
    success: true,
    iterations: 0,
    energy: c.axial + c.crease + c.facet_bend,
    components: c,
    gradientRms: 0,
    gradientNorm: 0,
    damping: "target-progress-rest",
    driver: "runtime_rest_commit",
  };
  lastRuntimeRestCommit = {
    source: message.source || "unknown",
    restSource: "target_fold_angle_x_foldProgress",
    foldProgress,
    effectiveFoldProgress: effectiveProgress,
    positionsCommitted: rawPositions != null,
  };
  resetSnapDetector();
  return snapshot("runtimeRestCommit");
}

// Build a runtime bar-and-hinge model from a finite-width compliant_model
// (origami_design_compliant_crease_v1). The strip is already expanded to bars +
// rotational springs, so consumption is a field mapping onto the canonical shape.
// NOTE: the rotational-spring dihedral convention. ijkl = [i, j, k, l] with fold
// edge (j, k). solver.js signedDihedral(faceA, faceB, edge) matches the Python
// rest_angle ONLY with edge = [k, j] (reversed); faceA = [i, j, k], faceB = [j, k, l].
// Verified empirically: every spring residual == 0 at positions0 (zero-energy rest)
// under this convention; the payload's own `edge` field [j, k] flips 8 near-±pi
// springs. Per SCHEMA: do not "validate" model rest signs against edges.
function modelFromCompliant(compliant) {
  if (!compliant || !Array.isArray(compliant.positions0) || !Array.isArray(compliant.bars)) {
    throw new Error("compliant_model requires positions0 and bars");
  }
  const bars = compliant.bars.map((bar) => ({
    i: Number(bar.i),
    j: Number(bar.j),
    length0: Number(bar.length0),
    stiffness: Number(bar.axial_stiffness ?? (Number(bar.area) * Number(bar.youngs_modulus) / Number(bar.length0))),
    source: `${bar.material || ""}#${bar.bar_type ?? ""}`,
  }));
  const hinges = (compliant.springs || []).map((spring) => {
    const [i, j, k, l] = spring.ijkl;
    return {
      edge: [k, j],
      face_a: [i, j, k],
      face_b: [j, k, l],
      rest_angle: Number(spring.rest_angle),
      stiffness: Number(spring.stiffness),
      kind: spring.spring_type === "compliant_crease_bend" ? "crease" : "facet",
      assignment: "",
      source: `${spring.material || ""}#${spring.old_crease_id || ""}`,
    };
  });
  const template = modelFromCanonical({
    node_count: compliant.node_count,
    positions0: compliant.positions0,
    original_positions: compliant.positions0,
    bars,
    hinges,
    triangles: compliant.triangles || [],
  });
  template.metadata = {
    ...template.metadata,
    representation: "compliant",
    rest_energy: compliant.rest_energy,
    counts: compliant.counts,
  };
  return template;
}

// Decide which crease representation to build. Priority: explicit UI request >
// payload default > simple. Compliant requires a compliant_model in the payload.
function chooseCreaseRepresentation(payload, rawParams = {}) {
  const allowed = [];
  if (payload?.model) allowed.push("simple");
  if (payload?.compliant_model) allowed.push("compliant");
  creaseRepresentationAllowed = allowed.length ? allowed : ["simple"];
  const requested = rawParams.creaseRepresentation ?? rawParams.crease_representation ?? params.creaseRepresentation;
  const wantsCompliant = requested === "compliant"
    || (requested == null && payload?.crease_representation?.selected === "compliant");
  if (wantsCompliant && payload?.compliant_model) return "compliant";
  return "simple";
}

// MVP-b fail-closed predicate. TRUE only for an imported plain developable that folds from a flat
// development toward the ±180 flat-fold singularity and has NO snap/bistable/welded/compliant
// interaction — the singularity-risk set the generic clean-fold driver (cap + foldDriveRamp) handles.
// Everything else (parametric FK sheet, beta snap-lock product, Kresling, welded-closed, compliant)
// folds exactly as before. Positive + code-path based (set only in loadPlaygroundPayload) so a
// multistable / snap-lock model can never silently route onto the cap+adaptive driver.
function isFlatDevelopableTemplate(template) {
  if (!template || !(template.positions0?.length) || template.nodeCount < 3) return false;
  const x = template.positions0;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < template.nodeCount; i += 1) {
    for (let a = 0; a < 3; a += 1) { const v = x[3 * i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
  }
  let span = 0; let minRange = Infinity;
  for (let a = 0; a < 3; a += 1) { const r = hi[a] - lo[a]; span = Math.max(span, r); minRange = Math.min(minRange, r); }
  // flat in some coordinate plane: thickness along the thinnest axis is ~0 vs the in-plane span.
  return span > 0 && minRange / span <= IMPORTED_DEVELOPABLE_FLAT_TOL;
}

function classifyImportedDevelopableFold(payload, template, representation) {
  if (representation === "compliant") return false;                          // rest not progress-scaled / non-flat rest
  const hints = payload?.interaction_hints || {};
  if (hints.welded_closed) return false;                                     // closed surface (weld payload) stays closed
  if (hints.reference_snap_path || hints.reference_push_path) return false;  // snap path
  if (Array.isArray(payload?.push_candidates) && payload.push_candidates.length > 0) return false; // snap/bistable/beta
  if (!isFlatDevelopableTemplate(template)) return false;                    // must fold FROM a flat developable
  let maxRestDeg = 0;
  for (const h of template.hinges) {
    if (h.kind === "facet_bend") continue;
    maxRestDeg = Math.max(maxRestDeg, Math.abs(h.restAngle) * 180.0 / Math.PI);
  }
  return maxRestDeg >= IMPORTED_DEVELOPABLE_SINGULAR_DEG;                     // must target the ±180 regime
}

function loadPlaygroundPayload(payload, rawParams = {}) {
  if (!payload || payload.schema !== "origami_design_playground_v1" || !payload.model) {
    throw new Error("expected origami_design_playground_v1 payload with canonical model");
  }
  disposeGpuLiveFoldSession("load-payload");
  lastLiveFoldResult = null;
  modelSource = payload.model_source || payload.modelSource || "json";
  // R2-A (fail-closed): a LOADED payload is never the trusted parametric plain-Miura generator,
  // even if it declares model_source:"sheet". The beta-defect snap-lock product is content-
  // indistinguishable from a clean sheet (flat_singular_rest=true / no bistability marker), so the
  // adaptive-critical allowlist is code-path-based, not payload-marker-based: loaded => false.
  sheetIsSmoothMonotone = false;
  loadedPayload = cloneJson(payload);
  const initialParams = { ...stiffnessParamsFromPayload(payload), ...currentStateParamsFromPayload(payload), ...rawParams };
  creaseRepresentation = chooseCreaseRepresentation(payload, initialParams);
  loadedModelTemplate = creaseRepresentation === "compliant"
    ? modelFromCompliant(payload.compliant_model)
    : modelFromPlaygroundPayload(payload);
  if (modelSource === "sheet" && creaseRepresentation !== "compliant") {
    loadedModelTemplate = hydrateLegacySheetDesignRests(loadedModelTemplate, payload);
  }
  const restoredPositions = flattenCurrentStatePositions(rawCurrentStatePositions(payload), payload, loadedModelTemplate);
  // MVP-b: classify whether this loaded payload is a plain developable to fold via the generic driver
  // (cap + foldDriveRamp). Fail-closed — snap/bistable/welded/compliant/non-flat all return false.
  importedDevelopableFold = classifyImportedDevelopableFold(payload, loadedModelTemplate, creaseRepresentation);
  lastFoldDriveResult = null;
  lastRealizedFoldProgress = null;
  importedFoldInfeasible = null;
  lastRuntimeRestCommit = null;
  loadedDefaultProgress = defaultProgressFromPlaygroundPayload(payload);
  playgroundModel = compactPlaygroundPayload(payload);
  defaultAnchors = defaultAnchorsFromPlaygroundPayload(payload, loadedModelTemplate.nodeCount);
  userAnchorSeed = cloneJson(defaultAnchors);
  userAnchors = currentStateAnchorsFromPayload(payload, loadedModelTemplate.nodeCount);
  editHistory = [];
  editRedoStack = [];
  resetSnapDetector();
  refreshSheetClassification();
  rebuildDocumentModel(initialParams, false);
  if (restoredPositions) {
    positions = restoredPositions;
    lastRealizedFoldProgress = params.foldProgress;
    lastResult = null;
    resetSnapDetector();
  }
}

function chunkPositions(values) {
  const out = [];
  for (let i = 0; i < values.length; i += 3) out.push([values[i], values[i + 1], values[i + 2]]);
  return out;
}

function serializeRuntimeModel(source) {
  return {
    node_count: source.nodeCount,
    positions0: chunkPositions(source.positions0),
    original_positions: chunkPositions(source.originalPositions),
    original_to_canonical: Array.from(source.originalToCanonical || []),
    bars: source.bars.map((bar) => ({
      i: bar.i,
      j: bar.j,
      length0: bar.length0,
      stiffness: bar.stiffness,
      source: bar.source,
    })),
    hinges: source.hinges.map((hinge) => ({
      edge: hinge.edge.slice(),
      face_a: hinge.faceA.slice(),
      face_b: hinge.faceB.slice(),
      rest_angle: hinge.restAngle,
      stiffness: hinge.stiffness,
      kind: hinge.kind,
      assignment: hinge.assignment,
      source: hinge.source,
    })),
    triangles: source.triangles.map((tri) => tri.slice()),
    weld_pairs: source.weldPairs.map((pair) => pair.slice()),
    preweld_gaps: source.preweldGaps.slice(),
    metadata: { ...source.metadata },
  };
}

function uniqueSortedNumbers(values) {
  return Array.from(new Set((values || [])
    .map(Number)
    .filter((value) => Number.isInteger(value) && value >= 0)))
    .sort((a, b) => a - b);
}

function mappedAnchorSetsFromPayload(payload, canon, vertexIds, fallbackAnchors = []) {
  const originalByVertexId = new Map(vertexIds.map((id, index) => [String(id), index]));
  const mapped = [];
  for (const anchor of Array.isArray(payload?.anchors) ? payload.anchors : []) {
    const nodes = [];
    for (const node of anchor.nodes || []) {
      const original = Number(node);
      if (Number.isInteger(original)) nodes.push(canon(original));
    }
    for (const vertexId of anchor.vertex_ids || anchor.vertexIds || []) {
      if (originalByVertexId.has(String(vertexId))) nodes.push(canon(originalByVertexId.get(String(vertexId))));
    }
    const cleanNodes = uniqueSortedNumbers(nodes);
    if (!cleanNodes.length) continue;
    mapped.push({
      ...cloneJson(anchor),
      nodes: cleanNodes,
    });
  }
  return mapped.length ? mapped : fallbackAnchors;
}

function topologyWeldProposalFromClosedModel(fixture, closedModel, closedPositions, requestId, diagnostics = {}) {
  const foldDocument = cloneFoldWeldFoldDoc(fixture.foldDoc);
  const vertexIds = Array.from(foldDocument.x_origami_design_vertex_ids || [], String);
  const directedPairs = (fixture.weldPairs || []).map(([a, b]) => {
    const vertexAId = vertexIds[Number(a)];
    const vertexBId = vertexIds[Number(b)];
    if (!vertexAId || !vertexBId) throw foldWeldCloseError("B", "weld proposal cannot resolve stable vertex IDs");
    return [vertexAId, vertexBId];
  });
  const hingeResiduals = hingeDiagnostics(closedModel, closedPositions).map((row) => ({
    edge_key: modelEdgeKey(row.edge),
    thetaDeg: row.thetaDeg,
    restDeg: row.restDeg,
    residualDeg: row.residualDeg,
  }));
  const options = {
    weldId: `weld_${String(requestId ?? 0).replace(/[^A-Za-z0-9_.:-]/g, "_")}`,
    compiledModel: serializeRuntimeModel(closedModel),
    closedPositions: chunkPositions(closedPositions),
    foldDocument,
    foldWeldProgress: normalizeFoldProgress(fixture.foldWeldProgress, 1),
    hingeResiduals,
    seamEdges: cloneJson(fixture.seamEdges ?? null),
    seamTargetInheritance: cloneJson(fixture.seamTargetInheritance || null),
    sourceIdentity: workerAuthority.identity ? cloneJson(workerAuthority.identity) : null,
    stiffness: cloneJson(fixture.stiffness || {}),
    totalEnergy: totalModelEnergy(closedModel, closedPositions),
    diagnostics: cloneJson(diagnostics),
  };
  const applied = applyTopologyWeld(loadedPayload, directedPairs, options);
  return {
    proposal: { directedPairs: cloneJson(directedPairs), options: cloneJson(options) },
    document: applied.document,
    primitives: applied.primitives,
    diagnostics: applied.diagnostics,
  };
}

function sheetPayloadFromParams(nextParams = {}) {
  const sheetParams = normalizeParams(nextParams);
  const targetRestAngleDeg = foldPercentToRestAngleDeg(1.0);
  const generated = makeMiuraSheet({
    rows: sheetParams.rows,
    cols: sheetParams.cols,
    a: sheetParams.a,
    b: sheetParams.b,
    angleDeg: sheetParams.angleDeg,
    restAngleDeg: targetRestAngleDeg,
    foldDepth: 0.0,
    discretization: sheetParams.discretization,
  });
  const template = modelFromFold(generated, {
    axialStiffness: sheetParams.axialStiffness,
    creaseStiffness: sheetParams.creaseStiffness,
    facetStiffness: sheetParams.facetStiffness,
  });
  const vertexIds = generated.x_origami_design_vertex_ids || generated.vertices_coords.map((_, index) => `v_${index}`);
  const edgeIds = generated.x_origami_design_edge_ids || generated.edges_vertices.map((_, index) => `e_${String(index).padStart(3, "0")}`);
  const nodes = generated.vertices_coords.map((coord, index) => ({
    id: vertexIds[index],
    original_index: index,
    canonical_index: index,
    dev: [coord[0], coord[1]],
    rest3d: [coord[0], coord[1], coord[2] || 0],
  }));
  const edges = generated.edges_vertices.map((pair, index) => {
    const assignment = generated.edges_assignment[index] || "U";
    return {
      id: edgeIds[index],
      vertices: pair.map((node) => vertexIds[node]),
      canonical: pair.map(Number).sort((a, b) => a - b),
      assignment,
      role: assignment === "B" ? "boundary" : assignment === "F" ? "facet" : "crease",
      target_fold_angle_deg: generated.edges_foldAngle[index] || 0,
      is_manufacturing_crease: assignment === "M" || assignment === "V",
      is_simulation_hinge: assignment !== "B",
    };
  });
  return {
    schema: "origami_design_playground_v1",
    schema_version: 1,
    name: "parametric_miura_live",
    description: "Parametric Miura sheet generated as a playground document",
    model_source: "sheet",
    default_progress: sheetParams.foldPercent,
    provenance: {
      vertex_class: "Miura sheet document; local Miura vertices are flat-foldable except edited defects",
      sheet_generator: "webdemo/sheetgen.js",
      flat_fold_lock: "allowed",
    },
    units: {
      length: "model units",
      model_hinge_rest_angle: "radians",
      edges_target_fold_angle: "degrees",
    },
    stiffness: {
      axial: sheetParams.axialStiffness,
      crease: sheetParams.creaseStiffness,
      facet: sheetParams.facetStiffness,
      fold_angle_scale: 1.0,
      hinge_rest: "target_fold_angle",
    },
    topology: {
      euler_characteristic: 1,
      original_nodes: template.originalPositions.length / 3,
      canonical_nodes: template.nodeCount,
      weld_pair_count: 0,
      max_preweld_gap: 0,
    },
    model: serializeRuntimeModel(template),
    hinge_roles: template.hinges.map((hinge) => (hinge.kind === "facet_bend" ? "facet" : "crease")),
    nodes,
    edges,
    weld_records: [],
    anchors: [],
    push_candidates: nodes.map((node) => ({ vertex_id: node.id, node: node.canonical_index })),
    interaction_hints: {
      flat_singular_rest: true,
      rest_energy: 0,
      generated_sheet_params: { ...sheetParams, targetRestAngleDeg },
    },
  };
}

function buildModel(nextParams = {}, preservePositions = true, initialState = "auto") {
  disposeGpuLiveFoldSession("build-sheet");
  lastLiveFoldResult = null;
  const previous = positions;
  const previousFoldPercent = params.foldPercent ?? 0.0;
  const sheetParams = normalizeParams(nextParams);
  const payload = sheetPayloadFromParams(sheetParams);
  fold = makeMiuraSheet({
    rows: sheetParams.rows,
    cols: sheetParams.cols,
    a: sheetParams.a,
    b: sheetParams.b,
    angleDeg: sheetParams.angleDeg,
    restAngleDeg: foldPercentToRestAngleDeg(1.0),
    foldDepth: 0.0,
    discretization: sheetParams.discretization,
  });
  modelSource = "sheet";
  // R2-A: this is the parametric plain-Miura generator (makeMiuraSheet, defect-free) => the
  // smooth-monotone fold the adaptive-critical lever was validated on. If a future variant bakes
  // a defect / multistable cell into this path, set this false in that branch (and the lever stays off).
  sheetIsSmoothMonotone = true;
  importedDevelopableFold = false; // parametric FK path, not the imported generic driver
  lastRealizedFoldProgress = null;
  importedFoldInfeasible = null;
  loadedPayload = cloneJson(payload);
  loadedModelTemplate = modelFromPlaygroundPayload(payload);
  loadedDefaultProgress = defaultProgressFromPlaygroundPayload(payload);
  playgroundModel = compactPlaygroundPayload(payload);
  editHistory = [];
  editRedoStack = [];
  resetSnapDetector();
  userAnchorSeed = [];
  defaultAnchors = [];
  if (loadedModelTemplate.nodeCount > 0) defaultAnchors = [{ node: 0, axes: PIN_AXES.full.slice() }];
  refreshSheetClassification();
  rebuildDocumentModel(sheetParams, preservePositions);
  const flat = flatFoldPositions(fold, model, params.foldPercent);
  flatTarget = flat;
  const explicitInitialState = initialState !== "auto";
  const blend = nearFlatBlend(params.foldPercent);
  const familyTargetActive = sheetFamilyTargetActive();
  if (initialState === "flat" || flatFoldLockActive(params.foldPercent)) {
    positions = new Float64Array(flat);
  } else if (initialState === "open" || initialState === "rest" || openFoldLockActive(params.foldPercent)) {
    positions = new Float64Array(model.positions0);
  } else {
    positions = previous && preservePositions && previous.length === model.positions0.length
      ? new Float64Array(previous)
      : new Float64Array(blend > 0 ? flat : model.positions0);
  }
  if (!familyTargetActive && !explicitInitialState && previous && preservePositions && params.foldPercent < previousFoldPercent && params.foldPercent < 0.82 && !openFoldLockActive(params.foldPercent)) {
    const openWeight = Math.max(0, Math.min(1, (0.82 - params.foldPercent) / 0.32));
    for (let i = 0; i < positions.length; i += 1) {
      positions[i] = positions[i] * (1 - openWeight) + model.positions0[i] * openWeight;
    }
  }
  if (!familyTargetActive && blend > 0 && !flatFoldLockActive(params.foldPercent)) {
    const blendWeight = params.foldPercent >= 0.995 || Math.abs(params.foldPercent - previousFoldPercent) > 0.25 ? blend : blend * 0.45;
    for (let i = 0; i < positions.length; i += 1) {
      positions[i] = positions[i] * (1 - blendWeight) + flat[i] * blendWeight;
    }
  }
  defaultAnchors = computeAnchors();
  if (userAnchors !== null) userAnchors = cleanAnchors(userAnchors);
  internalNodes = computeInternalNodes();
  dragConstraint = null;
  lastResult = null;
  resetSnapDetector();
}

function createEditCheckpoint() {
  return {
    modelSource,
    payload: cloneJson(loadedPayload),
    positions: Array.from(positions || []),
    params: { ...params },
  };
}

function pushEditCheckpoint() {
  if (!loadedPayload || !positions) return;
  editHistory.push(createEditCheckpoint());
  if (editHistory.length > EDIT_HISTORY_LIMIT) editHistory.shift();
  editRedoStack = [];
}

function restoreEditCheckpoint(checkpoint) {
  if (!checkpoint?.payload) return false;
  modelSource = checkpoint.modelSource || checkpoint.payload.model_source || checkpoint.payload.modelSource || "json";
  // R2-A (fail-closed): a checkpoint restore is an edit-history state, not the pristine parametric
  // generator output => never re-enable the adaptive lever from a restore.
  sheetIsSmoothMonotone = false;
  // MVP-b (fail-closed): a restored checkpoint is an edited state, not the pristine imported
  // developable => never re-enable the cap+driver from a restore (edits may break developability).
  importedDevelopableFold = false;
  lastRealizedFoldProgress = null;
  importedFoldInfeasible = null;
  loadedPayload = cloneJson(checkpoint.payload);
  loadedModelTemplate = modelFromPlaygroundPayload(loadedPayload);
  loadedDefaultProgress = defaultProgressFromPlaygroundPayload(loadedPayload);
  playgroundModel = compactPlaygroundPayload(loadedPayload);
  defaultAnchors = defaultAnchorsFromPlaygroundPayload(loadedPayload, loadedModelTemplate.nodeCount);
  userAnchorSeed = cloneJson(defaultAnchors);
  refreshSheetClassification();
  const foldProgress = foldProgressFromParams(checkpoint.params || params, loadedPayload);
  params = {
    ...params,
    ...(checkpoint.params || {}),
    modelSource,
    modelName: playgroundModel?.name || "imported_model",
    foldPercent: foldProgress,
    foldProgress,
    foldDepth: foldProgress,
    restDepth: foldProgress,
    defaultProgress: loadedDefaultProgress,
    restAngleScale: foldProgress,
  };
  model = cloneModelWithProgress(
    loadedModelTemplate,
    foldProgress,
    params,
    stiffnessParamsFromPayload(loadedPayload),
  );
  positions = new Float64Array(checkpoint.positions || loadedModelTemplate.positions0);
  if (modelSource === "sheet" && fold) flatTarget = flatFoldPositions(fold, model, params.foldPercent);
  internalNodes = computeInternalNodes();
  dragConstraint = null;
  lastResult = null;
  resetSnapDetector();
  return true;
}

function parseCanonicalEdgeId(id) {
  const match = String(id || "").match(/^canonical-edge:([0-9]+),([0-9]+)$/);
  return match ? modelEdgeKey([Number(match[1]), Number(match[2])]) : null;
}

function findPayloadEdgeIndex(selector = {}) {
  const edges = loadedPayload?.edges || [];
  const explicitIndex = Number(selector.edgeIndex);
  if (Number.isInteger(explicitIndex) && explicitIndex >= 0 && explicitIndex < edges.length) return explicitIndex;
  const id = selector.edgeId ?? selector.id;
  const canonicalKey = modelEdgeKey(selector.canonical) || parseCanonicalEdgeId(id);
  return edges.findIndex((edge) => {
    if (id != null && String(edge.id) === String(id)) return true;
    return canonicalKey && modelEdgeKey(edge.canonical) === canonicalKey;
  });
}

function assignmentForTarget(angleDeg, fallback = "U") {
  const angle = Number(angleDeg);
  if (angle > 0) return "V";
  if (angle < 0) return "M";
  return fallback;
}

function scaleDocumentHingeRest(payload, edge, scale, assignment) {
  const key = modelEdgeKey(edge.canonical);
  if (!key) throw new Error("selected edge has no canonical solver edge");
  let count = 0;
  for (const hinge of payload.model?.hinges || []) {
    if (hinge.kind === "facet_bend") continue;
    if (modelEdgeKey(hinge.edge) !== key) continue;
    hinge.rest_angle = Number(hinge.rest_angle) * scale;
    hinge.assignment = assignment;
    count += 1;
  }
  if (count === 0) throw new Error("selected edge has no editable crease hinge");
}

function edgeListedInWeldRecords(payload, edge) {
  const id = String(edge?.id ?? "");
  const key = modelEdgeKey(edge?.canonical);
  for (const record of payload?.weld_records || []) {
    for (const seam of record.seam_edges || []) {
      for (const seamEdgeId of seam || []) {
        if (id && String(seamEdgeId) === id) return true;
      }
    }
    for (const target of record.seam_targets || []) {
      if (key && String(target?.edge_key || "") === key) return true;
      for (const edgeId of target?.edge_ids || []) {
        if (id && String(edgeId) === id) return true;
      }
    }
  }
  return false;
}

function boundaryEdgeEditAllowed(edge, message = {}) {
  if ((edge?.role || "") !== "boundary") return false;
  const operation = message.operation || message.op || "flip";
  if (operation !== "setTargetAngle") return false;
  return message.allowBoundarySeamEdit === true || edgeListedInWeldRecords(loadedPayload, edge);
}

function markPayloadEdited(payload, edit) {
  payload.provenance = { ...(payload.provenance || {}) };
  payload.provenance.playground_edits = [
    ...(payload.provenance.playground_edits || []),
    { ...edit, ts: new Date().toISOString() },
  ].slice(-20);
  payload.model.metadata = { ...(payload.model.metadata || {}), edited_in_playground: true };
}

function applyEdgeEdit(message = {}) {
  if (!loadedPayload || !loadedModelTemplate) throw new Error("no loaded document to edit");
  const edgeIndex = findPayloadEdgeIndex(message.edge || message);
  if (edgeIndex < 0) throw new Error("selected edge was not found in the document");
  const draft = cloneJson(loadedPayload);
  const edge = draft.edges[edgeIndex];
  const isBoundarySeamEdit = boundaryEdgeEditAllowed(edge, message);
  if (!isBoundarySeamEdit && ((edge.role || "crease") !== "crease" || edge.is_simulation_hinge === false)) {
    throw new Error("only crease simulation edges are editable in v1");
  }
  const oldTarget = Number(edge.target_fold_angle_deg ?? 0);
  const oldAssignment = String(edge.assignment || assignmentForTarget(oldTarget));
  let nextTarget = oldTarget;
  let nextAssignment = oldAssignment;
  let scale = 1.0;
  const operation = message.operation || message.op || "flip";
  if (operation === "flip") {
    if (Math.abs(oldTarget) <= 1.0e-12) throw new Error("cannot flip a zero target crease");
    nextTarget = -oldTarget;
    nextAssignment = oldAssignment === "M" ? "V" : oldAssignment === "V" ? "M" : assignmentForTarget(nextTarget, oldAssignment);
    scale = -1.0;
  } else if (operation === "setTargetAngle") {
    nextTarget = Math.max(-180, Math.min(180, Number(message.targetFoldAngleDeg ?? message.angleDeg)));
    if (!Number.isFinite(nextTarget)) throw new Error("target angle must be finite");
    if (!isBoundarySeamEdit && Math.abs(oldTarget) <= 1.0e-12 && Math.abs(nextTarget) > 1.0e-12) {
      throw new Error("v1 cannot create a nonzero target from a zero target edge");
    }
    scale = Math.abs(oldTarget) <= 1.0e-12 ? 1.0 : nextTarget / oldTarget;
    // Shuto要望 (2026-07-09): honor an explicit assignment when provided (bulk "Neutral" sends
    // targetFoldAngleDeg:0 + assignment:"B" to make a crease flat/neutral — otherwise
    // assignmentForTarget(0, old) keeps the old M/V, so a zeroed crease would still read as M/V).
    // Only B/M/V are accepted; anything else falls back to sign-derived assignment.
    const forcedAssignment = message.assignment;
    nextAssignment = (forcedAssignment === "B" || forcedAssignment === "M" || forcedAssignment === "V")
      ? forcedAssignment
      : assignmentForTarget(nextTarget, oldAssignment);
  } else {
    throw new Error(`unknown edge edit operation: ${operation}`);
  }
  pushEditCheckpoint();
  edge.target_fold_angle_deg = nextTarget;
  edge.assignment = nextAssignment;
  edge.is_manufacturing_crease = nextAssignment === "M" || nextAssignment === "V";
  if (isBoundarySeamEdit) {
    edge.role = "boundary";
    edge.is_simulation_hinge = false;
  } else {
    scaleDocumentHingeRest(draft, edge, scale, nextAssignment);
  }
  markPayloadEdited(draft, {
    operation,
    edge_id: edge.id,
    canonical: edge.canonical,
    old_target_fold_angle_deg: oldTarget,
    target_fold_angle_deg: nextTarget,
    boundary_seam_edit: isBoundarySeamEdit,
    scale,
  });
  loadedPayload = draft;
  loadedModelTemplate = modelFromPlaygroundPayload(loadedPayload);
  loadedDefaultProgress = defaultProgressFromPlaygroundPayload(loadedPayload);
  playgroundModel = compactPlaygroundPayload(loadedPayload);
  refreshSheetClassification();
  rebuildDocumentModel(params, true);
  lastRealizedFoldProgress = null;
  importedFoldInfeasible = null;
  if (modelSource === "sheet" && fold) flatTarget = flatFoldPositions(fold, model, params.foldPercent);
  resetSnapDetector();
  return { edgeIndex, edge: cloneJson(edge), scale };
}

function undoEdit() {
  const checkpoint = editHistory.pop();
  if (!checkpoint) return false;
  editRedoStack.push(createEditCheckpoint());
  resetSnapDetector();
  return restoreEditCheckpoint(checkpoint);
}

function redoEdit() {
  const checkpoint = editRedoStack.pop();
  if (!checkpoint) return false;
  editHistory.push(createEditCheckpoint());
  resetSnapDetector();
  return restoreEditCheckpoint(checkpoint);
}

function triangleKey(face) {
  return face.join(",");
}

function faceStrainRows(diagnostics) {
  const faceIndex = new Map(model.triangles.map((face, index) => [triangleKey(face), index]));
  const values = new Array(model.triangles.length).fill(0);
  for (const row of diagnostics) {
    const value = row.residualAbsDeg;
    const a = faceIndex.get(triangleKey(row.faceA));
    const b = faceIndex.get(triangleKey(row.faceB));
    if (a !== undefined) values[a] = Math.max(values[a], value);
    if (b !== undefined) values[b] = Math.max(values[b], value);
  }
  return values;
}

// ⑰ strain view (axial): per-node |bar strain| aggregate for smooth vertex-color
// interpolation (OS convention: a node's color reflects its worst incident bar).
// Aggregate = max, not mean, to keep the same "worst case is visible" convention
// faceStrainRows already uses for the residual view.
function nodeAxialStrainRows(barStrainArr) {
  const values = new Array(model.nodeCount).fill(0);
  model.bars.forEach((bar, index) => {
    const v = Math.abs(barStrainArr[index] || 0);
    if (v > values[bar.i]) values[bar.i] = v;
    if (v > values[bar.j]) values[bar.j] = v;
  });
  return values;
}

// ⑰ strain view (residual): per-node hinge-residual aggregate (both crease and
// facet_bend kinds — same diagnostics set the legacy face view colored), attributed
// to the hinge's own edge nodes so the residual reads as localized at the crease
// (matches the PTD physics: residual is a property of the crease line, not the
// panel interior). Aggregate = max, same convention as faceStrainRows.
function nodeHingeResidualRows(diagnostics) {
  const values = new Array(model.nodeCount).fill(0);
  for (const row of diagnostics) {
    const [a, b] = row.edge;
    const v = row.residualAbsDeg;
    if (a !== undefined && v > values[a]) values[a] = v;
    if (b !== undefined && v > values[b]) values[b] = v;
  }
  return values;
}

function currentFixedDofs() {
  const fixed = new Set();
  for (const anchor of effectiveAnchors(defaultAnchors, userAnchors, model.nodeCount).anchors) {
    for (let axis = 0; axis < 3; axis += 1) {
      if (anchor.axes[axis]) fixed.add(3 * anchor.node + axis);
    }
  }
  for (const constraint of dragConstraint || []) {
    if (constraint.constraintType === "linear") continue;
    const axes = normalizePinAxes(constraint.axes);
    for (let axis = 0; axis < 3; axis += 1) {
      if (axes[axis]) fixed.add(3 * constraint.node + axis);
    }
  }
  return Array.from(fixed).sort((a, b) => a - b);
}

function currentLinearConstraints() {
  return (dragConstraint || [])
    .filter((constraint) => constraint.constraintType === "linear" && constraint.blockedByFixedDofs !== true)
    .map((constraint) => ({
      ...constraint,
      direction: constraint.direction.slice(),
      requestedDirection: constraint.requestedDirection.slice(),
      fixedAxes: constraint.fixedAxes.slice(),
    }));
}

function directionalConstraintProjectionState() {
  return (dragConstraint || [])
    .filter((constraint) => constraint.constraintType === "linear")
    .map((constraint) => ({
      node: constraint.node,
      requestedDirection: constraint.requestedDirection.slice(),
      effectiveDirection: constraint.blockedByFixedDofs ? null : constraint.direction.slice(),
      requestedDistance: constraint.requestedDistance,
      targetProjection: constraint.blockedByFixedDofs ? null : constraint.targetProjection,
      fixedAxes: constraint.fixedAxes.slice(),
      projectedByFixedDofs: constraint.projectedByFixedDofs === true,
      blockedByFixedDofs: constraint.blockedByFixedDofs === true,
    }));
}

function fixedDofsSignature(fixedDofs) {
  return (fixedDofs || []).join(",");
}

function inferredSolverFixedMask(fixedDofs, linearConstraints = currentLinearConstraints()) {
  const constrainedDofCount = (fixedDofs || []).length + (linearConstraints || []).length;
  if (constrainedDofCount > 0) {
    return { solverFixedNodes: [], solverFixedDofCount: constrainedDofCount };
  }
  return {
    solverFixedNodes: model.nodeCount > 0 ? [0] : [],
    solverFixedDofCount: model.nodeCount > 0 ? 3 : 0,
  };
}

function solverFixedMaskInfo(fixedDofs) {
  const signature = fixedDofsSignature(fixedDofs);
  const linearConstraints = currentLinearConstraints();
  for (const source of linearConstraints.length > 0 ? [] : [lastFoldDriveResult, lastLiveFoldResult]) {
    if (
      source
      && source.fixedDofsSignature === signature
      && Array.isArray(source.solverFixedNodes)
      && Number.isFinite(Number(source.solverFixedDofCount))
    ) {
      return {
        solverFixedNodes: source.solverFixedNodes.slice(),
        solverFixedDofCount: Number(source.solverFixedDofCount),
      };
    }
  }
  return inferredSolverFixedMask(fixedDofs, linearConstraints);
}

function disposeGpuLiveFoldSession(reason = "reset") {
  if (gpuLiveFoldSession) {
    try { gpuLiveFoldSession.destroy(); } catch (_) { /* best effort */ }
  }
  gpuLiveFoldSession = null;
  gpuLiveFoldSignature = null;
  if (lastLiveFoldResult) {
    lastLiveFoldResult = {
      ...lastLiveFoldResult,
      liveDampingEnabled: false,
      disposedReason: reason,
    };
  }
}

function importedLiveFoldEligible() {
  const hints = loadedPayload?.interaction_hints || {};
  return Boolean(
    gpuCreateLiveFoldSession
    && !gpuFoldForceCpu
    && importedDevelopableFold
    && loadedModelTemplate
    && modelSource === "json"
    && creaseRepresentation !== "compliant"
    && !snapSession
    && !dragConstraint
    && !hints.welded_closed
    && !hints.reference_snap_path
    && !hints.reference_push_path
    && !(Array.isArray(loadedPayload?.push_candidates) && loadedPayload.push_candidates.length > 0)
  );
}

function liveFoldSignature(targetModel, fixedDofs) {
  return [
    targetModel?.nodeCount ?? 0,
    targetModel?.bars?.length ?? 0,
    targetModel?.hinges?.length ?? 0,
    creaseRepresentation,
    fixedDofs.join(","),
  ].join(":");
}

async function runImportedLiveFoldPreview(rawParams = {}, options = {}) {
  rebuildDocumentModel(rawParams, true);
  const targetProgress = importedTargetProgress();
  const targetModel = importedFoldTemplateModel();
  const eligible = importedLiveFoldEligible();
  if (!eligible) {
    disposeGpuLiveFoldSession("not-eligible");
    lastLiveFoldResult = {
      eligible: false,
      targetProgress,
      source: null,
      liveDampingEnabled: false,
      reason: gpuFoldForceCpu ? "forced-cpu" : (gpuFoldLoadError || "not-imported-developable"),
    };
    return lastLiveFoldResult;
  }

  const fixedDofs = currentFixedDofs();
  const signature = liveFoldSignature(targetModel, fixedDofs);
  const fixedDofsSig = fixedDofsSignature(fixedDofs);
  if (!gpuLiveFoldSession || gpuLiveFoldSignature !== signature) {
    disposeGpuLiveFoldSession("signature-change");
    const startProgress = Number.isFinite(lastLiveFoldResult?.realizedProgress)
      ? lastLiveFoldResult.realizedProgress
      : Number.isFinite(lastRealizedFoldProgress)
        ? lastRealizedFoldProgress
        : 0;
    gpuLiveFoldSession = await gpuCreateLiveFoldSession(targetModel, {
      startPositions: positions,
      startFraction: startProgress,
      fixedDofs,
      flatFoldCap: 1.0,
      stepsPerFrame: Number(options.maxSubsteps) || 300,
      liveDtScale: Number.isFinite(Number(options.liveDtScale)) ? Number(options.liveDtScale) : undefined,
      zeta: Number.isFinite(Number(options.zeta)) ? Number(options.zeta) : undefined,
      restUpdateSegments: Number.isFinite(Number(options.restUpdateSegments)) ? Number(options.restUpdateSegments) : undefined,
      maxRestDeltaPerFrame: Number.isFinite(Number(options.maxRestDeltaPerFrame)) ? Number(options.maxRestDeltaPerFrame) : undefined,
    });
    gpuLiveFoldSignature = signature;
  }

  const frame = await gpuLiveFoldSession.stepFrame({
    targetFraction: targetProgress,
    maxSubsteps: Number(options.maxSubsteps) || 300,
    restUpdateSegments: Number.isFinite(Number(options.restUpdateSegments)) ? Number(options.restUpdateSegments) : undefined,
    maxRestDeltaPerFrame: Number.isFinite(Number(options.maxRestDeltaPerFrame)) ? Number(options.maxRestDeltaPerFrame) : undefined,
  });
  positions = new Float64Array(frame.positions);
  const c = components(model, positions);
  const solverFixedNodes = Array.from(frame.diagnostics.effectiveFixedNodes || gpuLiveFoldSession.effectiveFixedNodes || []);
  const solverFixedDofCount = Number(frame.diagnostics.freeMaskFixedDofCount ?? gpuLiveFoldSession.freeMaskFixedDofCount ?? fixedDofs.length);
  lastResult = {
    positions,
    success: true,
    iterations: frame.diagnostics.totalSteps,
    energy: c.axial + c.crease + c.facet_bend,
    components: c,
    gradientRms: null,
    gradientNorm: null,
    damping: "gpu-live",
    driver: "gpu_live_preview",
    solverFixedNodes,
    solverFixedDofCount,
  };
  lastLiveFoldResult = {
    eligible: true,
    targetProgress,
    realizedProgress: Number.isFinite(frame.foldProgress) ? frame.foldProgress : targetProgress,
    source: frame.diagnostics.source,
    liveDampingEnabled: frame.diagnostics.liveDampingEnabled === true,
    frameSteps: frame.diagnostics.frameSteps,
    totalSteps: frame.diagnostics.totalSteps,
    frameCount: frame.diagnostics.frameCount,
    dt: frame.diagnostics.dt,
    zeta: frame.diagnostics.zeta,
    fixedDofsSignature: fixedDofsSig,
    solverFixedNodes,
    solverFixedDofCount,
  };
  postFoldFrame(frame.positions, frame.foldProgress, {
    ...frame.diagnostics,
    requestId: options.requestId ?? null,
    iters: frame.diagnostics.totalSteps,
    solverFixedNodes,
    solverFixedDofCount,
  });
  return lastLiveFoldResult;
}

function applyDragConstraint() {
  if (!dragConstraint) return;
  const linearConstraints = currentLinearConstraints();
  enforceLinearConstraintPositions(positions, linearConstraints);
  for (const constraint of dragConstraint) {
    if (constraint.constraintType === "linear") continue;
    const offset = 3 * constraint.node;
    const axes = normalizePinAxes(constraint.axes);
    for (let axis = 0; axis < 3; axis += 1) {
      if (axes[axis]) positions[offset + axis] = constraint.position[axis];
    }
  }
}

function applySeedPositions(seedPositions, context = "seedPositions") {
  if (seedPositions == null) return false;
  if (!positions) throw new Error(`${context}: no live positions to seed`);
  const source = ArrayBuffer.isView(seedPositions)
    ? seedPositions
    : (Array.isArray(seedPositions) ? seedPositions : null);
  if (!source || source.length !== positions.length) {
    throw new Error(`${context}: expected ${positions.length} coordinates, got ${source?.length ?? "invalid"}`);
  }
  const next = new Float64Array(source.length);
  for (let index = 0; index < source.length; index += 1) {
    const value = Number(source[index]);
    if (!Number.isFinite(value)) throw new Error(`${context}: non-finite coordinate at ${index}`);
    next[index] = value;
  }
  positions = next;
  return true;
}

function pointAt(source, node) {
  const offset = 3 * node;
  return [source[offset], source[offset + 1], source[offset + 2]];
}

function edgeKeyForNodes(a, b) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function faceKey(face) {
  return face.slice().map(Number).sort((a, b) => a - b).join(",");
}

function triangleEdgeMap(triangles) {
  const byEdge = new Map();
  const byFace = new Map();
  triangles.forEach((tri, index) => {
    byFace.set(faceKey(tri), index);
    for (let corner = 0; corner < tri.length; corner += 1) {
      const key = edgeKeyForNodes(tri[corner], tri[(corner + 1) % tri.length]);
      if (!byEdge.has(key)) byEdge.set(key, []);
      byEdge.get(key).push(index);
    }
  });
  return { byEdge, byFace };
}

function elementEnergyDiagnostics(hingeRows = hingeDiagnostics(model, positions)) {
  const triMap = triangleEdgeMap(model.triangles);
  const faceValues = new Array(model.triangles.length).fill(0);
  const bars = model.bars.map((bar, index) => {
    const pi = pointAt(positions, bar.i);
    const pj = pointAt(positions, bar.j);
    const length = Math.hypot(pj[0] - pi[0], pj[1] - pi[1], pj[2] - pi[2]);
    const residual = length - bar.length0;
    const value = 0.5 * bar.stiffness * residual ** 2;
    const adjacentFaces = triMap.byEdge.get(edgeKeyForNodes(bar.i, bar.j)) || [];
    const faceShare = adjacentFaces.length ? value / adjacentFaces.length : 0;
    for (const faceIndex of adjacentFaces) faceValues[faceIndex] += faceShare;
    return {
      kind: "axial_bar",
      index,
      edge: [bar.i, bar.j],
      value,
      stiffness: bar.stiffness,
      residual,
      residualType: "length",
      length,
      restLength: bar.length0,
      source: bar.source || null,
      adjacentFaces,
    };
  });
  const hinges = hingeRows.map((row, index) => {
    const hinge = model.hinges[index];
    const value = 0.5 * hinge.stiffness * row.residual ** 2;
    const adjacentFaces = [triMap.byFace.get(faceKey(hinge.faceA)), triMap.byFace.get(faceKey(hinge.faceB))]
      .filter((faceIndex) => Number.isInteger(faceIndex));
    const faceShare = adjacentFaces.length ? value / adjacentFaces.length : 0;
    for (const faceIndex of adjacentFaces) faceValues[faceIndex] += faceShare;
    return {
      kind: row.kind === "facet_bend" ? "facet_bend" : "crease",
      index,
      edge: row.edge.slice(),
      value,
      stiffness: hinge.stiffness,
      residual: row.residual,
      residualType: "angle",
      theta: row.theta,
      restAngle: row.restAngle,
      thetaDeg: row.thetaDeg,
      restDeg: row.restDeg,
      residualDeg: row.residualDeg,
      assignment: row.assignment,
      source: row.source || null,
      adjacentFaces,
    };
  });
  const maxBar = bars.reduce((acc, row) => Math.max(acc, row.value), 0);
  const maxHinge = hinges.reduce((acc, row) => Math.max(acc, row.value), 0);
  const maxFace = faceValues.reduce((acc, value) => Math.max(acc, value), 0);
  return {
    units: "energy",
    scale: "0.5*k*residual^2",
    bars,
    hinges,
    faceValues,
    maxBar,
    maxHinge,
    maxFace,
    maxElement: Math.max(maxBar, maxHinge, maxFace, 1.0e-12),
    total: bars.reduce((acc, row) => acc + row.value, 0) + hinges.reduce((acc, row) => acc + row.value, 0),
  };
}

function normalizeDragConstraints(message) {
  const rows = Array.isArray(message.constraints)
    ? message.constraints
    : [{
      node: message.node,
      position: message.position,
      axes: message.axes,
      direction: message.direction,
      distance: message.distance ?? message.magnitude,
    }];
  const constraints = [];
  const seen = new Set();
  for (const row of rows) {
    const node = Number(row?.node);
    if (!Number.isInteger(node) || !internalNodes.includes(node) || seen.has(node)) continue;
    const offset = 3 * node;
    const base = [positions[offset], positions[offset + 1], positions[offset + 2]];
    if (row?.direction != null) {
      const [linear] = normalizeLinearConstraints([{
        node,
        direction: row.direction,
        targetProjection: row.targetProjection ?? row.target_projection,
        position: row.position,
        distance: row.distance ?? row.magnitude,
        referencePosition: row.referencePosition ?? row.reference_position ?? base,
      }], model.nodeCount, positions);
      constraints.push({ ...linear, constraintType: "linear" });
      seen.add(node);
      continue;
    }
    const position = Array.isArray(row.position) ? row.position.map(Number) : base;
    constraints.push({
      node,
      constraintType: "cartesian",
      axes: normalizePinAxes(row.axes),
      position: [0, 1, 2].map((axis) => Number.isFinite(position[axis]) ? position[axis] : base[axis]),
    });
    seen.add(node);
  }
  const fixedDofs = new Set();
  for (const anchor of effectiveAnchors(defaultAnchors, userAnchors, model.nodeCount).anchors) {
    for (let axis = 0; axis < 3; axis += 1) {
      if (anchor.axes[axis]) fixedDofs.add(3 * anchor.node + axis);
    }
  }
  for (const constraint of constraints) {
    if (constraint.constraintType === "linear") continue;
    const axes = normalizePinAxes(constraint.axes);
    for (let axis = 0; axis < 3; axis += 1) {
      if (axes[axis]) fixedDofs.add(3 * constraint.node + axis);
    }
  }
  const linearRows = constraints.filter((constraint) => constraint.constraintType === "linear");
  const projection = projectLinearConstraintsToFreeDofs(linearRows, fixedDofs, positions);
  const projectedByNode = new Map(
    [...projection.active, ...projection.blocked].map((constraint) => [constraint.node, {
      ...constraint,
      constraintType: "linear",
    }]),
  );
  return constraints.map((constraint) => (
    constraint.constraintType === "linear" ? projectedByNode.get(constraint.node) : constraint
  ));
}

function directionalDistanceIdentityRequest(message) {
  const rows = Array.isArray(message.constraints)
    ? message.constraints
    : [{
      direction: message.direction,
      distance: message.distance ?? message.magnitude,
      position: message.position,
      targetProjection: message.targetProjection ?? message.target_projection,
    }];
  return rows.length > 0 && rows.every((row) => (
    row?.direction != null
    && row?.position == null
    && row?.targetProjection == null
    && row?.target_projection == null
    && Number(row?.distance ?? row?.magnitude) === 0
  ));
}

function runtimeNodeIndex(nodeId) {
  const stableId = String(nodeId || "");
  const payloadNode = (loadedPayload?.nodes || []).find((node) => String(node?.id || "") === stableId);
  const payloadIndex = Number(payloadNode?.canonical_index);
  if (Number.isInteger(payloadIndex) && internalNodes.includes(payloadIndex)) return payloadIndex;
  const numeric = /^(?:v_|canonical-node:)(\d+)$/.exec(stableId);
  const fallback = numeric ? Number(numeric[1]) : NaN;
  if (Number.isInteger(fallback) && internalNodes.includes(fallback)) return fallback;
  const error = new Error(`runtime node ${stableId} does not resolve to a canonical solver node`);
  error.code = "runtime_node_missing";
  throw error;
}

function runtimeForceConstraint(args) {
  const node = runtimeNodeIndex(args.nodeId);
  const offset = 3 * node;
  const base = [positions[offset], positions[offset + 1], positions[offset + 2]];
  return {
    node,
    direction: args.direction.slice(),
    distance: args.magnitude,
    referencePosition: base,
  };
}

function runtimeCommandEnvelope(message, commandId) {
  const envelope = message?.runtimeCommand;
  if (!envelope) return null;
  if (envelope.commandId !== commandId) {
    const error = new Error(`expected runtime command ${commandId}; got ${envelope.commandId}`);
    error.code = "runtime_command_mismatch";
    throw error;
  }
  return envelope;
}

function ensureRuntimeActuationRegistry(envelope) {
  if (!runtimeActuationRegistry) {
    runtimeActuationRegistry = createRuntimeActuationRegistry({
      sessionId: envelope?.context?.sessionId,
      modeGeneration: envelope?.context?.modeGeneration,
    });
  }
  return runtimeActuationRegistry;
}

function clearRuntimeForce() {
  dragConstraint = null;
}

function snapshot(type = "state") {
  const diagnostics = hingeDiagnostics(model, positions);
  const c = components(model, positions);
  const totalEnergy = c.axial + c.crease + c.facet_bend;
  const faceStrain = faceStrainRows(diagnostics);
  const energyDiagnostics = elementEnergyDiagnostics(diagnostics);
  const anchorInfo = effectiveAnchors(defaultAnchors, userAnchors, model.nodeCount);
  const fixedDofs = currentFixedDofs();
  const linearConstraints = currentLinearConstraints();
  const linearConstraintProjections = directionalConstraintProjectionState();
  const solverMask = solverFixedMaskInfo(fixedDofs);
  const gpuFold = {
    driverLoaded: Boolean(gpuFoldToSettle && gpuFoldIncrementalToSettle),
    liveDriverLoaded: Boolean(gpuCreateLiveFoldSession),
    loadError: gpuFoldLoadError,
    forceCpu: gpuFoldForceCpu,
    realizedFoldProgress: lastRealizedFoldProgress,
    liveLaneEligible: importedLiveFoldEligible(),
    liveFrameSource: lastLiveFoldResult?.source ?? null,
    liveDampingEnabled: lastLiveFoldResult?.liveDampingEnabled === true,
    liveFrameCount: lastLiveFoldResult?.frameCount ?? 0,
    liveTargetProgress: lastLiveFoldResult?.targetProgress ?? null,
    liveRealizedProgress: lastLiveFoldResult?.realizedProgress ?? null,
    solverFixedNodes: solverMask.solverFixedNodes.slice(),
    solverFixedDofCount: solverMask.solverFixedDofCount,
  };
  // getState() currently forwards energyDiagnostics but not the root foldDrive/gpuFold
  // fields. Attach a diagnostic copy here so browser gates can inspect the worker
  // driver path without changing playground.html.
  energyDiagnostics.foldDrive = lastFoldDriveResult ? { ...lastFoldDriveResult } : null;
  energyDiagnostics.gpuFold = gpuFold;
  energyDiagnostics.foldInfeasible = importedFoldInfeasible ? { ...importedFoldInfeasible } : null;
  const maxFaceStrain = faceStrain.reduce((acc, value) => Math.max(acc, value), 0);
  const maxHingeStrain = diagnostics.reduce((acc, row) => Math.max(acc, row.residualAbsDeg), 0);
  // Split the (misleadingly named) maxFaceStrain into crease-fit residual vs facet
  // bending so the HUD can distinguish "creases not reaching schedule" (the old 132°
  // stuck readings) from genuine panel bending.
  const maxCreaseResidual = diagnostics.reduce((acc, row) => (row.kind === "facet_bend" ? acc : Math.max(acc, row.residualAbsDeg)), 0);
  const maxFacetBend = diagnostics.reduce((acc, row) => (row.kind === "facet_bend" ? Math.max(acc, row.residualAbsDeg) : acc), 0);
  // ⑰ strain view two-way split (Shuto確定仕様, id 4086): the old on/off "Strain view"
  // conflated hinge-residual (deg, per-face flat) with OS-style axial bar strain (%,
  // per-node smooth). Both are real signals (residual = PTD/snap signature, axial =
  // weld/tube verification) so we now surface both explicitly instead of overloading
  // maxFaceStrain. maxFaceStrain/maxHingeStrain stay for back-compat (see describe()
  // deprecation note in playground.html) — maxHingeResidualDeg is the canonical name.
  const barStrain = barStrains(model, positions);
  const maxBarStrainFrac = barStrain.reduce((acc, value) => Math.max(acc, Math.abs(value)), 0);
  const nodeAxialStrain = nodeAxialStrainRows(barStrain);
  const nodeHingeResidualDeg = nodeHingeResidualRows(diagnostics);
  return {
    type,
    modelSource,
    playgroundModel: playgroundModelForSnapshot(),
    params,
    positions: Array.from(positions),
    triangles: model.triangles,
    bars: model.bars.map((bar) => ({ i: bar.i, j: bar.j, source: bar.source })),
    hinges: diagnostics.map((row) => ({
      index: row.index,
      edge: row.edge,
      kind: row.kind,
      assignment: row.kind === "facet_bend" ? "F" : row.assignment,
      source: row.source || null,
      thetaDeg: row.thetaDeg,
      restDeg: row.restDeg,
      residualAbsDeg: row.residualAbsDeg,
    })),
    anchors: anchorInfo.anchors,
    anchorMode: anchorInfo.mode,
    anchorVersion,
    defaultAnchors,
    userAnchorSeed,
    userAnchors: userAnchors === null ? null : userAnchors,
    fixedDofs,
    fixedDofCount: fixedDofs.length,
    linearConstraints,
    linearConstraintCount: linearConstraints.length,
    linearConstraintRequestedCount: linearConstraintProjections.length,
    linearConstraintBlockedCount: linearConstraintProjections.filter((row) => row.blockedByFixedDofs).length,
    linearConstraintProjectedCount: linearConstraintProjections.filter((row) => row.projectedByFixedDofs).length,
    linearConstraintProjections,
    solverFixedNodes: solverMask.solverFixedNodes,
    solverFixedDofCount: solverMask.solverFixedDofCount,
    relaxRunCount,
    editHistoryDepth: editHistory.length,
    editRedoDepth: editRedoStack.length,
    snapEventCount,
    lastSnapEvent,
    internalNodes,
    selectedNode: dragConstraint && dragConstraint.length === 1 ? dragConstraint[0].node : null,
    selectedNodes: dragConstraint ? dragConstraint.map((constraint) => constraint.node) : [],
    energy: totalEnergy,
    components: c,
    integrity: integrity(model, positions),
    faceStrain,
    energyDiagnostics,
    maxFaceStrain,
    maxCreaseResidual,
    maxFacetBend,
    maxHingeStrain,
    // Canonical ⑰ names (see comment above snapshot()'s maxBarStrainFrac/barStrain
    // computation): maxHingeResidualDeg === maxHingeStrain (deg, alias with a name
    // that isn't a face count), maxBarStrainPct is the OS-style axial strain (%).
    maxHingeResidualDeg: maxHingeStrain,
    maxBarStrainPct: maxBarStrainFrac * 100,
    barStrain,
    nodeAxialStrain,
    nodeHingeResidualDeg,
    success: lastResult ? lastResult.success : true,
    iterations: lastResult ? lastResult.iterations : 0,
    gradientNorm: lastResult ? lastResult.gradientNorm : 0,
    // R2-A observability: which damping path the last relax took, and the adaptive allowlist flag.
    // Lets the regression test / parity gate confirm adaptive-critical is applied ONLY to the
    // smooth-monotone parametric sheet and never to loaded payloads / snap / drag.
    relaxDamping: lastResult ? (lastResult.damping ?? null) : null,
    relaxGamma: lastResult ? (lastResult.gammaAdaptive ?? null) : null,
    sheetIsSmoothMonotone,
    // MVP-b observability: imported-developable generic clean-fold driver.
    importedDevelopableFold,
    effectiveFoldProgress: lastEffectiveFoldProgress,
    foldInfeasible: importedFoldInfeasible,
    foldDrive: lastFoldDriveResult,
    gpuFold,
    creaseRepresentation,
    creaseRepresentationAllowed: creaseRepresentationAllowed.slice(),
    restEnergyRef: model?.metadata?.rest_energy ?? null,
    runtimeRestCommit: lastRuntimeRestCommit ? { ...lastRuntimeRestCommit } : null,
    softSpring: softSpringObservabilityState(softSpringState, positions),
  };
}

// MVP-b: drive an imported plain developable from flat to its (capped) fold via the self-verifying
// continuation driver. Records the driver diagnostics for the snapshot and, on a loud
// FoldDriveCrumpleError (every ramp candidate crumpled / no candidate hit the expected basin), surfaces
// the least-crumpled best-effort with a failure flag rather than silently shipping a crumple.
function driveImportedDevelopableFold(targetModel, driverOptions) {
  try {
    const dr = foldDriveRamp(targetModel, driverOptions);
    lastFoldDriveResult = {
      rampSteps: dr.rampSteps, maxFacetBendDeg: dr.maxFacetBendDeg,
      maxBarStrain: dr.maxBarStrain, branchId: dr.branchId, verified: dr.verified, failed: false,
    };
    return { ...dr, success: dr.verified && dr.converged };
  } catch (err) {
    if (!(err instanceof FoldDriveCrumpleError)) throw err;
    // eslint-disable-next-line no-console
    console.warn(`[playground_worker] imported clean-fold driver failed: ${err.message}`);
    const best = err.best || {};
    lastFoldDriveResult = {
      rampSteps: best.rampSteps ?? null, maxFacetBendDeg: best.maxFacetBendDeg ?? null,
      maxBarStrain: best.maxBarStrain ?? null, branchId: best.branchId ?? null, verified: false, failed: true,
    };
    const pos = best.pos ? new Float64Array(best.pos) : new Float64Array(targetModel.positions0);
    const comp = components(targetModel, pos);
    return {
      positions: pos, converged: false, success: false,
      iterations: best.cumulativeIterations ?? 0,
      energy: comp.axial + comp.crease + comp.facet_bend,
      gradientRms: Infinity, damping: "adaptive-critical", driver: "foldDriveRamp", foldDriveFailed: true,
    };
  }
}

function importedTargetProgress() {
  const value = Number(lastEffectiveFoldProgress);
  if (Number.isFinite(value)) return Math.max(0, value);
  return Math.min(foldProgressFromParams(params, loadedPayload), FLAT_FOLD_CAP);
}

function importedFoldTemplateModel() {
  return loadedModelTemplate || model;
}

function markImportedGpuFoldResult(mode, result, targetProgress, startProgress, wallMs, fixedDofs = []) {
  const totalIters = totalDriverIters(result.timing.perStep);
  const solverFixedNodes = Array.from(result.effectiveFixedNodes || []);
  const solverFixedDofCount = Number(result.freeMaskFixedDofCount ?? fixedDofs.length);
  lastFoldDriveResult = {
    rampSteps: result.timing.perStep.length,
    maxFacetBendDeg: result.gate.facetBend,
    maxBarStrain: result.gate.barStrain,
    branchId: null,
    verified: result.gate.PASS,
    failed: !result.gate.PASS,
    driver: "gpu_fold_driver",
    mode,
    wallMs,
    totalIters,
    finalIters: result.timing.perStep.at(-1)?.iters ?? null,
    startProgress,
    targetProgress,
    fixedDofsSignature: fixedDofsSignature(fixedDofs),
    solverFixedNodes,
    solverFixedDofCount,
  };
  const c = components(model, result.positions);
  lastRealizedFoldProgress = targetProgress;
  importedFoldInfeasible = null;
  return {
    positions: result.positions,
    converged: result.gate.PASS,
    success: result.gate.PASS,
    iterations: totalIters,
    energy: c.axial + c.crease + c.facet_bend,
    components: c,
    gradientRms: result.diagnostics.finalGradRms ?? 0,
    gradientNorm: result.diagnostics.finalGradRms ?? 0,
    damping: "adaptive-critical",
    driver: "gpu_fold_driver",
    gpuMode: mode,
    gpuWallMs: wallMs,
    solverFixedNodes,
    solverFixedDofCount,
  };
}

function importedFoldOpenResult(targetProgress) {
  const startProgress = lastRealizedFoldProgress;
  disposeGpuLiveFoldSession("direct-open");
  const pos = new Float64Array(model.positions0);
  const c = components(model, pos);
  lastRealizedFoldProgress = targetProgress;
  importedFoldInfeasible = null;
  lastFoldDriveResult = {
    rampSteps: 0,
    maxFacetBendDeg: 0,
    maxBarStrain: 0,
    branchId: null,
    verified: true,
    failed: false,
    driver: "direct_open",
    mode: "open",
    wallMs: 0,
    totalIters: 0,
    finalIters: 0,
    startProgress,
    targetProgress,
  };
  return {
    positions: pos,
    converged: true,
    success: true,
    iterations: 0,
    energy: c.axial + c.crease + c.facet_bend,
    components: c,
    gradientRms: 0,
    gradientNorm: 0,
    damping: "adaptive-critical",
    driver: "direct_open",
  };
}

function importedGpuAbortResult(targetModel, targetProgress, startProgress, mode, reason, failureResult = null, wallMs = 0) {
  const pos = new Float64Array(positions);
  const c = components(targetModel, pos);
  const failedStep = failureResult?.timing?.perStep?.at?.(-1);
  const failedTotalIters = failureResult ? totalDriverIters(failureResult.timing?.perStep || []) : 0;
  const failedGrad = failureResult?.diagnostics?.finalGradRms;
  const gradient = Number.isFinite(failedGrad) ? failedGrad : Infinity;
  const fixedDofs = currentFixedDofs();
  const solverMask = failureResult?.freeMaskFixedDofCount != null
    ? {
      solverFixedNodes: Array.from(failureResult.effectiveFixedNodes || []),
      solverFixedDofCount: Number(failureResult.freeMaskFixedDofCount),
    }
    : inferredSolverFixedMask(fixedDofs);
  lastFoldDriveResult = {
    rampSteps: failureResult?.timing?.perStep?.length ?? 0,
    maxFacetBendDeg: failureResult?.gate?.facetBend ?? null,
    maxBarStrain: failureResult?.gate?.barStrain ?? null,
    branchId: null,
    verified: false,
    failed: true,
    driver: "gpu_fold_driver",
    mode,
    wallMs,
    totalIters: failedTotalIters,
    finalIters: failedStep?.iters ?? 0,
    startProgress,
    targetProgress,
    gpuFallbackReason: reason,
    fixedDofsSignature: fixedDofsSignature(fixedDofs),
    ...solverMask,
  };
  importedFoldInfeasible = {
    targetProgress,
    startProgress,
    mode,
    reason,
    maxBarStrain: failureResult?.gate?.barStrain ?? null,
    maxFacetBendDeg: failureResult?.gate?.facetBend ?? null,
  };
  return {
    positions: pos,
    converged: false,
    success: false,
    iterations: failedTotalIters,
    energy: c.axial + c.crease + c.facet_bend,
    components: c,
    gradientRms: gradient,
    gradientNorm: gradient,
    damping: "adaptive-critical",
    driver: "gpu_fold_driver",
    gpuMode: mode,
    gpuFoldFailed: true,
    ...solverMask,
  };
}

function importedCpuIncrementalFallback(targetModel, driverOptions, targetProgress, startProgress, reason) {
  const maxIterations = Math.min(Math.max(Number(driverOptions.maxIterations) || 0, 300), 3000);
  const result = relax(targetModel, {
    ...driverOptions,
    initialPositions: positions,
    seed: { kind: "none" },
    maxIterations,
    damping: "viscous",
  });
  const diagnostics = hingeDiagnostics(targetModel, result.positions);
  const maxFacetBend = diagnostics.reduce((acc, row) => (
    row.kind === "facet_bend" ? Math.max(acc, row.residualAbsDeg) : acc
  ), 0);
  let maxBarStrain = 0;
  for (const sgn of barStrains(targetModel, result.positions)) maxBarStrain = Math.max(maxBarStrain, Math.abs(sgn));
  const verified = maxBarStrain <= 0.02 && maxFacetBend <= 30;
  const fixedDofs = currentFixedDofs();
  const solverMask = inferredSolverFixedMask(fixedDofs);
  lastRealizedFoldProgress = targetProgress;
  importedFoldInfeasible = verified ? null : {
    targetProgress,
    startProgress,
    mode: "incremental",
    reason,
    maxBarStrain,
    maxFacetBendDeg: maxFacetBend,
  };
  lastFoldDriveResult = {
    rampSteps: 1,
    maxFacetBendDeg: maxFacetBend,
    maxBarStrain,
    branchId: null,
    verified,
    failed: !verified,
    driver: "cpu_relax_incremental",
    mode: "incremental",
    gpuFallbackReason: reason,
    totalIters: result.iterations ?? maxIterations,
    finalIters: result.iterations ?? maxIterations,
    startProgress,
    targetProgress,
    fixedDofsSignature: fixedDofsSignature(fixedDofs),
    ...solverMask,
  };
  return { ...result, damping: "viscous", driver: "cpu_relax_incremental", ...solverMask };
}

async function driveImportedGpuWithFallback(targetModel, driverOptions, { flatStart }) {
  const targetProgress = importedTargetProgress();
  const templateModel = importedFoldTemplateModel();
  const startProgress = Number.isFinite(lastRealizedFoldProgress)
    ? Math.max(0, lastRealizedFoldProgress)
    : (flatStart ? 0 : null);
  if (targetProgress <= 1.0e-9) return importedFoldOpenResult(targetProgress);

  const livePreviewUsable = lastLiveFoldResult?.liveDampingEnabled === true
    && positions?.length === templateModel.positions0.length
    && Number.isFinite(lastLiveFoldResult?.realizedProgress);
  const liveStartProgress = livePreviewUsable ? Math.max(0, Number(lastLiveFoldResult.realizedProgress)) : null;
  const livePreviewAtTarget = livePreviewUsable
    && Math.abs(targetProgress - liveStartProgress) <= 1.0e-9;
  if (livePreviewUsable) disposeGpuLiveFoldSession("final-start");
  const canIncremental = livePreviewUsable || (!flatStart
    && startProgress !== null
    && positions?.length === templateModel.positions0.length
    && Math.abs(targetProgress - startProgress) > 1.0e-9);
  const alreadyAtTarget = startProgress !== null
    && Math.abs(targetProgress - startProgress) <= 1.0e-9
    && !flatStart;
  if (alreadyAtTarget && (lastResult?.driver === "gpu_fold_driver" || lastResult?.driver === "runtime_rest_commit")) {
    return { ...lastResult, positions: new Float64Array(positions), iterations: 0 };
  }

  const gpuUnavailable = gpuFoldForceCpu || !gpuFoldToSettle || !gpuFoldIncrementalToSettle;
  const mode = livePreviewUsable ? "live-final" : canIncremental ? "incremental" : "full";
  const largeImportedFold = targetModel.nodeCount >= 1000;
  const gpuOpts = {
    flatFoldCap: 1.0,
    targetFraction: targetProgress,
    fixedDofs: currentFixedDofs(),
    maxWallMs: importedGpuWallMs(targetModel),
  };
  if (largeImportedFold) {
    gpuOpts.maxItersFinal = 120000;
    gpuOpts.settleFinal = 1.0e-3;
    gpuOpts.finalPlateauEps = 0.02;
    gpuOpts.finalPlateauK = 5;
  }
  if (canIncremental) {
    const effectiveStartProgress = livePreviewUsable ? liveStartProgress : startProgress;
    const delta = Math.abs(targetProgress - effectiveStartProgress);
    gpuOpts.startFraction = effectiveStartProgress;
    gpuOpts.ramp = livePreviewAtTarget ? 1 : Math.min(16, Math.max(1, Math.ceil(delta / 0.075)));
  }

  let failedGpuResult = null;
  let failedGpuWallMs = 0;
  let gpuCallThrew = false;
  if (!gpuUnavailable) {
    const startMs = performance.now();
    try {
      const result = canIncremental
        ? await gpuFoldIncrementalToSettle(templateModel, positions, gpuOpts)
        : await gpuFoldToSettle(templateModel, { ...gpuOpts, startFraction: 0 });
      const wallMs = performance.now() - startMs;
      if (result.gate.PASS) {
        const marked = markImportedGpuFoldResult(mode, result, targetProgress, livePreviewUsable ? liveStartProgress : canIncremental ? startProgress : 0, wallMs, gpuOpts.fixedDofs);
        disposeGpuLiveFoldSession("final-settle");
        return marked;
      }
      failedGpuResult = result;
      failedGpuWallMs = wallMs;
      const finalStep = result.timing?.perStep?.at?.(-1);
      const finalStop = finalStep?.stopReason ? ` stop=${finalStep.stopReason}` : "";
      const finalGrad = Number.isFinite(result.diagnostics?.finalGradRms)
        ? ` grad=${result.diagnostics.finalGradRms}`
        : ` grad=${result.diagnostics?.finalGradRms}`;
      gpuFoldLoadError = `GPU gate failed: barStrain=${result.gate.barStrain} facetBend=${result.gate.facetBend}${finalStop}${finalGrad}`;
    } catch (error) {
      gpuCallThrew = true;
      gpuFoldLoadError = error?.message || String(error);
    }
  }

  if (!gpuUnavailable && !gpuFoldForceCpu && failedGpuResult) {
    return importedGpuAbortResult(
      targetModel,
      targetProgress,
      startProgress,
      mode,
      gpuFoldLoadError || "gpu_failed",
      failedGpuResult,
      failedGpuWallMs,
    );
  }

  if ((gpuUnavailable || gpuCallThrew) && !importedCpuFallbackAllowed(targetModel)) {
    return importedGpuAbortResult(
      targetModel,
      targetProgress,
      startProgress,
      mode,
      gpuFoldForceCpu ? "forced_cpu_safe_abort" : (gpuFoldLoadError || "gpu_unavailable_safe_abort"),
    );
  }

  if (canIncremental) {
    return importedCpuIncrementalFallback(
      targetModel,
      driverOptions,
      targetProgress,
      startProgress,
      gpuUnavailable ? (gpuFoldForceCpu ? "forced_cpu" : (gpuFoldLoadError || "gpu_unavailable")) : gpuFoldLoadError,
    );
  }
  const fallback = driveImportedDevelopableFold(targetModel, driverOptions);
  lastRealizedFoldProgress = targetProgress;
  if (lastFoldDriveResult) {
    lastFoldDriveResult.driver = lastFoldDriveResult.driver || "foldDriveRamp";
    lastFoldDriveResult.gpuFallbackReason = gpuUnavailable
      ? (gpuFoldForceCpu ? "forced_cpu" : (gpuFoldLoadError || "gpu_unavailable"))
      : gpuFoldLoadError;
  }
  return fallback;
}

async function runStep(iterations, phase = "step", options = {}) {
  relaxRunCount += 1;
  applyDragConstraint();
  const start = performance.now();
  const energyBefore = snapSession ? (() => {
    const c = components(model, positions);
    return c.axial + c.crease + c.facet_bend;
  })() : null;
  if (openFoldLockActive(params.foldPercent) && !dragConstraint && modelSource === "sheet") {
    positions = new Float64Array(model.positions0);
    const c = components(model, positions);
    lastResult = {
      positions,
      success: true,
      iterations: 0,
      energy: c.axial + c.crease + c.facet_bend,
      components: c,
      gradientNorm: 0,
    };
    const lockedState = snapshot("state");
    lockedState.elapsedMs = performance.now() - start;
    return lockedState;
  }
  if (modelSource === "sheet" && flatFoldLockActive(params.foldPercent) && flatTarget && !dragConstraint) {
    positions = new Float64Array(flatTarget);
    const c = components(model, positions);
    lastResult = {
      positions,
      success: true,
      iterations: 0,
      energy: c.axial + c.crease + c.facet_bend,
      components: c,
      gradientNorm: 0,
    };
    const lockedState = snapshot("state");
    lockedState.elapsedMs = performance.now() - start;
    return lockedState;
  }
  const before = new Float64Array(positions);
  const requestedIterations = iterations ?? params.iterationsPerStep;
  const nearFlat = modelSource === "sheet" && params.foldPercent >= 0.96;
  const effectiveIterations = Math.max(1, requestedIterations);
  const flatStart = positionsRmsDistance(positions, model.positions0) <= Math.max(1.0e-9, modelSpan(model.positions0) * 1.0e-9);
  const familyTargetActive = sheetFamilyTargetActive();
  const coherentSheetSeed = flatStart && familyTargetActive ? sheetCoherentSeedVector() : null;
  // MVP-b: an imported plain developable folds via the generic clean-fold driver (cap + foldDriveRamp,
  // adaptive-critical). Same fail-closed flag as the cap; never during a drag.
  const importedAdaptiveFold = importedDevelopableFold && phase !== "drag";
  const requestedIterationDrag = phase === "drag" && options.fastDrag === true;
  const iterationFloor = requestedIterationDrag
    ? effectiveIterations
    : ((familyTargetActive && phase !== "drag") || importedAdaptiveFold)
      ? (model.nodeCount >= 36 ? 30000 : 3600)
      : (model.nodeCount >= 64 ? 1200 : model.nodeCount >= 36 ? 1800 : 3600);
  // R2-A: enable adaptive-critical damping ONLY on the smooth-monotone, unedited, parametric
  // plain-Miura sheet fold (positive allowlist = familyTargetActive AND the code-path flag
  // sheetIsSmoothMonotone), never during a drag. Loaded payloads, snap/Kresling, edited sheets and
  // drag all stay on the momentum-preserving viscous path (byte-identical to before). dynamics.mjs
  // supplies criticalK / EMA / clamp / KE-peak crossing guard (reviewer H3/H4/H6/H7).
  const useAdaptive = (familyTargetActive && phase !== "drag" && sheetIsSmoothMonotone) || importedAdaptiveFold;
  const relaxOptions = {
    initialPositions: positions,
    fixedDofs: currentFixedDofs(),
    linearConstraints: currentLinearConstraints(),
    maxIterations: Math.max(effectiveIterations, iterationFloor),
    gradTol: phase === "drag" ? 2.0e-5 : 1.0e-6,
    keTol: 1.0e-9,
    damping: useAdaptive ? "adaptive-critical" : "viscous",
    viscous: coherentSheetSeed ? 0.2 : 0.6,
    dtSafety: useAdaptive ? (nearFlat ? 0.35 : 0.9) : (coherentSheetSeed ? 0.8 : (nearFlat ? 0.35 : 0.5)),
    residualStopDeg: (familyTargetActive && phase !== "drag") || importedAdaptiveFold ? SHEET_RELAX_RESIDUAL_STOP_DEG : null,
    residualStopEvery: SHEET_RELAX_RESIDUAL_STOP_EVERY,
    ...(useAdaptive ? { criticalK: 2.5, settleGradRms: 5.0e-5 } : {}),
  };
  const seed = coherentSheetSeed
    ? { id: 1, kind: "displacement", vector: coherentSheetSeed }
    : flatStart
      ? { id: 1, kind: "z-nudge", fraction: 0.01 }
    : { kind: "none" };
  // SOFT_SPRING_HOOK
  const softSpringActive = softSpringState.attached === true
    && softSpringState.pairs.length > 0
    && Number(softSpringState.params.tension) > 0;
  // Crease springback fix (Shuto, confirmed via A/B measurement — msg 4338): the
  // model's baked-in hinge restAngle tracks foldProgress (or an imported OS-oracle
  // target), which can disagree with the ACTUAL current dihedral (e.g. an imported
  // document mid-fold). While the seam spring is closing a gap, relax()'s crease term
  // keeps pulling every hinge back toward that (possibly stale/wrong-for-this-state)
  // target — undoing the fold and fighting the spring, which showed up as
  // seam-adjacent strain far beyond what the gap alone explains. Freeze each hinge's
  // rest angle to its CURRENT dihedral (via the existing setEmbeddingRestAngles/
  // cloneTargetModel helpers — no new geometry math), RE-DERIVED FRESH AT THE START
  // OF EVERY runStep() CALL. An engage-time-only capture was tried and measured
  // worse: closing a seam necessarily changes the seam-adjacent fold angle as the
  // gap shrinks, so a fixed engage-time target increasingly fights the post-closing
  // geometry as contraction proceeds — the seam kink metric went from 11° to 216°
  // with a one-shot capture. Re-deriving every step only stops SPRINGBACK (movement
  // back toward the foldProgress/OS-oracle target); it does not stop the crease from
  // tracking the seam spring's own progress, which is the correct behavior here.
  // Only a private clone is mutated; the shared `model` object is untouched.
  const relaxModel = softSpringActive ? setEmbeddingRestAngles(cloneTargetModel(model), positions) : model;
  if (softSpringActive) {
    relaxOptions.gradientFn = (targetModel, pos, externalForces) => {
      const grad = analyticGradientFull(targetModel, pos, externalForces);
      const springForces = forcesToFlatArray(
        computeSoftSpringForces({
          pairs: softSpringState.pairs,
          positions: pos,
          // allowCompression explicitly forced false (defense in depth): the seam is a
          // pull-only thread, never a rod that can push a slack pair apart.
          params: { ...softSpringState.params, attached: true, allowCompression: false },
        }),
        targetModel.nodeCount,
      );
      for (let i = 0; i < grad.length; i += 1) grad[i] -= springForces[i];
      return grad;
    };
    relaxOptions.gradientSource = "analytic+soft_spring";
    // The crease-residual early stop (residualStopDeg) only checks hinge dihedral vs
    // rest angle; it knows nothing about the spring force. With it active, relax()
    // could report converged=true (premature settle) while the spring is still
    // pulling the pair together. Force the full gradRms/keTol criterion instead,
    // which does see the spring term through the wrapped gradientFn above.
    relaxOptions.residualStopDeg = null;
  }
  if (importedAdaptiveFold && !softSpringActive && phase === "step" && !dragConstraint) {
    // M4 Track3: imported developable full folds use gpu_fold_driver.foldToSettle;
    // slider/topology-preserving progress changes use foldIncrementalToSettle from
    // the current positions and last realised progress. GPU init/gate failures fall
    // back to the CPU paths so WebGPU-less environments still work.
    const targetProgress = importedTargetProgress();
    lastResult = importedFoldInfeasibleActive(targetProgress)
      ? importedInfeasibleNoopResult(model, targetProgress)
      : await driveImportedGpuWithFallback(model, { ...relaxOptions, seed }, { flatStart });
  } else {
    lastResult = relax(relaxModel, { ...relaxOptions, seed });
  }
  lastResult = {
    ...lastResult,
    success: lastResult.success ?? lastResult.converged,
    gradientNorm: lastResult.gradientRms,
  };
  if (!Number.isFinite(lastResult.energy) || lastResult.energy > 1.0e8) {
    positions = before;
    lastResult = { ...lastResult, success: false, energy: components(model, positions).axial };
  } else {
    positions = new Float64Array(lastResult.positions);
    if (nearFlat && flatTarget) {
      const flatWeight = flatFoldLockActive(params.foldPercent) ? 0.18 : 0.08 * nearFlatBlend(params.foldPercent);
      for (let i = 0; i < positions.length; i += 1) {
        positions[i] = positions[i] * (1 - flatWeight) + flatTarget[i] * flatWeight;
      }
    }
  }
  applyDragConstraint();
  const state = snapshot("state");
  if (!state.success && familyTargetActive && phase !== "drag" && sheetFamilyTargetSettled(state)) {
    lastResult = { ...lastResult, success: true };
    state.success = true;
  }
  state.elapsedMs = performance.now() - start;
  const snapEvent = detectSnapEvent(state, phase, energyBefore);
  if (snapSession) snapSession.previousEnergy = state.energy;
  state.snapEvent = snapEvent;
  state.snapEventCount = snapEventCount;
  state.lastSnapEvent = lastSnapEvent;
  return state;
}

function releaseStateSettled(state) {
  if (!state || state.success) return true;
  const grad = Number(state.gradientNorm);
  return !Number.isFinite(grad) || grad <= RELEASE_RELAX_GRAD_TOLERANCE;
}

function energyDropStagnant(previousEnergy, nextEnergy) {
  if (!Number.isFinite(previousEnergy) || !Number.isFinite(nextEnergy)) return true;
  const drop = previousEnergy - nextEnergy;
  const threshold = Math.max(RELEASE_RELAX_MIN_DROP, Math.abs(previousEnergy) * RELEASE_RELAX_REL_DROP);
  return drop <= threshold;
}

async function runReleaseRelaxation(iterations) {
  const requestedIterations = iterations ?? params.iterationsPerStep;
  let state = await runStep(requestedIterations, "release");
  let snapEvent = state.snapEvent || null;
  let totalIterations = Number(state.iterations) || 0;
  let passes = 1;
  let stagnantPasses = 0;
  let previousEnergy = Number(state.energy);

  while (passes < RELEASE_RELAX_MAX_PASSES && !releaseStateSettled(state)) {
    const phase = snapSession?.emitted ? "release-settle" : "release";
    const nextState = await runStep(requestedIterations, phase);
    if (!snapEvent && nextState.snapEvent) snapEvent = nextState.snapEvent;
    totalIterations += Number(nextState.iterations) || 0;
    passes += 1;
    if (energyDropStagnant(previousEnergy, Number(nextState.energy))) stagnantPasses += 1;
    else stagnantPasses = 0;
    state = nextState;
    previousEnergy = Number(state.energy);
    if (stagnantPasses >= RELEASE_RELAX_STAGNANT_PASSES) break;
  }

  state.releaseRelaxation = {
    passes,
    totalIterations,
    converged: releaseStateSettled(state),
    gradientTolerance: RELEASE_RELAX_GRAD_TOLERANCE,
    limitHit: passes >= RELEASE_RELAX_MAX_PASSES && !releaseStateSettled(state),
    stagnant: stagnantPasses >= RELEASE_RELAX_STAGNANT_PASSES && !releaseStateSettled(state),
  };
  state.snapEvent = snapEvent;
  state.snapEventCount = snapEventCount;
  state.lastSnapEvent = lastSnapEvent;
  return state;
}

function fixedDofsForEnergyCurve(extraConstraints = []) {
  const fixed = new Set();
  for (const anchor of effectiveAnchors(defaultAnchors, userAnchors, model.nodeCount).anchors) {
    for (let axis = 0; axis < 3; axis += 1) {
      if (anchor.axes[axis]) fixed.add(3 * anchor.node + axis);
    }
  }
  for (const constraint of extraConstraints) {
    const axes = normalizePinAxes(constraint.axes);
    for (let axis = 0; axis < 3; axis += 1) {
      if (axes[axis]) fixed.add(3 * constraint.node + axis);
    }
  }
  return Array.from(fixed).sort((a, b) => a - b);
}

function applyCurveConstraints(target, constraints) {
  for (const constraint of constraints) {
    const axes = normalizePinAxes(constraint.axes);
    const offset = 3 * constraint.node;
    for (let axis = 0; axis < 3; axis += 1) {
      if (axes[axis]) target[offset + axis] = constraint.position[axis];
    }
  }
}

function inferredTopRingNodes(sourcePositions = positions) {
  const nodeCount = Math.floor((sourcePositions?.length || 0) / 3);
  if (nodeCount <= 0) return [];
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let node = 0; node < nodeCount; node += 1) {
    const z = Number(sourcePositions[3 * node + 2]);
    if (!Number.isFinite(z)) continue;
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const span = maxZ - minZ;
  if (!Number.isFinite(span) || span <= 1.0e-6) return [];
  const tol = Math.max(1.0e-6, span * 0.08);
  const nodes = [];
  for (let node = 0; node < nodeCount; node += 1) {
    const z = Number(sourcePositions[3 * node + 2]);
    if (Number.isFinite(z) && maxZ - z <= tol) nodes.push(node);
  }
  return nodes.length >= 3 ? nodes : [];
}

function sampleReferencePushCurve(sampleCount) {
  const path = playgroundModel?.interaction_hints?.reference_push_path;
  const heights = (path?.target_heights_forward || []).map(Number).filter(Number.isFinite);
  let pushNodes = (playgroundModel?.push_candidates || [])
    .map((candidate) => Number(candidate.node))
    .filter((node) => Number.isInteger(node));
  if (!pushNodes.length && String(path?.push_nodes || "") === "top_ring") {
    pushNodes = inferredTopRingNodes(model?.positions0 || positions);
  }
  if (heights.length < 2 || pushNodes.length === 0) return null;
  const count = Math.max(8, Math.min(80, Math.round(Number(sampleCount) || 50)));
  const start = heights[0];
  const end = heights.at(-1);
  let localPositions = new Float64Array(model.positions0);
  const samples = [];
  for (let index = 0; index < count; index += 1) {
    const t = count === 1 ? 0 : index / (count - 1);
    const h = start + (end - start) * t;
    const constraints = pushNodes.map((node) => {
      const position = pointAt(localPositions, node);
      position[2] = h;
      return { node, position, axes: [0, 0, 1] };
    });
    applyCurveConstraints(localPositions, constraints);
    const result = solve(model, {
      initialPositions: localPositions,
      fixedDofs: fixedDofsForEnergyCurve(constraints),
      maxIterations: 120,
      tolerance: 1.0e-7,
      stepSize: 0.035,
    });
    localPositions = new Float64Array(result.positions);
    applyCurveConstraints(localPositions, constraints);
    samples.push({
      x: h,
      t,
      energy: result.energy,
      gradientNorm: result.gradientNorm,
      iterations: result.iterations,
      success: result.success,
    });
  }
  const currentH = pushNodes.reduce((acc, node) => acc + positions[3 * node + 2], 0) / pushNodes.length;
  return {
    type: "energyCurve",
    kind: "reference_push_h",
    units: { x: "height", y: "energy" },
    label: "U(h)",
    sampleCount: samples.length,
    samples,
    marker: { x: currentH, t: (currentH - start) / Math.max(end - start, 1.0e-12) },
  };
}

function interpolatePathPins(pins, t) {
  const scaled = Math.max(0, Math.min(1, t)) * (pins.length - 1);
  const left = Math.floor(scaled);
  const right = Math.min(pins.length - 1, left + 1);
  const u = scaled - left;
  return [0, 1, 2].map((axis) => pins[left][axis] * (1 - u) + pins[right][axis] * u);
}

function sampleReferenceSnapCurve(sampleCount) {
  const path = playgroundModel?.interaction_hints?.reference_snap_path;
  const node = Number(path?.node);
  const pins = (path?.pins || []).map((pin) => Array.isArray(pin) ? pin.map(Number) : null)
    .filter((pin) => pin?.length >= 3 && pin.every(Number.isFinite));
  if (!Number.isInteger(node) || pins.length < 2) return null;
  const count = Math.max(8, Math.min(80, Math.round(Number(sampleCount) || 50)));
  let localPositions = new Float64Array(model.positions0);
  const samples = [];
  for (let index = 0; index < count; index += 1) {
    const t = count === 1 ? 0 : index / (count - 1);
    const position = interpolatePathPins(pins, t);
    const constraints = [{ node, position, axes: [1, 1, 1] }];
    applyCurveConstraints(localPositions, constraints);
    const result = solve(model, {
      initialPositions: localPositions,
      fixedDofs: fixedDofsForEnergyCurve(constraints),
      maxIterations: 120,
      tolerance: 1.0e-7,
      stepSize: 0.035,
    });
    localPositions = new Float64Array(result.positions);
    applyCurveConstraints(localPositions, constraints);
    samples.push({
      x: t,
      t,
      energy: result.energy,
      gradientNorm: result.gradientNorm,
      iterations: result.iterations,
      success: result.success,
    });
  }
  const current = pointAt(positions, node);
  let markerT = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < pins.length; index += 1) {
    const pin = pins[index];
    const distance = Math.hypot(current[0] - pin[0], current[1] - pin[1], current[2] - pin[2]);
    if (distance < bestDistance) {
      bestDistance = distance;
      markerT = index / Math.max(pins.length - 1, 1);
    }
  }
  return {
    type: "energyCurve",
    kind: "reference_snap_path",
    units: { x: "path", y: "energy" },
    label: "U(path)",
    sampleCount: samples.length,
    samples,
    marker: { x: markerT, t: markerT },
  };
}

function sampleEnergyCurve(sampleCount = 50) {
  const referencePush = sampleReferencePushCurve(sampleCount);
  if (referencePush) return referencePush;
  const referenceSnap = sampleReferenceSnapCurve(sampleCount);
  if (referenceSnap) return referenceSnap;
  return {
    type: "energyCurve",
    kind: "unavailable",
    units: { x: "reaction", y: "energy" },
    label: "U",
    sampleCount: 0,
    samples: [],
    marker: null,
    message: "no reference path",
  };
}

function hasRuntimeProgressParam(rawParams = {}) {
  return [
    "foldProgress", "fold_progress", "foldPercent", "fold_percent", "restDepth", "rest_depth",
  ].some((key) => rawParams[key] != null);
}

const STIFFNESS_PARAM_KEYS = Object.freeze([
  "axialStiffness",
  "creaseStiffness",
  "facetStiffness",
]);

function stiffnessOnlyIdentityRequest(rawParams = {}) {
  const keys = Object.keys(rawParams);
  if (keys.length === 0 || keys.some((key) => !STIFFNESS_PARAM_KEYS.includes(key))) return false;
  return keys.every((key) => Number(rawParams[key]) === Number(params[key]));
}

function snapshotOsHeldMechanicsRebuild(source = "rebuild.os-live-held") {
  const c = components(model, positions);
  const energy = c.axial + c.crease + c.facet_bend;
  lastResult = {
    positions: new Float64Array(positions),
    converged: true,
    success: true,
    iterations: 0,
    energy,
    components: c,
    gradientRms: 0,
    gradientNorm: 0,
    damping: "os-live-hold",
    driver: "runtime_rest_commit",
  };
  lastRuntimeRestCommit = {
    source,
    restSource: "target_fold_angle_x_foldProgress",
    foldProgress: params.foldProgress,
    effectiveFoldProgress: lastEffectiveFoldProgress,
    positionsCommitted: true,
    mechanicsRebuildWithoutRelax: true,
  };
  return snapshot("state");
}

function loadedWeldedActuationActive() {
  return loadedPayload?.interaction_hints?.welded_closed === true && loadedModelTemplate != null;
}

async function rebuildLoadedWeldedWithContinuation(rawParams = {}) {
  if (!hasRuntimeProgressParam(rawParams)) {
    rebuildDocumentModel(rawParams, true);
    return;
  }
  const startProgress = foldProgressFromParams(params, loadedPayload);
  const targetProgress = foldProgressFromParams(rawParams, loadedPayload);
  const delta = Math.abs(targetProgress - startProgress);
  const maxStep = Math.max(1.0e-3, Number(rawParams.weldedProgressStep ?? rawParams.continuationStep ?? 0.05) || 0.05);
  const steps = Math.max(1, Math.ceil(delta / maxStep));
  const requestedIterations = Math.max(1, Math.floor(Number(rawParams.iterationsPerStep ?? params.iterationsPerStep ?? 240)));
  const interimIterations = Math.max(1, Math.min(requestedIterations, Math.floor(Number(rawParams.weldedContinuationIterations ?? 180) || 180)));
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const progress = startProgress + (targetProgress - startProgress) * t;
    rebuildDocumentModel({
      ...rawParams,
      foldProgress: progress,
      foldPercent: progress,
      restDepth: progress,
      foldDepth: progress,
    }, true);
    if (step < steps) await runStep(interimIterations, "welded-actuation-continuation");
  }
}

async function rebuildWithRamp(rawParams = {}, preservePositions = true, initialState = "auto", forceSheet = false) {
  if (forceSheet || !loadedPayload) {
    const target = normalizeParams(rawParams);
    buildModel(target, preservePositions, initialState);
    return;
  }
  if (loadedPayload) {
    if (preservePositions && loadedWeldedActuationActive()) {
      await rebuildLoadedWeldedWithContinuation(rawParams);
    } else {
      rebuildDocumentModel(rawParams, preservePositions);
    }
    if (modelSource === "sheet" && fold) flatTarget = flatFoldPositions(fold, model, params.foldPercent);
    return;
  }
  const target = normalizeParams(rawParams);
  if (!preservePositions || initialState !== "auto") {
    buildModel(target, false, initialState);
    return;
  }
  const start = params.foldPercent ?? target.foldPercent;
  const steps = Math.max(1, Math.ceil(Math.abs(target.foldPercent - start) / 0.04));
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const foldPercent = start + (target.foldPercent - start) * t;
    buildModel({
      ...target,
      foldPercent,
      restAngleDeg: foldPercentToRestAngleDeg(foldPercent),
      foldDepth: foldPercentToFoldDepth(foldPercent),
    }, preservePositions || step > 1);
    const rampIterations = step < steps ? Math.min(6, params.iterationsPerStep) : params.iterationsPerStep;
    await runStep(rampIterations);
  }
}

buildModel(DEFAULT_PARAMS, false);

async function handleWorkerMessage(event) {
  const message = event.data || {};
  try {
    // Fail before authority/solver dispatch if a sender introduces a request
    // without declaring whether it mutates, relaxes, or merely observes state.
    workerMessageDescriptor(message.type);
    const authorityDecision = workerAuthority.authorize(message);
    if (runtimeActuationRegistry && authorityDecision.advanced
        && authorityDecision.identity.modeGeneration > runtimeActuationRegistry.modeGeneration) {
      await runtimeActuationRegistry.transitionGeneration(authorityDecision.identity.modeGeneration, clearRuntimeForce);
    }
    if (message.type === "loadModel") {
      anchorVersion = 0;
      loadPlaygroundPayload(message.payload, message.params || {});
      // Springs are model-scoped. In particular, weld promotion replaces the
      // unmerged model with a smaller canonical model; retaining the old node
      // pairs makes even tension=0 snapshots throw before postState can reply.
      resetSoftSpringForModelReplacement();
      const iterations = Number(message.iterations ?? params.iterationsPerStep);
      // CP Apply history contains an exported physical checkpoint. Re-relaxing
      // immediately after loading it changes that checkpoint (and can take tens
      // of seconds on imported SVG/FOLD models), so exact restore snapshots the
      // loaded current_state without advancing the solver.
      const state = message.restoreExactState === true
        ? { ...snapshot("state"), checkpointRestored: true }
        : await withFoldFrameStreaming(message.streamFoldFrames, () => runStep(iterations), message.foldFrameMinIntervalMs);
      postState(state, state.snapEvent);
      return;
    }
    if (message.type === "rebuild") {
      // Reassigning an already-active stiffness value is an identity operation.
      // In particular, do not advance a compliant branch or increment the relax
      // counter merely because an API client wrote the same ka/kc/kb again.
      if (message.source === "mechanics" && stiffnessOnlyIdentityRequest(message.params || {})) {
        postState(snapshot("state"));
        return;
      }
      const previousTopology = softSpringTopologyKey();
      const replacingLoadedModelWithGeneratedSheet = message.source === "sheet" && sheetIsSmoothMonotone !== true;
      // OS-live-fold frames live in the browser until a mutation crosses this
      // boundary.  A mechanics rebuild must first commit that displayed frame,
      // then swap stiffness on the model WITHOUT relaxing through the canonical
      // imported-fold driver (which would replace the OS geometry with its flat
      // worker-side reference).  Other seeded operations still use their normal
      // mutation/relax paths below.
      const osHeldMechanicsSeed = message.source === "mechanics"
        && maybeCommitRuntimeRestFromSeed(message, "rebuild.seedPositions");
      const state = await withFoldFrameStreaming(message.streamFoldFrames, async () => {
        await rebuildWithRamp(message.params || {}, Boolean(message.preservePositions), message.initialState || "auto", message.source === "sheet");
        if (message.source === "sheet"
          && (replacingLoadedModelWithGeneratedSheet || softSpringTopologyKey() !== previousTopology)) {
          resetSoftSpringForModelReplacement();
        }
        if (osHeldMechanicsSeed) return snapshotOsHeldMechanicsRebuild();
        return runStep(message.iterations ?? params.iterationsPerStep);
      }, message.foldFrameMinIntervalMs);
      postState(state, state.snapEvent);
      return;
    }
    if (message.type === "liveFoldPreview") {
      const diagnostics = await runImportedLiveFoldPreview(message.params || {}, {
        requestId: message.requestId ?? null,
        maxSubsteps: message.maxSubsteps ?? message.stepsPerFrame ?? 300,
        liveDtScale: message.liveDtScale,
        zeta: message.zeta,
        restUpdateSegments: message.restUpdateSegments,
        maxRestDeltaPerFrame: message.maxRestDeltaPerFrame,
      });
      self.postMessage({
        type: "liveFoldPreviewDone",
        requestId: message.requestId ?? null,
        ok: diagnostics?.eligible === true,
        diagnostics,
      });
      return;
    }
    if (message.type === "liveFoldStep") {
      const diagnostics = await runImportedLiveFoldPreview(message.params || {}, {
        requestId: message.requestId ?? null,
        maxSubsteps: message.maxSubsteps ?? message.stepsPerFrame ?? 90,
        liveDtScale: message.liveDtScale,
        zeta: message.zeta,
        restUpdateSegments: message.restUpdateSegments,
        maxRestDeltaPerFrame: message.maxRestDeltaPerFrame,
      });
      self.postMessage({
        type: "liveFoldStepDone",
        requestId: message.requestId ?? null,
        ok: diagnostics?.eligible === true,
        diagnostics,
      });
      return;
    }
    if (message.type === "commitRuntimeFoldState") {
      const state = commitRuntimeFoldState(message);
      postState(state, state.snapEvent);
      return;
    }
    if (message.type === "editEdge") {
      maybeCommitRuntimeRestFromSeed(message, "editEdge.seedPositions");
      applySeedPositions(message.seedPositions, "editEdge.seedPositions");
      applyEdgeEdit(message);
      const state = await runStep(message.iterations ?? params.iterationsPerStep);
      postState(state, state.snapEvent);
      return;
    }
    if (message.type === "undoEdit") {
      undoEdit();
      postState(snapshot("state"));
      return;
    }
    if (message.type === "redoEdit") {
      redoEdit();
      postState(snapshot("state"));
      return;
    }
    if (message.type === "checkSelfIntersections") {
      // PLAN_self_intersection_contact P3: on-demand only (settle-edge / model-load
      // triggered by playground.html, never every relax step) -- see geometry_contact.js
      // module docstring for the JS/Python parity contract this must maintain.
      //
      // Bug fix (Shuto実使用, 2026-07-09, false negative on huffmanExtrudedBoxes at
      // 100% fold): OS-live-fold (applyOsOracleFrame) and the analyze scrub
      // (applyAnalyzeScrubState) both write the CURRENT displayed geometry straight into
      // playground.html's `world.positions`, bypassing the worker's normal relax-step
      // pipeline entirely -- this worker's own `positions` module var is never touched by
      // those paths and stays on whatever it last was (e.g. the flat pre-fold layout), so
      // checking against it silently reported {count:0} on a badly self-intersecting
      // fully-folded state. playground.html now sends the CURRENT positions it is
      // actually displaying (world.positions) with the request; fall back to this
      // worker's own `positions` only when the caller doesn't have a better source
      // (e.g. headless_session.mjs, where the worker's positions ARE the authoritative
      // live state).
      const requestPositions = Array.isArray(message.positions) || ArrayBuffer.isView(message.positions)
        ? message.positions
        : positions;
      const pairs = model && requestPositions ? countSelfIntersections(requestPositions, model.triangles) : [];
      self.postMessage({
        type: "selfIntersections",
        requestId: message.requestId ?? null,
        pairs,
        count: pairs.length,
      });
      return;
    }
    if (message.type === "reset") {
      anchorVersion = 0;
      userAnchors = null;
      if (modelSource === "json" && loadedPayload) {
        loadPlaygroundPayload(loadedPayload, message.params || params);
        const state = await withFoldFrameStreaming(message.streamFoldFrames, () => runStep(message.iterations ?? params.iterationsPerStep), message.foldFrameMinIntervalMs);
        postState(state, state.snapEvent);
        return;
      }
      await rebuildWithRamp(message.params || {}, false, message.initialState || "open");
      const state = await withFoldFrameStreaming(message.streamFoldFrames, () => runStep(message.iterations ?? params.iterationsPerStep), message.foldFrameMinIntervalMs);
      postState(state, state.snapEvent);
      return;
    }
    if (message.type === "setAnchors") {
      maybeCommitRuntimeRestFromSeed(message, "setAnchors.seedPositions");
      applySeedPositions(message.seedPositions, "setAnchors.seedPositions");
      const incomingVersion = Number(message.anchorVersion);
      anchorVersion = Number.isFinite(incomingVersion) ? incomingVersion : anchorVersion + 1;
      userAnchors = message.anchors === null ? null : cleanAnchors(message.anchors);
      resetSnapDetector();
      const state = await runStep(message.iterations ?? params.iterationsPerStep);
      postState(state, state.snapEvent);
      return;
    }
    if (message.type === "setGpuFoldForceCpu") {
      gpuFoldForceCpu = Boolean(message.forceCpu);
      disposeGpuLiveFoldSession("gpu-mode-change");
      self.postMessage({
        type: "gpuFoldMode",
        requestId: message.requestId ?? null,
        forceCpu: gpuFoldForceCpu,
        driverLoaded: Boolean(gpuFoldToSettle && gpuFoldIncrementalToSettle),
        loadError: gpuFoldLoadError,
      });
      return;
    }
    if (message.type === "drag") {
      const runtimeEnvelope = runtimeCommandEnvelope(message, "org.origami.sim.node.force.apply");
      let runtimeReceipt = null;
      let applyRuntimeForce = true;
      if (runtimeEnvelope) {
        applyRuntimeForce = false;
        const registry = ensureRuntimeActuationRegistry(runtimeEnvelope);
        runtimeReceipt = await registry.apply(runtimeEnvelope.args, runtimeEnvelope.context, async (args) => {
          message.constraints = [runtimeForceConstraint(args)];
          applyRuntimeForce = true;
        });
        if (!applyRuntimeForce) {
          const state = snapshot("state");
          state.runtimeReceipt = runtimeReceipt;
          state.runtimeActuation = registry.snapshot();
          state.runtimeRequestId = runtimeEnvelope.args.clientRequestId;
          postState(state);
          return;
        }
      }
      maybeCommitRuntimeRestFromSeed(message, "drag.seedPositions");
      applySeedPositions(message.seedPositions, "drag.seedPositions");
      const constraints = normalizeDragConstraints(message);
      if (constraints.length === 0) {
        const c = components(model, positions);
        lastResult = {
          positions: new Float64Array(positions),
          converged: false,
          success: false,
          iterations: 0,
          energy: c.axial + c.crease + c.facet_bend,
          components: c,
          gradientRms: 0,
          gradientNorm: 0,
          damping: "none",
          driver: "drag_no_constraints",
        };
        const state = snapshot("state");
        state.dragRejected = {
          reason: "no_valid_constraints",
          requested: Array.isArray(message.constraints) ? message.constraints.length : (message.node == null ? 0 : 1),
        };
        postState(state);
        return;
      }
      // A zero signed displacement is the identity command.  Validate and
      // normalize above first (so zero/non-finite directions still fail loudly),
      // then return the exact current coordinates without starting a hold or
      // advancing relaxation in either of the two free directions.
      if (directionalDistanceIdentityRequest(message)) {
        const state = snapshot("state");
        state.dragNoOp = { reason: "zero_directional_distance" };
        if (runtimeEnvelope) {
          const registry = ensureRuntimeActuationRegistry(runtimeEnvelope);
          state.runtimeReceipt = runtimeReceipt;
          state.runtimeActuation = registry.snapshot();
          state.runtimeRequestId = runtimeEnvelope.args.clientRequestId;
        }
        postState(state);
        return;
      }
      const activeConstraints = constraints.filter((constraint) => constraint.blockedByFixedDofs !== true);
      if (activeConstraints.length === 0) {
        dragConstraint = constraints;
        const state = snapshot("state");
        state.dragNoOp = { reason: "direction_blocked_by_fixed_dofs" };
        if (runtimeEnvelope) {
          const registry = ensureRuntimeActuationRegistry(runtimeEnvelope);
          state.runtimeReceipt = runtimeReceipt;
          state.runtimeActuation = registry.snapshot();
          state.runtimeRequestId = runtimeEnvelope.args.clientRequestId;
        }
        postState(state);
        return;
      }
      startSnapSession(activeConstraints);
      dragConstraint = constraints;
      applyDragConstraint();
      const state = await runStep(message.iterations, "drag", { fastDrag: message.fastDrag === true });
      if (runtimeEnvelope) {
        const registry = ensureRuntimeActuationRegistry(runtimeEnvelope);
        if (runtimeEnvelope.args.mode === "impulse") clearRuntimeForce();
        await registry.advanceSolverSteps(Math.max(1, Number(state.iterations) || Number(runtimeEnvelope.args.iterations) || 1), clearRuntimeForce);
        state.runtimeReceipt = runtimeReceipt;
        state.runtimeActuation = registry.snapshot();
        state.runtimeRequestId = runtimeEnvelope.args.clientRequestId;
      }
      postState(state, state.snapEvent);
      return;
    }
    if (message.type === "release") {
      const runtimeEnvelope = runtimeCommandEnvelope(message, "org.origami.sim.node.force.release");
      let runtimeReceipt = null;
      let releaseRuntimeForce = true;
      if (runtimeEnvelope) {
        releaseRuntimeForce = false;
        const registry = ensureRuntimeActuationRegistry(runtimeEnvelope);
        runtimeReceipt = await registry.release(runtimeEnvelope.args, runtimeEnvelope.context, async () => {
          clearRuntimeForce();
          releaseRuntimeForce = true;
        });
        if (!releaseRuntimeForce) {
          const state = snapshot("state");
          state.runtimeReceipt = runtimeReceipt;
          state.runtimeActuation = registry.snapshot();
          state.runtimeRequestId = runtimeEnvelope.args.clientRequestId;
          postState(state);
          return;
        }
      }
      maybeCommitRuntimeRestFromSeed(message, "release.seedPositions");
      dragConstraint = null;
      const state = await runReleaseRelaxation(message.iterations);
      if (runtimeEnvelope) {
        state.runtimeReceipt = runtimeReceipt;
        state.runtimeActuation = ensureRuntimeActuationRegistry(runtimeEnvelope).snapshot();
        state.runtimeRequestId = runtimeEnvelope.args.clientRequestId;
      }
      postState(state, state.snapEvent);
      snapSession = null;
      return;
    }
    if (message.type === "softSpringAttach") {
      applySeedPositions(message.seedPositions, "softSpringAttach.seedPositions");
      // One-sided-pull bug fix: attachSoftSprings()/setSoftSpringPairs() is expected to be callable
      // repeatedly (the browser API re-issues attach on UI actions per INTEGRATION.md). But a fresh
      // incoming pair spec has no restLength field, so playground_soft_spring's pairWithRestLength()
      // recomputes restLength from whatever the CURRENT (possibly already-contracted) gap is. A
      // subsequent contraction decrease then moves the pair relative to that stale rebased baseline,
      // which looks exactly like the spring pushing the seam back open. Preserve each pair's already-
      // recorded restLength across re-attach (matched by id) so only a genuinely new pair gets a
      // fresh baseline captured at the current distance.
      // B8 (adversarial finding): matching by id alone is not enough — a caller that reuses an id
      // for a structurally DIFFERENT pair (different node/edge endpoints) must NOT inherit the old
      // pair's restLength. Require the node/edge reference to also match before inheriting.
      // Endpoint-anchor fix: expand any edge-pair seam spec into its two corresponding node-to-node
      // springs BEFORE the restLength-preservation check, so re-attach matching operates on the
      // same node-pair identity (`${id}#0`/`${id}#1`) the spring is actually anchored to.
      const expandedPairs = expandSeamPairsToNodeEndpoints(message.pairs || softSpringState.pairs, positions);
      const existingById = new Map(
        softSpringState.pairs
          .filter((pair) => pair?.id != null && Number.isFinite(pair.restLength))
          .map((pair) => [pair.id, { restLength: pair.restLength, refKey: softSpringPairReferenceKey(pair) }]),
      );
      const incomingPairs = expandedPairs.map((pair) => {
        if (pair?.restLength != null || pair?.initialLength != null || pair?.rest_length != null) return pair;
        const existing = pair?.id != null ? existingById.get(pair.id) : undefined;
        if (existing && existing.refKey === softSpringPairReferenceKey(pair)) {
          return { ...pair, restLength: existing.restLength };
        }
        return pair;
      });
      softSpringState = setSoftSpringPairs(softSpringState, incomingPairs, positions);
      softSpringState = attachSoftSprings(setSoftSpringTension(softSpringState, message.tension ?? softSpringState.params.tension), positions);
      const state = await runStep(message.iterations ?? params.iterationsPerStep, "step");
      state.softSpring = softSpringObservabilityState(softSpringState, positions);
      postState(state, state.snapEvent);
      return;
    }

    if (message.type === "softSpringDetach") {
      softSpringState = detachSoftSprings(softSpringState);
      const state = snapshot("state");
      state.softSpring = softSpringObservabilityState(softSpringState, positions);
      postState(state);
      return;
    }

    if (message.type === "softSpringSetTension") {
      softSpringState = setSoftSpringTension(softSpringState, message.tension);
      const state = await runStep(message.iterations ?? params.iterationsPerStep, "step");
      state.softSpring = softSpringObservabilityState(softSpringState, positions);
      postState(state, state.snapEvent);
      return;
    }

    if (message.type === "softSpringSetContraction") {
      softSpringState = setSoftSpringContraction(softSpringState, message.contraction);
      const state = await runStep(message.iterations ?? params.iterationsPerStep, "step");
      state.softSpring = softSpringObservabilityState(softSpringState, positions);
      postState(state, state.snapEvent);
      return;
    }

    if (message.type === "softSpringNudge") {
      positions = applySymmetryBreakNudge(positions, message.options || {});
      const state = snapshot("state");
      state.softSpring = softSpringObservabilityState(softSpringState, positions);
      postState(state);
      return;
    }

    if (message.type === "softSpringGetState") {
      self.postMessage({ type: "softSpringState", requestId: message.requestId ?? null, softSpring: softSpringObservabilityState(softSpringState, positions) });
      return;
    }

    if (message.type === "step") {
      const state = await withFoldFrameStreaming(message.streamFoldFrames, () => runStep(message.iterations), message.foldFrameMinIntervalMs);
      postState(state, state.snapEvent);
      return;
    }
    if (message.type === "exportDocument") {
      self.postMessage({
        type: "exportDocument",
        requestId: message.requestId ?? null,
        payload: cloneJson(loadedPayload),
        params: { ...params },
        modelSource,
        playgroundModel: cloneJson(playgroundModel),
      });
      return;
    }
    if (message.type === "sampleEnergyCurve") {
      self.postMessage({
        ...sampleEnergyCurve(message.samples ?? 50),
        requestId: message.requestId ?? null,
      });
      return;
    }
    if (message.type === "foldWeldClose") {
      try {
        runFoldWeldClose(message);
      } catch (error) {
        self.postMessage({
          type: "foldWeldClose:error",
          requestId: message.requestId ?? null,
          stage: error.stage === "B" ? "B" : "A",
          message: error.message,
          stack: error.stack,
        });
      }
      return;
    }
    if (message.type === "foldWeldGapPreview") {
      try {
        self.postMessage(loadedFoldWeldGapPreview(message));
      } catch (error) {
        self.postMessage({
          type: "foldWeldGapPreview",
          requestId: message.requestId ?? null,
          ok: false,
          message: error.message,
          stack: error.stack,
        });
      }
      return;
    }
    if (message.type === "snapshot") {
      postState(snapshot("state"));
    }
  } catch (error) {
    self.postMessage({
      type: "error",
      code: error.code || null,
      commandType: message.type || null,
      requestId: message.requestId ?? null,
      runtimeRequestId: message.runtimeCommand?.args?.clientRequestId ?? null,
      message: error.message,
      stack: error.stack,
    });
  }
}

// The playground serves source modules directly (no bundling/minification), so the
// dispatch function is the authoritative handler inventory. Compare it with the
// classification registry during worker startup: adding either a handler or a
// classification without its counterpart prevents the worker from accepting work.
assertWorkerMessageHandlerCoverage(
  [...handleWorkerMessage.toString().matchAll(/message\.type === "([A-Za-z0-9_-]+)"/g)].map((match) => match[1]),
);

// Event listeners do not await async handlers. Serialize explicitly so a legacy
// request already in flight cannot finish after a committed-projection bootstrap
// and have its result stamped as if it belonged to the new authority generation.
let workerMessageQueue = Promise.resolve();
self.onmessage = (event) => {
  workerMessageQueue = workerMessageQueue.then(() => handleWorkerMessage(event));
};
