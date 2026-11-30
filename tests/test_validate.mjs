// test_validate.mjs — property tests for B-validate's structural gate (validate.mjs)
// Owner: SunnyOstwald (parent WindyVesalius). Run: `node tests/test_validate.mjs`.
//
// Closes the self-verification loop required by SPEC_B-validate:
//   - known-valid crease patterns (Miura / seam_cylinder / single-vertex) PASS  (no false reject)
//   - known violations (Maekawa break / Kawasaki break / self-intersection /
//     non-orientable weld / degenerate edge) are REJECTED by the RIGHT gate
//   - distinguishes a CORRECT reject from a FALSE reject (fuzzer-label style summary)
//   - B1 diagnose() returns structured numbers (energy≈0 / strain≈0 at rest)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  validate,
  diagnose,
  physicsGate,
  SEAM3_VALIDATOR_INTERFACE,
} from "../webdemo/validate.mjs";
import { modelFromCanonical } from "../webdemo/solver.js";
import { extractTypedModel, designFromTypedModel } from "../webdemo/address.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const webdemo = join(here, "..", "webdemo");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}\n      ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// preset -> FOLD-subset design adapter (uses flat CP coords `dev`)
// ---------------------------------------------------------------------------
function loadPreset(file) {
  return JSON.parse(readFileSync(join(webdemo, "data", file), "utf8"));
}
function presetToDesign(p) {
  const nodes = [...p.nodes].sort((a, b) => a.original_index - b.original_index);
  const id2idx = new Map();
  nodes.forEach((n) => id2idx.set(n.id, n.original_index));
  const vertices_coords = nodes.map((n) => n.dev);
  const edges_vertices = [];
  const edges_assignment = [];
  for (const e of p.edges) {
    edges_vertices.push(e.vertices.map((v) => id2idx.get(v)));
    edges_assignment.push(e.assignment);
  }
  const weld_pairs = [];
  for (const w of p.weld_records || []) {
    for (const pr of w.vertex_pairs || []) weld_pairs.push(pr.map((v) => id2idx.get(v)));
  }
  return {
    vertices_coords,
    edges_vertices,
    edges_assignment,
    weld_pairs,
    triangles: p.model && p.model.triangles,
    metadata: { name: p.name },
  };
}

// ---------------------------------------------------------------------------
// synthetic fixtures
// ---------------------------------------------------------------------------
// valid flat-fold single degree-4 vertex: creases 0/90/180/270, M,M,M,V (|M-V|=2, Kawasaki=0)
function singleVertexValid() {
  return {
    vertices_coords: [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]],
    edges_vertices: [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [2, 3], [3, 4], [4, 1]],
    edges_assignment: ["M", "M", "M", "V", "B", "B", "B", "B"],
    faces_vertices: [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1]],
    metadata: { flatFoldable: true, name: "single_valid" },
  };
}
// triangulated strip of 3 quads; weld ends straight (cylinder) or flipped (Mobius)
function tripStrip(weldFlip) {
  const V = [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1]];
  const faces = [[0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6]];
  const weld_pairs = weldFlip ? [[3, 4], [7, 0]] : [[3, 0], [7, 4]];
  return {
    vertices_coords: V,
    edges_vertices: [],
    edges_assignment: [],
    faces_vertices: faces,
    weld_pairs,
    metadata: { name: weldFlip ? "mobius" : "cylinder" },
  };
}

// ============================================================================
// 1. SEAM3 interface schema present + shaped
// ============================================================================
test("SEAM3 interface schema is exported and shaped", () => {
  assert.equal(SEAM3_VALIDATOR_INTERFACE.version, "seam3-v1");
  for (const k of ["input", "output"]) assert.ok(SEAM3_VALIDATOR_INTERFACE[k], `missing ${k}`);
  for (const g of ["kawasaki", "maekawa", "integrity", "orientability"]) {
    assert.ok(SEAM3_VALIDATOR_INTERFACE.output.gates[g], `schema missing gate ${g}`);
  }
});

// ============================================================================
// 2. POSITIVE CONTROLS — known-valid must PASS (no false reject)
// ============================================================================
test("positive: single-vertex (flat-fold asserted) passes all gates", () => {
  const r = validate(singleVertexValid());
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.gates.kawasaki.pass, true);
  assert.equal(r.gates.maekawa.pass, true);
});

test("positive: seam_cylinder passes (folds to cylinder, NOT flat — Maekawa advisory only)", () => {
  const r = validate(presetToDesign(loadPreset("playground_seam_cylinder.json")));
  assert.equal(r.ok, true, `false reject: ${JSON.stringify(r.errors)}`);
  assert.equal(r.gates.integrity.pass, true);
  assert.equal(r.gates.orientability.pass, true);
  // Maekawa is genuinely violated (M=2/V=2 interior) but advisory => must NOT gate ok
  assert.equal(r.gates.maekawa.enforced, false);
});

test("positive: Miura presets pass (and stay passing when flat-fold enforced)", () => {
  for (const f of ["playground_miura_vertex.json", "playground_miura3x3_beta.json"]) {
    const d = presetToDesign(loadPreset(f));
    assert.equal(validate(d).ok, true, `${f} false-rejected`);
    const rf = validate(d, { assertFlatFoldable: true });
    assert.equal(rf.gates.maekawa.pass, true, `${f} Maekawa should hold when enforced`);
    assert.equal(rf.gates.kawasaki.pass, true, `${f} Kawasaki should hold when enforced`);
  }
});

test("positive: cylinder weld is orientable", () => {
  const r = validate(tripStrip(false));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.gates.orientability.pass, true);
  assert.equal(r.gates.orientability.orientable, true);
});

// ============================================================================
// 3. NEGATIVE CONTROLS — each known violation rejected by the RIGHT gate
// ============================================================================
test("negative: Maekawa break (flat-fold) -> reject via maekawa ONLY", () => {
  const bad = singleVertexValid();
  bad.edges_assignment[3] = "M"; // V->M => M=4, V=0
  bad.metadata.name = "bad_maekawa";
  const r = validate(bad);
  assert.equal(r.ok, false);
  assert.equal(r.gates.maekawa.pass, false, "maekawa should catch it");
  assert.equal(r.gates.kawasaki.pass, true, "kawasaki should NOT mis-fire");
  assert.ok(r.gates.maekawa.violations.some((v) => v.M === 4 && v.V === 0));
});

test("negative: Kawasaki break (flat-fold) -> reject via kawasaki ONLY", () => {
  const bad = singleVertexValid();
  const a = (80 * Math.PI) / 180;
  bad.vertices_coords[2] = [Math.cos(a), Math.sin(a)]; // sectors 80/100/90/90, alt = -20deg
  bad.metadata.name = "bad_kawasaki";
  const r = validate(bad);
  assert.equal(r.ok, false);
  assert.equal(r.gates.kawasaki.pass, false, "kawasaki should catch it");
  assert.equal(r.gates.maekawa.pass, true, "maekawa should NOT mis-fire");
  assert.ok(Math.abs(r.gates.kawasaki.maxResidualDeg - 20) < 1e-6, `residual ${r.gates.kawasaki.maxResidualDeg}`);
});

test("negative: self-intersection (crossing creases) -> reject via integrity", () => {
  const selfX = {
    vertices_coords: [[0, 0], [2, 0], [2, 2], [0, 2]],
    edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [1, 3]],
    edges_assignment: ["B", "B", "B", "B", "M", "V"],
    metadata: { name: "self_intersect" },
  };
  const r = validate(selfX);
  assert.equal(r.ok, false);
  assert.equal(r.gates.integrity.pass, false);
  assert.equal(r.gates.integrity.selfIntersections.length, 1);
});

test("negative: non-orientable (Mobius) weld -> reject via orientability", () => {
  const r = validate(tripStrip(true));
  assert.equal(r.ok, false);
  assert.equal(r.gates.orientability.pass, false);
  assert.equal(r.gates.orientability.orientable, false);
});

test("negative: degenerate (zero-length) edge -> reject via integrity", () => {
  const d = {
    vertices_coords: [[0, 0], [0, 0], [1, 0]],
    edges_vertices: [[0, 1], [1, 2]],
    edges_assignment: ["M", "B"],
    metadata: { name: "degenerate" },
  };
  const r = validate(d);
  assert.equal(r.ok, false);
  assert.equal(r.gates.integrity.pass, false);
  assert.ok(r.gates.integrity.degenerateEdges.length >= 1);
});

test("negative: Maekawa break is ADVISORY (not reject) when flat-fold NOT asserted", () => {
  const bad = singleVertexValid();
  bad.edges_assignment[3] = "M";
  delete bad.metadata.flatFoldable; // no flat-fold intent
  const r = validate(bad);
  assert.equal(r.ok, true, "without flat-fold intent, M=4/V=0 is a valid 3D fold");
  assert.equal(r.gates.maekawa.enforced, false);
  assert.ok(r.warnings.some((w) => w.gate === "maekawa"));
});

// ============================================================================
// 4. FUZZER-LABEL summary — false-positive (wrong reject) vs missed-detection
// ============================================================================
test("fuzzer labels: 0 false-positives and 0 missed-detections", () => {
  const corpus = [
    { name: "single_valid", design: singleVertexValid(), expect: "valid" },
    { name: "seam_cylinder", design: presetToDesign(loadPreset("playground_seam_cylinder.json")), expect: "valid" },
    { name: "miura_vertex", design: presetToDesign(loadPreset("playground_miura_vertex.json")), expect: "valid" },
    { name: "cylinder_weld", design: tripStrip(false), expect: "valid" },
    { name: "bad_maekawa", design: (() => { const b = singleVertexValid(); b.edges_assignment[3] = "M"; return b; })(), expect: "invalid" },
    { name: "self_intersect", design: { vertices_coords: [[0, 0], [2, 0], [2, 2], [0, 2]], edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [1, 3]], edges_assignment: ["B", "B", "B", "B", "M", "V"] }, expect: "invalid" },
    { name: "mobius_weld", design: tripStrip(true), expect: "invalid" },
  ];
  let falsePos = 0; // valid rejected
  let missed = 0; // invalid passed
  for (const c of corpus) {
    const r = validate(c.design);
    if (c.expect === "valid" && r.ok === false) { falsePos += 1; console.error(`   false-reject: ${c.name} ${JSON.stringify(r.errors)}`); }
    if (c.expect === "invalid" && r.ok === true) { missed += 1; console.error(`   missed: ${c.name}`); }
  }
  assert.equal(falsePos, 0, "false positives (valid rejected)");
  assert.equal(missed, 0, "missed detections (invalid passed)");
});

// ============================================================================
// 5. B1 diagnose() — structured numbers at rest (energy≈0, strain≈0)
// ============================================================================
test("B1 diagnose(): seam_cylinder rest state ~ zero energy & strain", () => {
  const preset = loadPreset("playground_seam_cylinder.json");
  const model = modelFromCanonical(preset.model);
  const diag = diagnose(model, model.positions0);
  assert.ok(diag.energy.total < 1e-6, `rest energy ${diag.energy.total}`);
  assert.ok(diag.bars.maxBarStrain < 1e-6, `rest max bar strain ${diag.bars.maxBarStrain}`);
  assert.ok(diag.hinges.count > 0);
  assert.ok(typeof diag.integrity.max_bar_strain === "number");
  assert.equal(diag.convergence, null);
});

test("B1 diagnose(): passes through caller convergence/progress", () => {
  const model = modelFromCanonical(loadPreset("playground_miura_vertex.json").model);
  const diag = diagnose(model, model.positions0, { convergence: { iterations: 12, success: true }, progress: [1, 0.5, 0.1] });
  assert.equal(diag.convergence.iterations, 12);
  assert.deepEqual(diag.progress, [1, 0.5, 0.1]);
});

// ============================================================================
// 6. physics gate ② is interface-only (deferred to A-dyn driver)
// ============================================================================
test("physicsGate() is deferred (rides on A-dyn driver)", () => {
  const pg = physicsGate();
  assert.equal(pg.status, "deferred");
  assert.equal(pg.applicable, false);
});

// ============================================================================
// 7. S4 — typedModel -> validate() design adapter path (SilverNewton seam finding)
//    validate() input is the FLAT 2D `dev` crease pattern (+ position INDEX), NOT
//    getState's realized 3D / post-weld canonical space. Consumers must not roll a
//    third id->index mapping; there is ONE shared adapter (RainyTuring, in address.mjs).
//    Uses the SHARED adapter `designFromTypedModel` (alias of typedModelToValidateDesign)
//    from address.mjs — the single source so consumers never roll a 3rd id->index map.
//    options: { triangles } (canonical, as-is) | { faces } (original, validate remaps).
// ============================================================================
test("S4: adapter output (typedModel->design) passes structural gate for known-valid presets", () => {
  for (const f of ["playground_seam_cylinder.json", "playground_miura_vertex.json", "playground_miura3x3_beta.json", "playground_kresling.json"]) {
    const preset = loadPreset(f);
    const tm = extractTypedModel(preset);
    const r = validate(designFromTypedModel(tm));
    assert.equal(r.ok, true, `${f} adapter path false-rejected: ${JSON.stringify(r.errors)}`);
    assert.equal(r.gates.kawasaki.pass, true);
    assert.equal(r.gates.integrity.pass, true);
    assert.equal(r.meta.vertexCount, tm.vertices.length, "adapter index space == typed model vertex order");
  }
});

test("S4: typed model is intent-only (no faces) => orientability N/A unless compiled triangles passed", () => {
  // This codifies the S4 silent-failure class for the §5 diffuser post-weld check:
  // without faces/triangles the orientability gate cannot run (applicable=false), so a
  // non-orientable weld would NOT be caught by the adapter path alone.
  const preset = loadPreset("playground_seam_cylinder.json");
  const tm = extractTypedModel(preset);
  const noFaces = validate(designFromTypedModel(tm));
  assert.equal(noFaces.gates.orientability.applicable, false, "no faces => orientability cannot run");
  const withTris = validate(designFromTypedModel(tm, { triangles: preset.model.triangles }));
  assert.equal(withTris.gates.orientability.applicable, true, "triangles passthrough enables orientability");
  assert.equal(withTris.gates.orientability.pass, true);
});

test("S4: adapter MUST carry triangles to catch a non-orientable weld (guards diffuser seam)", () => {
  // Mobius-style typed model: a triangulated strip welded with a flip. The compiled model's
  // `triangles` are CANONICAL (weld baked in) — so we feed canonical triangles, matching the
  // real model.triangles contract. The crease-pattern-only path (no triangles) misses it.
  const tmMobius = {
    schema: "origami_design_typed_model_v1",
    schema_version: 1,
    params: { name: "tm_mobius" },
    vertices: [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1]].map((dev, i) => ({ id: `v${i}`, dev, rest3d: [dev[0], dev[1], 0] })),
    creases: [],
    welds: [{ id: "w", type: "seam", vertex_pairs: [["v3", "v4"], ["v7", "v0"]] }], // flip => Mobius
    anchors: [],
  };
  // weld remap (what the compiler does): v4->v3, v0->v7  => canonical triangles
  const remap = (v) => (v === 4 ? 3 : v === 0 ? 7 : v);
  const canonicalTris = [[0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6]].map((t) => t.map(remap));
  const caught = validate(designFromTypedModel(tmMobius, { triangles: canonicalTris }));
  assert.equal(caught.ok, false, "non-orientable weld must be rejected when canonical triangles supplied");
  assert.equal(caught.gates.orientability.pass, false);
  const noTriDesign = designFromTypedModel(tmMobius); // no triangles
  const missed = validate(noTriDesign);
  assert.equal(missed.gates.orientability.applicable, false, "no triangles => orientability cannot run");
  assert.equal(missed.ok, true, "falsification: a non-orientable weld SILENTLY PASSES without triangles (this is the gap)");
  // ...but the shared adapter now flags it LOUDLY (welded design + no faces) — not a silent N/A.
  assert.equal(noTriDesign.metadata.orientabilityInput, "absent");
  assert.ok(/orientability/i.test(noTriDesign.metadata.orientabilityWarning || ""), "welded-no-triangles must carry a loud orientability warning");
});

// ---------------------------------------------------------------------------
console.log(`\nvalidate.mjs: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
