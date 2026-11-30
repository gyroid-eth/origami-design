import { readFile } from "node:fs/promises";
import { makeMiuraSheet } from "./sheetgen.js";
import { computeFlatFoldLayout } from "./flatfold_layers.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertClose(actual, expected, tolerance, message) {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function playgroundDocFromFold(fold) {
  const vertexIds = fold.x_origami_design_vertex_ids || fold.vertices_coords.map((_, index) => `v_${index}`);
  const edgeIds = fold.x_origami_design_edge_ids || fold.edges_vertices.map((_, index) => `e_${String(index).padStart(3, "0")}`);
  return {
    schema: "origami_design_playground_v1",
    schema_version: 1,
    name: "miura_3x3_js_anchor",
    units: { length: "mm" },
    nodes: fold.vertices_coords.map((coord, index) => ({
      id: vertexIds[index],
      original_index: index,
      canonical_index: index,
      dev: [coord[0], coord[1]],
      rest3d: coord.slice(),
    })),
    edges: fold.edges_vertices.map((pair, index) => {
      const assignment = fold.edges_assignment[index] || "U";
      return {
        id: edgeIds[index],
        vertices: pair.map((vertex) => vertexIds[vertex]),
        canonical: pair.map(Number).sort((a, b) => a - b),
        assignment,
        role: assignment === "B" ? "boundary" : assignment === "F" ? "facet" : "crease",
        target_fold_angle_deg: fold.edges_foldAngle[index] || 0.0,
      };
    }),
    faces: fold.faces_vertices.map((face, index) => ({
      id: fold.x_origami_design_face_ids?.[index] ?? `f_${String(index).padStart(3, "0")}`,
      nodes: face.map((vertex) => vertexIds[vertex]),
    })),
  };
}

const miuraFold = makeMiuraSheet({
  rows: 3,
  cols: 3,
  a: 20.0,
  b: 30.0,
  angleDeg: 60.0,
  restAngleDeg: 180.0,
  foldDepth: 0.0,
  discretization: "single",
});
const miuraLayout = computeFlatFoldLayout(playgroundDocFromFold(miuraFold));

assert(miuraLayout.schema === "flat_fold_layout_v1", "layout schema must be explicit");
assert(miuraLayout.units === "mm", "layout units must preserve playground document length units");
assert(miuraLayout.layerOrderIsHeuristic === true, "layer ordering must be marked heuristic");
assert(miuraLayout.faces.length === 9, "3x3 Miura anchor must place nine faces");
assert(miuraLayout.unplacedFaces.length === 0, "3x3 Miura anchor must have no unplaced faces");
assert(miuraLayout.maxLayers === 9, "3x3 Miura anchor must stack to nine layers");
assert(miuraLayout.cycleError < 1.0e-8, `3x3 Miura cycle error too large: ${miuraLayout.cycleError}`);
assertClose(miuraLayout.footprintAreaOverSheetArea, 0.1851851851983948, 2.0e-10, "3x3 Miura footprint area ratio must match Python anchor");
assertClose(miuraLayout.footprintBbox.width, 44.999999999730484, 1.0e-8, "3x3 Miura footprint width must match Python anchor");
assertClose(miuraLayout.footprintBbox.height, 43.3012701905332, 1.0e-8, "3x3 Miura footprint height must match Python anchor");
for (const face of miuraLayout.faces) {
  assert(Number.isInteger(face.layerIndex), "each placed face must expose a heuristic BFS layer index");
  assert(typeof face.mirrored === "boolean", "each placed face must expose mirrored parity");
  assert(face.vertices2d.length >= 3, "each placed face must expose folded 2D vertices");
}

const m1Payload = JSON.parse(await readFile(new URL("./data/playground_m1_bistable.json", import.meta.url), "utf8"));
const m1Layout = computeFlatFoldLayout(m1Payload);
assert(m1Layout.faces.length === 4, "M1 Kawasaki-defect fixture must expose four sector facets");
assert(m1Layout.unplacedFaces.length === 0, "M1 Kawasaki-defect fixture must still traverse the facet cycle");
assert(m1Layout.cycleError > 40.0, `M1 Kawasaki-defect fixture must fail flat-fold closure, got ${m1Layout.cycleError}`);

console.log(JSON.stringify({
  miura_3x3: {
    footprint_area_over_sheet_area: miuraLayout.footprintAreaOverSheetArea,
    max_layers: miuraLayout.maxLayers,
    cycle_error: miuraLayout.cycleError,
    bbox: miuraLayout.footprintBbox,
  },
  kawasaki_defect_m1: {
    cycle_error: m1Layout.cycleError,
    max_layers: m1Layout.maxLayers,
  },
}, null, 2));
