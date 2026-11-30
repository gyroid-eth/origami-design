from __future__ import annotations

import pytest

from origami_design.authoring import AuthoringError, tile_unit_cell, validation_report, yoshimura
from origami_design.model import Design, Edge, Face, Vertex, default_materials
from origami_design.validate_cli import flatfold_vertex_table


def _square_cell(*, left: str = "B", right: str = "B") -> Design:
    vertices = [
        Vertex("a", (0.0, 0.0)),
        Vertex("b", (10.0, 0.0)),
        Vertex("c", (10.0, 10.0)),
        Vertex("d", (0.0, 10.0)),
    ]
    edges = [
        Edge("e_bottom", ("a", "b"), "B", 0.0, "boundary_or_cut", False, False, None, None),
        Edge("e_right", ("b", "c"), right, -180.0 if right == "M" else 180.0 if right == "V" else 0.0, "soft_hinge" if right in {"M", "V"} else "boundary_or_cut", right in {"M", "V"}, right in {"M", "V"}, 0.7 if right in {"M", "V"} else None, None),
        Edge("e_top", ("c", "d"), "B", 0.0, "boundary_or_cut", False, False, None, None),
        Edge("e_left", ("d", "a"), left, -180.0 if left == "M" else 180.0 if left == "V" else 0.0, "soft_hinge" if left in {"M", "V"} else "boundary_or_cut", left in {"M", "V"}, left in {"M", "V"}, 0.7 if left in {"M", "V"} else None, None),
    ]
    return Design(
        design_id="square_cell",
        title="Square unit cell",
        units="mm",
        source={"created_by": "test", "base_pattern": {"type": "SquareCell", "params": {}}},
        vertices=vertices,
        edges=edges,
        faces=[Face("f", ["a", "b", "c", "d"])],
        semantics={"regions": [], "defects": [], "selections": []},
        topology={"weld_pairs": [], "sheet_area": 100.0},
        materials=default_materials(),
        operators=[],
    )


def test_tile_unit_cell_merges_shared_boundary_vertices_and_edges():
    tiled = tile_unit_cell(_square_cell(), rows=1, cols=2, pitch=(10.0, 10.0))

    assert len(tiled.vertices) == 6
    assert len(tiled.edges) == 7
    assert len(tiled.faces) == 2
    assert tiled.topology["sheet_area"] == pytest.approx(200.0)


def test_tile_unit_cell_assignment_conflict_fails_loud():
    with pytest.raises(AuthoringError, match="assignment conflict"):
        tile_unit_cell(_square_cell(left="M", right="V"), rows=1, cols=2, pitch=(10.0, 10.0))


def test_yoshimura_build7_generalization_has_degree6_mid_vertices():
    design = yoshimura(rows=1, cols=6, width=120.0)

    assert len(design.vertices) == 19
    assert len(design.edges) == 40
    assert len(design.faces) == 22
    assert validation_report(design)["status"] == "pass"

    rows = flatfold_vertex_table(design)
    mid_rows = [row for row in rows if row["vertex"].startswith("m_0_") and row["vertex"] not in {"m_0_L", "m_0_R"}]
    assert len(mid_rows) == 5
    for row in mid_rows:
        assert row["degree"] == 6
        assert row["mountains"] == 2
        assert row["valleys"] == 4
        assert row["kawasaki_error_deg"] <= 1.0e-6
        assert row["maekawa_abs_delta"] == 2


def test_yoshimura_two_bands_keeps_all_internal_vertices_flat_foldable():
    design = yoshimura(rows=2, cols=4, width=90.0)
    table = flatfold_vertex_table(design)

    assert table
    assert all(row["kawasaki_status"] == "pass" for row in table)
    assert all(row["maekawa_status"] == "pass" for row in table)
