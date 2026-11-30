import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createSession } from "../webdemo/headless_session.mjs";

const FIXTURE = new URL("../webdemo/data/playground_tri_prism_3square.json", import.meta.url);
const KRESLING_FIXTURE = new URL("../webdemo/data/playground_kresling_foldweld.json", import.meta.url);
const ROTATION_LIMIT_DEG = 0.01;
const TRANSLATION_LIMIT = 1.0e-3;

function centroid(rows) {
  return [0, 1, 2].map((axis) => rows.reduce((sum, row) => sum + row[axis], 0) / rows.length);
}

function centered(rows) {
  const center = centroid(rows);
  return { center, points: rows.map((row) => row.map((value, axis) => value - center[axis])) };
}

function covariance3(moving, target) {
  const out = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (let index = 0; index < moving.length; index += 1) {
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) out[row][col] += moving[index][row] * target[index][col];
    }
  }
  return out;
}

function hornMatrix(h) {
  const [hxx, hxy, hxz] = h[0];
  const [hyx, hyy, hyz] = h[1];
  const [hzx, hzy, hzz] = h[2];
  const trace = hxx + hyy + hzz;
  return [
    [trace, hyz - hzy, hzx - hxz, hxy - hyx],
    [hyz - hzy, hxx - hyy - hzz, hxy + hyx, hzx + hxz],
    [hzx - hxz, hxy + hyx, -hxx + hyy - hzz, hyz + hzy],
    [hxy - hyx, hzx + hxz, hyz + hzy, -hxx - hyy + hzz],
  ];
}

function matVec(matrix, vector) {
  return matrix.map((row) => row.reduce((sum, value, index) => sum + value * vector[index], 0));
}

function normalize(vector) {
  const length = Math.hypot(...vector);
  return length > 1.0e-14 ? vector.map((value) => value / length) : [1, 0, 0, 0];
}

function largestQuaternion(matrix) {
  const starts = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [0.5, 0.5, 0.5, 0.5]];
  let best = starts[0];
  let bestValue = -Infinity;
  for (const start of starts) {
    let q = normalize(start);
    for (let iteration = 0; iteration < 80; iteration += 1) q = normalize(matVec(matrix, q));
    const mq = matVec(matrix, q);
    const value = q.reduce((sum, item, index) => sum + item * mq[index], 0);
    if (value > bestValue) {
      bestValue = value;
      best = q;
    }
  }
  return best;
}

function rotationFromQuaternion(input) {
  const [w, x, y, z] = normalize(input);
  return [
    [1 - 2 * y * y - 2 * z * z, 2 * x * y - 2 * z * w, 2 * x * z + 2 * y * w],
    [2 * x * y + 2 * z * w, 1 - 2 * x * x - 2 * z * z, 2 * y * z - 2 * x * w],
    [2 * x * z - 2 * y * w, 2 * y * z + 2 * x * w, 1 - 2 * x * x - 2 * y * y],
  ];
}

function transpose(matrix) {
  return matrix[0].map((_, column) => matrix.map((row) => row[column]));
}

function rotate(matrix, point) {
  return matrix.map((row) => row.reduce((sum, value, index) => sum + value * point[index], 0));
}

function rms(matrix, moving, target) {
  const sumSq = moving.reduce((sum, point, index) => {
    const transformed = rotate(matrix, point);
    return sum + transformed.reduce((rowSum, value, axis) => rowSum + (value - target[index][axis]) ** 2, 0);
  }, 0);
  return Math.sqrt(sumSq / moving.length);
}

function rigidDrift(beforeRows, afterRows) {
  assert.equal(beforeRows.length, afterRows.length, "frame comparison needs one-to-one surviving rows");
  const before = centered(beforeRows);
  const after = centered(afterRows);
  const candidate = rotationFromQuaternion(largestQuaternion(hornMatrix(covariance3(before.points, after.points))));
  const inverse = transpose(candidate);
  const rotation = rms(candidate, before.points, after.points) <= rms(inverse, before.points, after.points)
    ? candidate : inverse;
  const rotatedCenter = rotate(rotation, before.center);
  const translation = after.center.map((value, axis) => value - rotatedCenter[axis]);
  const trace = rotation[0][0] + rotation[1][1] + rotation[2][2];
  const angleDeg = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180 / Math.PI;
  return {
    rotationDeg: angleDeg,
    translation: Math.hypot(...translation),
    residualRms: rms(rotation, before.points, after.points),
  };
}

function assertFramePreserved(beforeRows, afterRows, label) {
  const drift = rigidDrift(beforeRows, afterRows);
  assert.ok(drift.rotationDeg < ROTATION_LIMIT_DEG, `${label}: rigid rotation ${drift.rotationDeg}deg >= ${ROTATION_LIMIT_DEG}deg`);
  assert.ok(drift.translation < TRANSLATION_LIMIT, `${label}: translation ${drift.translation} >= ${TRANSLATION_LIMIT}`);
  return drift;
}

function transformRows(rows, angleDeg, translation) {
  const angle = angleDeg * Math.PI / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return rows.map(([x, y, z]) => [
    c * x - s * y + translation[0],
    s * x + c * y + translation[1],
    z + translation[2],
  ]);
}

function flatRows(values) {
  return values.flatMap((row) => row.map(Number));
}

function rowsFromFlat(values) {
  const flat = Array.from(values, Number);
  const rows = [];
  for (let index = 0; index < flat.length; index += 3) rows.push(flat.slice(index, index + 3));
  return rows;
}

const payload = JSON.parse(await readFile(FIXTURE, "utf8"));
payload.anchors = [{ node: 7, axes: [1, 1, 1] }];
const liveRows = transformRows(payload.x_folded_embedding, 37, [17, -11, 5]);
const session = await createSession();

try {
  const loaded = await session.loadDocument(payload, { foldProgress: 0, foldPercent: 0, iterationsPerStep: 1 });
  assert.equal(loaded.fixedDofCount, 3, "positive control: the pre-weld default anchor is active");

  const { stageA, stageB } = await session.foldWeldClose({
    requestId: "frame-preservation",
    explicitEdgePairs: [[[0, 4], [3, 7]]],
    seedFrac: 0.9,
    maxIterations: 80000,
    embedding: "folded",
    hingeRest: "embedding",
    params: { foldProgress: 1, foldPercent: 1 },
    liveFoldedPositions: flatRows(liveRows),
  });

  assert.equal(stageA.embeddingSource, "payload", "payload embedding remains the shape authority");
  assert.equal(stageA.embeddingFrameSource, "live-message", "live world coordinates become the frame authority");
  assert.ok(stageA.embeddingFrameRmsRel < 1.0e-10, `known rigid-frame input must align exactly (${stageA.embeddingFrameRmsRel})`);
  assert.ok(stageA.seamMaxGap < 1.0e-2, `closed prism seam must remain closed (${stageA.seamMaxGap})`);
  assert.ok(stageB.weldedPayload, "weld must still produce a promoted payload");
  assert.equal(stageB.weldedPayload.model.node_count, 6, "weld topology must still merge 8 nodes to 6");
  assert.equal(stageB.weldedPayload.current_state, undefined, "promoted shape must remain payload-authored rather than solver-baked");

  const promoted = await session.loadDocument(stageB.weldedPayload, {
    foldProgress: 1,
    foldPercent: 1,
    iterationsPerStep: 1,
  });
  const payloadRows = stageB.weldedPayload.model.positions0.map((row) => row.map(Number));
  const stageBRows = rowsFromFlat(stageB.positions);
  const originalToCanonical = stageB.weldedPayload.model.original_to_canonical.map(Number);
  const weldedOriginalNodes = new Set(stageB.weldedPayload.model.weld_pairs.flatMap((pair) => pair.map(Number)));
  const beforeSurvivors = [];
  const payloadSurvivors = [];
  const stageBSurvivors = [];
  for (let original = 0; original < liveRows.length; original += 1) {
    if (weldedOriginalNodes.has(original)) continue;
    beforeSurvivors.push(liveRows[original]);
    payloadSurvivors.push(payloadRows[originalToCanonical[original]]);
    stageBSurvivors.push(stageBRows[originalToCanonical[original]]);
  }
  const payloadDrift = assertFramePreserved(beforeSurvivors, payloadSurvivors, "welded payload frame");
  const stageBDrift = assertFramePreserved(beforeSurvivors, stageBSurvivors, "stage-B frame");
  assert.equal(promoted.fixedDofCount, 3, "weld must not silently discard the default anchor");
  assert.deepEqual(promoted.anchors, [{ node: originalToCanonical[7], axes: [1, 1, 1] }], "anchor must map through the merged topology");
  assert.ok(Number(promoted.energy) < 1.0e-6, `welded prism remains force-neutral (E=${promoted.energy})`);
  assert.ok(Number(promoted.maxBarStrainPct) < 1.0e-3, `welded prism remains strain-free (${promoted.maxBarStrainPct}%)`);

  const negativeControl = transformRows(payloadSurvivors, 12, [3, -2, 1]);
  assert.throws(
    () => assertFramePreserved(beforeSurvivors, negativeControl, "negative control"),
    /rigid rotation|translation/,
    "negative control: the same gate must reject an injected rigid transform",
  );

  console.log(JSON.stringify({
    ok: true,
    frame: { payload: payloadDrift, stageB: stageBDrift },
    embeddingFrameRmsRel: stageA.embeddingFrameRmsRel,
    seamMaxGap: stageA.seamMaxGap,
    nodeCount: [8, 6],
    fixedDofCount: [loaded.fixedDofCount, promoted.fixedDofCount],
    energy: promoted.energy,
    maxBarStrainPct: promoted.maxBarStrainPct,
    negativeControl: "rejected",
  }, null, 2));
} finally {
  await session.close();
}

const kreslingPayload = JSON.parse(await readFile(KRESLING_FIXTURE, "utf8"));
const kreslingLiveRows = transformRows(kreslingPayload.x_folded_embedding, -29, [-8, 23, 4]);
const kreslingSession = await createSession();

try {
  const loaded = await kreslingSession.loadDocument(kreslingPayload, {
    foldProgress: 0,
    foldPercent: 0,
    iterationsPerStep: 1,
  });
  const { stageA, stageB } = await kreslingSession.foldWeldClose({
    requestId: "kresling-frame-preservation",
    weldEdges: ["e_column_0", "e_column_6"],
    seedFrac: 0.1,
    embedding: "folded",
    hingeRest: "embedding",
    liveFoldedPositions: flatRows(kreslingLiveRows),
  });

  assert.equal(stageA.embeddingSource, "payload", "Kresling keeps its authored closed shape");
  assert.equal(stageA.embeddingFrameSource, "live-message", "Kresling takes its world frame from the live model");
  assert.equal(stageB.weldedPayload.model.node_count, 12, "Kresling weld must still merge 14 nodes to 12");
  assert.ok(stageB.energy < 1.0e-3, `Kresling welded energy must remain near zero (${stageB.energy})`);
  assert.ok(stageB.maxBarStrain < 1.0e-3, `Kresling welded strain must remain near zero (${stageB.maxBarStrain})`);

  const payloadRows = stageB.weldedPayload.model.positions0.map((row) => row.map(Number));
  const stageBRows = rowsFromFlat(stageB.positions);
  const originalToCanonical = stageB.weldedPayload.model.original_to_canonical.map(Number);
  const weldedOriginalNodes = new Set(stageB.weldedPayload.model.weld_pairs.flatMap((pair) => pair.map(Number)));
  const beforeSurvivors = [];
  const payloadSurvivors = [];
  const stageBSurvivors = [];
  for (let original = 0; original < kreslingLiveRows.length; original += 1) {
    if (weldedOriginalNodes.has(original)) continue;
    beforeSurvivors.push(kreslingLiveRows[original]);
    payloadSurvivors.push(payloadRows[originalToCanonical[original]]);
    stageBSurvivors.push(stageBRows[originalToCanonical[original]]);
  }
  const payloadDrift = assertFramePreserved(beforeSurvivors, payloadSurvivors, "Kresling welded payload frame");
  const stageBDrift = assertFramePreserved(beforeSurvivors, stageBSurvivors, "Kresling stage-B frame");
  const seamMaxGap = Math.max(...stageB.weldedPayload.model.weld_pairs.map(([a, b]) => {
    const pa = stageBRows[originalToCanonical[Number(a)]];
    const pb = stageBRows[originalToCanonical[Number(b)]];
    return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
  }));
  assert.ok(seamMaxGap < 1.0e-10, `Kresling welded seam must be coincident (${seamMaxGap})`);
  assert.deepEqual(stageB.weldedPayload.anchors, [{
    id: "bottom_ring",
    label: "pin one bottom vertex",
    vertex_ids: ["v_b_0"],
    nodes: [0],
  }], "Kresling default anchor must remain explicit after weld");

  const promoted = await kreslingSession.loadDocument(stageB.weldedPayload, {
    foldProgress: 1,
    foldPercent: 1,
    iterationsPerStep: 1,
  });
  assert.equal(promoted.fixedDofCount, loaded.fixedDofCount, "Kresling fixed DOFs must survive weld promotion");
  assert.equal(stageB.weldedPayload.interaction_hints.welded_closed, true,
    "Kresling welded payload must retain the read-only CP marker");

  console.log(JSON.stringify({
    ok: true,
    kresling: {
      frame: { payload: payloadDrift, stageB: stageBDrift },
      seamMaxGap,
      nodeCount: [14, 12],
      fixedDofCount: [loaded.fixedDofCount, promoted.fixedDofCount],
      weldedClosed: stageB.weldedPayload.interaction_hints.welded_closed,
      energy: stageB.energy,
      maxBarStrain: stageB.maxBarStrain,
    },
  }, null, 2));
} finally {
  await kreslingSession.close();
}
