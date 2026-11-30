import assert from "node:assert/strict";

import { integrity, modelFromFold } from "./solver.js";


function twoSheetJunctionFold({ welded = true } = {}) {
  const fold = {
    file_spec: 1.2,
    vertices_coords: [
      [0, 0, 0], [10, 0, 0], [0, 10, 0], [0, -10, 0],
      [0, 0, 10], [0, 0, -10], [0, 0, 0], [10, 0, 0],
    ],
    faces_vertices: [[0, 1, 2], [1, 0, 3], [6, 7, 4], [7, 6, 5]],
  };
  const keys = new Set();
  for (const face of fold.faces_vertices) {
    for (let i = 0; i < face.length; i += 1) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      keys.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
  }
  const edges = Array.from(keys, (key) => key.split(",").map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  fold.edges_vertices = edges;
  fold.edges_assignment = edges.map(([a, b]) => (
    a === 0 && b === 1 ? "M" : a === 6 && b === 7 ? "V" : "B"
  ));
  fold.edges_foldAngle = edges.map(([a, b]) => (
    a === 0 && b === 1 ? -60 : a === 6 && b === 7 ? 75 : 0
  ));
  if (welded) fold.x_origami_design_weld_pairs = [[0, 6], [1, 7]];
  return fold;
}

function creaseVirtualCollisionFold() {
  const fold = {
    file_spec: 1.2,
    vertices_coords: [
      [0, 0, 0], [10, 0, 0], [0, 10, 0], [0, -10, 0],
      [20, 20, 20], [20, -20, -20], [0, 0, 0], [5, 0, 5],
      [10, 0, 0], [5, 0, -5],
    ],
    faces_vertices: [[0, 1, 2], [1, 0, 3], [6, 7, 8, 9]],
    x_origami_design_weld_pairs: [[0, 6], [1, 8]],
  };
  const keys = new Set();
  for (const face of fold.faces_vertices) {
    for (let i = 0; i < face.length; i += 1) {
      const a = face[i]; const b = face[(i + 1) % face.length];
      keys.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
  }
  fold.edges_vertices = Array.from(keys, (key) => key.split(",").map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  fold.edges_assignment = fold.edges_vertices.map(([a, b]) => a === 0 && b === 1 ? "M" : "B");
  fold.edges_foldAngle = fold.edges_vertices.map(([a, b]) => a === 0 && b === 1 ? -45 : 0);
  return fold;
}

function unsupportedOriginalNonmanifoldFold() {
  const fold = {
    file_spec: 1.2,
    vertices_coords: [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, -10, 0], [0, 0, 10]],
    faces_vertices: [[0, 1, 2], [1, 0, 3], [0, 1, 4]],
  };
  const keys = new Set();
  for (const face of fold.faces_vertices) {
    for (let i = 0; i < face.length; i += 1) {
      const a = face[i]; const b = face[(i + 1) % face.length];
      keys.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
  }
  fold.edges_vertices = Array.from(keys, (key) => key.split(",").map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  fold.edges_assignment = fold.edges_vertices.map(([a, b]) => a === 0 && b === 1 ? "M" : "B");
  fold.edges_foldAngle = fold.edges_vertices.map(([a, b]) => a === 0 && b === 1 ? -30 : 0);
  return fold;
}


const open = modelFromFold(twoSheetJunctionFold({ welded: false }));
assert.equal(open.hinges.length, 2, "positive control: the two separate sheet hinges exist before weld");

const welded = modelFromFold(twoSheetJunctionFold());
assert.equal(welded.triangles.length, 4, "all four material faces survive welding");
assert.equal(welded.hinges.length, 2, "the two authored hinges survive the four-face junction");
assert.deepEqual(welded.hinges.map((hinge) => hinge.edge), [[0, 1], [0, 1]]);
assert.deepEqual(integrity(welded).supported_nonmanifold_edges, [
  { edge: [0, 1], face_count: 4, hinge_count: 2 },
]);
assert.equal(integrity(welded).pass, true);

const byAssignment = Object.fromEntries(welded.hinges.map((hinge) => [hinge.assignment, hinge]));
assert.deepEqual([byAssignment.M.faceA, byAssignment.M.faceB], [[0, 1, 2], [1, 0, 3]]);
assert.deepEqual([byAssignment.V.faceA, byAssignment.V.faceB], [[0, 1, 4], [1, 0, 5]]);
assert.notEqual(byAssignment.M.source, byAssignment.V.source);
assert(Math.abs(byAssignment.M.restAngle * 180 / Math.PI + 60) < 1e-12);
assert(Math.abs(byAssignment.V.restAngle * 180 / Math.PI - 75) < 1e-12);

const duplicatePairing = integrity({ ...welded, hinges: [byAssignment.M, byAssignment.M] });
assert.equal(duplicatePairing.pass, false, "duplicate pair must not pass from hinge count alone");
assert.deepEqual(duplicatePairing.supported_nonmanifold_edges, []);
assert.deepEqual(duplicatePairing.overused_edges, [
  { edge: [0, 1], face_count: 4, hinge_count: 2 },
]);

const collision = modelFromFold(creaseVirtualCollisionFold());
assert.equal(integrity(collision).pass, true);
const collisionCreases = collision.hinges.filter((hinge) => hinge.source.startsWith("fold_edge:"));
const collisionFacets = collision.hinges.filter((hinge) => hinge.source === "virtual_panel_diagonal");
assert.equal(collisionCreases.length, 1);
assert.equal(collisionFacets.length, 1);
assert.equal(collisionCreases[0].kind, "crease");
assert.equal(collisionCreases[0].assignment, "M");
assert.equal(collisionFacets[0].kind, "facet_bend");
assert.equal(collisionFacets[0].assignment, "F");
assert.deepEqual(collisionCreases[0].edge, collisionFacets[0].edge);

const unsupported = modelFromFold(unsupportedOriginalNonmanifoldFold());
assert.deepEqual(unsupported.hinges, []);
assert.equal(integrity(unsupported).pass, false);
assert.deepEqual(integrity(unsupported).overused_edges, [
  { edge: [0, 1], face_count: 3, hinge_count: 0 },
]);

console.log("nonmanifold authored hinge pairing: ALL GREEN");
