#!/usr/bin/env python3
"""Export Python bar-hinge fixtures for the browser solver parity test."""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from origami_design.export_fold import fold_dict  # noqa: E402
from origami_design.operators import make_miura_sheet  # noqa: E402
from scripts.bar_hinge_static import BarHingeModel, make_cylindrical_miura_fold  # noqa: E402

SCHEMA = "solver_parity_fixtures_v1"
DEFAULT_OUT = PROJECT_ROOT / "webdemo" / "data" / "solver_parity_fixtures.json"


def _edge_key(a: int, b: int) -> tuple[int, int]:
    return (a, b) if a < b else (b, a)


def _single_vertex_fold() -> dict[str, Any]:
    vertices = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [-1.0, 0.0, 0.0],
        [0.0, -1.0, 0.0],
    ]
    faces = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1]]
    edges: list[list[int]] = []
    assignments: list[str] = []
    angles: list[float] = []
    seen: set[tuple[int, int]] = set()

    def add_edge(a: int, b: int, assignment: str) -> None:
        key = _edge_key(a, b)
        if key in seen:
            return
        seen.add(key)
        edges.append([a, b])
        assignments.append(assignment)
        angles.append(0.0)

    for idx, outer in enumerate([1, 2, 3, 4]):
        add_edge(0, outer, "M" if idx % 2 == 0 else "V")
    for a, b in [(1, 2), (2, 3), (3, 4), (4, 1)]:
        add_edge(a, b, "B")
    return {
        "file_spec": 1.2,
        "file_creator": "scripts/export_solver_parity_fixtures.py",
        "file_title": "single degree-4 vertex parity fixture",
        "vertices_coords": vertices,
        "edges_vertices": edges,
        "edges_assignment": assignments,
        "edges_foldAngle": angles,
        "faces_vertices": faces,
        "x_origami_design_vertex_ids": ["center", "east", "north", "west", "south"],
    }


def _perimeter_indices(fold: dict[str, Any]) -> list[int]:
    coords = np.asarray(fold["vertices_coords"], dtype=float)
    xmin, ymin = np.min(coords[:, :2], axis=0)
    xmax, ymax = np.max(coords[:, :2], axis=0)
    return [
        idx
        for idx, (x, y, *_rest) in enumerate(coords)
        if math.isclose(x, xmin) or math.isclose(x, xmax) or math.isclose(y, ymin) or math.isclose(y, ymax)
    ]


def _serialize_model(model: BarHingeModel) -> dict[str, Any]:
    return {
        "node_count": model.node_count,
        "positions0": model.positions0.tolist(),
        "original_positions": model.original_positions.tolist(),
        "original_to_canonical": [int(v) for v in model.original_to_canonical.tolist()],
        "bars": [
            {
                "i": int(bar.i),
                "j": int(bar.j),
                "length0": float(bar.length0),
                "stiffness": float(bar.stiffness),
                "source": bar.source,
            }
            for bar in model.bars
        ],
        "hinges": [
            {
                "edge": [int(hinge.edge[0]), int(hinge.edge[1])],
                "face_a": [int(v) for v in hinge.face_a],
                "face_b": [int(v) for v in hinge.face_b],
                "rest_angle": float(hinge.rest_angle),
                "stiffness": float(hinge.stiffness),
                "kind": hinge.kind,
                "assignment": hinge.assignment,
                "source": hinge.source,
            }
            for hinge in model.hinges
        ],
        "triangles": [[int(v) for v in tri] for tri in model.triangles],
        "weld_pairs": [[int(a), int(b)] for a, b in model.weld_pairs],
        "preweld_gaps": [float(v) for v in model.preweld_gaps],
        "metadata": model.metadata,
    }


def _perturbed_initial(model: BarHingeModel, fixed_nodes: list[int], *, amplitude: float) -> np.ndarray:
    fixed = set(fixed_nodes)
    initial = model.positions0.copy()
    for node in range(model.node_count):
        if node in fixed:
            continue
        initial[node, 0] += amplitude * math.sin(0.37 * (node + 1))
        initial[node, 1] += amplitude * math.cos(0.41 * (node + 2))
        initial[node, 2] += amplitude * math.sin(0.53 * (node + 3))
    return initial


def _fixture(
    name: str,
    fold: dict[str, Any],
    *,
    fixed_original: list[int],
    axial_stiffness: float,
    crease_stiffness: float,
    facet_stiffness: float,
    weld_pairs: list[list[int]] | None = None,
    amplitude: float = 1.0e-5,
) -> dict[str, Any]:
    model = BarHingeModel.from_fold(
        fold,
        weld_pairs=weld_pairs,
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
    )
    model = model.copy_with_hinge_rest_from_positions(model.positions0)
    fixed_nodes = model.canonical_indices(fixed_original)
    initial = _perturbed_initial(model, fixed_nodes, amplitude=amplitude)
    result = model.solve(initial_positions=initial, fixed_nodes=fixed_nodes, maxiter=220, tolerance=1.0e-12)
    if not result.success:
        raise RuntimeError(f"{name} Python solve failed: {result.message}")
    rms_to_rest = float(np.sqrt(np.mean((result.positions - model.positions0) ** 2)))
    if rms_to_rest > 5.0e-7:
        raise RuntimeError(f"{name} solve did not return to rest closely enough: {rms_to_rest:.3e}")
    return {
        "name": name,
        "description": {
            "single_vertex": "single degree-4 vertex",
            "miura_3x3": "3x3 Miura sheet, flat rest",
            "welded_cylinder": "cylindrical Miura with seam weld canonical nodes",
        }.get(name, name),
        "fold": fold,
        "model": _serialize_model(model),
        "input": {
            "initial_positions": initial.tolist(),
            "fixed_nodes": fixed_nodes,
            "max_iterations": 220,
            "tolerance": 1.0e-9,
            "step_size": 0.2,
        },
        "expected": {
            "positions": result.positions.tolist(),
            "energy": float(result.energy),
            "components": result.components,
            "max_bar_strain": float(result.max_bar_strain),
            "rms_bar_strain": float(result.rms_bar_strain),
            "python_iterations": int(result.iterations),
            "rms_to_rest": rms_to_rest,
        },
    }


def build_payload() -> dict[str, Any]:
    single = _single_vertex_fold()
    miura = fold_dict(make_miura_sheet(rows=3, cols=3, a=1.0, b=1.2, angle_deg=60.0, design_id="web_parity_miura_3x3"))
    fold_cyl, weld_pairs, folded_original, _unfolded = make_cylindrical_miura_fold(rows=1, cols=4)
    bottom = [idx for idx, coord in enumerate(folded_original) if abs(float(coord[2])) < 1.0e-9]
    fixtures = [
        _fixture(
            "single_vertex",
            single,
            fixed_original=[1, 2, 3, 4],
            axial_stiffness=30.0,
            crease_stiffness=0.8,
            facet_stiffness=0.8,
        ),
        _fixture(
            "miura_3x3",
            miura,
            fixed_original=_perimeter_indices(miura),
            axial_stiffness=35.0,
            crease_stiffness=0.9,
            facet_stiffness=0.9,
        ),
        _fixture(
            "welded_cylinder",
            fold_cyl,
            fixed_original=bottom,
            axial_stiffness=40.0,
            crease_stiffness=1.0,
            facet_stiffness=2.0,
            weld_pairs=weld_pairs,
        ),
    ]
    return {
        "schema": SCHEMA,
        "generator": "scripts/export_solver_parity_fixtures.py",
        "fixtures": fixtures,
    }


def write_payload(path: Path, payload: dict[str, Any]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args(argv)
    payload = build_payload()
    out = write_payload(args.output, payload)
    print(
        json.dumps(
            {
                "output": str(out),
                "schema": payload["schema"],
                "fixtures": [
                    {
                        "name": fixture["name"],
                        "nodes": fixture["model"]["node_count"],
                        "bars": len(fixture["model"]["bars"]),
                        "hinges": len(fixture["model"]["hinges"]),
                        "energy": fixture["expected"]["energy"],
                        "rms_to_rest": fixture["expected"]["rms_to_rest"],
                    }
                    for fixture in payload["fixtures"]
                ],
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
