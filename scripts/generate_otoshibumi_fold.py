#!/usr/bin/env python3
"""Generate the photographed Otoshibumi zigzag crease pattern for the playground.

The central red/blue zigzag creases target a complete 180 degree fold.  The two
long side creases target only 90 degrees, matching the physical sample.  Red is
mountain (negative FOLD angle) and blue is valley (positive FOLD angle).

The output directory receives three user-facing files:

* ``otoshibumi.fold``: portable FOLD source, directly importable by the dev app.
* ``otoshibumi.playground.json``: pre-converted offline app import.
* ``otoshibumi_cp.svg``: manufacturing crease preview (simulation facets hidden).
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Sequence

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.fold_to_playground import fold_to_playground  # noqa: E402
from scripts.fold_to_svg import fold_to_svg  # noqa: E402
from scripts.generate_miura_patch import validate_fold  # noqa: E402


def _edge_key(a: int, b: int) -> tuple[int, int]:
    return (a, b) if a < b else (b, a)


def _segment_crosses(
    p0: Sequence[float], p1: Sequence[float], q0: Sequence[float], q1: Sequence[float]
) -> bool:
    """Return True only for a proper 2D crossing (shared endpoints are handled outside)."""

    def orient(a: Sequence[float], b: Sequence[float], c: Sequence[float]) -> float:
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    a = orient(p0, p1, q0)
    b = orient(p0, p1, q1)
    c = orient(q0, q1, p0)
    d = orient(q0, q1, p1)
    eps = 1.0e-9
    return ((a > eps and b < -eps) or (a < -eps and b > eps)) and (
        (c > eps and d < -eps) or (c < -eps and d > eps)
    )


def _refine_for_paper_bending(fold: dict[str, Any]) -> dict[str, Any]:
    """Midpoint-refine every panel so the app can represent real paper bending.

    The photographed 180/90 target is deliberately not a flat rigid-fold state: the
    paper facets visibly curve to reconcile the zigzag with the two long side folds.
    A one-triangle-per-panel model cannot express that and stretches bars instead.
    This refinement keeps all visible M/V geometry unchanged while adding only F
    (non-manufacturing) hinges inside panels.
    """
    coords = [list(row) for row in fold["vertices_coords"]]
    vertex_ids = list(fold["x_origami_design_vertex_ids"])
    old_edge_ids = list(fold["x_origami_design_edge_ids"])
    edge_props = {
        _edge_key(int(a), int(b)): {
            "assignment": str(assignment),
            "angle": float(angle),
            "id": str(edge_id),
        }
        for (a, b), assignment, angle, edge_id in zip(
            fold["edges_vertices"],
            fold["edges_assignment"],
            fold["edges_foldAngle"],
            old_edge_ids,
        )
    }

    base_triangles: list[tuple[list[int], str]] = []
    for face, face_id in zip(fold["faces_vertices"], fold["x_origami_design_face_ids"]):
        if len(face) == 3:
            base_triangles.append(([int(v) for v in face], str(face_id)))
        elif len(face) == 4:
            a, b, c, d = (int(v) for v in face)
            base_triangles.append(([a, b, c], f"{face_id}:tri-0"))
            base_triangles.append(([a, c, d], f"{face_id}:tri-1"))
        else:
            raise ValueError(f"paper-bending refinement supports triangles/quads, got {len(face)}")

    base_edge_keys = sorted(
        {
            _edge_key(face[i], face[(i + 1) % 3])
            for face, _ in base_triangles
            for i in range(3)
        }
    )
    midpoint: dict[tuple[int, int], int] = {}
    for a, b in base_edge_keys:
        midpoint[(a, b)] = len(coords)
        coords.append([round((coords[a][0] + coords[b][0]) / 2.0, 9), round((coords[a][1] + coords[b][1]) / 2.0, 9)])
        parent_id = edge_props.get((a, b), {}).get("id", f"virtual-{a}-{b}")
        vertex_ids.append(f"mid:{parent_id}")

    groups = fold["x_origami_design_semantics"]["crease_groups"]
    old_group_for_id = {
        edge_id: group_name
        for group_name, row in groups.items()
        for edge_id in row["edge_ids"]
    }
    new_groups: dict[str, list[str]] = {name: [] for name in groups}
    edges: list[list[int]] = []
    assignments: list[str] = []
    angles: list[float] = []
    edge_ids: list[str] = []
    parent_ids: list[str | None] = []

    def add_edge(a: int, b: int, assignment: str, angle: float, edge_id: str, parent_id: str | None) -> None:
        edges.append([a, b])
        assignments.append(assignment)
        angles.append(float(angle))
        edge_ids.append(edge_id)
        parent_ids.append(parent_id)
        if parent_id in old_group_for_id:
            new_groups[old_group_for_id[parent_id]].append(edge_id)

    # Split every base edge at its midpoint. Original M/V/B/F semantics survive;
    # triangulation-only edges become F simulation hinges.
    for a, b in base_edge_keys:
        mid = midpoint[(a, b)]
        prop = edge_props.get((a, b))
        assignment = prop["assignment"] if prop else "F"
        angle = prop["angle"] if prop else 0.0
        parent_id = prop["id"] if prop else None
        stem = parent_id or f"facet-base-{a}-{b}"
        add_edge(a, mid, assignment, angle, f"{stem}:0", parent_id)
        add_edge(mid, b, assignment, angle, f"{stem}:1", parent_id)

    faces: list[list[int]] = []
    face_ids: list[str] = []
    for tri_index, (face, base_face_id) in enumerate(base_triangles):
        a, b, c = face
        mab = midpoint[_edge_key(a, b)]
        mbc = midpoint[_edge_key(b, c)]
        mca = midpoint[_edge_key(c, a)]
        for u, v, suffix in (
            (mab, mbc, "ab-bc"),
            (mbc, mca, "bc-ca"),
            (mca, mab, "ca-ab"),
        ):
            add_edge(u, v, "F", 0.0, f"facet-inner-{tri_index}:{suffix}", None)
        refined = (
            [a, mab, mca],
            [mab, b, mbc],
            [mca, mbc, c],
            [mab, mbc, mca],
        )
        for child_index, child in enumerate(refined):
            faces.append(child)
            face_ids.append(f"{base_face_id}:refined-{child_index}")

    out = json.loads(json.dumps(fold))
    out["vertices_coords"] = coords
    out["edges_vertices"] = edges
    out["edges_assignment"] = assignments
    out["edges_foldAngle"] = angles
    out["faces_vertices"] = faces
    out["x_origami_design_vertex_ids"] = vertex_ids
    out["x_origami_design_edge_ids"] = edge_ids
    out["x_origami_design_edge_parent_ids"] = parent_ids
    out["x_origami_design_face_ids"] = face_ids
    for name, edge_group in new_groups.items():
        out["x_origami_design_semantics"]["crease_groups"][name]["edge_ids"] = edge_group
    out["x_origami_design_semantics"]["facet_edge_ids"] = [
        edge_id for edge_id, assignment in zip(edge_ids, assignments) if assignment == "F"
    ]
    out["x_origami_design_semantics"]["simulation_mesh"] = {
        "kind": "midpoint_refined_triangles",
        "levels": 1,
        "manufacturing_geometry_changed": False,
        "reason": "allow non-rigid paper-facet bending required by the 180deg/90deg target",
        "base_vertices": len(fold["vertices_coords"]),
        "base_edges": len(fold["edges_vertices"]),
        "base_faces": len(fold["faces_vertices"]),
    }
    return out


def _manufacturing_preview(fold: dict[str, Any]) -> dict[str, Any]:
    """Return an SVG-ready view with F simulation edges removed."""
    keep = [index for index, assignment in enumerate(fold["edges_assignment"]) if assignment != "F"]
    out = dict(fold)
    for key in ("edges_vertices", "edges_assignment", "edges_foldAngle", "x_origami_design_edge_ids"):
        out[key] = [fold[key][index] for index in keep]
    return out


def build_otoshibumi_fold(
    *,
    courses: int = 9,
    paper_width_mm: float = 120.0,
    paper_height_mm: float = 180.0,
    left_crease_x_mm: float = 35.0,
    right_crease_x_mm: float = 85.0,
    refine_for_paper_bending: bool = False,
) -> dict[str, Any]:
    """Build a manifold FOLD sheet with a staggered triangular center strip."""
    if courses < 2:
        raise ValueError("courses must be at least 2")
    if not (0.0 < left_crease_x_mm < right_crease_x_mm < paper_width_mm):
        raise ValueError("crease x positions must satisfy 0 < left < right < paper width")
    if paper_height_mm <= 0.0:
        raise ValueError("paper height must be positive")

    dy = paper_height_mm / courses
    left_y = [0.0] + [(i + 0.5) * dy for i in range(courses)] + [paper_height_mm]
    right_y = [i * dy for i in range(courses + 1)]

    vertices: list[list[float]] = []
    vertex_ids: list[str] = []

    def vertex(x: float, y: float, vertex_id: str) -> int:
        index = len(vertices)
        vertices.append([round(float(x), 9), round(float(y), 9)])
        vertex_ids.append(vertex_id)
        return index

    outer_left = [vertex(0.0, y, f"outer-left-{i}") for i, y in enumerate(left_y)]
    crease_left = [vertex(left_crease_x_mm, y, f"crease-left-{i}") for i, y in enumerate(left_y)]
    crease_right = [vertex(right_crease_x_mm, y, f"crease-right-{i}") for i, y in enumerate(right_y)]
    outer_right = [vertex(paper_width_mm, y, f"outer-right-{i}") for i, y in enumerate(right_y)]

    edges: list[list[int]] = []
    assignments: list[str] = []
    angles: list[float] = []
    edge_ids: list[str] = []
    groups: dict[str, list[str]] = defaultdict(list)

    def edge(a: int, b: int, assignment: str, angle: float, edge_id: str, group: str) -> None:
        if a == b:
            raise ValueError(f"degenerate edge {edge_id}")
        edges.append([a, b])
        assignments.append(assignment)
        angles.append(float(angle))
        edge_ids.append(edge_id)
        groups[group].append(edge_id)

    # Outer sheet boundary.
    for i in range(len(outer_left) - 1):
        edge(outer_left[i], outer_left[i + 1], "B", 0.0, f"boundary-left-{i}", "boundary")
    for i in range(len(outer_right) - 1):
        edge(outer_right[i], outer_right[i + 1], "B", 0.0, f"boundary-right-{i}", "boundary")
    for suffix, li, ri, oi_l, oi_r in (
        ("bottom", 0, 0, 0, 0),
        ("top", len(crease_left) - 1, len(crease_right) - 1, len(outer_left) - 1, len(outer_right) - 1),
    ):
        edge(outer_left[oi_l], crease_left[li], "B", 0.0, f"boundary-{suffix}-left", "boundary")
        edge(crease_left[li], crease_right[ri], "B", 0.0, f"boundary-{suffix}-center", "boundary")
        edge(crease_right[ri], outer_right[oi_r], "B", 0.0, f"boundary-{suffix}-right", "boundary")

    # The photographed long red/blue folds: only 90 degrees.
    for i in range(len(crease_left) - 1):
        edge(crease_left[i], crease_left[i + 1], "M", -90.0, f"long-left-mountain-{i}", "long_left_90")
    for i in range(len(crease_right) - 1):
        edge(crease_right[i], crease_right[i + 1], "V", 90.0, f"long-right-valley-{i}", "long_right_90")

    # Each staggered left vertex connects to the right station below (red M)
    # and above (blue V), forming the continuous central zigzag.  These target 180 degrees.
    for i in range(courses):
        mid_left = crease_left[i + 1]
        edge(mid_left, crease_right[i], "M", -180.0, f"zigzag-mountain-{i}", "central_zigzag_180")
        edge(mid_left, crease_right[i + 1], "V", 180.0, f"zigzag-valley-{i}", "central_zigzag_180")

    # Non-manufacturing panel subdivisions keep the two outer flaps rigid in the solver.
    for i in range(1, len(crease_left) - 1):
        edge(outer_left[i], crease_left[i], "F", 0.0, f"facet-left-{i}", "facet")
    for i in range(1, len(crease_right) - 1):
        edge(crease_right[i], outer_right[i], "F", 0.0, f"facet-right-{i}", "facet")

    faces: list[list[int]] = []
    face_ids: list[str] = []

    def face(indices: Sequence[int], face_id: str) -> None:
        faces.append([int(index) for index in indices])
        face_ids.append(face_id)

    for i in range(len(crease_left) - 1):
        face([outer_left[i], crease_left[i], crease_left[i + 1], outer_left[i + 1]], f"panel-left-{i}")
    for i in range(courses):
        face([crease_left[i], crease_right[i], crease_left[i + 1]], f"center-lower-{i}")
        face([crease_left[i + 1], crease_right[i], crease_right[i + 1]], f"center-upper-{i}")
    face(
        [crease_left[courses], crease_right[courses], crease_left[courses + 1]],
        "center-top-cap",
    )
    for i in range(len(crease_right) - 1):
        face([crease_right[i], outer_right[i], outer_right[i + 1], crease_right[i + 1]], f"panel-right-{i}")

    fold = {
        "file_spec": 1.1,
        "file_creator": "origami-design/scripts/generate_otoshibumi_fold.py",
        "file_author": "Shuto Ito + Codex",
        "file_title": "Otoshibumi zigzag — center 180deg, side edges 90deg",
        "file_description": (
            "Crease pattern reconstructed from the 2026-07-14 physical Otoshibumi sample. "
            "Red/M central zigzag=-180deg, blue/V central zigzag=+180deg; "
            "left long red/M=-90deg, right long blue/V=+90deg."
        ),
        "file_classes": ["singleModel"],
        "frame_classes": ["creasePattern"],
        "frame_attributes": ["2D"],
        "vertices_coords": vertices,
        "edges_vertices": edges,
        "edges_assignment": assignments,
        "edges_foldAngle": angles,
        "faces_vertices": faces,
        "x_origami_design_vertex_ids": vertex_ids,
        "x_origami_design_edge_ids": edge_ids,
        "x_origami_design_face_ids": face_ids,
        "x_origami_design_semantics": {
            "flat_foldable": False,
            "note": "The 180deg zigzag and 90deg side targets form a non-flat 3D final state.",
            "crease_groups": {
                "central_zigzag_180": {"edge_ids": groups["central_zigzag_180"], "target_abs_angle_deg": 180.0},
                "long_left_90": {"edge_ids": groups["long_left_90"], "assignment": "M", "target_angle_deg": -90.0},
                "long_right_90": {"edge_ids": groups["long_right_90"], "assignment": "V", "target_angle_deg": 90.0},
            },
            "facet_edge_ids": groups["facet"],
        },
        "x_origami_design_playground": {
            "default_progress": 0.0,
            "units": {
                "length": "mm",
                "model_hinge_rest_angle": "radians",
                "edges_target_fold_angle": "degrees",
            },
            "stiffness": {
                "axial": 60.0,
                "crease": 0.8,
                "facet": 8.0,
                "fold_angle_scale": 1.0,
                "hinge_rest": "fold_angle",
            },
            "provenance": {
                "source": "user-supplied physical sample photo",
                "date": "2026-07-14",
                "target_contract": "central zigzag 180deg; long left/right edges 90deg",
            },
        },
        # The structural validator treats Kawasaki/Maekawa as advisory for this non-flat target.
        "metadata": {"flatFoldable": False, "name": "otoshibumi_zigzag"},
    }
    return _refine_for_paper_bending(fold) if refine_for_paper_bending else fold


def validate_otoshibumi_fold(fold: dict[str, Any], *, courses: int) -> dict[str, Any]:
    """Validate topology plus the angle/group contract that defines this artifact."""
    integrity = validate_fold(fold)
    if integrity["status"] != "pass":
        raise ValueError(f"FOLD integrity failed: {integrity['checks']}")

    coords = fold["vertices_coords"]
    edges = fold["edges_vertices"]
    assignments = fold["edges_assignment"]
    angles = fold["edges_foldAngle"]
    ids = fold["x_origami_design_edge_ids"]
    if not (len(edges) == len(assignments) == len(angles) == len(ids)):
        raise ValueError("edge arrays have different lengths")

    duplicate_coords = [coord for coord, count in Counter(tuple(row) for row in coords).items() if count > 1]
    if duplicate_coords:
        raise ValueError(f"duplicate vertex coordinates: {duplicate_coords}")

    crossings: list[tuple[int, int]] = []
    for i, (a, b) in enumerate(edges):
        for j in range(i + 1, len(edges)):
            c, d = edges[j]
            if len({a, b, c, d}) < 4:
                continue
            if _segment_crosses(coords[a], coords[b], coords[c], coords[d]):
                crossings.append((i, j))
    if crossings:
        raise ValueError(f"crease/boundary self-intersections: {crossings}")

    by_id = {edge_id: (assignment, angle) for edge_id, assignment, angle in zip(ids, assignments, angles)}
    semantics = fold["x_origami_design_semantics"]["crease_groups"]
    center_ids = semantics["central_zigzag_180"]["edge_ids"]
    refinement_factor = 2 if "simulation_mesh" in fold["x_origami_design_semantics"] else 1
    expected_center_edges = 2 * courses * refinement_factor
    if len(center_ids) != expected_center_edges:
        raise ValueError(f"expected {expected_center_edges} central zigzag segments, got {len(center_ids)}")
    for edge_id in center_ids:
        assignment, angle = by_id[edge_id]
        expected = -180.0 if assignment == "M" else 180.0
        if assignment not in {"M", "V"} or not math.isclose(angle, expected, abs_tol=1.0e-12):
            raise ValueError(f"wrong central zigzag target: {edge_id} {assignment=} {angle=}")
    for group, assignment, angle in (("long_left_90", "M", -90.0), ("long_right_90", "V", 90.0)):
        for edge_id in semantics[group]["edge_ids"]:
            if by_id[edge_id] != (assignment, angle):
                raise ValueError(f"wrong long-edge target: {edge_id} {by_id[edge_id]}")

    # Interior vertices on both long folds must retain the photographed 3:1 M/V split.
    incident: dict[int, list[str]] = defaultdict(list)
    boundary_vertices: set[int] = set()
    for (a, b), assignment in zip(edges, assignments):
        if assignment in {"M", "V"}:
            incident[a].append(assignment)
            incident[b].append(assignment)
        if assignment == "B":
            boundary_vertices.update((a, b))
    maekawa_rows = []
    for vertex_index, mv in sorted(incident.items()):
        if vertex_index in boundary_vertices or len(mv) != 4:
            continue
        m_count = mv.count("M")
        v_count = mv.count("V")
        delta = abs(m_count - v_count)
        maekawa_rows.append({"vertex": vertex_index, "M": m_count, "V": v_count, "abs_delta": delta})
        if delta != 2:
            raise ValueError(f"Maekawa violation at vertex {vertex_index}: M={m_count}, V={v_count}")

    return {
        "status": "pass",
        "integrity": integrity,
        "assignment_counts": dict(sorted(Counter(assignments).items())),
        "angle_counts": {str(key): value for key, value in sorted(Counter(angles).items())},
        "proper_crossing_count": len(crossings),
        "maekawa_internal_vertices": maekawa_rows,
        "maekawa_internal_pass_count": len(maekawa_rows),
    }


def write_outputs(output_dir: Path, *, courses: int = 9) -> dict[str, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    fold = build_otoshibumi_fold(courses=courses)
    validation = validate_otoshibumi_fold(fold, courses=courses)

    fold_path = output_dir / "otoshibumi.fold"
    playground_path = output_dir / "otoshibumi.playground.json"
    svg_path = output_dir / "otoshibumi_cp.svg"
    report_path = output_dir / "validation.json"
    fold_path.write_text(json.dumps(fold, indent=2, ensure_ascii=False) + "\n")

    payload = fold_to_playground(
        fold,
        name="otoshibumi_zigzag",
        description="Otoshibumi: central zigzag folds 180deg; long side folds stop at 90deg",
        source_path=str(fold_path),
    )
    playground_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
    svg_path.write_text(fold_to_svg(_manufacturing_preview(fold)))
    report_path.write_text(
        json.dumps(
            {
                "schema": "otoshibumi_validation_v1",
                "status": "pass",
                "source": str(fold_path),
                "playground": str(playground_path),
                "preview": str(svg_path),
                "fold_validation": validation,
                "playground_counts": {
                    "nodes": payload["model"]["node_count"],
                    "bars": len(payload["model"]["bars"]),
                    "hinges": len(payload["model"]["hinges"]),
                    "triangles": len(payload["model"]["triangles"]),
                },
            },
            indent=2,
            ensure_ascii=False,
        )
        + "\n"
    )
    return {"fold": fold_path, "playground": playground_path, "svg": svg_path, "report": report_path}


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--courses", type=int, default=9)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    outputs = write_outputs(args.output_dir, courses=args.courses)
    for label, path in outputs.items():
        print(f"{label}: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
