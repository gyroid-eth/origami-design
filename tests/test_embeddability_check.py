import numpy as np

from scripts.embeddability_check import check_embeddability


def test_planar_sheet_has_no_transversal_intersection():
    positions = np.asarray(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [1.0, 1.0, 0.0],
        ]
    )
    faces = [(0, 1, 2), (1, 3, 2)]

    result = check_embeddability(positions, faces)

    assert result["ok"] is True
    assert result["violations"] == []
    assert result["layer_contact_count"] > 0


def test_disconnected_edge_piercing_triangle_interior_is_reported():
    positions = np.asarray(
        [
            [-1.0, -1.0, 0.0],
            [1.0, -1.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, -1.0],
            [0.0, 0.0, 1.0],
            [0.7, 0.0, 0.25],
        ]
    )
    faces = [(0, 1, 2), (3, 4, 5)]

    result = check_embeddability(positions, faces)

    assert result["ok"] is False
    assert len(result["violations"]) >= 1
    hit = next(row for row in result["violations"] if row["edge"] == [3, 4] and row["face"] == 0)
    assert np.allclose(hit["point"], [0.0, 0.0, 0.0])
    assert 0.0 < hit["t"] < 1.0
    assert all(value > 0.0 for value in hit["uv"])


def test_adjacent_faces_sharing_an_edge_are_not_violations():
    positions = np.asarray(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
        ]
    )
    faces = [(0, 1, 2), (0, 2, 3)]

    result = check_embeddability(positions, faces)

    assert result["ok"] is True
    assert result["violations"] == []


def test_vertex_shared_pair_reports_piercing_away_from_shared_vertex():
    positions = np.asarray(
        [
            [-1.0, -1.0, 0.0],
            [1.0, -1.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, -1.0],
            [0.0, 0.0, 1.0],
        ]
    )
    faces = [(0, 1, 2), (0, 3, 4)]

    result = check_embeddability(positions, faces)

    assert result["ok"] is False
    assert result["face_pair_counts"]["vertex_shared"] == 1
    hit = next(row for row in result["violations"] if row["edge"] == [3, 4] and row["face"] == 0)
    assert np.allclose(hit["point"], [0.0, 0.0, 0.0])


def test_edge_shared_foldover_is_reported_by_dihedral_gate():
    positions = np.asarray(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.5, 0.5, 0.0],
        ]
    )
    faces = [(0, 1, 2), (0, 3, 1)]

    result = check_embeddability(positions, faces)

    assert result["ok"] is False
    assert result["violations"] == [
        {
            "kind": "edge_shared_foldover",
            "faces": [0, 1],
            "shared_edge": [0, 1],
            "dihedral_abs_deg": 180.0,
            "threshold_deg": 179.5,
        }
    ]


def test_near_flat_skips_non_hinge_piercing_checks():
    positions = np.asarray(
        [
            [-1.0, -1.0, 0.0],
            [1.0, -1.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, -1.0],
            [0.0, 0.0, 1.0],
            [0.7, 0.0, 0.25],
        ]
    )
    faces = [(0, 1, 2), (3, 4, 5)]

    result = check_embeddability(positions, faces, near_flat=True)

    assert result["ok"] is True
    assert result["violations"] == []
    assert result["face_pair_counts"]["disconnected"] == 0


def test_layer_contact_is_reported_separately_from_violations():
    positions = np.asarray(
        [
            [0.0, 0.0, 0.0],
            [2.0, 0.0, 0.0],
            [0.0, 2.0, 0.0],
            [0.5, 0.5, 0.0],
            [1.5, 0.5, 0.0],
            [0.5, 1.5, 0.0],
        ]
    )
    faces = [(0, 1, 2), (3, 4, 5)]

    result = check_embeddability(positions, faces)

    assert result["ok"] is True
    assert result["violations"] == []
    assert result["layer_contact_count"] == 1
