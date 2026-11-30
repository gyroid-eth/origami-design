import assert from "node:assert/strict";
import fs from "node:fs";
import { modelFromFold, signedDihedral } from "../webdemo/solver.js";
import { defaultDocument } from "../webdemo/store/op_schema.mjs";
import {
  AreaWeldError,
  applyAreaWeld,
  listAreaWeldFaces,
  listAreaWelds,
  previewAreaWeld,
} from "../webdemo/area_weld.mjs";

const fixturePath = new URL("./fixtures/area_weld/area_weld_25pct.json", import.meta.url);

function fixture() {
  return defaultDocument("doc_area_runtime", JSON.parse(fs.readFileSync(fixturePath, "utf8")));
}

function runtime(document) {
  const state = document.current_state;
  return {
    materialPositions: structuredClone(state.positions),
    foldProgress: state.fold_progress,
    restAngleScale: state.rest_angle_scale,
    anchors: structuredClone(state.anchors),
    defaultAnchors: structuredClone(state.defaultAnchors),
    userAnchors: structuredClone(state.userAnchors),
    anchorMode: state.anchorMode,
  };
}

function remove(document, bondId) {
  return applyAreaWeld(document, { action: "remove", bondId, runtime: runtime(document) });
}

function add(document, bondId) {
  return applyAreaWeld(document, { action: "add", bondId, runtime: runtime(document) });
}

function pinnedNodes(rows) {
  return new Set((rows || []).flatMap((row) => row?.nodes || (Number.isInteger(row?.node) ? [row.node] : [])));
}

const initial = fixture();
const initialBefore = structuredClone(initial);
const faces = listAreaWeldFaces(initial);
assert.equal(faces.length, 74, "face listing must use original polygons, not solver triangles");
assert.deepEqual(faces.find((face) => face.faceId === "f_29").sourceNodeIds, ["v_2", "v_3", "v_9", "v_8"]);
assert.equal(faces.find((face) => face.faceId === "f_29").side, "upper");
assert.equal(faces.find((face) => face.faceId === "f_66").side, "lower");
assert.equal(listAreaWelds(initial).length, 4);
assert.equal(previewAreaWeld(initial, { bondId: "bond_N", faceA: "f_29", faceB: "f_66" }).canApply, false,
  "preview never auto-welds an already semantic area bond");

const splitN = remove(initial, "bond_N");
assert.deepEqual(initial, initialBefore, "pure area-weld transformation must not mutate its source document");
assert.equal(splitN.document.model.node_count, 76, "removing one four-corner weld must split exactly four canonical nodes");
assert.equal(splitN.document.model.weld_pairs.length, 12);
assert.deepEqual(splitN.document.current_state.positions, initial.current_state.positions,
  "unweld must retain exact original-material current XYZ rows, never average canonical rows");
assert.deepEqual(splitN.document.x_flat_development, initial.x_flat_development, "unweld must retain raw CP development coordinates");
assert.deepEqual(splitN.document.model.original_positions, initial.model.original_positions, "unweld must retain material rest geometry");
assert.equal("nodeCount" in splitN.document.model, false, "persisted model must stay in playground snake_case JSON form");
assert.equal("originalToCanonical" in splitN.document.model, false, "persisted model must not leak solver aliases");
assert.ok(Array.isArray(splitN.document.model.positions0[0]) && splitN.document.model.positions0[0].length === 3);
assert.ok(Number.isFinite(splitN.document.model.hinges[0].design_rest_angle), "serialized hinges retain design rest angles");
assert.equal(pinnedNodes(splitN.document.current_state.anchors).size, 20,
  "every pinned original incidence must remain pinned after a four-pair split");
assert.deepEqual(splitN.document.current_state.relaxed_3d, initial.current_state.positions,
  "relaxed_3d remains an exact original-material current snapshot after topology edit");
assert.equal("x_folded_embedding" in splitN.document, false, "stale canonical folded embeddings must not survive a remap");

// Independently rebuild the expected N-unweld model from raw original material
// data.  This guards against carrying old current_state.hinges canonical IDs
// across the 72→76 mapping rather than regenerating their runtime schedule.
const raw = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
const originalIndex = new Map(raw.nodes.map((node) => [node.id, node.original_index]));
const removedNPairs = new Set(raw.weld_records.find((record) => record.id === "bond_N").vertex_pairs
  .map(([left, right]) => [originalIndex.get(left), originalIndex.get(right)].sort((a, b) => a - b).join(",")));
const independentlyCompiled = modelFromFold({
  vertices_coords: raw.model.original_positions,
  edges_vertices: raw.edges.map((edge) => edge.vertices.map((id) => originalIndex.get(id))),
  edges_assignment: raw.edges.map((edge) => edge.assignment),
  edges_foldAngle: raw.edges.map((edge) => edge.target_fold_angle_deg),
  faces_vertices: raw.faces_vertices,
  x_origami_design_weld_pairs: raw.model.weld_pairs.filter(([left, right]) => !removedNPairs.has([left, right].sort((a, b) => a - b).join(","))),
}, {
  axialStiffness: raw.stiffness.axial,
  creaseStiffness: raw.stiffness.crease,
  facetStiffness: raw.stiffness.facet,
  foldAngleScale: raw.current_state.rest_angle_scale,
});
const independentRows = Array(independentlyCompiled.nodeCount);
for (let original = 0; original < independentlyCompiled.originalToCanonical.length; original += 1) {
  const canonical = independentlyCompiled.originalToCanonical[original];
  independentRows[canonical] ||= raw.current_state.positions[original];
}
const independentFlat = new Float64Array(independentRows.flat());
const independentSchedule = independentlyCompiled.hinges.filter((hinge) => hinge.kind === "crease").map((hinge) => {
  const edge = hinge.edge.slice().sort((a, b) => a - b).join(",");
  return {
    canonical_edge: edge,
    source: hinge.source,
    rest_angle_deg: hinge.restAngle * 180 / Math.PI,
    current_dihedral_deg: signedDihedral(independentFlat, hinge.faceA, hinge.faceB, hinge.edge) * 180 / Math.PI,
  };
});
assert.equal(splitN.document.current_state.hinges.length, independentSchedule.length);
for (const expected of independentSchedule) {
  const actual = splitN.document.current_state.hinges.find((row) => row.canonical_edge === expected.canonical_edge && row.source === expected.source);
  assert.ok(actual, `fresh schedule must contain ${expected.source} on remapped canonical edge ${expected.canonical_edge}`);
  assert.ok(Math.abs(actual.rest_angle_deg - expected.rest_angle_deg) < 1e-12);
  assert.ok(Math.abs(actual.current_dihedral_deg - expected.current_dihedral_deg) < 1e-12);
}
const previewN = previewAreaWeld(splitN.document, { bondId: "bond_N", faceA: "f_29", faceB: "f_66" });
assert.equal(previewN.canApply, true);
assert.deepEqual(previewN.record.vertexPairs, initial.weld_records.find((record) => record.id === "bond_N").vertex_pairs);

const rejoinedN = add(splitN.document, "bond_N");
assert.deepEqual(rejoinedN.document.model.original_to_canonical, initial.model.original_to_canonical,
  "remove/re-add must reproduce the original canonical map exactly");
assert.deepEqual(rejoinedN.document.model.weld_pairs, initial.model.weld_pairs);
assert.deepEqual(rejoinedN.document.current_state.positions, initial.current_state.positions);
assert.equal(pinnedNodes(rejoinedN.document.current_state.anchors).size, 16,
  "re-joining must deduplicate identical restored canonical pin constraints");

const liveEdited = splitN.document;
liveEdited.stiffness = { ...liveEdited.stiffness, axial: 4321 };
const liveEdge = liveEdited.edges.find((edge) => edge.id === "e_11");
liveEdge.target_fold_angle_deg = -31;
const afterLiveEdit = remove(liveEdited, "bond_W").document;
assert.equal(afterLiveEdit.stiffness.axial, 4321, "cached source must reconcile live authored stiffness edits");
assert.equal(afterLiveEdit.model.metadata.axial_stiffness, 4321, "recompiled model must consume live authored stiffness edits");
assert.equal(afterLiveEdit.edges.find((edge) => edge.id === "e_11").target_fold_angle_deg, -31,
  "cached source must reconcile live authored fold-angle edits by stable edge ID");

const withLegacyRecord = fixture();
withLegacyRecord.weld_records.push({ id: "legacy_material_note", type: "legacy_note", keep: true });
const preservedLegacy = remove(withLegacyRecord, "bond_N").document;
assert.deepEqual(preservedLegacy.weld_records.find((record) => record.id === "legacy_material_note"),
  { id: "legacy_material_note", type: "legacy_note", keep: true },
  "topology transformation must retain non-area weld records");

let allSplit = { document: fixture() };
for (const bondId of ["bond_N", "bond_W", "bond_E", "bond_S"]) allSplit = remove(allSplit.document, bondId);
assert.equal(allSplit.document.model.node_count, 88, "four removes must recover all original material nodes");
assert.equal(allSplit.document.model.weld_pairs.length, 0);
assert.equal(pinnedNodes(allSplit.document.current_state.anchors).size, 32,
  "all original material incidences of the original pins survive a full unweld");
for (const bondId of ["bond_N", "bond_W", "bond_E", "bond_S"]) allSplit = add(allSplit.document, bondId);
assert.deepEqual(allSplit.document.model.original_to_canonical, initial.model.original_to_canonical,
  "four-bond remove/re-add must restore exact topology identity");
assert.deepEqual(allSplit.document.current_state.positions, initial.current_state.positions);
assert.equal(allSplit.document.fold_progress, initial.fold_progress, "live fold progress must survive topology changes");
assert.equal(allSplit.document.current_state.anchorMode, initial.current_state.anchorMode, "anchor mode must survive topology changes");

const sharedInput = fixture();
const sharedRecord = structuredClone(sharedInput.weld_records.find((record) => record.id === "bond_N"));
sharedRecord.id = "bond_N_shared";
sharedInput.weld_records.push(sharedRecord);
const sharedRemoved = remove(sharedInput, "bond_N");
assert.equal(sharedRemoved.document.model.node_count, 72,
  "removing one semantic record must retain a material pair still required by another active bond");
assert.equal(sharedRemoved.document.model.weld_pairs.length, 16);
assert.ok(listAreaWelds(sharedRemoved.document).some((record) => record.bondId === "bond_N_shared"));

const gapRows = runtime(splitN.document);
gapRows.materialPositions[46][0] += 1;
const splitBeforeGap = structuredClone(splitN.document);
assert.throws(
  () => applyAreaWeld(splitN.document, { action: "add", bondId: "bond_N", runtime: gapRows }),
  (error) => error instanceof AreaWeldError && error.code === "current_position_gap",
  "a live gap must reject add instead of silently averaging material coordinates",
);
assert.deepEqual(splitN.document, splitBeforeGap, "failed add must leave the document untouched");
assert.throws(
  () => applyAreaWeld(initial, {
    action: "add",
    bond: { id: "bad_same_face", faceA: "f_29", faceB: "f_29" },
    runtime: runtime(initial),
  }),
  (error) => error instanceof AreaWeldError && error.code === "same_face",
  "malformed face selection must fail before mutation",
);

console.log("test_area_weld_runtime.mjs: ok");
