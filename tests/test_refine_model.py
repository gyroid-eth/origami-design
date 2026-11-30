from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from scripts.analyze_ab import load_playground_model, load_state
from scripts.bar_hinge_static import signed_dihedral, wrapped_angle_diff
from scripts.refine_model import edge_key, make_staggered_band, map_positions, refine_payload, staggered_sector_alphas

FIXTURE_DIR = PROJECT_ROOT / "tests" / "fixtures" / "kresling_refined_L1"
SOURCE_MODEL = FIXTURE_DIR / "source_model.json"
CHAIN_STATIONS = PROJECT_ROOT / "tests" / "fixtures" / "kresling_chain_stations"


def _load_source_payload() -> dict:
    if not SOURCE_MODEL.exists():
        pytest.skip(f"missing fixture {SOURCE_MODEL}")
    return json.loads(SOURCE_MODEL.read_text())


def _unique_edges(triangles: list[list[int]] | list[tuple[int, int, int]]) -> set[tuple[int, int]]:
    edges: set[tuple[int, int]] = set()
    for tri in triangles:
        a, b, c = [int(v) for v in tri]
        edges.add(edge_key(a, b))
        edges.add(edge_key(b, c))
        edges.add(edge_key(c, a))
    return edges


def _write_tmp_model(tmp_path: Path, payload: dict, name: str = "model.json") -> Path:
    path = tmp_path / name
    path.write_text(json.dumps(payload, indent=2) + "\n")
    return path


def test_midpoint_subdivision_counts_preserve_euler_characteristic() -> None:
    source = _load_source_payload()
    refined, info = refine_payload(source, facet_kb_kc=10.0)
    source_model = source["model"]
    refined_model = refined["model"]
    source_edges = _unique_edges(source_model["triangles"])
    refined_edges = _unique_edges(refined_model["triangles"])

    v0 = int(source_model["node_count"])
    e0 = len(source_edges)
    f0 = len(source_model["triangles"])
    assert refined_model["node_count"] == v0 + e0
    assert len(refined_model["triangles"]) == 4 * f0
    assert len(refined_edges) == 2 * e0 + 3 * f0
    assert refined_model["node_count"] - len(refined_edges) + len(refined_model["triangles"]) == v0 - e0 + f0
    assert info["refined_counts"] == {
        "nodes": 36,
        "edges": 84,
        "triangles": 48,
        "bars": 84,
        "hinges": 60,
        "crease_hinges": 24,
        "facet_hinges": 36,
    }


def test_rest_embedding_has_zero_hinge_residual_and_zero_energy(tmp_path: Path) -> None:
    source = _load_source_payload()
    refined, _info = refine_payload(source, facet_kb_kc=10.0)
    model_path = _write_tmp_model(tmp_path, refined)
    _payload, model, _hash = load_playground_model(model_path)
    components = model.components(model.positions0)
    assert components["axial"] == pytest.approx(0.0, abs=1e-8)
    assert components["crease"] == pytest.approx(0.0, abs=1e-8)
    assert components["facet_bend"] == pytest.approx(0.0, abs=1e-8)
    for hinge in model.hinges:
        theta = signed_dihedral(model.positions0, hinge.face_a, hinge.face_b, hinge.edge)
        assert wrapped_angle_diff(theta, hinge.rest_angle) == pytest.approx(0.0, abs=1e-8)


def test_split_crease_hinges_preserve_parent_total_stiffness() -> None:
    source = _load_source_payload()
    refined, _info = refine_payload(source, facet_kb_kc=100.0)
    rows = refined["model"]["metadata"]["parent_hinge_children"]
    assert len(rows) == len(source["model"]["hinges"]) == 12
    for row in rows:
        assert len(row["children"]) == 2
        assert row["child_stiffness_sum"] == pytest.approx(row["parent_stiffness"], rel=1e-12, abs=1e-12)


def test_axial_child_edges_preserve_parent_EA() -> None:
    source = _load_source_payload()
    refined, _info = refine_payload(source, facet_kb_kc=10.0)
    source_bars = {edge_key(bar["i"], bar["j"]): bar for bar in source["model"]["bars"]}
    refined_bars = {edge_key(bar["i"], bar["j"]): bar for bar in refined["model"]["bars"]}
    midpoint = {
        tuple(int(part) for part in label.split(",")): int(node)
        for label, node in refined["model"]["metadata"]["midpoint_of_edges"].items()
    }
    for parent_key, parent_bar in source_bars.items():
        mid = midpoint[parent_key]
        parent_ea = float(parent_bar["stiffness"]) * float(parent_bar["length0"])
        for child_key in (edge_key(parent_key[0], mid), edge_key(mid, parent_key[1])):
            child = refined_bars[child_key]
            assert float(child["stiffness"]) * float(child["length0"]) == pytest.approx(parent_ea)
            assert float(child["stiffness"]) == pytest.approx(2.0 * float(parent_bar["stiffness"]))


def test_map_state_midpoints_are_endpoint_averages() -> None:
    source = _load_source_payload()
    refined, _info = refine_payload(source, facet_kb_kc=10.0)
    source_state = json.loads((CHAIN_STATIONS / "state_A.json").read_text())["positions"]
    midpoint = {
        tuple(int(part) for part in label.split(",")): int(node)
        for label, node in refined["model"]["metadata"]["midpoint_of_edges"].items()
    }
    mapped = map_positions(np.asarray(source_state, dtype=float), midpoint)
    assert mapped.shape == (36, 3)
    np.testing.assert_allclose(mapped[:12], np.asarray(source_state, dtype=float), atol=0.0)
    for (a, b), mid in midpoint.items():
        np.testing.assert_allclose(mapped[mid], (mapped[a] + mapped[b]) * 0.5, atol=0.0)


def test_staggered_sector_band_keeps_endpoints_and_staggers_sector_progress() -> None:
    source = _load_source_payload()
    refined, _info = refine_payload(source, facet_kb_kc=10.0)
    state_a = np.asarray(json.loads((FIXTURE_DIR / "state_A_relaxed.json").read_text())["positions"], dtype=float)
    state_b = np.asarray(json.loads((FIXTURE_DIR / "state_B_relaxed.json").read_text())["positions"], dtype=float)
    band = make_staggered_band(
        payload=source,
        refined=refined,
        state_a=state_a,
        state_b=state_b,
        image_count=5,
        lag=0.4,
    )

    assert [row["state_index"] for row in band] == [0, 1, 2, 3, 4]
    np.testing.assert_allclose(np.asarray(band[0]["positions"]), state_a)
    np.testing.assert_allclose(np.asarray(band[-1]["positions"]), state_b)
    middle_alphas = band[2]["sector_alphas"]
    assert max(middle_alphas) > min(middle_alphas)
    assert middle_alphas == pytest.approx(staggered_sector_alphas(0.5, 6, lag=0.4))


def test_high_facet_stiffness_mapped_symmetric_barrier_matches_coarse_positive_control(tmp_path: Path) -> None:
    source = _load_source_payload()
    refined, _info = refine_payload(source, facet_kb_kc=1000.0)
    source_path = _write_tmp_model(tmp_path, source, "source.json")
    refined_path = _write_tmp_model(tmp_path, refined, "refined.json")
    _source_payload, source_model, _source_hash = load_playground_model(source_path)
    _refined_payload, refined_model, _refined_hash = load_playground_model(refined_path)
    midpoint = {
        tuple(int(part) for part in label.split(",")): int(node)
        for label, node in refined["model"]["metadata"]["midpoint_of_edges"].items()
    }

    source_a = load_state(CHAIN_STATIONS / "state_A.json", model=source_model)
    refined_a = map_positions(source_a, midpoint)
    coarse_base = source_model.energy(source_a)
    refined_base = refined_model.energy(refined_a)

    coarse_rel: list[float] = []
    refined_rel: list[float] = []
    for state_file in sorted((CHAIN_STATIONS / "sweep_symmetric_states").glob("state_*.json")):
        state = load_state(state_file, model=source_model)
        coarse_rel.append(source_model.energy(state) - coarse_base)
        refined_rel.append(refined_model.energy(map_positions(state, midpoint)) - refined_base)

    assert max(coarse_rel) == pytest.approx(1529.28, rel=0.20)
    assert max(refined_rel) == pytest.approx(max(coarse_rel), rel=0.20)
