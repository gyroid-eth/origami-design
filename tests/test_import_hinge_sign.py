from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.fold_to_playground import fold_to_playground  # noqa: E402


MINI_FOLD = PROJECT_ROOT / "webdemo/os_oracle/assets/Tessellations/miura_sharpangle_mini.fold"


def _edge_direction_in_face(face: list[int], edge: list[int]) -> int:
    a, b = edge
    for index, value in enumerate(face):
        nxt = face[(index + 1) % len(face)]
        if value == a and nxt == b:
            return 1
        if value == b and nxt == a:
            return -1
    return 0


def _converted_mini_payload() -> dict:
    fold = json.loads(MINI_FOLD.read_text())
    return fold_to_playground(fold, name="miura_sharpangle_mini")


def test_imported_fold_converter_orients_crease_faces_to_fold_angle_sign():
    payload = _converted_mini_payload()
    creases = [hinge for hinge in payload["model"]["hinges"] if hinge["kind"] == "crease"]

    assert creases
    assert all(_edge_direction_in_face(hinge["face_a"], hinge["edge"]) == 1 for hinge in creases)
    assert all(_edge_direction_in_face(hinge["face_b"], hinge["edge"]) == -1 for hinge in creases)

    hinge_5758 = next(hinge for hinge in creases if hinge["edge"] == [57, 58])
    assert hinge_5758["assignment"] == "M"
    assert hinge_5758["face_a"] == [58, 70, 57]
    assert hinge_5758["face_b"] == [44, 58, 57]


def test_imported_miura_midfold_hinge_signs_match_rest_angles(tmp_path: Path):
    payload_path = tmp_path / "miura_sharpangle_mini.json"
    payload_path.write_text(json.dumps(_converted_mini_payload()) + "\n")

    js = r"""
import { readFile } from "node:fs/promises";
import { createSession } from "./webdemo/headless_session.mjs";
import { hingeDiagnostics, modelFromCanonical } from "./webdemo/solver.js";
import { foldDriveRamp } from "./webdemo/dynamics.mjs";

const payload = JSON.parse(await readFile(process.argv[1], "utf8"));
const progress = 0.47;
const steps = [0.05, 0.10, 0.15, 0.20, 0.25, 0.30, 0.35, 0.40, 0.45, progress];

function creaseRows(rows) {
  return rows.filter((row) => row.kind !== "facet_bend" && (row.assignment === "M" || row.assignment === "V"));
}

function midBandMismatch(rows) {
  return rows.filter((row) => (
    Math.abs(row.thetaDeg) >= 10
    && Math.abs(row.thetaDeg) <= 150
    && Math.abs(row.restDeg) >= 10
    && Math.abs(row.restDeg) <= 150
    && Math.sign(row.thetaDeg) !== Math.sign(row.restDeg)
  ));
}

const session = await createSession();
let headless;
try {
  await session.loadDocument(payload, { foldProgress: 0, iterationsPerStep: 24 });
  for (const fp of steps) {
    await session.send({
      type: "rebuild",
      params: { foldProgress: fp, foldPercent: fp, restDepth: fp, iterationsPerStep: 24 },
      preservePositions: true,
      iterations: 24,
    });
  }
  const state = session.getState();
  const rows = creaseRows(state.hinges);
  const byEdge = Object.fromEntries(rows.map((row) => [row.edge.join(","), row]));
  headless = {
    mismatchCount: midBandMismatch(rows).length,
    driver: state.foldDrive?.driver ?? null,
    maxBarStrain: state.foldDrive?.maxBarStrain ?? null,
    maxFacetBendDeg: state.foldDrive?.maxFacetBendDeg ?? null,
    edge5758: byEdge["57,58"],
  };
} finally {
  await session.close();
}

const scaled = structuredClone(payload.model);
for (const hinge of scaled.hinges) {
  if (hinge.kind !== "facet_bend") hinge.rest_angle *= progress;
}
const model = modelFromCanonical(scaled);
const direct = foldDriveRamp(model, {
  damping: "adaptive-critical",
  criticalK: 2.5,
  dtSafety: 0.9,
  gradTol: 1e-6,
  keTol: 1e-9,
  fixedDofs: [0, 1, 2],
  maxIterations: 120000,
  strainTol: 0.04,
});
const directRows = creaseRows(hingeDiagnostics(model, direct.positions));
const directByEdge = Object.fromEntries(directRows.map((row) => [row.edge.join(","), row]));

console.log(JSON.stringify({
  headless,
  direct: {
    verified: direct.verified === true,
    rampSteps: direct.rampSteps,
    maxBarStrain: direct.maxBarStrain,
    maxFacetBendDeg: direct.maxFacetBendDeg,
    mismatchCount: midBandMismatch(directRows).length,
    maxCreaseResidual: Math.max(...directRows.map((row) => row.residualAbsDeg || 0)),
    edge5758: directByEdge["57,58"],
  },
}));
"""

    result = subprocess.run(
        ["node", "--input-type=module", "-e", js, str(payload_path)],
        cwd=PROJECT_ROOT,
        check=True,
        text=True,
        capture_output=True,
    )
    summary = json.loads(result.stdout.strip().splitlines()[-1])

    headless = summary["headless"]
    assert headless["mismatchCount"] == 0
    assert headless["maxBarStrain"] < 0.07
    assert headless["maxFacetBendDeg"] < 10.0
    assert headless["edge5758"]["assignment"] == "M"
    assert headless["edge5758"]["thetaDeg"] < -10.0
    assert headless["edge5758"]["restDeg"] < -80.0
    assert headless["edge5758"]["residualAbsDeg"] < 30.0

    direct = summary["direct"]
    assert direct["verified"] is True
    assert direct["maxBarStrain"] < 0.04
    assert direct["maxFacetBendDeg"] < 5.0
    assert direct["mismatchCount"] == 0
    assert direct["maxCreaseResidual"] < 30.0
    assert direct["edge5758"]["thetaDeg"] < -10.0
    assert direct["edge5758"]["restDeg"] < -80.0
    assert direct["edge5758"]["residualAbsDeg"] < 25.0
