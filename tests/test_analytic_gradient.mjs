import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  analyticGradient,
  analyticGradientFull,
  energy,
  modelFromCanonical,
  modelFromFold,
} from "../webdemo/solver.js";
import { makeMiuraSheet } from "../webdemo/sheetgen.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const EPS_FD = 1.0e-6;
const REL_TOL = 1.0e-5;

function loadCanonicalFixture(path) {
  const payload = JSON.parse(readFileSync(join(root, path), "utf8"));
  return modelFromCanonical(payload.model || payload);
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function modelSpan(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[i + axis]);
      max[axis] = Math.max(max[axis], positions[i + axis]);
    }
  }
  return Math.max(...min.map((value, axis) => max[axis] - value), 1.0);
}

function perturbedPositions(model, seed, amplitudeScale = 0.015) {
  const rng = makeRng(seed);
  const out = new Float64Array(model.positions0);
  const amplitude = modelSpan(out) * amplitudeScale;
  for (let i = 0; i < out.length; i += 1) out[i] += amplitude * (2.0 * rng() - 1.0);
  return out;
}

function deterministicExternalForces(length, seed) {
  const rng = makeRng(seed);
  const out = new Float64Array(length);
  for (let i = 0; i < out.length; i += 1) out[i] = 0.02 * (2.0 * rng() - 1.0);
  return out;
}

function finiteDifferenceGradient(model, positions, externalForces = null) {
  const grad = new Float64Array(positions.length);
  for (let dof = 0; dof < positions.length; dof += 1) {
    const base = positions[dof];
    positions[dof] = base + EPS_FD;
    const plus = energy(model, positions, externalForces);
    positions[dof] = base - EPS_FD;
    const minus = energy(model, positions, externalForces);
    positions[dof] = base;
    grad[dof] = (plus - minus) / (2.0 * EPS_FD);
  }
  return grad;
}

function compareGradients(model, positions, externalForces) {
  const analytic = analyticGradientFull(model, positions, externalForces);
  const fd = finiteDifferenceGradient(model, positions, externalForces);
  let maxRelative = 0.0;
  let maxAbsolute = 0.0;
  let maxDof = -1;
  for (let i = 0; i < fd.length; i += 1) {
    const absolute = Math.abs(analytic[i] - fd[i]);
    const relative = absolute / (1.0 + Math.abs(fd[i]));
    if (relative > maxRelative) {
      maxRelative = relative;
      maxAbsolute = absolute;
      maxDof = i;
    }
  }
  return { maxRelative, maxAbsolute, maxDof };
}

function assertWrapperMatchesFull(model, positions, externalForces) {
  const freeDofs = [];
  for (let dof = 0; dof < positions.length; dof += 1) {
    if (dof % 5 !== 0) freeDofs.push(dof);
  }
  const full = analyticGradientFull(model, positions, externalForces);
  const masked = analyticGradient(model, positions, freeDofs, externalForces);
  assert.equal(masked.length, freeDofs.length, "analyticGradient must return one value per free DOF");
  for (let i = 0; i < freeDofs.length; i += 1) {
    assert.equal(masked[i], full[freeDofs[i]], `freeDof ${freeDofs[i]} must mask full gradient exactly`);
  }
}

function makeMiuraModel(rows, cols) {
  const fold = makeMiuraSheet({
    rows,
    cols,
    a: 1.0,
    b: 1.2,
    angleDeg: 60.0,
    restAngleDeg: 42.0,
    foldDepth: 0.04,
    discretization: "single",
  });
  return modelFromFold(fold, { axialStiffness: 30.0, creaseStiffness: 0.9, facetStiffness: 0.9 });
}

function timedMs(fn, cycles) {
  fn();
  const start = performance.now();
  for (let i = 0; i < cycles; i += 1) fn();
  return (performance.now() - start) / cycles;
}

const cases = [
  { name: "single_degree4_vertex", model: loadCanonicalFixture("webdemo/data/playground_m1_single_vertex.json") },
  { name: "miura_3x3", model: makeMiuraModel(3, 3) },
  { name: "miura_6x6", model: makeMiuraModel(6, 6) },
  { name: "seam_cylinder", model: loadCanonicalFixture("webdemo/data/playground_seam_cylinder.json") },
];

const seeds = [0xA11CE, 0xB0B, 0xC0FFEE];
const comparisons = [];
let maxRelative = 0.0;
for (const row of cases) {
  for (const seed of seeds) {
    const positions = perturbedPositions(row.model, seed);
    const externalForces = deterministicExternalForces(positions.length, seed ^ 0x51A7);
    assertWrapperMatchesFull(row.model, positions, externalForces);
    const comparison = compareGradients(row.model, positions, externalForces);
    maxRelative = Math.max(maxRelative, comparison.maxRelative);
    assert.ok(
      comparison.maxRelative <= REL_TOL,
      `${row.name} seed ${seed} max rel ${comparison.maxRelative} abs ${comparison.maxAbsolute} dof ${comparison.maxDof}`,
    );
    comparisons.push({
      case: row.name,
      seed,
      nodes: row.model.nodeCount,
      bars: row.model.bars.length,
      hinges: row.model.hinges.length,
      ...comparison,
    });
  }
}

const scaleRows = [];
for (const [name, model, cycles] of [
  ["miura_1x1", makeMiuraModel(1, 1), 30],
  ["miura_3x3", makeMiuraModel(3, 3), 15],
  ["miura_6x6", makeMiuraModel(6, 6), 8],
]) {
  const positions = perturbedPositions(model, 0x51A7);
  const externalForces = deterministicExternalForces(positions.length, 0xA6AD);
  const analyticMs = timedMs(() => analyticGradientFull(model, positions, externalForces), cycles);
  const fdMs = timedMs(() => finiteDifferenceGradient(model, positions, externalForces), 1);
  scaleRows.push({
    name,
    nodes: model.nodeCount,
    bars: model.bars.length,
    hinges: model.hinges.length,
    dofs: positions.length,
    analytic_ms: analyticMs,
    fd_ms: fdMs,
    fd_over_analytic: fdMs / Math.max(analyticMs, Number.MIN_VALUE),
  });
}

const largest = scaleRows[scaleRows.length - 1];
assert.ok(largest.fd_over_analytic > 2.0, `expected analytic gradient to beat FD on 6x6, got ${largest.fd_over_analytic}`);

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "Z");
const runDir = join(root, "runs", `tmp_a-grad_${stamp}`);
const summary = {
  max_relative_error: maxRelative,
  tolerance: REL_TOL,
  comparisons,
  scale: scaleRows,
  output_dir: runDir,
};
await mkdir(runDir, { recursive: true });
await writeFile(join(runDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);

console.log(JSON.stringify(summary, null, 2));
