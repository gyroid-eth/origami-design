/**
 * gpu_fold_driver.mjs — GPU fold-to-settle driver (B-quality, M3v5b logic)
 *
 * Single entry point for both webapp worker (M4) and headless harness.
 * Extracted from m3v5b_plateau.mjs — behaviour is identical (no throughput changes).
 * gpu_engine.mjs is NOT modified.
 *
 * Usage:
 *   import { foldToSettle, foldIncrementalToSettle } from "./gpu_fold_driver.mjs";
 *   const result = await foldToSettle(model);
 *   const next = await foldIncrementalToSettle(model, result.positions, {
 *     startFraction: 0.9,
 *     targetFraction: 1.0,
 *   });
 *   // result.positions: Float64Array(3N) settled coords
 *   // result.gate:      { barStrain, facetBend, cleanShape, PASS }
 *   // result.basin:     { meanZDisp, dihSigns: number[] }
 *   // result.timing:    { totalMs, perStep: Array }
 *   // result.params:    { dt, gammaFixed, viscousFactor }
 *   // result.diagnostics: { finalGradRms }
 *
 * Design note (M3→M4):
 *   This function creates and destroys its own GpuForceEngine per call.
 *   For M4 webapp use, engine lifecycle management can be promoted outside
 *   (engine pre-init + explicit destroy) if webapp needs reuse across calls.
 *   For now, single-call semantics keeps the API simple and avoids flatFoldCap
 *   ordering hazards (engine._hkRest0 is captured from model at init time).
 *
 * Revert: no changes to gpu_engine.mjs.
 *   Snapshot at extraction: runs/20260617-100833_m3v6_driver/gpu_engine_snapshot.mjs
 */

import * as solver from "./solver.js";
import * as dyn    from "./dynamics.mjs";
import { GpuForceEngine } from "./gpu_engine.mjs";

// ─── Internal helpers (identical to M3v5b harness) ──────────────────────────

function lumpedMasses(model) {
  const m = new Float64Array(model.nodeCount).fill(0);
  for (const b of model.bars)  { const h = 0.5 * b.stiffness; m[b.i] += h; m[b.j] += h; }
  for (const h of model.hinges) {
    const k = 0.25 * h.stiffness;
    for (const nd of new Set([...h.edge, ...h.faceA, ...h.faceB])) m[nd] += k;
  }
  let mx = 0; for (let i = 0; i < m.length; i++) mx = Math.max(mx, m[i]);
  const fl = Math.max(1e-9, mx * 1e-6);
  for (let i = 0; i < m.length; i++) m[i] = Math.max(m[i], fl);
  return m;
}

function stableDt(model, masses, dtSafety = 0.35) {
  const kN = new Float64Array(model.nodeCount).fill(0);
  for (const b of model.bars) { kN[b.i] += b.stiffness; kN[b.j] += b.stiffness; }
  for (const h of model.hinges) {
    for (const nd of new Set([...h.edge, ...h.faceA, ...h.faceB])) kN[nd] += 0.5 * h.stiffness;
  }
  let o2 = 0;
  for (let i = 0; i < model.nodeCount; i++) o2 = Math.max(o2, kN[i] / Math.max(masses[i], 1e-12));
  return (dtSafety * 2.0) / Math.sqrt(Math.max(o2, 1e-12));
}

function normalizeFreeMaskInputs(model, opts = {}) {
  const fixedDofs = Array.from(opts.fixedDofs || opts.fixed_dofs || []);
  const hasExplicitNodes = opts.fixedNodes != null || opts.fixed_nodes != null;
  const explicitNodes = Array.from(opts.fixedNodes || opts.fixed_nodes || []);
  // The node0 fallback is a drift gauge for truly unconstrained solves only.
  // If anchors/drag already supply fixedDofs, adding node0 becomes a hidden
  // asymmetric constraint.
  const nodeInputs = hasExplicitNodes ? explicitNodes : (fixedDofs.length > 0 ? [] : [0]);
  const seen = new Set();
  const fixedNodes = [];
  for (const nodeRaw of nodeInputs) {
    const node = Math.trunc(Number(nodeRaw));
    if (!Number.isInteger(node) || node < 0 || node >= model.nodeCount || seen.has(node)) continue;
    seen.add(node);
    fixedNodes.push(node);
  }
  return { fixedNodes, fixedDofs };
}

function freeMaskFixedDofCount(free) {
  let count = 0;
  for (let i = 0; i < free.length; i += 1) if (free[i] === 0) count += 1;
  return count;
}

function buildFreeMaskWithDiagnostics(model, opts = {}) {
  const f = new Uint8Array(model.nodeCount * 3).fill(1);
  const { fixedNodes, fixedDofs } = normalizeFreeMaskInputs(model, opts);
  for (const nodeRaw of fixedNodes) {
    const node = Math.trunc(Number(nodeRaw));
    if (!Number.isInteger(node) || node < 0 || node >= model.nodeCount) continue;
    f[3 * node] = 0;
    f[3 * node + 1] = 0;
    f[3 * node + 2] = 0;
  }
  for (const dofRaw of fixedDofs) {
    const dof = Math.trunc(Number(dofRaw));
    if (Number.isInteger(dof) && dof >= 0 && dof < f.length) f[dof] = 0;
  }
  return {
    free: f,
    effectiveFixedNodes: fixedNodes.slice(),
    freeMaskFixedDofCount: freeMaskFixedDofCount(f),
  };
}

function buildFreeMask(model, opts = {}) {
  return buildFreeMaskWithDiagnostics(model, opts).free;
}

function maxBarStrain(model, x) {
  let mx = 0;
  for (const s of solver.barStrains(model, x)) mx = Math.max(mx, Math.abs(s));
  return mx;
}

function maxFacetBendDeg(model, x) {
  let mx = 0;
  for (const h of model.hinges) {
    if (h.kind !== "facet_bend") continue;
    const t = solver.signedDihedral(x, h.faceA, h.faceB, h.edge);
    mx = Math.max(mx, Math.abs(t) * 180 / Math.PI);
  }
  return mx;
}

function creaseDihedralSigns(model, x) {
  const signs = [];
  for (const h of model.hinges) {
    if (h.kind === "facet_bend") continue;
    signs.push(solver.signedDihedral(x, h.faceA, h.faceB, h.edge) >= 0 ? 1 : -1);
  }
  return signs;
}

function liveBeamDt(model, masses, scale = 1.0) {
  let omega = 0;
  for (const b of model.bars) {
    const m = Math.max(1.0e-12, Math.min(masses[b.i], masses[b.j]));
    omega = Math.max(omega, Math.sqrt(Math.max(0, b.stiffness) / m));
  }
  return Math.max(1.0e-6, Number(scale) * 0.9 / (2.0 * Math.PI * Math.max(omega, 1.0e-12)));
}

function positionsNearReference(a, b, tol = 1.0e-9) {
  if (!a || !b || a.length !== b.length) return false;
  let span = 0;
  for (let i = 0; i < b.length; i += 3) {
    span = Math.max(span, Math.abs(b[i]), Math.abs(b[i + 1]), Math.abs(b[i + 2]));
  }
  const limit = Math.max(tol, span * tol);
  for (let i = 0; i < a.length; i += 1) {
    if (Math.abs(a[i] - b[i]) > limit) return false;
  }
  return true;
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Fold model to settled state using GPU engine (B-quality hybrid-plateau stopping).
 *
 * @param {Object} model   Solver model (from solver.modelFromCanonical). Read-only —
 *                         restAngles are NOT mutated; flatFoldCap is applied to an
 *                         internal copy captured at engine.init() time.
 * @param {Object} opts    Fold parameters (all optional; B-quality defaults match M3v5b).
 *
 * opts fields:
 *   flatFoldCap     {number=0.97}    Crease rest-angle cap (avoids near-flat singularity)
 *   ramp            {number=10}      Fold fraction steps (foldProgress 0→1 in N steps)
 *   batch           {number=2000}    Verlet steps per GPU submit
 *   finalBatch      {number=500}     Final-stage read grid; null reuses batch
 *   dtSafety        {number=0.35}    CFL safety factor
 *   settleInter     {number=1e-2}    Intermediate abs gradRms stop threshold
 *   settleFinal     {number=0}       Optional final abs gradRms stop threshold
 *   interPlateauEps {number=0.15}    Intermediate plateau rel-improvement ε
 *   interPlateauK   {number=3}       Intermediate plateau consecutive batches K
 *   maxItersInter   {number=40000}   Intermediate max iters safety valve
 *   finalPlateauEps {number=0.15}    Final step plateau ε
 *   finalPlateauK   {number=3}       Final step plateau K
 *   maxItersFinal   {number=400000}  Final step max iters safety valve
 *   startFraction   {number=0}       Ramp start rest-scale fraction
 *   targetFraction  {number=1}       Ramp target rest-scale fraction
 *   startPositions  {Float64Array?}  Optional realised-state start positions
 *   fixedNodes      {number[]=[0]}   Fixed nodes for GPU free-mask construction
 *   fixedDofs       {number[]=[]}    Fixed DOFs for GPU free-mask construction
 *   seedInitial     {boolean}        Default true only for flat-start calls
 *   overlapGradReadback {boolean=false} Opt-in final-stage stale grad readback
 *   maxWallMs       {number=Infinity} Optional wall-clock deadline for the whole fold path
 *   onFrame         {Function?} Optional throttled callback for intermediate GPU positions
 *   onFrameMinIntervalMs {number=15} Minimum wall interval between onFrame readbacks
 *   seedKind        {string="z-nudge"}  Initial perturbation kind
 *   seedFraction    {number=0.01}    Perturbation magnitude fraction
 *
 * @returns {Promise<{
 *   positions:   Float64Array,                     // 3N settled coords
 *   gate:        { barStrain, facetBend, cleanShape, PASS },
 *   basin:       { meanZDisp, dihSigns: number[] },
 *   timing:      { totalMs, perStep: Array },
 *   params:      { dt, gammaFixed, viscousFactor, maxWallMs },
 *   diagnostics: { finalGradRms },
 * }>}
 */
async function runFoldPath(model, opts = {}) {
  const startPositions = opts.startPositions ?? null;
  const {
    flatFoldCap     = 0.97,
    ramp            = 10,
    batch           = 2000,
    finalBatch      = 500,
    dtSafety        = 0.35,
    settleInter     = 1e-2,
    settleFinal     = 0,
    interPlateauEps = 0.15,
    interPlateauK   = 3,
    maxItersInter   = 40000,
    finalPlateauEps = 0.15,
    finalPlateauK   = 3,
    maxItersFinal   = 400000,
    startFraction   = 0,
    targetFraction  = 1,
    seedInitial     = startPositions == null,
    overlapGradReadback = false,
    maxWallMs       = Infinity,
    onFrame         = null,
    onFrameMinIntervalMs = 15,
    captureStepPositions = false,
    seedKind        = "z-nudge",
    seedFraction    = 0.01,
  } = opts;
  const emitFrame = typeof onFrame === "function" ? onFrame : null;
  const frameMinIntervalMs = Math.max(0, Number(onFrameMinIntervalMs) || 0);
  const nowMs = () => (globalThis.performance?.now?.() ?? Date.now());

  const N = model.nodeCount;
  const n3 = 3 * N;
  if (startPositions != null && startPositions.length !== n3) {
    throw new Error(`foldIncrementalToSettle: startPositions length ${startPositions.length} != ${n3}`);
  }
  if (!(ramp >= 1)) throw new Error(`foldToSettle: ramp must be >= 1, got ${ramp}`);
  const finalStepBatch = finalBatch == null ? batch : finalBatch;

  // Apply flat-fold cap to crease rest angles on a shallow clone of hinges.
  // We mutate restAngle in-place before engine.init() so that _hkRest0 captures
  // the capped values. Restore after init to leave caller's model untouched.
  const origRest = model.hinges.map(h => h.restAngle);
  for (const h of model.hinges) {
    if (h.kind !== "facet_bend") h.restAngle *= flatFoldCap;
  }

  // Init engine (captures capped _hkRest0 from model.hinges at this moment)
  const eng = await new GpuForceEngine().init(model);

  // Restore caller's model rest angles immediately after init
  for (let i = 0; i < model.hinges.length; i++) model.hinges[i].restAngle = origRest[i];

  // Physics parameters
  const masses = lumpedMasses(model);
  const freeMask = buildFreeMaskWithDiagnostics(model, opts);
  const free   = freeMask.free;
  const dt     = stableDt(model, masses, dtSafety);
  const omegaMax      = 0.7 / dt;
  const gammaFixed    = 1.18e-3 * omegaMax;
  const viscousFactor = Math.exp(-gammaFixed * dt);

  eng.device.pushErrorScope("validation");
  eng.initIntegrator({ masses, free });
  { const e = await eng.device.popErrorScope(); if (e) { eng.destroy(); throw new Error("initIntegrator: " + e.message); } }

  // Initial positions with seed perturbation
  let pos = Float64Array.from(startPositions ?? model.positions0);
  if (seedInitial) {
    const { vector } = dyn.buildSeed(model, { id: 1, kind: seedKind, fraction: seedFraction }, free);
    for (let i = 0; i < pos.length; i++) if (free[i]) pos[i] += vector[i];
  }

  const perStep = [];
  const stepPositions = captureStepPositions ? {} : null;
  const T_START = Date.now();
  const deadlineTs = Number.isFinite(maxWallMs) ? T_START + Math.max(0, maxWallMs) : Infinity;
  let wallDeadlineHit = false;
  let lastFrameMs = emitFrame ? nowMs() - frameMinIntervalMs : 0;

  const maybeEmitFrame = async (fraction, step, iters, gradRms) => {
    if (!emitFrame) return;
    const ts = nowMs();
    if (ts - lastFrameMs < frameMinIntervalMs) return;
    const framePositions = await eng.readPositions();
    lastFrameMs = nowMs();
    await emitFrame(framePositions, fraction, {
      step,
      ramp,
      iters,
      gradRms,
      wallMs: Date.now() - T_START,
    });
  };

  for (let s = 1; s <= ramp; s++) {
    const t      = s / ramp;
    const f      = startFraction + (targetFraction - startFraction) * t;
    const isLast = (s === ramp);
    const stepBatch = isLast ? finalStepBatch : batch;

    eng.setRestScale(f);
    eng.uploadPositions(Float32Array.from(pos));
    eng.zeroVelocity();
    eng.setIntegratorParams({ dt, viscousFactor });
    eng.primeForces();

    const maxIters   = isLast ? maxItersFinal   : maxItersInter;
    const plateauEps = isLast ? finalPlateauEps : interPlateauEps;
    const plateauK   = isLast ? finalPlateauK   : interPlateauK;
    const canOverlapGrad = overlapGradReadback && isLast;

    let iters        = 0;
    let batches      = 0;
    let reads        = 0;
    let stopReason   = "maxIters";
    let stopSampleIters = null;
    let gradRms      = Infinity;
    let prevGradRms  = Infinity;
    let plateauCount = 0;
    let pendingGrad  = null;
    let nonFiniteGrad = false;
    let stepWallDeadlineHit = false;
    const deadlineExpired = () => Number.isFinite(deadlineTs) && Date.now() >= deadlineTs;

    const processGrad = (sampleGradRms, sampleIters) => {
      gradRms = sampleGradRms;

      if (!Number.isFinite(gradRms)) {
        nonFiniteGrad = true;
        stopReason = "nonfiniteGrad";
        stopSampleIters = sampleIters;
        return true;
      }

      // Intermediate: fast absolute stop
      if (!isLast && gradRms <= settleInter) {
        stopReason = "absolute";
        stopSampleIters = sampleIters;
        return true;
      }
      if (isLast && settleFinal > 0 && gradRms <= settleFinal) {
        stopReason = "absolute";
        stopSampleIters = sampleIters;
        return true;
      }

      // Plateau detection (intermediate safety valve + final stop)
      if (prevGradRms < Infinity) {
        const relImprovement = (prevGradRms - gradRms) / prevGradRms;
        if (relImprovement < plateauEps) {
          plateauCount++;
          if (plateauCount >= plateauK) {
            stopReason = "plateau";
            stopSampleIters = sampleIters;
            return true;
          }
        } else {
          plateauCount = 0;
        }
      }
      prevGradRms = gradRms;
      return false;
    };

    while (iters < maxIters) {
      if (deadlineExpired()) {
        stepWallDeadlineHit = true;
        wallDeadlineHit = true;
        stopReason = "wallDeadline";
        stopSampleIters = iters;
        break;
      }
      eng.integrate(stepBatch);
      iters += stepBatch;
      batches++;

      if (canOverlapGrad && pendingGrad) {
        const sampleGradRms = await pendingGrad.promise;
        reads++;
        if (processGrad(sampleGradRms, pendingGrad.iters)) break;
      }

      const currentGrad = { promise: eng.computeGradRms(), iters };
      if (canOverlapGrad) {
        pendingGrad = currentGrad;
      } else {
        const sampleGradRms = await currentGrad.promise;
        reads++;
        if (processGrad(sampleGradRms, iters)) break;
      }

      if (emitFrame) await maybeEmitFrame(f, s, iters, gradRms);
    }

    if (canOverlapGrad && pendingGrad && stopReason === "maxIters") {
      const sampleGradRms = await pendingGrad.promise;
      reads++;
      processGrad(sampleGradRms, pendingGrad.iters);
    }

    pos = Float64Array.from(await eng.readPositions());
    if (stepPositions) stepPositions[s] = Float64Array.from(pos);
    perStep.push({
      step: s,
      fraction: f,
      iters,
      batches,
      reads,
      gradRms,
      stopReason,
      stopSampleIters,
      batch: stepBatch,
      overlapGradReadback: canOverlapGrad,
      nonFiniteGrad,
      wallDeadlineHit: stepWallDeadlineHit,
    });
    if (stepWallDeadlineHit) break;
  }

  const totalMs = Date.now() - T_START;
  eng.destroy();

  // Gate metrics
  const barStrain  = maxBarStrain(model, pos);
  const facetBend  = maxFacetBendDeg(model, pos);
  const cleanShape = barStrain <= 0.02 && facetBend <= 30;

  // Basin metrics
  const dihSigns  = creaseDihedralSigns(model, pos);
  const posZ0     = model.positions0.filter((_, i) => i % 3 === 2).reduce((a, b) => a + b, 0) / N;
  const posZf     = pos.filter((_, i) => i % 3 === 2).reduce((a, b) => a + b, 0) / N;
  const meanZDisp = posZf - posZ0;

  const finalGradRms = perStep.at(-1)?.gradRms;
  const diagnostics = {
    finalGradRms,
    nonFiniteGrad: perStep.some((row) => row.nonFiniteGrad),
    wallDeadlineHit,
  };
  if (stepPositions) diagnostics.stepPositions = stepPositions;

  return {
    positions:   pos,
    gate:        { barStrain, facetBend, cleanShape, PASS: cleanShape },
    basin:       { meanZDisp, dihSigns },
    timing:      { totalMs, perStep },
    params:      { dt, gammaFixed, viscousFactor, maxWallMs },
    diagnostics,
    effectiveFixedNodes: freeMask.effectiveFixedNodes,
    freeMaskFixedDofCount: freeMask.freeMaskFixedDofCount,
  };
}

export async function foldToSettle(model, opts = {}) {
  return runFoldPath(model, opts);
}

/**
 * Fold from an already-realised state to a new rest-scale target.
 *
 * `startPositions` should be the current worker/GPU positions, `startFraction`
 * the fold fraction represented by those positions, and `targetFraction` the
 * new slider/rest-scale target. This keeps flat-start behaviour out of the
 * slider path while leaving foldToSettle() unchanged for fresh loads.
 */
export async function foldIncrementalToSettle(model, startPositions, opts = {}) {
  const merged = { ...opts, startPositions };
  if (merged.ramp == null) merged.ramp = 1;
  if (merged.seedInitial == null) merged.seedInitial = false;
  return runFoldPath(model, merged);
}

export async function createLiveFoldSession(model, opts = {}) {
  const {
    flatFoldCap = 1.0,
    startPositions = null,
    startFraction = 0,
    fixedNodes,
    fixedDofs,
    zeta = 0.45,
    liveMassMode = "unit",
    liveDtScale = 1.0,
    liveIntegrator = "euler",
    stepsPerFrame = 300,
    restUpdateSegments = 10,
    maxRestDeltaPerFrame = 0.005,
    seedKind = "z-nudge",
    seedFraction = 0.01,
  } = opts;

  const origRest = model.hinges.map(h => h.restAngle);
  for (const h of model.hinges) {
    if (h.kind !== "facet_bend") h.restAngle *= flatFoldCap;
  }
  const eng = await new GpuForceEngine().init(model);
  for (let i = 0; i < model.hinges.length; i++) model.hinges[i].restAngle = origRest[i];

  const masses = liveMassMode === "lumped"
    ? lumpedMasses(model)
    : new Float64Array(model.nodeCount).fill(1.0);
  const freeMask = buildFreeMaskWithDiagnostics(model, { fixedNodes, fixedDofs });
  const free = freeMask.free;
  const dt = liveBeamDt(model, masses, liveDtScale);
  const n3 = 3 * model.nodeCount;
  let pos = Float64Array.from(startPositions ?? model.positions0);
  if (pos.length !== n3) {
    eng.destroy();
    throw new Error(`createLiveFoldSession: startPositions length ${pos.length} != ${n3}`);
  }

  const seedInitial = opts.seedInitial ?? positionsNearReference(pos, model.positions0);
  if (seedInitial) {
    const { vector } = dyn.buildSeed(model, { id: 1, kind: seedKind, fraction: seedFraction }, free);
    for (let i = 0; i < pos.length; i += 1) if (free[i]) pos[i] += vector[i];
  }

  eng.device.pushErrorScope("validation");
  eng.initIntegrator({ masses, free });
  eng.setIntegratorParams({ dt, viscousFactor: 1.0 });
  eng.setBarDashpot({ masses, zeta });
  eng.uploadPositions(Float32Array.from(pos));
  eng.zeroVelocity();
  eng.setRestScale(startFraction);
  eng.primeForcesLiveDamped();
  { const e = await eng.device.popErrorScope(); if (e) { eng.destroy(); throw new Error("createLiveFoldSession: " + e.message); } }

  let targetFraction = startFraction;
  let currentFraction = startFraction;
  let totalSteps = 0;
  let frameCount = 0;
  let destroyed = false;

  return {
    get targetFraction() { return targetFraction; },
    get currentFraction() { return currentFraction; },
    get totalSteps() { return totalSteps; },
    get frameCount() { return frameCount; },
    get dt() { return dt; },
    get liveDampingEnabled() { return Boolean(eng.barDashpotEnabled); },
    get effectiveFixedNodes() { return freeMask.effectiveFixedNodes.slice(); },
    get freeMaskFixedDofCount() { return freeMask.freeMaskFixedDofCount; },
    setTargetFraction(fraction) {
      if (destroyed) throw new Error("createLiveFoldSession: session destroyed");
      targetFraction = Math.max(0, Math.min(1, Number(fraction)));
    },
    async stepFrame(options = {}) {
      if (destroyed) throw new Error("createLiveFoldSession: session destroyed");
      if (options.targetFraction != null) this.setTargetFraction(options.targetFraction);
      const substeps = Math.max(1, Math.min(1000, Math.trunc(Number(options.maxSubsteps ?? stepsPerFrame) || stepsPerFrame)));
      const requestedSegments = Math.trunc(Number(options.restUpdateSegments ?? restUpdateSegments) || restUpdateSegments);
      const segments = Math.max(1, Math.min(substeps, requestedSegments));
      const frameStartFraction = currentFraction;
      const maxDelta = Math.max(0, Number(options.maxRestDeltaPerFrame ?? maxRestDeltaPerFrame) || 0);
      const rawDelta = targetFraction - frameStartFraction;
      const frameGoalFraction = maxDelta > 0 && Math.abs(rawDelta) > maxDelta
        ? frameStartFraction + Math.sign(rawDelta) * maxDelta
        : targetFraction;
      let frameSteps = 0;
      for (let seg = 0; seg < segments; seg += 1) {
        const segSteps = Math.floor(substeps / segments) + (seg < (substeps % segments) ? 1 : 0);
        if (segSteps <= 0) continue;
        currentFraction = frameStartFraction + (frameGoalFraction - frameStartFraction) * ((seg + 1) / segments);
        eng.setRestScale(currentFraction);
        if (liveIntegrator === "verlet") {
          eng.primeForcesLiveDamped();
          eng.integrateLiveDamped(segSteps);
        } else {
          eng.integrateLiveEulerDamped(segSteps);
        }
        frameSteps += segSteps;
      }
      totalSteps += frameSteps;
      frameCount += 1;
      const positions = Float64Array.from(await eng.readPositions());
      return {
        positions,
        foldProgress: currentFraction,
        diagnostics: {
          source: "gpu-live",
          liveDampingEnabled: Boolean(eng.barDashpotEnabled),
          frameSteps,
          totalSteps,
          frameCount,
          targetFraction,
          currentFraction,
          maxRestDeltaPerFrame: maxDelta,
          restUpdateSegments: segments,
          liveIntegrator,
          liveMassMode,
          dt,
          zeta,
          effectiveFixedNodes: freeMask.effectiveFixedNodes.slice(),
          freeMaskFixedDofCount: freeMask.freeMaskFixedDofCount,
        },
      };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      eng.destroy();
    },
  };
}
