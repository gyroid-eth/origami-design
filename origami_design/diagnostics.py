from __future__ import annotations

import math
from copy import deepcopy
from typing import Any

import numpy as np
from scipy.optimize import least_squares

from .model import Design, Edge

FRUSTRATION_FLOOR = 1e-6


def run_diagnostics(
    design: Design,
    *,
    run_id: str,
    comparison: dict[str, Any] | None = None,
    drive_angle_rad: float = 0.1,
) -> dict[str, Any]:
    fold_counts = {
        "vertices": len(design.vertices),
        "edges": len(design.edges),
        "faces": len(design.faces),
    }
    kawasaki = _kawasaki(design)
    closure = _vertex_closure(design, drive_angle_rad=drive_angle_rad)
    drop = _drop_one_vertex(design, drive_angle_rad=drive_angle_rad)
    mesh = _mesh_quality(design)
    topology = topology_integrity(design)
    physical = _physical_closure(design, topology)
    effective = _effective_sector_sum(design)
    self_intersection = _self_intersection(design, topology)
    layer_overlap = _layer_overlap(design)
    local_lock = _local_lock_operator_realized(design, physical, effective, layer_overlap)
    hinge_counts = _simulation_hinges(design)
    max_vertex = max((row["rms"] for row in closure["per_vertex_rms"]), default=0.0)
    most_sensitive = _most_sensitive_drop(drop)
    warnings = sum(1 for check in [kawasaki, closure, drop, mesh, topology, self_intersection] if check["status"] == "warn")
    status = "pass" if not comparison else comparison["acceptance"]["status"]

    return {
        "schema_version": "origami-diagnostics-0.1",
        "design_id": design.design_id,
        "run_id": run_id,
        "status": status,
        "summary": {
            "fatal_errors": 0,
            "warnings": warnings,
            "acceptance_status": status if comparison else "not_compared",
            "max_vertex_closure_rms": max_vertex,
            "most_sensitive_drop_vertex": most_sensitive["dropped_vertex"] if most_sensitive else None,
            "frustration_floor": FRUSTRATION_FLOOR,
            "absolute_min_residual": FRUSTRATION_FLOOR,
            "lock_region_strain_alignment": "unknown",
            "branch_degeneracy_risk": "unknown",
        },
        "comparison": comparison,
        "checks": {
            "schema": {"status": "pass"},
            "fold_export": {"status": "pass", **fold_counts},
            "maekawa": _maekawa(design),
            "kawasaki": kawasaki,
            "vertex_closure": closure,
            "drop_one_vertex": drop,
            "metadata_stripping_falsification": {"status": "not_run"},
            "topology_integrity": topology,
            "physical_closure": physical,
            "effective_sector_sum": effective,
            "self_intersection": self_intersection,
            "layer_overlap": layer_overlap,
            "local_lock_operator_realized": local_lock,
            "strain_concentration": {
                "status": "not_run",
                "source": "Origami Simulator strain view or numpy bar-and-hinge",
                "peaks": [],
                "alignment_with_lock_regions": [
                    {"region": region["id"], "alignment": "unknown"}
                    for region in design.semantics.get("regions", [])
                    if region.get("role") == "lock_region"
                ],
            },
            "branch_degeneracy": {
                "status": "not_run",
                "method": "rank/nullity around flat and deployed states",
                "candidate_vertices": [],
                "notes": ["Used in a later slice."],
            },
            "mesh_quality": mesh,
            "simulation_hinges": hinge_counts,
            "render": {"status": "pass", "views": ["cut_map.svg", "crease_diagnostic.svg"]},
        },
        "steps": _steps(design),
    }


def build_ptd_comparison(
    baseline_design: Design,
    ptd_design: Design,
    baseline: dict[str, Any],
    ptd: dict[str, Any],
    target_vertex: str,
) -> dict[str, Any]:
    b_closure = baseline["checks"]["vertex_closure"]
    x_closure = ptd["checks"]["vertex_closure"]
    b_drop = baseline["checks"]["drop_one_vertex"]
    x_drop = ptd["checks"]["drop_one_vertex"]
    b_topology = baseline["checks"].get("topology_integrity", {"status": "fail"})
    x_topology = ptd["checks"].get("topology_integrity", {"status": "fail"})
    x_physical = ptd["checks"].get("physical_closure", {"status": "fail"})
    x_sector = ptd["checks"].get("effective_sector_sum", {"status": "fail"})
    mv = _mv_inversion_report(baseline_design, ptd_design, target_vertex)
    topology_delta = _geometry_topology_delta(baseline_design, ptd_design)
    ptd_constraints = ptd_design.topology.get("ptd_constraints", [])
    target_drop = _drop_reduction(x_drop, target_vertex)
    baseline_target_drop = _drop_reduction(b_drop, target_vertex)
    closure_delta = abs(float(x_closure["rms_residual"]) - float(b_closure["rms_residual"]))
    drop_delta = abs(target_drop - baseline_target_drop)
    branch_signature_changed = mv["status"] == "pass" and mv["inverted_count"] > 0

    criteria = [
        {
            "name": "physical_closure",
            "status": "pass" if x_physical["status"] == "pass" else "fail",
            "ptd_value": x_physical["status"],
            "counts": {
                "orphan_cut_edges": x_physical.get("orphan_cut_edges"),
                "floating_cut_endpoints": x_physical.get("floating_cut_endpoints"),
                "residual_internal_free_slits": x_physical.get("residual_internal_free_slits"),
            },
        },
        {
            "name": "ptd_constraint_present",
            "status": "pass" if any(row.get("vertex") == target_vertex for row in ptd_constraints) else "fail",
            "constraint_count": len(ptd_constraints),
            "target_vertex": target_vertex,
        },
        {
            "name": "incident_mv_inverted",
            "status": "pass" if mv["status"] == "pass" else "fail",
            **mv,
        },
        {
            "name": "effective_sector_sum_not_applicable",
            "status": "pass" if x_sector.get("status") == "not_applicable" and x_sector.get("value_deg") is None else "fail",
            "ptd_value": x_sector.get("value_deg"),
        },
        {
            "name": "coordinates_and_faces_unchanged",
            "status": "pass" if topology_delta["status"] == "pass" else "fail",
            **topology_delta,
        },
        {
            "name": "closure_or_branch_distinguishable",
            "status": "pass"
            if closure_delta > FRUSTRATION_FLOOR or drop_delta > FRUSTRATION_FLOOR or branch_signature_changed
            else "fail",
            "baseline_closure": b_closure["rms_residual"],
            "ptd_closure": x_closure["rms_residual"],
            "closure_delta": closure_delta,
            "baseline_target_drop": baseline_target_drop,
            "ptd_target_drop": target_drop,
            "drop_delta": drop_delta,
            "branch_signature_changed": branch_signature_changed,
            "branch_method": "incident target_fold_angle sign and M/V assignment comparison",
            "ptd_most_sensitive_drop_vertex": x_drop["most_sensitive_drop_vertex"],
        },
        {
            "name": "topology_integrity",
            "status": "pass" if b_topology["status"] == "pass" and x_topology["status"] == "pass" else "fail",
            "baseline_value": b_topology["status"],
            "ptd_value": x_topology["status"],
        },
    ]
    status = "pass" if all(row["status"] in {"pass", "not_run"} for row in criteria) else "fail"
    return {
        "baseline_run": "baseline/diagnostics.json",
        "ptd_run": "ptd/diagnostics.json",
        "acceptance": {
            "status": status,
            "criteria": criteria,
            "failure_rule": "PTD must be a real local M/V inversion with no cut/glue topology changes and diagnostics distinguishable from baseline.",
        },
    }


def build_comparison(
    baseline: dict[str, Any],
    beta: dict[str, Any],
    target_vertex: str,
    metadata_stripping: dict[str, Any] | None = None,
) -> dict[str, Any]:
    b_closure = baseline["checks"]["vertex_closure"]
    x_closure = beta["checks"]["vertex_closure"]
    b_drop = baseline["checks"]["drop_one_vertex"]
    x_drop = beta["checks"]["drop_one_vertex"]
    b_topology = baseline["checks"].get("topology_integrity", {"status": "fail"})
    x_topology = beta["checks"].get("topology_integrity", {"status": "fail"})
    b_intersections = baseline["checks"].get("self_intersection", {"status": "fail"})
    x_intersections = beta["checks"].get("self_intersection", {"status": "fail"})
    x_local_lock = beta["checks"].get("local_lock_operator_realized", {"status": "not_applicable"})
    b_deficit = _max_angle_error(baseline)
    x_deficit = _max_angle_error(beta)
    b_target = _drop_reduction(b_drop, target_vertex)
    x_target = _drop_reduction(x_drop, target_vertex)
    closure_ratio = x_closure["rms_residual"] / max(b_closure["rms_residual"], 1e-12)
    drop_ratio = x_target / max(b_target, 1e-12)

    criteria = [
        {
            "name": "beta_angle_deficit_present",
            "status": "pass" if x_deficit > b_deficit + 1.0 else "fail",
            "baseline_value": b_deficit,
            "beta_value": x_deficit,
            "unit": "deg",
        },
        {
            "name": "closure_residual_increases",
            "status": "pass"
            if x_closure["rms_residual"] > max(b_closure["rms_residual"] * 5.0, FRUSTRATION_FLOOR)
            else "fail",
            "baseline_value": b_closure["rms_residual"],
            "beta_value": x_closure["rms_residual"],
            "ratio": closure_ratio,
        },
        {
            "name": "drop_one_vertex_sensitivity_localizes",
            "status": "pass"
            if x_target > max(b_target * 5.0, FRUSTRATION_FLOOR)
            and x_drop["most_sensitive_drop_vertex"] == target_vertex
            else "fail",
            "baseline_value": b_target,
            "beta_value": x_target,
            "ratio": drop_ratio,
            "target_vertex": target_vertex,
            "beta_most_sensitive_drop_vertex": x_drop["most_sensitive_drop_vertex"],
        },
        {
            "name": "metadata_stripping_falsification",
            "status": metadata_stripping["status"] if metadata_stripping else "fail",
            "baseline_value": metadata_stripping["baseline_rms_residual"] if metadata_stripping else None,
            "beta_value": metadata_stripping["beta_rms_residual"] if metadata_stripping else None,
            "method": "Recompute closure and drop-one-vertex from geometry.vertices + geometry.faces + topology.weld_pairs while ignoring defects[].realization.",
            "failure_mode": "fail if beta collapses to baseline when realization metadata is stripped",
        },
        {
            "name": "topology_integrity",
            "status": "pass" if b_topology["status"] == "pass" and x_topology["status"] == "pass" else "fail",
            "baseline_value": b_topology["status"],
            "beta_value": x_topology["status"],
            "validator_items": [
                "missing_face_edges",
                "edge_in_no_face",
                "duplicate_edges",
                "inconsistent_face_boundary",
                "signed_area",
                "segment_intersection",
                "weld_consistency",
            ],
        },
        {
            "name": "self_intersection",
            "status": "pass" if b_intersections["status"] == "pass" and x_intersections["status"] == "pass" else "fail",
            "baseline_value": len(b_intersections.get("intersections", [])),
            "beta_value": len(x_intersections.get("intersections", [])),
        },
        {
            "name": "local_lock_operator_realized",
            "status": x_local_lock["status"] if x_local_lock["status"] != "not_applicable" else "not_run",
            "operator": x_local_lock.get("operator"),
            "details": x_local_lock,
        },
        {
            "name": "strain_peak_matches_lock_region",
            "status": "not_run",
            "baseline_value": None,
            "beta_value": None,
        },
    ]
    status = "pass" if all(row["status"] in {"pass", "not_run"} for row in criteria) else "fail"
    return {
        "baseline_run": "baseline/diagnostics.json",
        "beta_run": "beta/diagnostics.json",
        "acceptance": {
            "status": status,
            "criteria": criteria,
            "failure_rule": "If baseline and beta diagnostics are indistinguishable, the MVP fails even when all output files exist.",
        },
    }


def metadata_stripping_falsification(baseline: Design, beta: Design, *, target_vertex: str) -> dict[str, Any]:
    stripped_baseline = _strip_realization_metadata(baseline)
    stripped_beta = _strip_realization_metadata(beta)
    b_topology = topology_integrity(stripped_baseline)
    x_topology = topology_integrity(stripped_beta)
    b_closure = _vertex_closure(stripped_baseline, drive_angle_rad=0.1)
    x_closure = _vertex_closure(stripped_beta, drive_angle_rad=0.1)
    b_drop = _drop_one_vertex(stripped_baseline, drive_angle_rad=0.1)
    x_drop = _drop_one_vertex(stripped_beta, drive_angle_rad=0.1)
    b_target = _drop_reduction(b_drop, target_vertex)
    x_target = _drop_reduction(x_drop, target_vertex)
    status = (
        "pass"
        if b_topology["status"] == "pass"
        and x_topology["status"] == "pass"
        and x_closure["rms_residual"] > max(b_closure["rms_residual"] * 5.0, FRUSTRATION_FLOOR)
        and x_target > max(b_target * 5.0, FRUSTRATION_FLOOR)
        and x_drop["most_sensitive_drop_vertex"] == target_vertex
        else "fail"
    )
    return {
        "status": status,
        "ignored_fields": ["semantics.defects[].realization"],
        "used_fields": ["geometry.vertices", "geometry.faces", "topology.weld_pairs"],
        "baseline_rms_residual": b_closure["rms_residual"],
        "beta_rms_residual": x_closure["rms_residual"],
        "baseline_target_drop_reduction": b_target,
        "beta_target_drop_reduction": x_target,
        "beta_most_sensitive_drop_vertex": x_drop["most_sensitive_drop_vertex"],
        "baseline_topology_integrity": b_topology["status"],
        "beta_topology_integrity": x_topology["status"],
        "notes": ["Sector angles are reconstructed from coordinates, face topology, and weld pairs only."],
    }


def _strip_realization_metadata(design: Design) -> Design:
    out = deepcopy(design)
    for defect in out.semantics.get("defects", []):
        defect.pop("realization", None)
    return out


def _steps(design: Design) -> list[dict[str, Any]]:
    out = []
    for op in design.operators:
        name = op["op"]
        status = "pass"
        notes: list[str] = []
        if name == "add_beta_defect":
            status = "warn"
            notes.append("Kawasaki/angle-deficit violation is intentional for cut/wedge beta defect.")
        elif name == "add_tucked_beta_defect":
            status = "warn"
            notes.append("Effective beta is realized by an intentional hidden tuck layer; base is a fold hinge, not a cut.")
        elif name == "add_ptd":
            notes.append("PTD is a cut-free local M/V inversion; effective sector sum is not applicable.")
        elif name == "triangulate_faces":
            notes.append("Simulation-only panel hinges are hidden from manufacturing output.")
        elif name == "select_vertices":
            notes.append("Predicate includes vertices_off_daily_fold_path.")
        out.append({"operator": name, "status": status, "notes": notes})
    return out


def _coords(design: Design) -> dict[str, np.ndarray]:
    return {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}


def _internal_vertices(design: Design) -> list[str]:
    preferred: list[str] = []
    for selection in design.semantics.get("selections", []):
        preferred.extend(selection.get("vertices", []))
    for region in design.semantics.get("regions", []):
        if region.get("role") == "lock_region":
            preferred.extend(region.get("vertices", []))

    out = []
    for vertex in design.vertices:
        if len(_sector_angles(design, vertex.id)) >= 4 and (not preferred or vertex.id in preferred):
            out.append(vertex.id)
    return sorted(out)


def _ordered_edges(design: Design, vertex_id: str, *, sector_count: int | None = None) -> list[Edge]:
    coords = _coords(design)
    center = coords[vertex_id]

    def angle(edge: Edge) -> float:
        other = edge.vertices[1] if edge.vertices[0] == vertex_id else edge.vertices[0]
        d = coords[other] - center
        return math.atan2(d[1], d[0])

    edges = list(design.incident_edges(vertex_id))
    for constraint in design.topology.get("tuck_constraints", []):
        if constraint.get("type") != "tucked_beta_dart" or constraint.get("vertex") != vertex_id:
            continue
        _, base_anchor, base_point = constraint["tuck_polygon"]
        hidden_leg = next(
            (
                edge
                for edge in edges
                if edge.key() == tuple(sorted((vertex_id, base_anchor)))
            ),
            None,
        )
        visible_leg = design.edge(next(edge_id for edge_id in constraint["seam_legs"] if design.edge(edge_id).key() == tuple(sorted((vertex_id, base_point)))))
        if hidden_leg is not None:
            edges.remove(hidden_leg)
        if visible_leg not in edges:
            edges.append(visible_leg)
    if sector_count is not None and len(edges) < sector_count:
        for weld in design.topology.get("weld_pairs", []):
            if weld.get("type") != "wedge_join" or weld.get("vertex") != vertex_id:
                continue
            for edge_id in [weld.get("edge_a"), weld.get("edge_b")]:
                edge = design.edge(edge_id)
                if edge not in edges:
                    edges.append(edge)
                if len(edges) >= sector_count:
                    break
    return sorted(edges, key=angle)[:sector_count]


def _sector_angles(design: Design, vertex_id: str) -> list[float]:
    coords = _coords(design)
    center = coords[vertex_id]
    corners = []
    for face in design.faces:
        if face.role == "hidden_tuck_layer" or face.meta.get("visible_manifold") is False:
            continue
        if vertex_id not in face.vertices:
            continue
        idx = face.vertices.index(vertex_id)
        prev_id = face.vertices[idx - 1]
        next_id = face.vertices[(idx + 1) % len(face.vertices)]
        if prev_id not in coords or next_id not in coords:
            continue
        a = coords[prev_id] - center
        b = coords[next_id] - center
        if np.linalg.norm(a) <= 1e-12 or np.linalg.norm(b) <= 1e-12:
            continue
        cosang = float(np.dot(a, b) / max(np.linalg.norm(a) * np.linalg.norm(b), 1e-12))
        angle = math.acos(max(-1.0, min(1.0, cosang)))
        pa = math.atan2(a[1], a[0])
        pb = math.atan2(b[1], b[0])
        corners.append({"rays": (pa, pb), "mid": _ray_midpoint(pa, pb), "angle": angle, "face": face.id})

    if not corners:
        return []

    # Return sectors in the same cyclic order as closure edges. The angle values
    # still come from face corners; weld metadata only tells us which cut-side
    # ray replaces the removed wedge gap in that cyclic order.
    edges = _ordered_edges(design, vertex_id, sector_count=len(corners))
    if len(edges) < 2:
        return [corner["angle"] for corner in sorted(corners, key=lambda item: _ray_midpoint(*item["rays"]))]

    edge_angles = []
    for edge in edges:
        other = edge.vertices[1] if edge.vertices[0] == vertex_id else edge.vertices[0]
        d = coords[other] - center
        edge_angles.append(math.atan2(d[1], d[0]))

    sectors = []
    for a0, a1 in zip(edge_angles, edge_angles[1:] + [edge_angles[0] + 2 * math.pi]):
        sector_sum = sum(corner["angle"] for corner in corners if _ray_in_ccw_interval(corner["mid"], a0, a1))
        if sector_sum <= 1e-12:
            if _is_wedge_gap_interval(design, vertex_id, a0, a1):
                sectors.append(0.0)
                continue
            corner = _find_corner(corners, a0, a1)
            if corner is None:
                corner = _find_weld_shifted_corner(design, vertex_id, corners, a0, a1)
            if corner is None:
                corner = min(
                    corners,
                    key=lambda item: abs(_small_angle_between(item["rays"][0], a0))
                    + abs(_small_angle_between(item["rays"][1], a1)),
                )
            sector_sum = corner["angle"]
        sectors.append(sector_sum)
    return sectors


def _is_wedge_gap_interval(design: Design, vertex_id: str, a: float, b: float) -> bool:
    coords = _coords(design)
    center = coords[vertex_id]
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") != "wedge_join" or weld.get("vertex") != vertex_id:
            continue
        edge_a = design.edge(weld["edge_a"])
        edge_b = design.edge(weld["edge_b"])

        def edge_angle(edge: Edge) -> float:
            other = edge.vertices[1] if edge.vertices[0] == vertex_id else edge.vertices[0]
            d = coords[other] - center
            return math.atan2(d[1], d[0])

        cut_a = edge_angle(edge_a)
        cut_b = edge_angle(edge_b)
        if (_same_ray(a, cut_a) and _same_ray(b, cut_b)) or (_same_ray(a, cut_b) and _same_ray(b, cut_a)):
            return True
    return False


def _find_corner(corners: list[dict[str, Any]], a: float, b: float) -> dict[str, Any] | None:
    for corner in corners:
        x, y = corner["rays"]
        if (_same_ray(x, a) and _same_ray(y, b)) or (_same_ray(x, b) and _same_ray(y, a)):
            return corner
    return None


def _find_weld_shifted_corner(
    design: Design,
    vertex_id: str,
    corners: list[dict[str, Any]],
    a: float,
    b: float,
) -> dict[str, Any] | None:
    coords = _coords(design)
    center = coords[vertex_id]
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") != "wedge_join" or weld.get("vertex") != vertex_id:
            continue
        edge_a = design.edge(weld["edge_a"])
        edge_b = design.edge(weld["edge_b"])

        def edge_angle(edge: Edge) -> float:
            other = edge.vertices[1] if edge.vertices[0] == vertex_id else edge.vertices[0]
            d = coords[other] - center
            return math.atan2(d[1], d[0])

        cut_a = edge_angle(edge_a)
        cut_b = edge_angle(edge_b)
        if _same_ray(a, cut_a) and _ray_in_ccw_interval(cut_b, a, b):
            found = _find_corner(corners, cut_b, b)
            if found is not None:
                return found
        if _same_ray(b, cut_a) and _ray_in_ccw_interval(cut_b, a, b):
            found = _find_corner(corners, a, cut_b)
            if found is not None:
                return found
    return None


def _ray_midpoint(a: float, b: float) -> float:
    return math.atan2(math.sin(a) + math.sin(b), math.cos(a) + math.cos(b))


def _norm_angle(angle: float) -> float:
    return angle % (2 * math.pi)


def _small_angle_between(a: float, b: float) -> float:
    return (_norm_angle(a - b + math.pi) - math.pi)


def _same_ray(a: float, b: float) -> bool:
    return abs(_small_angle_between(a, b)) <= 1e-6


def _ray_in_ccw_interval(x: float, a: float, b: float) -> bool:
    width = _norm_angle(b - a)
    offset = _norm_angle(x - a)
    return 1e-6 < offset < width - 1e-6


def _kawasaki(design: Design) -> dict[str, Any]:
    intentional = set(design.semantics.get("intentional_non_flat_foldable_vertices", []))
    intentional.update(
        defect["vertex"]
        for defect in design.semantics.get("defects", [])
        if defect.get("type") in {"beta_tuck", "ptd"}
    )
    violations = []
    max_error = 0.0
    for vertex_id in _internal_vertices(design):
        angles = [math.degrees(x) for x in _sector_angles(design, vertex_id)]
        sector_sum_error = abs(360.0 - sum(angles))
        max_error = max(max_error, sector_sum_error)
        if vertex_id in intentional and sector_sum_error > 1e-6:
            violations.append(
                {
                    "vertex": vertex_id,
                    "angle_error_deg": sector_sum_error,
                    "reason": "intentional cut/wedge beta defect",
                }
            )
            continue
        if len(angles) != 4:
            continue
        error = abs((angles[0] + angles[2]) - 180.0)
        error = max(error, abs((angles[1] + angles[3]) - 180.0))
        max_error = max(max_error, error)
        if error > 1e-6:
            violations.append(
                {
                    "vertex": vertex_id,
                    "angle_error_deg": error,
                    "reason": "intentional cut/wedge beta defect"
                    if vertex_id in intentional
                    else "flat-foldability violation",
                }
            )
    return {"status": "warn" if violations else "pass", "max_angle_error_deg": max_error, "violations": violations}


def _maekawa(design: Design) -> dict[str, Any]:
    violations = []
    intentional = set(design.semantics.get("intentional_non_flat_foldable_vertices", []))
    for vertex_id in _internal_vertices(design):
        assignments = [edge.assignment for edge in design.incident_edges(vertex_id)]
        m = assignments.count("M")
        v = assignments.count("V")
        if abs(m - v) != 2 and vertex_id not in intentional:
            violations.append({"vertex": vertex_id, "mountains": m, "valleys": v})
    return {"status": "warn" if violations else "pass", "violations": violations}


def _rz(a: float) -> np.ndarray:
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]])


def _rx(a: float) -> np.ndarray:
    c, s = math.cos(a), math.sin(a)
    return np.array([[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]])


def _closure_residual_vector(
    design: Design,
    fold_angles: np.ndarray,
    edge_index: dict[str, int],
    vertices: list[str],
) -> np.ndarray:
    out: list[float] = []
    for vertex_id in vertices:
        mat = np.eye(3)
        sectors = _sector_angles(design, vertex_id)
        for alpha, edge in zip(sectors, _ordered_edges(design, vertex_id, sector_count=len(sectors))):
            mat = mat @ _rz(alpha) @ _rx(fold_angles[edge_index[edge.id]])
        out.extend((mat - np.eye(3)).ravel())
    return np.asarray(out)


def _solve_closure(design: Design, vertices: list[str], drive_angle_rad: float) -> tuple[float, np.ndarray, str]:
    edges = sorted(
        {
            edge.id: edge
            for vertex_id in vertices
            for edge in _ordered_edges(design, vertex_id, sector_count=len(_sector_angles(design, vertex_id)))
        }.values(),
        key=lambda e: e.id,
    )
    if not edges:
        return 0.0, np.zeros(0), ""
    edge_index = {edge.id: idx for idx, edge in enumerate(edges)}
    drive = next((edge for edge in edges if "axial" in edge.meta.get("miura_edge_family", "")), edges[0])
    free_edges = [edge for edge in edges if edge.id != drive.id]

    def unpack(free: np.ndarray) -> np.ndarray:
        rho = np.zeros(len(edges))
        for edge, val in zip(free_edges, free):
            rho[edge_index[edge.id]] = val
        rho[edge_index[drive.id]] = drive_angle_rad
        return rho

    def residual(free: np.ndarray) -> np.ndarray:
        return _closure_residual_vector(design, unpack(free), edge_index, vertices)

    starts = [np.zeros(len(free_edges))]
    if len(free_edges) <= 8:
        rng = np.random.default_rng(17)
        for scale in [0.05, 0.2]:
            starts.append(rng.normal(0.0, scale, len(free_edges)))
    best: tuple[float, np.ndarray] | None = None
    for start in starts:
        sol = least_squares(residual, start, xtol=1e-10, ftol=1e-10, gtol=1e-10, max_nfev=800)
        rms = float(np.sqrt(np.mean(sol.fun**2)))
        if best is None or rms < best[0]:
            best = (rms, sol.x)
    assert best is not None
    return best[0], best[1], drive.id


def _vertex_closure(design: Design, *, drive_angle_rad: float) -> dict[str, Any]:
    vertices = _internal_vertices(design)
    rms, _, drive = _solve_closure(design, vertices, drive_angle_rad)
    per_vertex = []
    for vertex_id in vertices:
        v_rms, _, _ = _solve_closure(design, [vertex_id], drive_angle_rad)
        per_vertex.append({"vertex": vertex_id, "rms": v_rms})
    return {
        "status": "warn" if rms > FRUSTRATION_FLOOR else "pass",
        "drive_edge": drive,
        "drive_angle_rad": drive_angle_rad,
        "rms_residual": rms,
        "absolute_min_residual": FRUSTRATION_FLOOR,
        "per_vertex_rms": per_vertex,
    }


def _drop_one_vertex(design: Design, *, drive_angle_rad: float) -> dict[str, Any]:
    vertices = _internal_vertices(design)
    base, _, _ = _solve_closure(design, vertices, drive_angle_rad)
    drops = []
    for vertex_id in vertices:
        keep = [v for v in vertices if v != vertex_id]
        rms, _, _ = _solve_closure(design, keep, drive_angle_rad)
        reduction = max(0.0, base - rms)
        drops.append(
            {
                "dropped_vertex": vertex_id,
                "rms": rms,
                "residual_reduction": reduction,
                "sensitivity": "high" if reduction > max(base * 0.5, FRUSTRATION_FLOOR) else None,
            }
        )
    most = _most_sensitive_drop({"drops": drops})
    return {
        "status": "pass",
        "baseline_rms": base,
        "frustration_floor": FRUSTRATION_FLOOR,
        "most_sensitive_drop_vertex": most["dropped_vertex"] if most else None,
        "drops": drops,
    }


def _most_sensitive_drop(drop: dict[str, Any]) -> dict[str, Any] | None:
    candidates = [row for row in drop["drops"] if row["residual_reduction"] >= FRUSTRATION_FLOOR]
    if not candidates:
        return None
    return max(candidates, key=lambda row: row["residual_reduction"])


def _mesh_quality(design: Design) -> dict[str, Any]:
    coords = _coords(design)
    min_angle = 180.0
    max_aspect = 0.0
    slivers = []
    for face in design.faces:
        pts = [coords[v] for v in face.vertices]
        lengths = [float(np.linalg.norm(a - b)) for a, b in zip(pts, pts[1:] + pts[:1])]
        if min(lengths) <= 1e-12:
            slivers.append(face.id)
            continue
        max_aspect = max(max_aspect, max(lengths) / min(lengths))
        for i in range(len(pts)):
            a = pts[i - 1] - pts[i]
            b = pts[(i + 1) % len(pts)] - pts[i]
            cosang = float(np.dot(a, b) / max(np.linalg.norm(a) * np.linalg.norm(b), 1e-12))
            min_angle = min(min_angle, math.degrees(math.acos(max(-1.0, min(1.0, cosang)))))
    return {
        "status": "warn" if slivers or min_angle < 5.0 else "pass",
        "min_face_angle_deg": min_angle,
        "max_aspect_ratio": max_aspect,
        "sliver_faces": slivers,
    }


def _simulation_hinges(design: Design) -> dict[str, Any]:
    manufacturing = sum(1 for edge in design.edges if edge.is_manufacturing_crease)
    simulation = sum(1 for edge in design.edges if edge.is_simulation_hinge)
    panel = sum(1 for edge in design.edges if edge.role == "simulation_panel_hinge")
    return {
        "status": "pass",
        "manufacturing_creases": manufacturing,
        "simulation_hinges": simulation,
        "panel_hinges": panel,
    }


def topology_integrity(design: Design) -> dict[str, Any]:
    coords = _coords(design)
    edge_by_key: dict[tuple[str, str], Edge] = {}
    duplicate_edges = []
    for edge in design.edges:
        key = edge.key()
        if key in edge_by_key:
            duplicate_edges.append({"edge": edge.id, "duplicates": edge_by_key[key].id, "vertices": list(key)})
        else:
            edge_by_key[key] = edge

    face_edge_counts = {edge.id: 0 for edge in design.edges}
    vertex_face_counts = {vertex.id: 0 for vertex in design.vertices}
    missing_face_edges = []
    inconsistent_boundaries = []
    signed_area_failures = []
    boundary_segments = []

    for face in design.faces:
        unknown = [vertex_id for vertex_id in face.vertices if vertex_id not in coords]
        repeated = sorted({vertex_id for vertex_id in face.vertices if face.vertices.count(vertex_id) > 1})
        if len(face.vertices) < 3 or unknown or repeated:
            inconsistent_boundaries.append(
                {"face": face.id, "vertex_count": len(face.vertices), "unknown_vertices": unknown, "repeated_vertices": repeated}
            )
            continue
        for vertex_id in face.vertices:
            vertex_face_counts[vertex_id] += 1
        area = _signed_area([coords[vertex_id] for vertex_id in face.vertices])
        if abs(area) <= 1e-9:
            signed_area_failures.append({"face": face.id, "signed_area": area})
        for a, b in zip(face.vertices, face.vertices[1:] + face.vertices[:1]):
            key = tuple(sorted((a, b)))
            edge = edge_by_key.get(key)
            if edge is None:
                missing_face_edges.append({"face": face.id, "edge_vertices": [a, b]})
            else:
                face_edge_counts[edge.id] += 1
                boundary_segments.append({"face": face.id, "edge": edge.id, "vertices": [a, b]})

    edge_in_no_face = [
        {"edge": edge.id, "vertices": list(edge.vertices), "role": edge.role}
        for edge in design.edges
        if face_edge_counts.get(edge.id, 0) == 0
    ]
    segment_intersections = _segment_intersections(design, boundary_segments)
    weld_consistency = _weld_consistency(design, face_edge_counts, vertex_face_counts)

    checks = {
        "missing_face_edges": {"status": "pass" if not missing_face_edges else "fail", "items": missing_face_edges},
        "edge_in_no_face": {"status": "pass" if not edge_in_no_face else "fail", "items": edge_in_no_face},
        "duplicate_edges": {"status": "pass" if not duplicate_edges else "fail", "items": duplicate_edges},
        "inconsistent_face_boundary": {
            "status": "pass" if not inconsistent_boundaries else "fail",
            "items": inconsistent_boundaries,
        },
        "signed_area": {"status": "pass" if not signed_area_failures else "fail", "items": signed_area_failures},
        "segment_intersection": {
            "status": "pass" if not segment_intersections else "fail",
            "items": segment_intersections,
        },
        "weld_consistency": weld_consistency,
    }
    status = "pass" if all(check["status"] == "pass" for check in checks.values()) else "fail"
    return {
        "status": status,
        "checks": checks,
        "face_edge_incidence": face_edge_counts,
        "vertex_face_incidence": vertex_face_counts,
    }


def _physical_closure(design: Design, topology: dict[str, Any] | None = None) -> dict[str, Any]:
    if topology is None:
        topology = topology_integrity(design)
    if design.topology.get("ptd_constraints") and not design.topology.get("weld_pairs"):
        return {
            "status": "pass",
            "mode": "ptd_trivial_no_cut",
            "orphan_cut_edges": 0,
            "floating_cut_endpoints": 0,
            "residual_internal_free_slits": 0,
        }
    face_counts = topology["face_edge_incidence"]
    vertex_counts = topology["vertex_face_incidence"]
    tuck_seams = {
        edge_id
        for constraint in design.topology.get("tuck_constraints", [])
        for edge_id in constraint.get("seam_legs", [])
    }
    welded = {
        edge_id
        for weld in design.topology.get("weld_pairs", [])
        for edge_id in [weld.get("edge_a"), weld.get("edge_b")]
        if edge_id
    }
    cut_edges = [edge for edge in design.edges if edge.role == "wedge_cut" or edge.meta.get("is_cut") is True]
    orphan_cut_edges = [
        edge.id
        for edge in cut_edges
        if edge.id not in welded and edge.role != "boundary_or_cut" and face_counts.get(edge.id, 0) == 0
    ]
    floating_cut_endpoints = sorted(
        {
            vertex_id
            for edge in cut_edges
            for vertex_id in edge.vertices
            if vertex_counts.get(vertex_id, 0) == 0
        }
    )
    residual_internal_free_slits = [
        edge.id
        for edge in design.edges
        if edge.role in {"tuck_seam", "dart_leg"}
        and edge.id not in tuck_seams
        and edge.meta.get("seam_side") is not None
    ]
    status = "pass" if not orphan_cut_edges and not floating_cut_endpoints and not residual_internal_free_slits else "fail"
    return {
        "status": status,
        "mode": "cut_graph",
        "orphan_cut_edges": orphan_cut_edges,
        "floating_cut_endpoints": floating_cut_endpoints,
        "residual_internal_free_slits": residual_internal_free_slits,
        "notes": ["No unpaired internal slit endpoints are allowed in the printable paper model."],
    }


def _effective_sector_sum(design: Design) -> dict[str, Any]:
    if any(defect.get("type") == "ptd" for defect in design.semantics.get("defects", [])):
        return {"status": "not_applicable", "value_deg": None, "reason": "PTD is not a cone angle-deficit operator"}
    rows = []
    for constraint in design.topology.get("tuck_constraints", []):
        vertex_id = constraint["vertex"]
        value = sum(math.degrees(angle) for angle in _sector_angles(design, vertex_id))
        realized = _tuck_realized_beta(design, constraint)
        rows.append(
            {
                "vertex": vertex_id,
                "operator": "tucked_beta_defect",
                "status": "pass" if abs(value - (360.0 - realized)) <= 1e-6 else "fail",
                "effective_sector_sum_deg": value,
                "realized_beta_deg": realized,
                "method": "visible faces excluding hidden_tuck_layer, reconstructed from geometry.faces + topology.tuck_constraints",
            }
        )
    if not rows:
        return {"status": "not_applicable", "rows": []}
    status = "pass" if all(row["status"] in {"pass", "not_applicable"} for row in rows) else "fail"
    return {"status": status, "rows": rows}


def _tuck_realized_beta(design: Design, constraint: dict[str, Any]) -> float:
    coords = _coords(design)
    t_id, b_id, p_id = constraint["tuck_polygon"]
    t = coords[t_id]
    b = coords[b_id]
    p = coords[p_id]
    denom = max(float(np.linalg.norm(b - t) * np.linalg.norm(p - t)), 1e-12)
    cosang = float(np.dot(b - t, p - t) / denom)
    return math.degrees(math.acos(max(-1.0, min(1.0, cosang))))


def _layer_overlap(design: Design) -> dict[str, Any]:
    hidden = [face for face in design.faces if face.role == "hidden_tuck_layer" or face.meta.get("intentional_overlap")]
    orders = design.topology.get("layer_order", [])
    if not hidden and not orders:
        return {"status": "not_applicable", "intentional_overlaps": [], "undeclared_overlaps": []}
    declared = {tuple(order.get("polygon", [])) for order in orders if order.get("scope") == "intentional_tuck_overlap"}
    intentional = []
    undeclared = []
    for face in hidden:
        polygon = tuple(face.vertices)
        if polygon in declared:
            intentional.append({"face": face.id, "polygon": list(polygon), "layer_order": "declared"})
        else:
            undeclared.append({"face": face.id, "polygon": list(polygon)})
    return {
        "status": "intentional" if intentional and not undeclared else "fail",
        "intentional_overlaps": intentional,
        "undeclared_overlaps": undeclared,
    }


def _local_lock_operator_realized(
    design: Design,
    physical: dict[str, Any],
    effective: dict[str, Any],
    layer_overlap: dict[str, Any],
) -> dict[str, Any]:
    if design.topology.get("tuck_constraints"):
        rows = effective.get("rows", [])
        return {
            "status": "pass"
            if physical["status"] == "pass"
            and effective["status"] == "pass"
            and layer_overlap["status"] == "intentional"
            and rows
            else "fail",
            "operator": "tucked_beta_defect",
            "physical_closure": physical["status"],
            "effective_sector_sum": effective,
            "layer_overlap": layer_overlap["status"],
            "tuck_constraints": len(design.topology.get("tuck_constraints", [])),
        }
    if design.topology.get("ptd_constraints"):
        constraint = design.topology["ptd_constraints"][0]
        return {
            "status": "pass" if physical["status"] == "pass" and constraint.get("affected_edges") else "fail",
            "operator": "ptd",
            "physical_closure": physical["status"],
            "inverted_edges": constraint.get("affected_edges", []),
            "effective_sector_sum": "not_applicable",
        }
    return {"status": "not_applicable", "operator": None}


def _self_intersection(design: Design, topology: dict[str, Any] | None = None) -> dict[str, Any]:
    if topology is None:
        topology = topology_integrity(design)
    intersections = topology["checks"]["segment_intersection"]["items"]
    return {
        "status": "pass" if not intersections else "fail",
        "intersections": intersections,
        "method": "2D face-boundary segment intersection excluding adjacent/shared-endpoint segments",
    }


def _signed_area(points: list[np.ndarray]) -> float:
    area = 0.0
    for a, b in zip(points, points[1:] + points[:1]):
        area += float(a[0] * b[1] - b[0] * a[1])
    return 0.5 * area


def _segment_intersections(design: Design, boundary_segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    coords = _coords(design)
    intersections = []
    for idx, first in enumerate(boundary_segments):
        a, b = first["vertices"]
        p1, p2 = coords[a], coords[b]
        for second in boundary_segments[idx + 1 :]:
            c, d = second["vertices"]
            if len({a, b, c, d}) < 4:
                continue
            if first["edge"] == second["edge"]:
                continue
            q1, q2 = coords[c], coords[d]
            if _segments_intersect(p1, p2, q1, q2):
                intersections.append(
                    {
                        "edge_a": first["edge"],
                        "edge_b": second["edge"],
                        "face_a": first["face"],
                        "face_b": second["face"],
                        "vertices_a": [a, b],
                        "vertices_b": [c, d],
                    }
                )
    return intersections


def _segments_intersect(a: np.ndarray, b: np.ndarray, c: np.ndarray, d: np.ndarray) -> bool:
    eps = 1e-9

    def orient(p: np.ndarray, q: np.ndarray, r: np.ndarray) -> float:
        return float((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))

    def on_segment(p: np.ndarray, q: np.ndarray, r: np.ndarray) -> bool:
        return (
            min(p[0], r[0]) - eps <= q[0] <= max(p[0], r[0]) + eps
            and min(p[1], r[1]) - eps <= q[1] <= max(p[1], r[1]) + eps
        )

    o1 = orient(a, b, c)
    o2 = orient(a, b, d)
    o3 = orient(c, d, a)
    o4 = orient(c, d, b)
    if o1 * o2 < -eps and o3 * o4 < -eps:
        return True
    return (
        abs(o1) <= eps
        and on_segment(a, c, b)
        or abs(o2) <= eps
        and on_segment(a, d, b)
        or abs(o3) <= eps
        and on_segment(c, a, d)
        or abs(o4) <= eps
        and on_segment(c, b, d)
    )


def _weld_consistency(
    design: Design,
    face_edge_counts: dict[str, int],
    vertex_face_counts: dict[str, int],
) -> dict[str, Any]:
    failures = []
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") != "wedge_join":
            continue
        try:
            edge_a = design.edge(weld["edge_a"])
            edge_b = design.edge(weld["edge_b"])
        except KeyError as exc:
            failures.append({"weld": weld.get("id"), "reason": f"missing edge {exc}"})
            continue
        vertex = weld.get("vertex")
        if vertex not in edge_a.vertices or vertex not in edge_b.vertices:
            failures.append({"weld": weld.get("id"), "reason": "cut edges do not share defect vertex"})
            continue
        opposite = [
            edge_a.vertices[1] if edge_a.vertices[0] == vertex else edge_a.vertices[0],
            edge_b.vertices[1] if edge_b.vertices[0] == vertex else edge_b.vertices[0],
        ]
        if list(weld.get("opposite_endpoints", [])) != opposite:
            failures.append(
                {
                    "weld": weld.get("id"),
                    "reason": "opposite_endpoints mismatch",
                    "expected": opposite,
                    "actual": weld.get("opposite_endpoints", []),
                }
            )
        if face_edge_counts.get(edge_a.id, 0) < 1 or face_edge_counts.get(edge_b.id, 0) < 1:
            failures.append({"weld": weld.get("id"), "reason": "weld cut edge is not used by any face"})
        if vertex_face_counts.get(opposite[0], 0) < 1 or vertex_face_counts.get(opposite[1], 0) < 1:
            failures.append({"weld": weld.get("id"), "reason": "weld endpoint is not on material boundary"})
        coords = _coords(design)
        len_a = float(np.linalg.norm(coords[edge_a.vertices[0]] - coords[edge_a.vertices[1]]))
        len_b = float(np.linalg.norm(coords[edge_b.vertices[0]] - coords[edge_b.vertices[1]]))
        if abs(len_a - len_b) > 1e-6:
            failures.append(
                {"weld": weld.get("id"), "reason": "weld edge length mismatch", "edge_a_length": len_a, "edge_b_length": len_b}
            )
        if edge_a.is_manufacturing_crease or edge_a.is_simulation_hinge or edge_b.is_manufacturing_crease or edge_b.is_simulation_hinge:
            failures.append({"weld": weld.get("id"), "reason": "wedge cut edges must not be manufacturing creases or simulation hinges"})
    return {"status": "pass" if not failures else "fail", "items": failures}


def _max_angle_error(diag: dict[str, Any]) -> float:
    return float(diag["checks"]["kawasaki"].get("max_angle_error_deg", 0.0))


def _drop_reduction(drop: dict[str, Any], vertex_id: str) -> float:
    for row in drop["drops"]:
        if row["dropped_vertex"] == vertex_id:
            return float(row["residual_reduction"])
    return 0.0


def _edge_by_key(design: Design) -> dict[tuple[str, str], Edge]:
    return {edge.key(): edge for edge in design.edges}


def _mv_inversion_report(baseline: Design, ptd: Design, target_vertex: str) -> dict[str, Any]:
    baseline_edges = {
        edge.key(): edge
        for edge in baseline.incident_edges(target_vertex)
        if edge.assignment in {"M", "V"}
    }
    ptd_edges = _edge_by_key(ptd)
    rows = []
    inverted = 0
    failures = []
    for key, base_edge in baseline_edges.items():
        ptd_edge = ptd_edges.get(key)
        expected = "V" if base_edge.assignment == "M" else "M"
        actual = ptd_edge.assignment if ptd_edge is not None else None
        ok = actual == expected
        inverted += 1 if ok else 0
        if not ok:
            failures.append({"edge_vertices": list(key), "baseline": base_edge.assignment, "expected": expected, "actual": actual})
        rows.append(
            {
                "edge": ptd_edge.id if ptd_edge is not None else None,
                "edge_vertices": list(key),
                "baseline": base_edge.assignment,
                "ptd": actual,
                "inverted": ok,
            }
        )
    return {
        "status": "pass" if baseline_edges and not failures else "fail",
        "target_vertex": target_vertex,
        "incident_mv_baseline_count": len(baseline_edges),
        "inverted_count": inverted,
        "failed_count": len(failures),
        "flips": rows,
        "failures": failures,
    }


def _geometry_topology_delta(baseline: Design, ptd: Design) -> dict[str, Any]:
    b_vertices = {vertex.id: vertex.coord for vertex in baseline.vertices}
    x_vertices = {vertex.id: vertex.coord for vertex in ptd.vertices}
    b_faces = {face.id: list(face.vertices) for face in baseline.faces}
    x_faces = {face.id: list(face.vertices) for face in ptd.faces}
    missing_vertices = sorted(set(b_vertices) ^ set(x_vertices))
    moved_vertices = sorted(
        vertex_id
        for vertex_id in set(b_vertices) & set(x_vertices)
        if any(abs(a - b) > 1e-9 for a, b in zip(b_vertices[vertex_id], x_vertices[vertex_id]))
    )
    face_id_delta = sorted(set(b_faces) ^ set(x_faces))
    changed_faces = sorted(
        face_id for face_id in set(b_faces) & set(x_faces) if b_faces[face_id] != x_faces[face_id]
    )
    return {
        "status": "pass" if not missing_vertices and not moved_vertices and not face_id_delta and not changed_faces else "fail",
        "vertex_id_delta": missing_vertices,
        "moved_vertices": moved_vertices,
        "face_id_delta": face_id_delta,
        "changed_faces": changed_faces,
    }
