import assert from "node:assert/strict";

import { createGestureSessionRegistry, GestureSessionError } from "../webdemo/store/gesture_session.mjs";
import {
  createRuntimeActuationRegistry,
  RuntimeActuationError,
} from "../webdemo/store/runtime_actuation_registry.mjs";
import { defaultDocument } from "../webdemo/store/op_schema.mjs";
import { reduceDocumentCommand } from "../webdemo/store/reducers/document.mjs";

function moveArgs(amount) {
  return {
    vertexId: "v_0",
    direction: [0, 0, 1],
    amount,
    space: "document",
    preconditionPosition: [0, 0, 0],
  };
}

function forceArgs(patch = {}) {
  return {
    actuationId: "act_drag_1",
    clientRequestId: "req_drag_1",
    nodeId: "v_0",
    direction: [0, 0, -2],
    magnitude: 4,
    space: "world",
    mode: "hold",
    termination: { kind: "explicit-release" },
    iterations: 8,
    ...patch,
  };
}

const baseHeads = {
  logHead: { machineEpoch: "epoch_test", logSeq: 0, entryHash: null },
  documentHead: { documentRevision: 0, documentHash: "sha256:" + "0".repeat(64) },
};

// M2: one hundred hot-path previews coalesce into one durable command.
{
  let now = 1_000;
  let commits = 0;
  const gestures = createGestureSessionRegistry({ now: () => now, idFactory: () => "gesture_1" });
  const begun = gestures.begin({
    commandId: "org.origami.geometry.vertex.move",
    args: moveArgs(0),
    baseHeads,
    coalesceKey: "vertex:v_0",
    maxLifetimeMs: 5_000,
  });
  for (let update = 1; update <= 100; update += 1) gestures.update(begun.gestureId, moveArgs(update / 100));
  const committed = await gestures.commit(begun.gestureId, async (command) => {
    commits += 1;
    return { revisionDelta: 1, args: command.args };
  });
  assert.equal(commits, 1);
  assert.equal(committed.command.updateCount, 100);
  assert.equal(committed.command.args.amount, 1);
  assert.equal(committed.result.revisionDelta, 1);
  assert.equal(gestures.activeCount, 0);
  now += 1;
}

// Cancel, blur/disconnect, timeout: every branch discards the draft and commits 0.
{
  let now = 10;
  let nextId = 0;
  const gestures = createGestureSessionRegistry({ now: () => now, idFactory: () => `gesture_cancel_${++nextId}` });
  const cancelled = gestures.begin({ commandId: "org.origami.geometry.vertex.move", args: moveArgs(1), baseHeads });
  assert.equal(gestures.cancel(cancelled.gestureId, "pointercancel").committedTransactions, 0);
  const blurred = gestures.begin({ commandId: "org.origami.geometry.vertex.move", args: moveArgs(2), baseHeads });
  assert.equal(gestures.close("window-blur").find((item) => item.gestureId === blurred.gestureId).committedTransactions, 0);

  const timeoutRegistry = createGestureSessionRegistry({ now: () => now, idFactory: () => "gesture_timeout" });
  timeoutRegistry.begin({ commandId: "org.origami.geometry.vertex.move", args: moveArgs(3), baseHeads, maxLifetimeMs: 20 });
  now = 31;
  assert.deepEqual(timeoutRegistry.expire(), [{ gestureId: "gesture_timeout", status: "expired", committedTransactions: 0 }]);
  assert.equal(timeoutRegistry.activeCount, 0);
}

// A failed CAS keeps the coalesced draft; it never retries/commits implicitly.
{
  let attempts = 0;
  const gestures = createGestureSessionRegistry({ idFactory: () => "gesture_conflict" });
  const begun = gestures.begin({ commandId: "org.origami.geometry.vertex.move", args: moveArgs(1), baseHeads });
  await assert.rejects(
    gestures.commit(begun.gestureId, async () => {
      attempts += 1;
      const error = new Error("conflict");
      error.status = 409;
      throw error;
    }),
    (error) => error.status === 409 && error.gesture?.status === "active",
  );
  assert.equal(attempts, 1);
  assert.equal(gestures.get(begun.gestureId).args.amount, 1);
  assert.equal(gestures.cancel(begun.gestureId, "conflict-discard").committedTransactions, 0);
}

// Reverse operation restores the materialized document exactly (the log may grow;
// the document head/hash is the inverse invariant).
{
  const original = defaultDocument("doc_gesture", {
    geometry: { verticesById: { v_0: { position: [0, 0, 0] } }, edgesById: {}, facesById: {} },
  });
  const moved = await reduceDocumentCommand("org.origami.geometry.vertex.move", moveArgs(2.5), original, {});
  const reverted = await reduceDocumentCommand("org.origami.geometry.vertex.move", {
    ...moveArgs(-2.5),
    preconditionPosition: [0, 0, 2.5],
  }, moved.document, {});
  assert.deepEqual(reverted.document, original);
}

// Runtime delivery: ack loss/retry executes the physical effect once and returns
// a byte-equivalent receipt. Payload reuse with the same key is fail-loud.
{
  const runtime = createRuntimeActuationRegistry({ sessionId: "session_1", modeGeneration: 3 });
  const context = { sessionId: "session_1", modeGeneration: 3 };
  let applications = 0;
  const apply = () => { applications += 1; };
  const first = await runtime.apply(forceArgs(), context, apply);
  const retry = await runtime.apply(forceArgs(), context, apply);
  assert.deepEqual(retry, first);
  assert.equal(applications, 1);
  assert.equal(runtime.snapshot().active.length, 1);
  await assert.rejects(
    runtime.apply(forceArgs({ magnitude: 5 }), context, apply),
    (error) => error instanceof RuntimeActuationError && error.code === "runtime_idempotency_key_reuse",
  );

  let releases = 0;
  const releaseArgs = { actuationId: "act_drag_1", clientRequestId: "req_release_1", iterations: 10 };
  const released = await runtime.release(releaseArgs, context, () => { releases += 1; });
  const releaseRetry = await runtime.release(releaseArgs, context, () => { releases += 1; });
  assert.deepEqual(releaseRetry, released);
  assert.equal(releases, 1);
  assert.equal(runtime.snapshot().active.length, 0, "explicit release must leave force 0");
}

// Solver-step expiry releases a hold; generation advance cleans remaining holds
// before accepting the new generation. Old-generation retries stay red.
{
  const runtime = createRuntimeActuationRegistry({ sessionId: "session_2", modeGeneration: 0 });
  const generation0 = { sessionId: "session_2", modeGeneration: 0 };
  await runtime.apply(forceArgs({
    actuationId: "act_expire",
    clientRequestId: "req_expire",
    termination: { kind: "solver-steps", steps: 3 },
  }), generation0);
  let expirations = 0;
  assert.equal((await runtime.advanceSolverSteps(2, () => { expirations += 1; })).length, 0);
  const expired = await runtime.advanceSolverSteps(1, () => { expirations += 1; });
  assert.equal(expired[0].status, "expired");
  assert.equal(expirations, 1);
  assert.equal(runtime.snapshot().active.length, 0, "expiry must leave force 0");

  await runtime.apply(forceArgs({ actuationId: "act_generation", clientRequestId: "req_generation" }), generation0);
  let generationCleanups = 0;
  await runtime.transitionGeneration(1, () => { generationCleanups += 1; });
  assert.equal(generationCleanups, 1);
  assert.equal(runtime.snapshot().active.length, 0, "generation transition must leave force 0");
  await assert.rejects(
    runtime.apply(forceArgs({ actuationId: "act_stale", clientRequestId: "req_stale" }), generation0),
    (error) => error.code === "stale_runtime_session",
  );
}

// Disconnect cleanup is idempotent and forbids silent promotion of in-flight work.
{
  const runtime = createRuntimeActuationRegistry({ sessionId: "session_3", modeGeneration: 2 });
  const context = { sessionId: "session_3", modeGeneration: 2 };
  await runtime.apply(forceArgs({ actuationId: "act_disconnect", clientRequestId: "req_disconnect" }), context);
  let cleanups = 0;
  await runtime.disconnect(() => { cleanups += 1; });
  await runtime.disconnect(() => { cleanups += 1; });
  assert.equal(cleanups, 1);
  assert.equal(runtime.snapshot().active.length, 0, "disconnect must leave force 0");
  await assert.rejects(
    runtime.release({ actuationId: "act_disconnect", clientRequestId: "req_after_close" }, context),
    (error) => error.code === "stale_runtime_session",
  );
}

assert.throws(
  () => createGestureSessionRegistry({ idFactory: () => "bad id" }).begin({ commandId: "move", args: {}, baseHeads }),
  (error) => error instanceof GestureSessionError && error.code === "invalid_gesture",
);

console.log("test_store_gesture_runtime.mjs: ok");
