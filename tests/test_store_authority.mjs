import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createTwinServer } from "../webdemo/twin-server/twin_server.mjs";
import { canonicalJson } from "../webdemo/store/op_schema.mjs";
import { openDocumentHost } from "../webdemo/store/document_store.mjs";
import { COMMAND_EFFECTS } from "../webdemo/store/reducers/index.mjs";

const execFileAsync = promisify(execFile);

function request(store, clientRequestId, commandId, args, heads = store.getHeads()) {
  return {
    commandId,
    clientRequestId,
    machineEpoch: store.machineEpoch,
    baseLogHead: heads.logHead,
    baseDocumentHead: heads.documentHead,
    args,
  };
}

async function withHost(fn, options = {}) {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-authority-"));
  const host = await openDocumentHost({ storeDir, hostname: "authority-test", ...options });
  try {
    await fn({ host, storeDir });
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function jsonRequest(base, path, { method = "GET", body, expectStatus = 200 } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, expectStatus, `${method} ${path}: ${response.status} ${text}`);
  return text.trim() ? JSON.parse(text) : null;
}

async function withTwin(options, fn) {
  const stateDir = await mkdtemp(join(tmpdir(), "origami-store-twin-"));
  const twin = createTwinServer({ stateDir, ...options });
  await twin.loadSnapshots();
  await new Promise((resolve, reject) => {
    twin.server.once("error", reject);
    twin.server.listen(0, "127.0.0.1", () => {
      twin.server.off("error", reject);
      resolve();
    });
  });
  try {
    await fn(`http://127.0.0.1:${twin.server.address().port}`, twin);
  } finally {
    await new Promise((resolve) => twin.server.close(resolve));
    await twin.closeDocumentHost();
    await rm(stateDir, { recursive: true, force: true });
  }
}

async function testCanonicalJsonAndFrozenProjection() {
  assert.equal(canonicalJson({ z: -0, a: [3, { y: "é", x: true }] }), '{"a":[3,{"x":true,"y":"é"}],"z":0}');
  assert.throws(() => canonicalJson({ bad: Number.NaN }), /finite/);
  assert.throws(() => canonicalJson({ bad: "\ud800" }), (error) => error.code === "invalid_unicode");
  assert.throws(() => canonicalJson({ "\udc00": true }), (error) => error.code === "invalid_unicode");
  assert.equal(canonicalJson({ emoji: "\ud83e\udd8b" }), '{"emoji":"🦋"}', "valid surrogate pairs remain valid JSON scalars");
  assert.notEqual(canonicalJson({ value: "é" }), canonicalJson({ value: "e\u0301" }), "NFC/NFD normalization is explicit, never implicit");
  const vector = { unicode: "折り紙", nested: { z: 2, a: true }, values: [0, 1.25, null] };
  const python = await execFileAsync("python3", [
    "-c",
    "import json,sys; print(json.dumps(json.loads(sys.argv[1]),sort_keys=True,separators=(',',':'),ensure_ascii=False))",
    JSON.stringify(vector),
  ]);
  assert.equal(canonicalJson(vector), python.stdout.trim(), "Node/Python canonical JSON fixture must be byte-identical");

  await withHost(async ({ host }) => {
    const store = await host.createDocument({
      docId: "doc_authority",
      machineEpoch: "epoch_authority",
      document: { metadata: { title: "original" } },
    });
    const projection = store.getDocument();
    assert.equal(Object.isFrozen(projection), true);
    assert.equal(Object.isFrozen(projection.document.metadata), true);
    assert.throws(() => { projection.document.metadata.title = "bypass"; }, TypeError);
    assert.throws(() => { projection.document = {}; }, TypeError);
    assert.equal(store.getDocument().document.metadata.title, "original");
    assert.equal("createDraftProjection" in store, false, "draft capability must not escape the queue closure");
    assert.equal("publishInMemoryHead" in store, false, "publish capability must not be public");

    const before = store.getHeads();
    await assert.rejects(
      store.dispatch(request(store, "req_unknown", "org.origami.test.noReducer", {}, before)),
      (error) => error.code === "unknown_reducer",
    );
    assert.deepEqual(store.getHeads(), before, "missing reducer must not move either head");
  });
}

async function testHostLifecycleStrictSchemaAndIntegrity() {
  await withHost(async ({ host }) => {
    const attempts = await Promise.allSettled(Array.from({ length: 100 }, (_, index) => host.createDocument({
      docId: "doc_genesis_serial",
      machineEpoch: "epoch_genesis_serial",
      document: { metadata: { writer: index } },
    })));
    assert.equal(attempts.filter((item) => item.status === "fulfilled").length, 1, "100 concurrent genesis attempts publish once");
    assert.equal(attempts.filter((item) => item.status === "rejected" && item.reason.code === "document_exists").length, 99);
    await host.close();
    await assert.rejects(
      host.createDocument({ docId: "doc_after_close", machineEpoch: "epoch_after_close" }),
      (error) => error.code === "host_closed",
    );
  });

  await withHost(async ({ host, storeDir }) => {
    const partialRoot = join(storeDir, "documents", "doc_partial_genesis");
    await mkdir(partialRoot, { recursive: true });
    await writeFile(join(partialRoot, "meta.json"), `${JSON.stringify({
      docId: "doc_partial_genesis",
      machineEpoch: "epoch_partial_genesis",
      hostname: "authority-test",
      parent: null,
      sourceReadOnly: false,
    })}\n`);
    const recovered = await host.createDocument({ docId: "doc_partial_genesis", machineEpoch: "epoch_partial_genesis" });
    assert.equal(recovered.health.status, "ok", "published meta without genesis is safely rebuilt under the host queue");
  });

  await withHost(async ({ host }) => {
    const store = await host.createDocument({
      docId: "doc_strict_integrity",
      machineEpoch: "epoch_strict_integrity",
      document: {
        geometry: {
          verticesById: { v1: { position: [0, 0, 0] } },
          edgesById: { e1: { vertexIds: ["v1", "v1"] } },
          facesById: {},
        },
      },
    });
    const base = store.getHeads();
    await assert.rejects(
      store.dispatch(request(store, "req_unknown_arg", "org.origami.document.metadata.patch", { patch: { title: "no" }, typoField: true }, base)),
      (error) => error.code === "unknown_args_field",
    );
    await assert.rejects(
      store.dispatch(request(store, "req_missing_edge", "org.origami.edge.assignment.set", { edgeId: "e_missing", assignment: "M" }, base)),
      (error) => error.code === "missing_entity",
    );
    await assert.rejects(
      store.dispatch(request(store, "req_bad_space", "org.origami.geometry.vertex.move", {
        vertexId: "v1", direction: [1, 0, 0], amount: 1, space: "world",
      }, base)),
      (error) => error.code === "invalid_space",
    );

    const originalEffect = COMMAND_EFFECTS.get("org.origami.document.metadata.patch");
    COMMAND_EFFECTS.set("org.origami.document.metadata.patch", "lineage");
    assert.equal(COMMAND_EFFECTS.get("org.origami.document.metadata.patch"), originalEffect, "registry inspection facade is immutable");
    await store.dispatch(request(store, "req_first", "org.origami.document.metadata.patch", { patch: { first: true } }, base));
    await assert.rejects(
      store.dispatch({
        ...request(store, "req_stale", "org.origami.document.metadata.patch", { patch: { stale: true } }, base),
        baseLogHead: null,
      }),
      (error) => error.code === "document_conflict",
    );
    assert.equal(store.getDocument().document.metadata.stale, undefined);
  });
}

async function testDerivedIoFailureReturnsCommittedReceipt() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-derived-"));
  let store = null;
  let armed = false;
  const host = await openDocumentHost({
    storeDir,
    hostname: "derived-test",
    faultInjector: async (boundary) => {
      if (armed && boundary === "afterAnchorFsync") await chmod(store.paths.root, 0o500);
      return false;
    },
  });
  try {
    store = await host.createDocument({ docId: "doc_derived", machineEpoch: "epoch_derived" });
    armed = true;
    const command = request(store, "req_derived", "org.origami.document.metadata.patch", { patch: { committed: true } });
    const receipt = await store.dispatch(command);
    await chmod(store.paths.root, 0o700);
    assert.equal(receipt.durableResult.metadata.committed, true);
    assert.equal(store.getDocument().document.metadata.committed, true);
    assert.equal(store.health.status, "degraded", "derived cache failure is observable without reversing the commit");
    const beforeRetry = store.getHeads();
    assert.deepEqual(await store.dispatch(command), receipt);
    assert.deepEqual(store.getHeads(), beforeRetry, "retry after derived failure appends zero rows");
  } finally {
    if (store) await chmod(store.paths.root, 0o700).catch(() => {});
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testConcurrentConflictAndDurableIdempotency() {
  await withHost(async ({ host }) => {
    const store = await host.createDocument({ docId: "doc_conflict", machineEpoch: "epoch_conflict" });
    const base = store.getHeads();
    const first = request(store, "req_concurrent_a", "org.origami.document.metadata.patch", { patch: { winnerA: true } }, base);
    const second = request(store, "req_concurrent_b", "org.origami.document.metadata.patch", { patch: { winnerB: true } }, base);
    const results = await Promise.allSettled([store.dispatch(first), store.dispatch(second)]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = results.find((result) => result.status === "rejected");
    assert.equal(rejected.reason.code, "document_conflict");
    assert.equal(store.getHeads().logHead.logSeq, 1, "genesis + exactly one concurrent commit");
    const metadata = store.getDocument().document.metadata;
    assert.notEqual(Boolean(metadata.winnerA), Boolean(metadata.winnerB), "lost update must not merge both stale writers");

    const heads = store.getHeads();
    const idempotent = request(store, "req_idempotent", "org.origami.document.parameters.set", { patch: { alpha: 3 } }, heads);
    const receipt = await store.dispatch(idempotent);
    const retried = await store.dispatch(idempotent);
    assert.deepEqual(retried, receipt);
    assert.equal(store.getHeads().logHead.logSeq, 2);
    await assert.rejects(
      store.dispatch({ ...idempotent, args: { patch: { alpha: 4 } } }),
      (error) => error.code === "idempotency_key_reuse",
    );
    assert.equal(store.getHeads().logHead.logSeq, 2);

    const beforeLineage = store.getHeads();
    await store.dispatch(request(store, "req_lineage", "org.origami.mo.run.record", { manifestRef: "sha256:run" }, beforeLineage));
    const afterLineage = store.getHeads();
    assert.equal(afterLineage.logHead.logSeq, beforeLineage.logHead.logSeq + 1);
    assert.deepEqual(afterLineage.documentHead, beforeLineage.documentHead, "lineage-only transaction must not alter document identity");
  });
}

async function testCasImportAndUnknownRoundTrip() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-cas-"));
  const external = join(storeDir, "external-import.json");
  await writeFile(external, JSON.stringify({
    metadata: { title: "imported", futureMetadata: { keep: [1, 2, 3] } },
    geometry: {
      verticesById: { v1: { position: [0, 0, 0], futureVertex: "sentinel" } },
      edgesById: {},
      facesById: {},
    },
    futureTopLevel: { extension: "preserve-me" },
  }));
  let host = await openDocumentHost({ storeDir, hostname: "cas-test" });
  try {
    let store = await host.createDocument({ docId: "doc_cas", machineEpoch: "epoch_cas" });
    await store.dispatch(request(store, "req_import", "org.origami.import.replace", { externalArtifactPath: external }));
    await rm(external, { force: true });
    await store.dispatch(request(store, "req_patch", "org.origami.document.metadata.patch", { patch: { edited: true } }));
    const logText = await readFile(store.paths.log, "utf8");
    assert.equal(logText.includes("external-import.json"), false, "durable log must not retain external paths");
    assert.equal(logText.includes("temporaryLease"), false);
    await host.close();

    host = await openDocumentHost({ storeDir, hostname: "cas-test" });
    store = await host.openDocument("doc_cas");
    const document = store.getDocument().document;
    assert.deepEqual(document.futureTopLevel, { extension: "preserve-me" });
    assert.equal(document.geometry.verticesById.v1.futureVertex, "sentinel");
    assert.deepEqual(document.metadata.futureMetadata, { keep: [1, 2, 3] });
    assert.equal(document.metadata.edited, true);
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testSecondHostAndFsyncBeforePublish() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-lock-"));
  let crashAt = null;
  const host = await openDocumentHost({
    storeDir,
    hostname: "lock-test",
    faultInjector: (boundary) => boundary === crashAt,
  });
  try {
    await assert.rejects(openDocumentHost({ storeDir, hostname: "intruder" }), (error) => error.code === "writer_lock_held");
    const store = await host.createDocument({ docId: "doc_publish", machineEpoch: "epoch_publish" });
    const before = store.getHeads();
    crashAt = "afterLogFsync";
    await assert.rejects(
      store.dispatch(request(store, "req_no_publish", "org.origami.document.metadata.patch", { patch: { forbiddenEarlyPublish: true } }, before)),
      (error) => error.code === "injected_crash",
    );
    assert.deepEqual(store.getHeads(), before, "fsync without anchor must not publish in memory");
    assert.equal(store.getDocument().document.metadata.forbiddenEarlyPublish, undefined);
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testDormantTwinRoutesAndSnapshotPutDenial() {
  await withTwin({ documentStoreEnabled: false }, async (base) => {
    const health = await jsonRequest(base, "/health");
    assert.equal(health.documentStore, "dormant");
    assert.ok(health.features.includes("documentStoreDormant"));
    await jsonRequest(base, "/documents", { expectStatus: 404 });
    await jsonRequest(base, "/tab/existing", { method: "POST", body: { state: { ok: true } } });
    const existing = await jsonRequest(base, "/tab/existing");
    assert.equal(existing.state.ok, true, "legacy /tab path must remain unchanged while store is dormant");
  });

  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-http-"));
  const host = await openDocumentHost({ storeDir, hostname: "http-test" });
  try {
    await withTwin({ documentStoreEnabled: true, documentHost: host }, async (base) => {
      const created = await jsonRequest(base, "/documents", {
        method: "POST",
        expectStatus: 201,
        body: { docId: "doc_http", machineEpoch: "epoch_http", document: { metadata: { title: "HTTP" } } },
      });
      assert.equal(created.document.metadata.title, "HTTP");
      await jsonRequest(base, "/documents/doc_http", { method: "PUT", body: { document: {} }, expectStatus: 405 });
      const receipt = await jsonRequest(base, "/documents/doc_http/transactions", {
        method: "POST",
        body: {
          commandId: "org.origami.document.metadata.patch",
          clientRequestId: "req_http",
          machineEpoch: "epoch_http",
          baseLogHead: created.heads.logHead,
          baseDocumentHead: created.heads.documentHead,
          args: { patch: { throughTransaction: true } },
        },
      });
      assert.equal(receipt.durableResult.metadata.throughTransaction, true);
      const current = await jsonRequest(base, "/documents/doc_http");
      assert.equal(current.document.metadata.throughTransaction, true);
    });
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

await testCanonicalJsonAndFrozenProjection();
await testHostLifecycleStrictSchemaAndIntegrity();
await testConcurrentConflictAndDurableIdempotency();
await testCasImportAndUnknownRoundTrip();
await testSecondHostAndFsyncBeforePublish();
await testDerivedIoFailureReturnsCommittedReceipt();
await testDormantTwinRoutesAndSnapshotPutDenial();
console.log("test_store_authority.mjs: ok");
