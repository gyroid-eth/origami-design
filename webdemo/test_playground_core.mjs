import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { makeMiuraSheet } from "./sheetgen.js";
import { modelFromFold, solve, integrity, components, hingeDiagnostics } from "./solver.js";
import { computeFlatFoldLayout } from "./flatfold_layers.js";
import { liveHingeRowsForPositions, stateWithLiveHingeDiagnostics } from "./playground_live_hinges.js";
import { serializePlaygroundExport } from "./playground_export.js";
import {
  defaultAnchorsFromPlaygroundPayload,
  effectiveAnchors,
  flatFoldLockActive,
  flatFoldPositions,
  foldPercentToFoldDepth,
  foldPercentToRestAngleDeg,
  nearFlatBlend,
  normalizeFoldProgress,
  openFoldLockActive,
  pinAxesLabel,
  defaultProgressFromPlaygroundPayload,
} from "./playground_core.js";
import {
  applySelectionSet,
  canonicalEdgeId,
  canonicalFaceId,
  canonicalGazeLabel,
  canonicalIdFromDisplay,
  canonicalIdFromGazeLabel,
  canonicalizeIncomingId,
  canonicalNodeId,
  displayId,
  formatDihedralDeg,
  gazeConsistencyBadge,
  hitCreasePattern,
  normalizeSelectionInput,
} from "./playground_selection.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function anchors(rows, cols) {
  return [0, cols, rows * (cols + 1)];
}

function build(rows, cols, options = {}) {
  const fold = makeMiuraSheet({
    rows,
    cols,
    a: 1.0,
    b: 1.2,
    angleDeg: 60,
    foldDepth: options.foldDepth ?? 0.22,
    restAngleDeg: options.restAngleDeg ?? 55,
    discretization: options.discretization ?? "single",
  });
  const model = modelFromFold(fold, {
    axialStiffness: 30,
    creaseStiffness: 0.9,
    facetStiffness: 0.9,
  });
  return { fold, model };
}

function runConstrainedRelaxation() {
  const rows = 3;
  const cols = 3;
  const { model } = build(rows, cols);
  const positions = model.positions0.slice();
  const node = 1 * (cols + 1) + 1;
  positions[3 * node + 2] += 0.35;
  const result = solve(model, {
    initialPositions: positions,
    fixedNodes: [...anchors(rows, cols), node],
    maxIterations: 8,
    tolerance: 1.0e-7,
    stepSize: 0.08,
  });
  assert(Number.isFinite(result.energy), "constrained solve energy must be finite");
  assert(Math.abs(result.positions[3 * node + 2] - positions[3 * node + 2]) < 1.0e-12, "dragged node z must remain hard-constrained");
  const release = solve(model, {
    initialPositions: result.positions,
    fixedNodes: anchors(rows, cols),
    maxIterations: 8,
    tolerance: 1.0e-7,
    stepSize: 0.08,
  });
  assert(Number.isFinite(release.energy), "released solve energy must be finite");
  assert(release.energy <= result.energy * 1.05 + 1.0e-10, "release should not raise energy materially");
  return { constrained: result, release };
}

function benchmark(rows, cols, iterations, cycles) {
  const { model } = build(rows, cols);
  let positions = model.positions0.slice();
  const fixedNodes = anchors(rows, cols);
  solve(model, { initialPositions: positions, fixedNodes, maxIterations: 1, tolerance: 1.0e-7, stepSize: 0.08 });
  const t0 = performance.now();
  for (let i = 0; i < cycles; i += 1) {
    const result = solve(model, { initialPositions: positions, fixedNodes, maxIterations: iterations, tolerance: 1.0e-7, stepSize: 0.08 });
    positions = result.positions;
  }
  return (performance.now() - t0) / cycles;
}

function bboxFromTriples(points) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], Number(point[axis]));
      max[axis] = Math.max(max[axis], Number(point[axis]));
    }
  }
  return { min, max };
}

function bboxSpan(box) {
  return Math.max(...box.min.map((value, axis) => box.max[axis] - value));
}

function bboxCenter(box) {
  return box.min.map((value, axis) => 0.5 * (value + box.max[axis]));
}

function transformLikePlayground(points, modelPoints, zLift = 0) {
  const modelBox = bboxFromTriples(modelPoints);
  const center = bboxCenter(modelBox);
  const span = Math.max(bboxSpan(modelBox), 1);
  const scale = 3.1 / span;
  return points.map((point) => [
    (Number(point[0]) - center[0]) * scale,
    (Number(point[1]) - center[1]) * scale,
    (Number(point[2]) - center[2]) * scale + zLift,
  ]);
}

function maxAbsCoord(points) {
  return Math.max(...points.flat().map((value) => Math.abs(value)));
}

function guidePathBBoxGate(payload) {
  const modelPoints = payload.model.positions0;
  const rawPins = payload.interaction_hints.reference_snap_path.pins;
  const rawPathBox = bboxFromTriples(rawPins);
  const sceneModelBox = bboxFromTriples(transformLikePlayground(modelPoints, modelPoints, 0));
  const scenePathPoints = transformLikePlayground(rawPins, modelPoints, 0.035);
  const scenePathBox = bboxFromTriples(scenePathPoints);
  const margins = [0.8, 1.3, 1.8];
  for (let axis = 0; axis < 3; axis += 1) {
    assert(scenePathBox.min[axis] >= sceneModelBox.min[axis] - margins[axis], `guide path axis ${axis} min is far from model`);
    assert(scenePathBox.max[axis] <= sceneModelBox.max[axis] + margins[axis], `guide path axis ${axis} max is far from model`);
  }
  const rawSpan = bboxSpan(rawPathBox);
  const sceneSpan = bboxSpan(scenePathBox);
  assert(rawSpan > 20, "fixture must expose the original raw-mm guide span");
  assert(sceneSpan < 3.2, "guide path must be scaled into the rendered model frame");
  assert(maxAbsCoord(scenePathPoints) < 3.0, "guide path must not remain in raw model coordinates");
  return {
    raw_span: rawSpan,
    scene_span: sceneSpan,
    scene_max_abs: maxAbsCoord(scenePathPoints),
  };
}

function assertMiuraSheetParity(fixture) {
  const { rows, cols, angle_deg: angleDeg, a, b } = fixture.params;
  const py = fixture.design;
  const js = makeMiuraSheet({ rows, cols, a: 1.0, b: 1.2, angleDeg, restAngleDeg: 180, discretization: "single" });
  assert(a === 1.0 && b === 1.2, "Miura parity fixture dimensions must match JS test dimensions");
  assert(js.x_origami_design_vertex_ids.join("|") === py.vertices.map((row) => row.id).join("|"), "JS Miura sheet vertex ids must match Python make_miura_sheet");
  assert(js.x_origami_design_edge_ids.join("|") === py.edges.map((row) => row.id).join("|"), "JS Miura sheet edge ids must match Python make_miura_sheet");
  assert(js.x_origami_design_face_ids.join("|") === py.faces.map((row) => row.id).join("|"), "JS Miura sheet face ids must match Python make_miura_sheet");
  const vertexIdByIndex = new Map(js.x_origami_design_vertex_ids.map((id, index) => [index, id]));
  const pyVertexById = new Map(py.vertices.map((row) => [row.id, row.dev]));
  const edgeLength = (a, b) => {
    const pa = pyVertexById.get(a);
    const pb = pyVertexById.get(b);
    return Math.hypot(pa[0] - pb[0], pa[1] - pb[1]);
  };
  js.edges_vertices.forEach((edge, index) => {
    const pyEdge = py.edges[index];
    assert(edge.map((node) => vertexIdByIndex.get(node)).join("|") === pyEdge.vertices.join("|"), `JS Miura edge ${index} vertices must match Python`);
    assert(js.edges_assignment[index] === pyEdge.assignment, `JS Miura edge ${pyEdge.id} assignment must match Python`);
    const family = js.x_sheetgen_edge_families[index];
    assert(family.family === pyEdge.family, `JS Miura edge ${pyEdge.id} family must match Python`);
    if (family.family === "axial" || family.family === "zigzag") {
      const expected = family.family === "axial"
        ? ((family.row + family.col) % 2 === 0 ? "V" : "M")
        : (family.col % 2 === 0 ? "M" : "V");
      assert(js.edges_assignment[index] === expected, `JS Miura edge ${pyEdge.id} must match Origami Simulator canonical M/V reference`);
    }
    const expectedAngle = pyEdge.assignment === "M" ? -180 : pyEdge.assignment === "V" ? 180 : 0;
    assert(js.edges_foldAngle[index] === expectedAngle, `JS Miura edge ${pyEdge.id} target angle must match Python sign`);
  });
  js.faces_vertices.forEach((face, index) => {
    const pyFace = py.faces[index];
    const faceIds = face.map((node) => vertexIdByIndex.get(node));
    assert(faceIds.join("|") === pyFace.vertices.join("|"), `JS Miura face ${pyFace.id} vertices must match Python`);
    const [v0, v1, v2, v3] = faceIds;
    assert(edgeLength(v0, v2) <= edgeLength(v1, v3), `JS Miura face ${pyFace.id} must fan-triangulate along the short facet diagonal`);
  });
  const layout = computeFlatFoldLayout(js);
  assert(layout.cycleError < 1.0e-6, `Miura sheet flat-fold layout must close cycles: ${layout.cycleError}`);
  assert(layout.unplacedFaces.length === 0, "Miura sheet flat-fold layout must place every face");
  assert(layout.maxLayers === rows * cols, "Miura sheet flat-fold layer view must stack every cell in the folded footprint");
}

const html = [
  await readFile(new URL("./playground.html", import.meta.url), "utf8"),
  await readFile(new URL("./ui/playground.js", import.meta.url), "utf8"),
  await readFile(new URL("./ui/base.css", import.meta.url), "utf8"),
  await readFile(new URL("./ui/controls.css", import.meta.url), "utf8"),
  await readFile(new URL("./ui/presentation.css", import.meta.url), "utf8"),
].join("\n");
const worker = await readFile(new URL("./playground_worker.js", import.meta.url), "utf8");
const runtimeRest = await readFile(new URL("./runtime_rest.mjs", import.meta.url), "utf8");
// scripts/ is a sibling of webdemo/ in the dev repo but a subdir of the repo root
// in the OSS mirror (same layout split serve.mjs handles for /convert).
const analyzeAb = await readFile(new URL("./scripts/analyze_ab.py", import.meta.url), "utf8")
  .catch(() => readFile(new URL("../scripts/analyze_ab.py", import.meta.url), "utf8"));
const gpuDriver = await readFile(new URL("./gpu_fold_driver.mjs", import.meta.url), "utf8");
const selectionHelper = await readFile(new URL("./playground_selection.js", import.meta.url), "utf8");
const m1Payload = JSON.parse(await readFile(new URL("./data/playground_m1_bistable.json", import.meta.url), "utf8"));
const birdBasePayload = JSON.parse(await readFile(new URL("./data/converted/birdBase.json", import.meta.url), "utf8"));
const miuraParityFixture = JSON.parse(await readFile(new URL("./data/fixtures/miura_sheet_parity.json", import.meta.url), "utf8"));
const guidePathBBox = guidePathBBoxGate(m1Payload);
assertMiuraSheetParity(miuraParityFixture);
const serializedExport = serializePlaygroundExport(m1Payload, {
  params: { foldProgress: 0.25 },
  positions: m1Payload.model.positions0.flat(),
  hinges: m1Payload.model.hinges.map((hinge) => ({
    edge: hinge.edge,
    kind: hinge.kind,
    assignment: hinge.assignment,
    thetaDeg: 12.5,
  })),
  energy: 3.5,
  maxFaceStrain: 1.25,
}, { exportedFrom: "test", exportedAt: "2026-06-12T00:00:00.000Z" });
assert(serializedExport.schema === "origami_design_playground_v1", "export must remain round-trip importable playground JSON");
assert(serializedExport.provenance.exported_from === "test", "export provenance must identify the source");
assert(serializedExport.current_state.fold_progress === 0.25, "export current_state must carry fold progress");
assert(serializedExport.current_state.per_edge.length === serializedExport.edges.length, "export current_state must include per-edge rows");
assert(serializedExport.current_state.relaxed_3d.length === serializedExport.nodes.length, "export current_state must include node-order relaxed coordinates");
assert(serializedExport.current_state.positions.length === serializedExport.nodes.length, "export current_state must include a positions alias for round-trip import");
const selectableIds = new Set([canonicalNodeId(2), canonicalEdgeId([0, 1]), canonicalFaceId(0), canonicalFaceId(1)]);
const normalizedSelection = normalizeSelectionInput({ vertices: [2], edges: [[0, 1]], faces: [0, 1] }, (id) => selectableIds.has(id));
assert(normalizedSelection.join("|") === `${canonicalNodeId(2)}|${canonicalEdgeId([0, 1])}|${canonicalFaceId(0)}|${canonicalFaceId(1)}`, "typed API selection must resolve vertices, edges, and faces");
assert(applySelectionSet([canonicalFaceId(0)], canonicalFaceId(0), { toggle: true }).length === 0, "face selection toggle must remove an already selected face");
assert(applySelectionSet([canonicalFaceId(0)], canonicalFaceId(1), { toggle: true }).join("|") === `${canonicalFaceId(0)}|${canonicalFaceId(1)}`, "face selection toggle must append new faces");
const faceHitNodes = [
  { id: canonicalNodeId(0), point: [0, 0] },
  { id: canonicalNodeId(1), point: [10, 0] },
  { id: canonicalNodeId(2), point: [10, 10] },
  { id: canonicalNodeId(3), point: [0, 10] },
];
const faceHitEdges = [
  { id: canonicalEdgeId([0, 1]), points: [[0, 0], [10, 0]] },
];
const faceHitFaces = [
  { id: canonicalFaceId(0), points: [[0, 0], [10, 0], [10, 10], [0, 10]] },
];
assert(hitCreasePattern([5, 0.5], faceHitNodes, faceHitEdges, faceHitFaces, { nodeRadius: 0.2, edgeRadius: 1 }).type === "edge", "edge hit must win over face containment");
assert(hitCreasePattern([5, 5], faceHitNodes, faceHitEdges, faceHitFaces, { nodeRadius: 0.2, edgeRadius: 1 }).id === canonicalFaceId(0), "interior CP hit must select the containing face");
assert(html.includes("new Worker(\"./playground_worker.js\", { type: \"module\" })"), "playground must use module worker");
assert(html.includes("Raycaster"), "playground must raycast vertices");
assert(html.includes("modelPreset"), "playground must include typed-model preset selector");
assert(!html.includes("./data/playground_m1_bistable.json"), "playground must keep the nonphysical M1 bistable fixture out of the preset dropdown");
assert(html.includes("./data/playground_m1_single_vertex.json"), "playground must expose the M1 reference preset");
assert(html.includes("./data/playground_miura_vertex.json"), "playground must expose the true Miura vertex contrast preset");
assert(html.includes("./data/playground_miura3x3_beta.json"), "playground must expose the beta Miura preset");
assert(html.includes("./data/playground_kresling.json"), "playground must expose the Kresling cylinder preset");
assert(html.includes("./data/playground_seam_cylinder.json"), "playground must expose the seam cylinder preset");
assert(html.includes("resolveModelPresetPath"), "playground API must resolve short preset keys");
assert(html.includes("PRESET_KEYS"), "playground must index model preset short keys");
assert(html.includes("modelDrop"), "playground must support local JSON drop");
assert(html.includes("loadPlaygroundPayload"), "playground must import typed-model JSON payloads");
assert(html.includes("patternFromPayload"), "playground must draw imported JSON crease patterns");
assert(html.includes("canonicalEdgeId") && html.includes("selectionId") && selectionHelper.includes("canonical-edge"), "seam selections must resolve by canonical edge");
assert(selectionHelper.includes("canonical-face"), "face selections must use canonical face ids");

// ⑫ 共同注視 (A): one canonical address string must reach every surface — the
// export's edges[].canonical_id / current_state.per_edge[].canonical_id /
// current_state.hinges[].canonical_id must be byte-identical to the UI's
// canonicalEdgeId([a,b]) for the SAME edge (the regression: node 83–139 in
// miura_sharpangle compliant, where the UI hover string and the exported
// `fold_edge:N` provenance used to disagree with no shared address).
{
  const gazeEdgeCanonical = [83, 139];
  const gazeEdgeId = canonicalEdgeId(gazeEdgeCanonical); // "canonical-edge:83,139"
  const gazePayload = JSON.parse(JSON.stringify(m1Payload));
  gazePayload.edges = [
    { id: "e_gaze", canonical: gazeEdgeCanonical, assignment: "M", target_fold_angle_deg: 30 },
    ...gazePayload.edges,
  ];
  const gazeExport = serializePlaygroundExport(gazePayload, {
    params: { foldProgress: 0.25 },
    positions: m1Payload.model.positions0.flat(),
    hinges: [
      { edge: gazeEdgeCanonical, kind: "fold", assignment: "M", thetaDeg: 25.8, source: "fold_edge:0" },
    ],
  }, { exportedFrom: "test", exportedAt: "2026-06-12T00:00:00.000Z" });
  const exportedEdge = gazeExport.edges.find((edge) => edge.id === "e_gaze");
  assert(exportedEdge.canonical_id === gazeEdgeId, "exportJson edges[].canonical_id must byte-match the UI canonicalEdgeId for the same node pair");
  const perEdgeRow = gazeExport.current_state.per_edge.find((row) => row.id === "e_gaze");
  assert(perEdgeRow.canonical_id === gazeEdgeId, "exportJson current_state.per_edge[].canonical_id must byte-match canonicalEdgeId");
  const hingeRow = gazeExport.current_state.hinges.find((row) => row.canonical_id === gazeEdgeId);
  assert(hingeRow, "exportJson current_state.hinges[] must carry the canonical_id for a live simulation hinge");
  assert(hingeRow.source === "fold_edge:0", "exportJson current_state.hinges[] must keep the fold_edge:N provenance alongside canonical_id (not replace it)");
  assert(hingeRow.canonical_edge === "83,139", "exportJson current_state.hinges[].canonical_edge must be the bare node-pair key");
}

// ⑫ R3 (Shuto実機フィードバック): displayId()/canonicalIdFromDisplay() is the ONE
// reversible machine<->display conversion; every UI surface must use it instead of
// showing the "canonical-edge:" etc. prefix verbatim.
{
  assert(displayId("canonical-node:139") === "N139", "displayId must shorten canonical-node:");
  assert(displayId("canonical-edge:83,139") === "E83,139", "displayId must shorten canonical-edge:");
  assert(displayId("canonical-face:42") === "F42", "displayId must shorten canonical-face:");
  assert(canonicalIdFromDisplay("N139") === "canonical-node:139", "canonicalIdFromDisplay must recover canonical-node:");
  assert(canonicalIdFromDisplay("E83,139") === "canonical-edge:83,139", "canonicalIdFromDisplay must recover canonical-edge:");
  assert(canonicalIdFromDisplay("F42") === "canonical-face:42", "canonicalIdFromDisplay must recover canonical-face:");
  assert(canonicalizeIncomingId("E83,139") === "canonical-edge:83,139", "canonicalizeIncomingId must accept the short display form");
  assert(canonicalizeIncomingId("canonical-edge:83,139") === "canonical-edge:83,139", "canonicalizeIncomingId must pass through an already-canonical id unchanged");
}

// Sign-consistency badge (M=negative, V=positive; Shuto要望 2026-07-06). Worked
// examples from the spec itself: M -55.8° is consistent (✓); V -14.2° is a sign
// flip (flipped), which only holds if the smoothed-cutoff is <=10° (not 15°) —
// see GAZE_SMOOTHED_THRESHOLD_DEG's comment.
{
  assert(gazeConsistencyBadge("M", -55.8) === "✓", "M at -55.8° (matches expected negative sign) must badge ✓");
  assert(gazeConsistencyBadge("V", -14.2) === "flipped ⚠", "V at -14.2° (wrong sign, |angle|>=10) must badge flipped ⚠");
  assert(gazeConsistencyBadge("M", -3) === "smoothed", "|angle| below threshold must badge smoothed regardless of sign");
  assert(gazeConsistencyBadge("U", -55.8) === null, "non-M/V assignment must have no badge");
  assert(gazeConsistencyBadge("M", NaN) === null, "no live angle must have no badge");
}

// canonicalGazeLabel is the ONE label formatter shared by CP labels, 3D hover
// sprites, and (indirectly) the co-gaze description in describe(). Its first
// token is the DISPLAY (short) id; canonicalIdFromGazeLabel recovers the full
// canonical-* machine id from it, so a byte-compare against getState().ui /
// exportJson().canonical_id is still trivial (just round-trip through it).
{
  const label = canonicalGazeLabel({ id: "canonical-edge:83,139", assignment: "M", currentDihedralDeg: -55.8 });
  assert(label === "E83,139 · M -55.8° ✓", `canonicalGazeLabel must format short-id/assignment/angle/badge: got "${label}"`);
  assert(canonicalIdFromGazeLabel(label) === "canonical-edge:83,139", "canonicalIdFromGazeLabel must recover the exact canonical id from a display-form gaze label");
  const flippedLabel = canonicalGazeLabel({ id: "canonical-edge:49,83", assignment: "V", currentDihedralDeg: -14.2 });
  assert(flippedLabel === "E49,83 · V -14.2° flipped ⚠", `canonicalGazeLabel must surface the flipped badge: got "${flippedLabel}"`);
  assert(formatDihedralDeg(-150) === "-150.0°", "formatDihedralDeg must sign negative angles without a leading +");
  assert(formatDihedralDeg(0) === "+0.0°", "formatDihedralDeg must sign zero as +0.0°");
}

// The old fixed-width 3D hover/drive sprite truncated text via .slice(0, 24),
// which is exactly what silently dropped "139" off "hover canonical-edge:83,139"
// and caused the Shuto/parent-AI edge-address mismatch this task exists to fix.
assert(!html.includes(".slice(0, 24)"), "3D hover/drive label sprite must not truncate the canonical id text");
assert(html.includes("canonicalGazeLabel(driveEdgeGazeInfo("), "3D hover/drive label sprite must use the shared canonicalGazeLabel formatter (id + role + live angle), not a bare id string");

// BUGFIX ①: driveEdgeGazeInfo must exclude facet_bend hinges (the wrong-hinge
// bug that produced "M +0.0° smoothed" on a real -117.2° crease) and must be
// wired to re-run on every state update, not just on selection/hover change.
assert(html.includes('row.kind !== "facet_bend"') && html.includes("function driveEdgeGazeInfo"), "driveEdgeGazeInfo must filter out facet_bend hinges when matching a canonical edge to its live dihedral");
assert(/if \(typeof syncDriveEdgeListState === "function"\) syncDriveEdgeListState\(\);\s+requestRender\("visuals"\);/.test(html), "applyElementStyles() (runs on every world.state update) must re-sync the drive-edge panel readout, not just on selection/hover change events");
assert(html.includes("stateWithLiveHingeDiagnostics({"), "OS live fold frames must refresh state.hinges from live positions, not keep flat thetaDeg rows");

// BUGFIX ㉖: imported developable folds can be displayed by the OS live-fold lane,
// which swaps in folded positions on the browser side. The worker's stale flat
// state.hinges rows must be resynchronized from those live positions so gaze
// labels, export current_dihedral, and branch sign readers do not all report 0deg.
{
  const birdBaseFp032Positions = [
    [432, 2016, 218.493882998],
    [2448, 2016, 218.493815459],
    [2448, 0, 218.493814997],
    [432, 0, 218.493882126],
    [864, 1008, 291.331837771],
    [2016, 1008, 291.331795811],
    [1440, 1584, 291.331816984],
    [1440, 432, 291.331816525],
    [432, 1008, 12.259069608],
    [2448, 1008, 12.258993321],
    [1440, 2016, 12.259031791],
    [1440, 0, 12.259030921],
    [1440, 1008, 0],
  ].flat();
  const flatHinges = birdBasePayload.model.hinges.map((hinge, index) => ({
    index,
    edge: hinge.edge,
    kind: hinge.kind,
    assignment: hinge.kind === "facet_bend" ? "F" : hinge.assignment,
    thetaDeg: 0,
    restDeg: 0.32 * hinge.rest_angle / (Math.PI / 180),
    residualAbsDeg: 0,
  }));
  const liveState = stateWithLiveHingeDiagnostics({
    playgroundModel: birdBasePayload,
    positions: birdBasePayload.model.positions0.flat(),
    hinges: flatHinges,
  }, birdBaseFp032Positions);
  const rows = liveHingeRowsForPositions(liveState, birdBaseFp032Positions);
  const byEdge = new Map(rows.map((row) => [row.edge.slice().sort((a, b) => a - b).join(","), row]));
  const e27 = byEdge.get("2,7");
  assert(e27, "birdBase must include the E2,7 crease");
  assert(e27.assignment === "M", "birdBase E2,7 is the M regression crease");
  assert(Math.abs(e27.thetaDeg + 63.94) < 0.2, `birdBase E2,7 must recompute to a folded M dihedral, got ${e27.thetaDeg}`);
  assert(gazeConsistencyBadge(e27.assignment, e27.thetaDeg) === "✓", "birdBase E2,7 must badge as a correctly folded M crease, not smoothed/flipped");
  assert(Math.abs(byEdge.get("0,12").thetaDeg - 58.11) < 0.2, "birdBase center V creases must recompute with the positive V sign");
  assert(Math.abs(byEdge.get("4,8").thetaDeg - 19.50) < 0.3, "birdBase outer V creases must be non-zero after live hinge refresh");
  assert(rows.every((row) => Math.abs(row.thetaDeg) > 10), "birdBase fp0.32 regression fixture should keep every crease out of the smoothed band");
  assert(liveState.hinges === rows || Math.abs(liveState.hinges.find((row) => row.edge.join(",") === "2,7").thetaDeg + 63.94) < 0.2, "stateWithLiveHingeDiagnostics must update state.hinges for consumers");
}

// BUGFIX ②: the drive/hover 3D overlay must NOT draw a second colored line tracing
// the edge — the real hinge/bar segment is already recolored teal/amber by
// driveHighlightColor() in applyElementStyles, so a second traced line produced
// two parallel colored lines on the same edge.
assert(!/new THREE\.Line\(geometry, material\);\s*\n\s*line\.renderOrder = 34/.test(html), "addDriveEdgeOverlay must not re-draw a colored line along the whole edge (duplicates driveHighlightColor's own line coloring)");

// ⑫ 共同注視 (B): getState() must expose a `ui` block (selection + hover) in BOTH
// canonical-id form so a twin/headless reader can see "what is the human pointing
// at" without a screenshot.
assert(html.includes("ui: {") && html.includes("selectedNodes: Array.from(world.selectedIds)"), "getState() must expose a ui.{selectedNodes,selectedEdges,selectedFaces,hover} block");

// ⑫ 共同注視 (C): highlight()/clearHighlights() must accept a label and the twin
// command allowlist (executeTwinCommand) must still resolve them as plain
// playgroundAPI methods (no new allowlist entry needed — see allowedTwinCommandMethod).
assert(html.includes("highlight(ids, options = \"#48d2b6\")"), "playgroundAPI.highlight must accept an {color,label} options object (back-compat: bare color string)");
// R2: one label per highlight() CALL (world.highlightGroups), not one per id
// (world.highlightLabels was a Map<id,label> that rendered the same text once per
// element — Shuto: "同文が二段組みで出る" duplicate-chip bug).
assert(html.includes("world.highlightGroups") && !html.includes("world.highlightLabels"), "highlight() must group labels per call (highlightGroups), with no leftover per-id highlightLabels map");
assert(html.includes("topologyBadge"), "playground must show topology chi metadata");
assert(html.includes("foldabilityBadge"), "playground must show live foldability diagnostics");
assert(html.includes("vertex_class"), "playground must surface imported vertex class metadata");
assert(html.includes("rebuildGuides") && html.includes("reference_snap_path"), "playground must render reference snap path guides");
assert(html.includes("LineDashedMaterial"), "reference snap path must be a dotted guide");
assert(html.includes("scene.add(guideGroup)"), "guide overlays must be drawn in the same display frame as markers");
assert(!html.includes("root.add(barGroup, hingeGroup, nodeGroup, pinAxisGroup, guideGroup)"), "guide overlays must not inherit raw model coordinates");
assert(html.includes("modelPointToScene"), "guide overlays must share model center/scale transforms");
assert(html.includes("makeGuidePathLine") && html.includes("updateGuidePathLine"), "reference snap line must be rebuilt and updated explicitly");
assert(html.includes("guidePins") && html.includes("computeBoundingBox"), "guide line updates must keep a measurable rendered bounding box");
assert(html.includes("dashSize: 0.09") && html.includes("gapSize: 0.055") && html.includes("0xffe08a"), "guide path dashes must stay visible at model scale");
assert(m1Payload.default_progress === 0.25, "M1 JSON must expose the default fold progress");
assert(m1Payload.provenance.bistability.default_progress === 0.25, "M1 provenance must expose the default fold progress");
assert(m1Payload.interaction_hints.reference_snap_path.fold_progress === 0.25, "M1 reference path must declare its fold progress");
assert(defaultProgressFromPlaygroundPayload(m1Payload) === 0.25, "M1 JSON progress helper must read the exported default");
assert(normalizeFoldProgress(2.0) === 1.0 && normalizeFoldProgress(-1.0) === 0.0, "fold progress slider values must be clamped");
assert(html.includes("Fold progress"), "model fold slider must be labelled as fold progress");
assert(html.includes("foldMarker") && html.includes("foldMarker.hidden = true"), "fold progress slider must hide the old exported baseline marker");
assert(!html.includes("foldMarker.textContent = \"exported\""), "fold progress slider must not show an exported baseline marker");
assert(html.includes("inputs.fold.disabled = false"), "fold progress slider must remain active");
assert(!html.includes("inputs.fold, startInput"), "JSON rest depth slider must not be disabled with sheet-only controls");
assert(html.includes("defaultProgressFromPlaygroundPayload"), "JSON fold progress slider must use payload defaults");
assert(html.includes("input.closest(\".row\")"), "disabled JSON sheet controls must expose the same tooltip on their row");
// ⑰ (id 4086, id 4075): the boolean on/off "Strain view" toggle became a 3-way
// select (off/axial/residual), unifying colormap with the OS-style axial view.
assert(html.includes("strainViewSelect"), "playground must include the strain view select (off/axial/residual)");
assert(html.includes("layerToggle"), "playground must include flat-fold layer view toggle");
assert(html.includes("computeFlatFoldLayout"), "layer view must use the flat-fold layout module");
assert(html.includes("drawFlatFoldLayerView"), "layer view must draw folded footprint polygons directly");
assert(html.includes("drawLayerUnavailable"), "layer view must flag non-flat-foldable documents");
assert(html.includes("world.cpLayerInset"), "layer view must track an inset hit-exclusion rectangle");
assert(html.includes("pointInLayerInset"), "layer inset clicks must be excluded without disabling CP hits");
assert(!html.includes("if (world.cpLayerView || !world.pattern || !world.cpView) return null"), "unavailable layer view fallback must keep normal CP hit testing alive");
assert(!html.includes("drawFlatFoldLayerView(ctx, layerView.layout, width, height);\n        return;"), "layer view must not replace the crease pattern");
assert(html.includes("Export") && html.includes("exportJson"), "playground must expose JSON export next to import controls");
assert(html.includes("serializePlaygroundExport"), "playground must serialize round-trip JSON exports");
assert(html.includes("requestExportDocument"), "playground must request the edited worker document on demand");
assert(html.includes("foldSlider"), "playground must include fold slider");
assert(html.includes("themeToggle"), "playground must include theme toggle");
assert(html.includes("startInput"), "playground must include initial-state selector");
assert(html.includes("resetButton"), "playground must include OS-style reset");
assert(html.includes("pinReset"), "playground must include pin reset");
assert(html.includes(">clear</button>"), "pin reset must be labelled as clear");
assert(!html.includes("pinAxesGroup"), "pin axes must be edited from the right-click HUD, not a permanent button row");
assert(html.includes("pinMenu"), "right-click pin axes menu must exist");
assert(html.includes("data-pin-axis=\"0\""), "pin axes menu must expose x constraint toggle");
assert(html.includes("contextmenu"), "pins must support right-click axis editing");
assert(html.includes("Node dynamics"), "multi-selection vertex motion must live in the Node dynamics panel");
// ⑤ overlay-removal contract (トリアージ #1, 2026-07-06): the old MOVE VERTEXES
// overlay must not grow its own axis buttons back. Multi-vertex motion shares the
// Node dynamics axis toggle (`data-nd-axis` / ndAxisX/Y/Z) and step controls.
assert(!html.includes("data-move-axis=\"0\"") && !html.includes("data-move-axis=\"1\"") && !html.includes("data-move-axis=\"2\""), "legacy move overlay must not reintroduce dedicated data-move-axis buttons");
assert(html.includes("data-nd-axis=\"0\"") && html.includes("data-nd-axis=\"1\"") && html.includes("data-nd-axis=\"2\""), "shared axis toggle (move HUD + node drive) must expose x/y/z axes via data-nd-axis");
assert(html.includes("moveStepInput") && html.includes("movePlus") && html.includes("moveMinus") && html.includes("moveRelease"), "Node dynamics panel must expose a numeric millimeter step input, +/- step buttons, and release");
assert(html.includes("edgeMenu"), "edge edit HUD must exist");
assert(html.includes("edgeFlip"), "edge edit HUD must expose M/V flip");
assert(html.includes("edgeAngleInput"), "edge edit HUD must expose target angle input");
assert(html.includes("edgeUndo") && html.includes("edgeRedo"), "edge edit HUD must expose undo/redo");
assert(html.includes("selectedIds"), "playground must maintain a selection set");
assert(html.includes("selectedCanonicalNodes"), "playground must convert selected ids to canonical nodes");
assert(html.includes("selectedElement: selectedElementInfo()"), "playground API must expose the currently selected element");
assert(html.includes("selectedEdge: selectedEdgeInfo()"), "playground API must expose selected edge details for agent communication");
assert(html.includes("selectedElements: selectedElementsInfo()"), "playground API must expose every selected element");
assert(html.includes("selectedEdges: selectedEdgesInfo()"), "playground API must expose multiple selected edges");
assert(html.includes("selectedFaces: selectedFacesInfo()"), "playground API must expose multiple selected faces");
assert(html.includes("selectionIndex: index + 1"), "selected elements must carry a visible communication index");
assert(html.includes("selectedLabel(id)"), "crease pattern selections must draw their communication index");
assert(html.includes("drawSelectionLabel"), "crease pattern must render selected element id labels");
assert(html.includes("normalizeSelectionInput(ids, hasSelectableElement)"), "programmatic selection must accept typed vertex/edge/face requests");
assert(html.includes("playgroundAgentState"), "playground must expose agent-readable selection state in the DOM");
assert(html.includes("dataset.selectedEdges"), "agent-readable DOM state must expose all selected edge ids");
assert(html.includes("dataset.selectedFaces"), "agent-readable DOM state must expose all selected face ids");
assert(html.includes("publishAgentState"), "playground must keep the DOM agent-state bridge updated");
assert(html.includes("isMultiSelectEvent"), "playground must support cmd/ctrl multi-selection");
assert(html.includes("constraintsForAxisMove"), "Node dynamics step controls must produce multiple node constraints");
assert(html.includes("{ type: \"drag\", constraints"), "Node dynamics step controls must send multi-node drag constraints");
assert(html.includes("syncOpenPinMenu"), "open pin HUD must close when its anchor disappears");
assert(html.includes("event.key === \"Escape\""), "pin HUD must close on Escape");
assert(html.includes("pinMenu.contains(event.target)"), "pin HUD must close on outside pointerdown");
assert(html.includes("rebuildPinAxes") && html.includes("updatePinAxes"), "pin glyphs must visualize constrained world axes");
assert(html.includes("offsetX") && html.includes("offsetY"), "crease pattern must be centered in its panel");
assert(html.includes("creasePattern"), "playground must include 2D crease pattern canvas");
assert(html.includes("facetToggle"), "playground must include facet diagonal toggle");
assert(html.includes("cpSplitter"), "3D and crease pattern panels must have a resize splitter");
assert(html.includes("cpCollapse"), "crease pattern panel must be collapsible");
assert(html.includes("origami-playground-cp-width"), "crease pattern width must persist to localStorage");
assert(html.includes("axisGizmo"), "3D viewport must include an xyz axis gizmo");
assert(html.includes("axisRenderer"), "axis gizmo must render in its own scene");
assert(html.includes("Strain max"), "strain view must expose an absolute scale input");
assert(html.includes("strainMaxDeg()"), "strain view must use an absolute degree scale");
assert(html.includes("pointer-events: auto"), "3D and 2D interactive regions must keep pointer events enabled");
assert(html.includes("event.shiftKey"), "playground must use shift-click pin toggles");
assert(html.includes("nearestNodeFromEvent"), "playground must make shift-click pinning reliable");
assert(html.includes("applyAnchorPreview"), "playground must optimistically display user pins");
assert(html.includes("anchorVersion"), "playground must guard against stale anchor states");
assert(html.includes("foldPercentToRestAngleDeg"), "playground must use true flat-fold angle mapping");
assert(html.includes("patternFromParams"), "playground must build crease pattern data from model params");
assert(html.includes("schema: \"origami_design_playground_v1\""), "crease pattern data must align with playground JSON schema");
assert(html.includes("nodes.map((node) => ({ ...node }))"), "playground API must expose schema-like nodes");
assert(html.includes("edges.map((edge) => ({ ...edge }))"), "playground API must expose schema-like edges");
assert(html.includes("faces: (world.pattern.faces || []).map"), "playground API must expose schema-like faces");
assert(html.includes("cpHit"), "2D crease pattern must have hit testing");
assert(html.includes("hitCreasePattern"), "2D crease pattern hit testing must include face containment");
assert(html.includes("weldRecords"), "playground must carry typed weld records into the CP renderer");
assert(html.includes("fabricationBadge"), "playground must expose weld fabrication notes in a readable badge");
assert(html.includes("wedge_join"), "playground must render wedge-join fabrication semantics");
assert(html.includes("weldWedgePoints"), "wedge joins must reconstruct their CP wedge polygon");
assert(html.includes("✂"), "wedge joins must show a cut glyph");
assert(html.includes("境界まで楔ダーツを切除し橙縁同士を接着"), "wedge joins must expose a boundary-dart fabrication note");
assert(html.includes("selectElement"), "2D and 3D views must share selection routing");
assert(html.includes("selectionEdge"), "edge selections must be first-class API selections");
assert(html.includes("selectionFace"), "face selections must be first-class API selections");
assert(html.includes("world.selectionLog.push"), "selection history must be recorded");
assert(html.includes("world.pattern?.edgeIdByCanonical"), "3D creases must map back to common edge ids");
assert(html.includes("world.pattern?.nodeIdByCanonical"), "3D vertices must map back to common vertex ids");
assert(html.includes("world.pattern?.faceIdByIndex"), "3D facets must map back to common face ids");
assert(html.includes("window.playgroundAPI"), "playground API must be public on window");
assert(html.includes("getState()"), "playground API must expose getState");
assert(html.includes("fixedDofs: Array.from(world.state?.fixedDofs || [])"), "browser getState must expose worker fixedDofs");
assert(html.includes("fixedDofCount: Number(world.state?.fixedDofCount"), "browser getState must expose worker fixedDofCount");
assert(html.includes("solverFixedNodes: Array.from(world.state?.solverFixedNodes || [])"), "browser getState must expose actual solver fixed nodes");
assert(html.includes("solverFixedDofCount: Number(world.state?.solverFixedDofCount"), "browser getState must expose actual solver fixed DOF count");
assert(html.includes("STATE_BRIDGE_URL") && html.includes("scheduleStateBridgePost"), "playground must publish dev live-state bridge updates");
assert(html.includes("stateBridge") && html.includes("origami-playground-state-bridge"), "state bridge must be behind an explicit dev flag");
assert(html.includes("getSelectionLog()"), "playground API must expose getSelectionLog");
assert(html.includes("highlight(ids"), "playground API must expose highlight(ids, color)");
assert(html.includes("clearHighlights()"), "playground API must expose clearHighlights");
assert(html.includes("annotate(id, text)"), "playground API must expose annotate(id, text)");
assert(html.includes("applyParams(partial)"), "playground API must expose applyParams(partial)");
assert(html.includes("flipSelectedEdge()"), "playground API must expose M/V flip");
assert(html.includes("setSelectedEdgeTarget(angleDeg)"), "playground API must expose target angle editing");
assert(html.includes("undo()") && html.includes("redo()"), "playground API must expose edit undo/redo");
assert(html.includes("replayReferenceSnapPath()"), "playground API must expose reference snap replay");
assert(html.includes("snapSoundToggle"), "snap effects must expose a sound mute toggle");
assert(html.includes("snapReplay"), "snap demo must expose a reference path replay control");
assert(html.includes("reference_push_path"), "snap replay must also support Kresling height-drive push paths");
assert(html.includes("replayReferencePushPath"), "Kresling push paths must be replayable from the existing replay button");
assert(html.includes("referencePushForNode"), "Kresling push candidate drags must use the push path metadata");
assert(html.includes("push.axisIndex"), "Kresling push candidate drags must preserve push axis metadata");
assert(html.includes("handleSnapEvent"), "main thread must handle worker snap events");
assert(html.includes("playSnapClick"), "snap click must be synthesized without external assets");
assert(html.includes("snap-kink"), "energy readout must expose a kink marker for snaps");
assert(html.includes("computeVertexDiagnostics"), "foldability badges must be computed from crease pattern geometry");
assert(html.includes("cornerCount") && html.includes("kawasakiDeltaDeg") && html.includes("maekawaDelta"), "vertex diagnostics must expose Kawasaki/Maekawa quantities");
assert(html.includes("side: THREE.DoubleSide"), "surface material must render both sides");
assert(html.includes("transparent: false"), "surface material must be opaque");
assert(html.includes("depthTest: false"), "surface and node markers must not lose against the depth buffer");
assert(html.includes("const handleScale = markerCameraDistanceScale() / Math.max(world.scale, 1.0e-6)"), "node handles must stay visible for mm-scale JSON models");
assert(html.includes("marker.frustumCulled = false"), "node handles must not be culled by stale bounds");
assert(html.includes("surfaceMesh.frustumCulled = false"), "flat folded surface must not be culled by stale bounds");
assert(html.includes("state.anchorMode || \"default\""), "status line must not emit undefined anchor mode");
assert(!html.includes("state.anchorMode || \"auto\""), "pin status must not fall back to auto mode text");
assert(html.includes("0x472777") && html.includes("0xf4d34a"), "normal face color map must use viridis-like non-white colors");
// ⑰ (id 4086): the old fixed gray->orange->red strain gradient was replaced by
// colorByOS() — the unified OS HSL colormap (hue sweep, never passes through
// white) shared by axial/residual/energy views.
assert(html.includes("function colorByOS(") && html.includes(".setHSL(hue, 1, 0.5)"), "strain-family color map must use the unified OS HSL colormap (never white at zero strain)");
assert(html.includes("FLAT_Z_SPREAD_EPS") && html.includes("colorByFlatFace"), "flat/planar faces must have a visible color fallback");
assert(html.includes("sheetSpan * 0.01"), "flat face fallback threshold must scale with sheet size");
assert(html.includes("0x8aa0a6"), "flat face fallback albedo must be visible on dark background");
assert(html.includes("surfaceGeometry.setIndex(null)"), "surface mesh must use per-face vertices for flat-fold coloring");
assert(!html.includes("depthInput"), "dead Fold depth template input must be removed");
for (const id of ["rowsInput", "colsInput", "angleInput", "kaInput", "kcInput", "kbInput"]) {
  assert(html.includes(`id="${id}"`), `missing parameter input ${id}`);
}
for (const messageType of ["loadModel", "rebuild", "reset", "drag", "release", "step", "setAnchors", "editEdge", "undoEdit", "redoEdit"]) {
assert(worker.includes(`message.type === \"${messageType}\"`), `worker missing ${messageType} handler`);
}
assert(worker.includes("modelFromCanonical"), "worker must route typed JSON through modelFromCanonical");
assert(worker.includes("defaultAnchorsFromPlaygroundPayload"), "worker must use JSON anchor sets as default pins");
assert(worker.includes("applySuggestedNudge"), "worker must apply flat_singular_rest nudge hints");
assert(worker.includes("driveImportedDevelopableFold"), "worker must route imported developable folds through the clean-fold driver path");
assert(worker.includes("markImportedGpuFoldResult") && worker.includes('driver: "gpu_fold_driver"'), "worker must report gpu_fold_driver diagnostics for clean fold solves");
assert(worker.includes("foldDriveRamp"), "worker must keep foldDriveRamp as the CPU clean-fold fallback");
assert(worker.includes("classifyImportedDevelopableFold") && worker.includes("importedCpuFallbackAllowed"), "worker must keep clean-fold and CPU fallback routing fail-closed for edited/snap/compliant documents");
assert(worker.includes("parametricSheetTargetModel") && worker.includes("sheetIsUnedited()"), "parametric sheet target path must be gated to the unedited sheet");
assert(worker.includes("runtimeRestAngleForHinge") && runtimeRest.includes("representation === \"compliant\""), "progress-scaled clone path must preserve compliant-strip rest angles through the shared runtime rest helper");
assert(html.includes("function currentRuntimeRestParams()") && html.includes("runtimeRestParams: message.runtimeRestParams || currentRuntimeRestParams()"), "OS-held solver seeds must carry live runtime rest params into worker drag/release commits");
assert(html.includes("releaseNodeDrive(iterations = 400)") && html.includes("releaseSelection({ iterations }"), "releaseNodeDrive must delegate through releaseSelection");
assert(worker.includes('driver: "drag_no_constraints"'), "worker drag must answer invalid/empty constraints instead of leaving the UI pending");
assert(html.includes("fastDrag: true") && worker.includes("requestedIterationDrag"), "move-button/API node drags must avoid the long settle floor without weakening snap-path drags");
assert(html.includes("async function settleBeforeAnalyzeMark") && html.includes("await settleBeforeAnalyzeMark(cleanLabel)"), "Mark A/B must force a full release settle before sending positions to /certify");
assert(html.includes("async function waitForAnalyzeIdle") && html.includes("await waitForAnalyzeIdle()"), "Mark A/B must wait for an in-flight release instead of failing immediately on pending=true");
assert(html.includes("ANALYZE_MARK_SETTLE_MIN_ITERATIONS = 500") && html.includes("ANALYZE_MARK_SETTLE_MAX_PASSES = 2") && html.includes("ANALYZE_MARK_SETTLE_TIMEOUT_MS = 90000"), "Mark pre-settle must be deep enough for mm-scale imported models");
assert(html.includes("const releaseIterations = Math.max(ANALYZE_MARK_SETTLE_MIN_ITERATIONS, Number(inputs.iter.value) * 2)"), "canvas pointer drag release must not under-relax below the Mark pre-settle floor");
assert(html.includes("releaseQueuedAfterPending") && html.includes("queuedReleaseStillPending"), "canvas pointerup release queued behind a drag must keep pending=true until the release state lands");
assert(analyzeAb.includes("CERTIFY_MAXITER = 5000") && analyzeAb.includes("maxiter=CERTIFY_MAXITER"), "certify solver must allow enough iterations for mm-scale Mark A/B states");
assert(worker.includes("defaultProgressFromPlaygroundPayload"), "worker must read document default progress");
assert(worker.includes("sheetPayloadFromParams"), "sheet generator must enter through the document payload route");
assert(worker.includes("rebuildDocumentModel"), "worker must share one document-model rebuild route for sheet and JSON inputs");
assert(worker.includes("applyEdgeEdit"), "worker must own document edge edits");
assert(worker.includes("scaleDocumentHingeRest"), "worker edge edits must scale loaded hinge rest directly");
assert(worker.includes("createEditCheckpoint"), "worker edits must checkpoint document and positions together");
assert(worker.includes("startSnapSession"), "worker must snapshot drag sessions for snap detection");
assert(worker.includes("weld_records: cloneJson(payload.weld_records || [])"), "worker compact model payload must preserve weld records for fabrication rendering");
assert(worker.includes("detectSnapEvent"), "worker must own snap detection");
assert(worker.includes("flippedCreases"), "snap events must report flipped creases");
assert(worker.includes("referencePushSessionActive"), "worker must detect Kresling reference-push snap releases");
assert(worker.includes("normalizeDragConstraints"), "worker must normalize single and multi-node drag constraints");
assert(worker.includes("selectedNodes"), "worker must report every actively constrained drag node");
assert(worker.includes("normalizePinAxes(row.axes)"), "worker drag constraints must support axis-specific height drives");
assert(worker.includes("thetaDeg"), "worker live snapshots must expose hinge angle signs");
assert(worker.includes("effectiveAnchors"), "worker must route fixed dofs through user anchor fallback");
assert(worker.includes("fixedDofs: currentFixedDofs()"), "worker must pass axis-specific pin dofs to the solver");
assert(worker.includes("solverFixedNodes") && worker.includes("solverFixedDofCount"), "worker snapshots must expose actual solver free-mask constraints");
assert(worker.includes("maxBarStrain") && worker.includes("barStrains"), "worker snapshots must expose bar strain diagnostics");
assert(worker.includes("maxFacetBendDeg") && worker.includes("verified"), "worker snapshots must expose clean-fold driver gate diagnostics");
assert(worker.includes("defaultAnchors"), "worker must expose default one-pin anchors");
assert(worker.includes("flatFoldLockActive"), "worker must lock fold 100% to the flat-fold initializer");
assert(worker.includes("openFoldLockActive"), "worker must lock fold 0% to the open initializer");
assert(worker.includes('message.type === "exportDocument"'), "worker must provide the current document for JSON export");

assert(Math.abs(foldPercentToRestAngleDeg(1) - 178) < 1.0e-12, "fold 100% must map near 180 deg");
assert(foldPercentToFoldDepth(0) === 0 && Math.abs(foldPercentToFoldDepth(1)) < 1.0e-12, "fold depth must be planar at both slider ends");
assert(nearFlatBlend(1) > 0.99, "near-flat blend must activate at 100%");
assert(flatFoldLockActive(1) && !flatFoldLockActive(0.99), "flat-fold live lock must only engage at the top end");
assert(openFoldLockActive(0) && !openFoldLockActive(0.01), "open live lock must only engage at the bottom end");
const defaultAnchors = effectiveAnchors([{ node: 0, axes: [1, 1, 1] }], null, 16);
assert(defaultAnchors.mode === "default" && defaultAnchors.anchors.length === 1, "sheet default anchors must use exactly one pin");
const noImplicitDefaultAnchors = effectiveAnchors([], null, 16);
assert(noImplicitDefaultAnchors.mode === "default" && noImplicitDefaultAnchors.anchors.length === 0, "empty imported anchors must not synthesize a corner pin");
assert(gpuDriver.includes("fixedDofs.length > 0 ? [] : [0]"), "GPU free-mask must only add node0 when no fixedDofs are present");
assert(gpuDriver.includes("effectiveFixedNodes") && gpuDriver.includes("freeMaskFixedDofCount"), "GPU driver must expose actual free-mask diagnostics");
const m1DefaultAnchors = defaultAnchorsFromPlaygroundPayload(m1Payload, m1Payload.model.node_count);
assert(m1DefaultAnchors.map((anchor) => anchor.node).join(",") === "0,1,2", "M1 imported default anchors must use the spine set");
const m1EffectiveAnchors = effectiveAnchors(m1DefaultAnchors, null, m1Payload.model.node_count);
assert(m1EffectiveAnchors.anchors.length === 3, "imported JSON default anchors must preserve multi-node anchor sets");
const exportedAnchorRows = defaultAnchorsFromPlaygroundPayload({
  anchors: [
    { node: 0, nodes: [0], axes: [1, 1, 1] },
    { node: 4, nodes: [4], axes: [1, 1, 1] },
  ],
}, 9);
assert(exportedAnchorRows.map((anchor) => anchor.node).join(",") === "0,4", "imported exported-anchor rows must preserve every pinned node");
const cleared = effectiveAnchors([{ node: 0, axes: [1, 1, 1] }], [], 16);
assert(cleared.mode === "user" && cleared.anchors.length === 0, "empty user anchors should mean no visible pins");
const userAnchors = effectiveAnchors([{ node: 0, axes: [1, 1, 1] }], [{ node: 5, axes: [0, 0, 1] }], 16);
assert(userAnchors.mode === "user" && userAnchors.anchors[0].node === 5, "user pin state must include added vertices");
assert(pinAxesLabel(userAnchors.anchors[0].axes) === "z", "z-only pin axes must be labelled");

const rest = build(3, 3, { foldDepth: 0.0, restAngleDeg: 0.0 });
assert(integrity(rest.model, rest.model.positions0).max_bar_strain < 1.0e-11, "3x3 rest bar strain must be near zero");
assert(components(rest.model, rest.model.positions0).axial < 1.0e-20, "3x3 rest axial energy must be zero");
assert(hingeDiagnostics(rest.model, rest.model.positions0).length === rest.model.hinges.length, "hinge diagnostics must cover every hinge");

const nearFlat = build(3, 3, { foldDepth: foldPercentToFoldDepth(1), restAngleDeg: foldPercentToRestAngleDeg(1) });
const nearFlatPositions = flatFoldPositions(nearFlat.fold, nearFlat.model, 1);
const nearFlatZ = [];
for (let i = 2; i < nearFlatPositions.length; i += 3) nearFlatZ.push(nearFlatPositions[i]);
assert(Math.max(...nearFlatZ) - Math.min(...nearFlatZ) < 1.0e-9, "flat-fold initializer must be visually planar");

const constrained = runConstrainedRelaxation();
const ms3x3 = benchmark(3, 3, 8, 5);
const ms7x7 = benchmark(7, 7, 1, 2);
assert(ms3x3 < 150, `3x3 worker-sized solve too slow: ${ms3x3.toFixed(1)} ms`);
assert(ms7x7 < 1000, `7x7 worker-sized solve too slow: ${ms7x7.toFixed(1)} ms`);

console.log(JSON.stringify({
  constrained_energy: constrained.constrained.energy,
  release_energy: constrained.release.energy,
  perf_ms_per_tick: {
    miura_3x3_8_iter: ms3x3,
    miura_7x7_1_iter: ms7x7,
  },
  guide_path_bbox: guidePathBBox,
}, null, 2));
