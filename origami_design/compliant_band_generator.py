from __future__ import annotations

import json
import math
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Sequence

import numpy as np
from scipy.optimize import minimize

from origami_design.compliant_crease import (
    LOAD_NODES_ZF_EXAMPLE01,
    SUPPORT_NODES_ZF_EXAMPLE01,
    ZF_EXAMPLE01_PRESET,
    CompliantCreaseModel,
    CompliantCreasePreset,
    build_zf_example01_compliant_model,
    compile_compliant_design,
    compile_compliant_panels,
    energy_components,
    serialize_compliant_model,
    solve_release_retention,
    spr_theta,
    with_crease_representation,
)
from origami_design.model import Design, Edge, Face, Vertex
from origami_design.operators import make_miura_sheet
from scripts.bar_hinge_static import Bar, BarHingeModel, Hinge, signed_dihedral
from scripts.compile_to_bar_hinge import compile_design


ZF_STEP3_ANCHOR = {
    "source": "runs/tmp_bl_zf_step2_20260612-1933/zf_step3_release_retention.json",
    "retained_fraction": 0.781494195005439,
    "released_max_bar_strain": 0.003036351788942778,
    "reverse_barrier_from_released_state": 0.2494880717969157,
    "bistable_positive": True,
    "worker_retained_fraction_basis": 0.764,
    "python_step3_acceptance_abs_tol": 0.02,
}


@dataclass(frozen=True)
class BandBuild:
    source_design: Design
    one_ring_design: Design
    target_vertex_id: str
    p_rest: float
    embedding_mm: dict[str, list[float]]
    compliant_model: CompliantCreaseModel
    compliant_payload: dict[str, Any]
    active_edge_ids: list[str]
    weld_records: list[dict[str, Any]]
    validation: dict[str, Any]


def _json_default(value: Any) -> Any:
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.floating):
        return float(value)
    raise TypeError(f"unsupported JSON value {type(value)!r}")


def write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False, default=_json_default) + "\n")


def build_zf_generic_model(
    preset: CompliantCreasePreset = ZF_EXAMPLE01_PRESET,
) -> CompliantCreaseModel:
    """Regenerate the ZF positive control through the generic panel compiler."""

    reference = build_zf_example01_compliant_model()
    return compile_compliant_panels(
        node0=reference.node0,
        panel0=reference.panel0,
        compliant_old_crease_indices=reference.active_old_crease_indices(),
        old_node_ids=reference.old_node_ids,
        old_crease_ids=reference.old_crease_ids,
        preset=preset,
        source={
            **reference.source,
            "generator": "origami_design.compliant_band_generator.build_zf_generic_model",
            "positive_control": "ZF Example01 through generic compliant band route",
        },
        source_units=reference.source_units,
    )


def assert_spring_rest_angles_from_geometry(
    model: CompliantCreaseModel,
    *,
    atol: float = 1.0e-12,
) -> dict[str, Any]:
    measured = spr_theta(model.new_node, model.spr_ijkl)[1:]
    diff = np.abs(measured - model.spr_rest)
    active = [idx for idx, row in enumerate(model.spr_ijkl) if row[0] != 0]
    max_abs = float(np.max(diff[active])) if active else 0.0
    if max_abs > atol:
        raise AssertionError(f"spring rest angles do not match geometry: max_abs={max_abs:.6g}")
    return {"checked_springs": len(active), "max_abs_rad": max_abs, "pass": True}


def compliant_integrity_gate(
    model: CompliantCreaseModel,
    *,
    duplicate_tol: float = 1.0e-12,
    rest_energy_tol: float = 1.0e-16,
) -> dict[str, Any]:
    edge_counts: dict[tuple[int, int], int] = {}
    for tri in model.new_panel:
        for a, b in zip(tri, [*tri[1:], tri[0]], strict=True):
            key = tuple(sorted((int(a - 1), int(b - 1))))
            edge_counts[key] = edge_counts.get(key, 0) + 1
    overused = [
        {"edge": list(edge), "face_count": count}
        for edge, count in sorted(edge_counts.items())
        if count > 2
    ]
    duplicate_pairs = []
    for i in range(model.node_count):
        for j in range(i + 1, model.node_count):
            gap = float(np.linalg.norm(model.new_node[i] - model.new_node[j]))
            if gap < duplicate_tol:
                duplicate_pairs.append({"nodes": [i, j], "gap": gap})
    energy = energy_components(model.new_node, model)
    spring_gate = assert_spring_rest_angles_from_geometry(model)
    euler = int(model.node_count - len(edge_counts) + len(model.new_panel))
    passed = (
        not overused
        and not duplicate_pairs
        and abs(float(energy["total"])) <= rest_energy_tol
        and bool(spring_gate["pass"])
    )
    return {
        "node_count": model.node_count,
        "unique_triangle_edges": len(edge_counts),
        "triangle_count": len(model.new_panel),
        "euler_characteristic": euler,
        "boundary_edge_count": sum(1 for count in edge_counts.values() if count == 1),
        "internal_edge_count": sum(1 for count in edge_counts.values() if count == 2),
        "overused_edges": overused,
        "duplicate_pairs": duplicate_pairs,
        "rest_energy": energy,
        "spring_rest_gate": spring_gate,
        "pass": passed,
    }


def run_zf_pc1() -> dict[str, Any]:
    generic = build_zf_generic_model()
    reference = build_zf_example01_compliant_model()
    checks = {
        "counts_match": generic.count_summary() == reference.count_summary(),
        "node0_match": bool(np.allclose(generic.node0, reference.node0, atol=0.0, rtol=0.0)),
        "new_node_match": bool(np.allclose(generic.new_node, reference.new_node, atol=1.0e-14, rtol=0.0)),
        "bar_connect_match": generic.bar_connect == reference.bar_connect,
        "bar_type_match": generic.bar_type == reference.bar_type,
        "spr_ijkl_match": generic.spr_ijkl == reference.spr_ijkl,
        "spr_rest_match": bool(np.allclose(generic.spr_rest, reference.spr_rest, atol=1.0e-14, rtol=0.0)),
        "bar_length_match": bool(np.allclose(generic.bar_length, reference.bar_length, atol=1.0e-14, rtol=0.0)),
        "integrity": compliant_integrity_gate(generic),
    }
    passed = all(value for key, value in checks.items() if key != "integrity") and checks["integrity"]["pass"]
    if not passed:
        raise AssertionError(f"ZF PC-1 failed: {checks}")
    return {
        "schema": "compliant_band_pc1_v1",
        "route": "generic compile_compliant_panels over ZF one-ring input",
        "reference": "build_zf_example01_compliant_model",
        "checks": checks,
        "counts": generic.count_summary(),
        "pass": True,
    }


def run_zf_endpoint_gate() -> dict[str, Any]:
    model = build_zf_generic_model()
    result = solve_release_retention(
        model,
        support_nodes=SUPPORT_NODES_ZF_EXAMPLE01,
        load_nodes=LOAD_NODES_ZF_EXAMPLE01,
        push_targets=[0.0],
        push_maxiter=10,
        release_maxiter=10,
    )
    classification = result["classification"]
    passed = (
        abs(float(result["released_state"]["mean_load_node_delta_z"])) < 1.0e-12
        and not classification["displacement_snap_signature"]
        and not classification["bistable_positive"]
    )
    if not passed:
        raise AssertionError(f"push=0 endpoint gate failed: {classification}")
    return {
        "schema": "compliant_band_endpoint_gate_v1",
        "push_targets_delta_z_m": [0.0],
        "released_mean_delta_z_m": result["released_state"]["mean_load_node_delta_z"],
        "classification": classification,
        "pass": True,
    }


def run_zf_pc2_heavy() -> dict[str, Any]:
    model = build_zf_generic_model()
    result = solve_release_retention(
        model,
        support_nodes=SUPPORT_NODES_ZF_EXAMPLE01,
        load_nodes=LOAD_NODES_ZF_EXAMPLE01,
        push_targets=[0.0, 0.003, 0.006, 0.009, 0.012, 0.015, 0.018],
        push_maxiter=600,
        release_maxiter=3000,
    )
    retained = float(result["released_state"]["retained_fraction_of_final_push"])
    strain = float(result["released_state"]["energy"]["max_bar_strain"])
    reverse = float(result["barrier_diagnostics"]["reverse_barrier_from_released_state"])
    passed = (
        abs(retained - ZF_STEP3_ANCHOR["retained_fraction"]) <= ZF_STEP3_ANCHOR["python_step3_acceptance_abs_tol"]
        and strain < 1.0e-2
        and reverse > 0.0
        and bool(result["classification"]["bistable_positive"])
    )
    result["pc2_gate"] = {
        "basis": "python_step3_path",
        "anchor": ZF_STEP3_ANCHOR,
        "pass": passed,
    }
    if not passed:
        raise AssertionError(f"ZF PC-2 failed: {result['pc2_gate']}")
    return result


def classify_miura_hinge_families(design: Design, model: BarHingeModel) -> list[str]:
    families = []
    for hinge in model.hinges:
        if hinge.kind == "facet_bend":
            families.append("facet")
            continue
        source = hinge.source
        if not source.startswith("fold_edge:"):
            families.append("unknown")
            continue
        edge_index = int(source.split(":", 1)[1])
        families.append(str(design.edges[edge_index].meta.get("miura_edge_family", "unknown")))
    return families


def _generation_model(base: BarHingeModel, families: Sequence[str], p: float) -> BarHingeModel:
    hinges = []
    for hinge, family in zip(base.hinges, families, strict=True):
        if family == "axial":
            hinges.append(replace(hinge, rest_angle=hinge.rest_angle * p, stiffness=80.0))
        elif family == "zigzag":
            hinges.append(replace(hinge, rest_angle=0.0, stiffness=1.0e-3))
        else:
            hinges.append(replace(hinge, rest_angle=0.0, stiffness=30.0))
    return BarHingeModel(
        positions0=base.positions0,
        original_positions=base.original_positions,
        original_to_canonical=base.original_to_canonical,
        bars=base.bars,
        hinges=hinges,
        triangles=base.triangles,
        weld_pairs=base.weld_pairs,
        preweld_gaps=base.preweld_gaps,
        metadata={**base.metadata, "fk_generation_p": float(p)},
    )


def miura_fk_embedding(
    design: Design,
    *,
    p_rest: float,
    step: float = 0.05,
    maxiter: int = 140,
) -> tuple[dict[str, list[float]], dict[str, Any]]:
    compiled = compile_design(
        design,
        fold_angle_scale=178.0 / 180.0,
        axial_stiffness=30.0,
        crease_stiffness=0.9,
        facet_stiffness=0.9,
    )
    base = compiled.model
    families = classify_miura_hinge_families(design, base)
    positions = base.positions0.copy()
    rows = []
    if p_rest > 1.0e-8:
        steps = max(1, int(math.ceil(abs(float(p_rest)) / step)))
        for step_index in range(1, steps + 1):
            p = float(p_rest) * step_index / steps
            result = _generation_model(base, families, p).solve(
                initial_positions=positions,
                fixed_nodes=[0],
                maxiter=maxiter,
                tolerance=1.0e-10,
            )
            positions = result.positions
            rows.append(
                {
                    "step": step_index,
                    "p": p,
                    "success": bool(result.success),
                    "energy": float(result.energy),
                    "max_bar_strain": float(result.max_bar_strain),
                    "iterations": int(result.iterations),
                }
            )
    embedding = {
        vertex.id: [float(v) for v in positions[compiled.vertex_index[vertex.id]]]
        for vertex in design.vertices
    }
    folded = base.copy_with_hinge_rest_from_positions(positions)
    hinge_rows = []
    for family, row in zip(families, folded.hinge_angle_rows(positions), strict=True):
        if family != "facet":
            hinge_rows.append({**row, "family": family})
    diagnostics = {
        "schema": "miura_fk_embedding_v1",
        "p_rest": float(p_rest),
        "route": "axial-led incremental relaxation from MIURA_FK_SCHEDULE_SPEC",
        "rows": rows,
        "z_range": [float(np.min(positions[:, 2])), float(np.max(positions[:, 2]))],
        "hinge_rows": hinge_rows,
        "pass": all(row["success"] for row in rows) if rows else True,
    }
    return embedding, diagnostics


def one_ring_cutout_design(source: Design, target_vertex_id: str) -> Design:
    adjacent_faces = [face for face in source.faces if target_vertex_id in face.vertices]
    if len(adjacent_faces) != 4:
        raise ValueError(f"{target_vertex_id} should have exactly 4 adjacent faces, got {len(adjacent_faces)}")
    selected_vertex_ids = {vertex_id for face in adjacent_faces for vertex_id in face.vertices}
    selected_vertices = [
        Vertex(
            vertex.id,
            vertex.coord,
            {
                **vertex.meta,
                "source_sheet_vertex_id": vertex.id,
                "cutout_role": "center" if vertex.id == target_vertex_id else "one_ring",
            },
        )
        for vertex in source.vertices
        if vertex.id in selected_vertex_ids
    ]
    face_edge_keys = {
        tuple(sorted((str(a), str(b))))
        for face in adjacent_faces
        for a, b in zip(face.vertices, [*face.vertices[1:], face.vertices[0]], strict=True)
    }
    selected_edges = []
    central_edges = []
    for edge in source.edges:
        if edge.key() not in face_edge_keys:
            continue
        central = target_vertex_id in edge.vertices and edge.assignment in {"M", "V"}
        assignment = edge.assignment if central else "B"
        selected_edges.append(
            Edge(
                id=edge.id,
                vertices=edge.vertices,
                assignment=assignment,
                target_fold_angle_deg=edge.target_fold_angle_deg if central else 0.0,
                role="soft_hinge" if central else "boundary_or_cut",
                is_manufacturing_crease=central,
                is_simulation_hinge=central,
                k_crease=edge.k_crease if central else None,
                k_panel=edge.k_panel,
                meta={
                    **edge.meta,
                    "source_sheet_edge_id": edge.id,
                    "source_sheet_assignment": edge.assignment,
                    "cutout_role": "central_crease" if central else "cut_boundary",
                },
            )
        )
        if central:
            central_edges.append(
                {
                    "source_edge_id": edge.id,
                    "vertices": list(edge.vertices),
                    "family": edge.meta.get("miura_edge_family"),
                    "assignment": edge.assignment,
                    "target_fold_angle_deg": edge.target_fold_angle_deg,
                }
            )
    selected_faces = [
        Face(
            face.id,
            list(face.vertices),
            face.role,
            {
                **face.meta,
                "source_sheet_face_id": face.id,
                "cutout_role": "adjacent_quad_face",
            },
        )
        for face in adjacent_faces
    ]
    params = {
        "target_vertex_id": target_vertex_id,
        "selected_face_ids": [face.id for face in adjacent_faces],
        "central_creases": central_edges,
        "perimeter_edges_are_cut_boundaries": True,
    }
    return Design(
        design_id=f"{source.design_id}_{target_vertex_id}_compliant_band_cutout",
        title=f"Miura sheet one-ring compliant band cutout at {target_vertex_id}",
        units=source.units,
        source={
            "created_by": "compliant_band_generator",
            "base_pattern": {"type": "MiuraSheetOneRingCompliantBandCutout", "params": params},
        },
        vertices=selected_vertices,
        edges=selected_edges,
        faces=selected_faces,
        semantics={"regions": [], "defects": [], "selections": [], "source_sheet_cutout": params},
        topology={"weld_pairs": []},
        materials=source.materials,
        operators=[{"op": "MiuraSheetOneRingCompliantBandCutout", "params": params}],
    )


def _expected_miura_sign(edge: Edge) -> int:
    family = edge.meta.get("miura_edge_family")
    if family == "axial":
        return 1 if edge.assignment == "V" else -1
    if family == "zigzag":
        return -1 if edge.assignment == "V" else 1
    raise ValueError(f"unknown Miura family for {edge.id}: {family!r}")


def miura_sign_gate(
    design: Design,
    embedding_mm: dict[str, Sequence[float]],
    *,
    target_vertex_id: str,
) -> dict[str, Any]:
    compiled = compile_design(
        design,
        embedding=embedding_mm,
        fold_angle_scale=178.0 / 180.0,
        axial_stiffness=30.0,
        crease_stiffness=0.9,
        facet_stiffness=0.9,
    )
    rows = []
    by_source = {
        int(hinge.source.split(":", 1)[1]): hinge
        for hinge in compiled.model.hinges
        if hinge.kind != "facet_bend" and hinge.source.startswith("fold_edge:")
    }
    positions = compiled.model.positions0
    for edge_index, edge in enumerate(design.edges):
        if target_vertex_id not in edge.vertices or not edge.is_manufacturing_crease:
            continue
        hinge = by_source[edge_index]
        theta = signed_dihedral(positions, hinge.face_a, hinge.face_b, hinge.edge)
        expected = _expected_miura_sign(edge)
        actual = 1 if theta > 0.0 else -1 if theta < 0.0 else 0
        rows.append(
            {
                "edge_id": edge.id,
                "family": edge.meta.get("miura_edge_family"),
                "assignment": edge.assignment,
                "theta_deg": float(math.degrees(theta)),
                "expected_sign": expected,
                "actual_sign": actual,
                "pass": actual == expected,
            }
        )
    passed = all(row["pass"] for row in rows) and len(rows) == 4
    if not passed:
        raise AssertionError(f"Miura sign gate failed: {rows}")
    return {"schema": "miura_compliant_band_sign_gate_v1", "rows": rows, "pass": True}


def weld_records_for_band(
    *,
    source_design: Design,
    source_embedding_mm: dict[str, Sequence[float]],
    one_ring: Design,
    target_vertex_id: str,
    compliant_model: CompliantCreaseModel,
    tolerance_m: float = 1.0e-9,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    source_index = {vertex.id: index for index, vertex in enumerate(source_design.vertices)}
    records: list[dict[str, Any]] = []
    gaps = []
    for new_index, old_node in enumerate(compliant_model.new_node2old_node):
        if old_node <= 0:
            continue
        old_id = compliant_model.old_node_ids[old_node - 1]
        if old_id == target_vertex_id:
            continue
        sheet_pos_m = np.asarray(source_embedding_mm[old_id], dtype=float) * 1.0e-3
        band_pos_m = compliant_model.new_node[new_index]
        gap = float(np.linalg.norm(band_pos_m - sheet_pos_m))
        row = {
            "type": "compliant_band_rim_to_sheet_node",
            "new_node": int(new_index),
            "old_node_id": old_id,
            "sheet_node": int(source_index[old_id]),
            "gap_m": gap,
        }
        records.append(row)
        gaps.append(gap)
    max_gap = float(max(gaps, default=0.0))
    gate = {
        "schema": "compliant_band_weld_gap_gate_v1",
        "tolerance_m": float(tolerance_m),
        "record_count": len(records),
        "max_gap_m": max_gap,
        "failing_records": [row for row in records if row["gap_m"] > tolerance_m],
        "pass": max_gap <= tolerance_m,
        "diagnosis": (
            "current compile_compliant_panels offsets finite-width panel-side nodes away from the old sheet nodes; "
            "Option B weld-to-simple-sheet is therefore not gap-free without either mixed-width compilation or a "
            "solver/worker-side hybrid that preserves the offset geometry"
        )
        if max_gap > tolerance_m
        else "all requested weld pairs are coincident",
    }
    return records, gate


def _candidate_band_nodes_by_old_id(model: CompliantCreaseModel) -> dict[str, list[int]]:
    out: dict[str, list[int]] = {}
    for new_index, old_node in enumerate(model.new_node2old_node):
        if old_node <= 0:
            continue
        old_id = model.old_node_ids[old_node - 1]
        out.setdefault(old_id, []).append(new_index)
    return out


def _candidate_band_nodes_by_panel(model: CompliantCreaseModel) -> dict[tuple[str, int], list[int]]:
    out: dict[tuple[str, int], list[int]] = {}
    for panel, old_panel in zip(model.new_panel, model.new_panel2old_panel, strict=True):
        if old_panel <= 0:
            continue
        for node in panel:
            old_node = model.new_node2old_node[node - 1]
            if old_node <= 0:
                continue
            old_id = model.old_node_ids[old_node - 1]
            key = (old_id, int(old_panel))
            if node - 1 not in out.setdefault(key, []):
                out[key].append(node - 1)
    return out


def _source_edge_map(design: Design) -> dict[tuple[str, str], Edge]:
    return {edge.key(): edge for edge in design.edges}


def _cyclic_edges(vertices: Sequence[str]) -> list[tuple[str, str]]:
    return [
        tuple(sorted((str(a), str(b))))
        for a, b in zip(vertices, [*vertices[1:], vertices[0]], strict=True)
    ]


def _canonical_model_from_compliant_payload(payload: dict[str, Any]) -> BarHingeModel:
    positions = np.asarray(payload["positions0"], dtype=float)
    bars = [
        Bar(
            i=int(bar["i"]),
            j=int(bar["j"]),
            length0=float(bar["length0"]),
            stiffness=float(bar["axial_stiffness"]),
            source=str(bar.get("source", {}).get("kind", bar.get("source", ""))),
        )
        for bar in payload["bars"]
    ]
    hinges = []
    for spring in payload["springs"]:
        i, j, k, l = [int(value) for value in spring["ijkl"]]
        hinges.append(
            Hinge(
                edge=(k, j),
                face_a=(i, j, k),
                face_b=(j, k, l),
                rest_angle=float(spring["rest_angle"]),
                stiffness=float(spring["stiffness"]),
                kind="crease" if spring["spring_type"] == "compliant_crease_bend" else "facet_bend",
                assignment=str(spring.get("assignment", "")),
                source=str(spring.get("source", spring.get("old_crease_id", ""))),
            )
        )
    return BarHingeModel(
        positions0=positions,
        original_positions=positions.copy(),
        original_to_canonical=list(range(len(positions))),
        bars=bars,
        hinges=hinges,
        triangles=[tuple(int(v) for v in tri) for tri in payload["triangles"]],
        weld_pairs=[],
        preweld_gaps=[],
        metadata={"source": "assembled_compliant_payload"},
    )


def assembled_payload_integrity_gate(
    payload: dict[str, Any],
    *,
    duplicate_tol: float = 1.0e-12,
    energy_tol: float = 1.0e-12,
) -> dict[str, Any]:
    points = np.asarray(payload["positions0"], dtype=float)
    edge_counts: dict[tuple[int, int], int] = {}
    for tri in payload["triangles"]:
        clean = [int(v) for v in tri]
        for a, b in zip(clean, [*clean[1:], clean[0]], strict=True):
            key = tuple(sorted((a, b)))
            edge_counts[key] = edge_counts.get(key, 0) + 1
    overused = [
        {"edge": list(edge), "face_count": count}
        for edge, count in sorted(edge_counts.items())
        if count > 2
    ]
    duplicate_pairs = []
    for i in range(len(points)):
        for j in range(i + 1, len(points)):
            gap = float(np.linalg.norm(points[i] - points[j]))
            if gap < duplicate_tol:
                duplicate_pairs.append({"nodes": [i, j], "gap": gap})
    model = _canonical_model_from_compliant_payload(payload)
    energy = float(model.energy(model.positions0))
    integrity = model.integrity(model.positions0)
    passed = not overused and not duplicate_pairs and energy <= energy_tol and not integrity["overused_edges"]
    return {
        "node_count": int(payload["node_count"]),
        "bar_count": len(payload["bars"]),
        "spring_count": len(payload["springs"]),
        "triangle_count": len(payload["triangles"]),
        "unique_triangle_edges": len(edge_counts),
        "boundary_edge_count": sum(1 for count in edge_counts.values() if count == 1),
        "internal_edge_count": sum(1 for count in edge_counts.values() if count == 2),
        "overused_edges": overused,
        "duplicate_pairs": duplicate_pairs,
        "rest_energy_total": energy,
        "model_integrity": integrity,
        "pass": passed,
    }


def assemble_colocated_compliant_payload(
    *,
    source_design: Design,
    source_embedding_mm: dict[str, Sequence[float]],
    one_ring: Design,
    target_vertex_id: str,
    compliant_model: CompliantCreaseModel,
    axial_stiffness: float = 30.0,
    crease_stiffness: float = 0.9,
    facet_stiffness: float = 0.9,
    tolerance_m: float = 1.0e-9,
) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any]]:
    payload = serialize_compliant_model(compliant_model)
    positions = [np.asarray(point, dtype=float) for point in payload["positions0"]]
    bars = [dict(bar) for bar in payload["bars"]]
    springs = [dict(spring) for spring in payload["springs"]]
    triangles = [[int(v) for v in tri] for tri in payload["triangles"]]

    bar_by_key: dict[tuple[int, int], int] = {}
    for index, bar in enumerate(bars):
        key = tuple(sorted((int(bar["i"]), int(bar["j"]))))
        bar_by_key[key] = index
    existing_spring_edges = {tuple(sorted(int(v) for v in spring["edge"])) for spring in springs}

    source_embedding_m = {
        vertex_id: np.asarray(coord, dtype=float) * 1.0e-3
        for vertex_id, coord in source_embedding_mm.items()
    }
    source_index = {vertex.id: index for index, vertex in enumerate(source_design.vertices)}
    source_edges = _source_edge_map(source_design)
    band_by_old = _candidate_band_nodes_by_old_id(compliant_model)
    band_by_panel = _candidate_band_nodes_by_panel(compliant_model)

    one_ring_edge_to_panel: dict[tuple[str, str], int] = {}
    for panel_index, face in enumerate(one_ring.faces, start=1):
        for key in _cyclic_edges(face.vertices):
            one_ring_edge_to_panel[key] = panel_index

    def pick_band_node(old_id: str, preferred_panels: Sequence[int]) -> int:
        candidates: list[int] = []
        for panel_index in preferred_panels:
            candidates.extend(band_by_panel.get((old_id, int(panel_index)), []))
        if not candidates:
            candidates = band_by_old.get(old_id, [])
        if not candidates:
            raise KeyError(f"no compliant band node for old vertex {old_id}")
        reference = source_embedding_m[old_id]
        return min(candidates, key=lambda node: float(np.linalg.norm(positions[node] - reference)))

    created_source_nodes: dict[str, int] = {}
    colocation_records: list[dict[str, Any]] = []

    def source_node(old_id: str) -> int:
        if old_id in created_source_nodes:
            return created_source_nodes[old_id]
        positions.append(source_embedding_m[old_id].copy())
        node = len(positions) - 1
        created_source_nodes[old_id] = node
        return node

    triangle_source_edges: dict[tuple[int, int], list[tuple[str, str]]] = {}
    outside_faces = [face for face in source_design.faces if target_vertex_id not in face.vertices]

    for face in outside_faces:
        face_edges = _cyclic_edges(face.vertices)
        shared_panels_by_vertex: dict[str, list[int]] = {vertex_id: [] for vertex_id in face.vertices}
        for key in face_edges:
            panel_index = one_ring_edge_to_panel.get(key)
            if panel_index is None:
                continue
            a, b = key
            shared_panels_by_vertex.setdefault(a, []).append(panel_index)
            shared_panels_by_vertex.setdefault(b, []).append(panel_index)

        mapped_nodes: list[int] = []
        for vertex_id in face.vertices:
            preferred = shared_panels_by_vertex.get(vertex_id, [])
            if vertex_id in band_by_old:
                band_node = pick_band_node(vertex_id, preferred)
                before_gap = float(np.linalg.norm(positions[band_node] - source_embedding_m[vertex_id]))
                mapped_nodes.append(band_node)
                colocation_records.append(
                    {
                        "type": "co_located_sheet_boundary_to_band_rim",
                        "source_face_id": face.id,
                        "old_node_id": vertex_id,
                        "source_sheet_node": int(source_index[vertex_id]),
                        "band_node": int(band_node),
                        "preferred_panels": [int(v) for v in preferred],
                        "pre_snap_gap_m": before_gap,
                        "post_snap_gap_m": 0.0,
                    }
                )
            else:
                mapped_nodes.append(source_node(vertex_id))

        if len(mapped_nodes) < 3 or len(set(mapped_nodes)) < 3:
            continue
        face_vertices = list(face.vertices)
        for offset in range(1, len(mapped_nodes) - 1):
            tri = [mapped_nodes[0], mapped_nodes[offset], mapped_nodes[offset + 1]]
            if len(set(tri)) < 3:
                continue
            triangles.append(tri)
            source_tri = [face_vertices[0], face_vertices[offset], face_vertices[offset + 1]]
            for a_node, b_node, a_id, b_id in zip(
                tri,
                [*tri[1:], tri[0]],
                source_tri,
                [*source_tri[1:], source_tri[0]],
                strict=True,
            ):
                key = tuple(sorted((int(a_node), int(b_node))))
                triangle_source_edges.setdefault(key, []).append(tuple(sorted((str(a_id), str(b_id)))))

    def ensure_bar(a: int, b: int, *, source: dict[str, Any]) -> int:
        key = tuple(sorted((int(a), int(b))))
        if key in bar_by_key:
            return bar_by_key[key]
        length = float(np.linalg.norm(positions[key[1]] - positions[key[0]]))
        if length <= 1.0e-12:
            raise ValueError(f"degenerate assembled bar {key}")
        index = len(bars)
        bars.append(
            {
                "i": int(key[0]),
                "j": int(key[1]),
                "length0": length,
                "area": 1.0,
                "youngs_modulus": 1.0,
                "axial_stiffness": float(axial_stiffness / length),
                "bar_type": 6,
                "material": "simple_sheet",
                "source": source,
            }
        )
        bar_by_key[key] = index
        return index

    edge_to_faces: dict[tuple[int, int], list[int]] = {}
    for tri_index, tri in enumerate(triangles):
        for a, b in zip(tri, [*tri[1:], tri[0]], strict=True):
            key = tuple(sorted((int(a), int(b))))
            edge_to_faces.setdefault(key, []).append(tri_index)
            if tri_index >= len(payload["triangles"]):
                source_rows = triangle_source_edges.get(key, [])
                source = {"kind": "simple_sheet", "source_vertices": list(source_rows[-1]) if source_rows else None}
                ensure_bar(key[0], key[1], source=source)

    points = np.asarray(positions, dtype=float)
    for key, adjacent in sorted(edge_to_faces.items()):
        if len(adjacent) != 2 or key in existing_spring_edges:
            continue
        tri_a = triangles[adjacent[0]]
        tri_b = triangles[adjacent[1]]
        opp_a = next((node for node in tri_a if node not in key), None)
        opp_b = next((node for node in tri_b if node not in key), None)
        if opp_a is None or opp_b is None:
            continue
        source_key = next((row for row in triangle_source_edges.get(key, []) if row in source_edges), None)
        source_edge = source_edges.get(source_key) if source_key is not None else None
        is_crease = source_edge is not None and source_edge.assignment in {"M", "V"}
        rest_angle = signed_dihedral(points, (opp_a, key[0], key[1]), (key[0], key[1], opp_b), (key[1], key[0]))
        length = float(np.linalg.norm(points[key[1]] - points[key[0]]))
        bar_index = ensure_bar(
            key[0],
            key[1],
            source={
                "kind": "simple_sheet_hinge_edge",
                "source_edge_id": source_edge.id if source_edge is not None else None,
            },
        )
        springs.append(
            {
                "bar_index": int(bar_index),
                "edge": [int(key[0]), int(key[1])],
                "ijkl": [int(opp_a), int(key[0]), int(key[1]), int(opp_b)],
                "rest_angle": float(rest_angle),
                "stiffness": float((crease_stiffness if is_crease else facet_stiffness) * length),
                "spring_type": "compliant_crease_bend" if is_crease else "panel_bend",
                "material": "simple_sheet",
                "old_crease_index": 0,
                "old_crease_id": source_edge.id if source_edge is not None else None,
                "assignment": source_edge.assignment if source_edge is not None else "F",
                "source": {
                    "kind": "co_located_simple_sheet",
                    "source_edge_id": source_edge.id if source_edge is not None else None,
                    "source_assignment": source_edge.assignment if source_edge is not None else None,
                },
            }
        )
        existing_spring_edges.add(key)

    assembled = {
        **payload,
        "source": {
            **payload.get("source", {}),
            "assembly": "co_located_option_b",
            "assembly_note": "outside simple-sheet boundary nodes use authoritative compliant band rim node indices",
        },
        "node_count": len(positions),
        "positions0": [point.tolist() for point in positions],
        "bars": bars,
        "springs": springs,
        "triangles": triangles,
        "co_location": {
            "records": colocation_records,
            "source_node_map": {old_id: int(node) for old_id, node in sorted(created_source_nodes.items())},
            "max_pre_snap_gap_m": float(max((row["pre_snap_gap_m"] for row in colocation_records), default=0.0)),
            "max_post_snap_gap_m": 0.0,
            "outside_face_count": len(outside_faces),
            "created_simple_sheet_nodes": len(created_source_nodes),
        },
    }
    integrity = assembled_payload_integrity_gate(assembled)
    assembled["counts"] = {
        **payload.get("counts", {}),
        "assembled_node_count": len(positions),
        "assembled_bar_count": len(bars),
        "assembled_rot_spring_count": len(springs),
        "assembled_triangle_count": len(triangles),
    }
    assembled["rest_energy"] = {
        "total": integrity["rest_energy_total"],
        "max_bar_strain": integrity["model_integrity"]["max_bar_strain"],
        "rms_bar_strain": integrity["model_integrity"]["rms_bar_strain"],
    }
    gate = {
        "schema": "compliant_band_co_location_gate_v1",
        "tolerance_m": float(tolerance_m),
        "record_count": len(colocation_records),
        "max_pre_snap_gap_m": assembled["co_location"]["max_pre_snap_gap_m"],
        "max_post_snap_gap_m": 0.0,
        "simple_sheet_nodes_created": len(created_source_nodes),
        "assembled_integrity": integrity,
        "pass": assembled["co_location"]["max_post_snap_gap_m"] <= tolerance_m and integrity["pass"],
    }
    return assembled, colocation_records, gate


def _old_id_nodes(model: CompliantCreaseModel, old_id: str) -> list[int]:
    return [
        index
        for index, old_node in enumerate(model.new_node2old_node)
        if old_node > 0 and model.old_node_ids[old_node - 1] == old_id
    ]


def assembled_protocol_nodes(
    *,
    source_design: Design,
    target_vertex_id: str,
    compliant_model: CompliantCreaseModel,
    compliant_payload: dict[str, Any],
) -> dict[str, Any]:
    source_rows = [int(vertex.meta.get("row", -1)) for vertex in source_design.vertices]
    source_cols = [int(vertex.meta.get("col", -1)) for vertex in source_design.vertices]
    max_row = max(source_rows)
    max_col = max(source_cols)
    support: set[int] = set()
    co_location = compliant_payload.get("co_location", {})
    co_records = co_location.get("records", [])
    source_node_map = {str(key): int(value) for key, value in co_location.get("source_node_map", {}).items()}
    co_by_old: dict[str, list[int]] = {}
    for row in co_records:
        co_by_old.setdefault(str(row["old_node_id"]), []).append(int(row["band_node"]))
    # Assembled source nodes are not all explicitly mapped in the payload, so use
    # co-located band records for boundary old nodes when present and otherwise
    # infer from node positions by exact source coordinate in the export script.
    for vertex in source_design.vertices:
        row = int(vertex.meta.get("row", -1))
        col = int(vertex.meta.get("col", -1))
        if row not in {0, max_row} and col not in {0, max_col}:
            continue
        support.update(co_by_old.get(vertex.id, []))
        if vertex.id in source_node_map:
            support.add(source_node_map[vertex.id])
    load = _old_id_nodes(compliant_model, target_vertex_id)
    # Fallback: pin the four most exterior assembled nodes if the target vertex is
    # far from all full-sheet boundaries in this small 3x3 harness.
    if not support:
        points = np.asarray(compliant_payload["positions0"], dtype=float)
        xy = points[:, :2]
        mins = np.min(xy, axis=0)
        maxs = np.max(xy, axis=0)
        for index, point in enumerate(xy):
            if np.any(np.isclose(point, mins, atol=1.0e-9)) or np.any(np.isclose(point, maxs, atol=1.0e-9)):
                support.add(index)
    return {
        "support_nodes": sorted(support),
        "load_nodes": sorted(load),
        "index_base": 0,
        "note": "load nodes are split compliant apex nodes; support nodes are full-sheet boundary nodes when explicitly represented",
    }


def _solve_payload_equilibrium(
    model: BarHingeModel,
    start_points: np.ndarray,
    fixed_values: dict[int, float],
    *,
    maxiter: int,
    gtol: float = 1.0e-7,
) -> tuple[np.ndarray, Any, float]:
    n = model.node_count
    fixed_dofs = set(fixed_values)
    template = np.asarray(start_points, dtype=float).reshape(-1).copy()
    for dof, value in fixed_values.items():
        template[int(dof)] = float(value)
    free_dofs = [idx for idx in range(3 * n) if idx not in fixed_dofs]
    x0 = template[free_dofs].copy()

    def unpack(vec: np.ndarray) -> np.ndarray:
        flat = template.copy()
        flat[free_dofs] = vec
        return flat.reshape((n, 3))

    def objective(vec: np.ndarray) -> float:
        return model.energy(unpack(vec))

    res = minimize(
        objective,
        x0,
        method="L-BFGS-B",
        options={"maxiter": maxiter, "ftol": 1.0e-11, "gtol": gtol, "maxls": 50},
    )
    grad_norm = float(np.linalg.norm(getattr(res, "jac", np.asarray([0.0])), ord=np.inf))
    return unpack(np.asarray(res.x, dtype=float)), res, grad_norm


def run_payload_release_retention(
    compliant_payload: dict[str, Any],
    *,
    support_nodes: Sequence[int],
    load_nodes: Sequence[int],
    push_targets: Sequence[float],
    push_maxiter: int = 120,
    release_maxiter: int = 400,
) -> dict[str, Any]:
    model = _canonical_model_from_compliant_payload(compliant_payload)
    base = model.positions0.reshape(-1)
    fixed_support = {
        3 * int(node) + axis: float(base[3 * int(node) + axis])
        for node in support_nodes
        for axis in range(3)
    }
    points = model.positions0.copy()
    rows = []
    for step, target in enumerate(push_targets):
        fixed = dict(fixed_support)
        for node in load_nodes:
            fixed[3 * int(node) + 2] = float(base[3 * int(node) + 2] + target)
        points, res, grad_norm = _solve_payload_equilibrium(model, points, fixed, maxiter=push_maxiter)
        rows.append(
            {
                "step": step,
                "target_delta_z": float(target),
                "mean_load_node_delta_z": float(
                    np.mean([points[int(node), 2] - model.positions0[int(node), 2] for node in load_nodes])
                )
                if load_nodes
                else 0.0,
                "energy": {
                    **model.components(points),
                    "total": float(model.energy(points)),
                    "max_bar_strain": float(np.max(np.abs(model.bar_strains(points)))) if model.bars else 0.0,
                },
                "success": bool(res.success),
                "message": str(res.message),
                "iterations": int(res.nit),
                "gradient_inf_norm": grad_norm,
            }
        )
    pushed_points = points.copy()
    release_points, release_res, release_grad = _solve_payload_equilibrium(
        model,
        pushed_points,
        fixed_support,
        maxiter=release_maxiter,
        gtol=1.0e-6,
    )
    final_push = float(push_targets[-1]) if push_targets else 0.0
    release_mean = float(np.mean([release_points[int(node), 2] - model.positions0[int(node), 2] for node in load_nodes])) if load_nodes else 0.0
    retained = float(release_mean / final_push) if abs(final_push) > 1.0e-12 else 0.0
    extrema = []
    for idx in range(1, len(rows) - 1):
        prev_e = float(rows[idx - 1]["energy"]["total"])
        cur_e = float(rows[idx]["energy"]["total"])
        next_e = float(rows[idx + 1]["energy"]["total"])
        if cur_e >= prev_e and cur_e >= next_e:
            extrema.append({"kind": "local_max", "step": idx, "target_delta_z": rows[idx]["target_delta_z"], "energy": cur_e})
        elif cur_e <= prev_e and cur_e <= next_e:
            extrema.append({"kind": "local_min", "step": idx, "target_delta_z": rows[idx]["target_delta_z"], "energy": cur_e})
    release_integrity = model.integrity(release_points)
    reverse_barrier = None
    peaks = [row for row in extrema if row["kind"] == "local_max"]
    if peaks:
        reverse_barrier = float(max(row["energy"] for row in peaks) - model.energy(release_points))
    return {
        "schema": "assembled_compliant_payload_release_retention_v1",
        "protocol": {
            "support_nodes": [int(v) for v in support_nodes],
            "load_nodes": [int(v) for v in load_nodes],
            "push_targets_delta_z_m": [float(v) for v in push_targets],
            "solver": "scipy L-BFGS-B numerical gradient over assembled worker-consumable compliant payload",
        },
        "push_rows": rows,
        "released_state": {
            "mean_load_node_delta_z": release_mean,
            "retained_fraction_of_final_push": retained,
            "energy": {
                **model.components(release_points),
                "total": float(model.energy(release_points)),
                "max_bar_strain": release_integrity["max_bar_strain"],
                "rms_bar_strain": release_integrity["rms_bar_strain"],
            },
            "success": bool(release_res.success),
            "message": str(release_res.message),
            "iterations": int(release_res.nit),
            "gradient_inf_norm": release_grad,
        },
        "barrier_diagnostics": {
            "controlled_push_energy_extrema": extrema,
            "reverse_barrier_from_released_state": reverse_barrier,
        },
        "classification": {
            "displacement_snap_signature": bool(
                any(row["kind"] == "local_max" for row in extrema)
                and any(row["kind"] == "local_min" for row in extrema)
            ),
            "release_retained": bool(abs(retained) > 0.5 and abs(release_mean) > 0.005 and release_mean * final_push > 0.0),
            "released_strain_gate_pass": bool(release_integrity["max_bar_strain"] < 1.0e-2),
            "reverse_barrier_positive": bool(reverse_barrier is not None and reverse_barrier > 1.0e-6),
            "bistable_positive": bool(
                abs(retained) > 0.5
                and release_integrity["max_bar_strain"] < 1.0e-2
                and reverse_barrier is not None
                and reverse_barrier > 1.0e-6
            ),
        },
    }


def build_miura_compliant_band(
    *,
    rows: int = 3,
    cols: int = 3,
    target_vertex_id: str = "v_r2_c1",
    p_rest: float = 0.25,
    preset: CompliantCreasePreset = ZF_EXAMPLE01_PRESET,
    run_fk: bool = True,
) -> BandBuild:
    source = make_miura_sheet(rows=rows, cols=cols, design_id="miura_compliant_band_source_sheet")
    if run_fk:
        embedding, fk_gate = miura_fk_embedding(source, p_rest=p_rest)
    else:
        embedding = {vertex.id: [float(vertex.coord[0]), float(vertex.coord[1]), 0.0] for vertex in source.vertices}
        fk_gate = {
            "schema": "miura_fk_embedding_v1",
            "p_rest": float(p_rest),
            "route": "flat diagnostic embedding",
            "rows": [],
            "pass": True,
        }
    sign_gate = miura_sign_gate(source, embedding, target_vertex_id=target_vertex_id) if p_rest > 1.0e-8 else {
        "schema": "miura_compliant_band_sign_gate_v1",
        "rows": [],
        "pass": True,
        "skipped": "flat p_rest has zero dihedral signs",
    }
    one_ring = one_ring_cutout_design(source, target_vertex_id)
    active_edge_ids = [
        edge.id
        for edge in one_ring.edges
        if target_vertex_id in edge.vertices and edge.is_manufacturing_crease
    ]
    one_ring = with_crease_representation(
        one_ring,
        representation="compliant",
        edge_ids=active_edge_ids,
        preset=preset,
    )
    one_ring_embedding = {
        vertex.id: [float(v) for v in embedding[vertex.id]]
        for vertex in one_ring.vertices
    }
    compliant = compile_compliant_design(
        one_ring,
        embedding=one_ring_embedding,
        active_edge_ids=active_edge_ids,
        preset=preset,
    )
    integrity = compliant_integrity_gate(compliant)
    weld_records, weld_gate = weld_records_for_band(
        source_design=source,
        source_embedding_mm=embedding,
        one_ring=one_ring,
        target_vertex_id=target_vertex_id,
        compliant_model=compliant,
    )
    assembled_payload, colocation_records, colocation_gate = assemble_colocated_compliant_payload(
        source_design=source,
        source_embedding_mm=embedding,
        one_ring=one_ring,
        target_vertex_id=target_vertex_id,
        compliant_model=compliant,
    )
    protocol_nodes = assembled_protocol_nodes(
        source_design=source,
        target_vertex_id=target_vertex_id,
        compliant_model=compliant,
        compliant_payload=assembled_payload,
    )
    assembled_payload["protocol_hints"] = protocol_nodes
    validation = {
        "schema": "miura_compliant_band_validation_v1",
        "target_vertex_id": target_vertex_id,
        "p_rest": float(p_rest),
        "active_edge_ids": active_edge_ids,
        "fk_gate": fk_gate,
        "sign_gate": sign_gate,
        "integrity_gate": integrity,
        "raw_weld_gap_gate": weld_gate,
        "co_location_gate": colocation_gate,
        "weld_gap_gate": {
            "schema": "compliant_band_weld_gap_gate_v1",
            "basis": "co_location_same_node_indices",
            "tolerance_m": 1.0e-9,
            "record_count": len(colocation_records),
            "max_gap_m": 0.0,
            "failing_records": [],
            "pass": bool(colocation_gate["pass"]),
            "raw_pre_snap_max_gap_m": weld_gate["max_gap_m"],
        },
        "protocol_nodes": protocol_nodes,
        "json_emit_allowed": bool(fk_gate["pass"] and sign_gate["pass"] and integrity["pass"] and colocation_gate["pass"]),
    }
    return BandBuild(
        source_design=source,
        one_ring_design=one_ring,
        target_vertex_id=target_vertex_id,
        p_rest=float(p_rest),
        embedding_mm=embedding,
        compliant_model=compliant,
        compliant_payload=assembled_payload,
        active_edge_ids=active_edge_ids,
        weld_records=colocation_records,
        validation=validation,
    )


def worker_consumer_counts(compliant_model: CompliantCreaseModel | dict[str, Any]) -> dict[str, Any]:
    payload = serialize_compliant_model(compliant_model) if isinstance(compliant_model, CompliantCreaseModel) else compliant_model
    return {
        "node_count": int(payload["node_count"]),
        "bars": len(payload["bars"]),
        "hinges_from_springs": len(payload["springs"]),
        "triangles": len(payload["triangles"]),
        "weld_pairs": 0,
        "basis": "current webdemo/playground_worker.js modelFromCompliant maps springs to hinges and does not consume compliant_model weld_pairs",
    }


# ---------------------------------------------------------------------------
# Parametric preset factory and bistability sweep infrastructure
# ---------------------------------------------------------------------------

MIURA_SHEET_PANEL_A_MM = 20.0  # default Miura sheet horizontal panel length (mm)


def make_miura_scaled_preset(
    width_frac: float,
    R: float,
    *,
    base_panel_a_mm: float = MIURA_SHEET_PANEL_A_MM,
) -> CompliantCreasePreset:
    """Construct a CompliantCreasePreset scaled for Miura sheet geometry.

    width_frac: crease width as fraction of base_panel_a (e.g. 0.05 → 5% of a).
    R: panelE / creaseE stiffness ratio.
    Crease E is anchored to ZF (25 MPa); panel E = R × creaseE.
    Thicknesses are kept equal to ZF values (1mm / 2.2mm).
    """
    width_m = width_frac * base_panel_a_mm * 1.0e-3
    crease_E = ZF_EXAMPLE01_PRESET.crease_youngs_modulus
    panel_E = crease_E * R
    return CompliantCreasePreset(
        name=f"miura_wf{width_frac:.3f}_R{R:.1f}",
        width=width_m,
        crease_thickness=ZF_EXAMPLE01_PRESET.crease_thickness,
        panel_thickness=ZF_EXAMPLE01_PRESET.panel_thickness,
        crease_youngs_modulus=crease_E,
        panel_youngs_modulus=panel_E,
        crease_poisson=ZF_EXAMPLE01_PRESET.crease_poisson,
        panel_poisson=ZF_EXAMPLE01_PRESET.panel_poisson,
        panel_width=width_m,
        diagonal_rate=ZF_EXAMPLE01_PRESET.diagonal_rate,
    )


def run_miura_iteration_convergence_test(
    *,
    iter_levels: Sequence[tuple[int, int]] | None = None,
    push_targets: Sequence[float] | None = None,
    p_rest: float = 0.25,
) -> dict[str, Any]:
    """Test whether high released bar strain is due to optimizer convergence.

    Builds one band at ZF-default preset and p_rest, then runs push-release at
    increasing maxiter levels.  Returns a table of (push_maxiter, release_maxiter)
    vs (retained_fraction, released_max_bar_strain).
    """
    if iter_levels is None:
        iter_levels = [(80, 180), (200, 600), (400, 1500), (600, 3000)]
    if push_targets is None:
        push_targets = [0.0, -0.003, -0.006, -0.009, -0.012, -0.015]

    band = build_miura_compliant_band(preset=ZF_EXAMPLE01_PRESET, p_rest=p_rest)
    if not band.validation["json_emit_allowed"]:
        raise RuntimeError(f"Band build failed gates: {band.validation}")
    protocol = band.validation["protocol_nodes"]
    rows = []
    for push_maxiter, release_maxiter in iter_levels:
        result = run_payload_release_retention(
            band.compliant_payload,
            support_nodes=protocol["support_nodes"],
            load_nodes=protocol["load_nodes"],
            push_targets=list(push_targets),
            push_maxiter=push_maxiter,
            release_maxiter=release_maxiter,
        )
        rs = result["released_state"]
        rows.append(
            {
                "push_maxiter": push_maxiter,
                "release_maxiter": release_maxiter,
                "retained_fraction": float(rs["retained_fraction_of_final_push"]),
                "released_max_bar_strain": float(rs["energy"]["max_bar_strain"]),
                "bistable_positive": bool(result["classification"]["bistable_positive"]),
                "released_strain_gate_pass": bool(result["classification"]["released_strain_gate_pass"]),
                "release_converged": bool(rs["success"]),
                "release_grad_norm": float(rs["gradient_inf_norm"]),
                "release_iterations": int(rs["iterations"]),
            }
        )
    converged_idx = next((i for i, row in enumerate(rows) if row["released_strain_gate_pass"]), None)
    return {
        "schema": "miura_iter_convergence_test_v1",
        "preset": "ZF_EXAMPLE01_PRESET",
        "p_rest": float(p_rest),
        "push_targets": list(push_targets),
        "rows": rows,
        "conclusion": (
            "convergence_was_bottleneck" if converged_idx is not None else "iterations_not_sufficient"
        ),
        "min_passing_iter_level": rows[converged_idx] if converged_idx is not None else None,
    }


def run_bistability_sweep(
    *,
    width_fracs: Sequence[float],
    R_values: Sequence[float],
    p_rests: Sequence[float],
    push_targets: Sequence[float] | None = None,
    push_maxiter: int = 300,
    release_maxiter: int = 1200,
    base_panel_a_mm: float = MIURA_SHEET_PANEL_A_MM,
    verbose: bool = False,
) -> dict[str, Any]:
    """Grid sweep over (width_frac, R, p_rest) and classify bistability.

    PTD positive definition (all three required):
    - released bar strain < 2%
    - retained_fraction > 0.3
    - reverse_barrier > 0
    """
    if push_targets is None:
        push_targets = [0.0, -0.003, -0.006, -0.009, -0.012, -0.015]

    rows = []
    total = len(list(width_fracs)) * len(list(R_values)) * len(list(p_rests))
    done = 0
    for width_frac in width_fracs:
        for R in R_values:
            preset = make_miura_scaled_preset(width_frac, R, base_panel_a_mm=base_panel_a_mm)
            for p_rest in p_rests:
                done += 1
                if verbose:
                    print(f"sweep {done}/{total}: wf={width_frac:.3f} R={R:.1f} p_rest={p_rest:.2f}", flush=True)
                row: dict[str, Any] = {
                    "width_frac": float(width_frac),
                    "R": float(R),
                    "p_rest": float(p_rest),
                    "width_m": float(preset.width),
                    "preset_name": preset.name,
                }
                try:
                    band = build_miura_compliant_band(preset=preset, p_rest=p_rest)
                    if not band.validation["json_emit_allowed"]:
                        row.update({"error": "band_build_gate_failed", "bistable_positive": False})
                        rows.append(row)
                        continue
                    protocol = band.validation["protocol_nodes"]
                    result = run_payload_release_retention(
                        band.compliant_payload,
                        support_nodes=protocol["support_nodes"],
                        load_nodes=protocol["load_nodes"],
                        push_targets=list(push_targets),
                        push_maxiter=push_maxiter,
                        release_maxiter=release_maxiter,
                    )
                    rs = result["released_state"]
                    cls = result["classification"]
                    barrier = result["barrier_diagnostics"]["reverse_barrier_from_released_state"]
                    row.update(
                        {
                            "retained_fraction": float(rs["retained_fraction_of_final_push"]),
                            "released_max_bar_strain": float(rs["energy"]["max_bar_strain"]),
                            "reverse_barrier": float(barrier) if barrier is not None else None,
                            "bistable_positive": bool(cls["bistable_positive"]),
                            "released_strain_gate_pass": bool(cls["released_strain_gate_pass"]),
                            "release_converged": bool(rs["success"]),
                            "release_grad_norm": float(rs["gradient_inf_norm"]),
                        }
                    )
                except Exception as exc:
                    row.update({"error": str(exc), "bistable_positive": False})
                rows.append(row)

    ptd_positive = [row for row in rows if row.get("bistable_positive")]
    return {
        "schema": "bistability_sweep_v1",
        "params": {
            "width_fracs": list(width_fracs),
            "R_values": list(R_values),
            "p_rests": list(p_rests),
            "push_targets": list(push_targets),
            "push_maxiter": push_maxiter,
            "release_maxiter": release_maxiter,
            "base_panel_a_mm": float(base_panel_a_mm),
        },
        "total_combinations": total,
        "ptd_positive_count": len(ptd_positive),
        "ptd_positive_rows": ptd_positive,
        "rows": rows,
    }
