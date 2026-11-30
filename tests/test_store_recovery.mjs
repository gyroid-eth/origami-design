import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { canonicalJson, hashJson, hashLogEntry } from "../webdemo/store/op_schema.mjs";
import { openDocumentHost } from "../webdemo/store/document_store.mjs";

const execFileAsync = promisify(execFile);

function request(store, clientRequestId, patch, heads = store.getHeads()) {
  return {
    commandId: "org.origami.document.metadata.patch",
    clientRequestId,
    machineEpoch: store.machineEpoch,
    baseLogHead: heads.logHead,
    baseDocumentHead: heads.documentHead,
    args: { patch },
  };
}

async function crashCase(boundary, { committedBeforeAck }) {
  const storeDir = await mkdtemp(join(tmpdir(), `origami-store-crash-${boundary}-`));
  let crashAt = boundary;
  let host = await openDocumentHost({
    storeDir,
    hostname: "crash-test",
    faultInjector: (name) => name === crashAt,
  });
  try {
    let store = await host.createDocument({ docId: "doc_crash", machineEpoch: "epoch_crash" });
    const command = request(store, `req_${boundary}`, { [boundary]: true });
    await assert.rejects(store.dispatch(command), (error) => error.code === "injected_crash");
    await host.abort();

    crashAt = null;
    host = await openDocumentHost({ storeDir, hostname: "crash-test" });
    store = await host.openDocument("doc_crash");
    assert.equal(store.health.status, "ok", `${boundary} recovery must not quarantine`);
    const beforeRetrySeq = store.getHeads().logHead.logSeq;
    const receipt = await store.dispatch(command);
    const afterRetrySeq = store.getHeads().logHead.logSeq;
    if (committedBeforeAck) {
      assert.equal(beforeRetrySeq, 1, `${boundary} must recover the durable transaction before retry`);
      assert.equal(afterRetrySeq, 1, `${boundary} retry must append zero transactions`);
    } else {
      assert.equal(beforeRetrySeq, 0, `${boundary} must leave only genesis`);
      assert.equal(afterRetrySeq, 1, `${boundary} retry must commit exactly once`);
    }
    assert.equal(receipt.durableResult.metadata[boundary], true);
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testCrashMatrix() {
  await crashCase("beforeAppend", { committedBeforeAck: false });
  await crashCase("afterPartialWrite", { committedBeforeAck: false });
  await crashCase("afterLogFsync", { committedBeforeAck: true });
  await crashCase("afterAnchorFsync", { committedBeforeAck: true });
  await crashCase("afterPublish", { committedBeforeAck: true });
  await crashCase("afterSnapshotRename", { committedBeforeAck: true });
  await crashCase("beforeAck", { committedBeforeAck: true });
}

async function testKernelWriterLockReleasesAfterProcessCrash() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-kernel-lock-"));
  const moduleUrl = new URL("../webdemo/store/document_store.mjs", import.meta.url).href;
  const script = `
    import { openDocumentHost } from ${JSON.stringify(moduleUrl)};
    await openDocumentHost({ storeDir: process.argv[1], hostname: "crashing-child" });
    process.exit(0);
  `;
  try {
    await execFileAsync(process.execPath, ["--input-type=module", "-e", script, storeDir]);
    let host = null;
    for (let attempt = 0; attempt < 20 && !host; attempt += 1) {
      try {
        host = await openDocumentHost({ storeDir, hostname: "recovery-parent" });
      } catch (error) {
        if (error.code !== "writer_lock_held" || attempt === 19) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    assert.ok(host, "kernel writer lock must be released when the owning host crashes");
    await host.close();
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testTornTailAndReplayEquivalence() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-torn-"));
  let host = await openDocumentHost({ storeDir, hostname: "torn-test" });
  try {
    let store = await host.createDocument({ docId: "doc_torn", machineEpoch: "epoch_torn" });
    await store.dispatch(request(store, "req_torn_good", { durable: "yes" }));
    const expected = structuredClone(store.getDocument().document);
    const expectedHeads = structuredClone(store.getHeads());
    const logPath = store.paths.log;
    await host.close();
    await appendFile(logPath, '{"partial":true');

    host = await openDocumentHost({ storeDir, hostname: "torn-test" });
    store = await host.openDocument("doc_torn");
    assert.equal(store.health.status, "ok");
    assert.deepEqual(store.getDocument().document, expected);
    assert.deepEqual(store.getHeads(), expectedHeads);
    assert.equal((await readFile(logPath, "utf8")).endsWith("\n"), true, "uncommitted torn tail must be truncated");
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testValidTailRollbackQuarantine() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-rollback-"));
  let host = await openDocumentHost({ storeDir, hostname: "rollback-test" });
  try {
    let store = await host.createDocument({ docId: "doc_rollback", machineEpoch: "epoch_rollback" });
    await store.dispatch(request(store, "req_rollback", { acknowledged: true }));
    const logPath = store.paths.log;
    await host.close();
    const lines = (await readFile(logPath, "utf8")).trimEnd().split("\n");
    assert.equal(lines.length, 2);
    await writeFile(logPath, `${lines[0]}\n`);

    host = await openDocumentHost({ storeDir, hostname: "rollback-test" });
    store = await host.openDocument("doc_rollback");
    assert.equal(store.health.status, "quarantined");
    assert.equal(store.health.quarantine.code, "rollback_detected");
    await assert.rejects(store.dispatch(request(store, "req_after_rollback", { no: true })), (error) => error.code === "store_quarantined");
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testHashCorruptionFailsLoud() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-hash-"));
  let host = await openDocumentHost({ storeDir, hostname: "hash-test" });
  try {
    let store = await host.createDocument({ docId: "doc_hash", machineEpoch: "epoch_hash" });
    await store.dispatch(request(store, "req_hash", { intact: true }));
    const logPath = store.paths.log;
    await host.close();
    const lines = (await readFile(logPath, "utf8")).trimEnd().split("\n");
    const corrupt = JSON.parse(lines[1]);
    corrupt.ops[0].payload.patch.intact = false;
    lines[1] = canonicalJson(corrupt);
    await writeFile(logPath, `${lines.join("\n")}\n`);

    host = await openDocumentHost({ storeDir, hostname: "hash-test" });
    store = await host.openDocument("doc_hash");
    assert.equal(store.health.status, "quarantined");
    assert.equal(store.health.quarantine.code, "hash_corruption");
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function rewriteSecondRow(store, mutate) {
  const lines = (await readFile(store.paths.log, "utf8")).trimEnd().split("\n");
  const row = JSON.parse(lines[1]);
  mutate(row);
  row.entryHash = hashLogEntry(row);
  lines[1] = canonicalJson(row);
  await writeFile(store.paths.log, `${lines.join("\n")}\n`);
  const anchor = JSON.parse(await readFile(store.paths.anchor, "utf8"));
  anchor.logHead.entryHash = row.entryHash;
  await writeFile(store.paths.anchor, `${canonicalJson(anchor)}\n`);
}

async function testReducerBuildAndUnknownAncestryFailLoud() {
  for (const [name, mutate, expectedCode] of [
    ["registry", (row) => { row.registryBuildDigest = "sha256:mutated"; }, "registry_build_mismatch"],
    ["unknown", (row) => { row.ops[0].type = "com.example.missing.reducer"; }, "unknown_reducer"],
  ]) {
    const storeDir = await mkdtemp(join(tmpdir(), `origami-store-${name}-`));
    let host = await openDocumentHost({ storeDir, hostname: `${name}-test` });
    try {
      let store = await host.createDocument({ docId: `doc_${name}`, machineEpoch: `epoch_${name}` });
      await store.dispatch(request(store, `req_${name}`, { value: name }));
      await host.close();
      await rewriteSecondRow(store, mutate);
      host = await openDocumentHost({ storeDir, hostname: `${name}-test` });
      store = await host.openDocument(`doc_${name}`);
      assert.equal(store.health.status, "quarantined");
      assert.equal(store.health.quarantine.code, expectedCode);
      assert.equal(store.getDocument().document.metadata.value, name, "last known snapshot remains inspectable read-only");
    } finally {
      await host.close();
      await rm(storeDir, { recursive: true, force: true });
    }
  }
}

async function testExternalHeadMutationFailsLoud() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-external-"));
  const host = await openDocumentHost({ storeDir, hostname: "external-test" });
  try {
    const store = await host.createDocument({ docId: "doc_external", machineEpoch: "epoch_external" });
    const anchor = JSON.parse(await readFile(store.paths.anchor, "utf8"));
    anchor.externalMutation = true;
    await writeFile(store.paths.anchor, `${JSON.stringify(anchor)}\n`);
    await assert.rejects(
      store.dispatch(request(store, "req_external", { shouldNotCommit: true })),
      (error) => error.code === "external_store_mutation",
    );
    assert.equal(store.health.status, "quarantined");
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testHandoffEpochAndLazyAuditReceipt() {
  const sourceDir = await mkdtemp(join(tmpdir(), "origami-store-handoff-source-"));
  const targetDir = await mkdtemp(join(tmpdir(), "origami-store-handoff-target-"));
  const handoffDir = await mkdtemp(join(tmpdir(), "origami-store-handoff-bundle-"));
  const sourceHost = await openDocumentHost({ storeDir: sourceDir, hostname: "Pro", handoffDir });
  let targetHost = null;
  try {
    const source = await sourceHost.createDocument({ docId: "doc_handoff", machineEpoch: "epoch_pro" });
    const command = request(source, "req_before_handoff", { onPro: true });
    const originalReceipt = await source.dispatch(command);
    const handoffHeads = source.getHeads();
    await source.dispatch({
      commandId: "org.origami.import.replace",
      clientRequestId: "req_handoff_cas",
      machineEpoch: source.machineEpoch,
      baseLogHead: handoffHeads.logHead,
      baseDocumentHead: handoffHeads.documentHead,
      args: {
        document: { metadata: { title: "CAS handoff", onPro: true }, futureHandoffField: "preserved" },
        sourceArtifact: { rawSource: "independent-source-artifact" },
      },
    });
    const { bundle } = await source.exportHandoff({ includeAuditReceipts: true });
    assert.ok(Object.keys(bundle.casBlobs).length >= 2, "handoff bundle must carry referenced store CAS blobs");
    assert.equal(source.health.status, "read-only");
    await assert.rejects(source.dispatch(request(source, "req_source_after_export", { forbidden: true })), (error) => error.code === "source_read_only");

    targetHost = await openDocumentHost({ storeDir: targetDir, hostname: "Air" });
    const target = await targetHost.importHandoff(bundle);
    assert.notEqual(target.machineEpoch, source.machineEpoch);
    assert.equal(target.receipts.size, 1, "hot receipt index must contain current epoch only");
    assert.equal(target.auditSegmentLoads, 0);
    const audited = await target.getReceipt("epoch_pro", "req_before_handoff");
    assert.deepEqual(audited, originalReceipt);
    assert.equal(target.auditSegmentLoads, 1, "explicit audit query must lazy-load only its segment");
    await assert.rejects(
      target.dispatch({ ...command, machineEpoch: "epoch_pro" }),
      (error) => error.code === "stale_epoch",
    );
    assert.equal(target.getHeads().logHead.logSeq, 0);
    assert.equal(target.getDocument().document.futureHandoffField, "preserved");
  } finally {
    await sourceHost.close();
    await targetHost?.close();
    await Promise.all([sourceDir, targetDir, handoffDir].map((path) => rm(path, { recursive: true, force: true })));
  }
}

async function testHandoffExportCrashKeepsOpenMarker() {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-store-handoff-crash-"));
  const handoffDir = await mkdtemp(join(tmpdir(), "origami-store-handoff-crash-bundle-"));
  let crashAt = "afterHandoffBundleFsync";
  const host = await openDocumentHost({
    storeDir,
    handoffDir,
    hostname: "handoff-crash-test",
    faultInjector: (boundary) => boundary === crashAt,
  });
  try {
    const store = await host.createDocument({ docId: "doc_handoff_crash", machineEpoch: "epoch_handoff_crash" });
    await assert.rejects(store.exportHandoff(), (error) => error.code === "injected_crash");
    assert.equal(store.health.status, "ok", "bundle-write crash must not transfer source authority");
    const marker = JSON.parse(await readFile(store.paths.openMarker, "utf8"));
    assert.equal(marker.machineEpoch, "epoch_handoff_crash", "open marker must survive export crash");
    crashAt = null;
    await store.exportHandoff();
    assert.equal(store.health.status, "read-only");
  } finally {
    await host.close();
    await Promise.all([storeDir, handoffDir].map((path) => rm(path, { recursive: true, force: true })));
  }
}

async function testHandoffAuditChainAndBundleValidation() {
  const dirs = await Promise.all(["a", "b", "c", "bad-audit", "bad-marker", "bundles"].map((name) => (
    mkdtemp(join(tmpdir(), `origami-store-handoff-${name}-`))
  )));
  let hostA = null;
  let hostB = null;
  let hostC = null;
  let badAuditHost = null;
  let badMarkerHost = null;
  try {
    hostA = await openDocumentHost({ storeDir: dirs[0], hostname: "A", handoffDir: dirs[5] });
    const storeA = await hostA.createDocument({ docId: "doc_handoff_chain", machineEpoch: "epoch_a" });
    const original = await storeA.dispatch(request(storeA, "req_at_a", { atA: true }));
    const first = await storeA.exportHandoff({ includeAuditReceipts: true });

    hostB = await openDocumentHost({ storeDir: dirs[1], hostname: "B", handoffDir: dirs[5] });
    const storeB = await hostB.importHandoff(first.bundle);
    const second = await storeB.exportHandoff({ includeAuditReceipts: true });
    assert.equal(second.bundle.audit.receiptSegments.length, 2, "second handoff carries immutable A and current B receipt segments");

    hostC = await openDocumentHost({ storeDir: dirs[2], hostname: "C" });
    const storeC = await hostC.importHandoff(second.bundle);
    assert.deepEqual(await storeC.getReceipt("epoch_a", "req_at_a"), original, "oldest receipt survives A→B→C");

    const badAudit = structuredClone(first.bundle);
    badAudit.audit.receiptSegments[0].receipts[0].durableResult = { forged: true };
    const { bundleDigest: _auditDigest, ...auditPayload } = badAudit;
    badAudit.bundleDigest = hashJson(auditPayload);
    badAuditHost = await openDocumentHost({ storeDir: dirs[3], hostname: "bad-audit" });
    await assert.rejects(
      badAuditHost.importHandoff(badAudit),
      (error) => error.code === "handoff_audit_digest_mismatch",
    );
    assert.deepEqual(await badAuditHost.listDocuments(), [], "invalid audit is rejected before document publication");

    const badMarker = structuredClone(first.bundle);
    badMarker.openMarker.machineEpoch = "epoch_unrelated";
    const { bundleDigest: _markerDigest, ...markerPayload } = badMarker;
    badMarker.bundleDigest = hashJson(markerPayload);
    badMarkerHost = await openDocumentHost({ storeDir: dirs[4], hostname: "bad-marker" });
    await assert.rejects(
      badMarkerHost.importHandoff(badMarker),
      (error) => error.code === "handoff_marker_mismatch",
    );
    assert.deepEqual(await badMarkerHost.listDocuments(), [], "marker mismatch is rejected before document publication");
  } finally {
    await Promise.all([hostA, hostB, hostC, badAuditHost, badMarkerHost].filter(Boolean).map((host) => host.close().catch(() => {})));
    await Promise.all(dirs.map((path) => rm(path, { recursive: true, force: true })));
  }
}

async function testSemanticHashMutationControl() {
  const sample = {
    logSchema: "org.origami.oplog",
    logSchemaVersion: 1,
    docId: "doc_control",
    machineEpoch: "epoch_control",
    logSeq: 0,
    prevHash: null,
    ops: [{ type: "org.origami.document.create", payload: { value: 1 } }],
  };
  sample.entryHash = hashLogEntry(sample);
  const mutated = structuredClone(sample);
  mutated.ops[0].payload.value = 2;
  assert.notEqual(hashLogEntry(mutated), sample.entryHash, "positive control: semantic mutation must change entry hash");
}

await testCrashMatrix();
await testKernelWriterLockReleasesAfterProcessCrash();
await testTornTailAndReplayEquivalence();
await testValidTailRollbackQuarantine();
await testHashCorruptionFailsLoud();
await testReducerBuildAndUnknownAncestryFailLoud();
await testExternalHeadMutationFailsLoud();
await testHandoffEpochAndLazyAuditReceipt();
await testHandoffExportCrashKeepsOpenMarker();
await testHandoffAuditChainAndBundleValidation();
await testSemanticHashMutationControl();
console.log("test_store_recovery.mjs: ok");
