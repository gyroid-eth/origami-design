// Tier 1 agreement test: the closed-form hinge dihedral gradient must equal the
// forward-mode AD oracle (adSignedDihedral) it replaces — including the AD's
// edge-case conventions (adUnit len<=EPS -> 0, adClampUnit |cos|>=1 -> dc=0,
// adAtan2 denom<=EPS -> 0). blocker 1 (DESIGN_gpu_acceleration §5 / msg2910 #7-b):
// the test must be non-vacuous at folded + near-flat + near-degenerate, because
// happy-path-only agreement hides wrap(+-180)/degenerate-normal branchId flips.
//
// Strategy per geometry:
//   - theta(closed) == theta(AD) == signedDihedral  (value oracle)
//   - deriv(closed) == deriv(AD) element-wise (the Jacobian under test)
//   - on SMOOTH (non-degenerate) cases also central-FD-check deriv vs theta,
//     independently validating both AD and closed-form encode the right convention.
//
// Run: node tests/test_hinge_gradient_closedform.mjs   (exit 0 = green)

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  modelFromFold, modelFromCanonical, solve, components, signedDihedral,
  adSignedDihedral, closedFormSignedDihedral,
} from "../webdemo/solver.js";
import { makeMiuraSheet } from "../webdemo/sheetgen.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const DEG = Math.PI / 180;

let failures = 0;
const log = (...a) => console.log(...a);
function check(name, cond, detail) {
  if (cond) { log(`  PASS  ${name}${detail ? "  " + detail : ""}`); }
  else { log(`  FAIL  ${name}${detail ? "  " + detail : ""}`); failures += 1; }
}

// --- compare closed-form vs AD on a single hinge at a given position vector ---
function maxDerivDiff(positions, hinge) {
  const ad = adSignedDihedral(positions, hinge);
  const cf = closedFormSignedDihedral(positions, hinge);
  // node ordering must match (both build faceA,faceB,edge dedup order)
  if (ad.nodes.length !== cf.nodes.length) return { ok: false, why: "node count", thetaDiff: NaN, derivDiff: NaN };
  for (let i = 0; i < ad.nodes.length; i += 1) if (ad.nodes[i] !== cf.nodes[i]) return { ok: false, why: "node order", thetaDiff: NaN, derivDiff: NaN };
  let derivDiff = 0;
  for (let i = 0; i < ad.deriv.length; i += 1) derivDiff = Math.max(derivDiff, Math.abs(ad.deriv[i] - cf.deriv[i]));
  const thetaDiff = Math.abs(ad.theta - cf.theta);
  return { ok: true, thetaDiff, derivDiff, theta: cf.theta, adTheta: ad.theta, nodes: cf.nodes, deriv: cf.deriv };
}

// central finite-difference of theta wrt each touched dof -> compare to closed-form deriv
function fdDerivDiff(positions, hinge, h = 1e-6) {
  const cf = closedFormSignedDihedral(positions, hinge);
  let worst = 0;
  for (let k = 0; k < cf.nodes.length; k += 1) {
    const node = cf.nodes[k];
    for (let axis = 0; axis < 3; axis += 1) {
      const idx = 3 * node + axis;
      const save = positions[idx];
      positions[idx] = save + h;
      const tp = signedDihedral(positions, hinge.faceA, hinge.faceB, hinge.edge);
      positions[idx] = save - h;
      const tm = signedDihedral(positions, hinge.faceA, hinge.faceB, hinge.edge);
      positions[idx] = save;
      // unwrap the +-pi seam so FD across the branch cut doesn't blow up
      let d = tp - tm;
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      const fd = d / (2 * h);
      worst = Math.max(worst, Math.abs(fd - cf.deriv[3 * k + axis]));
    }
  }
  return worst;
}

// ============================ synthetic edge cases ============================
// generic 4-node hinge: edge nodes 0,1 ; apex of faceA = 2 ; apex of faceB = 3
const HINGE = { faceA: [0, 1, 2], faceB: [0, 1, 3], edge: [0, 1], kind: "crease", restAngle: 0, stiffness: 1 };

log("[1] synthetic edge cases (closed-form == AD)");

// (A) folded — a clear tent dihedral, fully smooth
{
  const p = new Float64Array([0, 0, 0, 1, 0, 0, 0.4, 0.9, 0.5, 0.4, -0.9, 0.5]);
  const r = maxDerivDiff(p, HINGE);
  const fd = fdDerivDiff(p, HINGE);
  check("A folded  closed==AD theta", r.ok && r.thetaDiff < 1e-12, `dθ=${r.thetaDiff.toExponential(2)} θ=${(r.theta / DEG).toFixed(2)}°`);
  check("A folded  closed==AD deriv", r.ok && r.derivDiff < 1e-9, `max|Δ|=${r.derivDiff.toExponential(2)}`);
  check("A folded  FD validates deriv", fd < 1e-5, `max|fd-cf|=${fd.toExponential(2)}`);
}

// (B) near-flat — faces almost coplanar, theta ~ 0, c_raw -> 1 (clamp may bite)
{
  const p = new Float64Array([0, 0, 0, 1, 0, 0, 0.4, 0.9, 5e-8, 0.4, -0.9, -5e-8]);
  const r = maxDerivDiff(p, HINGE);
  const fd = fdDerivDiff(p, HINGE);
  check("B near-flat  closed==AD theta", r.ok && r.thetaDiff < 1e-12, `dθ=${r.thetaDiff.toExponential(2)} θ=${(r.theta / DEG).toExponential(2)}°`);
  check("B near-flat  closed==AD deriv", r.ok && r.derivDiff < 1e-7, `max|Δ|=${r.derivDiff.toExponential(2)}`);
  check("B near-flat  FD validates deriv", fd < 1e-3, `max|fd-cf|=${fd.toExponential(2)}`);
}

// (C) degenerate normal — faceA collinear so LA <= EPS (adUnit len<=EPS -> 0).
// node2 y-offset 1e-13 makes |cross(uA,vA)| ~ 1e-13 < EPS=1e-12 => the whole
// dihedral collapses (n1=0 => denom=0) and BOTH AD and closed-form return θ=0
// with zero gradient. Verifies the guard propagation is identical, not just the
// happy path.  (1e-10 here would give LA=1e-10 > EPS = a finite huge gradient,
// which also matches AD but does not exercise the len<=EPS branch.)
{
  const p = new Float64Array([0, 0, 0, 1, 0, 0, 0.5, 1e-13, 0, 0.4, -0.9, 0.5]);
  const r = maxDerivDiff(p, HINGE);
  check("C degen-normal  closed==AD theta", r.ok && r.thetaDiff < 1e-12, `dθ=${r.thetaDiff.toExponential(2)}`);
  check("C degen-normal  closed==AD deriv", r.ok && r.derivDiff < 1e-9, `max|Δ|=${r.derivDiff.toExponential(2)}`);
  // explicit: face-A nodes (0,1,2) get exactly zero gradient when the normal degenerates
  let faceAmax = 0;
  if (r.ok) for (const k of [0, 1, 2]) for (let a = 0; a < 3; a += 1) faceAmax = Math.max(faceAmax, Math.abs(r.deriv[3 * k + a]));
  check("C degen-normal  faceA contrib == 0", r.ok && faceAmax === 0, `max|gA|=${faceAmax}`);
}

// (D) clamp boundary — node3 placed in faceA's plane so faceB has the SAME unit
// normal => dot(n1,n2)=1 exactly => adClampUnit freezes c (dc=0). denom=c^2=1>EPS
// so the gradient is the c*dy term only; closed-form must drop the -y*dc term
// identically. faceA plane normal=(0,-0.6,0.8): -0.6y+0.8z=0 => z=0.75y;
// node3=(0.3,1.6,1.2) satisfies it (z=0.75*1.6).
{
  const p = new Float64Array([0, 0, 0, 1, 0, 0, 0.3, 0.8, 0.6, 0.3, 1.6, 1.2]);
  const ad = adSignedDihedral(p, HINGE);
  const r = maxDerivDiff(p, HINGE);
  const cRaw = (() => {
    // recompute dot(n1,n2) to confirm the clamp actually engages
    const n = (f) => {
      const a = [p[3 * f[0]], p[3 * f[0] + 1], p[3 * f[0] + 2]];
      const b = [p[3 * f[1]], p[3 * f[1] + 1], p[3 * f[1] + 2]];
      const c = [p[3 * f[2]], p[3 * f[2] + 1], p[3 * f[2] + 2]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const L = Math.hypot(...m); return [m[0] / L, m[1] / L, m[2] / L];
    };
    const n1 = n(HINGE.faceA); const n2 = n(HINGE.faceB);
    return n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
  })();
  check("D clamp  |cos|>=1 engaged", Math.abs(cRaw) >= 1.0 || Math.abs(cRaw - 1) < 1e-12, `cos=${cRaw.toFixed(15)}`);
  check("D clamp  closed==AD theta", r.ok && r.thetaDiff < 1e-12, `dθ=${r.thetaDiff.toExponential(2)} θ=${ad.theta}`);
  check("D clamp  closed==AD deriv", r.ok && r.derivDiff < 1e-9, `max|Δ|=${r.derivDiff.toExponential(2)}`);
}

// (E) anti-parallel / flat-fold seam — theta near +-pi (wrap boundary). The
// driver of branchId flips. Ensure closed==AD right at the |theta|->180 seam.
{
  const p = new Float64Array([0, 0, 0, 1, 0, 0, 0.4, 0.9, 0.02, 0.4, 0.9, -0.02]);
  const r = maxDerivDiff(p, HINGE);
  check("E flat-fold seam  closed==AD theta", r.ok && r.thetaDiff < 1e-12, `θ=${(r.theta / DEG).toFixed(3)}° dθ=${r.thetaDiff.toExponential(2)}`);
  check("E flat-fold seam  closed==AD deriv", r.ok && r.derivDiff < 1e-8, `max|Δ|=${r.derivDiff.toExponential(2)}`);
}

// ====================== real models: every hinge (non-vacuous) ===============
// reuse the consistent 6x6 Miura build (same helpers as the profile harness)
function classifySheetHinges(model) {
  const p0 = model.positions0; let maxDy = 0;
  for (const h of model.hinges) { if (h.kind === "facet_bend") continue; maxDy = Math.max(maxDy, Math.abs(p0[3 * h.edge[0] + 1] - p0[3 * h.edge[1] + 1])); }
  const t = Math.max(1e-6, maxDy * 0.5);
  return model.hinges.map((h) => { if (h.kind === "facet_bend") return "facet"; const dy = Math.abs(p0[3 * h.edge[0] + 1] - p0[3 * h.edge[1] + 1]); return dy < t ? "axial" : "zigzag"; });
}
function fkGenModel(model, fam, p, full) {
  return { ...model, hinges: model.hinges.map((h, i) => { const f = fam[i]; if (f === "axial") { const s = Math.sign(h.restAngle || 1); return { ...h, restAngle: s * Math.abs(full) * p, stiffness: 50 }; } if (f === "zigzag") return { ...h, restAngle: 0, stiffness: 0.05 }; return { ...h, restAngle: 0, stiffness: 5 }; }) };
}
function generateFkFold(model, fam, full, steps = 30) {
  let pos = new Float64Array(model.positions0);
  for (let s = 1; s <= steps; s += 1) { const p = s / steps; const r = solve(fkGenModel(model, fam, p, full), { initialPositions: pos, fixedDofs: [0, 1, 2], maxIterations: s === steps ? 300 : 120, tolerance: 1e-11, stepSize: 0.1 }); pos = new Float64Array(r.positions); }
  return pos;
}
function consistent(model, coords) {
  return { ...model, positions0: new Float64Array(model.positions0), bars: model.bars.map((b) => ({ ...b })), hinges: model.hinges.map((h) => ({ ...h, edge: h.edge.slice(), faceA: h.faceA.slice(), faceB: h.faceB.slice(), restAngle: signedDihedral(coords, h.faceA, h.faceB, h.edge) })) };
}
function buildMiura(rows, cols, full = 120) {
  const sheet = makeMiuraSheet({ rows, cols, a: 20, b: 30, angleDeg: 60, restAngleDeg: 1.0 });
  const flat = modelFromFold(sheet, { axialStiffness: 30, creaseStiffness: 0.8, facetStiffness: 0.8 });
  const fam = classifySheetHinges(flat);
  let coords = generateFkFold(flat, fam, full * DEG);
  let model = consistent(flat, coords);
  for (let k = 0; k < 16; k += 1) { const c = components(model, coords); if (c.axial + c.crease + c.facet_bend < 3e-4) break; const r = solve(model, { initialPositions: coords, fixedDofs: [0, 1, 2], maxIterations: 2000, tolerance: 1e-12, stepSize: 0.15 }); coords = new Float64Array(r.positions); model = consistent(flat, coords); }
  return { model, coords };
}

function sweepModel(label, model, coords, derivTol, thetaTol, kinds) {
  let worstDeriv = 0; let worstTheta = 0; let worstHinge = -1; let n = 0;
  model.hinges.forEach((hinge, i) => {
    const r = maxDerivDiff(coords, hinge);
    if (!r.ok) { check(`${label} hinge#${i} node-order`, false, r.why); return; }
    n += 1;
    if (r.derivDiff > worstDeriv) { worstDeriv = r.derivDiff; worstHinge = i; }
    worstTheta = Math.max(worstTheta, r.thetaDiff);
  });
  const counts = {};
  model.hinges.forEach((h) => { counts[h.kind] = (counts[h.kind] || 0) + 1; });
  check(`${label} all ${n} hinges closed==AD theta`, worstTheta < thetaTol, `max dθ=${worstTheta.toExponential(2)}`);
  check(`${label} all ${n} hinges closed==AD deriv`, worstDeriv < derivTol, `max|Δ|=${worstDeriv.toExponential(2)} @#${worstHinge}  kinds=${JSON.stringify(counts)}`);
}

log("[2] real 6x6 Miura, folded — every hinge");
{
  const { model, coords } = buildMiura(6, 6, 120);
  sweepModel("Miura6x6", model, coords, 1e-7, 1e-12);
}

log("[3] real Kresling (playground), deployed + pushed — every hinge");
{
  const payload = JSON.parse(readFileSync(join(root, "webdemo/data/playground_kresling.json"), "utf8"));
  const model = modelFromCanonical(payload.model);
  // deployed
  sweepModel("Kresling-deployed", model, new Float64Array(model.positions0), 1e-7, 1e-12);
  // pushed toward the barrier (top ring down) — a folded-ish generic state
  const pushed = new Float64Array(model.positions0);
  for (let nd = 6; nd <= 11; nd += 1) pushed[3 * nd + 2] -= 8;
  const relaxed = solve(model, { initialPositions: pushed, fixedNodes: [0, 1, 2, 3, 4, 5], maxIterations: 4000, tolerance: 1e-10, stepSize: 0.05 });
  sweepModel("Kresling-pushed", model, new Float64Array(relaxed.positions), 1e-7, 1e-12);
}

log("");
if (failures === 0) { log(`ALL GREEN — closed-form hinge gradient == AD oracle across folded/near-flat/near-degenerate/seam + real Miura+Kresling hinges`); process.exit(0); }
else { log(`${failures} CHECK(S) FAILED`); process.exit(1); }
