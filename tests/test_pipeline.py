import math

import pytest

from origami_design.diagnostics import build_comparison, build_ptd_comparison, metadata_stripping_falsification, run_diagnostics
from origami_design.diagnostics import _sector_angles
from origami_design.operators import (
    add_beta_defect,
    add_ptd,
    add_tucked_beta_defect,
    assert_canonical_miura_mv,
    assign_mv,
    make_miura_sheet,
    select_vertices,
    triangulate_faces,
)


def test_miura_sheet_uses_origami_simulator_canonical_mv_reference():
    design = make_miura_sheet(rows=3, cols=3)
    assert_canonical_miura_mv(design)
    rows = []
    for edge in design.edges:
        family = edge.meta.get("miura_edge_family")
        if family not in {"axial", "zigzag"}:
            continue
        coords = []
        for vertex_id in edge.vertices:
            _, row_part, col_part = vertex_id.split("_")
            coords.append((int(row_part[1:]), int(col_part[1:])))
        if family == "axial":
            row = coords[0][0]
            col = min(coord[1] for coord in coords)
            expected = "V" if (row + col) % 2 == 0 else "M"
        else:
            row = min(coord[0] for coord in coords)
            col = coords[0][1]
            expected = "M" if col % 2 == 0 else "V"
        rows.append((edge.id, family, row, col, edge.assignment, expected))
    assert all(actual == expected for *_prefix, actual, expected in rows)
    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    for face in design.faces:
        preferred = face.meta.get("preferred_panel_diagonal")
        assert preferred and len(preferred) == 2
        v0, v1, v2, v3 = face.vertices
        # The face order is chosen so generic fan triangulation uses the short
        # diagonal, matching the 2026-06-12 paper pop-through evidence.
        fan_diagonal = tuple(sorted((v0, v2)))
        def length(a: str, b: str) -> float:
            return math.dist(coords[a], coords[b])

        other_diagonal = tuple(sorted((v1, v3)))
        assert fan_diagonal == tuple(sorted(preferred))
        assert length(*fan_diagonal) <= length(*other_diagonal)


def test_miura_beta_ab_acceptance_and_topology_gates_pass():
    base = make_miura_sheet()
    target = select_vertices(base)[0]
    baseline = assign_mv(triangulate_faces(base.copy(design_id="baseline")))
    beta = assign_mv(triangulate_faces(add_beta_defect(base, vertex_id=target)))

    baseline_diag = run_diagnostics(baseline, run_id="test_baseline")
    beta_diag = run_diagnostics(beta, run_id="test_beta")
    stripping = metadata_stripping_falsification(baseline, beta, target_vertex=target)
    comparison = build_comparison(baseline_diag, beta_diag, target, stripping)
    criteria = {row["name"]: row["status"] for row in comparison["acceptance"]["criteria"]}

    assert criteria["beta_angle_deficit_present"] == "pass"
    assert stripping["beta_topology_integrity"] == "pass"
    assert beta_diag["checks"]["topology_integrity"]["status"] == "pass"
    assert beta_diag["checks"]["self_intersection"]["status"] == "pass"
    assert all(check["status"] == "pass" for check in beta_diag["checks"]["topology_integrity"]["checks"].values())
    assert criteria["topology_integrity"] == "pass"
    assert criteria["self_intersection"] == "pass"
    assert math.isclose(sum(_sector_angles(baseline, target)) * 180.0 / math.pi, 360.0, abs_tol=1e-6)
    assert math.isclose(sum(_sector_angles(beta, target)) * 180.0 / math.pi, 352.0, abs_tol=1e-6)
    assert beta.topology["weld_pairs"]
    weld = beta.topology["weld_pairs"][0]
    assert weld["cut_topology"] == "boundary_dart"
    assert weld["opposite_endpoints"] == weld["boundary_endpoints"]
    vertices = {vertex.id: vertex for vertex in beta.vertices}
    edges = {edge.id: edge for edge in beta.edges}
    assert all(vertices[endpoint].meta["cut_path_terminal"] == "boundary" for endpoint in weld["opposite_endpoints"])
    assert not any(set(edge.vertices) == set(weld["opposite_endpoints"]) for edge in beta.edges)
    lengths = []
    for edge_id in [weld["edge_a"], weld["edge_b"]]:
        edge = edges[edge_id]
        a, b = [vertices[vertex_id].coord for vertex_id in edge.vertices]
        lengths.append(math.dist(a, b))
    assert lengths[0] == pytest.approx(lengths[1], abs=1e-6)
    incidence = beta_diag["checks"]["topology_integrity"]["face_edge_incidence"]
    assert incidence[weld["edge_a"]] >= 1
    assert incidence[weld["edge_b"]] >= 1
    assert "local_sector_angles_deg" not in beta.semantics["defects"][0]["realization"]


def test_beta_degenerate_inputs_are_validated():
    base = make_miura_sheet()
    target = select_vertices(base)[0]

    no_op = add_beta_defect(base, vertex_id=target, beta_deg=0.0)
    assert no_op.topology["weld_pairs"] == []
    assert no_op.semantics["defects"] == []

    with pytest.raises(ValueError, match="non-negative"):
        add_beta_defect(base, vertex_id=target, beta_deg=-1.0)
    with pytest.raises(ValueError, match="smaller than selected sector"):
        add_beta_defect(base, vertex_id=target, beta_deg=121.0)
    with pytest.raises(ValueError, match="needs >=4"):
        add_beta_defect(base, vertex_id="v_r0_c0", beta_deg=8.0)


def test_tucked_beta_dart_realizes_visible_sector_and_physical_closure():
    base = make_miura_sheet()
    target = select_vertices(base)[0]
    baseline = assign_mv(triangulate_faces(base.copy(design_id="baseline")))
    tucked = assign_mv(triangulate_faces(add_tucked_beta_defect(base, vertex_id=target, beta_deg=20.0)))

    baseline_diag = run_diagnostics(baseline, run_id="test_baseline")
    tucked_diag = run_diagnostics(tucked, run_id="test_tucked")
    stripping = metadata_stripping_falsification(baseline, tucked, target_vertex=target)
    comparison = build_comparison(baseline_diag, tucked_diag, target, stripping)

    assert comparison["acceptance"]["status"] == "pass"
    assert tucked_diag["checks"]["physical_closure"]["status"] == "pass"
    assert tucked_diag["checks"]["layer_overlap"]["status"] == "intentional"
    assert tucked_diag["checks"]["effective_sector_sum"]["status"] == "pass"
    assert tucked_diag["checks"]["local_lock_operator_realized"]["status"] == "pass"
    assert tucked_diag["checks"]["self_intersection"]["status"] == "pass"
    assert math.isclose(sum(_sector_angles(tucked, target)) * 180.0 / math.pi, 340.0, abs_tol=1e-6)
    row = tucked_diag["checks"]["effective_sector_sum"]["rows"][0]
    assert math.isclose(row["realized_beta_deg"], 20.0, abs_tol=1e-6)
    assert tucked.topology["tuck_constraints"]
    assert tucked.topology["layer_order"]
    constraint = tucked.topology["tuck_constraints"][0]
    base_hinge = tucked.edge(constraint["base_hinge"])
    assert base_hinge.role == "tuck_base_hinge"
    assert base_hinge.is_manufacturing_crease
    assert not base_hinge.meta["base_is_cut"]


def test_ptd_inverts_local_mv_without_geometry_or_cut_topology_changes():
    base = make_miura_sheet()
    target = "v_r1_c3"

    baseline = assign_mv(triangulate_faces(base.copy(design_id="baseline")))
    ptd = assign_mv(add_ptd(triangulate_faces(base.copy(design_id="ptd")), vertex_id=target))

    baseline_diag = run_diagnostics(baseline, run_id="test_baseline")
    ptd_diag = run_diagnostics(ptd, run_id="test_ptd")
    comparison = build_ptd_comparison(baseline, ptd, baseline_diag, ptd_diag, target)
    criteria = {row["name"]: row for row in comparison["acceptance"]["criteria"]}

    assert comparison["acceptance"]["status"] == "pass"
    assert criteria["incident_mv_inverted"]["inverted_count"] == 4
    assert criteria["physical_closure"]["status"] == "pass"
    assert criteria["effective_sector_sum_not_applicable"]["status"] == "pass"
    assert criteria["coordinates_and_faces_unchanged"]["status"] == "pass"
    assert ptd_diag["checks"]["physical_closure"]["mode"] == "ptd_trivial_no_cut"
    assert ptd_diag["checks"]["effective_sector_sum"]["value_deg"] is None
    assert ptd.topology["ptd_constraints"][0]["affected_edges"] == [row["edge"] for row in criteria["incident_mv_inverted"]["flips"]]
    assert ptd.topology["weld_pairs"] == []
