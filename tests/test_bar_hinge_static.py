from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from scripts.bar_hinge_static import (
    BarHingeModel,
    make_cylindrical_miura_fold,
    make_rectangular_plate_fold,
)


def _baseline_miura_fold() -> dict:
    return json.loads((PROJECT_ROOT / "tests/fixtures/miura_baseline_pattern.fold").read_text())


def _herringbone_positions(fold: dict, amplitude: float = 3.0) -> np.ndarray:
    coords = []
    vertex_ids = fold.get("x_origami_design_vertex_ids", [])
    for idx, coord in enumerate(fold["vertices_coords"]):
        x, y = float(coord[0]), float(coord[1])
        if idx < len(vertex_ids):
            parts = vertex_ids[idx].split("_")
            row = int(parts[1][1:])
            col = int(parts[2][1:])
        else:
            row = int(round(y))
            col = int(round(x))
        z = amplitude * (1.0 if (row + col) % 2 == 0 else -1.0)
        coords.append([x, y, z])
    return np.asarray(coords, dtype=float)


def _perimeter_indices(fold: dict) -> list[int]:
    coords = np.asarray(fold["vertices_coords"], dtype=float)
    xmin, ymin = np.min(coords[:, :2], axis=0)
    xmax, ymax = np.max(coords[:, :2], axis=0)
    return [
        idx
        for idx, (x, y, *_rest) in enumerate(coords)
        if math.isclose(x, xmin) or math.isclose(x, xmax) or math.isclose(y, ymin) or math.isclose(y, ymax)
    ]


def test_open_miura_herringbone_static_positive_control_matches_baseline_topology():
    fold = _baseline_miura_fold()
    target = _herringbone_positions(fold)
    fold["vertices_coords"] = target.tolist()
    model = BarHingeModel.from_fold(fold, axial_stiffness=50.0, crease_stiffness=1.2, facet_stiffness=1.2)
    model = model.copy_with_hinge_rest_from_positions(model.positions0)

    fixed = _perimeter_indices(fold)
    initial = model.positions0.copy()
    for idx in range(model.node_count):
        if idx not in set(fixed):
            initial[idx, 2] += 0.05 * math.sin(idx)
    result = model.solve(initial_positions=initial, fixed_nodes=fixed, maxiter=120)

    assert result.success
    assert result.max_bar_strain < 5.0e-5
    assert float(np.sqrt(np.mean((result.positions - model.positions0) ** 2))) < 8.0e-4

    vertex_ids = fold["x_origami_design_vertex_ids"]
    index = {vertex_id: idx for idx, vertex_id in enumerate(vertex_ids)}
    center = result.positions[index["v_r2_c3"], 2]
    right = result.positions[index["v_r2_c4"], 2]
    down = result.positions[index["v_r3_c3"], 2]
    assert center * right < 0.0
    assert center * down < 0.0


def test_flat_plate_bending_load_displacement_has_correct_sign_and_positive_stiffness():
    fold = make_rectangular_plate_fold(nx=3, ny=1, dx=1.0, dy=0.7)
    model = BarHingeModel.from_fold(fold, axial_stiffness=80.0, crease_stiffness=1.0, facet_stiffness=2.5)
    fixed = [0, 4]
    loaded = [3, 7]

    neg = model.load_displacement_curve(
        fixed_nodes=fixed,
        load_nodes=loaded,
        load_axis=[0.0, 0.0, 1.0],
        loads=[-0.02],
        maxiter=80,
    )[0]
    zero = model.load_displacement_curve(
        fixed_nodes=fixed,
        load_nodes=loaded,
        load_axis=[0.0, 0.0, 1.0],
        loads=[0.0],
        maxiter=80,
    )[0]
    pos = model.load_displacement_curve(
        fixed_nodes=fixed,
        load_nodes=loaded,
        load_axis=[0.0, 0.0, 1.0],
        loads=[0.02],
        maxiter=80,
    )[0]

    assert neg["displacement"] < 0.0
    assert abs(zero["displacement"]) < 1.0e-7
    assert pos["displacement"] > 0.0
    stiffness = pos["load"] / pos["displacement"]
    assert stiffness > 0.0


def test_seam_node_identification_closes_cylinder_and_increases_linear_stiffness():
    fold, weld_pairs, folded_original, _unfolded = make_cylindrical_miura_fold(rows=2, cols=6)
    welded = BarHingeModel.from_fold(fold, weld_pairs=weld_pairs, axial_stiffness=40.0, crease_stiffness=1.0, facet_stiffness=2.0)
    welded = welded.copy_with_hinge_rest_from_positions(welded.positions0)
    open_model = BarHingeModel.from_fold(
        {**fold, "x_origami_design_weld_pairs": []},
        weld_pairs=[],
        axial_stiffness=40.0,
        crease_stiffness=1.0,
        facet_stiffness=2.0,
    ).copy_with_hinge_rest_from_positions(folded_original)

    assert welded.node_count == welded.original_node_count - len(weld_pairs)
    assert welded.integrity()["max_preweld_gap"] < 1.0e-12
    assert welded.integrity(welded.positions0)["max_bar_strain"] < 1.0e-12

    first_pair = weld_pairs[0]
    forces = welded.canonical_forces({first_pair[0]: [1.0, 0.0, 0.0], first_pair[1]: [2.0, 0.0, 0.0]})
    assert np.allclose(forces[welded.original_to_canonical[first_pair[0]]], [3.0, 0.0, 0.0])

    zmax = float(np.max(folded_original[:, 2]))
    bottom = [idx for idx, coord in enumerate(folded_original) if abs(coord[2]) < 1.0e-9]
    top = [idx for idx, coord in enumerate(folded_original) if abs(coord[2] - zmax) < 1.0e-9]
    welded_response = welded.linear_response(fixed_nodes=bottom, load_nodes=top, load_axis=[0.0, 0.0, 1.0])
    open_response = open_model.linear_response(fixed_nodes=bottom, load_nodes=top, load_axis=[0.0, 0.0, 1.0])

    assert welded_response.stiffness > open_response.stiffness
