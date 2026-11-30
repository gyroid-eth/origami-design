import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  enforceLinearConstraintPositions,
  modelFromCanonical,
  normalizeLinearConstraints,
  projectLinearConstraintsToFreeDofs,
  projectLinearConstraintVectors,
  solve,
} from "../webdemo/solver.js";
import { relax } from "../webdemo/dynamics.mjs";
import { createSession } from "../webdemo/headless_session.mjs";

const EPS = 1.0e-11;

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function pointAt(flat, node) {
  return Array.from(flat.slice(3 * node, 3 * node + 3), Number);
}

function maxAbsDelta(a, b) {
  assert.equal(a.length, b.length);
  let maximum = 0;
  for (let index = 0; index < a.length; index += 1) maximum = Math.max(maximum, Math.abs(a[index] - b[index]));
  return maximum;
}

function centroid(state, nodes) {
  return [0, 1, 2].map((axis) => (
    nodes.reduce((sum, nodeIndex) => sum + Number(state.positions[3 * nodeIndex + axis]), 0) / nodes.length
  ));
}

function subtract3(a, b) {
  return a.map((value, axis) => value - b[axis]);
}

function unit3(vector) {
  const length = Math.hypot(...vector);
  assert.ok(length > EPS, "direction source must be non-zero");
  return vector.map((value) => value / length);
}

function ringHeight(state, bottomNodes, topNodes) {
  return Math.hypot(...subtract3(centroid(state, topNodes), centroid(state, bottomNodes)));
}

function ringTwistDeg(state, bottomNodes, topNodes, axis) {
  const bottomCenter = centroid(state, bottomNodes);
  const topCenter = centroid(state, topNodes);
  const radial = (position, center) => {
    const vector = subtract3(position, center);
    const along = dot3(vector, axis);
    return vector.map((value, component) => value - along * axis[component]);
  };
  const bottomRadial = unit3(radial(pointAt(state.positions, bottomNodes[0]), bottomCenter));
  const topRadial = unit3(radial(pointAt(state.positions, topNodes[0]), topCenter));
  const cross = [
    bottomRadial[1] * topRadial[2] - bottomRadial[2] * topRadial[1],
    bottomRadial[2] * topRadial[0] - bottomRadial[0] * topRadial[2],
    bottomRadial[0] * topRadial[1] - bottomRadial[1] * topRadial[0],
  ];
  return Math.atan2(dot3(cross, axis), dot3(bottomRadial, topRadial)) * 180 / Math.PI;
}

// Geometry-level positive control: enforcing the scalar constraint changes only
// the requested direction; projecting a gradient removes exactly that component.
const initialPoint = [2.5, -1.25, 0.75];
const distance = -3.2;
const [diagonal] = normalizeLinearConstraints([{
  node: 0,
  direction: [1, 2, -2],
  distance,
}], 1, initialPoint);
const moved = Float64Array.from(initialPoint);
enforceLinearConstraintPositions(moved, [diagonal]);
const displacement = pointAt(moved, 0).map((value, axis) => value - initialPoint[axis]);
assert.ok(Math.abs(dot3(displacement, diagonal.direction) - distance) < EPS,
  "the requested signed distance must be enforced along the normalized direction");
assert.ok(Math.hypot(...displacement.map((value, axis) => value - distance * diagonal.direction[axis])) < EPS,
  "position enforcement must not inject displacement into either orthogonal direction");

const rawGradient = Float64Array.from([4, -3, 2]);
const expectedAlong = dot3(Array.from(rawGradient), diagonal.direction);
projectLinearConstraintVectors(rawGradient, [diagonal]);
assert.ok(Math.abs(dot3(Array.from(rawGradient), diagonal.direction)) < EPS,
  "projected gradient must have no constrained-direction component");
assert.ok(Math.hypot(...rawGradient) > EPS && Math.abs(expectedAlong) > EPS,
  "projection positive control must retain a real orthogonal force and remove a real constrained force");

// distance=0 is an exact identity at the constraint boundary.
const identityPoint = Float64Array.from(initialPoint);
const [identity] = normalizeLinearConstraints([{
  node: 0,
  direction: [0.346, 0.929, -0.129],
  distance: 0,
}], 1, identityPoint);
enforceLinearConstraintPositions(identityPoint, [identity]);
assert.deepEqual(Array.from(identityPoint), initialPoint, "distance=0 must not move the node");

for (const direction of [[0, 0, 0], [1, Number.NaN, 0], [1, Number.POSITIVE_INFINITY, 0], [1, null, 0]]) {
  assert.throws(
    () => normalizeLinearConstraints([{ node: 0, direction, distance: 1 }], 1, initialPoint),
    (error) => error?.code === "invalid_linear_constraint" && /direction/.test(error.message),
    `invalid direction ${direction} must fail loudly`,
  );
}

const [anchorOverlapRequest] = normalizeLinearConstraints([{
  node: 0,
  direction: [1, 1, 0],
  distance: 2,
}], 1, initialPoint);
const partialProjection = projectLinearConstraintsToFreeDofs(
  [anchorOverlapRequest],
  [0],
  initialPoint,
);
assert.equal(partialProjection.active.length, 1);
assert.equal(partialProjection.blocked.length, 0);
assert.deepEqual(partialProjection.active[0].fixedAxes, [1, 0, 0]);
assert.ok(maxAbsDelta(partialProjection.active[0].direction, [0, 1, 0]) < EPS,
  "a pinned x component must project an oblique request into the free yz subspace");
assert.equal(partialProjection.active[0].projectedByFixedDofs, true,
  "anchor overlap projection must be observable");
const fullyBlockedProjection = projectLinearConstraintsToFreeDofs(
  [anchorOverlapRequest],
  [0, 1, 2],
  initialPoint,
);
assert.equal(fullyBlockedProjection.active.length, 0);
assert.equal(fullyBlockedProjection.blocked.length, 1);
assert.equal(fullyBlockedProjection.blocked[0].blockedByFixedDofs, true,
  "a fully pinned requested direction must be reported as blocked, not thrown or applied as force");

const payload = JSON.parse(await readFile(new URL("../webdemo/data/playground_miura_vertex.json", import.meta.url), "utf8"));
const model = modelFromCanonical(payload.model);
const node = model.nodeCount - 1;
const initial = new Float64Array(model.positions0);
initial[3 * node] += 0.8;
initial[3 * node + 1] -= 0.35;
initial[3 * node + 2] += 0.6;
const baseFixed = [0, 1, 2];
const axisFixed = [...baseFixed, 3 * node + 2];
const axisLinear = [{ node, direction: [0, 0, 1], targetProjection: initial[3 * node + 2] }];

// A basis-vector linear constraint is the same operation as the legacy mask.
const staticOptions = { initialPositions: initial, maxIterations: 80, tolerance: 1.0e-10, stepSize: 0.08 };
const staticAxis = solve(model, { ...staticOptions, fixedDofs: axisFixed });
const staticLinear = solve(model, { ...staticOptions, fixedDofs: baseFixed, linearConstraints: axisLinear });
assert.ok(maxAbsDelta(staticAxis.positions, staticLinear.positions) < 1.0e-12,
  "static solver basis-direction constraint must numerically match fixedDofs");
assert.ok(Math.abs(staticAxis.gradientNorm - staticLinear.gradientNorm) < 1.0e-14,
  "static solver basis-direction gradient norm must match fixedDofs");

const dynamicOptions = {
  initialPositions: initial,
  seed: { kind: "none" },
  damping: "viscous",
  viscous: 0.6,
  dtSafety: 0.5,
  gradTol: 0,
  keTol: 0,
  maxIterations: 120,
};
const dynamicAxis = relax(model, { ...dynamicOptions, fixedDofs: axisFixed });
const dynamicLinear = relax(model, { ...dynamicOptions, fixedDofs: baseFixed, linearConstraints: axisLinear });
assert.ok(maxAbsDelta(dynamicAxis.positions, dynamicLinear.positions) < 1.0e-12,
  "dynamic solver basis-direction constraint must numerically match fixedDofs");
assert.ok(Math.abs(dynamicAxis.gradientRms - dynamicLinear.gradientRms) < 1.0e-14,
  "dynamic solver basis-direction gradient RMS must match fixedDofs");

const overlapDistance = 0.25;
const overlapFixed = [...baseFixed, 3 * node];
const overlapLinear = [{ node, direction: [1, 1, 0], distance: overlapDistance }];
const staticOverlap = solve(model, {
  ...staticOptions,
  fixedDofs: overlapFixed,
  linearConstraints: overlapLinear,
});
assert.equal(staticOverlap.linearConstraintRequestedCount, 1);
assert.equal(staticOverlap.linearConstraintBlockedCount, 0);
assert.equal(staticOverlap.linearConstraintProjections[0].projectedByFixedDofs, true);
assert.ok(Math.abs(staticOverlap.positions[3 * node] - initial[3 * node]) < EPS,
  "static overlap projection must preserve the pinned x coordinate");
assert.ok(Math.abs(staticOverlap.positions[3 * node + 1] - (initial[3 * node + 1] + overlapDistance)) < EPS,
  "static overlap projection must apply the signed distance along the remaining free direction");
const dynamicOverlap = relax(model, {
  ...dynamicOptions,
  fixedDofs: overlapFixed,
  linearConstraints: overlapLinear,
});
assert.equal(dynamicOverlap.linearConstraintRequestedCount, 1);
assert.equal(dynamicOverlap.linearConstraintBlockedCount, 0);
assert.equal(dynamicOverlap.linearConstraintProjections[0].projectedByFixedDofs, true);
assert.ok(Math.abs(dynamicOverlap.positions[3 * node] - initial[3 * node]) < EPS,
  "dynamic overlap projection must preserve the pinned x coordinate");
assert.ok(Math.abs(dynamicOverlap.positions[3 * node + 1] - (initial[3 * node + 1] + overlapDistance)) < EPS,
  "dynamic overlap projection must keep the requested scalar displacement without drift");

// An oblique constraint removes one scalar DOF, while relaxation can still move
// in its orthogonal plane.  No fake force appears along the constrained direction.
const obliqueDirection = [0.346, 0.929, -0.129];
const obliqueInitial = new Float64Array(initial);
const [oblique] = normalizeLinearConstraints([{
  node,
  direction: obliqueDirection,
  distance: -0.4,
}], model.nodeCount, obliqueInitial);
enforceLinearConstraintPositions(obliqueInitial, [oblique]);
const obliqueStart = pointAt(obliqueInitial, node);
const obliqueResult = solve(model, {
  initialPositions: obliqueInitial,
  fixedDofs: baseFixed,
  linearConstraints: [oblique],
  maxIterations: 120,
  tolerance: 1.0e-10,
  stepSize: 0.08,
});
const obliqueEnd = pointAt(obliqueResult.positions, node);
const orthogonalMotion = obliqueEnd.map((value, axis) => value - obliqueStart[axis]);
assert.ok(Math.abs(dot3(orthogonalMotion, oblique.direction)) < 1.0e-9,
  "solver motion must remain in the two-dimensional plane orthogonal to d");
assert.ok(Math.hypot(...orthogonalMotion) > 1.0e-5,
  "both orthogonal directions must remain physically available rather than pinning xyz");
assert.ok(Math.abs(dot3(obliqueEnd, oblique.direction) - oblique.targetProjection) < 1.0e-9,
  "oblique scalar position must remain enforced after relaxation");

// Full worker/headless positive control.  Close a library Kresling in a deliberately
// oblique world frame, pin the bottom ring, and constrain each top-ring node only
// along the measured cylinder axis.  The two orthogonal DOFs must stay free so the
// Kresling can shorten and twist into its second stable state.
const kreslingPayload = JSON.parse(await readFile(
  new URL("../webdemo/data/converted/kresling.json", import.meta.url),
  "utf8",
));
const frameAngle = 55 * Math.PI / 180;
const frameCos = Math.cos(frameAngle);
const frameSin = Math.sin(frameAngle);
const liveFoldedRows = kreslingPayload.x_folded_embedding.map(([x, y, z]) => [
  frameCos * x + frameSin * z + 11,
  y - 7,
  -frameSin * x + frameCos * z + 3,
]);
const kreslingSession = await createSession();
let kreslingRecord = null;
try {
  await kreslingSession.loadDocument(kreslingPayload, { foldProgress: 0, iterationsPerStep: 1 });
  const { stageB } = await kreslingSession.foldWeldClose({
    seedFrac: 0.1,
    embedding: "folded",
    hingeRest: "embedding",
    liveFoldedPositions: liveFoldedRows.flat(),
  });
  assert.equal(stageB.positions.length / 3, 12, "Kresling weld positive control must merge 14 nodes to 12");
  await kreslingSession.loadDocument(stageB.weldedPayload, {
    foldProgress: 1,
    foldPercent: 1,
    iterationsPerStep: 1,
  });
  await kreslingSession.applyParams({
    axialStiffness: 10000,
    foldProgress: 1,
    foldPercent: 1,
  }, { iterations: 1 });

  const bottomNodes = [0, 1, 2, 3, 4, 5];
  const topNodes = [6, 7, 8, 9, 10, 11];
  await kreslingSession.setAnchors(bottomNodes.map((nodeIndex) => ({ node: nodeIndex, axes: [1, 1, 1] })));
  let state = kreslingSession.getState();
  const cylinderAxis = unit3(subtract3(centroid(state, topNodes), centroid(state, bottomNodes)));
  assert.ok(cylinderAxis.filter((component) => Math.abs(component) > 0.1).length >= 2,
    "positive control cylinder axis must be genuinely oblique, not a disguised world basis vector");
  const initialKresling = {
    height: ringHeight(state, bottomNodes, topNodes),
    twistDeg: ringTwistDeg(state, bottomNodes, topNodes, cylinderAxis),
    energy: state.energy,
  };

  const pinnedBefore = state.positions.slice();
  const pinnedRelaxCount = state.relaxRunCount;
  const pinnedDrive = await kreslingSession.send({
    type: "drag",
    node: bottomNodes[0],
    direction: cylinderAxis,
    distance: -4,
    iterations: 160,
  });
  assert.equal(maxAbsDelta(pinnedDrive.positions, pinnedBefore), 0,
    "driving a fully pinned node must not move or tear the model");
  assert.equal(pinnedDrive.relaxRunCount, pinnedRelaxCount,
    "a fully blocked drive must not advance relaxation");
  assert.equal(pinnedDrive.linearConstraintRequestedCount, 1);
  assert.equal(pinnedDrive.linearConstraintCount, 0);
  assert.equal(pinnedDrive.linearConstraintBlockedCount, 1);
  assert.equal(pinnedDrive.linearConstraintProjections[0].blockedByFixedDofs, true,
    "worker snapshot must expose why the requested drive was blocked");
  assert.equal(pinnedDrive.dragNoOp?.reason, "direction_blocked_by_fixed_dofs");

  const workerIdentityPositions = state.positions.slice();
  const workerIdentityRelaxCount = state.relaxRunCount;
  const workerIdentity = await kreslingSession.send({
    type: "drag",
    node: topNodes[0],
    direction: cylinderAxis,
    distance: 0,
    iterations: 160,
  });
  assert.equal(maxAbsDelta(workerIdentity.positions, workerIdentityPositions), 0,
    "worker distance=0 command must preserve every coordinate exactly");
  assert.equal(workerIdentity.relaxRunCount, workerIdentityRelaxCount,
    "worker distance=0 command must not advance relaxation");
  assert.equal(workerIdentity.dragNoOp?.reason, "zero_directional_distance");

  await assert.rejects(
    kreslingSession.send({
      type: "drag",
      node: topNodes[0],
      direction: [0, 0, 0],
      distance: -1,
      iterations: 1,
    }),
    /linear constraint:.*direction must be non-zero/,
    "worker boundary must fail loudly on a zero direction",
  );

  const held = [];
  for (let increment = 0; increment < 5; increment += 1) {
    state = kreslingSession.getState();
    const constraints = topNodes.map((nodeIndex) => ({
      node: nodeIndex,
      direction: cylinderAxis,
      distance: -4,
      referencePosition: pointAt(state.positions, nodeIndex),
    }));
    state = await kreslingSession.send({ type: "drag", constraints, iterations: 160 });
    held.push({
      height: ringHeight(state, bottomNodes, topNodes),
      twistDeg: ringTwistDeg(state, bottomNodes, topNodes, cylinderAxis),
      energy: state.energy,
      maxBarStrainPct: state.maxBarStrainPct,
      linearConstraintCount: state.linearConstraintCount,
      fixedDofCount: state.fixedDofCount,
    });
  }
  const deepestHold = held.at(-1);
  assert.equal(deepestHold.linearConstraintCount, topNodes.length,
    "worker must report one scalar constraint per driven top-ring node");
  assert.equal(deepestHold.fixedDofCount, 3 * bottomNodes.length,
    "directional top-ring constraints must not masquerade as 3-DOF Cartesian pins");
  assert.ok(deepestHold.height < initialKresling.height - 15,
    "oblique-axis drive must actually shorten the cylinder instead of sliding sideways");
  assert.ok(Math.abs(deepestHold.twistDeg - initialKresling.twistDeg) > 60,
    "the free orthogonal plane must permit the Kresling twist mode to emerge");
  assert.ok(deepestHold.maxBarStrainPct < 2,
    "axis-aligned scalar driving must not create the false high-strain barrier seen with xyz pinning");

  state = await kreslingSession.release(800);
  for (let settle = 0; settle < 8; settle += 1) state = await kreslingSession.step(120);
  const releasedKresling = {
    height: ringHeight(state, bottomNodes, topNodes),
    twistDeg: ringTwistDeg(state, bottomNodes, topNodes, cylinderAxis),
    energy: state.energy,
    maxBarStrainPct: state.maxBarStrainPct,
  };
  assert.ok(releasedKresling.height < initialKresling.height - 10,
    "after release the cylinder must stay on the shortened side instead of returning to its initial height");
  assert.ok(Math.abs(releasedKresling.twistDeg - initialKresling.twistDeg) > 50,
    "after release the twisted snap state must remain distinct from the initial branch");
  assert.ok(Number.isFinite(releasedKresling.energy) && releasedKresling.maxBarStrainPct < 2,
    "released snap state must remain finite and low-strain");
  kreslingRecord = { axis: cylinderAxis, initial: initialKresling, held, released: releasedKresling };
} finally {
  await kreslingSession.close();
}

console.log(JSON.stringify({
  ok: true,
  projection: { direction: diagonal.direction, distance, projectedGradient: Array.from(rawGradient) },
  identity: Array.from(identityPoint),
  axisParity: {
    staticMaxDelta: maxAbsDelta(staticAxis.positions, staticLinear.positions),
    dynamicMaxDelta: maxAbsDelta(dynamicAxis.positions, dynamicLinear.positions),
  },
  oblique: {
    direction: oblique.direction,
    orthogonalMotion: Math.hypot(...orthogonalMotion),
    projectionError: Math.abs(dot3(obliqueEnd, oblique.direction) - oblique.targetProjection),
  },
  kresling: kreslingRecord,
}, null, 2));
