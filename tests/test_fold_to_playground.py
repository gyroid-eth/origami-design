"""Round-trip sanity for the FOLD -> playground_v1 converter (scripts/fold_to_playground.py).

Asserts that converting a FOLD crease pattern produces a playground_v1 payload that
(1) carries the worker's mandatory fields, (2) preserves vertex/edge/M-V/facet counts
from the FOLD, and (3) loads back through the playground_v1 model loader
(model_from_payload == the Python equivalent of solver.js modelFromCanonical /
worker loadPlaygroundPayload).
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.export_playground_json import model_from_payload
from scripts.fold_to_playground import fold_to_playground

# Shared head-to-head model: our Miura exported for OS (vault-external, read-only refs).
OD_BASELINE = Path(
    Path.home() / "code/origami-refs/OrigamiSimulator/assets/od_baseline.fold"
)


def _load_fold() -> dict:
    if not OD_BASELINE.exists():
        pytest.skip("optional external OrigamiSimulator refs not present")
    return json.loads(OD_BASELINE.read_text())


def test_converter_roundtrip_counts_and_load():
    fold = _load_fold()
    n_v = len(fold["vertices_coords"])
    n_e = len(fold["edges_vertices"])
    n_f = len(fold["faces_vertices"])
    assign = Counter(fold["edges_assignment"])
    n_m, n_v_creases, n_facet = assign["M"], assign["V"], assign["F"]

    payload = fold_to_playground(fold, name="od_baseline", axial_stiffness=30.0,
                                 crease_stiffness=0.8, facet_stiffness=0.8)

    # (1) worker-mandatory fields (loadPlaygroundPayload throws without these)
    assert payload["schema"] == "origami_design_playground_v1"
    assert "model" in payload and payload["model"]["node_count"] > 0

    model = payload["model"]
    # (2) counts preserved from FOLD (od_baseline has no welds => canonical == original V)
    assert payload["topology"]["weld_pair_count"] == 0
    assert model["node_count"] == n_v, f"nodes {model['node_count']} != FOLD V {n_v}"
    assert len(model["bars"]) == n_e, f"bars {len(model['bars'])} != FOLD E {n_e}"
    assert len(model["triangles"]) == n_f, f"triangles {len(model['triangles'])} != FOLD F {n_f}"

    hinge_assign = Counter(h["assignment"] for h in model["hinges"])
    assert hinge_assign["M"] == n_m, f"M {hinge_assign['M']} != FOLD M {n_m}"
    assert hinge_assign["V"] == n_v_creases, f"V {hinge_assign['V']} != FOLD V {n_v_creases}"
    assert hinge_assign["F"] == n_facet, f"facet {hinge_assign['F']} != FOLD F {n_facet}"

    # FOLD ids carried through for traceability
    assert payload["provenance"]["fold_ids"]["x_origami_design_vertex_ids"][0] == fold[
        "x_origami_design_vertex_ids"][0]

    # (3) round-trips through the playground_v1 loader (== worker load path)
    rebuilt = model_from_payload(payload)
    assert rebuilt.node_count == model["node_count"]
    assert len(rebuilt.bars) == len(model["bars"])
    assert len(rebuilt.hinges) == len(model["hinges"])


def test_converter_cp_layer_nonempty_and_pickable():
    """CP layer (nodes/edges) must be present and valid so the imported FOLD renders its
    crease pattern and is pickable in-app (the prior model-only converter loaded a 0v/0e CP)."""
    fold = _load_fold()
    n_v = len(fold["vertices_coords"])
    n_e = len(fold["edges_vertices"])
    payload = fold_to_playground(fold, name="od_baseline")

    nodes = payload["nodes"]
    edges = payload["edges"]
    # non-empty (the bug being fixed: empty 0v/0e CP)
    assert len(nodes) == n_v, f"CP nodes {len(nodes)} != FOLD V {n_v}"
    assert len(edges) == n_e, f"CP edges {len(edges)} != FOLD E {n_e}"

    # nodes carry dev 2D coords + canonical index for picking
    cmin = min(fold["vertices_coords"], key=lambda c: c[0])[0]
    cmax = max(fold["vertices_coords"], key=lambda c: c[0])[0]
    for nd in nodes:
        assert "dev" in nd and len(nd["dev"]) == 2, "node missing 2D dev coord (no CP picking)"
        assert isinstance(nd["canonical_index"], int) and nd["canonical_index"] >= 0
        assert cmin - 1e-6 <= nd["dev"][0] <= cmax + 1e-6, "dev x out of FOLD bbox"
    # dev coords are not all collapsed to a point (a real spread = a real CP)
    xs = {round(nd["dev"][0], 6) for nd in nodes}
    assert len(xs) > 1, "CP nodes collapsed to one x (degenerate, not pickable)"

    # edges carry role + assignment + fold-angle, and ids map to existing node ids
    node_ids = {nd["id"] for nd in nodes}
    roles = {e["role"] for e in edges}
    assert roles <= {"boundary", "crease", "facet", "seam"}, f"unexpected edge roles {roles}"
    assert "crease" in roles, "no crease edges (M/V) — CP would have no folds"
    for e in edges:
        assert e["vertices"][0] in node_ids and e["vertices"][1] in node_ids, "edge ref to missing node"
        if e["assignment"] in {"M", "V"}:
            assert e["is_manufacturing_crease"] and e["is_simulation_hinge"]
        if e["assignment"] == "B":
            assert not e["is_manufacturing_crease"] and not e["is_simulation_hinge"]


def test_converter_null_foldangle_and_assignment_safe():
    """Real FOLD data (OS tessellations, e.g. BoxPleatInOutWave) leaves edges_foldAngle null on
    boundary edges and may have null/missing edges_assignment. Conversion must not crash; null
    fold-angle -> 0.0, null assignment -> 'U' (boundary-ish), CP still non-empty."""
    fold = _load_fold()
    # inject nulls like real OS data (boundary edge fold angle is null)
    fold = json.loads(json.dumps(fold))  # deep copy
    assert len(fold["edges_foldAngle"]) > 2
    fold["edges_foldAngle"][0] = None
    fold["edges_foldAngle"][1] = None
    fold["edges_assignment"][0] = None  # also exercise the assignment guard

    payload = fold_to_playground(fold, name="null_guard")  # must not raise
    edges = payload["edges"]
    assert len(edges) == len(fold["edges_vertices"]), "CP edges dropped on null"
    # the null-fold-angle edges serialized with 0.0, not a crash
    assert edges[0]["target_fold_angle_deg"] == 0.0
    assert edges[1]["target_fold_angle_deg"] == 0.0
    # null assignment -> 'U' (not the string "None"), role falls back to crease, flags off
    assert edges[0]["assignment"] == "U"
    assert edges[0]["is_manufacturing_crease"] is False
    assert edges[0]["is_simulation_hinge"] is False


def test_converter_xz_plane_development_not_collapsed():
    """FOLD developments may lie in X-Z (y const), not X-Y (z const) — OS box pleats do. The CP
    2D `dev` must span the actual development plane, not collapse to a line. Hermetic: rotate
    od_baseline's flat sheet into the X-Z plane and assert dev keeps a real 2D spread."""
    fold = json.loads(json.dumps(_load_fold()))
    # rotate [x,y(,0)] -> [x,0,y]  (development now lies in X-Z, y is the normal)
    fold["vertices_coords"] = [[c[0], 0.0, c[1]] for c in fold["vertices_coords"]]
    payload = fold_to_playground(fold, name="xz_plane")
    xs = {round(n["dev"][0], 4) for n in payload["nodes"]}
    ys = {round(n["dev"][1], 4) for n in payload["nodes"]}
    assert len(xs) > 1 and len(ys) > 1, f"X-Z dev collapsed (distinct x={len(xs)}, y={len(ys)})"


# Real OS tessellation — the actual generic-import target. Skipped if the refs repo is absent.
_BOXPLEAT = Path(
    Path.home() / "code/origami-refs/OrigamiSimulator/assets/Pleating/BoxPleatInOutWave.fold"
)


@pytest.mark.skipif(not _BOXPLEAT.exists(), reason="OrigamiSimulator refs not present")
def test_converter_real_os_boxpleat_loads():
    """Real OS box-pleat tessellation (2601v, null boundary fold-angles, X-Z development)
    converts without exception to a non-empty, 2D-valid CP."""
    fold = json.loads(_BOXPLEAT.read_text())
    payload = fold_to_playground(fold, name="boxpleat", axial_stiffness=30.0,
                                 crease_stiffness=0.8, facet_stiffness=0.8)
    nodes, edges = payload["nodes"], payload["edges"]
    assert len(nodes) == len(fold["vertices_coords"]) > 0
    assert len(edges) == len(fold["edges_vertices"]) > 0
    xs = {round(n["dev"][0], 4) for n in nodes}
    ys = {round(n["dev"][1], 4) for n in nodes}
    assert len(xs) > 1 and len(ys) > 1, "real box-pleat CP collapsed (dev plane wrong)"
    roles = {e["role"] for e in edges}
    assert {"crease", "facet", "boundary"} <= roles
    assert not any(e["assignment"] == "None" for e in edges)  # null assignment guard


def test_converter_flat_development_positions():
    # od_baseline is a creasePattern: positions0 must be the flat (z=0) development.
    payload = fold_to_playground(_load_fold(), name="od_baseline")
    zmax = max(abs(p[2]) for p in payload["model"]["positions0"])
    assert zmax < 1e-9, f"positions0 not flat (max|z|={zmax})"


if __name__ == "__main__":
    test_converter_roundtrip_counts_and_load()
    test_converter_cp_layer_nonempty_and_pickable()
    test_converter_null_foldangle_and_assignment_safe()
    test_converter_xz_plane_development_not_collapsed()
    if _BOXPLEAT.exists():
        test_converter_real_os_boxpleat_loads()
    test_converter_flat_development_positions()
    print("fold_to_playground round-trip + CP layer + null-safety + X-Z plane + real OS: ALL GREEN")
