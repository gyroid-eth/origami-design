import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTwinServer } from "../webdemo/twin-server/twin_server.mjs";
import { createSession } from "../webdemo/headless_session.mjs";
import {
  canonicalLedgerPayload,
  openLedgerStore,
  payloadDigest,
} from "../webdemo/ledger/ledger_store.mjs";

function fixture(exportedAt = "2026-07-16T12:00:00.000Z") {
  return {
    schema: "origami_design_playground_v1",
    schema_version: 1,
    name: "ledger-core-fixture",
    provenance: {
      source: "test",
      exported_at: exportedAt,
    },
    nodes: [
      { id: "v0", canonical_index: 0, dev: [0, 0], rest3d: [0, 0, 0] },
      { id: "v1", canonical_index: 1, dev: [1, 0], rest3d: [1, 0, 0] },
      { id: "v2", canonical_index: 2, dev: [0, 1], rest3d: [0, 1, 0] },
    ],
    edges: [
      { id: "e0", canonical: [0, 1], vertices: ["v0", "v1"], assignment: "B", role: "boundary" },
      { id: "e1", canonical: [1, 2], vertices: ["v1", "v2"], assignment: "B", role: "boundary" },
      { id: "e2", canonical: [0, 2], vertices: ["v0", "v2"], assignment: "B", role: "boundary" },
    ],
    model: {
      node_count: 3,
      positions0: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      bars: [
        { i: 0, j: 1, length0: 1, stiffness: 30 },
        { i: 1, j: 2, length0: Math.SQRT2, stiffness: 30 },
        { i: 0, j: 2, length0: 1, stiffness: 30 },
      ],
      hinges: [],
      triangles: [[0, 1, 2]],
    },
    current_state: {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      anchors: [],
    },
  };
}

async function withStore(fn) {
  const storeDir = await mkdtemp(join(tmpdir(), "origami-ledger-core-"));
  const ledger = await openLedgerStore({ storeDir });
  try {
    await fn({ ledger, storeDir });
  } finally {
    await ledger.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function withTwin(fn) {
  const root = await mkdtemp(join(tmpdir(), "origami-ledger-http-"));
  const stateDir = join(root, "state");
  const storeDir = join(root, "store");
  const twin = createTwinServer({ stateDir, ledgerStoreDir: storeDir });
  await twin.loadSnapshots();
  await new Promise((resolve, reject) => {
    twin.server.once("error", reject);
    twin.server.listen(0, "127.0.0.1", () => {
      twin.server.off("error", reject);
      resolve();
    });
  });
  try {
    await fn(`http://127.0.0.1:${twin.server.address().port}`, storeDir);
  } finally {
    await new Promise((resolve) => twin.server.close(resolve));
    await twin.closeLedgerStore();
    await rm(root, { recursive: true, force: true });
  }
}

async function jsonRequest(base, path, { method = "GET", body, status = 200 } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${path}: ${response.status} ${text}`);
  return text.trim() ? JSON.parse(text) : null;
}

await withStore(async ({ ledger, storeDir }) => {
  const source = fixture();
  const root = await ledger.addEntry({ payload: source, label: "root" });
  const duplicate = await ledger.addEntry({
    payload: fixture("2030-01-01T00:00:00.000Z"),
    label: "same payload, later export clock",
  });

  assert.equal(duplicate.created, false, "addCurrent twice without a model change must deduplicate");
  assert.equal(duplicate.entry.id, root.entry.id, "content identity must not depend on export wall clock");
  assert.equal((await ledger.list()).length, 1, "deduplicated add must append no second live entry");

  const fork = await ledger.fork(root.entry.id, { label: "identity fork", ops: [] });
  assert.notEqual(fork.entry.id, root.entry.id, "a lineage child has its own content-hash id");
  assert.equal(fork.entry.parent_id, root.entry.id);
  assert.equal(fork.entry.payload_ref, root.entry.payload_ref, "identity fork must reuse the exact parent payload digest");

  const loaded = await ledger.get(root.entry.id, { includePayload: true });
  const reexported = {
    ...loaded.payload,
    provenance: {
      ...(loaded.payload.provenance || {}),
      exported_at: "2040-02-03T04:05:06.000Z",
    },
  };
  assert.equal(
    payloadDigest(reexported),
    root.entry.payload_ref,
    "export -> load -> export is a fixed point after excluding provenance time",
  );
  assert.deepEqual(canonicalLedgerPayload(reexported), canonicalLedgerPayload(source));

  const lines = (await readFile(join(storeDir, "ledger", "ledger.jsonl"), "utf8")).trim().split("\n");
  assert.equal(lines.length, 2, "root + identity fork are the only append-only rows");
  const blobPath = join(storeDir, "ledger", "blobs", "sha256", `${root.entry.payload_ref.slice(7)}.json`);
  assert.deepEqual(JSON.parse(await readFile(blobPath, "utf8")), canonicalLedgerPayload(source));

  await ledger.close();
  const reopened = await openLedgerStore({ storeDir });
  assert.deepEqual(
    (await reopened.list()).map((entry) => entry.id).sort(),
    [root.entry.id, fork.entry.id].sort(),
    "restart replay must rebuild the live lineage from ledger.jsonl",
  );
  assert.ok(reopened.gcRoots().includes(root.entry.payload_ref), "append-only lineage references remain GC roots");
  await reopened.close();
});

await withTwin(async (base) => {
  const add = await jsonRequest(base, "/ledger/entries", {
    method: "POST",
    body: { payload: fixture(), label: "HTTP root" },
    status: 201,
  });
  const duplicate = await jsonRequest(base, "/ledger/entries", {
    method: "POST",
    body: { payload: fixture("2099-01-01T00:00:00.000Z"), label: "duplicate" },
  });
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.entry.id, add.entry.id);

  const list = await jsonRequest(base, "/ledger");
  assert.equal(list.entries.length, 1);
  const headless = await createSession({ ledgerBaseUrl: base });
  assert.deepEqual(
    (await headless["ledger.list"]()).map((entry) => entry.id),
    [add.entry.id],
    "headless ledger facade must read the same HTTP authority",
  );
  const got = await jsonRequest(base, `/ledger/${encodeURIComponent(add.entry.id)}`);
  assert.equal(got.entry.payload_ref, add.entry.payload_ref);
  assert.equal(got.payload.schema, "origami_design_playground_v1");
  assert.equal((await headless["ledger.get"](add.entry.id)).entry.id, add.entry.id);

  const fork = await headless["ledger.fork"](add.entry.id, { label: "HTTP identity fork", ops: [] });
  assert.equal(fork.entry.payload_ref, add.entry.payload_ref);

  await headless["ledger.remove"](fork.entry.id);
  const afterRemove = await jsonRequest(base, "/ledger");
  assert.deepEqual(afterRemove.entries.map((entry) => entry.id), [add.entry.id]);
  await jsonRequest(base, `/ledger/${encodeURIComponent(fork.entry.id)}`, { status: 404 });
  await headless.close();
});

await withTwin(async (base) => {
  const headless = await createSession({ ledgerBaseUrl: base });
  await headless.loadDocument(fixture());
  const first = await headless["ledger.addCurrent"]("headless current");
  const second = await headless["ledger.addCurrent"]("headless current repeated");
  assert.equal(second.created, false, "headless addCurrent repeated without mutation must deduplicate");
  assert.equal(second.entry.id, first.entry.id);
  const identityFork = await headless["ledger.fork"](first.entry.id, { label: "headless identity fork", ops: [] });
  assert.equal(identityFork.entry.payload_ref, first.entry.payload_ref, "facade fork with zero edits must export the same payload digest");
  assert.equal((await headless["ledger.list"]()).length, 2);
  await headless.close();
});

const playgroundSource = await readFile(new URL("../webdemo/ui/playground.js", import.meta.url), "utf8");
const workflowSource = await readFile(new URL("../webdemo/ui/playground_workflows.js", import.meta.url), "utf8");
for (const method of ["ledger.list", "ledger.get", "ledger.addCurrent", "ledger.fork", "ledger.remove", "ledger.evaluate"]) {
  assert.ok(playgroundSource.includes(`"${method}"`), `playgroundAPI source/docs missing ${method}`);
}
assert.ok(workflowSource.includes('"ledger.evaluate": ledgerEvaluate'), "workflow layer must replace ledger.evaluate with its postcondition task API");

// ── view sidecar: outside identity (2026-07-17, Shuto approved) ─────────────
// THE invariant for the sidecar. How a design is looked at — camera, glass,
// strain map, colouring — is not what the design IS. If `view` ever reaches the
// hash, one design mints a new row per camera nudge, dedup collapses, and the
// lineage becomes a list of the same sheet photographed from different angles.
// So: same design + different view MUST be the same content id.
{
  const root = await mkdtemp(join(tmpdir(), "origami-ledger-view-"));
  const store = await openLedgerStore({ storeDir: root });
  const design = JSON.parse(await readFile(new URL("../webdemo/data/playground_miura3x3.json", import.meta.url), "utf8"));

  const withGlassView = {
    ...design,
    view: { schema: "origami_playground_view_v1", strainView: "off", foldabilityColoring: true, camera: { distance: 6, azimuthDeg: 20, elevationDeg: 15, target: [0, 0, 0] } },
  };
  const withStrainView = {
    ...design,
    view: { schema: "origami_playground_view_v1", strainView: "residual", foldabilityColoring: false, camera: { distance: 99, azimuthDeg: -140, elevationDeg: 70, target: [1, 2, 3] } },
  };
  const withoutView = { ...design };
  delete withoutView.view;

  assert.equal(payloadDigest(withGlassView), payloadDigest(withStrainView), "view must not change the payload digest");
  assert.equal(payloadDigest(withGlassView), payloadDigest(withoutView), "adding a view must not change the payload digest");
  assert.equal(canonicalLedgerPayload(withStrainView).view, undefined, "the canonical payload must not carry the view at all");

  const first = await store.addEntry({ payload: withGlassView, label: "glass look" });
  const second = await store.addEntry({ payload: withStrainView, label: "strain look" });
  assert.equal(first.created, true);
  assert.equal(second.created, false, "the same design under a different view must DEDUP, not mint a second row");
  assert.equal(second.entry.id, first.entry.id, `same design + different view must be the same id: ${first.entry.id} vs ${second.entry.id}`);
  assert.equal((await store.list()).length, 1, "one design under two views is one ledger row");

  // The sidecar still travels: identity excludes it, it is not discarded.
  assert.equal(first.entry.view.strainView, "off", "the entry must keep the view it was saved with");
  assert.equal(first.entry.view.camera.distance, 6);
  const readBack = await store.get(first.entry.id, { includePayload: true });
  assert.equal(readBack.payload.view, undefined, "the stored CAS payload is the identity-bearing bytes only");
  assert.equal(readBack.entry.view.strainView, "off", "the view rides on the entry, beside the payload");

  // A design saved without a view says so, rather than inheriting someone else's.
  const bare = await store.addEntry({ payload: { ...design, name: "no-view-design", description: "distinct" }, label: "no view" });
  assert.equal(bare.entry.view, null, "a design saved without a view must report null, not a fabricated default");

  await store.close();
  await rm(root, { recursive: true, force: true });
}

const unreachable = await createSession({ ledgerBaseUrl: "http://127.0.0.1:1" });
await assert.rejects(
  unreachable["ledger.list"](),
  (error) => error.code === "ledger_host_unreachable" && /unreachable/.test(error.message),
  "headless facade must fail honestly instead of writing a local fallback",
);
await unreachable.close();

console.log("test_ledger_core.mjs: ok");
