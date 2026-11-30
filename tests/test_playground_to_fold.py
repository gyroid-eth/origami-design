from __future__ import annotations

import copy
import json
import sys
from collections import Counter
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.build_os_manifest import _curated_kresling_payload
from scripts.fold_to_playground import fold_to_playground
from scripts.fold_to_svg import fold_to_svg
from scripts.playground_to_fold import playground_to_fold
from scripts.svg_to_playground import svg_to_playground

KRESLING = PROJECT_ROOT / "webdemo" / "data" / "playground_kresling.json"
KRESLING_FOLDWELD = PROJECT_ROOT / "webdemo" / "data" / "playground_kresling_foldweld.json"
AREA_WELD_FOLD = PROJECT_ROOT / "tests" / "fixtures" / "area_weld" / "area_weld.fold"


def _load_kresling() -> dict:
    return json.loads(KRESLING.read_text())


def _load_kresling_foldweld() -> dict:
    return json.loads(KRESLING_FOLDWELD.read_text())


def _edge_assignment_counts(payload: dict) -> Counter:
    return Counter(edge.get("assignment") for edge in payload["edges"])


def _cp_segment_signature(payload: dict) -> list[tuple[str, tuple[tuple[float, float], tuple[float, float]]]]:
    node_by_id = {node["id"]: node for node in payload["nodes"]}
    out = []
    for edge in payload["edges"]:
        a = tuple(round(float(v), 6) for v in node_by_id[edge["vertices"][0]]["dev"])
        b = tuple(round(float(v), 6) for v in node_by_id[edge["vertices"][1]]["dev"])
        out.append((edge["assignment"], tuple(sorted((a, b)))))
    return sorted(out)


def _edge_length_multiset(payload: dict) -> list[float]:
    node_by_id = {node["id"]: node for node in payload["nodes"]}
    lengths = []
    for edge in payload["edges"]:
        ax, ay = node_by_id[edge["vertices"][0]]["dev"]
        bx, by = node_by_id[edge["vertices"][1]]["dev"]
        lengths.append(round(((float(ax) - float(bx)) ** 2 + (float(ay) - float(by)) ** 2) ** 0.5, 6))
    return sorted(lengths)


def _edge_angles_by_id(payload: dict) -> dict[str, float]:
    return {edge["id"]: round(float(edge.get("target_fold_angle_deg", 0.0)), 6) for edge in payload["edges"]}


def _edge_roles_by_id(payload: dict) -> dict[str, tuple[str, bool, bool]]:
    return {
        edge["id"]: (
            edge.get("role"),
            bool(edge.get("is_manufacturing_crease")),
            bool(edge.get("is_simulation_hinge")),
        )
        for edge in payload["edges"]
    }


def _assert_open_fold_weld_payload(payload: dict, source: dict) -> None:
    assert payload["default_progress"] == 0.0
    assert payload["stiffness"] == {
        "axial": 30.0,
        "crease": 0.8,
        "facet": 0.8,
        "fold_angle_scale": 1.0,
        "hinge_rest": "embedding",
    }
    assert payload["topology"]["original_nodes"] == 14
    assert payload["topology"]["canonical_nodes"] == 14
    assert payload["topology"]["weld_pair_count"] == 0
    assert payload["topology"]["max_preweld_gap"] == 0.0
    assert len(payload["nodes"]) == 14
    assert len(payload["edges"]) == 25
    assert len(payload["model"]["triangles"]) == 12
    assert payload["model"]["node_count"] == 14
    assert len(payload["x_folded_embedding"]) == 14
    assert len(payload["x_flat_development"]) == 14
    assert len(payload["faces_vertices"]) == 12
    assert payload["weld_records"][0]["weld_edges"] == ["e_column_0", "e_column_6"]
    assert payload["weld_records"][0]["edge_pairs"] == [["e_column_0", "e_column_6"]]
    assert "vertex_pairs" not in payload["weld_records"][0]
    assert _edge_assignment_counts(payload) == _edge_assignment_counts(source)
    assert _cp_segment_signature(payload) == _cp_segment_signature(source)
    assert _edge_length_multiset(payload) == _edge_length_multiset(source)
    assert _edge_angles_by_id(payload) == _edge_angles_by_id(source)
    assert _edge_roles_by_id(payload) == _edge_roles_by_id(source)


def test_kresling_playground_to_fold_roundtrip_preserves_open_geometry_and_metadata():
    source = _curated_kresling_payload()
    foldweld_source = _load_kresling_foldweld()
    canonical = _load_kresling()
    fold = playground_to_fold(source, name="kresling")
    meta = fold["x_origami_design_playground"]

    assert len(fold["vertices_coords"]) == 14
    assert len(fold["edges_vertices"]) == 25
    assert len(fold["faces_vertices"]) == 12
    assert Counter(fold["edges_assignment"]) == _edge_assignment_counts(source)
    assert fold["x_origami_design_weld_pairs"] == []
    assert fold["x_origami_design_declared_weld_pairs"] == []
    assert meta["stiffness"] == foldweld_source["stiffness"]
    assert meta["stiffness"]["hinge_rest"] == "embedding"
    assert meta["provenance"]["canonical_source_stiffness"] == canonical["stiffness"]
    assert meta["provenance"]["canonical_source_hinge_rest"] == "embedding"
    assert meta["weld_records"][0]["weld_edges"] == ["e_column_0", "e_column_6"]
    assert "vertex_pairs" not in meta["weld_records"][0]

    roundtrip = fold_to_playground(fold, name="kresling")
    _assert_open_fold_weld_payload(roundtrip, source)
    assert Counter(h["assignment"] for h in roundtrip["model"]["hinges"]) == Counter(
        h["assignment"] for h in source["model"]["hinges"]
    )
    assert roundtrip["provenance"]["playground_metadata"]["canonical_source_stiffness"] == canonical["stiffness"]


def test_kresling_fold_to_svg_roundtrip_preserves_open_geometry_metadata_and_colours():
    source = _curated_kresling_payload()
    canonical = _load_kresling()
    fold = playground_to_fold(source, name="kresling")
    svg = fold_to_svg(fold)

    assert 'stroke="#ff0000"' in svg
    assert 'stroke="#0000ff"' in svg
    assert 'stroke="#000000"' in svg
    assert "stroke-dasharray" in svg
    assert 'id="origami-design-metadata"' in svg

    roundtrip = svg_to_playground(svg, name="kresling")
    assert roundtrip["provenance"]["source_format"] == "SVG"
    _assert_open_fold_weld_payload(roundtrip, source)
    assert roundtrip["provenance"]["playground_metadata"]["canonical_source_stiffness"] == canonical["stiffness"]


def test_zero_active_area_weld_source_preserves_material_faces_ids_and_no_pairs():
    """Unwelding every area bond must not fall back to lossy CP face extraction."""
    open_fold = json.loads(AREA_WELD_FOLD.read_text())
    open_fold["x_origami_design_weld_pairs"] = []
    open_fold["x_origami_design_declared_weld_pairs"] = []
    open_fold["x_origami_design_playground"]["weld_records"] = []
    payload = fold_to_playground(open_fold, name="zero_active_area_weld")
    source = {
        "version": 1,
        "vertexIds": [node["id"] for node in sorted(payload["nodes"], key=lambda node: node["original_index"])],
        "faces": copy.deepcopy(payload["faces_vertices"]),
        "faceIds": copy.deepcopy(payload["x_origami_design_face_ids"]),
    }
    payload["x_area_weld_source"] = source

    exported = playground_to_fold(payload, name="zero_active_area_weld")
    assert len(exported["faces_vertices"]) == 74
    assert exported["faces_vertices"] == payload["faces_vertices"]
    assert exported["x_origami_design_face_ids"] == payload["x_origami_design_face_ids"]
    assert exported["x_origami_design_weld_pairs"] == []
    assert exported["x_origami_design_declared_weld_pairs"] == []

    reimported = fold_to_playground(exported, name="zero_active_area_weld")
    assert reimported["faces_vertices"] == payload["faces_vertices"]
    assert reimported["x_origami_design_face_ids"] == payload["x_origami_design_face_ids"]
    assert reimported["model"]["weld_pairs"] == []

    stale = copy.deepcopy(payload)
    stale["x_area_weld_source"]["faceIds"][0] = "stale-face-id"
    fallback = playground_to_fold(stale, name="stale_zero_active_area_weld")
    assert "x_origami_design_face_ids" not in fallback
