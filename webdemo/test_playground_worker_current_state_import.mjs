import { Worker } from "node:worker_threads";
import assert from "node:assert/strict";

const workerUrl = new URL("./playground_worker.js", import.meta.url).href;
const worker = new Worker(`
  import { parentPort } from "node:worker_threads";
  globalThis.self = {
    postMessage(message) { parentPort.postMessage(message); },
    onmessage: null,
  };
  parentPort.on("message", (data) => globalThis.self.onmessage({ data }));
  await import(${JSON.stringify(workerUrl)});
`, { eval: true, type: "module" });

function send(message, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      worker.off("message", onMessage);
      reject(new Error(`timeout waiting for ${message.type}`));
    }, timeoutMs);
    function onMessage(response) {
      if (response?.type === "error") {
        clearTimeout(timeout);
        worker.off("message", onMessage);
        reject(new Error(response.message));
        return;
      }
      clearTimeout(timeout);
      worker.off("message", onMessage);
      resolve(response);
    }
    worker.on("message", onMessage);
    worker.postMessage(message);
  });
}

function maxAbsDiff(a, b) {
  let out = 0;
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    out = Math.max(out, Math.abs(Number(a[index]) - Number(b[index])));
  }
  return out;
}

const savedPositionsByPayloadNode = [
  [0, 0, 0],
  [2, 0, 3],
  [2, 0, 3],
  [4, 0, 6],
];

const payload = {
  schema: "origami_design_playground_v1",
  schema_version: 1,
  name: "current-state-import-fixture",
  model_source: "json",
  nodes: [
    { id: "v0", canonical_index: 0 },
    { id: "v1a", canonical_index: 1 },
    { id: "v1b", canonical_index: 1 },
    { id: "v2", canonical_index: 2 },
  ],
  edges: [],
  anchors: [],
  model: {
    node_count: 3,
    positions0: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
    original_positions: [[0, 0, 0], [1, 0, 0], [1, 0, 0], [2, 0, 0]],
    original_to_canonical: [0, 1, 1, 2],
    bars: [],
    hinges: [],
    triangles: [],
    weld_pairs: [],
    preweld_gaps: [],
    metadata: {},
  },
  current_state: {
    fold_progress: 0.42,
    rest_angle_scale: 0.42,
    positions: savedPositionsByPayloadNode,
    anchors: [
      { node: 0, nodes: [0], axes: [1, 1, 1] },
      { node: 2, nodes: [2], axes: [1, 1, 1] },
    ],
  },
};

try {
  const restored = await send({ type: "loadModel", payload, iterations: 4 });
  assert.equal(restored.params.foldProgress, 0.42, "import must restore current_state fold progress");
  assert.deepEqual(restored.anchors.map((anchor) => anchor.node), [0, 2], "import must restore current_state anchors");
  assert.equal(restored.anchorMode, "user", "current_state anchors must import as the active user/session anchors");
  assert.deepEqual(Array.from(restored.positions), [
    0, 0, 0,
    2, 0, 3,
    4, 0, 6,
  ], "import must warm-start from current_state.positions, mapped through nodes[].canonical_index");

  const defaultModePayload = structuredClone(payload);
  defaultModePayload.anchors = structuredClone(payload.current_state.anchors);
  defaultModePayload.current_state.anchorMode = "default";
  defaultModePayload.current_state.userAnchors = null;
  const restoredDefault = await send({ type: "loadModel", payload: defaultModePayload, iterations: 0 });
  assert.equal(restoredDefault.anchorMode, "default", "explicit default anchorMode must override materialized current_state.anchors");
  assert.equal(restoredDefault.userAnchors, null, "default anchorMode must not invent explicit user anchors");
  assert.deepEqual(restoredDefault.anchors.map((anchor) => anchor.node), [0, 2], "default anchors must still derive from the document anchor set");

  const invalidUserMode = structuredClone(payload);
  invalidUserMode.current_state.anchorMode = "user";
  invalidUserMode.current_state.userAnchors = null;
  delete invalidUserMode.current_state.anchors;
  await assert.rejects(
    send({ type: "loadModel", payload: invalidUserMode, iterations: 0 }),
    /anchorMode=user requires userAnchors or anchors/,
    "inconsistent explicit user mode must fail loudly instead of changing constraint semantics",
  );

  const legacy = structuredClone(payload);
  delete legacy.current_state;
  const legacyState = await send({ type: "loadModel", payload: legacy, params: { foldProgress: 0.2 }, iterations: 0 });
  const legacyRest = [
    0, 0, 0,
    1, 0, 0,
    2, 0, 0,
  ];
  assert(maxAbsDiff(legacyState.positions, legacyRest) < 0.02, "legacy payloads without current_state must keep the old rest-seeded import path");
  assert(maxAbsDiff(legacyState.positions, restored.positions) > 1.0, "legacy payloads must not inherit a previous current_state warm-start");

  console.log("test_playground_worker_current_state_import.mjs: ok");
} finally {
  await worker.terminate();
}
