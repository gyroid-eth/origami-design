import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  WorkflowError,
  createPlaygroundWorkflows,
  installPlaygroundWorkflows,
} from "../webdemo/ui/playground_workflows.js";

const clone = (value) => JSON.parse(JSON.stringify(value));

const workflowSource = readFileSync(new URL("../webdemo/ui/playground_workflows.js", import.meta.url), "utf8");
assert.doesNotMatch(workflowSource, /\bworld\s*\./, "area-weld workflows must stay on the public API");

const faces = [
  { faceId: "f_a", side: "top", sheetIndex: 0, originalPolygonId: "f_a", sourceNodeIds: ["v_0", "v_1", "v_2"] },
  { faceId: "f_b", side: "bottom", sheetIndex: 1, originalPolygonId: "f_b", sourceNodeIds: ["v_3", "v_4", "v_5"] },
];
const materialPositions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0];
const canonicalPositions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const vertexPairs = [["v_0", "v_3"], ["v_1", "v_4"], ["v_2", "v_5"]];

function stateFor(originalToCanonical, positions, overrides = {}) {
  const canonicalIds = Array.from(new Set(originalToCanonical));
  // This deliberately mirrors public getState(): its pattern preserves one
  // material row per original vertex, while welded rows share a canonical
  // selection identity and the runtime bundle contains that node once.
  const nodes = originalToCanonical.map((canonical_index, original_index) => ({
    id: `v_${original_index}`,
    selectionId: `canonical-node:${canonical_index}`,
    canonical_index,
  }));
  return {
    positions: positions.slice(),
    pending: false,
    osLiveFoldPending: false,
    snapActive: false,
    nodeHold: false,
    selectionDrive: { active: false, pending: false },
    declaredWeldPair: null,
    weldGapPreview: null,
    pattern: {
      nodes,
      runtimeMapping: {
        source: "test",
        runtimeNodeCount: canonicalIds.length,
        patternNodeCount: canonicalIds.length,
        patternUnmappedRuntimeNodeCount: 0,
        provenanceUnmappedRuntimeNodeCount: 0,
        provenanceUnmappedRuntimeNodes: [],
        bundles: canonicalIds.map((canonical_index, runtimeNode) => ({
          selectionId: `canonical-node:${canonical_index}`,
          runtimeNodes: [runtimeNode],
        })),
      },
    },
    playgroundModel: {
      nodes: originalToCanonical.map((canonical_index, original_index) => ({
        id: `v_${original_index}`,
        original_index,
        canonical_index,
      })),
    },
    ...overrides,
  };
}

function bond(bondId) {
  return { bondId, faceA: "f_a", faceB: "f_b", vertexPairs: clone(vertexPairs), coincidenceTolerance: 1.0e-9, label: bondId };
}

function makeAreaApi({ initialBonds = [], initialWelded = false, leavePending = false, moveMaterialPose = false, leaveMapping = false } = {}) {
  let bonds = clone(initialBonds);
  let state = initialWelded
    ? stateFor([0, 1, 2, 0, 1, 2], canonicalPositions)
    : stateFor([0, 1, 2, 3, 4, 5], materialPositions);
  const calls = [];
  const api = {
    describe() {
      const names = Object.keys(api).filter((name) => typeof api[name] === "function");
      return {
        api: "playgroundAPI",
        methodCount: names.length,
        methods: names.map((name) => ({ name, summary: "base", args: [], traps: [] })),
        drift: { undocumentedMethods: names.filter((name) => name !== "describe"), docsWithoutMethod: [] },
      };
    },
    getState: () => clone(state),
    getMaterialFaces: async () => clone(faces),
    getAreaWelds: async () => clone(bonds),
    exportJson: async () => ({
      model: {
        weld_pairs: bonds.flatMap(() => [[0, 3], [1, 4], [2, 5]]),
      },
    }),
    selectAreaWeldFaces: async (faceA, faceB) => {
      calls.push(`select:${faceA}|${faceB}`);
      return { canApply: true, reason: null, record: bond("bond_new"), maxGap: 0 };
    },
    addAreaWeld: async (faceA, faceB, options) => {
      calls.push(`add:${faceA}|${faceB}|${options.coincidenceTolerance ?? "default"}`);
      const record = { id: "bond_new", type: "area_weld", face_a: faceA, face_b: faceB, vertex_pairs: clone(vertexPairs) };
      bonds = [...bonds, bond("bond_new")];
      const positions = canonicalPositions.slice();
      if (moveMaterialPose) positions[0] += 0.02;
      state = leaveMapping
        ? stateFor([0, 1, 2, 3, 4, 5], materialPositions, leavePending ? { pending: true } : {})
        : stateFor([0, 1, 2, 0, 1, 2], positions, leavePending ? { pending: true } : {});
      return { document: {}, record, removedRecord: null };
    },
    removeAreaWeld: async (bondId) => {
      calls.push(`remove:${bondId}`);
      const found = bonds.find((row) => row.bondId === bondId);
      if (!found) throw new Error(`unknown ${bondId}`);
      bonds = bonds.filter((row) => row.bondId !== bondId);
      state = bonds.length
        ? stateFor([0, 1, 2, 0, 1, 2], canonicalPositions)
        : stateFor([0, 1, 2, 3, 4, 5], materialPositions);
      return { document: {}, record: null, removedRecord: { id: bondId, type: "area_weld" } };
    },
  };
  return { api, calls };
}

// A full add/remove proof uses only the five area primitives plus getState().
{
  const { api, calls } = makeAreaApi();
  const workflows = createPlaygroundWorkflows(api);
  const added = await workflows.addAreaWeldChecked("f_a", "f_b", { coincidenceTolerance: 1.0e-9 });
  assert.deepEqual(calls.slice(0, 2), ["select:f_a|f_b", "add:f_a|f_b|1e-9"]);
  assert.equal(added.action, "add");
  assert.equal(added.faces.beforeCount, 2);
  assert.equal(added.faces.afterCount, 2);
  assert.equal(added.bonds.beforeCount, 0);
  assert.equal(added.bonds.afterCount, 1);
  assert.equal(added.topology.before.canonicalNodeCount, 6);
  assert.equal(added.topology.after.canonicalNodeCount, 3);
  assert.equal(added.pose.materialNodeCount, 6);
  assert.equal(added.pose.maxMaterialPoseDelta, 0);

  const removed = await workflows.removeAreaWeldChecked("bond_new");
  assert.equal(removed.action, "remove");
  assert.equal(removed.faces.preserved, true);
  assert.equal(removed.bonds.beforeCount, 1);
  assert.equal(removed.bonds.afterCount, 0);
  assert.equal(removed.topology.before.runtimeNodeCount, 3);
  assert.equal(removed.topology.after.runtimeNodeCount, 6);
  assert.equal(removed.pose.maxMaterialPoseDelta, 0);
}

// A shared retained bond keeps the same canonical mapping after the other bond
// is removed; the workflow must verify the remaining ledger rather than demand
// a fictitious split.
{
  const { api } = makeAreaApi({ initialWelded: true, initialBonds: [bond("bond_old"), bond("bond_shared")] });
  const result = await createPlaygroundWorkflows(api).removeAreaWeldChecked("bond_old");
  assert.equal(result.bonds.afterCount, 1);
  assert.equal(result.topology.before.canonicalNodeCount, result.topology.after.canonicalNodeCount);
  assert.equal(result.pose.maxMaterialPoseDelta, 0);
}

// The wrapper itself guards observable transients before it calls a mutation.
{
  const { api, calls } = makeAreaApi();
  const originalGetState = api.getState;
  api.getState = () => ({ ...originalGetState(), pending: true });
  await assert.rejects(
    createPlaygroundWorkflows(api).addAreaWeldChecked("f_a", "f_b"),
    (error) => error instanceof WorkflowError && error.code === "area-weld-precondition",
  );
  assert.deepEqual(calls, []);
}

// A resolved mutation promise is still rejected if it has not restored the
// public model checkpoint, and material pose averaging/drift is never hidden.
for (const options of [{ leavePending: true, moveMaterialPose: false }, { leavePending: false, moveMaterialPose: true }]) {
  const { api } = makeAreaApi(options);
  await assert.rejects(
    createPlaygroundWorkflows(api).addAreaWeldChecked("f_a", "f_b"),
    (error) => error instanceof WorkflowError
      && (error.code === "area-weld-checkpoint" || error.code === "area-weld-pose-postcondition"),
  );
}

// Updating only the semantic bond list is not a weld: every requested stable
// material pair must resolve to one canonical node after the mutation.
{
  const { api } = makeAreaApi({ leaveMapping: true });
  await assert.rejects(
    createPlaygroundWorkflows(api).addAreaWeldChecked("f_a", "f_b"),
    (error) => error instanceof WorkflowError && error.code === "topology-postcondition",
  );
}

// Multiple material rows legitimately share a canonical selection after a
// weld.  What must stay impossible is one canonical index claiming two public
// selection identities, which would make the runtime mapping ambiguous.
{
  const { api } = makeAreaApi({ initialWelded: true, initialBonds: [bond("bond_old")] });
  const publicState = api.getState;
  api.getState = () => {
    const state = publicState();
    state.pattern.nodes.find((node) => node.id === "v_3").selectionId = "canonical-node:other";
    return state;
  };
  await assert.rejects(
    createPlaygroundWorkflows(api).removeAreaWeldChecked("bond_old"),
    (error) => error instanceof WorkflowError && error.code === "topology-postcondition",
  );
}

// Workflow methods self-register describe docs without a playground.js edit.
{
  const { api } = makeAreaApi();
  installPlaygroundWorkflows(api);
  const description = api.describe();
  for (const name of ["addAreaWeldChecked", "removeAreaWeldChecked"]) {
    assert.ok(description.workflowLayer.methods.includes(name));
    assert.ok(!description.drift.undocumentedMethods.includes(name));
  }
}

console.log("test_area_weld_workflows.mjs: ok");
