import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedgerStore } from "../webdemo/ledger/ledger_store.mjs";
import { createTwinServer } from "../webdemo/twin-server/twin_server.mjs";
import { createPlaygroundWorkflows, WorkflowError } from "../webdemo/ui/playground_workflows.js";

const payload = JSON.parse(await readFile(
  new URL("../webdemo/data/playground_kresling.json", import.meta.url),
  "utf8",
));

async function withTwin(fn, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "origami-ledger-eval-"));
  const twin = createTwinServer({
    stateDir: join(root, "state"),
    ledgerStoreDir: join(root, "store"),
    ledgerEvaluationConcurrency: 1,
    ...options,
  });
  await twin.loadSnapshots();
  await new Promise((resolve, reject) => {
    twin.server.once("error", reject);
    twin.server.listen(0, "127.0.0.1", () => {
      twin.server.off("error", reject);
      resolve();
    });
  });
  try {
    await fn(`http://127.0.0.1:${twin.server.address().port}`);
  } finally {
    await new Promise((resolve) => twin.server.close(resolve));
    await twin.closeLedgerStore();
    await rm(root, { recursive: true, force: true });
  }
}

async function request(base, path, { method = "GET", body, status = 200 } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${path}: ${response.status} ${text}`);
  return text.trim() ? JSON.parse(text) : null;
}

const conditions = {
  solverLane: "compliant",
  ka: 1000,
  kc: 0.9,
  kb: 0.9,
  foldPath: [0, 0.25, 0.5, 0],
  anchors: [],
  gitSha: "test-ledger-evaluate",
};

await withTwin(async (base) => {
  const added = await request(base, "/ledger/entries", {
    method: "POST",
    body: { payload, label: "Kresling evaluation" },
    status: 201,
  });
  const id = added.entry.id;

  const missingConditions = await request(base, `/ledger/${id}/evaluate`, {
    method: "POST",
    body: {
      objectives: ["maxBarStrainPct"],
      conditions: { ...conditions, gitSha: undefined },
    },
    status: 400,
  });
  assert.equal(missingConditions.error, "invalid_evaluation_conditions");

  const warm = await request(base, `/ledger/${id}/evaluate`, {
    method: "POST",
    body: {
      objectives: ["maxBarStrainPct"],
      conditions: { ...conditions, solverLane: "os-warm" },
    },
    status: 400,
  });
  assert.equal(warm.error, "invalid_solver_lane", "OS warm must be rejected by schema");

  const osFresh = await request(base, `/ledger/${id}/evaluate`, {
    method: "POST",
    body: {
      objectives: ["maxBarStrainPct"],
      conditions: { ...conditions, solverLane: "os-fresh" },
    },
  });
  assert.equal(osFresh.entry.eval.status, "failed(os-fresh-runner-unavailable-v0)");
  assert.deepEqual(osFresh.entry.eval.metrics, {});
  assert.equal(osFresh.entry.eval.conditions.solverLane, "os-fresh");
  assert.notEqual(osFresh.entry.eval.status, "evaluated", "unsupported OS execution must never masquerade as evaluated");

  const compliant = await request(base, `/ledger/${id}/evaluate`, {
    method: "POST",
    body: {
      objectives: ["maxBarStrainPct", "foldEResidual", "flatFootprintRatio"],
      conditions,
    },
  });
  assert.equal(compliant.entry.eval.status, "evaluated");
  assert.equal(compliant.entry.eval.conditions.solverLane, "compliant");
  assert.equal(compliant.entry.eval.conditions.ka, 1000);
  assert.equal(compliant.entry.eval.conditions.gitSha, "test-ledger-evaluate");
  assert.ok(Number.isFinite(compliant.entry.eval.metrics.maxBarStrainPct));
  assert.ok(Number.isFinite(compliant.entry.eval.metrics.foldEResidual));
  assert.equal(compliant.entry.eval.metrics.max_bar_strain_pct, compliant.entry.eval.metrics.maxBarStrainPct);
  assert.equal(compliant.entry.eval.metrics.fold_e_residual, compliant.entry.eval.metrics.foldEResidual);
  assert.equal(typeof compliant.entry.eval.metrics.clean, "boolean");
  assert.equal(typeof compliant.entry.eval.metrics.trulyFlat, "boolean");
  assert.equal(compliant.entry.eval.metrics.flatFootprintRatio, null);
  assert.equal(compliant.entry.eval.metrics.flat_footprint_ratio, null);
  assert.match(compliant.entry.eval.metrics.flatFootprintStatus, /^pending\(/);
  assert.match(compliant.entry.eval.positions_ref, /^sha256:[0-9a-f]{64}$/);
  assert.ok(compliant.entry.eval.metrics.maxBarStrainPct > 0, "evaluation metric must be non-vacuous");

  const repeated = await request(base, `/ledger/${id}/evaluate`, {
    method: "POST",
    body: {
      objectives: ["maxBarStrainPct", "foldEResidual", "flatFootprintRatio"],
      conditions,
    },
  });
  assert.deepEqual(repeated.entry.eval.metrics, compliant.entry.eval.metrics, "compliant evaluation metrics must be deterministic");
  assert.equal(repeated.entry.eval.positions_ref, compliant.entry.eval.positions_ref, "compliant final coordinates must be content-identical");

  const workflow = createPlaygroundWorkflows({
    "ledger.evaluate": (entryId, options) => request(base, `/ledger/${entryId}/evaluate`, {
      method: "POST",
      body: options,
    }),
  });
  const verified = await workflow["ledger.evaluate"](id, {
    objectives: ["maxBarStrainPct"],
    conditions,
  });
  assert.equal(verified.entry.eval.status, "evaluated");
  await assert.rejects(
    workflow["ledger.evaluate"](id, {
      objectives: ["maxBarStrainPct"],
      conditions: { ...conditions, solverLane: "os-fresh" },
    }),
    (error) => error instanceof WorkflowError
      && error.code === "ledger-evaluation-failed"
      && error.details.entry.eval.status === "failed(os-fresh-runner-unavailable-v0)",
    "workflow task API must throw only after the honest failed result is durable",
  );

  const failure = await request(base, `/ledger/${id}/evaluate`, {
    method: "POST",
    body: {
      objectives: ["maxBarStrainPct"],
      conditions: { ...conditions, foldPath: [0, 2] },
    },
    status: 400,
  });
  assert.equal(failure.error, "invalid_evaluation_conditions");
  assert.ok(failure.detail.length > 0);

  const missingReturnLeg = await request(base, `/ledger/${id}/evaluate`, {
    method: "POST",
    body: {
      objectives: ["foldEResidual"],
      conditions: { ...conditions, foldPath: [0, 0.5] },
    },
    status: 400,
  });
  assert.equal(missingReturnLeg.error, "invalid_evaluation_conditions");
  assert.match(missingReturnLeg.detail, /end at 0/);
});

await withTwin(async (base) => {
  const added = await request(base, "/ledger/entries", {
    method: "POST",
    body: { payload, label: "synthetic evaluator failure" },
    status: 201,
  });
  const failed = await request(base, `/ledger/${added.entry.id}/evaluate`, {
    method: "POST",
    body: { objectives: ["maxBarStrainPct"], conditions },
  });
  assert.match(failed.entry.eval.status, /^failed\(.+\)$/);
  assert.notEqual(failed.entry.eval.status, "failed()");
  assert.deepEqual(failed.entry.eval.metrics, {});
}, {
  ledgerEvaluator: async () => {
    throw new Error("synthetic-evaluator-failure");
  },
});

{
  const root = await mkdtemp(join(tmpdir(), "origami-ledger-concurrency-"));
  let active = 0;
  let maxActive = 0;
  let releasePair;
  const pairReady = new Promise((resolve) => { releasePair = resolve; });
  const store = await openLedgerStore({
    storeDir: root,
    evaluator: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (active === 2) releasePair();
      await Promise.race([
        pairReady,
        new Promise((_, reject) => setTimeout(
          () => reject(new Error("ledger evaluations were serialized before reaching the bounded pool")),
          1000,
        )),
      ]);
      active -= 1;
      return {
        status: "evaluated",
        metrics: { maxBarStrainPct: 1, foldEResidual: 0 },
        positions: [[0, 0, 0]],
      };
    },
  });
  try {
    const added = await store.addEntry({ payload, label: "concurrency" });
    await Promise.all([
      store.evaluate(added.entry.id, { objectives: ["maxBarStrainPct"], conditions }),
      store.evaluate(added.entry.id, { objectives: ["foldEResidual"], conditions }),
    ]);
    assert.equal(maxActive, 2, "headless evaluations may overlap while CAS/log writes remain serialized");
    const rows = (await readFile(join(root, "ledger", "ledger.jsonl"), "utf8")).trim().split("\n");
    assert.equal(rows.length, 3, "both concurrent evaluations must be durably appended");
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
}

console.log("test_ledger_evaluate.mjs: ok");
