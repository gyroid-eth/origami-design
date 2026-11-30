from __future__ import annotations

import copy
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import cp_flatfold_project as cp  # noqa: E402


def _star_payload(angles_deg=(0.0, 90.0, 180.0, 270.0), *, center=(0.0, 0.0)):
    """Small synthetic CP: one degree-4 interior vertex and four boundary rays."""
    radii = (1.0, 1.15, 0.9, 1.05)
    points = [tuple(map(float, center))]
    for angle, radius in zip(angles_deg, radii):
        theta = math.radians(angle)
        points.append((radius * math.cos(theta), radius * math.sin(theta)))

    nodes = [
        {
            "id": "v_c" if i == 0 else f"v_b{i - 1}",
            "original_index": i,
            "canonical_index": i,
            "dev": [x, y],
            "rest3d": [x, y, 0.0],
        }
        for i, (x, y) in enumerate(points)
    ]
    edges = []
    assignments = ("M", "M", "M", "V")
    for i in range(4):
        edges.append({
            "id": f"e_c{i}",
            "vertices": ["v_c", f"v_b{i}"],
            "canonical": [0, i + 1],
            "assignment": assignments[i],
            "role": "crease",
            "target_fold_angle_deg": 178.0 if assignments[i] == "M" else -178.0,
        })
        edges.append({
            "id": f"e_b{i}",
            "vertices": [f"v_b{i}", f"v_b{(i + 1) % 4}"],
            "canonical": [i + 1, (i + 1) % 4 + 1],
            "assignment": "B",
            "role": "boundary",
            "target_fold_angle_deg": 0.0,
        })

    triangles = [[0, i + 1, (i + 1) % 4 + 1] for i in range(4)]
    pairs = []
    for edge in edges:
        pair = tuple(sorted(edge["canonical"]))
        if pair not in pairs:
            pairs.append(pair)
    bars = [{
        "i": i,
        "j": j,
        "length0": math.dist(points[i], points[j]),
        "stiffness": 1.0,
        "source": "synthetic",
    } for i, j in pairs]
    return {
        "schema": "origami_design_playground_v1",
        "schema_version": 1,
        "name": "synthetic_star",
        "default_progress": 0.0,
        "nodes": nodes,
        "edges": edges,
        "faces_vertices": triangles,
        "model": {
            "node_count": 5,
            "positions0": [[x, y, 0.0] for x, y in points],
            "original_positions": [[x, y, 0.0] for x, y in points],
            "original_to_canonical": list(range(5)),
            "bars": bars,
            "hinges": [],
            "triangles": triangles,
            "weld_pairs": [],
            "preweld_gaps": [],
            "metadata": {"source": "synthetic"},
        },
    }


def _center_kawasaki(payload):
    pattern = cp.build_pattern(copy.deepcopy(payload))
    return cp.compute_diagnostics(pattern)[0].kawasaki_deg


def _slit_payload():
    """Synthetic radial fan with a 10-degree slit closed by welding nodes 1 and 5."""
    angles = (0.0, 60.0, 125.0, 240.0, 350.0)
    points = [(0.0, 0.0)] + [
        (math.cos(math.radians(angle)), math.sin(math.radians(angle)))
        for angle in angles
    ]
    nodes = [{
        "id": "v_c" if index == 0 else f"v_{index}",
        "original_index": index,
        "canonical_index": index,
        "dev": [x, y],
        "rest3d": [x, y, 0.0],
    } for index, (x, y) in enumerate(points)]
    edges = [
        {"id": "slit_a", "vertices": ["v_c", "v_1"], "canonical": [0, 1],
         "assignment": "B", "role": "boundary"},
        {"id": "c_2", "vertices": ["v_c", "v_2"], "canonical": [0, 2],
         "assignment": "M", "role": "crease"},
        {"id": "c_3", "vertices": ["v_c", "v_3"], "canonical": [0, 3],
         "assignment": "M", "role": "crease"},
        {"id": "c_4", "vertices": ["v_c", "v_4"], "canonical": [0, 4],
         "assignment": "M", "role": "crease"},
        {"id": "slit_b", "vertices": ["v_c", "v_5"], "canonical": [0, 5],
         "assignment": "V", "role": "boundary"},
    ]
    for index in range(1, 5):
        edges.append({
            "id": f"outer_{index}",
            "vertices": [f"v_{index}", f"v_{index + 1}"],
            "canonical": [index, index + 1],
            "assignment": "B",
            "role": "boundary",
        })
    triangles = [[0, index, index + 1] for index in range(1, 5)]
    bars = [{
        "i": edge["canonical"][0],
        "j": edge["canonical"][1],
        "length0": math.dist(points[edge["canonical"][0]], points[edge["canonical"][1]]),
        "stiffness": 1.0,
        "source": "synthetic_slit",
    } for edge in edges]
    return {
        "schema": "origami_design_playground_v1",
        "schema_version": 1,
        "name": "synthetic_weld_slit",
        "default_progress": 0.0,
        "nodes": nodes,
        "edges": edges,
        "faces_vertices": triangles,
        "model": {
            "node_count": len(nodes),
            "positions0": [[x, y, 0.0] for x, y in points],
            "original_positions": [[x, y, 0.0] for x, y in points],
            "original_to_canonical": list(range(len(nodes))),
            "bars": bars,
            "hinges": [],
            "triangles": triangles,
            "weld_pairs": [],
            "preweld_gaps": [],
            "metadata": {"source": "synthetic"},
        },
    }


def _project(payload, **kwargs):
    pattern = cp.build_pattern(copy.deepcopy(payload))
    before = cp.compute_projection_diagnostics(pattern, kwargs.get("weld_pairs"))
    result = cp.project_flatfoldable(pattern, before, verbose=False, **kwargs)
    return pattern, result


def test_already_flatfoldable_is_identity_and_playground_parity():
    payload = _star_payload()
    pattern = cp.build_pattern(copy.deepcopy(payload))
    diagnostics = cp.compute_diagnostics(pattern)
    center = diagnostics[0]
    gap = cp._kawasaki_gap_from_dirs(
        cp._crease_dirs(pattern, 0, center.crease_neighbor_ci))

    assert abs(center.kawasaki_deg) < 1.0e-10
    assert abs(center.kawasaki_deg - gap) < 1.0e-10

    _, result = _project(payload, tol=0.1)
    assert result.converged
    assert result.max_res_after < 0.1
    assert result.moved == {}


def test_synthetic_wedge_defect_projects_below_tolerance_and_keeps_assignments():
    payload = _star_payload((0.0, 85.0, 175.0, 265.0))
    assignments_before = [edge["assignment"] for edge in payload["edges"]]
    assert abs(_center_kawasaki(payload)) >= 10.0

    pattern, result = _project(payload, tol=0.1, max_iter=200, mu=1.0e-4)
    cp.apply_positions_to_payload(pattern, result, {})

    assert result.converged
    assert result.max_res_after < 0.1
    assert max(result.moved.values()) < 0.08 * cp._bbox_diag(pattern)
    assert [edge["assignment"] for edge in pattern.payload["edges"]] == assignments_before
    for bar in pattern.payload["model"]["bars"]:
        assert math.isclose(
            bar["length0"], math.dist(pattern.pos[bar["i"]], pattern.pos[bar["j"]]),
            rel_tol=0.0, abs_tol=1.0e-12)


def test_synthetic_weld_slit_projects_10_degree_defect_with_small_motion():
    payload = _slit_payload()
    weld_pairs = [(1, 5)]
    pattern = cp.build_pattern(copy.deepcopy(payload))
    before = cp.compute_projection_diagnostics(pattern, weld_pairs)

    assert math.isclose(before[0].developability_deg, -10.0, abs_tol=1.0e-9)
    assert abs(before[0].kawasaki_deg) < 1.0e-9

    pattern, result = _project(
        payload, weld_pairs=weld_pairs, tol=0.1, max_iter=200, mu=1.0e-4)

    assert result.converged
    assert result.max_developability_after < 0.1
    assert result.max_kawasaki_after < 0.1
    assert max(result.moved.values()) < 0.08 * cp._bbox_diag(pattern)


def test_five_percent_perturbed_miura_like_vertex_recovers():
    payload = _star_payload(center=(0.05, -0.035))
    assert abs(_center_kawasaki(payload)) > 0.1

    pattern, result = _project(payload, tol=0.1, max_iter=200, mu=1.0e-4)

    assert result.converged
    assert result.max_res_after < 0.1
    assert np.linalg.norm(pattern.pos[0]) < np.linalg.norm(np.array([0.05, -0.035]))


def test_pin_holds_vertex_and_makes_incompatible_projection_fail():
    payload = _star_payload((0.0, 85.0, 175.0, 265.0))
    pattern, result = _project(payload, pins={0}, tol=0.1)

    assert not result.converged
    assert result.iterations == 0
    assert result.max_res_after >= 10.0
    np.testing.assert_allclose(pattern.pos[0], [0.0, 0.0])


def test_cli_loud_failure_lists_worst_vertex(tmp_path):
    input_path = tmp_path / "input.json"
    output_path = tmp_path / "partial.json"
    input_path.write_text(json.dumps(_star_payload((0.0, 80.0, 170.0, 260.0))))

    completed = subprocess.run(
        [
            sys.executable,
            str(ROOT / "scripts" / "cp_flatfold_project.py"),
            str(input_path),
            str(output_path),
            "--pin",
            "v_c",
        ],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )

    assert completed.returncode == 1
    assert "projection did NOT reach" in completed.stderr
    assert "Worst-residual internal vertices" in completed.stderr
    assert "v_c" in completed.stderr
    partial = json.loads(output_path.read_text())
    assert partial["meta"]["flatfold_projection"]["converged"] is False


def test_cli_rejects_welded_payload_dev_projection(tmp_path):
    payload = _star_payload()
    payload["interaction_hints"] = {"welded_closed": True}
    input_path = tmp_path / "welded.json"
    output_path = tmp_path / "must_not_exist.json"
    input_path.write_text(json.dumps(payload))

    completed = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "cp_flatfold_project.py"),
         str(input_path), str(output_path)],
        cwd=ROOT, text=True, capture_output=True, check=False,
    )

    assert completed.returncode == 2
    assert "welded payloads are not valid Mode A inputs" in completed.stderr
    assert not output_path.exists()
