// Public-API-only workflow layer.  This file deliberately knows nothing about
// playground.js's `world`: every observation and mutation goes through the same
// window.playgroundAPI surface available to a twin/agent.

const GRADIENT_TOL = 1.0e-3;
const POSITION_EPS = 1.0e-10;
const WELD_EPS = 1.0e-9;
// Browser probe 2026-07-13: alignModel's required worker round-trip moved
// energy/maxBarStrainPct by ~1.1e-11 relative, while the wrong-frame failure
// stretched bars by ~0.2.  Keep the diagnostic tolerance nine orders inside
// that bug signature; coordinate-derived bar lengths get a much tighter bound.
const RIGID_DIAGNOSTIC_REL_TOL = 1.0e-6;
const RIGID_BAR_LENGTH_REL_TOL = 1.0e-12;
const INSTALL_MARK = Symbol("playground-workflows-installed");

export class WorkflowError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "WorkflowError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new WorkflowError(code, message, details);
}

function finiteNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) fail("invalid-argument", `${label} must be a finite number`);
  return value;
}

function normalizeDirection(value, label = "direction") {
  if (!Array.isArray(value) || value.length !== 3) fail("invalid-argument", `${label} must contain exactly three numbers`);
  const out = value.map((entry, axis) => finiteNumber(entry, `${label}[${axis}]`));
  const norm = Math.hypot(...out);
  if (!(norm > 1.0e-12)) fail("invalid-argument", `${label} must be non-zero`);
  return out.map((entry) => entry / norm);
}

function requireMethod(api, name) {
  if (typeof api?.[name] !== "function") {
    fail("public-api-parity-hole", `playgroundAPI.${name} is required by the workflow layer`, { method: name });
  }
  return api[name].bind(api);
}

function stateOf(api) {
  const state = requireMethod(api, "getState")();
  if (!state || typeof state !== "object") fail("state-unavailable", "playgroundAPI.getState() returned no observable state");
  return state;
}

function nodeCount(state) {
  return Math.floor((state?.positions?.length || 0) / 3);
}

function positionsFinite(state) {
  return Array.isArray(state?.positions)
    && state.positions.length > 0
    && state.positions.every((value) => typeof value === "number" && Number.isFinite(value));
}

function maxPositionDelta(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) return Infinity;
  let out = 0;
  for (let i = 0; i < before.length; i += 1) out = Math.max(out, Math.abs(after[i] - before[i]));
  return out;
}

function areaWeldFaceLedger(faces) {
  if (!Array.isArray(faces)) fail("public-api-parity-hole", "getMaterialFaces() must return an array");
  const rows = faces.map((face, index) => {
    const faceId = typeof face?.faceId === "string" ? face.faceId : "";
    const sourceNodeIds = Array.isArray(face?.sourceNodeIds) ? face.sourceNodeIds.map(String) : [];
    if (!faceId || sourceNodeIds.length < 3) {
      fail("public-api-parity-hole", "getMaterialFaces() omitted a stable material face identity", { index, face });
    }
    return { faceId, sourceNodeIds };
  }).sort((a, b) => a.faceId.localeCompare(b.faceId));
  if (new Set(rows.map((row) => row.faceId)).size !== rows.length) {
    fail("public-api-parity-hole", "getMaterialFaces() returned duplicate face ids", { rows });
  }
  return rows;
}

function areaWeldBondLedger(bonds) {
  if (!Array.isArray(bonds)) fail("public-api-parity-hole", "getAreaWelds() must return an array");
  const rows = bonds.map((bond, index) => {
    const bondId = typeof bond?.bondId === "string" ? bond.bondId : "";
    if (!bondId || typeof bond?.faceA !== "string" || typeof bond?.faceB !== "string" || !Array.isArray(bond?.vertexPairs)) {
      fail("public-api-parity-hole", "getAreaWelds() omitted an active bond identity", { index, bond });
    }
    return {
      bondId,
      faceA: bond.faceA,
      faceB: bond.faceB,
      vertexPairs: bond.vertexPairs.map((pair) => Array.isArray(pair) ? pair.map(String) : pair),
    };
  }).sort((a, b) => a.bondId.localeCompare(b.bondId));
  if (new Set(rows.map((row) => row.bondId)).size !== rows.length) {
    fail("public-api-parity-hole", "getAreaWelds() returned duplicate bond ids", { rows });
  }
  return rows;
}

function areaWeldTopologySnapshot(state) {
  if (!positionsFinite(state)) fail("area-weld-checkpoint", "area-weld checkpoint has no finite runtime positions");
  const patternNodes = state?.pattern?.nodes;
  const mapping = state?.pattern?.runtimeMapping;
  const materialNodes = state?.playgroundModel?.nodes;
  if (!Array.isArray(patternNodes) || !patternNodes.length || !mapping || !Array.isArray(mapping.bundles) || !Array.isArray(materialNodes)) {
    fail("public-api-parity-hole", "area-weld workflow requires public pattern/runtime/material mappings", {
      pattern: state?.pattern || null,
      playgroundModel: state?.playgroundModel || null,
    });
  }
  const runtimeNodeCount = nodeCount(state);
  if (Number(mapping.runtimeNodeCount) !== runtimeNodeCount
    || Number(mapping.patternUnmappedRuntimeNodeCount) !== 0
    || Number(mapping.provenanceUnmappedRuntimeNodeCount) !== 0) {
    fail("topology-postcondition", "public runtime mapping does not describe every live node", {
      runtimeNodeCount,
      mapping,
    });
  }
  const patternByCanonical = new Map();
  for (const row of patternNodes) {
    const canonical = Number(row?.canonical_index ?? row?.canonicalIndex);
    const selectionId = String(row?.selectionId || row?.id || "");
    const priorSelectionId = patternByCanonical.get(canonical);
    // A welded public pattern retains one material row per original vertex.
    // Consequently several rows can deliberately name the same canonical node;
    // they must all identify that *same* public selection node.  A distinct
    // selection identity for one canonical index would make the runtime bundle
    // ambiguous and remains a hard postcondition failure.
    if (!Number.isInteger(canonical) || canonical < 0 || !selectionId
      || (priorSelectionId != null && priorSelectionId !== selectionId)) {
      fail("topology-postcondition", "public pattern nodes have no unique canonical identities", { patternNodes });
    }
    patternByCanonical.set(canonical, selectionId);
  }
  const runtimeBySelection = new Map();
  for (const bundle of mapping.bundles) {
    const selectionId = String(bundle?.selectionId || "");
    const nodes = Array.isArray(bundle?.runtimeNodes) ? bundle.runtimeNodes.map(Number) : [];
    const runtime = nodes.find((node) => Number.isInteger(node) && node >= 0 && node < runtimeNodeCount);
    if (selectionId && Number.isInteger(runtime)) runtimeBySelection.set(selectionId, runtime);
  }
  const materialPose = new Map();
  const canonicalByMaterialId = new Map();
  const originalByMaterialId = new Map();
  for (const row of materialNodes) {
    const original = Number(row?.original_index ?? row?.originalIndex);
    const canonical = Number(row?.canonical_index ?? row?.canonicalIndex);
    const materialId = typeof row?.id === "string" ? row.id : "";
    const selectionId = patternByCanonical.get(canonical);
    const runtime = selectionId == null ? undefined : runtimeBySelection.get(selectionId);
    const pose = Number.isInteger(runtime) ? point(state, runtime) : null;
    if (!Number.isInteger(original) || original < 0 || !materialId || materialPose.has(original)
      || canonicalByMaterialId.has(materialId) || !pose) {
      fail("topology-postcondition", "material-to-canonical-to-runtime mapping is incomplete", {
        row,
        original,
        canonical,
        selectionId: selectionId || null,
        runtime: runtime ?? null,
        mapping,
      });
    }
    materialPose.set(original, pose);
    canonicalByMaterialId.set(materialId, canonical);
    originalByMaterialId.set(materialId, original);
  }
  return {
    canonicalNodeCount: patternByCanonical.size,
    runtimeNodeCount,
    materialNodeCount: materialPose.size,
    materialPose,
    canonicalByMaterialId,
    originalByMaterialId,
  };
}

function areaWeldPoseDelta(before, after, tolerance) {
  if (before.materialPose.size !== after.materialPose.size) {
    fail("topology-postcondition", "area weld changed the material-node count", {
      before: before.materialPose.size,
      after: after.materialPose.size,
    });
  }
  let maxDelta = 0;
  for (const [original, beforePose] of before.materialPose) {
    const afterPose = after.materialPose.get(original);
    if (!afterPose) fail("topology-postcondition", "area weld lost a material-node pose", { original });
    maxDelta = Math.max(maxDelta, distance(beforePose, afterPose));
  }
  if (maxDelta > tolerance) {
    fail("area-weld-pose-postcondition", "area weld changed the current material pose", { maxDelta, tolerance });
  }
  return maxDelta;
}

function areaWeldTopologyReceipt(snapshot) {
  return {
    canonicalNodeCount: snapshot.canonicalNodeCount,
    runtimeNodeCount: snapshot.runtimeNodeCount,
    materialNodeCount: snapshot.materialNodeCount,
  };
}

function areaWeldPairs(record, label) {
  const raw = record?.vertexPairs ?? record?.vertex_pairs;
  if (!Array.isArray(raw) || !raw.length) {
    fail("public-api-parity-hole", `${label} has no explicit material vertex pairs`, { record });
  }
  return raw.map((pair, index) => {
    if (!Array.isArray(pair) || pair.length !== 2 || pair.some((value) => typeof value !== "string" || !value)) {
      fail("public-api-parity-hole", `${label}.vertexPairs[${index}] must contain two stable material ids`, { record, pair });
    }
    return pair;
  });
}

function stablePairKey(left, right) {
  return String(left) < String(right) ? `${left}|${right}` : `${right}|${left}`;
}

function assertAreaWeldPairsJoined(snapshot, pairs, label) {
  for (const [left, right] of pairs) {
    const leftCanonical = snapshot.canonicalByMaterialId.get(left);
    const rightCanonical = snapshot.canonicalByMaterialId.get(right);
    if (!Number.isInteger(leftCanonical) || !Number.isInteger(rightCanonical) || leftCanonical !== rightCanonical) {
      fail("topology-postcondition", `${label} is not an exact canonical identification`, {
        pair: [left, right],
        leftCanonical: leftCanonical ?? null,
        rightCanonical: rightCanonical ?? null,
      });
    }
  }
}

async function exportedRawWeldPairKeys(api, snapshot) {
  const payload = await requireMethod(api, "exportJson")({ download: false, clipboard: false });
  const raw = payload?.model?.weld_pairs;
  if (!Array.isArray(raw)) {
    fail("public-api-parity-hole", "exportJson() did not expose payload.model.weld_pairs", { payload });
  }
  const keys = new Set();
  for (const [index, pair] of raw.entries()) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair.some((value) => !Number.isInteger(Number(value)))) {
      fail("public-api-parity-hole", `exportJson().model.weld_pairs[${index}] is invalid`, { pair });
    }
    keys.add(stablePairKey(Number(pair[0]), Number(pair[1])));
  }
  return keys;
}

function requireAreaWeldCheckpoint(state, action) {
  if (!positionsFinite(state)) fail("area-weld-checkpoint", `${action} has no finite positions after its public promise resolved`);
  if (state?.pending || state?.osLiveFoldPending) {
    fail("area-weld-checkpoint", `${action} resolved before its model checkpoint restored`, {
      pending: Boolean(state?.pending),
      osLiveFoldPending: Boolean(state?.osLiveFoldPending),
    });
  }
  return state;
}

function requireAreaWeldIdle(state, action) {
  const transient = state?.pending
    || state?.osLiveFoldPending
    || state?.snapActive
    || state?.nodeHold
    || state?.selectionDrive?.active
    || state?.declaredWeldPair
    || state?.weldGapPreview;
  if (transient) {
    fail("area-weld-precondition", `${action} refuses a public in-flight interaction`, {
      pending: Boolean(state?.pending),
      osLiveFoldPending: Boolean(state?.osLiveFoldPending),
      snapActive: Boolean(state?.snapActive),
      nodeHold: Boolean(state?.nodeHold),
      selectionDrive: state?.selectionDrive || null,
      declaredWeldPair: state?.declaredWeldPair || null,
      weldGapPreview: state?.weldGapPreview || null,
    });
  }
}

function exactArrayEqual(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

function foldProgress(state) {
  const value = Number(state?.params?.foldProgress ?? state?.params?.foldPercent ?? state?.params?.restDepth);
  return Number.isFinite(value) ? value : 0;
}

function stepPosts(state) {
  const value = Number(state?.idle?.stepPosts);
  return Number.isFinite(value) ? value : 0;
}

function solverObservation(state) {
  const eligibility = state?.osLiveFoldEligibility && typeof state.osLiveFoldEligibility === "object"
    ? state.osLiveFoldEligibility
    : null;
  const gate = state?.osLiveFoldGate && typeof state.osLiveFoldGate === "object" ? state.osLiveFoldGate : null;
  const osOracle = typeof state?.osLiveFoldEligible === "boolean"
    ? state.osLiveFoldEligible
    : eligibility?.eligible === true;
  const reasons = Array.isArray(eligibility?.reasons) ? eligibility.reasons.map(String) : [];
  const maxRestDeg = Number(eligibility?.maxRestDeg);
  const reason = osOracle
    ? "singular-rest"
    : reasons.length ? reasons.join(",") : String(gate?.reason || "os-oracle-gate-not-eligible");
  return {
    solver: osOracle ? "os-oracle" : "compliant",
    osOracle,
    eligibility,
    maxRestDeg: Number.isFinite(maxRestDeg) ? maxRestDeg : null,
    reason,
  };
}

function honestMetrics(state, extra = {}) {
  return {
    energy: Number.isFinite(Number(state?.energy)) ? Number(state.energy) : null,
    maxBarStrainPct: Number.isFinite(Number(state?.maxBarStrainPct)) ? Number(state.maxBarStrainPct) : null,
    maxHingeResidualDeg: Number.isFinite(Number(state?.maxHingeResidualDeg)) ? Number(state.maxHingeResidualDeg) : null,
    stepPosts: stepPosts(state),
    lastGradient: Number.isFinite(Number(state?.idle?.lastGradient)) ? Number(state.idle.lastGradient) : null,
    pending: Boolean(state?.pending),
    settled: Boolean(state?.settled),
    nodeCount: nodeCount(state),
    ...extra,
  };
}

function canonicalEdgeId(edge) {
  const pair = Array.isArray(edge?.canonical) ? edge.canonical.map(Number) : [];
  if (pair.length !== 2 || pair.some((value) => !Number.isInteger(value))) return null;
  pair.sort((a, b) => a - b);
  return `canonical-edge:${pair[0]},${pair[1]}`;
}

function edgeCanonicalPair(edge) {
  const pair = Array.isArray(edge?.canonical) ? edge.canonical.map(Number) : [];
  return pair.length === 2 && pair.every(Number.isInteger) ? pair : null;
}

function point(state, node) {
  const offset = 3 * Number(node);
  if (!Number.isInteger(node) || offset < 0 || offset + 2 >= state.positions.length) return null;
  const out = state.positions.slice(offset, offset + 3).map(Number);
  return out.every(Number.isFinite) ? out : null;
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function centroid(state, nodes) {
  if (!nodes.length) fail("topology-postcondition", "cannot compute a centroid for an empty node set");
  const out = [0, 0, 0];
  for (const node of nodes) {
    const p = point(state, node);
    if (!p) fail("topology-postcondition", `node ${node} has no finite public position`);
    for (let axis = 0; axis < 3; axis += 1) out[axis] += p[axis] / nodes.length;
  }
  return out;
}

function canonicalRuntimeMap(state) {
  const map = new Map();
  const count = nodeCount(state);
  const nodes = state?.pattern?.nodes || [];
  const bundles = state?.pattern?.runtimeMapping?.bundles || [];
  const bundleBySelection = new Map(bundles.map((row) => [String(row?.selectionId || ""), row?.runtimeNodes || []]));
  for (const row of nodes) {
    const canonical = Number(row?.canonical_index ?? row?.canonicalIndex);
    if (!Number.isInteger(canonical)) continue;
    const selectionId = String(row?.selectionId || row?.id || `canonical-node:${canonical}`);
    const runtime = bundleBySelection.get(selectionId)?.map(Number).find((value) => Number.isInteger(value) && value >= 0 && value < count);
    if (Number.isInteger(runtime)) map.set(canonical, runtime);
    else if (canonical >= 0 && canonical < count) map.set(canonical, canonical);
  }
  for (let node = 0; node < count; node += 1) if (!map.has(node)) map.set(node, node);
  return map;
}

function preWeldCanonicalRuntimeMap(state) {
  const current = canonicalRuntimeMap(state);
  let originalToCanonical = state?.playgroundModel?.model?.original_to_canonical
    || state?.playgroundModel?.original_to_canonical;
  // Browser getState() intentionally exposes compactPlaygroundPayload(), which
  // drops the compile-derived model block.  The topology-weld reducer preserves
  // the same authoritative mapping on each intent-bearing node instead:
  // original_index -> canonical_index.  This is also the mapping consumed by the
  // welded CP read model, so use it rather than guessing from the reduced count.
  if (!Array.isArray(originalToCanonical) || !originalToCanonical.length) {
    const nodes = state?.playgroundModel?.nodes || [];
    const fromNodes = [];
    for (const [fallbackOriginal, row] of nodes.entries()) {
      const original = Number(row?.original_index ?? row?.originalIndex ?? fallbackOriginal);
      const canonical = Number(row?.canonical_index ?? row?.canonicalIndex);
      if (Number.isInteger(original) && original >= 0 && Number.isInteger(canonical) && canonical >= 0) {
        fromNodes[original] = canonical;
      }
    }
    if (fromNodes.some(Number.isInteger)) originalToCanonical = fromNodes;
  }
  if (!Array.isArray(originalToCanonical) || !originalToCanonical.length) return current;
  const count = nodeCount(state);
  const mapped = new Map();
  originalToCanonical.forEach((canonical, original) => {
    const currentCanonical = Number(canonical);
    if (!Number.isInteger(currentCanonical)) return;
    const runtime = current.get(currentCanonical);
    if (Number.isInteger(runtime) && runtime >= 0 && runtime < count) mapped.set(original, runtime);
    else if (currentCanonical >= 0 && currentCanonical < count) mapped.set(original, currentCanonical);
  });
  return mapped.size ? mapped : current;
}

function boundaryRings(state) {
  const map = canonicalRuntimeMap(state);
  const adjacency = new Map();
  const seenEdges = new Set();
  for (const edge of state?.pattern?.edges || []) {
    if (edge?.role !== "boundary" && edge?.assignment !== "B") continue;
    const canonical = edgeCanonicalPair(edge);
    if (!canonical) continue;
    const a = map.get(canonical[0]);
    const b = map.get(canonical[1]);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) continue;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    if (!adjacency.has(a)) adjacency.set(a, new Set());
    if (!adjacency.has(b)) adjacency.set(b, new Set());
    adjacency.get(a).add(b);
    adjacency.get(b).add(a);
  }
  const components = [];
  const visited = new Set();
  for (const root of adjacency.keys()) {
    if (visited.has(root)) continue;
    const stack = [root];
    const nodes = [];
    while (stack.length) {
      const node = stack.pop();
      if (visited.has(node)) continue;
      visited.add(node);
      nodes.push(node);
      for (const next of adjacency.get(node) || []) stack.push(next);
    }
    nodes.sort((a, b) => a - b);
    if (nodes.length >= 3 && nodes.every((node) => adjacency.get(node)?.size === 2)) components.push(nodes);
  }
  components.sort((a, b) => (a[0] - b[0]) || (b.length - a.length));
  return components;
}

function twoBoundaryRings(state) {
  const rings = boundaryRings(state);
  if (rings.length !== 2) {
    fail("topology-postcondition", `expected exactly two closed boundary rings, observed ${rings.length}`, {
      ringCount: rings.length,
      rings,
    });
  }
  return { bottomNodes: rings[0], topNodes: rings[1] };
}

function ringHeight(state, bottomNodes, topNodes, axis = [0, 1, 0]) {
  const bottom = centroid(state, bottomNodes);
  const top = centroid(state, topNodes);
  return (top[0] - bottom[0]) * axis[0] + (top[1] - bottom[1]) * axis[1] + (top[2] - bottom[2]) * axis[2];
}

// 境界エッジのペアを走査し、いちばん閉じているものを返す（失敗しない・観測だけ）。
// closeSeam は「まだ閉じていない」と「そもそもペアが無い」を区別する必要があるので、
// 判定（fail）と観測（scan）を分けてある。
function scanBoundaryPairs(state) {
  const edges = (state?.pattern?.edges || [])
    .filter((edge) => edge?.role === "boundary" || edge?.assignment === "B")
    .map((edge) => ({
      edge,
      canonical: edgeCanonicalPair(edge),
      id: String(edge?.id || edge?.selectionId || canonicalEdgeId(edge) || ""),
    }))
    .filter((row) => row.id && row.canonical && row.canonical.every((node) => point(state, node)));
  let best = null;
  for (let i = 0; i < edges.length - 1; i += 1) {
    for (let j = i + 1; j < edges.length; j += 1) {
      const a = edges[i];
      const b = edges[j];
      if (a.canonical.some((node) => b.canonical.includes(node))) continue;
      const ap = a.canonical.map((node) => point(state, node));
      const bp = b.canonical.map((node) => point(state, node));
      const lengthA = distance(ap[0], ap[1]);
      const lengthB = distance(bp[0], bp[1]);
      const meanLength = (lengthA + lengthB) / 2;
      if (!(meanLength > 1.0e-12) || Math.abs(lengthA - lengthB) / meanLength > 0.02) continue;
      const direct = [distance(ap[0], bp[0]), distance(ap[1], bp[1])];
      const flipped = [distance(ap[0], bp[1]), distance(ap[1], bp[0])];
      const gaps = Math.max(...direct) <= Math.max(...flipped) ? direct : flipped;
      const score = Math.max(...gaps) / meanLength;
      if (!best || score < best.score) best = { edgeIds: [a.id, b.id], score, seamMaxGap: Math.max(...gaps), meanLength };
    }
  }
  return best;
}

function inferSeamPair(state, maxGapRatio = 0.01) {
  const best = scanBoundaryPairs(state);
  if (!best) fail("close-seam-precondition", "no compatible boundary-edge pair is observable from public topology");
  if (best.score > maxGapRatio) {
    fail("close-seam-precondition", "the closest compatible boundary pair is not geometrically closed enough to weld", best);
  }
  return best;
}

function cpEdgeVocabulary(api) {
  const cp = requireMethod(api, "getCpLines")();
  if (!cp || typeof cp !== "object" || !Array.isArray(cp.lines)) {
    fail("public-api-parity-hole", "getCpLines() did not expose its edge rows as an object.lines array", { cp });
  }
  return cp;
}

function cpSourceEdgeId(lines, id, canonical = null, missingCode = "public-api-parity-hole") {
  const candidates = new Set([String(id || "")]);
  const canonicalId = canonicalEdgeId({ canonical });
  if (canonicalId) candidates.add(canonicalId);
  const line = lines.find((row) => candidates.has(String(row?.id || "")) || candidates.has(String(row?.sourceId || "")));
  if (!line) {
    fail(missingCode, "a weld edge has no getCpLines() source-id mapping", {
      id,
      canonical,
      candidates: Array.from(candidates),
    });
  }
  return String(line.sourceId || line.id);
}

function cpAssignment(api, edgeId) {
  const cp = requireMethod(api, "getCpLines")();
  const line = (cp?.lines || []).find((row) => row?.id === edgeId || row?.sourceId === edgeId);
  return line ? String(line.assignment || "") : null;
}

function containsExplicitPair(pairs, edgeIds) {
  const wanted = [...edgeIds].map(String).sort().join("|");
  return (pairs || []).some((pair) => Array.isArray(pair) && pair.map(String).sort().join("|") === wanted);
}

function postWeldGap(state, endpointPairs) {
  if (!Array.isArray(endpointPairs) || !endpointPairs.length) {
    fail("public-api-parity-hole", "explicit weld endpoint correspondence is not observable");
  }
  const runtimeMapping = state?.pattern?.runtimeMapping;
  const runtimeNodeCount = Number(runtimeMapping?.runtimeNodeCount);
  const patternUnmapped = Number(runtimeMapping?.patternUnmappedRuntimeNodeCount);
  const provenanceUnmapped = Number(runtimeMapping?.provenanceUnmappedRuntimeNodeCount);
  if (!Array.isArray(runtimeMapping?.bundles)
    || runtimeNodeCount !== nodeCount(state)
    || patternUnmapped !== 0
    || provenanceUnmapped !== 0) {
    fail("public-api-parity-hole", "post-weld runtime mapping is absent or reports unmapped nodes", {
      nodeCount: nodeCount(state),
      runtimeMapping: runtimeMapping || null,
    });
  }
  const map = preWeldCanonicalRuntimeMap(state);
  let maxGap = 0;
  for (const pair of endpointPairs) {
    const a = map.get(Number(pair?.[0]));
    const b = map.get(Number(pair?.[1]));
    if (!Number.isInteger(a) || !Number.isInteger(b)) {
      fail("public-api-parity-hole", "post-weld canonical-to-runtime mapping is incomplete", {
        pair,
        runtimeMapping,
        originalToCanonical: state?.playgroundModel?.model?.original_to_canonical
          || state?.playgroundModel?.original_to_canonical
          || null,
        playgroundNodes: state?.playgroundModel?.nodes || null,
      });
    }
    const pa = point(state, a);
    const pb = point(state, b);
    if (!pa || !pb) fail("public-api-parity-hole", "post-weld endpoint positions are not observable", { pair, runtimeNodes: [a, b] });
    maxGap = Math.max(maxGap, distance(pa, pb));
  }
  return maxGap;
}

function exactPhysicsSnapshot(api, state) {
  const hinge = requireMethod(api, "getHingeResiduals")();
  if (!Array.isArray(hinge?.rows)) fail("public-api-parity-hole", "live hinge angles are unavailable for standUp postconditions");
  const bars = state?.energyDiagnostics?.bars;
  if (!Array.isArray(bars)) fail("public-api-parity-hole", "live bar lengths are unavailable for standUp postconditions");
  return {
    energy: state.energy,
    maxBarStrainPct: state.maxBarStrainPct,
    hinges: hinge.rows.map((row) => [String(row.edge_key), row.thetaDeg]),
    // Recompute the physical length from the public coordinates when endpoint
    // indices are exposed.  This checks the geometry itself, not a cached solver
    // diagnostic that is regenerated during commitRuntimeFoldState.
    bars: bars.map((row, index) => {
      const edge = Array.isArray(row?.edge) ? row.edge.map(Number) : null;
      const pa = edge?.length === 2 ? point(state, edge[0]) : null;
      const pb = edge?.length === 2 ? point(state, edge[1]) : null;
      const liveLength = pa && pb ? distance(pa, pb) : row.length;
      return [String(row.edge || row.edge_key || index), liveLength, row.restLength];
    }),
  };
}

function relativeDelta(before, after) {
  if (Object.is(before, after)) return 0;
  if (typeof before !== "number" || typeof after !== "number" || !Number.isFinite(before) || !Number.isFinite(after)) return Infinity;
  const scale = Math.max(Math.abs(before), Math.abs(after));
  return scale > 0 ? Math.abs(after - before) / scale : Infinity;
}

function assertRigidPhysics(before, after, identity) {
  const mismatches = [];
  const energyRelativeDelta = relativeDelta(before.energy, after.energy);
  const barStrainRelativeDelta = relativeDelta(before.maxBarStrainPct, after.maxBarStrainPct);
  if (identity ? energyRelativeDelta !== 0 : energyRelativeDelta > RIGID_DIAGNOSTIC_REL_TOL) mismatches.push("energy");
  if (identity ? barStrainRelativeDelta !== 0 : barStrainRelativeDelta > RIGID_DIAGNOSTIC_REL_TOL) mismatches.push("maxBarStrainPct");
  if (JSON.stringify(before.hinges) !== JSON.stringify(after.hinges)) mismatches.push("dihedral angles");
  let maxBarLengthRelativeDelta = 0;
  if (before.bars.length !== after.bars.length) {
    mismatches.push("bar topology");
  } else {
    for (let index = 0; index < before.bars.length; index += 1) {
      const [beforeKey, beforeLength, beforeRest] = before.bars[index];
      const [afterKey, afterLength, afterRest] = after.bars[index];
      if (beforeKey !== afterKey) {
        mismatches.push("bar topology");
        break;
      }
      const delta = relativeDelta(beforeLength, afterLength);
      maxBarLengthRelativeDelta = Math.max(maxBarLengthRelativeDelta, delta);
      if ((identity ? delta !== 0 : delta > RIGID_BAR_LENGTH_REL_TOL) || !Object.is(beforeRest, afterRest)) {
        mismatches.push("bar lengths");
        break;
      }
    }
  }
  if (mismatches.length) fail("rigid-transform-postcondition", `standUp changed rigid invariants: ${mismatches.join(", ")}`, { before, after });
  return identity
    ? { energy: "bit-identical", maxBarStrainPct: "bit-identical", dihedralAngles: "bit-identical", barLengths: "bit-identical" }
    : {
      energy: { relativeDelta: energyRelativeDelta, tolerance: RIGID_DIAGNOSTIC_REL_TOL },
      maxBarStrainPct: { relativeDelta: barStrainRelativeDelta, tolerance: RIGID_DIAGNOSTIC_REL_TOL },
      dihedralAngles: "bit-identical",
      barLengths: { maxRelativeDelta: maxBarLengthRelativeDelta, tolerance: RIGID_BAR_LENGTH_REL_TOL, source: "positions" },
      restLengths: "bit-identical",
    };
}

function runtimeNodeFromId(state, id) {
  if (Number.isInteger(id) && id >= 0 && id < nodeCount(state)) return id;
  const match = String(id).match(/^(?:canonical-node:|v_)?(\d+)$/);
  if (!match) fail("invalid-argument", `cannot resolve node id ${id} from the public canonical vocabulary`);
  const canonical = Number(match[1]);
  const runtime = canonicalRuntimeMap(state).get(canonical);
  if (!Number.isInteger(runtime)) fail("public-api-parity-hole", `canonical node ${canonical} has no public runtime mapping`);
  return runtime;
}

function selectedRuntimeNodes(state, explicitNodes = null) {
  if (explicitNodes == null && (
    (Array.isArray(state?.ui?.selectedEdges) && state.ui.selectedEdges.length)
    || (Array.isArray(state?.ui?.selectedFaces) && state.ui.selectedFaces.length)
  )) {
    fail("drive-barrier-precondition", "driveUntilBarrier refuses an implicit mixed node/edge/face selection; pass opts.nodes explicitly", {
      selectedNodes: state?.ui?.selectedNodes || state?.selectedNodes || [],
      selectedEdges: state?.ui?.selectedEdges || [],
      selectedFaces: state?.ui?.selectedFaces || [],
    });
  }
  const raw = explicitNodes == null
    ? (Array.isArray(state?.selectedNodes) && state.selectedNodes.length
      ? state.selectedNodes
      : state?.ui?.selectedNodes)
    : explicitNodes;
  if (!Array.isArray(raw) || !raw.length) {
    fail("drive-barrier-precondition", "driveUntilBarrier requires a non-empty node selection or opts.nodes", {
      selectedNodes: state?.ui?.selectedNodes || state?.selectedNodes || [],
      selectedEdges: state?.ui?.selectedEdges || [],
      selectedFaces: state?.ui?.selectedFaces || [],
    });
  }
  if (new Set(raw.map(String)).size !== raw.length) {
    fail("drive-barrier-precondition", "driveUntilBarrier node selection contains duplicate ids", { nodes: raw });
  }
  const nodes = raw.map((id) => runtimeNodeFromId(state, id));
  if (new Set(nodes).size !== nodes.length) {
    fail("drive-barrier-precondition", "driveUntilBarrier node ids collapse to duplicate runtime nodes", { requested: raw, nodes });
  }
  return nodes;
}

function decisionProjection(api, state) {
  const drive = typeof api?.getSelectionDrive === "function" ? api.getSelectionDrive() : state?.selectionDrive || null;
  const snap = typeof api?.getSnap === "function" ? api.getSnap() : state?.snap || null;
  const basin = snap?.basin ?? state?.basin ?? state?.lastSnapEvent?.basin ?? state?.lastSnapEvent?.toBasin ?? null;
  return {
    energy: Number.isFinite(Number(state?.energy)) ? Number(state.energy) : null,
    foldProgress: foldProgress(state),
    branchId: state?.branchId ?? null,
    basin,
    pending: Boolean(state?.pending),
    converged: state?.converged == null ? null : state.converged === true,
    settled: state?.settled == null ? null : state.settled === true,
    stepPosts: stepPosts(state),
    lastGradient: Number.isFinite(Number(state?.idle?.lastGradient)) ? Number(state.idle.lastGradient) : null,
    selectedNodes: Array.isArray(state?.selectedNodes) ? state.selectedNodes.slice() : (state?.ui?.selectedNodes || []).slice(),
    hold: {
      snapActive: Boolean(state?.snapActive ?? state?.idle?.snapActive),
      nodeHold: Boolean(state?.nodeHold ?? state?.idle?.nodeHold ?? drive?.active),
    },
    snap,
    drive,
    strain: {
      maxBarStrainPct: Number.isFinite(Number(state?.maxBarStrainPct)) ? Number(state.maxBarStrainPct) : null,
      maxHingeResidualDeg: Number.isFinite(Number(state?.maxHingeResidualDeg ?? state?.maxFaceStrain))
        ? Number(state.maxHingeResidualDeg ?? state.maxFaceStrain)
        : null,
    },
    weldGap: Number.isFinite(Number(state?.weldGap ?? state?.weldGapPreview?.seamMaxGap ?? state?.softSpring?.maxGap))
      ? Number(state.weldGap ?? state.weldGapPreview?.seamMaxGap ?? state.softSpring?.maxGap)
      : null,
  };
}

const WORKFLOW_DOCS = {
  getModelBriefing: {
    args: [],
    returns: "{available,solver,why,kaMatters,order,validNext,trustNotes}",
    summary: "Derive model-specific solver/order guidance from the live public state; no model-name table.",
    traps: ["No model returns available:false with a reason.", "osLiveFoldEligibility/osLiveFoldGate are the authority; unknown is never rounded to compliant success."],
    example: "playgroundAPI.getModelBriefing()",
  },
  openModel: {
    args: ["name", "opts={materials?,stiffness?,timeoutMs?}"], async: true,
    returns: "settled metrics + briefing",
    summary: "Load a library model, drive hidden tabs manually when needed, verify completion, and return its briefing.",
    traps: ["pending:false is not accepted without the solver-specific postcondition."],
    example: "await playgroundAPI.openModel('kresling_noembed')",
  },
  foldTo: {
    args: ["foldProgress", "opts={maxStep?,timeoutMs?}"], async: true,
    returns: "solver-specific convergence evidence and honest physics metrics",
    summary: "Warm-start a compliant fold ramp or run a fresh OS-oracle evaluation, then verify the solver-specific completion contract.",
    traps: ["Each OS-oracle applyParams stage is a complete gesture and resets history before its final settle.", "A compliant result with stepPosts===0 fails as an empty assertion.", "Hidden rAF starvation is advanced through testFoldStep()."],
    example: "await playgroundAPI.foldTo(1)",
  },
  closeSeam: {
    args: ["opts={edgeIds?,assignment?,maxGapRatio?,timeoutMs?}"], async: true,
    returns: "declared gap, canonical edgeIds, topology sourceEdgeIds, applied M/V, node reduction, post-weld endpoint gap, physics metrics",
    summary: "Resolve a seam through getCpLines(), select its source ids, store explicit topology with addExplicitWeldPair(), start the async gap preview, explicitly make both selected canonical edges one M/V, weld, and prove node merge + closed gap.",
    traps: ["CP source ids (e_*) and selected canonical ids are separate vocabularies: explicit weld lists/details use the former, while getSelectedWeldEdges()/setEdgesAssignment use the latter.", "select() is not treated as evidence until getSelectedWeldEdges() returns the same two boundary edges.", "declareWeldPair() starts an asynchronous preview; the workflow waits for the observable gap instead of reading it synchronously.", "Post-weld endpoint checks resolve pre-weld canonical nodes through the compact welded playgroundModel.nodes original_index→canonical_index mapping (falling back to model.original_to_canonical when exposed) before measuring positions.", "No weld premise or a non-closed candidate throws.", "A missing canonical→runtime weld mapping is reported as a parity hole, never assumed gap=0."],
    example: "await playgroundAPI.closeSeam()",
  },
  standUp: {
    args: ["opts={to?,timeoutMs?}"], async: true,
    returns: "boundary rings, topology-derived axis, measured rigid-invariant evidence",
    summary: "Find the two boundary rings topologically and, for the normal Y-up workflow, align the bottom ring through alignModel({bottomNodes}); identity is bit-exact, while a real rotation checks exact hinges/rest lengths plus bounded worker-round-trip diagnostics and coordinate-derived bar lengths.",
    traps: ["Y-up uses the proven bottom-plane mode; axis/to mode is reserved for non-Y targets.", "Does not use bounding-box spread.", "An already-standing identity must leave positions and every invariant bit-identical.", "A changed alignment necessarily round-trips through commitRuntimeFoldState: measured energy/bar-strain noise (~1.1e-11 relative) is bounded at 1e-6, far below the observed wrong-frame bar-stretch signature (~0.2); bar lengths are independently recomputed from positions with a 1e-12 relative bound."],
    example: "await playgroundAPI.standUp()",
  },
  anchorBottom: {
    args: ["n?", "opts={timeoutMs?}"], async: true,
    returns: "the exact fully-pinned bottom-ring node set",
    summary: "Pin n topology-derived bottom-ring nodes and verify the live anchor state.",
    traps: ["Existing non-bottom anchors are cleared through the public API so they cannot silently block the push."],
    example: "await playgroundAPI.anchorBottom(6)",
  },
  pushDown: {
    args: ["distance", "opts={stiffness?,timeoutMs?}"], async: true,
    returns: "before/after ring height, exact used direction, convergence and physics metrics",
    summary: "Drive the complete top boundary ring downward and prove that the ring separation actually shrank.",
    traps: ["distance is a non-negative magnitude.", "A reversed/no-op drive throws instead of claiming a push."],
    example: "await playgroundAPI.pushDown(3,{stiffness:{axialStiffness:10000}})",
  },
  pullUp: {
    args: ["distance", "opts={stiffness?,timeoutMs?}"], async: true,
    returns: "before/after ring height, exact used direction, convergence and physics metrics",
    summary: "Drive the complete top boundary ring upward and prove that the ring separation actually grew (the return leg of a bistable round trip).",
    traps: ["distance is a non-negative magnitude — pushDown(-x) is refused; call pullUp(x).", "A reversed/no-op drive throws instead of claiming a pull."],
    example: "await playgroundAPI.pullUp(3)",
  },
  release: {
    args: ["opts={iterations?,timeoutMs?}"], async: true,
    returns: "settled metrics + honest basin/reason",
    summary: "Release the active selection drive, settle, and report the observed basin without inventing a default.",
    traps: ["Unobservable basin remains '—' and must carry a reason."],
    example: "await playgroundAPI.release()",
  },
  dragNode: {
    args: ["id", "direction", "distance", "opts={iterations?,timeoutMs?}"], async: true,
    returns: "requested/observed scalar displacement + convergence metrics",
    summary: "Drive one node with the exact arbitrary 1D constraint and prove its projected displacement.",
    traps: ["The drive remains held until release()."],
    example: "await playgroundAPI.dragNode('canonical-node:45',[0,-1,0],20)",
  },
  getDecisionState: {
    args: [],
    returns: "compact {energy,foldProgress,branchId,basin,pending,converged,hold,snap,drive,strain,weldGap}",
    summary: "Read the compact decision state used by high-level actuation without transferring positions, topology, or per-edge tables.",
    traps: ["This is a projection, not a replacement for getState() when coordinates or topology are required."],
    example: "playgroundAPI.getDecisionState()",
  },
  driveBarrierStep: {
    args: ["direction", "opts={nodes?,step,iterations?,continue?=false,stiffness?,timeoutMs?}"], async: true,
    returns: "one settled signed step with compact before/after decision state",
    summary: "Execute exactly one bounded barrier-search step so a client can check interruption and energy between commands.",
    traps: ["An active hold requires continue:true and exact matching nodes/direction.", "This method detects no peak and never releases; use the interruptible client orchestrator."],
    example: "await playgroundAPI.driveBarrierStep([0,1,0],{nodes:[6,7,8,9,10,11],step:-2})",
  },
  driveUntilBarrier: {
    args: ["direction", "opts={nodes?,step,maxDistance,iterations?,release?=true,releaseIterations?,minRiseSamples?,minFallSamples?,energyAbsTolerance?,energyRelTolerance?,stiffness?,timeoutMs?}"], async: true,
    returns: "one compact receipt containing signed distance, detected energy peak, optional release result, final decision state, and numeric samples",
    summary: "Drive the selected nodes in signed settled steps until a significant energy rise followed by a significant fall proves a crossed barrier; optionally release in the same high-level call.",
    traps: ["step must be non-zero and its sign selects forward/reverse along direction.", "Every relative step waits for solver and selection-drive completion.", "No peak, pending input, active prior drive, empty/ambiguous nodes, or non-finite energy fails loudly.", "Failure cleanup releases a hold by default; pass releaseOnFailure:false only when intentionally retaining it."],
    example: "await playgroundAPI.driveUntilBarrier([0,1,0],{step:-1,maxDistance:12,release:true})",
  },
  addAreaWeldChecked: {
    args: ["faceA", "faceB", "opts={coincidenceTolerance?,poseTolerance?}"], async: true,
    returns: "verified {action,record,faces,bonds,topology,pose}",
    summary: "Preview and add one exact material-face weld through the public API, then verify the returned bond, durable source-face ledger, canonical/runtime mapping, and every material pose.",
    traps: ["Refuses any observable pending, drag, snap, node hold, or edge-weld preview before it calls the mutation.", "The mutation primitive's resolved promise is treated as a checkpoint boundary, not a convergence claim: no pending:false-only solver success is reported.", "Shared pre-existing exact pairs may leave the canonical count unchanged; the public bond ledger and complete mapping are still required."],
    example: "await playgroundAPI.addAreaWeldChecked('f_29','f_66')",
  },
  removeAreaWeldChecked: {
    args: ["bondId", "opts={poseTolerance?}"], async: true,
    returns: "verified {action,removedRecord,faces,bonds,topology,pose}",
    summary: "Remove one exact material-face weld through the public API and prove that source faces, material poses, and the remaining active bond ledger survived the split.",
    traps: ["Refuses an unknown bond or observable transient before mutation.", "A shared pair retained by another active bond may leave canonical count unchanged; the remaining bond ledger is checked explicitly."],
    example: "await playgroundAPI.removeAreaWeldChecked('bond_N')",
  },
  "ledger.evaluate": {
    args: ["id", "options={objectives,conditions:{solverLane,ka,kc,kb,foldPath,anchors?,gitSha}}"], async: true,
    returns: "verified {entry}; throws after a failed result has been durably recorded",
    summary: "Run the twin-host ledger evaluator and verify that an evaluated result has non-empty, finite v0 metrics plus a final positions CAS reference.",
    traps: ["A recorded failed(reason) result throws ledger-evaluation-failed with the durable entry in details; failure is not lost.", "os-fresh v0 records failed(os-fresh-runner-unavailable-v0) and throws; compliant execution is never relabelled.", "foldPath must include its return leg and end at 0; no unrecorded fold0 step is inserted.", "evaluated with empty/non-finite metrics or no positions_ref throws a postcondition failure."],
    example: "await playgroundAPI['ledger.evaluate'](id,{objectives:['maxBarStrainPct'],conditions:{solverLane:'compliant',ka:1000,kc:.9,kb:.9,foldPath:[0,.5,0],gitSha:'abc123'}})",
  },
};

export function createPlaygroundWorkflows(api, options = {}) {
  if (!api || typeof api !== "object") fail("invalid-api", "createPlaygroundWorkflows requires a playgroundAPI object");
  const ledgerEvaluatePrimitive = typeof api["ledger.evaluate"] === "function"
    ? api["ledger.evaluate"].bind(api)
    : null;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const sleep = typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const pollMs = Math.max(0, Number(options.pollMs ?? 40));
  const rafGraceMs = Math.max(0, Number(options.rafGraceMs ?? 180));
  const manualSliceMs = Math.max(1, Number(options.manualSliceMs ?? 120));
  const defaultTimeoutMs = Math.max(100, Number(options.timeoutMs ?? 60_000));

  async function waitUntil(label, predicate, waitOptions = {}) {
    const started = now();
    const timeoutMs = Math.max(1, Number(waitOptions.timeoutMs ?? defaultTimeoutMs));
    let lastSteps = null;
    let lastProgressAt = started;
    let lastState = null;
    while (now() - started <= timeoutMs) {
      const state = stateOf(api);
      lastState = state;
      if (!positionsFinite(state) && waitOptions.allowNoPositions !== true) {
        await sleep(pollMs);
        continue;
      }
      const observedSteps = stepPosts(state);
      if (lastSteps === null || observedSteps !== lastSteps) {
        lastSteps = observedSteps;
        lastProgressAt = now();
      }
      const verdict = predicate(state);
      if (verdict) return state;
      const idle = state.idle || {};
      const manual = idle.relaxDriver === "manual"
        || idle.stalled === true
        || idle.stallReason === "raf-starved:tab-hidden"
        || (idle.relaxDriver === "raf" && now() - lastProgressAt >= rafGraceMs);
      if (manual) {
        const testFoldStep = requireMethod(api, "testFoldStep");
        await testFoldStep({
          fp: Number(waitOptions.targetFold ?? foldProgress(state)),
          maxMs: manualSliceMs,
          waitMs: Math.min(16, pollMs || 1),
        });
        lastProgressAt = now();
      } else {
        await sleep(pollMs);
      }
    }
    fail("workflow-timeout", `${label} did not satisfy its postcondition within ${timeoutMs} ms`, {
      metrics: lastState ? honestMetrics(lastState) : null,
      idle: lastState?.idle || null,
    });
  }

  function getModelBriefing() {
    const state = stateOf(api);
    if (!positionsFinite(state)) {
      return {
        available: false,
        reason: "no-model-loaded",
        solver: null,
        why: null,
        kaMatters: null,
        order: null,
        validNext: [],
        trustNotes: ["No workflow can claim success before a model and finite positions are observable."],
      };
    }
    const observed = solverObservation(state);
    const restText = observed.maxRestDeg === null ? "maxRestDeg unavailable" : `maxRestDeg ${observed.maxRestDeg.toFixed(2)}`;
    const validNext = ["foldTo", "dragNode"];
    const explicitPairs = typeof api.getExplicitWeldPairs === "function" ? api.getExplicitWeldPairs() : [];
    let seamObservable = explicitPairs.length > 0;
    if (!seamObservable && foldProgress(state) > 0) {
      try {
        inferSeamPair(state);
        seamObservable = true;
      } catch (error) {
        if (!(error instanceof WorkflowError) || error.code !== "close-seam-precondition") throw error;
      }
    }
    if (seamObservable) validNext.push("closeSeam");
    const rings = boundaryRings(state);
    if (rings.length === 2) validNext.push("standUp", "anchorBottom");
    const anchors = state.anchors || [];
    const fullPins = new Set(anchors
      .filter((anchor) => exactArrayEqual(anchor?.axes, [1, 1, 1]))
      .map((anchor) => Number(anchor.node)));
    if (rings.length === 2 && rings[0].every((node) => fullPins.has(node))) validNext.push("pushDown");
    const drive = typeof api.getSelectionDrive === "function" ? api.getSelectionDrive() : null;
    if (drive?.active) validNext.push("release");
    return {
      available: true,
      reason: null,
      solver: observed.solver,
      why: `${restText} / ${observed.reason}`,
      kaMatters: observed.solver === "compliant",
      order: observed.solver === "os-oracle"
        ? "set stiffness before fold; ka does not drive the OS-oracle fold geometry"
        : "fold with soft ka, then weld, then raise ka before actuation",
      validNext: Array.from(new Set(validNext)),
      trustNotes: [
        "pending:false and settled do not prove convergence; inspect idle.lastGradient for compliant solves.",
        "A compliant fold with stepPosts===0 is empty evidence and must fail.",
        "An unknown basin remains '—' with a reason; it is never rounded to deployed.",
      ],
      evidence: {
        osLiveFoldEligible: state.osLiveFoldEligible ?? null,
        osLiveFoldEligibility: observed.eligibility,
        osLiveFoldGate: state.osLiveFoldGate || null,
      },
    };
  }

  async function settleForSolver(label, settleOptions = {}) {
    return waitUntil(label, (state) => {
      if (typeof settleOptions.postcondition === "function" && !settleOptions.postcondition(state)) return false;
      if (state.pending || state.osLiveFoldPending) return false;
      const solver = solverObservation(state).solver;
      if (solver === "os-oracle") return !state.osLiveFoldError;
      const gradient = Number(state?.idle?.lastGradient);
      if (!Number.isFinite(gradient) || Math.abs(gradient) >= GRADIENT_TOL) return false;
      if (settleOptions.requireStepPostsPositive && !(stepPosts(state) > 0)) return false;
      if (Number.isFinite(settleOptions.afterStepPosts) && !(stepPosts(state) > settleOptions.afterStepPosts)) return false;
      return true;
    }, settleOptions);
  }

  async function openModel(name, opts = {}) {
    if (typeof name !== "string" || !name.trim()) fail("invalid-argument", "openModel name must be a non-empty string");
    const load = requireMethod(api, "loadLibraryModel");
    await load(name, { materials: opts.materials ?? "file" });
    let state = await settleForSolver("openModel load", {
      timeoutMs: opts.timeoutMs,
      requireStepPostsPositive: true,
      postcondition: (row) => positionsFinite(row) && nodeCount(row) > 0,
    });
    if (opts.stiffness != null) {
      requireMethod(api, "setStiffness")(opts.stiffness);
      state = await settleForSolver("openModel stiffness", {
        timeoutMs: opts.timeoutMs,
        targetFold: foldProgress(state),
      });
    }
    return honestMetrics(state, { loaded: true, name, briefing: getModelBriefing() });
  }

  async function foldTo(fp, opts = {}) {
    finiteNumber(fp, "foldProgress");
    if (fp < 0 || fp > 1) fail("invalid-argument", "foldProgress must be inside 0..1");
    let before = stateOf(api);
    if (!positionsFinite(before)) fail("fold-precondition", "foldTo requires a loaded model");
    const solver = solverObservation(before).solver;
    const initialPositions = before.positions.slice();
    const initialFp = foldProgress(before);
    const stages = [];
    const targets = [];
    if (solver === "compliant" && Math.abs(fp - initialFp) > 1.0e-12) {
      const maxStep = Math.max(0.01, Math.min(1, Number(opts.maxStep ?? 0.1)));
      const direction = Math.sign(fp - initialFp);
      for (let value = initialFp + direction * maxStep; direction > 0 ? value < fp : value > fp; value += direction * maxStep) {
        targets.push(Number(value.toFixed(12)));
      }
    }
    targets.push(fp);
    for (const target of targets) {
      before = stateOf(api);
      const beforeSteps = stepPosts(before);
      const beforePositions = before.positions.slice();
      await Promise.resolve(requireMethod(api, "applyParams")({ foldProgress: target }));
      const sameTarget = Math.abs(foldProgress(before) - target) <= 1.0e-12;
      const state = await settleForSolver(`foldTo(${target})`, {
        timeoutMs: opts.timeoutMs,
        targetFold: target,
        requireStepPostsPositive: solver === "compliant" && sameTarget,
        afterStepPosts: solver === "compliant" && !sameTarget ? beforeSteps : undefined,
        postcondition: (row) => {
          if (Math.abs(foldProgress(row) - target) > 1.0e-10) return false;
          if (solver === "os-oracle" && !sameTarget && maxPositionDelta(beforePositions, row.positions) <= POSITION_EPS) return false;
          return true;
        },
      });
      stages.push(honestMetrics(state, { foldProgress: target }));
    }
    const state = stateOf(api);
    if (solver === "compliant" && !(stepPosts(state) > 0)) {
      fail("empty-fold-evidence", "compliant fold completed with stepPosts===0; the solver never ran", honestMetrics(state));
    }
    return honestMetrics(state, {
      changed: maxPositionDelta(initialPositions, state.positions) > POSITION_EPS || Math.abs(initialFp - fp) > 1.0e-12,
      foldProgress: foldProgress(state),
      solver,
      stages,
    });
  }

  async function addAreaWeldChecked(faceA, faceB, opts = {}) {
    if (typeof faceA !== "string" || !faceA || typeof faceB !== "string" || !faceB || faceA === faceB) {
      fail("invalid-argument", "addAreaWeldChecked requires two distinct material face ids");
    }
    if (!opts || typeof opts !== "object" || Array.isArray(opts)) fail("invalid-argument", "addAreaWeldChecked opts must be an object");
    const poseTolerance = finiteNumber(Number(opts.poseTolerance ?? 1.0e-9), "poseTolerance");
    if (poseTolerance < 0) fail("invalid-argument", "poseTolerance must be non-negative");
    const coincidenceTolerance = opts.coincidenceTolerance;
    if (coincidenceTolerance !== undefined && (!(Number(coincidenceTolerance) > 0) || !Number.isFinite(Number(coincidenceTolerance)))) {
      fail("invalid-argument", "coincidenceTolerance must be a positive finite number");
    }
    const beforeState = stateOf(api);
    requireAreaWeldIdle(beforeState, "addAreaWeldChecked");
    const beforeTopology = areaWeldTopologySnapshot(beforeState);
    const beforeFaces = areaWeldFaceLedger(await requireMethod(api, "getMaterialFaces")());
    const beforeBonds = areaWeldBondLedger(await requireMethod(api, "getAreaWelds")());
    const faceIds = new Set(beforeFaces.map((row) => row.faceId));
    if (!faceIds.has(faceA) || !faceIds.has(faceB)) {
      fail("area-weld-precondition", "addAreaWeldChecked requires two currently material faces", { faceA, faceB, faceIds: Array.from(faceIds) });
    }
    const preview = await requireMethod(api, "selectAreaWeldFaces")(faceA, faceB);
    if (!preview || preview.canApply !== true) {
      fail("area-weld-precondition", "area-weld face selection is not applicable", { faceA, faceB, preview: preview || null });
    }
    const mutationOptions = coincidenceTolerance === undefined ? {} : { coincidenceTolerance: Number(coincidenceTolerance) };
    const mutation = await requireMethod(api, "addAreaWeld")(faceA, faceB, mutationOptions);
    const record = mutation?.record;
    const bondId = String(record?.bondId ?? record?.id ?? "");
    if (!record || !bondId || mutation?.removedRecord != null) {
      fail("area-weld-postcondition", "addAreaWeld returned an incomplete mutation receipt", { mutation });
    }
    const afterState = requireAreaWeldCheckpoint(stateOf(api), "addAreaWeldChecked");
    const afterTopology = areaWeldTopologySnapshot(afterState);
    const afterFaces = areaWeldFaceLedger(await requireMethod(api, "getMaterialFaces")());
    const afterBonds = areaWeldBondLedger(await requireMethod(api, "getAreaWelds")());
    if (JSON.stringify(afterFaces) !== JSON.stringify(beforeFaces)) {
      fail("area-weld-postcondition", "addAreaWeld changed durable material-face identities", { beforeFaces, afterFaces });
    }
    if (afterBonds.length !== beforeBonds.length + 1 || beforeBonds.some((bond) => bond.bondId === bondId)) {
      fail("area-weld-postcondition", "addAreaWeld did not add exactly one new active bond", { bondId, beforeBonds, afterBonds });
    }
    const active = afterBonds.find((bond) => bond.bondId === bondId);
    if (!active || new Set([active.faceA, active.faceB]).size !== 2
      || !new Set([active.faceA, active.faceB]).has(faceA)
      || !new Set([active.faceA, active.faceB]).has(faceB)) {
      fail("area-weld-postcondition", "added area bond does not match its requested material faces", { faceA, faceB, bondId, active: active || null });
    }
    assertAreaWeldPairsJoined(afterTopology, areaWeldPairs(active, "active area bond"), "active area bond");
    assertAreaWeldPairsJoined(afterTopology, areaWeldPairs(record, "addAreaWeld receipt"), "addAreaWeld receipt");
    if (afterTopology.canonicalNodeCount > beforeTopology.canonicalNodeCount
      || afterTopology.runtimeNodeCount > beforeTopology.runtimeNodeCount) {
      fail("topology-postcondition", "adding an exact area weld increased canonical runtime topology", {
        before: areaWeldTopologyReceipt(beforeTopology),
        after: areaWeldTopologyReceipt(afterTopology),
      });
    }
    const maxMaterialPoseDelta = areaWeldPoseDelta(beforeTopology, afterTopology, poseTolerance);
    return {
      action: "add",
      record,
      faces: { beforeCount: beforeFaces.length, afterCount: afterFaces.length, preserved: true },
      bonds: { beforeCount: beforeBonds.length, afterCount: afterBonds.length, bondId },
      topology: { before: areaWeldTopologyReceipt(beforeTopology), after: areaWeldTopologyReceipt(afterTopology) },
      pose: { materialNodeCount: afterTopology.materialNodeCount, maxMaterialPoseDelta, tolerance: poseTolerance },
    };
  }

  async function removeAreaWeldChecked(bondId, opts = {}) {
    if (typeof bondId !== "string" || !bondId) fail("invalid-argument", "removeAreaWeldChecked requires a non-empty bondId");
    if (!opts || typeof opts !== "object" || Array.isArray(opts)) fail("invalid-argument", "removeAreaWeldChecked opts must be an object");
    const poseTolerance = finiteNumber(Number(opts.poseTolerance ?? 1.0e-9), "poseTolerance");
    if (poseTolerance < 0) fail("invalid-argument", "poseTolerance must be non-negative");
    const beforeState = stateOf(api);
    requireAreaWeldIdle(beforeState, "removeAreaWeldChecked");
    const beforeTopology = areaWeldTopologySnapshot(beforeState);
    const beforeFaces = areaWeldFaceLedger(await requireMethod(api, "getMaterialFaces")());
    const beforeBonds = areaWeldBondLedger(await requireMethod(api, "getAreaWelds")());
    const prior = beforeBonds.find((bond) => bond.bondId === bondId);
    if (!prior) fail("area-weld-precondition", "removeAreaWeldChecked requires an active bond id", { bondId, beforeBonds });
    const mutation = await requireMethod(api, "removeAreaWeld")(bondId);
    if (mutation?.record != null || !mutation?.removedRecord) {
      fail("area-weld-postcondition", "removeAreaWeld returned an incomplete mutation receipt", { mutation });
    }
    const removedId = String(mutation.removedRecord?.bondId ?? mutation.removedRecord?.id ?? "");
    if (removedId !== bondId) {
      fail("area-weld-postcondition", "removeAreaWeld receipt removed a different bond", { bondId, removedId, mutation });
    }
    const afterState = requireAreaWeldCheckpoint(stateOf(api), "removeAreaWeldChecked");
    const afterTopology = areaWeldTopologySnapshot(afterState);
    const afterFaces = areaWeldFaceLedger(await requireMethod(api, "getMaterialFaces")());
    const afterBonds = areaWeldBondLedger(await requireMethod(api, "getAreaWelds")());
    if (JSON.stringify(afterFaces) !== JSON.stringify(beforeFaces)) {
      fail("area-weld-postcondition", "removeAreaWeld changed durable material-face identities", { beforeFaces, afterFaces });
    }
    if (afterBonds.length !== beforeBonds.length - 1 || afterBonds.some((bond) => bond.bondId === bondId)) {
      fail("area-weld-postcondition", "removeAreaWeld did not remove exactly its requested active bond", { bondId, beforeBonds, afterBonds });
    }
    for (const remaining of afterBonds) {
      assertAreaWeldPairsJoined(afterTopology, areaWeldPairs(remaining, `remaining area bond ${remaining.bondId}`), `remaining area bond ${remaining.bondId}`);
    }
    const remainingSemanticPairs = new Set(afterBonds.flatMap((remaining) => (
      areaWeldPairs(remaining, `remaining area bond ${remaining.bondId}`).map(([left, right]) => stablePairKey(left, right))
    )));
    const rawWeldPairs = await exportedRawWeldPairKeys(api, afterTopology);
    for (const [left, right] of areaWeldPairs(prior, `removed area bond ${bondId}`)) {
      const leftCanonical = afterTopology.canonicalByMaterialId.get(left);
      const rightCanonical = afterTopology.canonicalByMaterialId.get(right);
      const leftOriginal = afterTopology.originalByMaterialId.get(left);
      const rightOriginal = afterTopology.originalByMaterialId.get(right);
      if (!Number.isInteger(leftCanonical) || !Number.isInteger(rightCanonical)
        || !Number.isInteger(leftOriginal) || !Number.isInteger(rightOriginal)) {
        fail("topology-postcondition", "removed area bond has no post-remove stable material mapping", { pair: [left, right] });
      }
      const stillDemanded = remainingSemanticPairs.has(stablePairKey(left, right))
        || rawWeldPairs.has(stablePairKey(leftOriginal, rightOriginal));
      if ((leftCanonical === rightCanonical) !== stillDemanded) {
        fail("topology-postcondition", "removeAreaWeld left an incorrect exact-node identification", {
          pair: [left, right],
          leftCanonical,
          rightCanonical,
          stillDemanded,
        });
      }
    }
    if (afterTopology.canonicalNodeCount < beforeTopology.canonicalNodeCount
      || afterTopology.runtimeNodeCount < beforeTopology.runtimeNodeCount) {
      fail("topology-postcondition", "removing an exact area weld reduced canonical runtime topology", {
        before: areaWeldTopologyReceipt(beforeTopology),
        after: areaWeldTopologyReceipt(afterTopology),
      });
    }
    const maxMaterialPoseDelta = areaWeldPoseDelta(beforeTopology, afterTopology, poseTolerance);
    return {
      action: "remove",
      removedRecord: mutation.removedRecord,
      faces: { beforeCount: beforeFaces.length, afterCount: afterFaces.length, preserved: true },
      bonds: { beforeCount: beforeBonds.length, afterCount: afterBonds.length, bondId },
      topology: { before: areaWeldTopologyReceipt(beforeTopology), after: areaWeldTopologyReceipt(afterTopology) },
      pose: { materialNodeCount: afterTopology.materialNodeCount, maxMaterialPoseDelta, tolerance: poseTolerance },
    };
  }

  async function closeSeam(opts = {}) {
    let before = stateOf(api);
    if (!positionsFinite(before)) fail("close-seam-precondition", "closeSeam requires a loaded model");
    const maxGapRatio = Number(opts.maxGapRatio ?? 0.01);
    let cp = cpEdgeVocabulary(api);
    let hintedEdgeIds = Array.isArray(cp.seamEdgeIds) && cp.seamEdgeIds.length === 2
      ? cp.seamEdgeIds.map(String)
      : null;

    // ★ 折り終わりの直後は、勾配が収束していてもシームがまだ物理的に閉じきっていないことがある
    //   （2026-07-14 のリハで踏んだ: foldTo(1) が grad 1e-6 で返った時点では seam gap がまだ許容外だった）。
    //   ペアを推定して溶接するなら、閉じるまで待つ。閉じなければ観測値つきで正直に落ちる。
    if (!Array.isArray(opts.edgeIds) && !hintedEdgeIds) {
      const gapTimeoutMs = Math.max(1, Number(opts.gapTimeoutMs ?? 15_000));
      let lastSeen = scanBoundaryPairs(before);
      if (!lastSeen) fail("close-seam-precondition", "no compatible boundary-edge pair is observable from public topology");
      if (lastSeen.score > maxGapRatio) {
        try {
          await waitUntil("closeSeam seam-gap closure", (row) => {
            const seen = scanBoundaryPairs(row);
            if (seen) lastSeen = seen;
            return Boolean(seen) && seen.score <= maxGapRatio;
          }, { timeoutMs: gapTimeoutMs, targetFold: foldProgress(before) });
        } catch (error) {
          fail("close-seam-precondition", "the closest compatible boundary pair never closed enough to weld", {
            best: lastSeen,
            maxGapRatio,
            waitedMs: gapTimeoutMs,
            cause: error instanceof WorkflowError ? error.code : String(error?.message || error),
          });
        }
      }
      before = stateOf(api);
      cp = cpEdgeVocabulary(api);
      hintedEdgeIds = Array.isArray(cp.seamEdgeIds) && cp.seamEdgeIds.length === 2
        ? cp.seamEdgeIds.map(String)
        : null;
    }

    const inferred = Array.isArray(opts.edgeIds)
      ? { edgeIds: opts.edgeIds.map(String), score: null, seamMaxGap: null }
      : hintedEdgeIds
        ? { edgeIds: hintedEdgeIds, score: null, seamMaxGap: null }
        : inferSeamPair(before, maxGapRatio);
    if (inferred.edgeIds.length !== 2 || new Set(inferred.edgeIds).size !== 2) {
      fail("invalid-argument", "closeSeam edgeIds must contain two distinct edges");
    }
    let sourceEdgeIds = inferred.edgeIds.map((id) => cpSourceEdgeId(
      cp.lines,
      id,
      null,
      Array.isArray(opts.edgeIds) ? "invalid-argument" : "public-api-parity-hole",
    ));
    if (new Set(sourceEdgeIds).size !== 2) fail("close-seam-precondition", "the seam does not resolve to two distinct CP source edges", { sourceEdgeIds });
    const selectedIds = requireMethod(api, "select")(sourceEdgeIds);
    const selectedWeldEdges = requireMethod(api, "getSelectedWeldEdges")();
    if (!Array.isArray(selectedWeldEdges) || selectedWeldEdges.length !== 2) {
      fail("close-seam-precondition", "select did not resolve the inferred pair to two boundary edges", {
        requestedEdgeIds: sourceEdgeIds,
        selectedIds,
        selectedWeldEdges,
      });
    }
    const selectionEdgeIds = selectedWeldEdges.map((row) => String(row?.id || ""));
    if (selectionEdgeIds.some((id) => !id) || new Set(selectionEdgeIds).size !== 2) {
      fail("public-api-parity-hole", "selected weld edges have no two distinct public ids", { selectedWeldEdges });
    }
    sourceEdgeIds = selectedWeldEdges.map((row) => cpSourceEdgeId(cp.lines, row?.id, row?.canonical));
    let explicitPairs = requireMethod(api, "getExplicitWeldPairs")();
    if (!containsExplicitPair(explicitPairs, sourceEdgeIds)) {
      if (requireMethod(api, "addExplicitWeldPair")() !== true) fail("close-seam-precondition", "addExplicitWeldPair rejected the selected pair", { sourceEdgeIds, selectionEdgeIds });
      explicitPairs = requireMethod(api, "getExplicitWeldPairs")();
    }
    if (!containsExplicitPair(explicitPairs, sourceEdgeIds)) fail("close-seam-postcondition", "explicit weld pair was not stored", { sourceEdgeIds, selectionEdgeIds, explicitPairs });
    if (explicitPairs.length !== 1) {
      fail("close-seam-precondition", "closeSeam refuses to weld additional pre-existing pairs implicitly", { sourceEdgeIds, explicitPairs });
    }
    requireMethod(api, "select")(sourceEdgeIds);
    const previewSelection = requireMethod(api, "getSelectedWeldEdges")();
    if (!Array.isArray(previewSelection)
      || previewSelection.length !== 2
      || !containsExplicitPair([previewSelection.map((row) => String(row?.id || ""))], selectionEdgeIds)) {
      fail("close-seam-postcondition", "explicit pair could not be re-selected for the live gap preview", {
        sourceEdgeIds,
        selectionEdgeIds,
        previewSelection,
      });
    }
    if (requireMethod(api, "declareWeldPair")() !== true) fail("close-seam-precondition", "declareWeldPair rejected the explicit pair", { sourceEdgeIds, selectionEdgeIds });
    await waitUntil("closeSeam gap preview", (state) => {
      const declaration = requireMethod(api, "getDeclaredWeldPair")();
      return Boolean(declaration?.gapPreview || state.weldGapPreview);
    }, {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(before),
    });
    const declaration = requireMethod(api, "getDeclaredWeldPair")();
    const gapPreview = declaration?.gapPreview || stateOf(api).weldGapPreview;
    const selectedAfterPreview = requireMethod(api, "getSelectedWeldEdges")();
    if (!Array.isArray(selectedAfterPreview)
      || selectedAfterPreview.length !== 2
      || !containsExplicitPair([selectedAfterPreview.map((row) => String(row?.id || ""))], selectionEdgeIds)) {
      fail("close-seam-postcondition", "weld-edge selection disappeared before the gap became observable", {
        sourceEdgeIds,
        selectionEdgeIds,
        selectedAfterPreview,
      });
    }
    if (gapPreview?.ok === false || gapPreview?.valid === false) {
      fail("close-seam-precondition", "declared seam is not weldable", { sourceEdgeIds, selectionEdgeIds, gapPreview });
    }
    if (!Number.isFinite(Number(gapPreview?.seamMaxGap))) {
      fail("public-api-parity-hole", "declared seam gap is not observable", { sourceEdgeIds, selectionEdgeIds, declaration, gapPreview });
    }
    const proposal = requireMethod(api, "proposeSeamPatternContinuation")();
    const proposals = Array.isArray(proposal?.proposals) ? proposal.proposals : [];
    const unresolved = Array.isArray(proposal?.unresolved) ? proposal.unresolved : [];
    if (!proposals.length || unresolved.length) fail("close-seam-precondition", "seam M/V continuation is unresolved", { proposal });
    const proposalAssignments = Array.from(new Set(proposals.map((row) => String(row.assignment || "")).filter((value) => value === "M" || value === "V")));
    const assignment = opts.assignment == null ? proposalAssignments[0] : String(opts.assignment).toUpperCase();
    if (!assignment || !["M", "V"].includes(assignment)) fail("close-seam-precondition", "seam proposal did not provide an unambiguous M/V assignment", { proposalAssignments });
    if (opts.assignment == null && proposalAssignments.length !== 1) fail("close-seam-precondition", "seam proposal contains conflicting M/V assignments", { proposalAssignments });
    const applied = requireMethod(api, "applySeamPatternContinuation")();
    await settleForSolver("applySeamPatternContinuation", {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(before),
      postcondition: () => (applied?.proposals || []).every((row) => cpAssignment(api, String(row.edgeId || row.selectionId)) === String(row.assignment)),
    });
    const assignmentResult = requireMethod(api, "setEdgesAssignment")(assignment, selectionEdgeIds);
    if (!assignmentResult || !Number.isFinite(Number(assignmentResult.queued))) {
      fail("close-seam-postcondition", "setEdgesAssignment returned no honest queue count", { assignmentResult });
    }
    await settleForSolver("set seam M/V", {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(before),
      postcondition: () => selectionEdgeIds.every((id) => cpAssignment(api, id) === assignment),
    });
    const nodeCountBefore = nodeCount(stateOf(api));
    const details = requireMethod(api, "getExplicitWeldPairDetails")();
    const detail = details.find((row) => row?.edges?.map(String).sort().join("|") === [...sourceEdgeIds].sort().join("|"));
    if (!detail?.canonicalEndpointPairs?.length) fail("public-api-parity-hole", "canonical weld endpoint pairs are unavailable", { details });
    const requestId = requireMethod(api, "weldExplicitPairs")();
    if (requestId == null || requestId === false) fail("close-seam-postcondition", "weldExplicitPairs did not accept the request", { requestId });
    const state = await settleForSolver("weldExplicitPairs", {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(before),
      postcondition: (row) => nodeCount(row) < nodeCountBefore && postWeldGap(row, detail.canonicalEndpointPairs) <= WELD_EPS,
    });
    const gapAfter = postWeldGap(state, detail.canonicalEndpointPairs);
    if (!(nodeCount(state) < nodeCountBefore)) fail("close-seam-postcondition", "weld did not reduce the node count");
    if (gapAfter > WELD_EPS) fail("close-seam-postcondition", "weld endpoint gap remained open", { gapAfter });
    return honestMetrics(state, {
      changed: true,
      edgeIds: selectionEdgeIds,
      sourceEdgeIds,
      assignment,
      proposal,
      queuedAssignments: Number(assignmentResult.queued),
      seamGapBefore: Number(gapPreview.seamMaxGap),
      seamGapAfter: gapAfter,
      nodeCountBefore,
      nodeCountAfter: nodeCount(state),
    });
  }

  async function standUp(opts = {}) {
    const before = stateOf(api);
    const { bottomNodes, topNodes } = twoBoundaryRings(before);
    const bottom = centroid(before, bottomNodes);
    const top = centroid(before, topNodes);
    const axis = normalizeDirection(top.map((value, index) => value - bottom[index]), "boundary-ring centroid axis");
    const beforePositions = before.positions.slice();
    const physicsBefore = exactPhysicsSnapshot(api, before);
    const to = opts.to ?? "y";
    const target = typeof to === "string"
      ? ({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] })[to.toLowerCase()]
      : normalizeDirection(to, "standUp to");
    if (!target) fail("invalid-argument", "standUp to must be x, y, z, or a direction vector");
    const targetIsY = exactArrayEqual(target, [0, 1, 0]);
    const result = targetIsY
      ? await requireMethod(api, "alignModel")({ bottomNodes })
      : await requireMethod(api, "alignModel")({ axis, to });
    const after = await waitUntil("standUp", (state) => !state.pending && positionsFinite(state), {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(before),
    });
    const physicsAfter = exactPhysicsSnapshot(api, after);
    if (typeof result?.changed !== "boolean") fail("public-api-parity-hole", "alignModel did not report whether it changed the model", { result });
    const identity = result.changed === false;
    if (identity && !exactArrayEqual(beforePositions, after.positions)) {
      fail("rigid-transform-postcondition", "already-standing standUp was not a bit-identical position identity");
    }
    const invariants = assertRigidPhysics(physicsBefore, physicsAfter, identity);
    const ringsAfter = twoBoundaryRings(after);
    const axisAfter = normalizeDirection(centroid(after, ringsAfter.topNodes).map((value, index) => value - centroid(after, ringsAfter.bottomNodes)[index]));
    const alignment = axisAfter.reduce((sum, value, index) => sum + value * target[index], 0);
    // トレランスは「ソルバの再緩和ノイズ」と「バグの署名」の間に置く（規律 #18-ii）。
    // 実測: 整列済みの筒でも軸は 1e-11〜1e-8 だけ Y から外れる（緩和が回り続けるため）。
    // 一方、軸が立っていないという本物のバグは 20〜40 度（alignment ≈ 0.7〜0.94）で出る。
    // 1e-10 は雑音より厳しく、同じ操作が通ったり落ちたりしていた（2026-07-14 のデモ当日ゲートで検出）。
    const ALIGNMENT_TOL = 1.0e-6;   // ≈ 0.08 度までの残差を許す
    if (alignment < 1 - ALIGNMENT_TOL) {
      fail("rigid-transform-postcondition", "standUp did not align the topology-derived ring axis", { axisAfter, target, alignment, tolerance: ALIGNMENT_TOL });
    }
    return honestMetrics(after, {
      changed: result?.changed === true,
      identity,
      axisBefore: axis,
      axisAfter,
      bottomNodes,
      topNodes,
      appliedAngleDeg: Number(result?.appliedAngleDeg ?? result?.lastAngleDeg ?? 0),
      invariants,
    });
  }

  async function anchorBottom(n = null, opts = {}) {
    let state = stateOf(api);
    const { bottomNodes } = twoBoundaryRings(state);
    const count = n == null ? bottomNodes.length : Number(n);
    if (!Number.isInteger(count) || count < 1 || count > bottomNodes.length) {
      fail("invalid-argument", `anchorBottom n must be an integer inside 1..${bottomNodes.length}`);
    }
    const selected = count === bottomNodes.length
      ? bottomNodes.slice()
      : Array.from({ length: count }, (_, index) => bottomNodes[Math.floor(index * bottomNodes.length / count)]);
    const wanted = new Set(selected);
    const setAnchor = requireMethod(api, "setNodeAnchor");
    for (const anchor of state.anchors || []) {
      if (wanted.has(Number(anchor.node))) continue;
      setAnchor(Number(anchor.node), []);
      state = await settleForSolver(`clear anchor ${anchor.node}`, {
        timeoutMs: opts.timeoutMs,
        targetFold: foldProgress(state),
        postcondition: (row) => !(row.anchors || []).some((item) => Number(item.node) === Number(anchor.node)),
      });
    }
    for (const node of selected) {
      const existing = (state.anchors || []).find((anchor) => Number(anchor.node) === node);
      if (existing && exactArrayEqual(existing.axes, [1, 1, 1])) continue;
      const result = setAnchor(node, [1, 1, 1]);
      if (!result) fail("anchor-postcondition", `setNodeAnchor rejected bottom node ${node}`);
      state = await settleForSolver(`anchor bottom node ${node}`, {
        timeoutMs: opts.timeoutMs,
        targetFold: foldProgress(state),
        postcondition: (row) => (row.anchors || []).some((anchor) => Number(anchor.node) === node && exactArrayEqual(anchor.axes, [1, 1, 1])),
      });
    }
    const actual = (state.anchors || []).filter((anchor) => exactArrayEqual(anchor.axes, [1, 1, 1])).map((anchor) => Number(anchor.node)).sort((a, b) => a - b);
    const expected = selected.slice().sort((a, b) => a - b);
    if (!exactArrayEqual(actual, expected)) fail("anchor-postcondition", "live full-pin set does not equal the requested bottom ring", { expected, actual });
    return honestMetrics(state, { changed: true, bottomNodes, anchoredNodes: expected, fixedDofCount: state.fixedDofCount });
  }

  async function maybeSetStiffness(stiffness, timeoutMs) {
    if (stiffness == null) return stateOf(api);
    const before = stateOf(api);
    requireMethod(api, "setStiffness")(stiffness);
    return settleForSolver("pushDown stiffness", { timeoutMs, targetFold: foldProgress(before) });
  }

  // pushDown / pullUp は同じ機械。違うのは向きと、事後条件がリング間隔の「縮み」を見るか
  // 「伸び」を見るかだけ。双安定は往復して初めて双安定なので、帰り道にも同じ強さの検査を課す。
  async function driveRing(label, sign, amount, opts = {}) {
    finiteNumber(amount, `${label} distance`);
    if (amount < 0) fail("invalid-argument", `${label} distance is a non-negative magnitude`);
    const before = await maybeSetStiffness(opts.stiffness, opts.timeoutMs);
    const { bottomNodes, topNodes } = twoBoundaryRings(before);
    const beforePositions = before.positions.slice();
    const heightBefore = ringHeight(before, bottomNodes, topNodes);
    const direction = [0, sign, 0];
    const drive = requireMethod(api, "driveSelection")({
      nodes: topNodes,
      direction,
      distance: amount,
      iterations: opts.iterations ?? 120,
    });
    if (amount === 0) {
      const after = stateOf(api);
      if (!exactArrayEqual(beforePositions, after.positions)) fail("push-postcondition", `${label}(0) was not a bit-identical identity`);
      return honestMetrics(after, { changed: false, identity: true, direction, distance: 0, heightBefore, heightAfter: heightBefore });
    }
    if (!drive?.active) fail("push-postcondition", "driveSelection did not activate the top-ring constraint", { drive });
    const state = await settleForSolver(label, {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(before),
      postcondition: () => {
        const selectionDrive = requireMethod(api, "getSelectionDrive")();
        return selectionDrive?.active === true && selectionDrive?.pending !== true;
      },
    });
    const heightAfter = ringHeight(state, bottomNodes, topNodes);
    const separationDelta = (heightAfter - heightBefore) * sign;   // 押し下げなら縮み、引き上げなら伸び
    if (!(separationDelta > 1.0e-8)) {
      fail("push-postcondition", `${label} did not move the boundary-ring separation in the requested direction`, {
        heightBefore, heightAfter, separationDelta, direction, drive,
      });
    }
    return honestMetrics(state, {
      changed: true,
      direction,
      usedDirection: drive.usedDirection,
      distance: amount,
      bottomNodes,
      topNodes,
      heightBefore,
      heightAfter,
      shrink: heightBefore - heightAfter,
      separationDelta,
    });
  }

  async function pushDown(amount, opts = {}) {
    return driveRing("pushDown", -1, amount, opts);
  }

  async function pullUp(amount, opts = {}) {
    return driveRing("pullUp", 1, amount, opts);
  }

  async function release(opts = {}) {
    const before = stateOf(api);
    if (requireMethod(api, "releaseSelection")({ iterations: opts.iterations ?? 800 }) !== true) {
      fail("release-precondition", "release requires an active selection drive");
    }
    const state = await settleForSolver("release", {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(before),
      afterStepPosts: stepPosts(before),
      postcondition: () => requireMethod(api, "getSelectionDrive")()?.active === false,
    });
    const snap = requireMethod(api, "getSnap")();
    const basin = snap?.basin;
    if (basin === "—" && !snap?.reason) fail("basin-postcondition", "an unobservable basin must include a reason", { snap });
    if (basin == null) fail("basin-postcondition", "getSnap returned no basin", { snap });
    return honestMetrics(state, {
      changed: maxPositionDelta(before.positions, state.positions) > POSITION_EPS,
      basin,
      reason: snap.reason ?? null,
      snap,
    });
  }

  async function dragNode(id, direction, scalarDistance, opts = {}) {
    const usedDirection = normalizeDirection(direction);
    finiteNumber(scalarDistance, "dragNode distance");
    const before = stateOf(api);
    const node = runtimeNodeFromId(before, id);
    const beforePoint = point(before, node);
    requireMethod(api, "select")([`canonical-node:${node}`]);
    const drive = requireMethod(api, "driveSelection")({
      nodes: [node],
      direction: usedDirection,
      distance: scalarDistance,
      iterations: opts.iterations ?? 120,
    });
    if (scalarDistance === 0) {
      const after = stateOf(api);
      if (!exactArrayEqual(before.positions, after.positions)) fail("drag-postcondition", "dragNode distance 0 was not a bit-identical identity");
      return honestMetrics(after, { changed: false, identity: true, node, requestedDistance: 0, observedDistance: 0, usedDirection });
    }
    if (!drive?.active) fail("drag-postcondition", "driveSelection did not activate the node constraint", { drive });
    const state = await settleForSolver("dragNode", {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(before),
      postcondition: () => requireMethod(api, "getSelectionDrive")()?.pending !== true,
    });
    const afterPoint = point(state, node);
    const observedDistance = afterPoint.reduce((sum, value, axis) => sum + (value - beforePoint[axis]) * usedDirection[axis], 0);
    if (Math.abs(observedDistance - scalarDistance) > 1.0e-8) {
      fail("drag-postcondition", "node did not reach the requested scalar displacement", {
        node,
        requestedDistance: scalarDistance,
        observedDistance,
        linearConstraintProjections: state.linearConstraintProjections || null,
      });
    }
    return honestMetrics(state, { changed: true, node, requestedDistance: scalarDistance, observedDistance, usedDirection });
  }

  function getDecisionState() {
    return decisionProjection(api, stateOf(api));
  }

  async function driveBarrierStep(direction, opts = {}) {
    const usedDirection = normalizeDirection(direction);
    const signedStep = finiteNumber(opts.step, "driveBarrierStep step");
    if (Math.abs(signedStep) <= 1.0e-12) fail("invalid-argument", "driveBarrierStep step must be non-zero");
    const iterations = Math.max(1, Math.floor(Number(opts.iterations ?? 120)));
    let state = await maybeSetStiffness(opts.stiffness, opts.timeoutMs);
    const priorDrive = requireMethod(api, "getSelectionDrive")();
    if (state.pending || priorDrive?.pending) {
      fail("drive-barrier-precondition", "driveBarrierStep requires a settled solver boundary", {
        pending: Boolean(state.pending),
        drive: priorDrive,
      });
    }
    const nodes = selectedRuntimeNodes(state, opts.nodes ?? null);
    if (priorDrive?.active) {
      const directionMatches = Array.isArray(priorDrive.usedDirection)
        && priorDrive.usedDirection.length === usedDirection.length
        && priorDrive.usedDirection.every((value, index) => Math.abs(value - usedDirection[index]) <= 1.0e-12);
      if (opts.continue !== true || !exactArrayEqual(priorDrive.nodes, nodes) || !directionMatches) {
        fail("drive-barrier-precondition", "driveBarrierStep refuses to take over a different active hold", {
          requested: { nodes, direction: usedDirection, continue: opts.continue === true },
          drive: priorDrive,
        });
      }
    } else if (opts.continue === true) {
      fail("drive-barrier-precondition", "driveBarrierStep continue:true requires an active matching hold", { drive: priorDrive });
    }
    const before = decisionProjection(api, state);
    if (!Number.isFinite(before.energy)) {
      fail("drive-barrier-precondition", "driveBarrierStep requires finite live energy", before);
    }
    const beforeSteps = stepPosts(state);
    const drive = requireMethod(api, "driveSelection")({ nodes, direction: usedDirection, distance: signedStep, iterations });
    if (!drive?.active) {
      fail("drive-barrier-postcondition", "driveSelection did not activate during driveBarrierStep", { drive, before });
    }
    state = await settleForSolver("driveBarrierStep", {
      timeoutMs: opts.timeoutMs,
      targetFold: foldProgress(state),
      afterStepPosts: beforeSteps,
      postcondition: () => {
        const liveDrive = requireMethod(api, "getSelectionDrive")();
        return liveDrive?.active === true && liveDrive?.pending !== true;
      },
    });
    const after = decisionProjection(api, state);
    if (!Number.isFinite(after.energy)) {
      fail("drive-barrier-postcondition", "energy became non-finite during driveBarrierStep", { before, after });
    }
    return { nodes, direction: usedDirection, signedStep, before, after };
  }

  async function driveUntilBarrier(direction, opts = {}) {
    const usedDirection = normalizeDirection(direction);
    const signedStep = finiteNumber(opts.step, "driveUntilBarrier step");
    if (Math.abs(signedStep) <= 1.0e-12) fail("invalid-argument", "driveUntilBarrier step must be non-zero");
    const maxDistance = finiteNumber(opts.maxDistance, "driveUntilBarrier maxDistance");
    if (!(maxDistance > 0)) fail("invalid-argument", "driveUntilBarrier maxDistance must be positive");
    const iterations = Math.max(1, Math.floor(Number(opts.iterations ?? 120)));
    const minRiseSamples = Math.max(1, Math.floor(Number(opts.minRiseSamples ?? 2)));
    const minFallSamples = Math.max(1, Math.floor(Number(opts.minFallSamples ?? 2)));
    const energyAbsTolerance = Math.max(0, finiteNumber(Number(opts.energyAbsTolerance ?? 1.0e-9), "energyAbsTolerance"));
    const energyRelTolerance = Math.max(0, finiteNumber(Number(opts.energyRelTolerance ?? 1.0e-6), "energyRelTolerance"));
    let initial = await maybeSetStiffness(opts.stiffness, opts.timeoutMs);
    const priorDrive = requireMethod(api, "getSelectionDrive")();
    if (initial.pending || priorDrive?.pending || priorDrive?.active) {
      fail("drive-barrier-precondition", "driveUntilBarrier requires a settled state with no active selection drive", {
        pending: Boolean(initial.pending),
        drive: priorDrive,
      });
    }
    const nodes = selectedRuntimeNodes(initial, opts.nodes ?? null);
    const initialEnergy = Number(initial.energy);
    if (!Number.isFinite(initialEnergy)) {
      fail("drive-barrier-precondition", "driveUntilBarrier requires finite live energy", decisionProjection(api, initial));
    }
    const samples = [{ distance: 0, energy: initialEnergy, branchId: initial.branchId ?? null, basin: decisionProjection(api, initial).basin }];
    let peak = { distance: 0, energy: initialEnergy, sample: 0 };
    let riseSamples = 0;
    let fallSamples = 0;
    let travelled = 0;
    let crossed = false;
    const toleranceFor = (a, b) => Math.max(energyAbsTolerance, energyRelTolerance * Math.max(1, Math.abs(a), Math.abs(b)));

    const cleanupAfterFailure = async () => {
      if (opts.releaseOnFailure === false || requireMethod(api, "getSelectionDrive")()?.active !== true) return null;
      try {
        const released = await release({ iterations: opts.releaseIterations, timeoutMs: opts.timeoutMs });
        return { released: true, basin: released.basin, reason: released.reason };
      } catch (error) {
        return { released: false, error: error?.message || String(error), code: error?.code || null };
      }
    };

    while (travelled + 1.0e-12 < maxDistance) {
      const magnitude = Math.min(Math.abs(signedStep), maxDistance - travelled);
      const distanceStep = Math.sign(signedStep) * magnitude;
      const beforeSteps = stepPosts(initial);
      const drive = requireMethod(api, "driveSelection")({ nodes, direction: usedDirection, distance: distanceStep, iterations });
      if (!drive?.active) {
        const cleanup = await cleanupAfterFailure();
        fail("drive-barrier-postcondition", "driveSelection did not activate during driveUntilBarrier", { drive, samples, cleanup });
      }
      initial = await settleForSolver("driveUntilBarrier step", {
        timeoutMs: opts.timeoutMs,
        targetFold: foldProgress(initial),
        afterStepPosts: beforeSteps,
        postcondition: () => {
          const liveDrive = requireMethod(api, "getSelectionDrive")();
          return liveDrive?.active === true && liveDrive?.pending !== true;
        },
      });
      travelled += magnitude;
      const energy = Number(initial.energy);
      if (!Number.isFinite(energy)) {
        const cleanup = await cleanupAfterFailure();
        fail("drive-barrier-postcondition", "energy became non-finite while driving", { distance: travelled, samples, cleanup });
      }
      const sample = {
        distance: Math.sign(signedStep) * travelled,
        energy,
        branchId: initial.branchId ?? null,
        basin: decisionProjection(api, initial).basin,
      };
      samples.push(sample);
      const tolerance = toleranceFor(peak.energy, energy);
      if (energy > peak.energy + tolerance) {
        peak = { distance: sample.distance, energy, sample: samples.length - 1 };
        riseSamples += 1;
        fallSamples = 0;
      } else if (riseSamples >= minRiseSamples && energy < peak.energy - tolerance) {
        fallSamples += 1;
        if (fallSamples >= minFallSamples) {
          crossed = true;
          break;
        }
      } else if (Math.abs(energy - peak.energy) <= tolerance) {
        fallSamples = 0;
      }
    }

    if (!crossed) {
      const cleanup = await cleanupAfterFailure();
      fail("energy-barrier-not-found", `no robust energy peak was crossed within ${maxDistance}`, {
        signedStep,
        maxDistance,
        riseSamples,
        fallSamples,
        peak,
        samples,
        cleanup,
      });
    }

    let released = null;
    if (opts.release !== false) {
      released = await release({ iterations: opts.releaseIterations, timeoutMs: opts.timeoutMs });
      initial = stateOf(api);
    }
    return {
      crossed: true,
      nodes,
      direction: usedDirection,
      signedStep,
      signedDistance: Math.sign(signedStep) * travelled,
      peak,
      riseSamples,
      fallSamples,
      released: released ? { basin: released.basin, reason: released.reason, energy: released.energy } : null,
      held: opts.release === false,
      samples,
      final: decisionProjection(api, initial),
    };
  }

  async function ledgerEvaluate(id, evaluateOptions = {}) {
    if (!ledgerEvaluatePrimitive) {
      fail("public-api-parity-hole", "playgroundAPI.ledger.evaluate is required by the ledger workflow", {
        method: "ledger.evaluate",
      });
    }
    const result = await ledgerEvaluatePrimitive(id, evaluateOptions);
    const entry = result?.entry;
    const evaluation = entry?.eval;
    if (!entry || !evaluation || typeof evaluation.status !== "string") {
      fail("ledger-evaluation-postcondition", "ledger.evaluate returned no durable evaluation entry", { result });
    }
    if (evaluation.status !== "evaluated") {
      fail("ledger-evaluation-failed", `ledger evaluation recorded ${evaluation.status}`, {
        entry,
        evaluation,
      });
    }
    const metrics = evaluation.metrics;
    if (!metrics || typeof metrics !== "object" || Array.isArray(metrics) || Object.keys(metrics).length === 0) {
      fail("ledger-evaluation-postcondition", "evaluated ledger entry has empty metrics", { entry });
    }
    for (const field of ["maxBarStrainPct", "foldEResidual"]) {
      if (!Number.isFinite(Number(metrics[field]))) {
        fail("ledger-evaluation-postcondition", `evaluated ledger metric ${field} is not finite`, { entry });
      }
    }
    if (typeof evaluation.positions_ref !== "string" || !/^sha256:[0-9a-f]{64}$/.test(evaluation.positions_ref)) {
      fail("ledger-evaluation-postcondition", "evaluated ledger entry has no verified positions_ref", { entry });
    }
    return result;
  }

  return {
    getModelBriefing,
    openModel,
    foldTo,
    addAreaWeldChecked,
    removeAreaWeldChecked,
    closeSeam,
    standUp,
    anchorBottom,
    pushDown,
    pullUp,
    release,
    dragNode,
    getDecisionState,
    driveBarrierStep,
    driveUntilBarrier,
    "ledger.evaluate": ledgerEvaluate,
  };
}

export function installPlaygroundWorkflows(api, options = {}) {
  if (!api || typeof api !== "object") fail("invalid-api", "installPlaygroundWorkflows requires playgroundAPI");
  if (api[INSTALL_MARK]) return api[INSTALL_MARK];
  const originalDescribe = requireMethod(api, "describe");
  const originalGetState = requireMethod(api, "getState");
  const workflows = createPlaygroundWorkflows(api, options);
  for (const [name, fn] of Object.entries(workflows)) api[name] = fn;
  // The bridge asks playgroundAPI.getState() dynamically, so decorating the
  // public result here publishes decision-critical snap/drive state without
  // coupling this layer to playground.js internals or touching the live UI.
  api.getState = function getStateWithDecisionFields() {
    const state = originalGetState();
    if (!state || typeof state !== "object") return state;
    return {
      ...state,
      snap: typeof api.getSnap === "function" ? api.getSnap() : state.snap ?? null,
      selectionDrive: typeof api.getSelectionDrive === "function" ? api.getSelectionDrive() : state.selectionDrive ?? null,
    };
  };
  api.describe = function describeWithWorkflows() {
    const base = originalDescribe();
    const methods = (base?.methods || []).map((row) => WORKFLOW_DOCS[row.name] ? { ...row, ...WORKFLOW_DOCS[row.name] } : row);
    const names = new Set(Object.keys(WORKFLOW_DOCS));
    return {
      ...base,
      methodCount: methods.length,
      methods,
      drift: {
        ...(base?.drift || {}),
        undocumentedMethods: (base?.drift?.undocumentedMethods || []).filter((name) => !names.has(name)),
      },
      workflowLayer: {
        version: "postconditions-v3-ledger-2026-07-16",
        publicApiOnly: true,
        methods: Array.from(names),
      },
    };
  };
  Object.defineProperty(api, INSTALL_MARK, { value: workflows, enumerable: false });
  return workflows;
}

function installBrowserLayer(attempt = 0) {
  if (typeof window === "undefined") return;
  if (window.playgroundAPI) {
    try {
      installPlaygroundWorkflows(window.playgroundAPI);
      window.playgroundWorkflowInstallError = null;
    } catch (error) {
      window.playgroundWorkflowInstallError = { message: error?.message || String(error), code: error?.code || "install-failed" };
      throw error;
    }
    return;
  }
  if (attempt >= 200) {
    const error = new WorkflowError("install-timeout", "playgroundAPI did not appear before workflow installation timed out");
    window.playgroundWorkflowInstallError = { message: error.message, code: error.code };
    throw error;
  }
  setTimeout(() => installBrowserLayer(attempt + 1), 25);
}

installBrowserLayer();
