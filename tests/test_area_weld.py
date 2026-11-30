"""Regression gates for explicit FOLD area-weld authoring.

The source has two coincident sheets, four intended gray square area bonds,
and zero-width slit lips which must remain distinct material vertices.  These
tests prove that rich area semantics lower to the pre-existing exact-node pairs
without changing the mechanical model.
"""
from __future__ import annotations

import copy
import json
import subprocess
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.area_weld import AreaWeldError, author_area_welds
from scripts.bar_hinge_static import BarHingeModel
from scripts.export_playground_json import serialize_model
from scripts.fold_to_playground import fold_to_playground
from scripts.playground_to_fold import playground_to_fold


SOURCE = PROJECT_ROOT / "tests" / "fixtures" / "area_weld" / "slit.fold"

# Upper source faces N/W/E/S, then explicitly selected lower-sheet faces.
# The lower material vertices are exactly +44; face indices are not +44 because
# the source face ordering interleaves the two sheets.
GRAY_DECLARATIONS = [
    {
        "id": "gray_N",
        "face_a": "f_29",
        "face_b": "f_66",
        "vertex_pairs": [["v_2", "v_46"], ["v_3", "v_47"], ["v_9", "v_53"], ["v_8", "v_52"]],
    },
    {
        "id": "gray_W",
        "face_a": "f_11",
        "face_b": "f_48",
        "vertex_pairs": [["v_12", "v_56"], ["v_13", "v_57"], ["v_19", "v_63"], ["v_18", "v_62"]],
    },
    {
        "id": "gray_E",
        "face_a": "f_15",
        "face_b": "f_52",
        "vertex_pairs": [["v_16", "v_60"], ["v_17", "v_61"], ["v_23", "v_67"], ["v_22", "v_66"]],
    },
    {
        "id": "gray_S",
        "face_a": "f_34",
        "face_b": "f_71",
        "vertex_pairs": [["v_26", "v_70"], ["v_27", "v_71"], ["v_33", "v_77"], ["v_32", "v_76"]],
    },
]

# The zero-width source has eight undirected lip pairs (four on each sheet),
# i.e. 16 directed lip incidences / endpoint values.  They are intentionally
# absent from the 16 gray-area exact-node pairs.
FREE_SLIT_LIP_PAIRS = [
    (36, 37), (38, 39), (40, 41), (42, 43),
    (80, 81), (82, 83), (84, 85), (86, 87),
]


def _source() -> dict:
    return json.loads(SOURCE.read_text())


def _model(fold: dict) -> BarHingeModel:
    stiffness = (fold.get("x_origami_design_playground") or {}).get("stiffness") or {}
    return BarHingeModel.from_fold(
        fold,
        axial_stiffness=float(stiffness.get("axial", 20.0)),
        crease_stiffness=float(stiffness.get("crease", 0.7)),
        facet_stiffness=float(stiffness.get("facet", 0.7)),
    )


def _hinge_signature(model: BarHingeModel) -> list[tuple]:
    return [
        (hinge.source, hinge.assignment, hinge.rest_angle, hinge.face_a, hinge.face_b, hinge.kind)
        for hinge in model.hinges
    ]


def _synthetic_two_face_fold(coords: list[list[float]]) -> dict:
    return {
        "vertices_coords": coords,
        "faces_vertices": [[0, 1, 2, 3], [4, 5, 6, 7]],
        "x_origami_design_vertex_ids": [f"v_{index}" for index in range(8)],
        "x_origami_design_face_ids": ["f_a", "f_b"],
    }


def _synthetic_declaration(pairs: list[list[str]]) -> list[dict]:
    return [{"id": "synthetic", "face_a": "f_a", "face_b": "f_b", "vertex_pairs": pairs}]


def test_four_gray_area_weld_records_are_idempotent_and_mechanically_inert():
    source = _source()
    before = _model(source)
    annotated = author_area_welds(source, GRAY_DECLARATIONS)
    after = _model(annotated)

    # Exact source topology: the rich annotation must not alter its model.
    assert (before.original_node_count, before.node_count, len(before.weld_pairs), len(before.triangles)) == (88, 72, 16, 116)
    assert serialize_model(before) == serialize_model(after)
    assert _hinge_signature(before) == _hinge_signature(after)
    assert annotated["x_origami_design_weld_pairs"] == source["x_origami_design_weld_pairs"]

    # The explicit original identities and source polygons survive authoring.
    assert annotated["x_origami_design_vertex_ids"] == [f"v_{index}" for index in range(88)]
    assert annotated["x_origami_design_face_ids"] == [f"f_{index}" for index in range(74)]
    for key in ("vertices_coords", "faces_vertices", "edges_vertices", "edges_assignment", "edges_foldAngle", "x_origami_design_vertices_dev"):
        assert annotated[key] == source[key]

    records = annotated["x_origami_design_playground"]["weld_records"]
    assert records == [
        {
            "type": "area_weld",
            **declaration,
            "law": "exact_node_identification",
            "coincidence_tolerance": 1.0e-9,
        }
        for declaration in GRAY_DECLARATIONS
    ]
    assert author_area_welds(annotated, GRAY_DECLARATIONS) == annotated

    # Eight undirected free lips / sixteen directed endpoint incidences remain
    # separate canonical DOFs; no accidental proximity weld healed a slit.
    assert len(FREE_SLIT_LIP_PAIRS) * 2 == 16
    welded = {tuple(sorted(pair)) for pair in annotated["x_origami_design_weld_pairs"]}
    assert not welded.intersection({tuple(sorted(pair)) for pair in FREE_SLIT_LIP_PAIRS})
    for left, right in FREE_SLIT_LIP_PAIRS:
        assert after.original_to_canonical[left] != after.original_to_canonical[right]


def test_unwelded_original_sheets_lower_to_same_canonical_model_and_preserve_anchors():
    source = _source()
    already_welded = author_area_welds(source, GRAY_DECLARATIONS)
    unwelded = copy.deepcopy(source)
    unwelded["x_origami_design_weld_pairs"] = []
    unwelded.setdefault("x_origami_design_playground", {}).pop("weld_records", None)
    authored_from_open = author_area_welds(unwelded, GRAY_DECLARATIONS)

    current = _model(already_welded)
    reconstructed = _model(authored_from_open)
    assert serialize_model(reconstructed) == serialize_model(current)
    assert reconstructed.original_to_canonical.tolist() == current.original_to_canonical.tolist()

    # This source anchors only original upper-sheet indices.  Compare their
    # actual canonical mapping; do not assert equivalence for different IDs.
    anchors = source["x_origami_design_playground"]["anchors"]
    for anchor in anchors:
        node = int(anchor["node"])
        assert reconstructed.original_to_canonical[node] == current.original_to_canonical[node]
    payload_current = fold_to_playground(already_welded, name="area_weld_current")
    payload_reconstructed = fold_to_playground(authored_from_open, name="area_weld_reconstructed")
    assert payload_current["anchors"] == payload_reconstructed["anchors"] == anchors


def test_import_roundtrip_keeps_rich_records_original_faces_and_development():
    source = _source()
    annotated = author_area_welds(source, GRAY_DECLARATIONS)
    payload = fold_to_playground(annotated, name="area_weld_roundtrip")

    assert payload["weld_records"] == annotated["x_origami_design_playground"]["weld_records"]
    assert payload["faces_vertices"] == source["faces_vertices"]
    assert payload["x_origami_design_face_ids"] == [f"f_{index}" for index in range(74)]
    assert len(payload["x_flat_development"]) == 88
    assert [row[:2] for row in payload["x_flat_development"]] == source["x_origami_design_vertices_dev"]

    reexported = playground_to_fold(payload, name="area_weld_reexport")
    assert reexported["x_origami_design_playground"]["weld_records"] == payload["weld_records"]
    assert reexported["x_origami_design_playground"]["faces_vertices"] == source["faces_vertices"]
    assert reexported["faces_vertices"] == source["faces_vertices"]
    assert reexported["x_origami_design_face_ids"] == [f"f_{index}" for index in range(74)]
    assert reexported["vertices_coords"][2] == reexported["vertices_coords"][46]
    assert reexported["x_origami_design_vertices_dev"][2] != reexported["x_origami_design_vertices_dev"][46]

    reimported = fold_to_playground(reexported, name="area_weld_reimport")
    assert reimported["model"] == payload["model"]
    assert reimported["weld_records"] == payload["weld_records"]
    assert reimported["faces_vertices"] == payload["faces_vertices"]
    assert reimported["x_origami_design_face_ids"] == payload["x_origami_design_face_ids"]


def test_generic_legacy_record_never_suppresses_requested_area_annotation():
    source = _source()
    source.setdefault("x_origami_design_playground", {})["weld_records"] = [{
        "type": "seam",
        "id": "legacy_same_physical_pairs",
        "vertex_pairs": [[2, 46], [3, 47], [8, 52], [9, 53]],
    }]
    authored = author_area_welds(source, [GRAY_DECLARATIONS[0]])
    records = authored["x_origami_design_playground"]["weld_records"]
    assert [record["type"] for record in records] == ["seam", "area_weld"]
    assert records[1]["face_a"] == "f_29" and records[1]["face_b"] == "f_66"
    assert len(authored["x_origami_design_weld_pairs"]) == 16


def test_converter_rejects_area_record_missing_from_active_raw_lowering():
    annotated = author_area_welds(_source(), GRAY_DECLARATIONS)
    annotated["x_origami_design_weld_pairs"] = annotated["x_origami_design_weld_pairs"][1:]
    with pytest.raises(ValueError, match="disagree with x_origami_design_weld_pairs"):
        fold_to_playground(annotated, name="missing_area_lowering")


def test_nondefault_coincidence_tolerance_is_persisted_and_honored_by_converter():
    source = _source()
    source["vertices_coords"][46][0] += 0.005
    authored = author_area_welds(source, [GRAY_DECLARATIONS[0]], tolerance=0.01)
    record = authored["x_origami_design_playground"]["weld_records"][0]
    assert record["coincidence_tolerance"] == pytest.approx(0.01)
    # Converter validates the persisted record tolerance, not an unrelated
    # hard-coded default, while still lowering to the raw exact-node pair.
    payload = fold_to_playground(authored, name="tolerance_persisted")
    assert payload["topology"]["weld_pair_count"] == 16


@pytest.mark.parametrize(
    ("declarations", "match"),
    [
        (GRAY_DECLARATIONS[:1] + [{**GRAY_DECLARATIONS[1], "vertex_pairs": GRAY_DECLARATIONS[1]["vertex_pairs"][:-1]}], "complete faces"),
        ([{**GRAY_DECLARATIONS[0], "face_b": "f_65"}], "bijection over both complete face rings"),
    ],
)
def test_actual_source_rejects_missing_pair_and_wrong_face(declarations: list[dict], match: str):
    with pytest.raises(AreaWeldError, match=match):
        author_area_welds(_source(), declarations)


def test_rejects_crossing_correspondence_before_any_proximity_or_weld_mutation():
    # All coordinates are deliberately coincident so the rejection specifically
    # proves ring-order validation rather than a gap/proximity failure.
    fold = _synthetic_two_face_fold([[0.0, 0.0, 0.0] for _ in range(8)])
    crossing = _synthetic_declaration(
        [["v_0", "v_4"], ["v_1", "v_6"], ["v_2", "v_5"], ["v_3", "v_7"]]
    )
    with pytest.raises(AreaWeldError, match="cyclic face-ring adjacency"):
        author_area_welds(fold, crossing)


def test_rejects_unsupported_degenerate_patch_triangulation():
    coords = [[float(index), 0.0, 0.0] for index in range(4)]
    fold = _synthetic_two_face_fold(coords + [row[:] for row in coords])
    declaration = _synthetic_declaration(
        [["v_0", "v_4"], ["v_1", "v_5"], ["v_2", "v_6"], ["v_3", "v_7"]]
    )
    with pytest.raises(AreaWeldError, match="unsupported triangulation"):
        author_area_welds(fold, declaration)


def test_rejects_zero_area_bow_tie_even_when_fan_has_n_minus_two_triangles():
    # Both fan triangles are individually nondegenerate, but the polygon ring
    # has cancelled signed area and therefore represents no weldable patch.
    bow_tie = [[0.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]]
    fold = _synthetic_two_face_fold(bow_tie + [row[:] for row in bow_tie])
    declaration = _synthetic_declaration(
        [["v_0", "v_4"], ["v_1", "v_5"], ["v_2", "v_6"], ["v_3", "v_7"]]
    )
    with pytest.raises(AreaWeldError, match="zero-area polygon"):
        author_area_welds(fold, declaration)


def test_rejects_excessive_existing_gap_without_moving_geometry():
    source = _source()
    source["vertices_coords"][46][0] += 0.01
    before = copy.deepcopy(source["vertices_coords"])
    with pytest.raises(AreaWeldError, match="above tolerance"):
        author_area_welds(source, GRAY_DECLARATIONS, tolerance=1.0e-6)
    assert source["vertices_coords"] == before


def test_cli_authors_fold_playground_and_evidence_report(tmp_path: Path):
    declarations = tmp_path / "gray-area-welds.json"
    output_fold = tmp_path / "annotated.fold"
    output_playground = tmp_path / "annotated.playground.json"
    report = tmp_path / "report.json"
    declarations.write_text(json.dumps({"area_welds": GRAY_DECLARATIONS}))

    result = subprocess.run(
        [
            sys.executable,
            str(PROJECT_ROOT / "scripts" / "area_weld.py"),
            str(SOURCE),
            str(declarations),
            str(output_fold),
            str(output_playground),
            "--report",
            str(report),
        ],
        cwd=PROJECT_ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    assert "16 exact-node pairs" in result.stdout
    fold = json.loads(output_fold.read_text())
    payload = json.loads(output_playground.read_text())
    evidence = json.loads(report.read_text())
    assert len(fold["x_origami_design_weld_pairs"]) == 16
    assert [record["id"] for record in payload["weld_records"]] == [item["id"] for item in GRAY_DECLARATIONS]
    assert evidence["area_weld_count"] == 4
    assert evidence["law"] == "exact_node_identification"
