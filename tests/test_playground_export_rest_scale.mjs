import assert from "node:assert/strict";
import { serializePlaygroundExport } from "../webdemo/playground_export.js";
import { modelFromCanonical } from "../webdemo/solver.js";

const payload = {
  schema: "origami_design_playground_v1",
  schema_version: 1,
  name: "rest-scale-fixture",
  provenance: {},
  nodes: Array.from({ length: 5 }, (_, index) => ({ id: `v${index}`, canonical_index: index })),
  edges: [],
};

const exported = serializePlaygroundExport(payload, {
  params: { restAngleScale: 0.4 },
  anchors: [
    { node: 4, axes: [1, 1, 1] },
    { node: 0, axes: [1, 0, 1] },
  ],
  anchorMode: "user",
  defaultAnchors: [{ node: 0, axes: [1, 1, 1] }],
  userAnchors: [
    { node: 4, axes: [1, 1, 1] },
    { node: 0, axes: [1, 0, 1] },
  ],
  positions: [0, 0, 0],
  hinges: [],
  energy: 12.5,
  maxFaceStrain: 0.2,
}, { exportedAt: "2026-07-06T00:00:00.000Z" });

assert.equal(exported.fold_progress, 0.4);
assert.equal(exported.rest_angle_scale, 0.4);
assert.equal(exported.current_state.fold_progress, 0.4);
assert.equal(exported.current_state.rest_angle_scale, 0.4);
assert.equal(exported.current_state.anchorMode, "user");
assert.equal(payload.rest_angle_scale, undefined, "serializePlaygroundExport must clone instead of mutating input");
assert.deepEqual(exported.anchors, [
  { id: "anchor_0", label: "pin node 0", node: 0, nodes: [0], axes: [1, 0, 1] },
  { id: "anchor_4", label: "pin node 4", node: 4, nodes: [4], axes: [1, 1, 1] },
]);
assert.deepEqual(exported.current_state.anchors, exported.anchors);
assert.deepEqual(exported.current_state.positions, exported.current_state.relaxed_3d);
assert.equal(payload.anchors, undefined, "serializePlaygroundExport must not mutate input anchors");

const foldProgressWins = serializePlaygroundExport(payload, {
  params: { foldProgress: 0.35, restAngleScale: 0.9 },
  anchors: [{ node: 0, axes: [1, 1, 1] }],
  positions: [0, 0, 0],
  hinges: [],
});
assert.equal(foldProgressWins.rest_angle_scale, 0.35);
assert.deepEqual(foldProgressWins.anchors, [{ id: "anchor_0", label: "pin node 0", node: 0, nodes: [0], axes: [1, 1, 1] }]);

const restPayload = {
  ...payload,
  stiffness: {
    axial: 20,
    crease: 0.7,
    facet: 0.7,
    fold_angle_scale: 1,
    hinge_rest: "fold_angle",
  },
  model: {
    node_count: 5,
    positions0: [],
    bars: [
      { nodes: [0, 1], length0: 1, stiffness: 2 },
    ],
    metadata: {
      axial_stiffness: 20,
      crease_stiffness: 0.7,
      facet_stiffness: 0.7,
    },
    hinges: [
      { edge: [0, 1], face_a: [0, 1, 2], face_b: [0, 1, 3], kind: "crease", rest_angle: Math.PI, stiffness: 7 },
      { edge: [1, 2], face_a: [1, 2, 3], face_b: [1, 2, 4], kind: "crease", rest_angle: -Math.PI / 2, stiffness: 7 },
      { edge: [2, 3], face_a: [2, 3, 4], face_b: [2, 3, 0], kind: "facet_bend", rest_angle: Math.PI, stiffness: 0.7 },
    ],
  },
};
const restBaked = serializePlaygroundExport(restPayload, {
  params: {
    foldProgress: 0.25,
    axialStiffness: 1000,
    creaseStiffness: 0.9,
    facetStiffness: 0.3,
    foldAngleScale: 0.8,
  },
  positions: [0, 0, 0],
  hinges: [],
});
assert.equal(restBaked.model.hinges[0].rest_angle, Math.PI * 0.25);
assert.equal(restBaked.model.hinges[1].rest_angle, -Math.PI / 2 * 0.25);
assert.equal(restBaked.model.hinges[2].rest_angle, 0);
assert.equal(restBaked.model.hinges[0].design_rest_angle, Math.PI);
assert.equal(restBaked.model.hinges[1].design_rest_angle, -Math.PI / 2);
assert.equal(restBaked.model.hinges[2].design_rest_angle, Math.PI);
assert.equal(restBaked.stiffness.axial, 1000);
assert.equal(restBaked.stiffness.crease, 0.9);
assert.equal(restBaked.stiffness.facet, 0.3);
assert.equal(restBaked.stiffness.fold_angle_scale, 0.8);
assert.equal(restBaked.current_state.stiffness.axial, 1000);
assert.equal(restBaked.current_state.stiffness.crease, 0.9);
assert.equal(restBaked.current_state.stiffness.facet, 0.3);
assert.equal(restBaked.current_state.stiffness.fold_angle_scale, 0.8);
assert.equal(restBaked.current_state.stiffness.source, "file");
assert.equal(restBaked.current_state.stiffness.mismatch, false);
assert.equal(restBaked.model.metadata.axial_stiffness, 1000);
assert.equal(restBaked.model.metadata.crease_stiffness, 0.9);
assert.equal(restBaked.model.metadata.facet_stiffness, 0.3);
assert.equal(restBaked.model.bars[0].stiffness, 100);
assert.ok(Math.abs(restBaked.model.hinges[0].stiffness - 9) < 1.0e-12);
assert.ok(Math.abs(restBaked.model.hinges[1].stiffness - 9) < 1.0e-12);
assert.ok(Math.abs(restBaked.model.hinges[2].stiffness - 0.3) < 1.0e-12);
assert.equal(restBaked.model.metadata.runtime_rest, "target_fold_angle_x_foldProgress");
assert.equal(restBaked.current_state.runtime_rest.source, "target_fold_angle_x_foldProgress");
assert.equal(restPayload.model.hinges[0].rest_angle, Math.PI, "serializePlaygroundExport must not mutate source model rest");
assert.equal(restPayload.stiffness.axial, 20, "serializePlaygroundExport must not mutate source stiffness");
assert.equal(restPayload.model.hinges[0].stiffness, 7, "serializePlaygroundExport must not mutate source hinge stiffness");

const reloadedModel = modelFromCanonical(restBaked.model);
assert.equal(reloadedModel.hinges[0].restAngle, Math.PI, "loader must recover the full design rest, not the materialized runtime rest");
assert.equal(reloadedModel.hinges[1].restAngle, -Math.PI / 2);
const restBakedAgain = serializePlaygroundExport(restBaked, {
  params: {
    foldProgress: 0.25,
    axialStiffness: 1000,
    creaseStiffness: 0.9,
    facetStiffness: 0.3,
    foldAngleScale: 0.8,
  },
  positions: [0, 0, 0],
  hinges: [],
});
assert.deepEqual(
  restBakedAgain.model.hinges.map(({ rest_angle, design_rest_angle }) => ({ rest_angle, design_rest_angle })),
  restBaked.model.hinges.map(({ rest_angle, design_rest_angle }) => ({ rest_angle, design_rest_angle })),
  "runtime rest export must be idempotent across an exported payload reload",
);

// The materialized JSON itself is a fixed point, not merely a selected list of
// known fields. This catches future materializers that accidentally scale bars,
// hinges, current_state, or a newly-added field a second time on reload.
const fixedPointState = {
  params: {
    foldProgress: 0.25,
    axialStiffness: 1000,
    creaseStiffness: 0.9,
    facetStiffness: 0.3,
    foldAngleScale: 0.8,
  },
  positions: [0, 0, 0],
  hinges: [],
};
const fixedPointOptions = { exportedAt: "2026-07-13T00:00:00.000Z", exportedFrom: "fixed-point" };
const fixedPointA = serializePlaygroundExport(restPayload, fixedPointState, fixedPointOptions);
const fixedPointB = serializePlaygroundExport(fixedPointA, fixedPointState, fixedPointOptions);
assert.deepEqual(fixedPointB, fixedPointA, "export -> load -> export must be a whole-document fixed point");

console.log("test_playground_export_rest_scale.mjs: ok");
