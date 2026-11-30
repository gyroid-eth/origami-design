import assert from "node:assert/strict";
import fs from "node:fs";
import { commandDescriptor } from "../webdemo/store/command_registry.mjs";
import { defaultDocument, hashJson } from "../webdemo/store/op_schema.mjs";
import { reduceCommand } from "../webdemo/store/reducers/index.mjs";

const fixturePath = new URL("./fixtures/area_weld/area_weld_25pct.json", import.meta.url);

function fixture() {
  return defaultDocument("doc_area_store", JSON.parse(fs.readFileSync(fixturePath, "utf8")));
}

function payload(document, overrides = {}) {
  const state = document.current_state;
  return {
    action: "remove",
    bondId: "bond_N",
    sourceIdentity: {
      docId: document.docId,
      machineEpoch: "area-test",
      documentHash: hashJson(document),
      modeGeneration: 0,
    },
    runtime: {
      materialPositions: structuredClone(state.positions),
      foldProgress: state.fold_progress,
      restAngleScale: state.rest_angle_scale,
      anchors: structuredClone(state.anchors),
      defaultAnchors: structuredClone(state.defaultAnchors),
      userAnchors: structuredClone(state.userAnchors),
      anchorMode: state.anchorMode,
    },
    ...overrides,
  };
}

const descriptor = commandDescriptor("org.origami.topology.areaWeld.apply");
assert.equal(descriptor.effect, "document");
assert.equal(descriptor.inversePolicy, "none");
assert.ok(descriptor.allowedPointers.includes("/x_area_weld_source"));

const initial = fixture();
const before = structuredClone(initial);
const reduced = await reduceCommand(
  "org.origami.topology.areaWeld.apply",
  { payload: payload(initial) },
  initial,
  {},
);
assert.equal(reduced.effect, "document");
assert.equal(reduced.document.model.node_count, 76);
assert.equal(reduced.result.removedRecord.id, "bond_N");
assert.equal(reduced.result.mapping.originalNodeCount, 88);
assert.equal(reduced.result.mapping.canonicalNodeCount, 76);
assert.deepEqual(initial, before, "durable reducer must retain a pure source head");

await assert.rejects(
  reduceCommand("org.origami.topology.areaWeld.apply", {
    payload: payload(initial, { sourceIdentity: { ...payload(initial).sourceIdentity, documentHash: `sha256:${"0".repeat(64)}` } }),
  }, initial, {}),
  (error) => error.code === "stale_area_weld_proposal" && error.status === 409,
  "area-weld commands must bind to exactly the committed source hash",
);
await assert.rejects(
  reduceCommand("org.origami.topology.areaWeld.apply", {
    payload: payload(initial, { document: { completedReplacement: true } }),
  }, initial, {}),
  (error) => error.code === "completed_payload_forbidden" && error.status === 422,
  "the durable command must reject completed replacement payload imports",
);
await assert.rejects(
  reduceCommand("org.origami.topology.areaWeld.apply", {
    payload: { ...payload(initial), runtime: { ...payload(initial).runtime, materialPositions: [[0, 0, 0]] } },
  }, initial, {}),
  (error) => error.code === "invalid_area_weld" && error.status === 422,
  "the durable reducer must validate exact original-material runtime row count",
);

console.log("test_store_area_weld.mjs: ok");
