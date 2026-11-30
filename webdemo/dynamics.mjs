// dynamics.mjs — CPU velocity-Verlet dynamic relaxation backbone (Track A / A-dyn).
//
// PURPOSE (plan §4, SPEC_A-dyn). The strict-descent static minimiser in solver.js
// (`solve()`) cannot leave the flat singularity (grad approx 0) and cannot climb energy
// barriers, so the generic restAngle*progress drive stalls a Miura sheet near flat
// (~132 deg crease residual at >=5x5). This module folds ANY crease pattern from flat
// to its target rest angles by INERTIAL dynamic relaxation: the momentum of the
// Verlet integrator overshoots the flat saddle, and a damping term then settles onto
// the target equilibrium. One code path drives isolated vertices, sheets and welded
// closed surfaces alike (target-angle continuation).
//
// GRADIENT CONTRACT (SEAM1). Force = -gradient, gradient = +dE/dx (Float64Array(3N),
// full coords incl. fixed DOFs; caller masks fixed DOFs). A-grad delivers
// `analyticGradientFull(model, positions, ext)` in solver.js; until then this module
// transparently falls back to a finite-difference full gradient with the SAME
// signature/sign convention, so the integrator can be written and gated before the
// analytic gradient lands. Swap is a one-line preference (see `pickGradientFn`).
//
// DETERMINISM (SEAM2 seed contract). No Math.random / Date. dt is computed ONCE from
// the model stiffness/mass (deterministic, NOT adaptive per-step). Symmetry breaking
// is a recordable deterministic seed (see buildSeed). Single-threaded CPU Verlet is
// bit-reproducible. Convergence is by tolerance (free-DOF gradient RMS + kinetic
// energy), never by step count; the iteration cap is only a safety guard.
// The optional adaptive-critical damping retunes the velocity-decay coefficient gamma from
// a Rayleigh-quotient omega_min estimate, but gamma is a pure function of the current state
// (fixed FD eps + fixed summation order) and dt itself stays fixed, so bit-replay is preserved.
//
// This module imports ONLY from solver.js and reads NO hinge/bar internals.

import { energy as energyFn } from "./solver.js";
import * as solver from "./solver.js";

// ---------------------------------------------------------------------------
// Gradient source (SEAM1). Prefer the analytic full gradient when A-grad has
// shipped it; otherwise use a finite-difference full gradient with identical
// signature and sign convention (gradient = +dE/dx).
// ---------------------------------------------------------------------------

const FD_EPS = 1.0e-6;

// Finite-difference step for the Rayleigh-quotient omega_min estimate used by the
// adaptive-critical damping (R2-A / L1). Matches SwiftTesla's de-risk estimator exactly.
const RAYLEIGH_EPS = 1.0e-7;

// Finite-difference full gradient: Float64Array(3N), entry 3i+d = dE/d(node i, axis d).
// Central difference, summation order = DOF index order (deterministic). Matches the
// SEAM1 `analyticGradientFull` contract so it is a drop-in fallback.
export function fdGradientFull(model, positions, externalForces = null) {
  const x = Float64Array.from(positions);
  const n = x.length;
  const grad = new Float64Array(n);
  for (let dof = 0; dof < n; dof += 1) {
    const base = x[dof];
    x[dof] = base + FD_EPS;
    const plus = energyFn(model, x, externalForces);
    x[dof] = base - FD_EPS;
    const minus = energyFn(model, x, externalForces);
    x[dof] = base;
    grad[dof] = (plus - minus) / (2 * FD_EPS);
  }
  return grad;
}

// Choose the gradient function. options.gradientFn overrides; else analytic if present.
export function pickGradientFn(options = {}) {
  if (typeof options.gradientFn === "function") {
    return { fn: options.gradientFn, source: options.gradientSource || "custom" };
  }
  if (typeof solver.analyticGradientFull === "function") {
    return { fn: solver.analyticGradientFull, source: "analytic" };
  }
  return { fn: fdGradientFull, source: "fd" };
}

// ---------------------------------------------------------------------------
// Deterministic PRNG for seed patterns (splitmix32). No Math.random — the seed
// pattern is a pure function of (id, dof index), so it is bit-reproducible and
// recordable (SEAM2 conditions i, ii, v).
// ---------------------------------------------------------------------------

function splitmix32(a) {
  // returns a float in [0,1) deterministically from a 32-bit integer state
  a |= 0;
  a = (a + 0x9e3779b9) | 0;
  let t = a ^ (a >>> 16);
  t = Math.imul(t, 0x21f0aaad);
  t = t ^ (t >>> 15);
  t = Math.imul(t, 0x735a2d97);
  return ((t ^ (t >>> 15)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Fixed-DOF mask. Mirrors solver.solve(): explicit fixedDofs + fixedNodes, and a
// default pin of node 0 (dofs 0,1,2) when nothing is fixed, to kill rigid-body
// translation. Returns a Uint8Array(3N): 1 = free, 0 = fixed.
// ---------------------------------------------------------------------------

function buildFreeMask(model, options, hasLinearConstraints = false) {
  const n = model.nodeCount * 3;
  const free = new Uint8Array(n).fill(1);
  const fix = (dof) => {
    if (Number.isInteger(dof) && dof >= 0 && dof < n) free[dof] = 0;
  };
  const fixedDofs = options.fixedDofs || options.fixed_dofs || [];
  for (const d of fixedDofs) fix(Math.trunc(Number(d)));
  const fixedNodes = options.fixedNodes || options.fixed_nodes || [];
  for (const node of fixedNodes) {
    const v = Number(node);
    if (Number.isInteger(v) && v >= 0 && v < model.nodeCount) {
      fix(3 * v); fix(3 * v + 1); fix(3 * v + 2);
    }
  }
  let anyFixed = false;
  for (let i = 0; i < n; i += 1) if (free[i] === 0) { anyFixed = true; break; }
  if (!anyFixed && !hasLinearConstraints && model.nodeCount > 0) { fix(0); fix(1); fix(2); }
  return free;
}

// ---------------------------------------------------------------------------
// Lumped node masses and a deterministic stable timestep. Mass_i = sum of half the
// incident bar stiffness (so stiff nodes are heavier => larger stable dt). dt is set
// once from the global max of (k/m) so the explicit Verlet step is stable:
//   dt <= 2/omega_max,  omega_max = sqrt(max_i sum_k k_ik / m_i).
// Using a single global dt (computed once) keeps the integration deterministic.
// ---------------------------------------------------------------------------

function lumpedMasses(model, massScale) {
  const m = new Float64Array(model.nodeCount).fill(0);
  for (const bar of model.bars) {
    const half = 0.5 * bar.stiffness;
    m[bar.i] += half;
    m[bar.j] += half;
  }
  // hinge stiffness also contributes to nodal "stiffness"; fold it in lightly so dt
  // accounts for the bending springs too.
  for (const h of model.hinges) {
    const k = 0.25 * h.stiffness;
    for (const node of new Set([...h.edge, ...h.faceA, ...h.faceB])) m[node] += k;
  }
  let mmax = 0;
  for (let i = 0; i < m.length; i += 1) mmax = Math.max(mmax, m[i]);
  const floor = Math.max(1.0e-9, mmax * 1.0e-6);
  for (let i = 0; i < m.length; i += 1) m[i] = Math.max(m[i], floor) * massScale;
  return m;
}

function stableDt(model, masses, safety) {
  // per-node connected stiffness ~ sum of incident bar stiffness (+ hinge share)
  const kNode = new Float64Array(model.nodeCount).fill(0);
  for (const bar of model.bars) { kNode[bar.i] += bar.stiffness; kNode[bar.j] += bar.stiffness; }
  for (const h of model.hinges) {
    for (const node of new Set([...h.edge, ...h.faceA, ...h.faceB])) kNode[node] += 0.5 * h.stiffness;
  }
  let omega2 = 0;
  for (let i = 0; i < model.nodeCount; i += 1) {
    omega2 = Math.max(omega2, kNode[i] / Math.max(masses[i], 1.0e-12));
  }
  const omega = Math.sqrt(Math.max(omega2, 1.0e-12));
  return (safety * 2.0) / omega; // safety < 1
}

// ---------------------------------------------------------------------------
// Seed contract (SEAM2). Build a deterministic, recordable symmetry-breaking
// perturbation. Returns { vector: Float64Array(3N), record }.
//   spec = { id, kind: "z-nudge"|"displacement"|"velocity", fraction, axis, vector }
// - "displacement"/"velocity" with an explicit `vector` => use it verbatim (most
//   recordable). For "velocity" the vector is applied to initial velocity, not coords.
// - "z-nudge" (default): per-node out-of-plane offset of size fraction*shortestEdge,
//   sign from splitmix32(id, node) thresholded at 0.5 (deterministic). Fixed nodes
//   get zero. axis defaults to 2 (z).
// ---------------------------------------------------------------------------

// SEAM2 v1 generator tag. Bump whenever the splitmix32 derivation (constants/threshold)
// or fingerprint scheme changes; replay() refuses to re-derive across a tag mismatch
// (SEED-2: stamping without checking is a silent-failure class).
export const CURRENT_GENERATOR = "dynamics.mjs@v1";

function shortestBarLength(model) {
  let s = Infinity;
  for (const bar of model.bars) s = Math.min(s, bar.length0);
  return Number.isFinite(s) ? s : 1.0;
}

// SEED-1 fingerprint: the inputs the lightweight (vector-less) z-nudge re-derivation
// consumes — shortest bar (amplitude basis), the free/fixed DOF pattern, and nodeCount.
// All plain numbers (D3-safe). replay() asserts these match before re-deriving, so a
// changed model/anchor cannot silently produce a different nudge (different basin).
function seedInputFingerprint(model, freeMask) {
  let h = 2166136261 >>> 0; // FNV-1a over the free mask
  if (freeMask) for (let i = 0; i < freeMask.length; i += 1) { h ^= freeMask[i]; h = Math.imul(h, 16777619) >>> 0; }
  return { shortestBar: shortestBarLength(model), freeMaskHash: h >>> 0, nodeCount: model.nodeCount };
}

// Branch identity (SEED-3 basin judge + Waitukaitis I/II positive control): the discrete
// dihedral-sign pattern of the creases (recomputed from coordinates, smoothing creases =
// '0'). Pitchfork branches differ here discretely (O(panel edge) apart), so this is the
// correct basin discriminator — NOT raw rmsDistance, which misjudges near a bifurcation.
//
// NOTE (2026-06-13 parent ratification): the CANONICAL pure-function `branchId` is owned
// by StormyMendel (B-harness), shared by 4 consumers (basin-replay / positive control /
// D1 replay / physics-gate②), signature `branchId(positions, model)`. This is an INTERIM
// local copy matching that signature so A-dyn can build the positive control before the
// shared export lands; swap to the canonical import on merge. The smoothing-crease
// exclusion rule lives here as the single source (do not re-implement per consumer).
export function branchId(positions, modelInput, flatThresholdDeg = 5) {
  const model = modelInput.positions0 instanceof Float64Array ? modelInput : solver.modelFromCanonical(modelInput);
  const x = Float64Array.from(positions);
  const t = flatThresholdDeg * Math.PI / 180;
  let s = "";
  for (const h of model.hinges) {
    if (h.kind === "facet_bend") continue;
    const theta = solver.signedDihedral(x, h.faceA, h.faceB, h.edge);
    s += Math.abs(theta) < t ? "0" : (theta > 0 ? "+" : "-");
  }
  return s;
}

// Build a deterministic, recordable seed. By default the APPLIED 3N vector is recorded
// (as a plain number array) so replay re-applies it verbatim — no re-derivation, so the
// SEED-1/2 silent-failure class cannot occur (consensus 2026-06-13). Pass
// spec.recordVector=false for the lightweight id-only record (under-determined; replay
// then guards on generator + input fingerprint).
export function buildSeed(model, spec = {}, freeMask = null) {
  const n = model.nodeCount * 3;
  const id = Number.isInteger(spec.id) ? spec.id : 0;
  const kind = spec.kind || "z-nudge";
  const fraction = Number.isFinite(spec.fraction) ? spec.fraction : 0.01;
  const axis = Number.isInteger(spec.axis) ? spec.axis : 2;
  const recordVector = spec.recordVector !== false; // default: save vector (replay-safe)
  const vector = new Float64Array(n);

  if (spec.vector) {
    // explicit vector (incl. a replayed saved vector) is used verbatim regardless of
    // kind; `kind` only decides position- vs velocity-application (in relax()).
    const src = spec.vector;
    for (let i = 0; i < n && i < src.length; i += 1) vector[i] = Number(src[i]) || 0;
  } else {
    // z-nudge: deterministic per-node sign pattern
    const amp = fraction * shortestBarLength(model);
    for (let node = 0; node < model.nodeCount; node += 1) {
      const dof = 3 * node + axis;
      if (freeMask && freeMask[dof] === 0) continue;
      const r = splitmix32((node + 1) * 2654435761 ^ (id + 0x9e3779b9));
      vector[dof] = (r < 0.5 ? -1 : 1) * amp;
    }
  }
  const record = {
    id, kind, fraction, axis,
    applied: kind !== "none",
    generator: CURRENT_GENERATOR,
    inputs: seedInputFingerprint(model, freeMask), // SEED-1: for vector-less replay guard
    // Default: store the applied vector (plain array) => replay re-applies verbatim and
    // SEED-1/2 cannot bite. recordVector:false => null (lightweight, under-determined).
    vector: recordVector ? Array.from(vector) : null,
  };
  return { vector, record, kind };
}

// ---------------------------------------------------------------------------
// Diagnostics: realised dihedral residual per crease hinge, max/mean. Used by the
// authenticity gate (132 deg stall hard-fail) and branch-symmetry assert. We read
// dihedral via solver.signedDihedral so the sign is recomputed FROM COORDINATES
// (metadata-independent, per CLAUDE.md gauge-mirror rule).
// ---------------------------------------------------------------------------

export function creaseResiduals(model, positions) {
  const x = Float64Array.from(positions);
  const out = [];
  for (const h of model.hinges) {
    if (h.kind === "facet_bend") continue;
    const theta = solver.signedDihedral(x, h.faceA, h.faceB, h.edge);
    const residual = solver.wrappedAngleDiff(theta, h.restAngle);
    out.push({ theta, restAngle: h.restAngle, residual, absResidualDeg: Math.abs(residual) * 180 / Math.PI });
  }
  return out;
}

function maxCreaseResidualDeg(model, positions) {
  const x = Float64Array.from(positions);
  let maxResidual = 0;
  for (const h of model.hinges) {
    if (h.kind === "facet_bend") continue;
    const theta = solver.signedDihedral(x, h.faceA, h.faceB, h.edge);
    const residual = solver.wrappedAngleDiff(theta, h.restAngle);
    maxResidual = Math.max(maxResidual, Math.abs(residual) * 180 / Math.PI);
  }
  return maxResidual;
}

function gradRmsFree(grad, freeMask, removedLinearDofs = 0) {
  let s = 0, c = 0;
  for (let i = 0; i < grad.length; i += 1) if (freeMask[i]) { s += grad[i] * grad[i]; c += 1; }
  return Math.sqrt(s / Math.max(c - removedLinearDofs, 1));
}

// Rayleigh-quotient estimate of the slowest-mode frequency omega_min along a direction
// (the velocity or initial acceleration): omega^2 = (u.K u)/(u.M u), with the
// linearised stiffness action K u ~ [grad(x + eps*u) - g0]/eps (force = -grad = -K x near
// equilibrium). At a late relaxation state the velocity is dominated by the slowest
// unconverged mode, so this recovers omega_min — and the fold-driving force couples mainly
// to the soft fold mode, so even the initial acceleration direction is slow-mode biased.
// The critical viscous-decay coefficient for v*=exp(-gamma*dt) is gamma=2*omega; the
// adaptive-critical damping runs slightly over-critical (gamma = criticalK*omega, k~2.5).
//
// Deterministic: fixed eps, fixed summation order, g0 reused from the integrator (only ONE
// extra gradient eval per call). `g0` MUST be grad(model, x, ext). Returns omega>0, or null
// when the direction/curvature is degenerate (zero direction, non-positive K or M action).
function rayleighOmega(model, x, dir, g0, masses, free, gradFn, ext) {
  const n = x.length;
  let nrm = 0;
  for (let i = 0; i < n; i += 1) if (free[i]) nrm += dir[i] * dir[i];
  nrm = Math.sqrt(nrm);
  if (!(nrm > 1.0e-300)) return null;
  const u = new Float64Array(n);
  for (let i = 0; i < n; i += 1) u[i] = free[i] ? dir[i] / nrm : 0;
  const xp = Float64Array.from(x);
  for (let i = 0; i < n; i += 1) xp[i] += RAYLEIGH_EPS * u[i];
  const g1 = gradFn(model, xp, ext);
  let num = 0, den = 0; // num = u.(K u) = u.(g1-g0)/eps ; den = u.(M u)
  for (let i = 0; i < n; i += 1) {
    if (!free[i]) continue;
    const Ku = (g1[i] - g0[i]) / RAYLEIGH_EPS;
    num += u[i] * Ku;
    den += u[i] * masses[Math.floor(i / 3)] * u[i];
  }
  if (!(den > 0) || !(num > 0)) return null;
  return Math.sqrt(num / den);
}

// ---------------------------------------------------------------------------
// Core: velocity-Verlet dynamic relaxation with damping. Crosses the flat
// singularity by momentum (no line search), then settles by damping.
//
// options:
//   initialPositions   start coords (default model.positions0 = flat)
//   fixedNodes/fixedDofs   constraints (default: pin node 0)
//   seed               SeedSpec (symmetry breaking); seed.kind "velocity" => initial v
//   damping            "viscous" (default) | "adaptive-critical" | "kinetic" | "none"
//   viscous            viscous coefficient gamma (default 0.6) applied as v*=exp(-gamma*dt)
//   criticalK          adaptive-critical only: gamma = criticalK*omega_min (default 2.5,
//                      zeta~1.25 = slightly over-critical). Smooth monotone settle ONLY —
//                      do NOT use for snap-through (over-damping kills the barrier-crossing
//                      momentum). omega_min is estimated by the Rayleigh quotient.
//   omegaUpdateEvery   adaptive-critical only: re-estimate omega_min every N iters (default 100)
//   gammaFloor         adaptive-critical only: lower clamp on the adaptive gamma (default 1e-6)
//   gammaEma           adaptive-critical only: EMA factor for gamma updates (default 0.2)
//   gammaHi            adaptive-critical only: upper clamp on gamma (default = baseline viscous
//                      gamma; the adaptive value never over-damps past the old fixed coefficient)
//   settleGradRms      optional: the residual early-stop only fires when the free-DOF gradient
//                      RMS is <= this (true-settled gate; defeats underdamped-hover early-stop)
//   massScale          lumped-mass scale (default 1)
//   dtSafety           Verlet stability safety < 1 (default 0.5)
//   gradTol            free-DOF gradient RMS convergence (default 1e-7)
//   keTol              kinetic-energy convergence (default 1e-10)
//   maxIterations      safety cap (default 20000) — NOT the convergence criterion
//   residualStopDeg    optional crease-residual early stop in degrees (default off)
//   residualStopEvery  residual-stop check interval in iterations (default 100)
//   externalForces     optional external force field (linear work term, as in energy())
//   onStep             optional callback(iter, positions) for capturing frames
// ---------------------------------------------------------------------------

export function relax(modelInput, options = {}) {
  const model = modelInput.positions0 instanceof Float64Array
    ? modelInput : solver.modelFromCanonical(modelInput);
  const n = model.nodeCount * 3;

  const x = Float64Array.from(options.initialPositions || options.initial_positions || model.positions0);
  const requestedLinearConstraints = solver.normalizeLinearConstraints(
    options.linearConstraints ?? options.linear_constraints ?? options.directionalConstraints ?? options.directional_constraints,
    model.nodeCount,
    x,
  );
  const free = buildFreeMask(model, options, requestedLinearConstraints.length > 0);
  const fixedDofs = [];
  for (let index = 0; index < free.length; index += 1) if (!free[index]) fixedDofs.push(index);
  const linearProjection = solver.projectLinearConstraintsToFreeDofs(
    requestedLinearConstraints,
    fixedDofs,
    x,
  );
  const linearConstraints = linearProjection.active;
  solver.enforceLinearConstraintPositions(x, linearConstraints);
  const ext = options.externalForces ? Float64Array.from(options.externalForces) : null;

  const massScale = Number.isFinite(options.massScale) ? options.massScale : 1.0;
  const masses = lumpedMasses(model, massScale);
  const dtSafety = Number.isFinite(options.dtSafety) ? options.dtSafety : 0.5;
  const dt = Number.isFinite(options.dt) ? options.dt : stableDt(model, masses, dtSafety);

  const damping = options.damping || "viscous";
  const isAdaptive = damping === "adaptive-critical";
  const gamma = Number.isFinite(options.viscous) ? options.viscous : 0.6;
  // Adaptive critical damping (R2-A / L1): gamma = criticalK * omega_min, with omega_min
  // estimated by the Rayleigh quotient along the live velocity direction and refreshed every
  // omegaUpdateEvery iters. criticalK ~ 2.5 (zeta ~ 1.25 = slightly over-critical: avoids an
  // underdamped valley-hover that early-stops while unsettled). dt stays fixed (deterministic);
  // only the velocity-decay factor adapts -> bit-replay holds. Hardening (reviewer H3/H6):
  //  - start gamma LOW (preserve flat-saddle crossing momentum) and only enable the adaptive
  //    retune AFTER the KE peak (off-flat); approaching gamma* from below can't climb the
  //    over-damp side of the iters(gamma) U-curve;
  //  - EMA-smooth the estimate, clamp gamma to [floor, min(zeta<=2, baseline gamma)], freeze
  //    updates in the settle noise floor, and revert a raise that fails to improve gradRms.
  const criticalK = Number.isFinite(options.criticalK) ? Math.max(0, options.criticalK) : 2.5;
  const omegaUpdateEvery = Number.isFinite(options.omegaUpdateEvery)
    ? Math.max(1, Math.trunc(options.omegaUpdateEvery)) : 100;
  const gammaFloor = Number.isFinite(options.gammaFloor) ? Math.max(0, options.gammaFloor) : 1.0e-6;
  const gammaEma = Number.isFinite(options.gammaEma) ? Math.min(1, Math.max(0, options.gammaEma)) : 0.2;
  const gammaHi = Number.isFinite(options.gammaHi) ? Math.max(0, options.gammaHi) : gamma; // never over-damp past baseline
  // True-settled gate on the residual early-stop: only accept the stop when the free-DOF
  // gradient RMS is genuinely settled (<= settleGradRms) AND the kinetic energy has settled
  // (<= keTol). Defeats the underdamped-hover "fast but unsettled" early-stop (de-risk #5 +
  // reviewer H4: gradRms alone can dip while KE is high mid-oscillation). null => no extra gate.
  const settleGradRms = Number.isFinite(options.settleGradRms) ? Math.max(0, options.settleGradRms) : null;
  // adaptive runtime state
  let gammaAdaptive = gamma;                             // adaptive: baseline is the safe fallback;
                                                          // the bootstrap below lowers it to ~criticalK*omega_min
  let gammaGood = gammaAdaptive;                          // last accepted gamma (for sanity revert)
  let omegaEstimate = null;                               // last Rayleigh omega_min estimate (diagnostic)
  let adaptiveSeeded = false;                             // first accepted estimate sets gamma directly
  let adaptiveCrossed = false;                            // KE peak passed => off-flat, enable retune
  let keMaxSeen = 0;                                      // running KE peak (crossing detector)
  let lastUpdateGradRms = Infinity;                       // gradRms at the previous gamma update
  let viscousFactor = Math.exp(-gammaAdaptive * dt);     // per-step velocity decay (recomputed if adaptive)

  const gradTol = Number.isFinite(options.gradTol) ? options.gradTol : 1.0e-7;
  const keTol = Number.isFinite(options.keTol) ? options.keTol : 1.0e-10;
  // KE threshold for the true-settled early-stop gate (reviewer H4). Defaults to keTol but is
  // separately tunable so the settle gate is not forced to the (much stricter) hard keTol.
  const settleKeTol = Number.isFinite(options.settleKeTol) ? Math.max(0, options.settleKeTol) : keTol;
  const maxIterations = Number.isFinite(options.maxIterations) ? options.maxIterations : 20000;
  const residualStopDeg = Number.isFinite(options.residualStopDeg) ? Math.max(0, options.residualStopDeg) : null;
  const residualStopEvery = Number.isFinite(options.residualStopEvery)
    ? Math.max(1, Math.trunc(options.residualStopEvery))
    : 100;

  const { fn: gradFn, source: gradientSource } = pickGradientFn(options);
  const constrainedGradFn = (targetModel, pos, externalForces) => {
    const grad = Float64Array.from(gradFn(targetModel, pos, externalForces));
    for (let index = 0; index < grad.length; index += 1) if (!free[index]) grad[index] = 0;
    return solver.projectLinearConstraintVectors(grad, linearConstraints);
  };

  // --- seed / symmetry breaking ---
  const v = new Float64Array(n);
  let seedRecord = { id: 0, kind: "none", applied: false, generator: CURRENT_GENERATOR, vector: null };
  if (options.seed && options.seed.kind !== "none") {
    const { vector, record, kind } = buildSeed(model, options.seed, free);
    solver.projectLinearConstraintVectors(vector, linearConstraints);
    if (record.vector) record.vector = Array.from(vector);
    if (kind === "velocity") {
      for (let i = 0; i < n; i += 1) if (free[i]) v[i] = vector[i];
    } else {
      for (let i = 0; i < n; i += 1) if (free[i]) x[i] += vector[i];
    }
    solver.enforceLinearConstraintPositions(x, linearConstraints);
    solver.projectLinearConstraintVectors(v, linearConstraints);
    seedRecord = record;
  }

  // acceleration a = -grad/m, fixed DOFs zeroed
  const accel = (pos) => {
    const g = constrainedGradFn(model, pos, ext);
    const a = new Float64Array(n);
    for (let node = 0; node < model.nodeCount; node += 1) {
      const m = masses[node];
      for (let d = 0; d < 3; d += 1) {
        const dof = 3 * node + d;
        a[dof] = free[dof] ? (-g[dof] / m) : 0;
      }
    }
    return { a, g };
  };

  let { a, g } = accel(x);
  let gradRms = gradRmsFree(g, free, linearConstraints.length);
  // Adaptive bootstrap: estimate omega_min from the initial fold-driving force direction and
  // set gamma = criticalK*omega_min from step 1. The rest-angle residual force couples mainly
  // to the soft fold mode, so this direction is slow-mode biased. Critically: k*omega_min is
  // small => UNDER-damped for the fast flat-crossing modes (momentum preserved, crosses the
  // saddle) but ~critical for the slow settle mode. A near-undamped start instead lets the
  // seed momentum overshoot into a WRONG basin (measured: res 146deg) — de-risk proved a fixed
  // gamma~k*omega_min from the start stays single-basin. The bootstrap value is HELD through
  // the crossing (no retune until the KE peak, H6) then refined from the live velocity.
  if (isAdaptive) {
    const om = rayleighOmega(model, x, a, g, masses, free, constrainedGradFn, ext);
    if (om !== null && om > 0) {
      omegaEstimate = om;
      let g0 = criticalK * om;
      const hi = Math.min(4 * om, gammaHi);
      if (g0 > hi) g0 = hi;
      if (g0 < gammaFloor) g0 = gammaFloor;
      gammaAdaptive = g0; gammaGood = g0; adaptiveSeeded = true; lastUpdateGradRms = gradRms;
    }
    // estimate failed => gammaAdaptive stays at the baseline gamma (over-damped but basin-safe).
    viscousFactor = Math.exp(-gammaAdaptive * dt);
  }
  let ke = 0;
  let iterations = 0;
  let converged = false;
  let residualStopped = false;
  let residualStopMaxDeg = Infinity;
  let kePrev = Infinity;

  for (; iterations < maxIterations; iterations += 1) {
    // velocity Verlet half-kick + drift
    for (let i = 0; i < n; i += 1) {
      if (!free[i]) { v[i] = 0; continue; }
      v[i] += 0.5 * a[i] * dt;
      x[i] += v[i] * dt;
    }
    solver.projectLinearConstraintVectors(v, linearConstraints);
    solver.enforceLinearConstraintPositions(x, linearConstraints);
    // recompute accel at new position
    const next = accel(x);
    const aNew = next.a;
    g = next.g;
    for (let i = 0; i < n; i += 1) {
      if (!free[i]) { v[i] = 0; continue; }
      v[i] += 0.5 * aNew[i] * dt;
    }
    solver.projectLinearConstraintVectors(v, linearConstraints);
    a = aNew;

    // damping (viscous + adaptive-critical share the per-step velocity-decay form)
    if (damping === "viscous" || isAdaptive) {
      for (let i = 0; i < n; i += 1) if (free[i]) v[i] *= viscousFactor;
    }
    solver.projectLinearConstraintVectors(v, linearConstraints);

    // kinetic energy
    ke = 0;
    for (let node = 0; node < model.nodeCount; node += 1) {
      const m = masses[node];
      for (let d = 0; d < 3; d += 1) {
        const dof = 3 * node + d;
        if (free[dof]) ke += 0.5 * m * v[dof] * v[dof];
      }
    }

    // kinetic damping (Barnes/Topping peak reset): zero velocity when KE passes a peak
    if (damping === "kinetic") {
      if (ke < kePrev) {
        for (let i = 0; i < n; i += 1) v[i] = 0;
        kePrev = Infinity;
      } else {
        kePrev = ke;
      }
    }

    gradRms = gradRmsFree(g, free, linearConstraints.length);

    // adaptive-critical retune (reviewer-hardened). Enabled only AFTER the KE peak (off-flat),
    // so the flat-saddle crossing keeps its momentum (H6). Then estimate omega_min from the
    // live velocity (slow-mode dominated as the transient damps) and move gamma toward
    // criticalK*omega_min with EMA + clamp + noise-floor freeze + sanity revert (H3). g is the
    // gradient at the current (post-step) x = the correct g0 for the Rayleigh quotient (H7: the
    // probe copies x, never mutates x/v).
    if (isAdaptive) {
      if (!adaptiveCrossed) {
        if (ke > keMaxSeen) keMaxSeen = ke;
        else if (keMaxSeen > 0 && ke < 0.6 * keMaxSeen) adaptiveCrossed = true; // past KE peak => off-flat
        else if (iterations + 1 >= 5 * omegaUpdateEvery) adaptiveCrossed = true; // fallback if no clean peak
      }
      if (adaptiveCrossed && ((iterations + 1) % omegaUpdateEvery === 0)
          && (settleGradRms === null || gradRms > settleGradRms)) { // H3c: freeze updates in the settle noise floor
        const om = rayleighOmega(model, x, v, g, masses, free, constrainedGradFn, ext);
        if (om !== null && om > 0) {
          omegaEstimate = om;
          // clamp to [floor, min(zeta<=2 => 4*omega, baseline gamma)] (H3b runaway guard)
          let gEst = criticalK * om;
          const hi = Math.min(4 * om, gammaHi);
          if (gEst > hi) gEst = hi;
          if (gEst < gammaFloor) gEst = gammaFloor;
          // first accepted estimate sets gamma directly; later updates EMA-smooth spikes (H3a)
          let gNew = adaptiveSeeded ? ((1 - gammaEma) * gammaAdaptive + gammaEma * gEst) : gEst;
          // sanity revert (H3d): a gamma RAISE that failed to improve gradRms since the last
          // update is climbing the over-damp side of the iters(gamma) U-curve -> revert.
          if (adaptiveSeeded && gNew > gammaAdaptive && gradRms >= lastUpdateGradRms) {
            gNew = gammaGood;
          } else {
            gammaGood = gNew;
            adaptiveSeeded = true;
          }
          gammaAdaptive = gNew;
          viscousFactor = Math.exp(-gammaAdaptive * dt);
          lastUpdateGradRms = gradRms;
        }
      }
    }

    if (typeof options.onStep === "function") options.onStep(iterations, x);

    // convergence by tolerance (SEAM2 iv), not step count
    if (gradRms <= gradTol && ke <= keTol) { converged = true; iterations += 1; break; }
    if (residualStopDeg !== null && ((iterations + 1) % residualStopEvery === 0)) {
      residualStopMaxDeg = maxCreaseResidualDeg(model, x);
      // true-settled gate (de-risk #5 + reviewer H4): a small residual under an underdamped
      // hover is NOT convergence. gradRms can dip while KE is high mid-oscillation, so require
      // BOTH the gradient RMS and the kinetic energy to be settled, not gradRms alone.
      const settled = settleGradRms === null || (gradRms <= settleGradRms && ke <= settleKeTol);
      if (residualStopMaxDeg <= residualStopDeg && settled) {
        converged = true;
        residualStopped = true;
        iterations += 1;
        break;
      }
    }
  }

  const e = energyFn(model, x, ext);
  const residuals = creaseResiduals(model, x);
  let maxResidualDeg = 0, sumResidualDeg = 0;
  for (const r of residuals) { maxResidualDeg = Math.max(maxResidualDeg, r.absResidualDeg); sumResidualDeg += r.absResidualDeg; }
  const meanResidualDeg = residuals.length ? sumResidualDeg / residuals.length : 0;
  const comp = solver.components(model, x);
  const strains = solver.barStrains(model, x);
  let maxBarStrain = 0;
  for (const s of strains) maxBarStrain = Math.max(maxBarStrain, Math.abs(s));

  return {
    positions: x,
    positionsNested: solver.unflattenPositions(x),
    energy: e,
    components: comp,
    converged,
    residualStopped,
    residualStopDeg,
    residualStopMaxDeg: Number.isFinite(residualStopMaxDeg) ? residualStopMaxDeg : maxResidualDeg,
    iterations,
    dt,
    gradientRms: gradRms,
    kineticEnergy: ke,
    maxResidualDeg,
    meanResidualDeg,
    maxBarStrain,
    residuals,
    seedRecord,
    gradientSource,
    damping,
    gammaAdaptive: isAdaptive ? gammaAdaptive : null,
    omegaEstimate,
    criticalK: isAdaptive ? criticalK : null,
    linearConstraintCount: linearConstraints.length,
    linearConstraintRequestedCount: linearProjection.requestedCount,
    linearConstraintBlockedCount: linearProjection.blocked.length,
    linearConstraintProjections: [...linearProjection.active, ...linearProjection.blocked],
  };
}

// One creasePercent-continuation ramp ("OS method", thin port): fold a developable from flat to a
// TARGET model — whose hinge.restAngle already encodes the desired, singularity-capped fold — by
// ramping a rest-angle fraction 0->1 over `rampSteps`, relaxing each step warm-started from the
// previous settled state. The gradual ramp establishes fold coherence step by step, which a single
// relax to a large (near-±180) target does NOT (one-shot drops a large frustrated sheet into a
// crumpled basin). Universal: zero per-model branching — it only scales each hinge's stored
// restAngle, so it works for ANY progress-scalable developable. Deterministic => CPU bit-replay safe.
function foldRampOnce(model, fullRest, rampSteps, options) {
  const modelAtFraction = (f) => ({
    ...model,
    hinges: model.hinges.map((h, i) => ({ ...h, restAngle: fullRest[i] * f })),
  });
  const { seed: seedOpt, initialPositions, ...relaxOpts } = options;
  let pos = initialPositions ? Float64Array.from(initialPositions) : Float64Array.from(model.positions0);
  let totalIters = 0;
  let last = null;
  for (let s = 1; s <= rampSteps; s += 1) {
    // last step reuses `model` verbatim => exact target rest (no 1.0*rest float drift).
    const stepModel = s === rampSteps ? model : modelAtFraction(s / rampSteps);
    // step 1 only breaks flat symmetry (generic z-nudge); later steps warm-start from the coherent state.
    const seed = s === 1 ? (seedOpt ?? { id: 1, kind: "z-nudge", fraction: 0.01 }) : { kind: "none" };
    last = relax(stepModel, { ...relaxOpts, initialPositions: pos, seed });
    pos = Float64Array.from(last.positions);
    totalIters += last.iterations;
  }
  return { last, pos, totalIters };
}

// Thrown when the self-verifying driver exhausts every ramp-step candidate without a clean fold.
// Loud-by-design (silent-failure discipline): a frustration-prone developable must never be returned
// as if it folded cleanly. Carries `.attempts` (per-candidate metrics) and `.best` (least-crumpled
// state) so the caller can log diagnostics and recover deliberately rather than ship a crumple.
export class FoldDriveCrumpleError extends Error {
  constructor(message, attempts, best) {
    super(message);
    this.name = "FoldDriveCrumpleError";
    this.attempts = attempts;
    this.best = best;
  }
}

// max |dihedral| over facet-bend hinges — the de-risk crumple falsification metric (clean Miura fold
// ~3°, crumple 75-100°). Used AND-ed with bar strain so a facet-bend-only crumple can't slip past a
// low-strain proxy.
function maxFacetBendDeg(model, x) {
  let mx = 0;
  for (const h of model.hinges) {
    if (h.kind !== "facet_bend") continue;
    const th = solver.signedDihedral(x, h.faceA, h.faceB, h.edge);
    mx = Math.max(mx, Math.abs(th) * 180 / Math.PI);
  }
  return mx;
}

// MVP-b generic clean-fold driver ("OS method", self-verifying). A continuation ramp folds an imported
// developable cleanly where a one-shot crumples — BUT the crumple is an intrinsic basin-selection
// fragility of the path: for a given pattern, some ramp step counts land an intermediate equilibrium on
// a frustrated branch and stay frustrated, ERRATICALLY in step count (measured on the 182v Miura: N=3✓
// 4✓ 5✓ 6✗ 7✓ even with true per-step convergence — not a damping or momentum artifact). So NO fixed
// step count is universally safe. This driver instead CLOSES THE VERIFICATION LOOP: it tries step
// counts in a deterministic order and returns the FIRST fold that passes the de-risk crumple gate —
// max facet bend AND max bar strain both below threshold (clean Miura: bend ~3° / strain ~2e-4;
// crumple: bend ~75-100° / strain ~8e-2 — large model-agnostic margin). The cheapest count (3) is clean
// for the common case, so it returns on the first attempt with no speed penalty; only frustration-prone
// patterns pay for extra attempts. If EVERY candidate crumples it throws FoldDriveCrumpleError (loud,
// never a silent crumple). Universal + deterministic => CPU bit-replay safe.
export function foldDriveRamp(modelInput, options = {}) {
  const model = modelInput.positions0 instanceof Float64Array
    ? modelInput
    : solver.modelFromCanonical(modelInput);
  const fullRest = model.hinges.map((h) => h.restAngle);
  const { rampSteps: _rs, strainTol: _st, facetBendTolDeg: _ft, rampStepCandidates: _rc,
    expectedBranchId: _eb, flatThresholdDeg: _fd, ...relaxOpts } = options;
  const strainTol = Number.isFinite(options.strainTol) ? Math.max(0, options.strainTol) : 0.02;
  const facetBendTolDeg = Number.isFinite(options.facetBendTolDeg) ? Math.max(0, options.facetBendTolDeg) : 30.0;
  const flatThresholdDeg = Number.isFinite(options.flatThresholdDeg) ? options.flatThresholdDeg : 5;
  // Basin determinism (SwiftTesla finding): a strain+facetBend-clean fold can still be the WRONG crease
  // basin (mirror / locally-flipped) — bars unstretched & facets flat, but creases folded the wrong way,
  // a DIFFERENT branchId. The step-1 nudge is deterministic, so "first clean candidate" is itself a
  // deterministic basin; but when a recorded/golden basin is supplied (replay/parity), the gate also
  // REQUIRES the branchId to match it (retry past clean-but-wrong-basin candidates). The achieved
  // branchId is always returned so a fresh fold can be pinned to golden. NOTE: the achieved basin is a
  // function of (model, deterministic seed, candidate order, relax config) — the relax config is part of
  // the golden/parity contract, so changing damping/dt/tolerances here requires re-pinning the basin.
  const expectedBranchId = typeof options.expectedBranchId === "string" ? options.expectedBranchId : null;
  // deterministic candidate order: a forced single count (rampSteps) first if given, then a spread of
  // counts that empirically covers frustration-prone patterns. First verified-clean wins.
  const candidates = Array.isArray(options.rampStepCandidates) && options.rampStepCandidates.length
    ? options.rampStepCandidates.slice()
    : (Number.isInteger(options.rampSteps) && options.rampSteps > 0
      ? [options.rampSteps, 3, 5, 7, 4, 6, 9, 11]
      : [3, 5, 7, 4, 6, 9, 11]);
  let best = null;
  let cumulativeIterations = 0;
  const attempts = [];
  for (const n of candidates) {
    const rampSteps = Math.max(1, Math.floor(n));
    const { last, pos, totalIters } = foldRampOnce(model, fullRest, rampSteps, relaxOpts);
    let maxBarStrain = 0;
    for (const sgn of solver.barStrains(model, pos)) maxBarStrain = Math.max(maxBarStrain, Math.abs(sgn));
    const maxFacetBend = maxFacetBendDeg(model, pos);
    const bid = branchId(pos, model, flatThresholdDeg);
    const basinOk = expectedBranchId === null || bid === expectedBranchId;
    cumulativeIterations += totalIters;
    attempts.push({ rampSteps, maxBarStrain, maxFacetBendDeg: maxFacetBend, branchId: bid, iterations: totalIters });
    if (maxBarStrain <= strainTol && maxFacetBend <= facetBendTolDeg && basinOk) {
      return {
        ...last,
        positions: pos,
        iterations: totalIters,
        cumulativeIterations,
        rampSteps,
        maxBarStrain,
        maxFacetBendDeg: maxFacetBend,
        branchId: bid,
        driver: "foldDriveRamp",
        verified: true,
        attempts,
      };
    }
    // rank best-effort by: clean-but-wrong-basin beats crumple, then by facet bend, then strain.
    const cleanShape = maxBarStrain <= strainTol && maxFacetBend <= facetBendTolDeg;
    const score = (cleanShape ? 0 : 1e6) + maxFacetBend;
    if (!best || score < best.score || (score === best.score && maxBarStrain < best.maxBarStrain)) {
      best = { last, pos, iterations: totalIters, rampSteps, maxBarStrain, maxFacetBendDeg: maxFacetBend, branchId: bid, score };
    }
  }
  // no candidate passed the full gate: loud failure (never return a crumple — or a wrong basin — as clean).
  const reason = best.maxFacetBendDeg > facetBendTolDeg || best.maxBarStrain > strainTol
    ? "all candidates crumpled"
    : `clean shape reached but no candidate matched expected basin ${expectedBranchId}`;
  throw new FoldDriveCrumpleError(
    `foldDriveRamp: ${reason} over ${candidates.length} candidates `
    + `(best N=${best.rampSteps}: facetBend ${best.maxFacetBendDeg.toFixed(1)}° / strain ${best.maxBarStrain.toFixed(4)} / branchId ${best.branchId.slice(0, 16)}; `
    + `gate facetBend<=${facetBendTolDeg}° AND strain<=${strainTol}${expectedBranchId ? " AND branchId==expected" : ""})`,
    attempts,
    { ...best, cumulativeIterations },
  );
}

// Replay: re-run relaxation from a recorded seed. Two modes (SEAM2 v1):
//   - vector-based (default, replay-critical): seedRecord.vector holds the applied
//     perturbation; it is re-applied verbatim => NO re-derivation, so SEED-1/2 cannot
//     bite. This is what D1 operation-log replay must use.
//   - lightweight (vector === null): re-derive from id+fraction+axis. Under-determined,
//     so we GUARD: (SEED-2) generator must equal CURRENT_GENERATOR, and (SEED-1) the
//     live model's seed-input fingerprint must equal the recorded one — else loud throw,
//     because a changed shortest-bar/anchor would silently select a different basin.
// Convergence (not step count) makes the result reproducible; B-harness asserts CPU
// bit-replay (~1e-12) or, for robust/GPU basin-replay, a branchId() match (not rmsDistance).
export function replay(model, seedRecord, options = {}) {
  const m = model.positions0 instanceof Float64Array ? model : solver.modelFromCanonical(model);
  const hasVector = !!(seedRecord.vector && seedRecord.vector.length);
  if (!hasVector && seedRecord.kind && seedRecord.kind !== "none") {
    // SEED-2: refuse to re-derive across a generator change (silent pattern drift).
    if (seedRecord.generator && seedRecord.generator !== CURRENT_GENERATOR) {
      throw new Error(`[SEED-2] seed generator mismatch (record=${seedRecord.generator}, current=${CURRENT_GENERATOR}); re-derivation is unsafe — persist an explicit vector to replay this record`);
    }
    // SEED-1: refuse to re-derive when the model/anchor the derivation depends on differs.
    if (seedRecord.inputs) {
      const free = buildFreeMask(m, options);
      const fp = seedInputFingerprint(m, free);
      if (fp.shortestBar !== seedRecord.inputs.shortestBar || fp.freeMaskHash !== seedRecord.inputs.freeMaskHash || fp.nodeCount !== seedRecord.inputs.nodeCount) {
        throw new Error(`[SEED-1] replay model/anchor differs from record (shortestBar ${fp.shortestBar} vs ${seedRecord.inputs.shortestBar}, freeMaskHash ${fp.freeMaskHash} vs ${seedRecord.inputs.freeMaskHash}, nodeCount ${fp.nodeCount} vs ${seedRecord.inputs.nodeCount}); the re-derived nudge would select a different basin — persist an explicit vector`);
      }
    }
  }
  const seed = {
    id: seedRecord.id,
    kind: seedRecord.kind,
    fraction: seedRecord.fraction,
    axis: seedRecord.axis,
    recordVector: hasVector, // preserve the record shape on re-record
    vector: hasVector ? Float64Array.from(seedRecord.vector) : null,
  };
  return relax(m, { ...options, seed });
}
