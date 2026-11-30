// test_dynamics_smoke.mjs — phase1 hard gate for the dynamic-relaxation backbone.
//
// Gates (SPEC_A-dyn / plan §8):
//   G1 Miura >=6x6: generic dynamic drive reaches the rigid Miura fold from flat
//      (energy~0, max crease residual ~0, bars unstretched, footprint == FK oracle).
//      No large inconsistent-target stall. Contrast: static solve() from flat STALLS at 6x6.
//   G2 single degree-4 vertex (non-Miura): drive from flat across the singularity to
//      energy~0 on the Miura branch (not the book-fold degeneracy).
//   G3 seam_cylinder (welded closed surface): backbone preserves the energy~0 welded
//      equilibrium (no spurious energy injection).
//   G4 branch symmetry: recomputed dihedral sign == target sign (gauge-mirror assert).
//   G5 seed determinism: replay reproduces coords to bit/replayTol (same model).
//   G6 seed qualification (SEAM2 B): coherent seed reaches the design branch (branchId
//      == FK) and is fraction- AND sign-invariant (monostable: rests fix the branch, not
//      the seed). 2-energy-0-branch Waitukaitis I/II selection = §7 bistability (deferred).
//   G7 replay falsification (SEED-1/2 teeth): lightweight re-derivation loud-throws on a
//      changed anchor/generator; the default vector-saving path is robust (re-applies).
//
// Run:  node tests/test_dynamics_smoke.mjs   (writes frames JSON into the latest
//       runs/tmp_a-dyn_* dir for the render self-view step).

import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  modelFromCanonical, modelFromFold, solve, components, barStrains,
  signedDihedral, wrappedAngleDiff, unflattenPositions,
} from "../webdemo/solver.js";
import { makeMiuraSheet } from "../webdemo/sheetgen.js";
import { relax, replay, creaseResiduals, branchId, buildSeed, CURRENT_GENERATOR } from "../webdemo/dynamics.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const DEG = Math.PI / 180;
const runDir = process.env.A_DYN_RUNDIR || join(root, "runs", "tmp_a-dyn_smoke");
if (!existsSync(runDir)) mkdirSync(runDir, { recursive: true });

// ---------------------------------------------------------------------------
// Helpers replicated (with citation) from playground_worker.js so the test builds a
// GEOMETRICALLY-CONSISTENT target whose rigid fold is the energy~0 equilibrium. The
// dynamics backbone (webdemo/dynamics.mjs) reads none of this — it only consumes the
// gradient. The test is allowed to construct models any way it likes.
// ---------------------------------------------------------------------------

// worker classifySheetHinges: axial (same-row, |dy|~0) vs zigzag (cross-row) vs facet.
function classifySheetHinges(model) {
  const p0 = model.positions0;
  let maxDy = 0;
  for (const h of model.hinges) {
    if (h.kind === "facet_bend") continue;
    maxDy = Math.max(maxDy, Math.abs(p0[3 * h.edge[0] + 1] - p0[3 * h.edge[1] + 1]));
  }
  const threshold = Math.max(1e-6, maxDy * 0.5);
  return model.hinges.map((h) => {
    if (h.kind === "facet_bend") return "facet";
    const dy = Math.abs(p0[3 * h.edge[0] + 1] - p0[3 * h.edge[1] + 1]);
    return dy < threshold ? "axial" : "zigzag";
  });
}

// worker fkGenerationModel: axial creases driven stiff to rho_axial*p; zigzag+facet soft.
function fkGenerationModel(model, families, p, fullRestAxialRad) {
  return {
    ...model,
    hinges: model.hinges.map((h, i) => {
      const fam = families[i];
      if (fam === "axial") {
        const sign = Math.sign(h.restAngle || 1);
        return { ...h, restAngle: sign * Math.abs(fullRestAxialRad) * p, stiffness: 50.0 };
      }
      if (fam === "zigzag") return { ...h, restAngle: 0.0, stiffness: 0.05 };
      return { ...h, restAngle: 0.0, stiffness: 5.0 };
    }),
  };
}

// worker generateFkFold: axial-led incremental warm-start relaxation flat->targetP.
function generateFkFold(model, families, fullRestAxialRad, steps = 30) {
  let pos = new Float64Array(model.positions0);
  for (let s = 1; s <= steps; s += 1) {
    const p = s / steps;
    const gen = fkGenerationModel(model, families, p, fullRestAxialRad);
    const r = solve(gen, { initialPositions: pos, fixedDofs: [0, 1, 2], maxIterations: s === steps ? 300 : 120, tolerance: 1e-11, stepSize: 0.1 });
    pos = new Float64Array(r.positions);
  }
  return pos;
}

// Set EVERY hinge rest (crease AND facet) = realised dihedral in `coords`, so `coords`
// has zero crease/facet energy by construction (worker's "read realised dihedral and
// use as LIVE rest" step, extended to facets so bent panels don't leave residual).
function consistentTargetModel(model, coords) {
  return {
    ...model,
    positions0: new Float64Array(model.positions0),
    bars: model.bars.map((b) => ({ ...b })),
    hinges: model.hinges.map((h) => {
      const base = { ...h, edge: h.edge.slice(), faceA: h.faceA.slice(), faceB: h.faceB.slice() };
      return { ...base, restAngle: signedDihedral(coords, h.faceA, h.faceB, h.edge) };
    }),
  };
}

// Build a geometrically-consistent Miura whose rigid fold is an (essentially) zero-
// energy equilibrium: axial-led generation, then a fixed point of [read rest = realised
// dihedral -> polish with solve()] which drives the residual bar strain toward 0.
function buildConsistentMiura(rows, cols, fullAxialDeg = 120) {
  const sheet = makeMiuraSheet({ rows, cols, a: 20, b: 30, angleDeg: 60, restAngleDeg: 1.0 });
  const flatModel = modelFromFold(sheet, { axialStiffness: 30, creaseStiffness: 0.8, facetStiffness: 0.8 });
  const families = classifySheetHinges(flatModel);
  let coords = generateFkFold(flatModel, families, fullAxialDeg * DEG);
  let model = consistentTargetModel(flatModel, coords);
  let energyTotal = Infinity;
  for (let k = 0; k < 16; k += 1) {
    const c = components(model, coords);
    energyTotal = c.axial + c.crease + c.facet_bend;
    if (energyTotal < 3e-4) break;
    const r = solve(model, { initialPositions: coords, fixedDofs: [0, 1, 2], maxIterations: 2000, tolerance: 1e-12, stepSize: 0.15 });
    coords = new Float64Array(r.positions);
    model = consistentTargetModel(flatModel, coords);
  }
  const c = components(model, coords);
  return { sheet, flatModel, families, model, fkCoords: coords, fkEnergy: c.axial + c.crease + c.facet_bend };
}

// A single degree-4 vertex has 1 fold DOF but the preset stores 4 independent dihedral
// rests (72/140/-140/-72) => over-constrained, no energy-0 embedding. Build a
// GEOMETRICALLY-CONSISTENT target by 1-DOF continuation: drive the largest crease
// incrementally (others soft), then fixed-point [read realised rest -> polish], so the
// rigid Miura-vertex fold IS the energy-0 equilibrium. Returns { model, fkCoords }.
function buildConsistentVertex(base, driveFullDeg = 110) {
  const flat = new Float64Array(base.positions0);
  let di = -1, mx = 0;
  base.hinges.forEach((h, i) => { if (h.kind !== "facet_bend" && Math.abs(h.restAngle) > mx) { mx = Math.abs(h.restAngle); di = i; } });
  const sign = Math.sign(base.hinges[di].restAngle || 1);
  const full = driveFullDeg * DEG * sign;
  let coords = new Float64Array(flat);
  const STEPS = 20;
  for (let s = 1; s <= STEPS; s += 1) {
    const p = s / STEPS;
    const gen = {
      ...base,
      hinges: base.hinges.map((h, i) => {
        if (i === di) return { ...h, restAngle: full * p, stiffness: 50 };
        if (h.kind === "facet_bend") return { ...h, restAngle: 0, stiffness: 5 };
        return { ...h, restAngle: 0, stiffness: 0.05 };
      }),
    };
    const r = solve(gen, { initialPositions: coords, fixedDofs: [0, 1, 2], maxIterations: s === STEPS ? 200 : 100, tolerance: 1e-11, stepSize: 0.1 });
    coords = new Float64Array(r.positions);
  }
  let model = consistentTargetModel(base, coords);
  for (let k = 0; k < 12; k += 1) {
    const cc = components(model, coords);
    if (cc.axial + cc.crease + cc.facet_bend < 1e-4) break;
    const r = solve(model, { initialPositions: coords, fixedDofs: [0, 1, 2], maxIterations: 1500, tolerance: 1e-12, stepSize: 0.15 });
    coords = new Float64Array(r.positions);
    model = consistentTargetModel(base, coords);
  }
  const c = components(model, coords);
  return { model, fkCoords: coords, fkEnergy: c.axial + c.crease + c.facet_bend };
}

// Coherent fold seed: push each crease's two facet-apex nodes in z by sign(rest)*amp,
// biasing the fold direction from the design's M/V pattern (deterministic, recordable).
function apexSeedVector(model, fraction) {
  let shortest = Infinity;
  for (const b of model.bars) shortest = Math.min(shortest, b.length0);
  const amp = fraction * shortest;
  const v = new Float64Array(model.nodeCount * 3);
  for (const h of model.hinges) {
    if (h.kind === "facet_bend") continue;
    const s = Math.sign(h.restAngle || 1);
    for (const f of [h.faceA, h.faceB]) for (const nd of f) if (!h.edge.includes(nd)) v[3 * nd + 2] += s * amp;
  }
  return v;
}

// Kabsch RMS between two coordinate sets (rigid-aligned) — footprint comparison that
// is invariant to the rigid-body freedom the dynamic driver leaves unconstrained.
function kabschRms(aFlat, bFlat) {
  const n = aFlat.length / 3;
  const A = [], B = [];
  let ca = [0, 0, 0], cb = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    A.push([aFlat[3 * i], aFlat[3 * i + 1], aFlat[3 * i + 2]]);
    B.push([bFlat[3 * i], bFlat[3 * i + 1], bFlat[3 * i + 2]]);
    for (let d = 0; d < 3; d++) { ca[d] += A[i][d] / n; cb[d] += B[i][d] / n; }
  }
  for (let i = 0; i < n; i++) for (let d = 0; d < 3; d++) { A[i][d] -= ca[d]; B[i][d] -= cb[d]; }
  // covariance H = A^T B
  const H = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) H[r][c] += A[i][r] * B[i][c];
  // polar decomposition via Jacobi on H^T H is overkill; use iterative Kabsch through SVD-free
  // Newton-Schulz orthogonalisation of H -> R (good enough for an RMS gate).
  let R = H.map((row) => row.slice());
  for (let it = 0; it < 30; it++) {
    // R <- 0.5 (R + (R^-T)) ; compute inverse-transpose via adjugate
    const inv = invTranspose3(R);
    if (!inv) break;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) R[r][c] = 0.5 * (R[r][c] + inv[r][c]);
  }
  let s = 0;
  for (let i = 0; i < n; i++) {
    const rb = [0, 0, 0];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) rb[r] += R[r][c] * B[i][c];
    for (let d = 0; d < 3; d++) s += (A[i][d] - rb[d]) ** 2;
  }
  return Math.sqrt(s / n);
}

function invTranspose3(M) {
  const a = M[0][0], b = M[0][1], c = M[0][2];
  const d = M[1][0], e = M[1][1], f = M[1][2];
  const g = M[2][0], h = M[2][1], i = M[2][2];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-18) return null;
  const inv = [
    [(e * i - f * h), (c * h - b * i), (b * f - c * e)],
    [(f * g - d * i), (a * i - c * g), (c * d - a * f)],
    [(d * h - e * g), (b * g - a * h), (a * e - b * d)],
  ].map((row) => row.map((v) => v / det));
  // inverse-transpose
  return [[inv[0][0], inv[1][0], inv[2][0]], [inv[0][1], inv[1][1], inv[2][1]], [inv[0][2], inv[1][2], inv[2][2]]];
}

function bbox(flat) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < flat.length / 3; i++) for (let d = 0; d < 3; d++) {
    lo[d] = Math.min(lo[d], flat[3 * i + d]); hi[d] = Math.max(hi[d], flat[3 * i + d]);
  }
  return [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
}

function maxAbsBarStrain(model, coords) {
  let m = 0; for (const s of barStrains(model, coords)) m = Math.max(m, Math.abs(s)); return m;
}

function loadPreset(name) {
  const d = JSON.parse(readFileSync(join(root, "webdemo", "data", `${name}.json`), "utf8"));
  return modelFromCanonical(d.model);
}

// MV-coherent z seed for a Miura sheet: deterministic, derived from design (the (r+c)
// parity that defines mountain/valley), NOT from the solved answer. Recordable per SEAM2.
function miuraSeedVector(sheet, model, fraction) {
  const ids = sheet.x_origami_design_vertex_ids; // v_r{r}_c{c}
  const o2c = model.originalToCanonical;
  let shortest = Infinity;
  for (const b of model.bars) shortest = Math.min(shortest, b.length0);
  const amp = fraction * shortest;
  const vec = new Float64Array(model.nodeCount * 3);
  ids.forEach((id, orig) => {
    const m = /v_r(\d+)_c(\d+)$/.exec(id);
    if (!m) return;
    const parity = (Number(m[1]) + Number(m[2])) % 2 === 0 ? 1 : -1;
    const canon = o2c[orig];
    vec[3 * canon + 2] = parity * amp; // z offset
  });
  return vec;
}

// ===========================================================================
const report = { gates: {}, frames: {} };

// --- G1: Miura 6x6 generic dynamic drive vs static stall ---
function gateMiura(rows, cols) {
  const built = buildConsistentMiura(rows, cols, 120);
  const { sheet, flatModel, model, fkCoords } = built;
  const fkE = built.fkEnergy;

  const flat = new Float64Array(flatModel.positions0);
  const seedVec = miuraSeedVector(sheet, model, 0.01);

  // dynamic drive from flat
  const dyn = relax(model, {
    initialPositions: flat,
    fixedDofs: [0, 1, 2],
    seed: { id: 1, kind: "displacement", vector: seedVec },
    damping: "viscous", viscous: 0.5, dtSafety: 0.5,
    gradTol: 1e-6, keTol: 1e-9, maxIterations: 40000,
  });

  // INFORMATIONAL contrast A: static descent on the *consistent* target. On a
  // geometrically-consistent model the rigid fold is a true energy min, so static
  // descent from flat also reaches it (this is NOT where dynamic uniquely wins — see
  // the single-vertex pitchfork gate and the inconsistent-drive reproduction below).
  const stat = solve(model, { initialPositions: flat, fixedDofs: [0, 1, 2], maxIterations: 4000, tolerance: 1e-9, stepSize: 0.2 });
  const statRes = creaseResiduals(model, stat.positions);
  let statMax = 0; for (const r of statRes) statMax = Math.max(statMax, r.absResidualDeg);

  // INFORMATIONAL contrast B: reproduce the documented incompatible-target stall. The
  // generic platform's NAIVE drive scales every crease by one progress (restAngle*p),
  // which is geometrically inconsistent for a Miura (the two families do not co-scale),
  // so static descent from flat jams partway. We build that inconsistent uniform-target
  // model (axial & zigzag both at +-fullAxial) and record the static stall residual.
  const uniformModel = {
    ...flatModel,
    positions0: new Float64Array(flatModel.positions0),
    bars: flatModel.bars.map((b) => ({ ...b })),
    hinges: flatModel.hinges.map((h) => {
      const base = { ...h, edge: h.edge.slice(), faceA: h.faceA.slice(), faceB: h.faceB.slice() };
      if (h.kind === "facet_bend") return { ...base, restAngle: 0.0 };
      return { ...base, restAngle: Math.sign(h.restAngle || 1) * 120 * DEG };
    }),
  };
  const statUni = solve(uniformModel, { initialPositions: flat, fixedDofs: [0, 1, 2], maxIterations: 4000, tolerance: 1e-9, stepSize: 0.2 });
  let statUniMax = 0; for (const r of creaseResiduals(uniformModel, statUni.positions)) statUniMax = Math.max(statUniMax, r.absResidualDeg);

  const footFK = bbox(fkCoords), footDyn = bbox(dyn.positions), footFlat = bbox(flat);
  const kab = kabschRms(fkCoords, dyn.positions);
  const charLen = Math.max(...footFlat);

  const g = {
    rows, cols, nodes: model.nodeCount, hinges: model.hinges.length,
    fk_equilibrium_energy: fkE,
    dyn_energy: dyn.energy, dyn_maxResidualDeg: dyn.maxResidualDeg, dyn_meanResidualDeg: dyn.meanResidualDeg,
    dyn_maxBarStrain: dyn.maxBarStrain, dyn_converged: dyn.converged, dyn_iterations: dyn.iterations,
    dyn_gradientSource: dyn.gradientSource, dt: dyn.dt,
    static_consistent_maxResidualDeg: statMax, static_consistent_iterations: stat.iterations,
    static_uniformDrive_maxResidualDeg: statUniMax,
    footprint_FK: footFK, footprint_dyn: footDyn, footprint_flat: footFlat,
    kabsch_rms: kab, kabsch_rms_rel: kab / charLen,
  };
  report.gates[`miura_${rows}x${cols}`] = g;

  // frames for render self-view
  report.frames[`miura_${rows}x${cols}`] = {
    flat: unflattenPositions(flat), folded: unflattenPositions(dyn.positions), fk: unflattenPositions(fkCoords),
    bars: model.bars.map((b) => [b.i, b.j]),
    creases: model.hinges.filter((h) => h.kind !== "facet_bend").map((h) => ({ edge: h.edge, rest: h.restAngle, mv: h.restAngle < 0 ? "M" : "V" })),
  };

  // assertions
  assert.ok(Math.abs(fkE) < 1e-3, `FK fold is not a zero-energy equilibrium of consistent model: ${fkE}`);
  assert.ok(dyn.maxResidualDeg < 2.0, `dynamic crease residual too high (inconsistent-target stall?): ${dyn.maxResidualDeg.toFixed(2)} deg`);
  assert.ok(dyn.energy < 1e-2, `dynamic energy not ~0: ${dyn.energy}`);
  assert.ok(dyn.maxBarStrain < 1e-2, `dynamic bars stretched: ${dyn.maxBarStrain}`);
  assert.ok(g.kabsch_rms_rel < 5e-3, `dynamic footprint != FK (kabsch rms rel ${g.kabsch_rms_rel})`);
  // dynamic reaches the SAME branch as the FK reference (branch-id = dihedral sign
  // pattern; the discrete basin discriminator, robust near bifurcation).
  g.branchId_dyn = branchId(dyn.positions, model);
  g.branchId_FK = branchId(fkCoords, model);
  assert.equal(g.branchId_dyn, g.branchId_FK, `dynamic reached a different branch than FK (${g.branchId_dyn} vs ${g.branchId_FK})`);
  // the sheet actually folded (z grew to ~FK depth; not flat)
  assert.ok(footDyn[2] > 0.5 * footFK[2], `dynamic did not fold to FK depth (z ${footDyn[2].toFixed(1)} vs FK ${footFK[2].toFixed(1)})`);
  assert.ok(footDyn[0] < 0.85 * footFlat[0], `in-plane footprint did not shrink (x ${footDyn[0].toFixed(1)} vs flat ${footFlat[0].toFixed(1)})`);
  // The NAIVE generic drive (inconsistent uniform rest*p) still stalls. Canonical
  // face ordering removes a historical sign error that inflated this contrast from
  // about 21° to 132°; require a material residual and a clear loss versus dynamics.
  assert.ok(
    statUniMax > 10 && statUniMax > 10 * dyn.maxResidualDeg,
    `uniform-drive static stall not reproduced (${statUniMax.toFixed(1)} deg) — motivation regression`,
  );
  return g;
}

// --- G2 single vertex / G3 seam cylinder energy~0 ---
function gateNonMiura() {
  // single degree-4 vertex: build a geometrically-consistent (1-DOF) target so an
  // energy-0 fold exists, then drive from flat across the pitchfork singularity.
  const base = loadPreset("playground_m1_single_vertex");
  const { model: sv, fkCoords: svFk, fkEnergy: svFkE } = buildConsistentVertex(base, 110);
  const svFlat = new Float64Array(sv.positions0);
  const svDyn = relax(sv, {
    initialPositions: svFlat, fixedDofs: [0, 1, 2],
    seed: { id: 1, kind: "displacement", vector: apexSeedVector(sv, 0.05) },
    damping: "viscous", viscous: 0.25, dtSafety: 0.5, gradTol: 1e-6, keTol: 1e-9, maxIterations: 40000,
  });
  // static contrast: from exactly flat the vertex sits on a pitchfork singularity;
  // strict descent cannot leave it onto the fold branch (book-fold degeneracy). This is
  // the genuine dynamic-only win (momentum overshoots the saddle). The static result on
  // the SAME consistent model is recorded for contrast.
  const svStat = solve(sv, { initialPositions: new Float64Array(svFlat), fixedDofs: [0, 1, 2], maxIterations: 8000, tolerance: 1e-9, stepSize: 0.2 });
  let svStatRes = 0; for (const r of creaseResiduals(sv, svStat.positions)) svStatRes = Math.max(svStatRes, r.absResidualDeg);
  report.gates.single_vertex = {
    nodes: sv.nodeCount, fk_equilibrium_energy: svFkE,
    energy: svDyn.energy, maxResidualDeg: svDyn.maxResidualDeg,
    maxBarStrain: svDyn.maxBarStrain, converged: svDyn.converged, iterations: svDyn.iterations,
    static_energy: svStat.energy, static_maxResidualDeg: svStatRes,
  };
  report.frames.single_vertex = {
    flat: unflattenPositions(svFlat), folded: unflattenPositions(svDyn.positions), fk: unflattenPositions(svFk),
    bars: sv.bars.map((b) => [b.i, b.j]),
    creases: sv.hinges.filter((h) => h.kind !== "facet_bend").map((h) => ({ edge: h.edge, rest: h.restAngle, mv: h.restAngle < 0 ? "M" : "V" })),
  };
  assert.ok(Math.abs(svFkE) < 1e-3, `consistent vertex FK fold not energy-0: ${svFkE}`);
  assert.ok(svDyn.energy < 5e-2, `single vertex energy not ~0 (book-fold trap?): ${svDyn.energy}`);
  assert.ok(svDyn.maxResidualDeg < 5.0, `single vertex residual too high: ${svDyn.maxResidualDeg.toFixed(2)}`);
  // dynamic must clearly beat static (dynamic reaches energy~0; static stays trapped)
  assert.ok(svDyn.energy < 0.5 * svStat.energy + 1e-3,
    `single vertex: dynamic did not clearly beat static (dynE ${svDyn.energy.toExponential(2)} vs statE ${svStat.energy.toExponential(2)})`);

  // seam cylinder: welded closed surface already at energy~0 -> backbone must preserve it
  const sc = loadPreset("playground_seam_cylinder");
  const scDyn = relax(sc, { fixedDofs: [0, 1, 2], seed: { kind: "none" }, damping: "viscous", viscous: 0.6, dtSafety: 0.5, gradTol: 1e-6, keTol: 1e-10, maxIterations: 20000 });
  report.gates.seam_cylinder = {
    nodes: sc.nodeCount, energy: scDyn.energy, maxBarStrain: scDyn.maxBarStrain,
    converged: scDyn.converged, iterations: scDyn.iterations,
  };
  assert.ok(scDyn.energy < 1e-3, `seam cylinder energy not preserved ~0: ${scDyn.energy}`);
  assert.ok(scDyn.maxBarStrain < 1e-3, `seam cylinder bars stressed: ${scDyn.maxBarStrain}`);
}

// --- G4 branch symmetry assert (recomputed dihedral sign == target sign) ---
function gateBranchSymmetry() {
  const g = report.gates.miura_6x6;
  // already implicit in residual~0 (theta ~ rest, same sign). Make it explicit on frames:
  const fr = report.frames.miura_6x6;
  const folded = fr.folded;
  const flatF = new Float64Array(folded.length * 3);
  folded.forEach((p, i) => { flatF[3 * i] = p[0]; flatF[3 * i + 1] = p[1]; flatF[3 * i + 2] = p[2]; });
  let mismatches = 0, checked = 0;
  // rebuild model to recompute dihedral
  const { model } = buildConsistentMiura(6, 6, 120);
  for (const h of model.hinges) {
    if (h.kind === "facet_bend") continue;
    if (Math.abs(h.restAngle) < 5 * DEG) continue; // skip near-flat (smoothing) creases
    const theta = signedDihedral(flatF, h.faceA, h.faceB, h.edge);
    checked += 1;
    if (Math.sign(theta) !== Math.sign(h.restAngle)) mismatches += 1;
  }
  report.gates.branch_symmetry = { checked, mismatches };
  assert.equal(mismatches, 0, `branch symmetry: ${mismatches}/${checked} dihedral signs disagree with target`);
}

// --- G5 seed determinism / replay ---
function gateReplay() {
  const sv = loadPreset("playground_m1_single_vertex");
  const flat = new Float64Array(sv.positions0);
  // determinism holds at any iteration count — cap low for speed (id-based z-nudge seed,
  // record.vector=null, so replay regenerates the SAME pattern from id: tests cond. v).
  const opts = { initialPositions: flat, fixedDofs: [0, 1, 2], damping: "viscous", viscous: 0.4, dtSafety: 0.5, gradTol: 1e-6, keTol: 1e-9, maxIterations: 3000 };
  const a = relax(sv, { ...opts, seed: { id: 7, kind: "z-nudge", fraction: 0.02 } });
  const b = replay(sv, a.seedRecord, opts);
  let maxd = 0; for (let i = 0; i < a.positions.length; i++) maxd = Math.max(maxd, Math.abs(a.positions[i] - b.positions[i]));
  report.gates.replay = { max_coord_diff: maxd, seedRecord: a.seedRecord };
  assert.ok(maxd < 1e-9, `replay not bit-reproducible: max coord diff ${maxd}`);
}

// --- G6 seed qualification (Reviewer-Phys B): the default seed only BREAKS SYMMETRY;
// it must not determine physics. On the monostable rest-spring model the branch is
// fixed by the target dihedral SIGNS, so a coherent seed must (a) reach the design
// branch (branchId == FK), (b) be fraction-invariant across 2-3 decades, (c) be
// SIGN-invariant (flipping the seed does NOT flip the branch — the rests do). The
// genuine 2-energy-0-branch Waitukaitis I/II selection is a §7 bistability feature and
// is NOT realizable in this monostable model (verified: both seed signs converge to the
// same branch); branchId is provided as the shared judge for when §7 lands. ---
function gateSeedQualification() {
  const base = loadPreset("playground_m1_single_vertex");
  const { model, fkCoords } = buildConsistentVertex(base, 110);
  const flat = new Float64Array(model.positions0);
  const fkBranch = branchId(fkCoords, model);
  const runs = [];
  // (b) fraction sweep across decades, (c) both signs
  for (const sign of [1, -1]) for (const frac of [3e-3, 1e-2, 5e-2]) {
    const seedVec = apexSeedVector(model, frac);
    if (sign < 0) for (let i = 0; i < seedVec.length; i += 1) seedVec[i] = -seedVec[i];
    const r = relax(model, {
      initialPositions: flat, fixedDofs: [0, 1, 2],
      seed: { id: sign > 0 ? 1 : 2, kind: "displacement", vector: seedVec },
      damping: "viscous", viscous: 0.25, dtSafety: 0.5, gradTol: 1e-6, keTol: 1e-9, maxIterations: 40000,
    });
    runs.push({ sign, frac, energy: r.energy, branch: branchId(r.positions, model) });
  }
  const branches = new Set(runs.map((x) => x.branch));
  report.gates.seed_qualification = {
    fk_branch: fkBranch, distinct_branches: [...branches], max_energy: Math.max(...runs.map((x) => x.energy)),
    runs: runs.map((x) => ({ sign: x.sign, frac: x.frac, energy: x.energy, branch: x.branch })),
  };
  // (a) every run reaches the design branch (== FK) at energy~0
  for (const x of runs) {
    assert.equal(x.branch, fkBranch, `seed(frac ${x.frac}, sign ${x.sign}) reached branch ${x.branch} != FK ${fkBranch}`);
    assert.ok(x.energy < 5e-2, `seed(frac ${x.frac}, sign ${x.sign}) energy ${x.energy} not ~0`);
  }
  // (b)+(c): fraction and sign do not change the branch (monostable: rests determine it)
  assert.equal(branches.size, 1, `seed magnitude/sign changed the branch (${[...branches].join("|")}) — seed is biasing physics`);
}

// --- G7 replay falsification (SEED-1/SEED-2 teeth): the lightweight (vector-less)
// re-derivation depends on shortest-bar/anchor/generator that the record does NOT carry
// in its vector — so a changed model/anchor or generator MUST loud-throw, never silently
// pick a different basin. The vector-saving (default) path is robust to the same change
// because it re-applies verbatim (no re-derivation). "max diff 0" alone is vacuous; this
// gives it teeth. ---
function gateReplayFalsification() {
  const base = loadPreset("playground_m1_single_vertex");
  const { model } = buildConsistentVertex(base, 110);
  const flat = new Float64Array(model.positions0);
  const fast = { initialPositions: flat, fixedDofs: [0, 1, 2], damping: "viscous", viscous: 0.4, dtSafety: 0.5, maxIterations: 300 };

  // lightweight record (vector:null) — carries id+fraction+axis+generator+inputs fingerprint
  const lite = relax(model, { ...fast, seed: { id: 5, kind: "z-nudge", fraction: 0.02, recordVector: false } }).seedRecord;
  assert.equal(lite.vector, null, "lite record should not carry a vector");

  // (alpha SEED-1): replay the lite record with a DIFFERENT anchor (extra fixed node) =>
  // freeMask fingerprint differs => must loud-throw (would otherwise pick a different basin)
  let threw1 = false;
  try { replay(model, lite, { ...fast, fixedDofs: [0, 1, 2, 12] }); } catch (e) { threw1 = /SEED-1/.test(e.message); }
  assert.ok(threw1, "SEED-1: re-derivation on a changed anchor must throw (silent basin change otherwise)");

  // (alpha2 SEED-2): replay a lite record stamped with an old generator => must loud-throw
  let threw2 = false;
  try { replay(model, { ...lite, generator: "dynamics.mjs@v0" }, { ...fast }); } catch (e) { threw2 = /SEED-2/.test(e.message); }
  assert.ok(threw2, "SEED-2: re-derivation across a generator mismatch must throw");

  // (beta): the DEFAULT record saves the applied vector => replay re-applies verbatim and
  // is robust to the same anchor change (no re-derivation, so SEED-1/2 cannot bite).
  const full = relax(model, { ...fast, seed: { id: 5, kind: "z-nudge", fraction: 0.02 } }).seedRecord;
  assert.ok(Array.isArray(full.vector) && full.vector.length === model.nodeCount * 3, "default record must save vector as a plain array");
  let threwBeta = false;
  try { replay(model, full, { ...fast, fixedDofs: [0, 1, 2, 12] }); } catch (e) { threwBeta = true; }
  assert.ok(!threwBeta, "vector-saved replay must NOT throw on an anchor change (re-applies verbatim)");

  report.gates.replay_falsification = {
    seed1_changed_anchor_throws: threw1, seed2_generator_mismatch_throws: threw2,
    vector_saved_robust: !threwBeta, generator: CURRENT_GENERATOR,
  };
}

// === run ===
gateMiura(6, 6);
gateNonMiura();
gateBranchSymmetry();
gateReplay();
gateSeedQualification();
gateReplayFalsification();

// strip frames out of the console report (keep it short); dump frames to disk for render
writeFileSync(join(runDir, "frames.json"), JSON.stringify(report.frames));
const slim = { gates: report.gates };
writeFileSync(join(runDir, "gate_report.json"), JSON.stringify(slim, null, 2));
console.log(JSON.stringify(slim, null, 2));
console.log("\nALL DYNAMICS GATES PASSED ✓  (frames -> " + join(runDir, "frames.json") + ")");
