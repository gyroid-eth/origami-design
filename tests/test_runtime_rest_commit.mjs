import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { runtimeRestAngleForHinge } from "../webdemo/runtime_rest.mjs";

const workerUrl = new URL("../webdemo/playground_worker.js", import.meta.url).href;
const harness = `
  import { parentPort } from "node:worker_threads";
  const bridge = { onmessage: null, postMessage: (message) => parentPort.postMessage(message) };
  globalThis.self = bridge;
  parentPort.on("message", (data) => bridge.onmessage?.({ data }));
  await import(${JSON.stringify(workerUrl)});
`;

function maxAbsRestDeg(state, predicate = () => true) {
  return (state.hinges || [])
    .filter(predicate)
    .reduce((acc, row) => Math.max(acc, Math.abs(Number(row.restDeg) || 0)), 0);
}

function maxResidualDeg(state, predicate = () => true) {
  return (state.hinges || [])
    .filter(predicate)
    .reduce((acc, row) => Math.max(acc, Math.abs(Number(row.residualAbsDeg) || 0)), 0);
}

function nodePosition(state, node) {
  return state.positions.slice(3 * node, 3 * node + 3);
}

function makeWorker() {
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(harness)}`), {
    type: "module",
    execArgv: [],
  });
  const queued = [];
  let pending = null;
  worker.on("message", (data) => {
    if (pending) {
      const { resolve, reject } = pending;
      pending = null;
      if (data.type === "error") reject(new Error(data.message));
      else resolve(data);
      return;
    }
    queued.push(data);
  });
  worker.on("error", (error) => {
    if (pending) {
      const { reject } = pending;
      pending = null;
      reject(error);
    } else {
      throw error;
    }
  });
  return {
    send(message) {
      return new Promise((resolve, reject) => {
        if (queued.length > 0) {
          const data = queued.shift();
          if (data.type === "error") reject(new Error(data.message));
          else resolve(data);
          return;
        }
        pending = { resolve, reject };
        worker.postMessage(message);
      });
    },
    close() {
      return worker.terminate();
    },
  };
}

assert.equal(runtimeRestAngleForHinge({ kind: "facet_bend", restAngle: Math.PI }, 0, { progress: 0.5 }), 0);
assert.equal(runtimeRestAngleForHinge({ kind: "crease", restAngle: 1.2 }, 0, { progress: 0.25 }), 0.3);
assert.equal(runtimeRestAngleForHinge({ kind: "facet", restAngle: 1.2 }, 0, { progress: 0.25, representation: "compliant" }), 1.2);

const payload = JSON.parse(readFileSync(new URL("./fixtures/_imported_od_baseline.json", import.meta.url), "utf8"));
const session = makeWorker();
try {
  const loaded = await session.send({
    type: "loadModel",
    payload,
    params: { foldProgress: 0, iterationsPerStep: 1 },
    iterations: 1,
  });
  assert.equal(loaded.importedDevelopableFold, true);
  assert.ok(maxAbsRestDeg(loaded, (row) => row.kind !== "facet_bend") < 1.0e-9, "foldProgress 0 load must keep imported rest flat");

  const dimpleNode = 10;
  const dimpled = loaded.positions.slice();
  dimpled[3 * dimpleNode + 2] += 0.35;
  const commit = await session.send({
    type: "commitRuntimeFoldState",
    source: "runtime-rest-test",
    foldProgress: 0.3,
    positions: dimpled,
  });
  assert.equal(commit.type, "runtimeRestCommit");
  assert.equal(commit.runtimeRestCommit.restSource, "target_fold_angle_x_foldProgress");
  assert.equal(commit.runtimeRestCommit.positionsCommitted, true);
  assert.ok(Math.abs(commit.params.foldProgress - 0.3) < 1.0e-12);
  assert.ok(maxAbsRestDeg(commit, (row) => row.kind !== "facet_bend") > 50, "commit must bake target_fold_angle x foldProgress into crease rest");
  assert.equal(maxAbsRestDeg(commit, (row) => row.kind === "facet_bend"), 0, "facet_bend rest must stay zero");
  assert.ok(maxResidualDeg(commit, (row) => row.kind !== "facet_bend") > 20, "commit must not make the dimpled state stress-free from measured dihedrals");

  const stepAtSameTarget = await session.send({ type: "step", iterations: 1 });
  assert.equal(stepAtSameTarget.success, true, "step at the committed target must treat runtime rest commit as already realized");
  assert.equal(stepAtSameTarget.foldDrive?.driver, "runtime_rest_commit");
  assert.equal(stepAtSameTarget.foldInfeasible, null);

  const beforeReleaseRest = maxAbsRestDeg(commit, (row) => row.kind !== "facet_bend");
  const dragTarget = nodePosition(commit, dimpleNode);
  dragTarget[2] += 0.05;
  await session.send({
    type: "drag",
    node: dimpleNode,
    position: dragTarget,
    axes: [0, 0, 1],
    iterations: 8,
  });
  const release = await session.send({ type: "release", iterations: 8 });
  const afterReleaseRest = maxAbsRestDeg(release, (row) => row.kind !== "facet_bend");
  assert.ok(Math.abs(afterReleaseRest - beforeReleaseRest) < 1.0e-9, "drag/release must retain committed runtime rest instead of reverting to flat rest");
  assert.ok(release.runtimeRestCommit, "release snapshot must retain the active runtime rest commit diagnostics");

  const inlineLoaded = await session.send({
    type: "loadModel",
    payload,
    params: { foldProgress: 0, iterationsPerStep: 1 },
    iterations: 1,
  });
  const inlineSeed = inlineLoaded.positions.slice();
  inlineSeed[3 * dimpleNode + 2] += 0.25;
  const inlineTarget = inlineSeed.slice(3 * dimpleNode, 3 * dimpleNode + 3);
  inlineTarget[2] += 0.05;
  const inlineDrag = await session.send({
    type: "drag",
    node: dimpleNode,
    position: inlineTarget,
    axes: [0, 0, 1],
    iterations: 1,
    seedPositions: inlineSeed,
    seedReason: "os-live-held",
    runtimeRestParams: { foldProgress: 0.3 },
  });
  assert.equal(inlineDrag.runtimeRestCommit.source, "drag.seedPositions");
  assert.ok(maxAbsRestDeg(inlineDrag, (row) => row.kind !== "facet_bend") > 50, "seeded drag must commit runtime rest before relaxing");
  const inlineRelease = await session.send({
    type: "release",
    iterations: 1,
    seedPositions: inlineDrag.positions,
    seedReason: "os-live-held",
    runtimeRestParams: { foldProgress: 0.3 },
  });
  assert.equal(inlineRelease.runtimeRestCommit.source, "release.seedPositions");
  assert.ok(maxAbsRestDeg(inlineRelease, (row) => row.kind !== "facet_bend") > 50, "seeded release must retain runtime rest");
} finally {
  await session.close();
}

console.log("test_runtime_rest_commit.mjs: ok");
