// validate.mjs — B-validate (SunnyOstwald, parent WindyVesalius)
//
// B2 structural gate (layer ①) + B1 cheap structured diagnostics.
// Plan: md/DESIGN_realtime_general_platform.md §6.1 (B2/B1-cheap), §8 universal gates.
//
// Layer ① STRUCTURAL gate (this file): Kawasaki / Maekawa / integrity / orientability.
//   Purely combinatorial-geometric on the developable crease pattern — NO solve needed,
//   so it applies to any crease pattern from phase1-onward (and before the general driver
//   exists).  This is the deterministic HARD gate of the three-tier defense (CLAUDE.md / §6.5).
//
// Layer ② PHYSICS/authenticity gate (energy≈0, 132° hard-fail, realized dihedral, rigidity)
//   REQUIRES a converged solve, so it RIDES on A-dyn's general dynamic driver once it lands.
//   Only the interface is opened here (physicsGate()), returning {status:'deferred'} for now.
//
// solver.js is IMPORT ONLY (per SPEC): signedDihedral / integrity / hingeDiagnostics reused
// for the B1 diagnostic wrapper; modelFrom* used only to adapt an already-built model.

import {
  signedDihedral,
  integrity,
  hingeDiagnostics,
  components,
  energy,
  barStrains,
  modelFromCanonical,
} from "./solver.js";

const DEG = Math.PI / 180.0;
const TWO_PI = 2.0 * Math.PI;
const GEOM_EPS = 1.0e-9;

// ---------------------------------------------------------------------------
// SEAM3 — validator interface contract (B-validate ↔ B-harness fuzzer ↔ parent CC).
// This is the first-draft schema B-validate circulates for agreement.  The fuzzer
// emits `{ design, expect }` and matches `expect` against `result.ok`.
// ---------------------------------------------------------------------------
export const SEAM3_VALIDATOR_INTERFACE = {
  version: "seam3-v1",
  owner: "B-validate (SunnyOstwald)",
  note:
    "Structural gates run on the DEVELOPABLE crease pattern (pre-weld). " +
    "integrity + orientability are ALWAYS-hard gates. Kawasaki/Maekawa are " +
    "FLAT-foldability necessary conditions and are hard ONLY when flat-fold is asserted " +
    "(design.metadata.flatFoldable===true or options.assertFlatFoldable===true); otherwise " +
    "they are advisory. This is essential: a developable pattern that folds to a non-flat 3D " +
    "state (e.g. seam_cylinder at 55deg has M=2/V=2 interior vertices) legitimately violates " +
    "Maekawa yet is valid. Seam/weld endpoints are cut-boundary (exempt) in the pre-weld CP; " +
    "weld validity is checked by orientability (+ informational integrity.weldGap).",
  input: {
    design: {
      vertices_coords: "Array<[x,y,z?]>  // FLAT crease-pattern coords; z ignored by structural gates",
      edges_vertices: "Array<[a,b]>      // indices into vertices_coords",
      edges_assignment: "Array<'M'|'V'|'B'|'F'|'U'>  // M/V folds, B border, F flat(non-fold), U unknown",
      edges_foldAngle: "Array<number>?   // degrees, optional (not required for structural gates)",
      faces_vertices: "Array<Array<int>>?  // CCW winding in vertices_coords numbering; enables orientability + interior classification",
      triangles: "Array<[i,j,k]>?        // alternative to faces_vertices, already in CANONICAL (post-weld) numbering",
      weld_pairs: "Array<[a,b]>?         // vertex-id pairs joined; also accepts x_origami_design_weld_pairs",
      metadata: "object?                 // free-form e.g. {name, expectFlatFoldable}",
    },
    options: {
      angleTolDeg: "number = 1e-3   // Kawasaki residual tolerance (deg)",
      checkSelfIntersection: "bool = true  // O(E^2) 2D crease-pattern edge crossing",
      requireOrientability: "bool = true   // missing faces => orientability 'not-applicable' (not a fail)",
      treatUnknownAsFail: "bool = false    // U creases at interior vtx => warn (default) or hard fail",
      assertFlatFoldable: "bool? = undefined  // force flat-fold enforcement; undefined => infer from design.metadata.flatFoldable",
    },
  },
  output: {
    ok: "bool                 // true iff ALL applicable HARD structural gates pass (integrity+orientability always; kawasaki+maekawa only when flat-fold asserted)",
    label: "'pass'|'reject'   // mirror of ok for fuzzer label-matching",
    gates: {
      kawasaki: "{ name, applicable, enforced, pass, interiorVertices, maxResidualDeg, violations[], indeterminate[] }  // enforced=false => advisory only",
      maekawa: "{ name, applicable, enforced, pass, interiorVertices, violations[], indeterminate[] }  // enforced=false => advisory only",
      integrity: "{ name, applicable, pass, degenerateEdges[], duplicateEdges[], outOfRange[], selfIntersections[], weldGap }  // ALWAYS hard",
      orientability: "{ name, applicable, pass, manifold, orientable, reason, conflictEdges[], nonManifoldEdges[] }  // ALWAYS hard",
    },
    errors: "Array<{gate,code,message,...ctx}>   // hard violations => ok=false",
    warnings: "Array<{gate,code,message,...ctx}>  // soft, do not affect ok",
    meta: "{ vertexCount, edgeCount, faceCount, interiorVertexCount, weldPairCount, assignmentHistogram }",
    physics: "{ status:'deferred', note }  // layer ② rides on A-dyn driver (interface only)",
  },
};

// ---------------------------------------------------------------------------
// small geometry helpers (2D, on the flat crease pattern)
// ---------------------------------------------------------------------------
function coord2(coords, i) {
  const c = coords[i] || [0, 0];
  return [Number(c[0]) || 0, Number(c[1]) || 0];
}

function edgeKeyU(a, b) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function wrapPi(angle) {
  // wrap to (-pi, pi]
  let a = angle % TWO_PI;
  if (a <= -Math.PI) a += TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  return a;
}

// orientation sign of ordered triple (p,q,r): >0 ccw, <0 cw, 0 collinear
function orient2d(p, q, r) {
  return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
}

function onSegment(p, q, r) {
  // assuming p,q,r collinear, is q on segment pr?
  return (
    Math.min(p[0], r[0]) - GEOM_EPS <= q[0] &&
    q[0] <= Math.max(p[0], r[0]) + GEOM_EPS &&
    Math.min(p[1], r[1]) - GEOM_EPS <= q[1] &&
    q[1] <= Math.max(p[1], r[1]) + GEOM_EPS
  );
}

// proper-or-improper segment intersection, but we EXCLUDE shared-endpoint touches
// (those are legitimate at a vertex). Returns true for a genuine crossing.
function segmentsCross(a0, a1, b0, b1) {
  const d1 = orient2d(b0, b1, a0);
  const d2 = orient2d(b0, b1, a1);
  const d3 = orient2d(a0, a1, b0);
  const d4 = orient2d(a0, a1, b1);
  if (((d1 > GEOM_EPS && d2 < -GEOM_EPS) || (d1 < -GEOM_EPS && d2 > GEOM_EPS)) &&
      ((d3 > GEOM_EPS && d4 < -GEOM_EPS) || (d3 < -GEOM_EPS && d4 > GEOM_EPS))) {
    return true; // proper crossing
  }
  // collinear overlap (interior, not just endpoint touch)
  if (Math.abs(d1) <= GEOM_EPS && Math.abs(d2) <= GEOM_EPS &&
      Math.abs(d3) <= GEOM_EPS && Math.abs(d4) <= GEOM_EPS) {
    // overlapping collinear segments => self-intersection
    const overlap =
      (onSegment(b0, a0, b1) && !samePt(a0, b0) && !samePt(a0, b1)) ||
      (onSegment(b0, a1, b1) && !samePt(a1, b0) && !samePt(a1, b1)) ||
      (onSegment(a0, b0, a1) && !samePt(b0, a0) && !samePt(b0, a1)) ||
      (onSegment(a0, b1, a1) && !samePt(b1, a0) && !samePt(b1, a1));
    return overlap;
  }
  return false;
}

function samePt(a, b) {
  return Math.abs(a[0] - b[0]) <= GEOM_EPS && Math.abs(a[1] - b[1]) <= GEOM_EPS;
}

// ---------------------------------------------------------------------------
// design parsing / normalization
// ---------------------------------------------------------------------------
function parseDesign(design) {
  const vertices = (design.vertices_coords || []).map((c) => [Number(c[0]) || 0, Number(c[1]) || 0]);
  const edges = (design.edges_vertices || []).map((e) => [Number(e[0]), Number(e[1])]);
  const rawAssign = design.edges_assignment || [];
  const assignment = edges.map((_, i) => String(rawAssign[i] ?? "U").toUpperCase());
  const faces = (design.faces_vertices || null) && design.faces_vertices.map((f) => f.map(Number));
  const triangles = (design.triangles || null) && design.triangles.map((t) => t.map(Number));
  const weldPairs = (design.weld_pairs || design.x_origami_design_weld_pairs || []).map((p) => [Number(p[0]), Number(p[1])]);
  return { vertices, edges, assignment, faces, triangles, weldPairs, metadata: design.metadata || {} };
}

function isFoldAssignment(a) {
  return a === "M" || a === "V";
}

// per-vertex incident fold creases (M/V), with direction angle on the flat CP
function buildVertexFans(d) {
  const n = d.vertices.length;
  const incident = Array.from({ length: n }, () => []); // {other, idx, assignment, angle, isFold, isBorder}
  const hasBorder = new Array(n).fill(false);
  const hasUnknown = new Array(n).fill(false);
  const isWeldVertex = new Array(n).fill(false);
  // seam/weld endpoints are on the CUT boundary in the developable (pre-weld) CP — their
  // fan is only completed by the weld, so they are boundary vertices for flat-fold gates.
  for (const [a, b] of d.weldPairs) {
    if (a >= 0 && a < n) isWeldVertex[a] = true;
    if (b >= 0 && b < n) isWeldVertex[b] = true;
  }
  d.edges.forEach((e, idx) => {
    const [a, b] = e;
    if (a == null || b == null || a < 0 || b < 0 || a >= n || b >= n || a === b) return;
    const assign = d.assignment[idx];
    const pa = d.vertices[a];
    const pb = d.vertices[b];
    const angAB = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
    incident[a].push({ other: b, idx, assignment: assign, angle: angAB, isFold: isFoldAssignment(assign), isBorder: assign === "B" });
    incident[b].push({ other: a, idx, assignment: assign, angle: wrapPi(angAB + Math.PI), isFold: isFoldAssignment(assign), isBorder: assign === "B" });
    if (assign === "B") { hasBorder[a] = true; hasBorder[b] = true; }
    if (assign === "U") { hasUnknown[a] = true; hasUnknown[b] = true; }
  });
  return { incident, hasBorder, hasUnknown, isWeldVertex };
}

// Interior classification. If faces given, a vertex is interior iff every incident edge is
// shared by exactly 2 faces (fully surrounded). Otherwise fall back: interior iff no incident
// border edge AND its fold-crease fan angular gaps all <= pi (edges surround the point).
function classifyInterior(d, fans) {
  const n = d.vertices.length;
  const interior = new Array(n).fill(false);
  if (d.faces && d.faces.length) {
    const edgeFaceCount = new Map();
    for (const f of d.faces) {
      for (let k = 0; k < f.length; k += 1) {
        const key = edgeKeyU(f[k], f[(k + 1) % f.length]);
        edgeFaceCount.set(key, (edgeFaceCount.get(key) || 0) + 1);
      }
    }
    for (let v = 0; v < n; v += 1) {
      if (fans.isWeldVertex[v]) { interior[v] = false; continue; } // cut-boundary pre-weld
      const inc = fans.incident[v];
      if (!inc.length) continue;
      let surrounded = true;
      for (const e of inc) {
        const key = edgeKeyU(v, e.other);
        if ((edgeFaceCount.get(key) || 0) < 2) { surrounded = false; break; }
      }
      interior[v] = surrounded;
    }
    return interior;
  }
  // fallback (no faces): use border/weld flags + angular coverage of ALL incident edges
  for (let v = 0; v < n; v += 1) {
    if (fans.hasBorder[v] || fans.isWeldVertex[v]) { interior[v] = false; continue; }
    const inc = fans.incident[v];
    if (inc.length < 3) { interior[v] = false; continue; }
    const angs = inc.map((e) => e.angle).sort((x, y) => x - y);
    let maxGap = 0;
    for (let i = 0; i < angs.length; i += 1) {
      const next = i + 1 < angs.length ? angs[i + 1] : angs[0] + TWO_PI;
      maxGap = Math.max(maxGap, next - angs[i]);
    }
    // truly interior => fold creases surround the point (largest gap strictly < pi).
    // a straight cut/boundary leaves a half-plane gap (>= pi) => boundary.
    interior[v] = maxGap < Math.PI - 1e-6;
  }
  return interior;
}

// Flat-fold enforcement intent: Kawasaki (alt-sum=0) and Maekawa (|M-V|=2) are necessary
// conditions for FLAT-foldability ONLY. A developable pattern that folds to a non-flat 3D
// state (e.g. seam_cylinder at 55deg, M=2/V=2 interior vertices) legitimately violates them
// yet is perfectly valid. So these gates HARD-FAIL only when the design opts into flat-fold.
function flatFoldEnforced(d, opts) {
  if (opts.assertFlatFoldable === true) return true;
  if (opts.assertFlatFoldable === false) return false;
  if (d.metadata && d.metadata.flatFoldable === true) return true;
  return false; // default: report Kawasaki/Maekawa as advisory, do not gate `ok`
}

// ---------------------------------------------------------------------------
// GATE: Kawasaki (alternating sector sum = 0 at each interior vertex)
// ---------------------------------------------------------------------------
function kawasakiGate(d, fans, interior, opts, enforced) {
  const gate = { name: "kawasaki", applicable: true, enforced, pass: true, interiorVertices: 0, maxResidualDeg: 0, violations: [], indeterminate: [] };
  const tol = (opts.angleTolDeg ?? 1e-3) * DEG;
  for (let v = 0; v < d.vertices.length; v += 1) {
    if (!interior[v]) continue;
    gate.interiorVertices += 1;
    const creases = fans.incident[v].filter((e) => e.isFold).map((e) => e.angle).sort((x, y) => x - y);
    if (fans.hasUnknown[v]) {
      gate.indeterminate.push({ vertex: v, reason: "unknown(U) crease present" });
      if (opts.treatUnknownAsFail) { gate.pass = false; }
      continue;
    }
    const m = creases.length;
    if (m === 0) continue; // flat vertex (no folds) — trivially flat-foldable
    if (m % 2 !== 0) {
      gate.pass = false;
      gate.violations.push({ vertex: v, creaseCount: m, residualDeg: null, reason: "odd crease count (no flat-fold)" });
      continue;
    }
    // sectors between consecutive creases (wrapping); sum=2pi. Alternating sum should be 0.
    let alt = 0;
    for (let i = 0; i < m; i += 1) {
      const next = i + 1 < m ? creases[i + 1] : creases[0] + TWO_PI;
      const sector = next - creases[i];
      alt += (i % 2 === 0 ? 1 : -1) * sector;
    }
    const residual = Math.abs(alt);
    gate.maxResidualDeg = Math.max(gate.maxResidualDeg, residual / DEG);
    if (residual > tol) {
      gate.pass = false;
      gate.violations.push({ vertex: v, creaseCount: m, residualDeg: residual / DEG });
    }
  }
  return gate;
}

// ---------------------------------------------------------------------------
// GATE: Maekawa (|M - V| = 2 at each interior vertex)
// ---------------------------------------------------------------------------
function maekawaGate(d, fans, interior, opts, enforced) {
  const gate = { name: "maekawa", applicable: true, enforced, pass: true, interiorVertices: 0, violations: [], indeterminate: [] };
  for (let v = 0; v < d.vertices.length; v += 1) {
    if (!interior[v]) continue;
    gate.interiorVertices += 1;
    if (fans.hasUnknown[v]) {
      gate.indeterminate.push({ vertex: v, reason: "unknown(U) crease present" });
      if (opts.treatUnknownAsFail) { gate.pass = false; }
      continue;
    }
    let M = 0;
    let V = 0;
    for (const e of fans.incident[v]) {
      if (e.assignment === "M") M += 1;
      else if (e.assignment === "V") V += 1;
    }
    const total = M + V;
    if (total === 0) continue; // no folds
    if (Math.abs(M - V) !== 2) {
      gate.pass = false;
      gate.violations.push({ vertex: v, M, V, diff: M - V });
    }
  }
  return gate;
}

// ---------------------------------------------------------------------------
// GATE: integrity (degenerate / duplicate / out-of-range edges, weld gap, self-intersection)
// ---------------------------------------------------------------------------
function integrityGate(d, opts) {
  const gate = {
    name: "integrity",
    applicable: true,
    pass: true,
    degenerateEdges: [],
    duplicateEdges: [],
    outOfRange: [],
    selfIntersections: [],
    weldGap: { maxPreweldGap: 0, pairs: d.weldPairs.length },
  };
  const n = d.vertices.length;
  const seen = new Set();
  d.edges.forEach((e, idx) => {
    const [a, b] = e;
    if (a == null || b == null || a < 0 || b < 0 || a >= n || b >= n) {
      gate.outOfRange.push({ edge: idx, vertices: [a, b] });
      gate.pass = false;
      return;
    }
    if (a === b || samePt(d.vertices[a], d.vertices[b])) {
      gate.degenerateEdges.push({ edge: idx, vertices: [a, b] });
      gate.pass = false;
      return;
    }
    const key = edgeKeyU(a, b);
    if (seen.has(key)) gate.duplicateEdges.push({ edge: idx, vertices: [a, b] });
    seen.add(key);
  });

  // weld gap (paired vertices should coincide on the flat CP for a clean seam)
  for (const [a, b] of d.weldPairs) {
    if (a < 0 || b < 0 || a >= n || b >= n) continue;
    const dx = d.vertices[a][0] - d.vertices[b][0];
    const dy = d.vertices[a][1] - d.vertices[b][1];
    gate.weldGap.maxPreweldGap = Math.max(gate.weldGap.maxPreweldGap, Math.hypot(dx, dy));
  }

  // self-intersection: 2D crossing of non-adjacent crease-pattern edges (O(E^2))
  if (opts.checkSelfIntersection !== false) {
    const valid = [];
    d.edges.forEach((e, idx) => {
      const [a, b] = e;
      if (a == null || b == null || a < 0 || b < 0 || a >= n || b >= n || a === b) return;
      valid.push({ idx, a, b, p0: d.vertices[a], p1: d.vertices[b] });
    });
    for (let i = 0; i < valid.length; i += 1) {
      for (let j = i + 1; j < valid.length; j += 1) {
        const ei = valid[i];
        const ej = valid[j];
        // skip edges that share a vertex (legitimate touch at a vertex)
        if (ei.a === ej.a || ei.a === ej.b || ei.b === ej.a || ei.b === ej.b) continue;
        if (segmentsCross(ei.p0, ei.p1, ej.p0, ej.p1)) {
          gate.selfIntersections.push({ edgeA: ei.idx, edgeB: ej.idx });
          gate.pass = false;
        }
      }
    }
  }
  return gate;
}

// ---------------------------------------------------------------------------
// GATE: orientability (consistent orientation BFS on canonical/welded faces)
// ---------------------------------------------------------------------------
function canonicalFaces(d) {
  // If triangles given, they are already canonical (post-weld).
  if (d.triangles && d.triangles.length) return d.triangles.map((t) => t.slice());
  if (!d.faces || !d.faces.length) return null;
  // build union-find over original vertices using weld pairs, remap faces
  const n = d.vertices.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[rb] = ra; };
  for (const [a, b] of d.weldPairs) if (a >= 0 && b >= 0 && a < n && b < n) union(a, b);
  return d.faces.map((f) => f.map((v) => (v >= 0 && v < n ? find(v) : v)));
}

function orientabilityGate(d, opts) {
  const gate = { name: "orientability", applicable: false, pass: true, manifold: true, orientable: true, reason: "", conflictEdges: [], nonManifoldEdges: [] };
  const faces = canonicalFaces(d);
  if (!faces || !faces.length) {
    gate.reason = "no faces/triangles supplied — orientability not applicable";
    return gate; // applicable:false, pass stays true (not a fail)
  }
  gate.applicable = true;

  // directed edge -> faces
  const edgeMap = new Map(); // key -> [{face, dir}] where dir=true if traversed (min->max)
  faces.forEach((f, fi) => {
    if (f.length < 3) return;
    for (let k = 0; k < f.length; k += 1) {
      const a = f[k];
      const b = f[(k + 1) % f.length];
      if (a === b) continue;
      const key = edgeKeyU(a, b);
      const dir = a < b; // true means winding goes min->max
      if (!edgeMap.has(key)) edgeMap.set(key, []);
      edgeMap.get(key).push({ face: fi, dir });
    }
  });

  // adjacency + non-manifold detection
  const adj = Array.from({ length: faces.length }, () => []);
  for (const [key, list] of edgeMap.entries()) {
    if (list.length > 2) {
      gate.manifold = false;
      gate.nonManifoldEdges.push({ edge: key, faceCount: list.length });
    }
    if (list.length === 2) {
      const [u, w] = list;
      // consistent orientation requires opposite directed traversal => u.dir !== w.dir.
      // sameDir means one face must be flipped relative to the other.
      const sameDir = u.dir === w.dir;
      adj[u.face].push({ to: w.face, flip: sameDir, edge: key });
      adj[w.face].push({ to: u.face, flip: sameDir, edge: key });
    }
  }

  // BFS 2-orientation assignment; conflict => non-orientable
  const sign = new Array(faces.length).fill(0);
  for (let start = 0; start < faces.length; start += 1) {
    if (sign[start] !== 0) continue;
    sign[start] = 1;
    const queue = [start];
    while (queue.length) {
      const cur = queue.pop();
      for (const nb of adj[cur]) {
        const want = nb.flip ? -sign[cur] : sign[cur];
        if (sign[nb.to] === 0) {
          sign[nb.to] = want;
          queue.push(nb.to);
        } else if (sign[nb.to] !== want) {
          gate.orientable = false;
          gate.conflictEdges.push({ edge: nb.edge, faces: [cur, nb.to] });
        }
      }
    }
  }
  gate.pass = gate.manifold && gate.orientable;
  if (!gate.manifold) gate.reason = "non-manifold edge (shared by >2 faces)";
  else if (!gate.orientable) gate.reason = "non-orientable (orientation conflict across weld/edge)";
  else gate.reason = "orientable manifold";
  return gate;
}

// ---------------------------------------------------------------------------
// PHYSICS gate ② — interface only. Rides on A-dyn's general dynamic driver.
// Once a converged solve is available, this will assert energy≈0, 132° hard-fail,
// realized dihedral vs rigid closed-form, and rigidity (bar_hinge_static parity).
// ---------------------------------------------------------------------------
export function physicsGate(/* design, solveResult, options */) {
  return {
    name: "physics",
    status: "deferred",
    applicable: false,
    pass: null,
    note:
      "Layer ② authenticity gate requires a converged solve from A-dyn's general driver. " +
      "Interface reserved (SEAM with A-dyn). Will assert energy≈0 / 132° stall hard-fail / " +
      "realized dihedral vs rigid closed-form / rigidity (bar_hinge_static parity).",
  };
}

// ---------------------------------------------------------------------------
// B2 — top-level structural validator
// ---------------------------------------------------------------------------
export function validate(design, options = {}) {
  const opts = {
    angleTolDeg: options.angleTolDeg ?? 1e-3,
    checkSelfIntersection: options.checkSelfIntersection !== false,
    requireOrientability: options.requireOrientability !== false,
    treatUnknownAsFail: options.treatUnknownAsFail === true,
    assertFlatFoldable: options.assertFlatFoldable, // undefined => infer from metadata.flatFoldable
  };
  const d = parseDesign(design);
  const enforced = flatFoldEnforced(d, opts);
  const fans = buildVertexFans(d);
  const interior = classifyInterior(d, fans);

  const gates = {
    kawasaki: kawasakiGate(d, fans, interior, opts, enforced),
    maekawa: maekawaGate(d, fans, interior, opts, enforced),
    integrity: integrityGate(d, opts),
    orientability: orientabilityGate(d, opts),
  };

  // `ok` gating: integrity + orientability are ALWAYS hard. Kawasaki/Maekawa are hard
  // ONLY when flat-fold is asserted (else advisory — their violations become warnings).
  const hardGates = [gates.integrity, gates.orientability];
  if (enforced) hardGates.push(gates.kawasaki, gates.maekawa);

  const errors = [];
  const warnings = [];
  for (const g of hardGates) {
    if (g.applicable && g.pass === false) {
      errors.push({ gate: g.name, code: `${g.name}_fail`, message: `${g.name} gate failed`, violations: g.violations || g.selfIntersections || g.conflictEdges });
    }
  }
  // advisory: non-enforced flat-fold violations are surfaced as warnings, not failures
  if (!enforced) {
    for (const g of [gates.kawasaki, gates.maekawa]) {
      if (g.violations && g.violations.length) {
        warnings.push({ gate: g.name, code: `${g.name}_advisory`, message: `${g.name} violated but flat-fold not asserted (not a reject)`, count: g.violations.length });
      }
    }
  }
  for (const g of Object.values(gates)) {
    if (g.indeterminate && g.indeterminate.length) {
      for (const ind of g.indeterminate) warnings.push({ gate: g.name, code: `${g.name}_indeterminate`, message: ind.reason, vertex: ind.vertex });
    }
  }

  const assignmentHistogram = {};
  for (const a of d.assignment) assignmentHistogram[a] = (assignmentHistogram[a] || 0) + 1;

  const ok = errors.length === 0;
  return {
    ok,
    label: ok ? "pass" : "reject",
    gates,
    errors,
    warnings,
    meta: {
      vertexCount: d.vertices.length,
      edgeCount: d.edges.length,
      faceCount: (d.faces || d.triangles || []).length,
      interiorVertexCount: interior.filter(Boolean).length,
      weldPairCount: d.weldPairs.length,
      assignmentHistogram,
    },
    physics: { status: "deferred", note: physicsGate().note },
  };
}

// ---------------------------------------------------------------------------
// B1 — cheap structured diagnostics wrapper.
// Bundles solver.js's hingeDiagnostics / integrity / energy components into one
// structured payload so any operation can be debugged with NUMBERS, not pixels.
// Pass `progress` (solve trajectory) / `convergence` (from solve()) through verbatim.
// ---------------------------------------------------------------------------
export function diagnose(modelInput, positionsInput, extra = {}) {
  const model = modelInput.positions0 instanceof Float64Array ? modelInput : modelFromCanonical(modelInput);
  const positions = positionsInput || model.positions0;

  const integ = integrity(model, positions);
  const hinges = hingeDiagnostics(model, positions);
  const comp = components(model, positions);
  const total = energy(model, positions);
  const strains = barStrains(model, positions);

  const byKind = {};
  let maxResidualDeg = 0;
  let sumSq = 0;
  for (const h of hinges) {
    const k = h.kind || "crease";
    if (!byKind[k]) byKind[k] = { count: 0, maxResidualDeg: 0 };
    byKind[k].count += 1;
    byKind[k].maxResidualDeg = Math.max(byKind[k].maxResidualDeg, h.residualAbsDeg);
    maxResidualDeg = Math.max(maxResidualDeg, h.residualAbsDeg);
    sumSq += (h.residual) * (h.residual);
  }
  const rmsResidualDeg = Math.sqrt(sumSq / Math.max(hinges.length, 1)) / DEG;

  const maxBarStrain = strains.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

  return {
    integrity: integ,
    energy: { axial: comp.axial, crease: comp.crease, facet_bend: comp.facet_bend, total },
    hinges: {
      count: hinges.length,
      maxResidualDeg,
      rmsResidualDeg,
      byKind,
    },
    bars: { count: strains.length, maxBarStrain },
    // pass-through of caller-supplied solve trajectory / convergence (B1 progress diagnostics)
    convergence: extra.convergence ?? null,
    progress: extra.progress ?? null,
  };
}

export default { validate, diagnose, physicsGate, SEAM3_VALIDATOR_INTERFACE };
