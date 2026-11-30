import assert from "node:assert/strict";
import { defaultDocument, hashJson } from "../webdemo/store/op_schema.mjs";
import { reduceCommand } from "../webdemo/store/reducers/index.mjs";
import {
  TopologyWeldError,
  applyTopologyWeld,
} from "../webdemo/store/reducers/topology_weld.mjs";

function fixture() {
  const document = defaultDocument("doc_weld", {
    schema: "origami_design_playground_v1",
    schema_version: 1,
    name: "pure_weld_fixture",
    unknown_future_root: { preserved: true },
    metadata: { owner: "test" },
    nodes: [
      { id: "v0", original_index: 0, canonical_index: 0, dev: [0, 0], rest3d: [0, 0, 0] },
      { id: "v1", original_index: 1, canonical_index: 1, dev: [1, 0], rest3d: [1, 0, 0] },
      { id: "v2", original_index: 2, canonical_index: 2, dev: [1, 1], rest3d: [1, 1, 0] },
      { id: "v3", original_index: 3, canonical_index: 3, dev: [0, 1], rest3d: [0, 1, 0] },
    ],
    edges: [
      { id: "e0", vertices: ["v0", "v1"], canonical: [0, 1], assignment: "B", future: { keep: 1 } },
      { id: "e1", vertices: ["v1", "v2"], canonical: [1, 2], assignment: "M" },
      { id: "e2", vertices: ["v2", "v3"], canonical: [2, 3], assignment: "B" },
      { id: "e3", vertices: ["v3", "v0"], canonical: [0, 3], assignment: "V" },
    ],
    anchors: [{ node: 3, axes: [1, 1, 1] }],
    current_state: {
      anchorMode: "user",
      userAnchors: [{ node: 2, axes: [0, 0, 1] }],
    },
    weld_records: [{ id: "template_hint", type: "seam", vertex_pairs: [] }],
    interaction_hints: { future_hint: { preserved: true } },
  });
  const directedPairs = [["v0", "v3"]];
  const options = {
    weldId: "weld_fixture_1",
    compiledModel: {
      node_count: 3,
      positions0: [[0, 0.5, 0], [1, 0, 0], [1, 1, 0]],
      original_positions: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
      original_to_canonical: [0, 1, 2, 0],
      bars: [{ i: 0, j: 1, length0: 1, stiffness: 1, source: "fold_edge:0" }],
      hinges: [],
      triangles: [[0, 1, 2]],
      weld_pairs: [[0, 3]],
      preweld_gaps: [1],
      metadata: { source: "test" },
    },
    closedPositions: [[0, 0, 0], [1, 0, 0], [1, 1, 0]],
    foldDocument: {
      vertices_coords: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
      edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 0]],
      edges_assignment: ["B", "M", "B", "V"],
      edges_foldAngle: [0, -90, 0, 90],
      faces_vertices: [[0, 1, 2, 3]],
      x_origami_design_vertex_ids: ["v0", "v1", "v2", "v3"],
      x_origami_design_edge_ids: ["e0", "e1", "e2", "e3"],
    },
    foldWeldProgress: 0.8,
    hingeResiduals: [],
    seamEdges: [["e0", "e2"]],
    seamTargetInheritance: { seamTargets: [], unresolvedSeamEdges: [] },
    stiffness: { axial: 1, crease: 1, facet: 1 },
    totalEnergy: 0.01,
    diagnostics: { maxBarStrain: 0, converged: true },
  };
  options.sourceIdentity = {
    docId: document.docId,
    machineEpoch: "epoch_weld",
    documentHash: hashJson(document),
    modeGeneration: 0,
  };
  return { document, directedPairs, options };
}

const firstInput = fixture();
const before = structuredClone(firstInput.document);
const first = applyTopologyWeld(firstInput.document, firstInput.directedPairs, firstInput.options);
const second = applyTopologyWeld(firstInput.document, firstInput.directedPairs, firstInput.options);

assert.deepEqual(first, second, "pure weld reduction must be deterministic");
assert.deepEqual(firstInput.document, before, "pure weld reduction must not mutate the current head");
assert.equal(first.document.unknown_future_root.preserved, true, "stored unknown root data must survive");
assert.equal(first.document.interaction_hints.future_hint.preserved, true, "stored unknown nested data must survive");
assert.equal(first.document.topology.canonical_nodes, 3);
assert.equal(first.document.topology.original_nodes, 4);
assert.equal(first.document.topology.weld_pair_count, 1);
assert.deepEqual(first.document.topology.weldPairsById["weld_fixture_1.pair.0"], {
  vertexAId: "v0",
  vertexBId: "v3",
  directed: true,
  appliedWeldId: "weld_fixture_1",
});
assert.deepEqual(first.document.model.original_to_canonical, [0, 1, 2, 0]);
assert.equal(first.document.nodes[3].canonical_index, 0);
assert.deepEqual(first.document.edges[2].canonical, [0, 2]);
assert.equal(first.document.edges[0].future.keep, 1);
assert.deepEqual(first.document.anchors, [{ node: 0, axes: [1, 1, 1] }], "default anchors must map through the weld instead of disappearing");
assert.equal(first.document.current_state.anchorMode, "user");
assert.deepEqual(first.document.current_state.userAnchors, [{ node: 2, axes: [0, 0, 1] }], "user anchors must survive in the new canonical numbering");
assert.equal(first.document.current_state.positions, undefined, "the reducer must not replace the payload-authored folded shape with solver output");
assert.equal(first.document.weld_records.length, 1, "one weld operation materializes as one record, regardless of pair count or imported hints");
assert.equal(first.document.weld_records[0].id, "weld_fixture_1");
assert.deepEqual(first.document.weld_records.at(-1).vertex_pairs, [["v0", "v3"]]);
assert.equal(first.document.interaction_hints.welded_closed, true);
assert.equal(first.primitives.canonicalNodeCount, 3);
assert.equal(first.diagnostics.maxBarStrain, 0);
assert.equal(first.diagnostics.computedMaxBarStrain, 0);

const reduced = await reduceCommand(
  "org.origami.topology.weld.apply",
  { directedPairs: firstInput.directedPairs, options: firstInput.options },
  firstInput.document,
  {},
);
assert.equal(reduced.effect, "document");
assert.deepEqual(reduced.document, first.document, "store reducer must use the same pure weld module");
assert.deepEqual(reduced.result.primitives, first.primitives);
await assert.rejects(
  reduceCommand(
    "org.origami.topology.weld.apply",
    {
      directedPairs: firstInput.directedPairs,
      options: {
        ...firstInput.options,
        sourceIdentity: { ...firstInput.options.sourceIdentity, documentHash: `sha256:${"0".repeat(64)}` },
      },
    },
    firstInput.document,
    {},
  ),
  (error) => error.code === "stale_weld_proposal" && error.status === 409,
  "a proposal stamped for another committed head must not apply",
);

assert.throws(
  () => applyTopologyWeld(firstInput.document, firstInput.directedPairs, { ...firstInput.options, weldedPayload: {} }),
  (error) => error instanceof TopologyWeldError && error.code === "completed_payload_forbidden",
  "a completed worker payload must never become reducer authority",
);
assert.throws(
  () => applyTopologyWeld(firstInput.document, firstInput.directedPairs, { ...firstInput.options, typo: true }),
  (error) => error.code === "unknown_weld_option",
);
assert.throws(
  () => applyTopologyWeld(firstInput.document, firstInput.directedPairs, {
    ...firstInput.options,
    compiledModel: { ...firstInput.options.compiledModel, weld_pairs: [[1, 2]] },
  }),
  (error) => error.code === "weld_pair_mismatch",
  "worker primitives cannot silently target a different topology than the stable pairs",
);
assert.throws(
  () => applyTopologyWeld(firstInput.document, firstInput.directedPairs, {
    ...firstInput.options,
    closedPositions: [[0, 0, 0], [2, 0, 0], [1, 1, 0]],
    diagnostics: { ...firstInput.options.diagnostics, maxBarStrain: 1 },
  }),
  (error) => error.code === "weld_bar_strain_exceeded",
  "reducer must independently reject a materially stretched weld even when the worker claim agrees",
);
assert.throws(
  () => applyTopologyWeld(firstInput.document, firstInput.directedPairs, {
    ...firstInput.options,
    diagnostics: { ...firstInput.options.diagnostics, maxBarStrain: 0.01 },
  }),
  (error) => error.code === "weld_diagnostic_mismatch",
  "worker and reducer structural diagnostics must agree",
);

console.log("test_topology_weld_reducer.mjs: ok");
