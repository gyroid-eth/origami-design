from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from scripts.geometry_contact import (
    contact_penalty,
    count_self_intersections,
    point_triangle_distance_gradient,
    segment_segment_distance_gradient,
    tri_tri_intersect,
)

FIXTURE_DIR = PROJECT_ROOT / "tests" / "fixtures" / "kresling_chain_stations"


# ---------------------------------------------------------------------------
# Unit-level positive / negative / coplanar controls
# ---------------------------------------------------------------------------


def test_separated_triangles_do_not_intersect() -> None:
    v = [[0, 0, 0], [1, 0, 0], [0, 1, 0]]
    u = [[10, 10, 10], [11, 10, 10], [10, 11, 10]]
    assert tri_tri_intersect(v, u) is False


def test_crossing_triangles_intersect() -> None:
    v = [[-1, -1, 0], [1, -1, 0], [0, 1, 0]]
    u = [[-1, 0, -1], [1, 0, -1], [0, 0, 1]]
    assert tri_tri_intersect(v, u) is True


def test_penetrating_nonplanar_triangles_intersect() -> None:
    v = [[0, 0, -1], [2, 0, -1], [1, 2, 1]]
    u = [[0, 1, -1], [2, 1, 1], [1, -1, 0]]
    assert tri_tri_intersect(v, u) is True


def test_coplanar_overlap_is_treated_as_no_intersection() -> None:
    # Deliberate: this module's coplanar branch is a documented blind spot
    # (see geometry_contact.py docstring), not an accident. Flat/near-flat
    # origami states put many facets in the same plane; a naive 2D overlap
    # test there would flood P1 with false positives.
    v = [[0, 0, 0], [2, 0, 0], [0, 2, 0]]
    u = [[1, 0, 0], [3, 0, 0], [1, 2, 0]]
    assert tri_tri_intersect(v, u) is False


def test_coplanar_separated_triangles_do_not_intersect() -> None:
    v = [[0, 0, 0], [2, 0, 0], [0, 2, 0]]
    u = [[5, 0, 0], [7, 0, 0], [5, 2, 0]]
    assert tri_tri_intersect(v, u) is False


def test_shared_vertex_triangles_excluded_from_pair_scan() -> None:
    positions = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]]
    triangles = [[0, 1, 2], [1, 2, 3]]  # shares edge (1, 2)
    pairs = count_self_intersections(positions, triangles, exclude_shared_vertices=True)
    assert pairs == []


def test_shared_vertex_triangles_included_when_flag_off() -> None:
    positions = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]]
    triangles = [[0, 1, 2], [1, 2, 3]]
    pairs = count_self_intersections(positions, triangles, exclude_shared_vertices=False)
    # Adjacent facets sharing an edge are expected to register as "touching"
    # once shared-vertex exclusion is disabled.
    assert pairs == [(0, 1)]


def test_point_triangle_distance_gradient_moves_point_away_from_face() -> None:
    result = point_triangle_distance_gradient(
        [0.25, 0.25, 0.02],
        [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    )
    assert result.distance == pytest.approx(0.02)
    assert result.barycentric == pytest.approx((0.5, 0.25, 0.25))
    assert result.grad_point.tolist() == pytest.approx([0.0, 0.0, 1.0])


def test_segment_segment_distance_gradient_moves_segments_apart() -> None:
    result = segment_segment_distance_gradient(
        [0, 0, 0],
        [1, 0, 0],
        [0.5, 0.1, 0.02],
        [0.5, 1.0, 0.02],
    )
    assert result.distance < 0.11
    assert 0.0 < result.s < 1.0
    assert result.t == pytest.approx(0.0)
    assert result.grad_b0[1] > 0.0


def test_contact_penalty_pushes_nearby_nonadjacent_elements_apart() -> None:
    positions = np.asarray(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.25, 0.25, 0.04],
            [0.85, 0.25, 0.04],
            [0.25, 0.85, 0.04],
        ],
        dtype=float,
    )
    triangles = [(0, 1, 2), (3, 4, 5)]
    before = contact_penalty(positions, triangles, d0=0.10, stiffness=5.0)
    assert before.energy > 0.0
    assert before.active_element_count > 0

    moved = positions - 0.02 * before.gradient
    after = contact_penalty(moved, triangles, d0=0.10, stiffness=5.0)
    assert after.energy < before.energy


# ---------------------------------------------------------------------------
# Kresling chain fixture: real physical geometry, real positive+negative
# controls, pinned to the numbers established in LOG_2026-07-09T1703's
#追補 (Moller judgment: S1=3, C1=5, C2=5, A/B=0 pairs; symmetric sweep=0).
# ---------------------------------------------------------------------------


def _load_triangles() -> list[tuple[int, int, int]]:
    with (FIXTURE_DIR / "triangles.json").open() as f:
        payload = json.load(f)
    return [tuple(t) for t in payload["triangles"]]


def _load_manifest() -> dict:
    with (FIXTURE_DIR / "manifest.json").open() as f:
        return json.load(f)


def test_kresling_chain_stations_match_expected_self_intersection_counts() -> None:
    triangles = _load_triangles()
    manifest = _load_manifest()
    for station in manifest["stations"]:
        with (FIXTURE_DIR / station["file"]).open() as f:
            state = json.load(f)
        pairs = count_self_intersections(state["positions"], triangles)
        assert len(pairs) == station["expected_self_intersection_pairs"], (
            f"{station['label']}: expected "
            f"{station['expected_self_intersection_pairs']} self-intersecting "
            f"pairs, got {len(pairs)}: {pairs}"
        )


def test_kresling_symmetric_sweep_states_are_all_clean() -> None:
    triangles = _load_triangles()
    sweep_dir = FIXTURE_DIR / "sweep_symmetric_states"
    state_files = sorted(sweep_dir.glob("state_*.json"))
    assert len(state_files) == 9
    for state_file in state_files:
        with state_file.open() as f:
            state = json.load(f)
        pairs = count_self_intersections(state["positions"], triangles)
        assert pairs == [], f"{state_file.name}: expected clean, got {pairs}"
