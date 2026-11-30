// PLAN_self_intersection_contact P3: JS/Python parity for the tri-tri self-intersection
// diagnostic. Asserts webdemo/geometry_contact.js reproduces the exact counts pinned by
// scripts/geometry_contact.py against tests/fixtures/kresling_chain_stations/ (P1's fixture):
// S1=3, C1=5, C2=5, A/B=0 pairs; the 9 symmetric sweep states all clean.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { countSelfIntersections, triTriIntersect } from "../webdemo/geometry_contact.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(__dirname, "fixtures", "kresling_chain_stations");

let passed = 0;
let failed = 0;

function check(name, condition) {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}`);
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

// --- unit-level positive / negative / coplanar controls (mirrors test_geometry_contact.py) ---

check(
  "separated triangles do not intersect",
  triTriIntersect(
    [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    [[10, 10, 10], [11, 10, 10], [10, 11, 10]],
  ) === false,
);

check(
  "crossing triangles intersect",
  triTriIntersect(
    [[-1, -1, 0], [1, -1, 0], [0, 1, 0]],
    [[-1, 0, -1], [1, 0, -1], [0, 0, 1]],
  ) === true,
);

check(
  "penetrating non-planar triangles intersect",
  triTriIntersect(
    [[0, 0, -1], [2, 0, -1], [1, 2, 1]],
    [[0, 1, -1], [2, 1, 1], [1, -1, 0]],
  ) === true,
);

check(
  "coplanar overlap is treated as no intersection (documented blind spot)",
  triTriIntersect(
    [[0, 0, 0], [2, 0, 0], [0, 2, 0]],
    [[1, 0, 0], [3, 0, 0], [1, 2, 0]],
  ) === false,
);

check(
  "coplanar separated triangles do not intersect",
  triTriIntersect(
    [[0, 0, 0], [2, 0, 0], [0, 2, 0]],
    [[5, 0, 0], [7, 0, 0], [5, 2, 0]],
  ) === false,
);

{
  const positions = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]];
  const triangles = [[0, 1, 2], [1, 2, 3]]; // shares edge (1, 2)
  const pairs = countSelfIntersections(positions, triangles, { excludeSharedVertices: true });
  check("shared-vertex triangles excluded from pair scan", pairs.length === 0);
  const pairsIncluded = countSelfIntersections(positions, triangles, { excludeSharedVertices: false });
  check(
    "shared-vertex triangles included when flag off",
    pairsIncluded.length === 1 && pairsIncluded[0][0] === 0 && pairsIncluded[0][1] === 1,
  );
}

// --- Kresling chain fixture parity vs scripts/geometry_contact.py (P1) ---

const trianglesPayload = readJson(join(FIXTURE_DIR, "triangles.json"));
const triangles = trianglesPayload.triangles;
const manifest = readJson(join(FIXTURE_DIR, "manifest.json"));

for (const station of manifest.stations) {
  const state = readJson(join(FIXTURE_DIR, station.file));
  const pairs = countSelfIntersections(state.positions, triangles);
  check(
    `Kresling station ${station.label}: expected ${station.expected_self_intersection_pairs} pairs, got ${pairs.length}`,
    pairs.length === station.expected_self_intersection_pairs,
  );
}

let sweepCount = 0;
for (let index = 0; index < 9; index += 1) {
  const path = join(FIXTURE_DIR, "sweep_symmetric_states", `state_${String(index).padStart(4, "0")}.json`);
  const state = readJson(path);
  const pairs = countSelfIntersections(state.positions, triangles);
  check(`Kresling symmetric sweep state ${index}: expected clean, got ${pairs.length}`, pairs.length === 0);
  sweepCount += 1;
}
check("Kresling symmetric sweep: exactly 9 states checked", sweepCount === 9);

console.log(`\n${passed}/${passed + failed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
