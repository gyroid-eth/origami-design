import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { modelFromCanonical, modelFromFold, solve, integrity, rmsDistance } from "./solver.js";
import { makeMiuraSheet } from "./sheetgen.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(here, "data", "solver_parity_fixtures.json");
const payload = JSON.parse(readFileSync(fixturePath, "utf8"));
const rows = [];

for (const fixture of payload.fixtures) {
  const model = modelFromCanonical(fixture.model);
  const result = solve(model, {
    initialPositions: fixture.input.initial_positions,
    fixedNodes: fixture.input.fixed_nodes,
    maxIterations: fixture.input.max_iterations,
    tolerance: fixture.input.tolerance,
    stepSize: fixture.input.step_size,
  });
  const expected = fixture.expected;
  const energyRel = Math.abs(result.energy - expected.energy) / Math.max(1.0, Math.abs(expected.energy));
  const coordRms = rmsDistance(result.positions, expected.positions);
  assert.ok(result.success, `${fixture.name} did not converge`);
  assert.ok(energyRel < 1.0e-6, `${fixture.name} energy rel ${energyRel}`);
  assert.ok(coordRms < 1.0e-6, `${fixture.name} coord rms ${coordRms}`);
  rows.push({ name: fixture.name, energyRel, coordRms, iterations: result.iterations });
}

const sheet = makeMiuraSheet({ rows: 3, cols: 3, a: 1.0, b: 1.2, angleDeg: 60.0, restAngleDeg: 0.0 });
const sheetModel = modelFromFold(sheet, { axialStiffness: 30.0, creaseStiffness: 0.8, facetStiffness: 0.8 });
const sheetIntegrity = integrity(sheetModel, sheetModel.positions0);
assert.ok(sheetIntegrity.max_bar_strain < 1.0e-11, `sheet rest strain ${sheetIntegrity.max_bar_strain}`);

console.log(JSON.stringify({ parity: rows, sheet_rest_max_bar_strain: sheetIntegrity.max_bar_strain }, null, 2));
