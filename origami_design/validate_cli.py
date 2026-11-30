from __future__ import annotations

import argparse
import json
import math
import sys
import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np

from origami_design.authoring import canonical_design_hash, design_from_dict
from origami_design.diagnostics import (
    _internal_vertices,
    _layer_overlap,
    _mesh_quality,
    _sector_angles,
    _self_intersection,
    topology_integrity,
)
from origami_design.model import Design


PROJECT_ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "origami_design_validate_v1"
PLAYGROUND_SCHEMA = "origami_design_playground_v1"


def validate_design_file(design_path: Path, out_dir: Path) -> dict[str, Any]:
    payload = json.loads(design_path.read_text())
    if payload.get("schema") == PLAYGROUND_SCHEMA:
        return validate_playground_payload(payload, out_dir=out_dir, payload_path=design_path)
    design = design_from_dict(payload)
    return validate_design(design, out_dir=out_dir, design_path=design_path)


def validate_design(design: Design, *, out_dir: Path, design_path: Path | None = None) -> dict[str, Any]:
    started = time.perf_counter()
    out_dir.mkdir(parents=True, exist_ok=True)

    topology = topology_integrity(design)
    mesh = _mesh_quality(design)
    self_intersection = _self_intersection(design, topology)
    layer_overlap = _layer_overlap(design)
    vertex_table = flatfold_vertex_table(design)
    kawasaki = _aggregate_vertex_status(vertex_table, "kawasaki_status", "kawasaki_error_deg")
    maekawa = _aggregate_vertex_status(vertex_table, "maekawa_status", "maekawa_abs_delta_error")
    face_coverage = _face_coverage(design)
    compile_contract = _compile_contract(design, out_dir=out_dir)

    checks: dict[str, Any] = {
        "topology_integrity": topology,
        "mesh_quality": mesh,
        "self_intersection": self_intersection,
        "layer_overlap": layer_overlap,
        "face_coverage": face_coverage,
        "kawasaki": kawasaki,
        "maekawa": maekawa,
        "compile_contract": compile_contract,
    }
    violation_vertices = [
        row["vertex"]
        for row in vertex_table
        if row["kawasaki_status"] != "pass" or row["maekawa_status"] != "pass"
    ]
    cp_png = out_dir / "cp.png"
    violations_png = out_dir / "violations.png"
    _render_cp_png(design, cp_png)
    _render_cp_png(design, violations_png, violation_vertices=violation_vertices)

    status = "pass" if _checks_pass(checks) else "fail"
    report = {
        "schema": SCHEMA,
        "status": status,
        "design_id": design.design_id,
        "design_hash": canonical_design_hash(design),
        "design_path": None if design_path is None else str(design_path),
        "counts": {"vertices": len(design.vertices), "edges": len(design.edges), "faces": len(design.faces)},
        "checks": checks,
        "per_vertex": vertex_table,
        "outputs": {
            "cp_png": str(cp_png),
            "violations_png": str(violations_png),
            "report_json": str(out_dir / "report.json"),
            "summary_md": str(out_dir / "summary.md"),
            "playground_payload_json": str(out_dir / "playground_payload.json")
            if (out_dir / "playground_payload.json").exists()
            else None,
        },
        "timings": {"total_s": time.perf_counter() - started},
    }
    _write_json(out_dir / "report.json", report)
    _write_summary(out_dir / "summary.md", report)
    return report


def validate_playground_payload(
    payload: dict[str, Any], *, out_dir: Path, payload_path: Path | None = None
) -> dict[str, Any]:
    started = time.perf_counter()
    out_dir.mkdir(parents=True, exist_ok=True)

    self_intersection = _playground_self_intersection(payload)
    render_png: Path | None = None
    if self_intersection["pair_count"] > 0:
        render_png = out_dir / "self_intersection.png"
        _render_playground_self_intersection_png(payload, self_intersection, render_png)

    report = {
        "schema": SCHEMA,
        "status": "pass",
        "asset_name": payload.get("name"),
        "payload_schema": payload.get("schema"),
        "payload_path": None if payload_path is None else str(payload_path),
        "counts": {
            "vertices": int(payload.get("model", {}).get("node_count", 0)),
            "faces": len(payload.get("model", {}).get("triangles", [])),
        },
        "checks": {"self_intersection": self_intersection},
        "outputs": {
            "report_json": str(out_dir / "report.json"),
            "summary_md": str(out_dir / "summary.md"),
            "self_intersection_png": None if render_png is None else str(render_png),
        },
        "timings": {"total_s": time.perf_counter() - started},
    }
    _write_json(out_dir / "report.json", report)
    _write_playground_summary(out_dir / "summary.md", report)
    return report


def _playground_self_intersection(payload: dict[str, Any]) -> dict[str, Any]:
    model = payload.get("model", {})
    positions0 = np.asarray(model.get("positions0", []), dtype=float)
    triangles = _triangles_from_payload(payload)
    states = _playground_embedding_states(payload)
    equivalent_vertices = _equivalent_vertex_pairs_from_payload(payload)
    state_reports: list[dict[str, Any]] = []
    pair_count = 0
    for state in states:
        pairs = _triangle_self_intersections(state["positions"], triangles, equivalent_vertices=equivalent_vertices)
        pair_count += len(pairs)
        state_reports.append(
            {
                "state": state["name"],
                "source": state["source"],
                "pair_count": len(pairs),
                "pairs": pairs,
            }
        )

    return {
        "status": "pass" if pair_count == 0 else "warning",
        "severity": "warning",
        "pair_count": pair_count,
        "states_checked": len(states),
        "states": state_reports,
        "method": (
            "3D triangle-triangle intersection over payload model.triangles and every full "
            "(node_count, 3) embedding state; edge-adjacent pairs are skipped, and "
            "vertex-only pairs ignore shared/weld-equivalent vertex contact while still testing face penetration"
        ),
        "notes": []
        if positions0.shape[0] == len(model.get("positions0", []))
        else ["model.positions0 could not be parsed as a dense 3D state"],
    }


def _triangles_from_payload(payload: dict[str, Any]) -> list[tuple[int, int, int]]:
    triangles: list[tuple[int, int, int]] = []
    for tri in payload.get("model", {}).get("triangles", []):
        if isinstance(tri, Sequence) and len(tri) == 3:
            triangles.append((int(tri[0]), int(tri[1]), int(tri[2])))
    return triangles


def _equivalent_vertex_pairs_from_payload(payload: dict[str, Any]) -> list[tuple[int, int]]:
    pairs: list[tuple[int, int]] = []
    model = payload.get("model", {})
    for pair in model.get("weld_pairs", []) or []:
        if isinstance(pair, Sequence) and len(pair) == 2:
            pairs.append((int(pair[0]), int(pair[1])))

    node_by_id: dict[str, int] = {}
    for node in payload.get("nodes", []) or []:
        if isinstance(node, dict) and "id" in node and "canonical_index" in node:
            node_by_id[str(node["id"])] = int(node["canonical_index"])

    for record in payload.get("weld_records", []) or []:
        if not isinstance(record, dict):
            continue
        for pair in record.get("expected_weld_pairs", []) or []:
            if isinstance(pair, Sequence) and len(pair) == 2:
                pairs.append((int(pair[0]), int(pair[1])))
        for pair in record.get("vertex_pairs", []) or []:
            if (
                isinstance(pair, Sequence)
                and len(pair) == 2
                and str(pair[0]) in node_by_id
                and str(pair[1]) in node_by_id
            ):
                pairs.append((node_by_id[str(pair[0])], node_by_id[str(pair[1])]))
    return pairs


def _playground_embedding_states(payload: dict[str, Any]) -> list[dict[str, Any]]:
    model = payload.get("model", {})
    node_count = int(model.get("node_count", 0))
    states: list[dict[str, Any]] = []
    seen: set[str] = set()

    def maybe_add(name: str, source: Any) -> None:
        if name in seen:
            return
        if "triangles" in name.lower():
            return
        try:
            arr = np.asarray(source, dtype=float)
        except (TypeError, ValueError):
            return
        if arr.shape != (node_count, 3):
            return
        if not np.all(np.isfinite(arr)):
            return
        states.append({"name": name, "source": name, "positions": arr})
        seen.add(name)

    maybe_add("model.positions0", model.get("positions0"))
    maybe_add("model.original_positions", model.get("original_positions"))
    maybe_add("x_folded_embedding", payload.get("x_folded_embedding"))
    maybe_add("x_flat_development", payload.get("x_flat_development"))

    def recurse(value: Any, path: str) -> None:
        path_l = path.lower()
        if ("positions" in path_l or "embedding" in path_l or path_l.endswith("development")) and not path_l.endswith(
            ".triangles"
        ):
            maybe_add(path, value)
        if isinstance(value, dict):
            for key, child in value.items():
                child_path = f"{path}.{key}" if path else str(key)
                recurse(child, child_path)
        elif isinstance(value, list):
            for index, child in enumerate(value[:16]):
                child_path = f"{path}[{index}]" if path else f"[{index}]"
                recurse(child, child_path)

    recurse(payload, "")
    _add_m1_branch_well_states(payload, states, seen, node_count)
    return states


def _add_m1_branch_well_states(
    payload: dict[str, Any], states: list[dict[str, Any]], seen: set[str], node_count: int
) -> None:
    if payload.get("name") != "m1_bistable" or node_count != 5:
        return
    wells = payload.get("provenance", {}).get("bistability", {}).get("branch_wells_rho_deg", {})
    if not isinstance(wells, dict):
        return
    try:
        from scripts.export_playground_json import m1_one_ring_positions_from_rho
    except Exception:
        return
    for label, rho_deg in wells.items():
        name = f"provenance.bistability.branch_wells_rho_deg.{label}.derived_positions"
        if name in seen:
            continue
        try:
            positions = np.asarray(m1_one_ring_positions_from_rho(np.deg2rad(rho_deg)), dtype=float)
        except Exception:
            continue
        if positions.shape == (node_count, 3) and np.all(np.isfinite(positions)):
            states.append({"name": name, "source": name, "positions": positions})
            seen.add(name)


def _triangle_self_intersections(
    positions: np.ndarray,
    triangles: Sequence[tuple[int, int, int]],
    *,
    equivalent_vertices: Sequence[tuple[int, int]] = (),
    eps: float = 1.0e-8,
) -> list[dict[str, Any]]:
    if len(triangles) < 2:
        return []
    tri_arr = np.asarray(triangles, dtype=int)
    tri_points = positions[tri_arr]
    mins = np.min(tri_points, axis=1)
    maxs = np.max(tri_points, axis=1)
    parent = _vertex_equivalence_classes(positions.shape[0], equivalent_vertices)
    tri_sets = [set(parent[int(vertex)] for vertex in tri) for tri in triangles]
    intersections: list[dict[str, Any]] = []

    for i, tri_i in enumerate(triangles[:-1]):
        overlaps = np.all((maxs[i] + eps >= mins[i + 1 :]) & (mins[i] - eps <= maxs[i + 1 :]), axis=1)
        for offset in np.flatnonzero(overlaps):
            j = int(i + 1 + offset)
            shared = tri_sets[i] & tri_sets[j]
            if len(shared) >= 2:
                continue
            shared_points = _shared_equivalence_points(positions, tri_i, triangles[j], parent, shared)
            hit = _triangles_intersect(positions, tri_i, triangles[j], shared_points, eps=eps)
            if hit is None:
                continue
            intersections.append(
                {
                    "face_a": int(i),
                    "face_b": int(j),
                    "triangle_a": [int(v) for v in tri_i],
                    "triangle_b": [int(v) for v in triangles[j]],
                    "shared_vertices": sorted(int(v) for v in set(tri_i) & set(triangles[j])),
                    "shared_equivalence_classes": sorted(int(v) for v in shared),
                    "point": [float(v) for v in hit],
                }
            )
    return intersections


def _vertex_equivalence_classes(node_count: int, pairs: Sequence[tuple[int, int]]) -> list[int]:
    parent = list(range(node_count))

    def find(value: int) -> int:
        while parent[value] != value:
            parent[value] = parent[parent[value]]
            value = parent[value]
        return value

    def union(a: int, b: int) -> None:
        if not (0 <= a < node_count and 0 <= b < node_count):
            return
        root_a = find(a)
        root_b = find(b)
        if root_a != root_b:
            parent[root_b] = root_a

    for a, b in pairs:
        union(int(a), int(b))
    return [find(index) for index in range(node_count)]


def _shared_equivalence_points(
    positions: np.ndarray,
    tri_a: tuple[int, int, int],
    tri_b: tuple[int, int, int],
    parent: Sequence[int],
    shared: set[int],
) -> list[np.ndarray]:
    points: list[np.ndarray] = []
    for vertex in set(tri_a) | set(tri_b):
        if parent[int(vertex)] in shared:
            points.append(positions[int(vertex)])
    return points


def _triangles_intersect(
    positions: np.ndarray,
    tri_a: tuple[int, int, int],
    tri_b: tuple[int, int, int],
    shared_points: Sequence[np.ndarray],
    *,
    eps: float,
) -> np.ndarray | None:
    a = positions[list(tri_a)]
    b = positions[list(tri_b)]
    hits: list[np.ndarray] = []
    for idx in range(3):
        hit = _segment_triangle_hit(a[idx], a[(idx + 1) % 3], b[0], b[1], b[2], eps=eps)
        if hit is not None:
            hits.append(hit)
    for idx in range(3):
        hit = _segment_triangle_hit(b[idx], b[(idx + 1) % 3], a[0], a[1], a[2], eps=eps)
        if hit is not None:
            hits.append(hit)
    for hit in hits:
        if any(float(np.linalg.norm(hit - point)) <= eps * 10.0 for point in shared_points):
            continue
        return hit
    if _triangles_coplanar(a, b, eps=eps):
        return _coplanar_triangle_overlap_hit(a, b, shared_points, eps=eps)
    return None


def _segment_triangle_hit(
    p0: np.ndarray,
    p1: np.ndarray,
    a: np.ndarray,
    b: np.ndarray,
    c: np.ndarray,
    *,
    eps: float,
) -> np.ndarray | None:
    direction = p1 - p0
    edge1 = b - a
    edge2 = c - a
    h = np.cross(direction, edge2)
    det = float(np.dot(edge1, h))
    if abs(det) <= eps:
        return None
    inv_det = 1.0 / det
    s = p0 - a
    u = inv_det * float(np.dot(s, h))
    if u < -eps or u > 1.0 + eps:
        return None
    q = np.cross(s, edge1)
    v = inv_det * float(np.dot(direction, q))
    if v < -eps or u + v > 1.0 + eps:
        return None
    t = inv_det * float(np.dot(edge2, q))
    if t < -eps or t > 1.0 + eps:
        return None
    return p0 + t * direction


def _triangles_coplanar(a: np.ndarray, b: np.ndarray, *, eps: float) -> bool:
    normal_a = np.cross(a[1] - a[0], a[2] - a[0])
    normal_b = np.cross(b[1] - b[0], b[2] - b[0])
    norm_a = float(np.linalg.norm(normal_a))
    norm_b = float(np.linalg.norm(normal_b))
    if norm_a <= eps or norm_b <= eps:
        return False
    normal_a /= norm_a
    normal_b /= norm_b
    if float(np.linalg.norm(np.cross(normal_a, normal_b))) > eps * 10.0:
        return False
    return abs(float(np.dot(normal_a, b[0] - a[0]))) <= eps * 10.0


def _coplanar_triangle_overlap_hit(
    a: np.ndarray, b: np.ndarray, shared_points: Sequence[np.ndarray], *, eps: float
) -> np.ndarray | None:
    normal = np.cross(a[1] - a[0], a[2] - a[0])
    drop_axis = int(np.argmax(np.abs(normal)))
    keep = [axis for axis in range(3) if axis != drop_axis]
    a2 = a[:, keep]
    b2 = b[:, keep]

    def allowed(point: np.ndarray) -> bool:
        return not any(float(np.linalg.norm(point - shared)) <= eps * 10.0 for shared in shared_points)

    for idx in range(3):
        for jdx in range(3):
            point2 = _segment_segment_hit_2d(a2[idx], a2[(idx + 1) % 3], b2[jdx], b2[(jdx + 1) % 3], eps=eps)
            if point2 is None:
                continue
            point = _lift_projected_point_to_triangle(point2, a, keep)
            if allowed(point):
                return point
    for point, point2 in zip(a, a2, strict=True):
        if _point_in_triangle_2d(point2, b2, eps=eps) and allowed(point):
            return point
    for point, point2 in zip(b, b2, strict=True):
        if _point_in_triangle_2d(point2, a2, eps=eps) and allowed(point):
            return point
    return None


def _segment_segment_hit_2d(
    a: np.ndarray, b: np.ndarray, c: np.ndarray, d: np.ndarray, *, eps: float
) -> np.ndarray | None:
    r = b - a
    s = d - c
    denom = float(r[0] * s[1] - r[1] * s[0])
    if abs(denom) <= eps:
        return None
    diff = c - a
    t = float(diff[0] * s[1] - diff[1] * s[0]) / denom
    u = float(diff[0] * r[1] - diff[1] * r[0]) / denom
    if -eps <= t <= 1.0 + eps and -eps <= u <= 1.0 + eps:
        return a + t * r
    return None


def _point_in_triangle_2d(point: np.ndarray, tri: np.ndarray, *, eps: float) -> bool:
    a, b, c = tri
    v0 = c - a
    v1 = b - a
    v2 = point - a
    dot00 = float(np.dot(v0, v0))
    dot01 = float(np.dot(v0, v1))
    dot02 = float(np.dot(v0, v2))
    dot11 = float(np.dot(v1, v1))
    dot12 = float(np.dot(v1, v2))
    denom = dot00 * dot11 - dot01 * dot01
    if abs(denom) <= eps:
        return False
    inv = 1.0 / denom
    u = (dot11 * dot02 - dot01 * dot12) * inv
    v = (dot00 * dot12 - dot01 * dot02) * inv
    return u >= -eps and v >= -eps and u + v <= 1.0 + eps


def _lift_projected_point_to_triangle(point2: np.ndarray, tri3: np.ndarray, keep: Sequence[int]) -> np.ndarray:
    tri2 = tri3[:, keep]
    a2, b2, c2 = tri2
    v0 = b2 - a2
    v1 = c2 - a2
    rhs = point2 - a2
    coeff, *_ = np.linalg.lstsq(np.column_stack((v0, v1)), rhs, rcond=None)
    return tri3[0] + coeff[0] * (tri3[1] - tri3[0]) + coeff[1] * (tri3[2] - tri3[0])


def flatfold_vertex_table(design: Design) -> list[dict[str, Any]]:
    rows = []
    for vertex_id in _internal_vertices(design):
        angles = [math.degrees(value) for value in _sector_angles(design, vertex_id)]
        sector_sum_error = abs(360.0 - sum(angles))
        alternating_error = _alternating_kawasaki_error(angles)
        kawasaki_error = max(sector_sum_error, alternating_error)
        assignments = [edge.assignment for edge in design.incident_edges(vertex_id)]
        m_count = assignments.count("M")
        v_count = assignments.count("V")
        maekawa_delta = abs(m_count - v_count)
        rows.append(
            {
                "vertex": vertex_id,
                "degree": len(assignments),
                "sector_count": len(angles),
                "sector_angles_deg": angles,
                "sector_sum_error_deg": sector_sum_error,
                "kawasaki_error_deg": kawasaki_error,
                "kawasaki_status": "pass" if kawasaki_error <= 1.0e-6 else "fail",
                "mountains": m_count,
                "valleys": v_count,
                "maekawa_abs_delta": maekawa_delta,
                "maekawa_abs_delta_error": abs(maekawa_delta - 2),
                "maekawa_status": "pass" if maekawa_delta == 2 else "fail",
            }
        )
    return rows


def _alternating_kawasaki_error(angles: Sequence[float]) -> float:
    if len(angles) < 4 or len(angles) % 2 == 1:
        return 0.0
    return abs(sum(angles[0::2]) - sum(angles[1::2]))


def _aggregate_vertex_status(rows: list[dict[str, Any]], status_key: str, error_key: str) -> dict[str, Any]:
    violations = [row for row in rows if row[status_key] != "pass"]
    max_error = max((float(row[error_key]) for row in rows), default=0.0)
    return {
        "status": "pass" if not violations else "fail",
        "max_error": max_error,
        "violations": violations,
    }


def _face_coverage(design: Design) -> dict[str, Any]:
    actual = _face_area_sum(design)
    expected = float(design.topology.get("sheet_area", actual))
    error = abs(actual - expected)
    rel = error / max(abs(expected), 1.0)
    return {
        "status": "pass" if rel <= 1.0e-7 else "fail",
        "actual_area": actual,
        "expected_area": expected,
        "relative_error": rel,
    }


def _compile_contract(design: Design, *, out_dir: Path) -> dict[str, Any]:
    issues: list[dict[str, Any]] = []
    coords = _coords(design)
    face_signs: list[int] = []
    positive_faces: list[str] = []
    negative_faces: list[str] = []
    for face in design.faces:
        area = _signed_area(coords, face.vertices)
        if abs(area) > 1.0e-9:
            sign = 1 if area > 0.0 else -1
            face_signs.append(sign)
            if sign > 0:
                positive_faces.append(face.id)
            else:
                negative_faces.append(face.id)
    if len(set(face_signs)) > 1:
        issues.append(
            {
                "stage": "face_winding",
                "message": "faces contain mixed clockwise/counter-clockwise winding",
                "positive_faces": positive_faces,
                "negative_faces": negative_faces,
                "hint": "make face vertex order consistent before compile/export",
            }
        )

    edge_faces = _edge_face_incidence(design)
    for edge in design.edges:
        adjacent = edge_faces.get(edge.id, [])
        if edge.assignment in {"M", "V", "F"} and len(adjacent) != 2:
            issues.append(
                {
                    "stage": "edge_face_incidence",
                    "edge": edge.id,
                    "assignment": edge.assignment,
                    "adjacent_faces": adjacent,
                    "message": f"simulation hinge edge {edge.id} must be shared by exactly two faces",
                }
            )

    payload: dict[str, Any] | None = None
    try:
        from scripts.compile_to_bar_hinge import compile_design

        compiled = compile_design(design)
    except Exception as exc:  # pragma: no cover - exact upstream exception classes vary
        issues.append({"stage": "compile_design", "message": str(exc), "exception_type": type(exc).__name__})
        compiled = None

    try:
        from scripts.export_playground_json import export_playground_payload

        defaults = design.materials.get("defaults", {})
        payload = export_playground_payload(
            design,
            name=design.design_id,
            description=design.title,
            axial_stiffness=float(defaults.get("axial_stiffness", 20.0)),
            crease_stiffness=float(defaults.get("crease_stiffness", 0.7)),
            facet_stiffness=float(defaults.get("face_stiffness", defaults.get("panel_stiffness", 0.7))),
            provenance={"source": "origami_design.cli validate", "design_hash": canonical_design_hash(design)},
        )
        _write_json(out_dir / "playground_payload.json", payload)
    except Exception as exc:  # pragma: no cover - exact upstream exception classes vary
        issues.append({"stage": "export_playground_payload", "message": str(exc), "exception_type": type(exc).__name__})

    if payload is not None:
        hinge_keys = {_canonical_key(hinge.get("edge")) for hinge in payload.get("model", {}).get("hinges", [])}
        for edge in payload.get("edges", []):
            if edge.get("role") not in {"crease", "facet", "seam"}:
                continue
            key = _canonical_key(edge.get("canonical"))
            if key is None or key[0] == key[1]:
                continue
            if key not in hinge_keys:
                edge_id = str(edge.get("id"))
                issues.append(
                    {
                        "stage": "address_hinge",
                        "edge": edge_id,
                        "canonical": list(key),
                        "adjacent_faces": edge_faces.get(edge_id, []),
                        "message": f"edge {edge_id} would resolve to no worker hinge",
                        "hint": "check face coverage, face winding, and whether the crease is shared by two solver triangles",
                    }
                )

    return {
        "status": "pass" if not issues else "fail",
        "issues": issues,
        "compiled_counts": None
        if compiled is None
        else {
            "canonical_nodes": int(compiled.model.node_count),
            "bars": len(compiled.model.bars),
            "hinges": len(compiled.model.hinges),
            "triangles": len(compiled.model.triangles),
        },
    }


def _checks_pass(checks: dict[str, Any]) -> bool:
    for name, check in checks.items():
        status = check.get("status")
        if name == "layer_overlap" and status in {"not_applicable", "intentional", "pass"}:
            continue
        if status != "pass":
            return False
    return True


def _edge_face_incidence(design: Design) -> dict[str, list[str]]:
    edge_by_key = {edge.key(): edge.id for edge in design.edges}
    out = {edge.id: [] for edge in design.edges}
    for face in design.faces:
        for a_id, b_id in zip(face.vertices, face.vertices[1:] + face.vertices[:1]):
            edge_id = edge_by_key.get(tuple(sorted((a_id, b_id))))
            if edge_id is not None:
                out[edge_id].append(face.id)
    return out


def _canonical_key(values: Any) -> tuple[int, int] | None:
    if not isinstance(values, Sequence) or len(values) < 2:
        return None
    try:
        a = int(values[0])
        b = int(values[1])
    except (TypeError, ValueError):
        return None
    return (a, b) if a <= b else (b, a)


def _coords(design: Design) -> dict[str, np.ndarray]:
    return {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}


def _signed_area(coords: dict[str, np.ndarray], vertices: Sequence[str]) -> float:
    area = 0.0
    points = [coords[vertex_id] for vertex_id in vertices]
    for a, b in zip(points, points[1:] + points[:1]):
        area += float(a[0] * b[1] - b[0] * a[1])
    return 0.5 * area


def _face_area_sum(design: Design) -> float:
    coords = _coords(design)
    return sum(abs(_signed_area(coords, face.vertices)) for face in design.faces)


def _render_cp_png(design: Design, out_path: Path, *, violation_vertices: Sequence[str] = ()) -> None:
    try:
        from PIL import Image, ImageDraw, ImageFont
    except Exception as exc:  # pragma: no cover - dependency is present in CI
        raise RuntimeError("Pillow is required to render validate PNGs") from exc

    coords = _coords(design)
    xs = [float(point[0]) for point in coords.values()]
    ys = [float(point[1]) for point in coords.values()]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    span_x = max(max_x - min_x, 1.0)
    span_y = max(max_y - min_y, 1.0)
    width = 1400
    height = max(420, int(width * span_y / span_x))
    pad = 46
    scale = min((width - 2 * pad) / span_x, (height - 2 * pad) / span_y)

    def px(point: np.ndarray) -> tuple[float, float]:
        return (
            pad + (float(point[0]) - min_x) * scale,
            height - pad - (float(point[1]) - min_y) * scale,
        )

    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    for edge in design.edges:
        p0 = px(coords[edge.vertices[0]])
        p1 = px(coords[edge.vertices[1]])
        color, line_width, dash = _edge_draw_style(edge.assignment)
        if dash is None:
            draw.line([p0, p1], fill=color, width=line_width)
        else:
            _draw_dashed_line(draw, p0, p1, fill=color, width=line_width, dash=dash)

    font = ImageFont.load_default()
    for vertex_id in violation_vertices:
        if vertex_id not in coords:
            continue
        x, y = px(coords[vertex_id])
        radius = 8
        draw.ellipse([x - radius, y - radius, x + radius, y + radius], outline="#d62728", width=3)
        draw.text((x + 10, y - 10), vertex_id, fill="#d62728", font=font)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    image.save(out_path)


def _render_playground_self_intersection_png(
    payload: dict[str, Any], self_intersection: dict[str, Any], out_path: Path
) -> None:
    try:
        from PIL import Image, ImageDraw, ImageFont
    except Exception as exc:  # pragma: no cover - dependency is present in CI
        raise RuntimeError("Pillow is required to render validate PNGs") from exc

    state_report = next((state for state in self_intersection["states"] if state["pair_count"] > 0), None)
    if state_report is None:
        return
    states = {state["name"]: state["positions"] for state in _playground_embedding_states(payload)}
    positions = states[state_report["state"]]
    triangles = _triangles_from_payload(payload)
    highlighted = {
        int(pair["face_a"]) for pair in state_report["pairs"]
    } | {int(pair["face_b"]) for pair in state_report["pairs"]}

    width = 1200
    height = 900
    pad = 72
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image, "RGBA")
    font = ImageFont.load_default()

    rot_z = math.radians(-36.0)
    rot_x = math.radians(58.0)
    rz = np.asarray(
        [
            [math.cos(rot_z), -math.sin(rot_z), 0.0],
            [math.sin(rot_z), math.cos(rot_z), 0.0],
            [0.0, 0.0, 1.0],
        ],
        dtype=float,
    )
    rx = np.asarray(
        [
            [1.0, 0.0, 0.0],
            [0.0, math.cos(rot_x), -math.sin(rot_x)],
            [0.0, math.sin(rot_x), math.cos(rot_x)],
        ],
        dtype=float,
    )
    projected = positions @ (rx @ rz).T
    xy = projected[:, :2]
    z_order = projected[:, 2]
    min_xy = np.min(xy, axis=0)
    max_xy = np.max(xy, axis=0)
    span = np.maximum(max_xy - min_xy, 1.0)
    scale = min((width - 2 * pad) / float(span[0]), (height - 2 * pad) / float(span[1]))

    def px(index: int) -> tuple[float, float]:
        point = xy[index]
        return (
            pad + (float(point[0]) - float(min_xy[0])) * scale,
            height - pad - (float(point[1]) - float(min_xy[1])) * scale,
        )

    face_order = sorted(range(len(triangles)), key=lambda idx: float(np.mean(z_order[list(triangles[idx])])))
    for face_idx in face_order:
        tri = triangles[face_idx]
        polygon = [px(int(index)) for index in tri]
        if face_idx in highlighted:
            fill = (220, 30, 30, 122)
            outline = (190, 0, 0, 255)
            line_width = 4
        else:
            fill = (190, 205, 220, 72)
            outline = (60, 70, 80, 180)
            line_width = 1
        draw.polygon(polygon, fill=fill, outline=outline)
        draw.line(polygon + [polygon[0]], fill=outline, width=line_width)
        cx = sum(point[0] for point in polygon) / 3.0
        cy = sum(point[1] for point in polygon) / 3.0
        if face_idx in highlighted:
            draw.text((cx + 4, cy + 4), str(face_idx), fill=(150, 0, 0, 255), font=font)

    title = f"{payload.get('name', 'playground')} {state_report['state']} self-intersections"
    draw.text((pad, 24), title, fill=(20, 20, 20, 255), font=font)
    draw.text(
        (pad, 44),
        f"pairs={state_report['pair_count']} highlighted_faces={sorted(highlighted)}",
        fill=(20, 20, 20, 255),
        font=font,
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    image.save(out_path)


def _edge_draw_style(assignment: str) -> tuple[str, int, tuple[int, int] | None]:
    if assignment == "M":
        return "#d62728", 3, None
    if assignment == "V":
        return "#1f77b4", 3, (12, 8)
    if assignment == "F":
        return "#888888", 1, (2, 7)
    return "#111111", 4, None


def _draw_dashed_line(
    draw: Any,
    p0: tuple[float, float],
    p1: tuple[float, float],
    *,
    fill: str,
    width: int,
    dash: tuple[int, int],
) -> None:
    x0, y0 = p0
    x1, y1 = p1
    length = math.hypot(x1 - x0, y1 - y0)
    if length <= 1.0e-9:
        return
    dx = (x1 - x0) / length
    dy = (y1 - y0) / length
    on, off = dash
    pos = 0.0
    while pos < length:
        end = min(pos + on, length)
        draw.line([(x0 + dx * pos, y0 + dy * pos), (x0 + dx * end, y0 + dy * end)], fill=fill, width=width)
        pos += on + off


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


def _write_summary(path: Path, report: dict[str, Any]) -> None:
    failed = [name for name, check in report["checks"].items() if check.get("status") == "fail"]
    lines = [
        f"# validate {report['design_id']}",
        "",
        f"- status: {report['status']}",
        f"- counts: {report['counts']}",
        f"- failed_checks: {failed}",
        f"- cp_png: {report['outputs']['cp_png']}",
        f"- violations_png: {report['outputs']['violations_png']}",
        "",
        "## per-vertex",
        "",
        "| vertex | Kawasaki deg | Maekawa M/V | status |",
        "|---|---:|---:|---|",
    ]
    for row in report["per_vertex"]:
        status = "pass" if row["kawasaki_status"] == "pass" and row["maekawa_status"] == "pass" else "fail"
        lines.append(
            f"| {row['vertex']} | {row['kawasaki_error_deg']:.6g} | "
            f"{row['mountains']}/{row['valleys']} | {status} |"
        )
    if report["checks"]["compile_contract"]["issues"]:
        lines.extend(["", "## compile contract", ""])
        for issue in report["checks"]["compile_contract"]["issues"]:
            lines.append(f"- {issue.get('stage')}: {issue.get('message')}")
    path.write_text("\n".join(lines) + "\n")


def _write_playground_summary(path: Path, report: dict[str, Any]) -> None:
    check = report["checks"]["self_intersection"]
    lines = [
        f"# validate {report.get('asset_name')}",
        "",
        f"- status: {report['status']}",
        f"- payload_path: {report['payload_path']}",
        f"- self_intersection_status: {check['status']}",
        f"- severity: {check['severity']}",
        f"- pair_count: {check['pair_count']}",
        f"- self_intersection_png: {report['outputs']['self_intersection_png']}",
        "",
        "## self_intersection",
        "",
        "| state | pairs | faces |",
        "|---|---:|---|",
    ]
    for state in check["states"]:
        faces = sorted(
            {
                int(pair["face_a"])
                for pair in state["pairs"]
            }
            | {int(pair["face_b"]) for pair in state["pairs"]}
        )
        lines.append(f"| {state['state']} | {state['pair_count']} | {faces} |")
    path.write_text("\n".join(lines) + "\n")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate one origami Design or playground JSON and write diagnostics.")
    parser.add_argument("design_json", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)

    report = validate_design_file(args.design_json, args.out)
    print(json.dumps({"schema": report["schema"], "status": report["status"], "out": str(args.out)}, ensure_ascii=False))
    return 0 if report["status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
