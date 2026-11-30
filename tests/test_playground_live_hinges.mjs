import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  canonicalModelWithRuntimeRestSchedule,
  stateWithLiveStrainDiagnostics,
} from "../webdemo/playground_live_hinges.js";
import { components, modelFromCanonical } from "../webdemo/solver.js";

const payload = JSON.parse(await readFile(new URL("../webdemo/data/converted/frogBase.json", import.meta.url), "utf8"));
const progress = 0.63;
const runtimeModel = canonicalModelWithRuntimeRestSchedule(payload, progress);
const positions = payload.model.positions0.flat().map(Number);
positions[0] += 0.125;

const staleState = {
  energy: 0,
  energyDiagnostics: { osLiveFold: { frame: 10 } },
  playgroundModel: { model: payload.model },
};
const observed = stateWithLiveStrainDiagnostics(staleState, positions, runtimeModel, {
  recomputeEnergy: true,
  energyEvaluator: "canonical-bar-hinge-at-os-positions",
  coordinateSource: "os-oracle-frame",
});

assert.ok(Number.isFinite(observed.energy) && observed.energy > 0,
  "live OS coordinates must not retain a stale zero energy");
assert.equal(observed.energy,
  observed.components.axial + observed.components.crease + observed.components.facet_bend);
const referenceComponents = components(modelFromCanonical(runtimeModel), positions);
for (const key of ["axial", "crease", "facet_bend"]) {
  assert.ok(Math.abs(observed.components[key] - referenceComponents[key]) <= 1.0e-9,
    `${key} must match the canonical evaluator without a duplicate geometry pass`);
}
assert.equal(observed.energyDiagnostics.livePositionEnergy.replacedReportedEnergy, 0);
assert.equal(observed.energyDiagnostics.livePositionEnergy.evaluator, "canonical-bar-hinge-at-os-positions");
assert.equal(observed.energyDiagnostics.livePositionEnergy.coordinateSource, "os-oracle-frame");
assert.ok(observed.maxBarStrainPct > 0, "perturbed coordinates must expose non-vacuous bar strain");

const exportedLike = JSON.parse(JSON.stringify(payload));
exportedLike.rest_angle_scale = progress;
exportedLike.model.hinges = exportedLike.model.hinges.map((hinge) => ({
  ...hinge,
  design_rest_angle: hinge.rest_angle,
  rest_angle: hinge.rest_angle * progress,
}));
const scheduled = canonicalModelWithRuntimeRestSchedule(exportedLike, progress);
for (let index = 0; index < scheduled.hinges.length; index += 1) {
  assert.equal(scheduled.hinges[index].rest_angle,
    exportedLike.model.hinges[index].design_rest_angle * progress,
    "runtime schedule must use design_rest_angle and avoid foldProgress double application");
}

console.log("test_playground_live_hinges.mjs: ok");
