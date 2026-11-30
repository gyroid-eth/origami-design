import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createBrowserDocumentFacade } from "../webdemo/store/browser_document_facade.mjs";
import { createWorkerAuthorityGate } from "../webdemo/store/worker_authority.mjs";
import { PLAYGROUND_API_MIGRATION } from "../webdemo/store/write_migration_manifest.mjs";
import {
  installStoreModeApiDenyGuards,
  STORE_MODE_INTENTIONALLY_UNROUTED_API_METHODS,
  STORE_MODE_ROUTED_API_METHODS,
  validateStoreModeApiRouting,
} from "../webdemo/store/store_deny_observability.mjs";
import { openDocumentHost } from "../webdemo/store/document_store.mjs";
import { createTwinServer } from "../webdemo/twin-server/twin_server.mjs";

async function withTwin(options, callback) {
  const stateDir = await mkdtemp(join(tmpdir(), "origami-browser-cutover-state-"));
  const twin = createTwinServer({ stateDir, ...options });
  await twin.loadSnapshots();
  await new Promise((resolve, reject) => {
    twin.server.once("error", reject);
    twin.server.listen(0, "127.0.0.1", () => { twin.server.off("error", reject); resolve(); });
  });
  try {
    await callback(`http://127.0.0.1:${twin.server.address().port}`, twin);
  } finally {
    await new Promise((resolve) => twin.server.close(resolve));
    await twin.closeDocumentHost();
    await rm(stateDir, { recursive: true, force: true });
  }
}

async function testDormantFailsClosed() {
  await withTwin({ documentStoreEnabled: false }, async (baseUrl) => {
    const facade = createBrowserDocumentFacade({ baseUrl, docId: "doc_dormant", machineEpoch: "epoch_dormant", tabId: "tab_dormant" });
    await assert.rejects(facade.connect(), (error) => error.code === "document_store_disabled");
  });
}

async function testBrowserFacadeCommitAndFences() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-browser-cutover-store-"));
  const host = await openDocumentHost({ storeDir, hostname: "browser-cutover" });
  try {
    await withTwin({ documentStoreEnabled: true, documentHost: host }, async (baseUrl) => {
      let browserFetchReceiverVerified = false;
      function browserBrandedFetch(...args) {
        if (this !== globalThis) throw new TypeError("Illegal invocation");
        browserFetchReceiverVerified = true;
        return fetch(...args);
      }
      const facade = createBrowserDocumentFacade({
        baseUrl,
        docId: "doc_browser",
        machineEpoch: "epoch_browser",
        tabId: "tab_browser",
        fetchImpl: browserBrandedFetch,
      });
      const initial = await facade.connect();
      assert.equal(browserFetchReceiverVerified, true, "facade must call browser-native fetch with globalThis as receiver");
      assert.equal(initial.identity.docId, "doc_browser");
      assert.equal(initial.document.docId, "doc_browser");
      assert.equal(Object.isFrozen(initial), true);
      assert.throws(() => { initial.document.metadata.forged = true; }, TypeError);

      const importedPayload = {
        schema: "origami_design_playground_v1",
        name: "browser committed payload",
        model: { nodes: [], edges: [], triangles: [] },
      };
      const imported = await facade.importDocument(importedPayload, { clientRequestId: "req_browser_import" });
      assert.equal(imported.projection.document.name, importedPayload.name);
      assert.equal(imported.receipt.durableResult.documentBlobRef.startsWith("sha256:"), true);

      const [first, second] = await Promise.all([
        facade.setParameters({ foldProgress: 0.25 }, { clientRequestId: "req_browser_param_a" }),
        facade.setParameters({ creaseStiffness: 1.5 }, { clientRequestId: "req_browser_param_b" }),
      ]);
      assert.equal(first.projection.document.parameters.foldProgress, 0.25);
      assert.equal(second.projection.document.parameters.foldProgress, 0.25, "same-tab browser writes must serialize instead of conflicting");
      assert.equal(second.projection.document.parameters.creaseStiffness, 1.5);
      assert.ok(second.projection.heads.logHead.logSeq > first.projection.heads.logHead.logSeq);

      let injectConflict = true;
      const conflictFetch = async (url, init = {}) => {
        if (injectConflict && init.method === "POST" && String(url).endsWith("/documents/doc_browser/transactions")) {
          injectConflict = false;
          const store = await host.openDocument("doc_browser");
          const heads = store.getHeads();
          await host.dispatch("doc_browser", {
            commandId: "org.origami.document.metadata.patch",
            clientRequestId: "req_external_browser_conflict",
            machineEpoch: "epoch_browser",
            baseLogHead: heads.logHead,
            baseDocumentHead: heads.documentHead,
            args: { patch: { externalConcurrentCommit: true } },
          }, { actor: { kind: "test", id: "external-tab" }, source: { surface: "test" } });
        }
        return fetch(url, init);
      };
      const conflictingFacade = createBrowserDocumentFacade({
        baseUrl,
        docId: "doc_browser",
        machineEpoch: "epoch_browser",
        tabId: "tab_browser_conflict",
        fetchImpl: conflictFetch,
      });
      await conflictingFacade.connect();
      await assert.rejects(
        conflictingFacade.setParameters({ forbiddenBlindRetry: true }, { clientRequestId: "req_browser_conflict" }),
        (error) => error.status === 409
          && error.draft?.args?.patch?.forbiddenBlindRetry === true
          && Object.isFrozen(error.draft)
          && error.currentProjection?.document?.metadata?.externalConcurrentCommit === true,
        "409 must preserve the immutable browser draft and refresh current projection without blind retry",
      );
      const afterConflict = await host.getDocument("doc_browser");
      assert.equal(afterConflict.document.parameters.forbiddenBlindRetry, undefined);
      conflictingFacade.close();

      const gestureFacade = createBrowserDocumentFacade({
        baseUrl,
        docId: "doc_browser_gesture",
        machineEpoch: "epoch_browser_gesture",
        tabId: "tab_browser_gesture",
        gestureIdFactory: () => "gesture_browser_1",
      });
      const gestureInitial = await gestureFacade.connect({ initialDocument: {
        geometry: { verticesById: { v_0: { position: [0, 0, 0] } }, edgesById: {}, facesById: {} },
      } });
      const gesture = await gestureFacade.beginGesture("org.origami.geometry.vertex.move", {
        vertexId: "v_0", direction: [0, 0, 1], amount: 0, space: "document", preconditionPosition: [0, 0, 0],
      }, { coalesceKey: "vertex:v_0" });
      for (let index = 1; index <= 100; index += 1) {
        gestureFacade.updateGesture(gesture.gestureId, {
          vertexId: "v_0", direction: [0, 0, 1], amount: index / 10, space: "document", preconditionPosition: [0, 0, 0],
        });
      }
      const gestureCommit = await gestureFacade.commitGesture(gesture.gestureId, { clientRequestId: "req_browser_gesture" });
      assert.equal(gestureCommit.command.updateCount, 100);
      assert.equal(
        gestureCommit.result.projection.identity.documentRevision,
        gestureInitial.identity.documentRevision + 1,
        "100 gesture updates must append exactly one document revision",
      );
      assert.deepEqual(gestureCommit.result.projection.document.geometry.verticesById.v_0.position, [0, 0, 10]);

      const cancelledGesture = await gestureFacade.beginGesture("org.origami.geometry.vertex.move", {
        vertexId: "v_0", direction: [1, 0, 0], amount: 5, space: "document", preconditionPosition: [0, 0, 10],
      });
      assert.equal(gestureFacade.cancelGesture(cancelledGesture.gestureId, "pointercancel").committedTransactions, 0);
      assert.equal((await gestureFacade.refresh()).identity.documentRevision, gestureInitial.identity.documentRevision + 1);
      gestureFacade.close();

      // Park invariant: real imported presets still carry legacy nodes[] but no
      // typed canonical geometry. The retained S2c APIs must fail with an honest
      // reason and must not move either durable head.
      const kresling = JSON.parse(await readFile(new URL("../webdemo/data/playground_kresling.json", import.meta.url), "utf8"));
      const parkedFacade = createBrowserDocumentFacade({
        baseUrl,
        docId: "doc_browser_parked_move",
        machineEpoch: "epoch_browser_parked_move",
        tabId: "tab_browser_parked_move",
        gestureIdFactory: () => "gesture_browser_parked",
      });
      await parkedFacade.connect();
      const parkedImport = await parkedFacade.importDocument(kresling, { clientRequestId: "req_browser_parked_import" });
      assert.ok(parkedImport.projection.document.nodes.length > 0);
      assert.equal(Object.keys(parkedImport.projection.document.geometry.verticesById).length, 0);
      const parkedHeads = parkedImport.projection.heads;
      await assert.rejects(
        parkedFacade.dispatch("org.origami.geometry.vertex.move", {
          vertexId: "v_b_0", direction: [0, 0, 1], amount: 1, space: "document",
        }, { clientRequestId: "req_browser_parked_move" }),
        (error) => error.code === "canonical_geometry_unavailable"
          && error.status === 409
          && error.payload?.error === "canonical_geometry_unavailable"
          && error.payload?.detail?.includes("S2c"),
      );
      const parkedGesture = await parkedFacade.beginGesture("org.origami.geometry.vertex.move", {
        vertexId: "v_b_0", direction: [0, 0, 1], amount: 1, space: "document",
      });
      await assert.rejects(
        parkedFacade.commitGesture(parkedGesture.gestureId, { clientRequestId: "req_browser_parked_gesture" }),
        (error) => error.code === "canonical_geometry_unavailable" && error.gesture?.status === "active",
      );
      parkedFacade.cancelGesture(parkedGesture.gestureId, "parked");
      assert.deepEqual((await parkedFacade.refresh()).heads, parkedHeads, "parked move/gesture must append zero durable transactions");
      parkedFacade.close();

      assert.equal("send" in facade, false, "browser facade must expose no raw worker bypass");
      assert.equal("host" in facade, false, "browser facade must expose no document host");
      facade.close();
      assert.throws(() => facade.refresh(), (error) => error.code === "browser_store_closed");
      assert.throws(() => facade.dispatch("org.origami.document.parameters.set", { patch: {} }), (error) => error.code === "browser_store_closed");
    });
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testBrowserModuleHasNoNodeImports() {
  const source = await readFile(new URL("../webdemo/store/browser_document_facade.mjs", import.meta.url), "utf8");
  assert.equal(/from\s+["']node:/.test(source), false, "browser facade must remain directly importable by playground.js");
  assert.equal(/\bprocess\./.test(source), false);
  const [playground, worker] = await Promise.all([
    readFile(new URL("../webdemo/ui/playground.js", import.meta.url), "utf8"),
    readFile(new URL("../webdemo/playground_worker.js", import.meta.url), "utf8"),
  ]);
  assert.match(playground, /if \(BROWSER_STORE_MODE\) return applyParamsThroughStore/);
  assert.match(playground, /if \(BROWSER_STORE_MODE\) return loadPlaygroundPayloadThroughStore/);
  assert.ok(
    playground.indexOf("await facade.importDocument(payload)") < playground.indexOf("loadPlaygroundPayload(committed.projection.document, label,"),
    "browser worker compile must consume the committed projection only after durable import ack",
  );
  assert.match(playground, /getStoreState\(\)/, "deny observability must be part of the live playgroundAPI surface");
  assert.match(playground, /console\.error\(`\[origami-store\]/, "store worker denials must be fail-loud in the browser console");
  assert.match(
    playground,
    /if \(changedHead\) \{\s*rejectRuntimeCommandRequests\(\s*"runtime_generation_advanced"/,
    "a committed head/generation advance must reject every in-flight runtime request before stale replies are filtered",
  );
  assert.match(playground, /"runtime_request_in_flight"/, "duplicate pending request ids must fail loudly instead of orphaning the first Promise");
  assert.match(
    playground,
    /rejectRuntimeCommandRequests\(\s*"runtime_worker_recreated"/,
    "worker recreation must use the same reason-coded runtime cleanup path",
  );
  assert.match(playground, /facade\.dispatch\(\s*"org\.origami\.topology\.weld\.apply"/, "accepted weld proposals must commit through the browser document facade");
  assert.ok(
    playground.indexOf("BROWSER_STORE_MODE && msg.weldProposal") < playground.indexOf("else if (msg.weldedPayload)"),
    "store mode must commit the proposal before the legacy completed-payload fallback",
  );
  assert.match(worker, /applyTopologyWeld\(loadedPayload, directedPairs, options\)/, "worker compatibility payload must be derived by the same pure reducer");
}

function testWorkerAuthorityProtocol() {
  const gate = createWorkerAuthorityGate();
  assert.equal(gate.authorize({ type: "step" }).authorityMode, false, "store-OFF worker messages remain legacy-compatible");
  const first = {
    docId: "doc_worker",
    machineEpoch: "epoch_worker",
    documentHash: `sha256:${"1".repeat(64)}`,
    modeGeneration: 0,
  };
  assert.throws(
    () => gate.authorize({ type: "loadModel", authority: first }),
    (error) => error.code === "worker_authority_bootstrap_denied",
  );
  gate.authorize({ type: "loadModel", compiledProjection: true, authorityAdvance: "committed-projection", authority: first });
  assert.throws(() => gate.authorize({ type: "step" }), (error) => error.code === "worker_identity_required");
  assert.throws(
    () => gate.authorize({ type: "editEdge", authority: first }),
    (error) => error.code === "legacy_worker_message_forbidden",
  );
  assert.equal(gate.authorize({ type: "step", authority: first }).authorityMode, true);
  assert.equal(gate.authorize({ type: "foldWeldClose", authority: first }).authorityMode, true, "identity-stamped weld proposal generation remains allowed");
  const second = { ...first, documentHash: `sha256:${"2".repeat(64)}` };
  assert.throws(
    () => gate.authorize({ type: "step", authority: second }),
    (error) => error.code === "stale_worker_document",
  );
  gate.authorize({ type: "rebuild", authorityAdvance: "committed-projection", authority: second });
  assert.deepEqual(gate.stamp({ type: "state" }).authority, second);
  assert.throws(
    () => gate.authorize({ type: "step", authority: { ...second, machineEpoch: "epoch_forged" } }),
    (error) => error.code === "worker_identity_mismatch",
  );
}

function testUiLayerDenyObservabilityProperty() {
  const originalCalls = [];
  const api = Object.fromEntries(Object.keys(PLAYGROUND_API_MIGRATION)
    .map((method) => [method, () => { originalCalls.push(method); return true; }]));
  const denials = [];
  const guarded = installStoreModeApiDenyGuards({
    api,
    migration: PLAYGROUND_API_MIGRATION,
    recordDeny: (method, code, detail) => denials.push({ method, code, detail }),
  });
  const expectedGuarded = [...STORE_MODE_INTENTIONALLY_UNROUTED_API_METHODS].sort();
  assert.deepEqual(guarded, expectedGuarded);
  for (const method of guarded) assert.equal(api[method]("adversarial", 1), false, method);
  assert.equal(originalCalls.length, 0, "no uncut durable facade may reach its legacy implementation in store mode");
  assert.deepEqual(denials.map(({ method }) => method).sort(), expectedGuarded);
  assert.ok(denials.every(({ code }) => code === "legacy_command_blocked_in_store_mode"));
  assert.ok(denials.every(({ detail }) => detail.argsCount === 2));
  for (const method of STORE_MODE_ROUTED_API_METHODS) {
    assert.equal(api[method](), true, `${method} must retain its committed store route`);
  }
  assert.deepEqual(
    originalCalls.sort(),
    [...STORE_MODE_ROUTED_API_METHODS].sort(),
    "the installed store-mode API surface must execute every registry-backed route through the real guard",
  );
  assert.deepEqual(
    ["applyNodeForce", "moveVertex", "releaseNodeForce", "vertexMoveGesture"]
      .filter((method) => !STORE_MODE_ROUTED_API_METHODS.includes(method)),
    [],
    "gesture/runtime APIs must be registry-derived store routes",
  );

  const mutatedMigration = { ...PLAYGROUND_API_MIGRATION, injectedUnclassifiedPublicApi: "dispatch" };
  const mutatedApi = { ...api, injectedUnclassifiedPublicApi() { return true; } };
  assert.throws(
    () => validateStoreModeApiRouting({ api: mutatedApi, migration: mutatedMigration }),
    (error) => error.code === "unclassified_store_dispatch_api" && error.method === "injectedUnclassifiedPublicApi",
    "a new public dispatch API must not default into the deny set",
  );
  assert.throws(
    () => validateStoreModeApiRouting({
      api,
      migration: PLAYGROUND_API_MIGRATION,
      routedMethods: STORE_MODE_ROUTED_API_METHODS.filter((method) => method !== "moveVertex"),
    }),
    (error) => error.code === "store_route_registry_mismatch",
    "a registry-backed route cannot be omitted from the production routed set",
  );
}

async function testLiveWorkerAuthorityProtocol() {
  const workerUrl = new URL("../webdemo/playground_worker.js", import.meta.url).href;
  const worker = new Worker(`
    import { parentPort } from "node:worker_threads";
    const bridge = { onmessage: null, postMessage: (message) => parentPort.postMessage(message) };
    globalThis.self = bridge;
    parentPort.on("message", (data) => bridge.onmessage?.({ data }));
    await import(${JSON.stringify(workerUrl)});
  `, { eval: true, type: "module" });
  const send = (message, predicate = (response) => response?.type === "state" || response?.type === "error") => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { worker.off("message", onMessage); reject(new Error(`worker timeout for ${message.type}`)); }, 15_000);
    function onMessage(response) {
      if (!predicate(response)) return;
      clearTimeout(timeout);
      worker.off("message", onMessage);
      resolve(response);
    }
    worker.on("message", onMessage);
    worker.postMessage(message);
  });
  try {
    const payload = JSON.parse(await readFile(new URL("../webdemo/data/playground_kresling.json", import.meta.url), "utf8"));
    const first = {
      docId: "doc_live_worker",
      machineEpoch: "epoch_live_worker",
      documentHash: `sha256:${"3".repeat(64)}`,
      modeGeneration: 0,
    };
    const loaded = await send({
      type: "loadModel",
      payload,
      params: { foldProgress: 0, iterationsPerStep: 1 },
      iterations: 1,
      compiledProjection: true,
      authorityAdvance: "committed-projection",
      authority: first,
    });
    assert.equal(loaded.type, "state");
    assert.deepEqual(loaded.authority, first);

    const missing = await send({ type: "step", iterations: 1 });
    assert.equal(missing.code, "worker_identity_required");
    assert.deepEqual(missing.authority, first);
    const rawEdit = await send({ type: "editEdge", authority: first });
    assert.equal(rawEdit.code, "legacy_worker_message_forbidden");
    assert.equal(rawEdit.commandType, "editEdge");

    const stepped = await send({ type: "step", iterations: 1, authority: first });
    assert.equal(stepped.type, "state");
    assert.deepEqual(stepped.authority, first);

    const second = { ...first, documentHash: `sha256:${"4".repeat(64)}` };
    const rebuilt = await send({
      type: "rebuild",
      source: "mechanics",
      params: { ...stepped.params, foldProgress: 0.1, iterationsPerStep: 1 },
      preservePositions: true,
      iterations: 1,
      authorityAdvance: "committed-projection",
      authority: second,
    });
    assert.equal(rebuilt.type, "state");
    assert.deepEqual(rebuilt.authority, second);
    const stale = await send({ type: "step", iterations: 1, authority: first });
    assert.equal(stale.code, "stale_worker_document");
    assert.deepEqual(stale.authority, second);

    const weldPayload = JSON.parse(await readFile(new URL("../webdemo/data/playground_tri_prism_3square.json", import.meta.url), "utf8"));
    const third = { ...second, documentHash: `sha256:${"5".repeat(64)}` };
    const weldLoaded = await send({
      type: "loadModel",
      payload: weldPayload,
      params: { foldProgress: 0, iterationsPerStep: 1 },
      iterations: 1,
      compiledProjection: true,
      authorityAdvance: "committed-projection",
      authority: third,
    });
    assert.equal(weldLoaded.type, "state");
    const weldStageB = await send({
      type: "foldWeldClose",
      seamPairs: [[[0, 4], [3, 7]]],
      seedFrac: 0.1,
      embedding: "folded",
      hingeRest: "embedding",
      requestId: "authority-weld",
      authority: third,
    }, (response) => response?.type === "foldWeldClose:stageB" || response?.type === "foldWeldClose:error");
    assert.equal(weldStageB.type, "foldWeldClose:stageB");
    assert.deepEqual(weldStageB.weldProposal.options.sourceIdentity, third, "proposal must bind to the committed worker identity");
    assert.equal("weldedPayload" in weldStageB, false, "authority-mode worker must emit proposal primitives, not a completed replacement document");
  } finally {
    await worker.terminate();
  }
}

await testDormantFailsClosed();
await testBrowserFacadeCommitAndFences();
await testBrowserModuleHasNoNodeImports();
testWorkerAuthorityProtocol();
testUiLayerDenyObservabilityProperty();
await testLiveWorkerAuthorityProtocol();
console.log("test_store_cutover.mjs: ok");
