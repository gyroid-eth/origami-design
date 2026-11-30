from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.export_playground_json import model_from_payload
from scripts.generate_otoshibumi_fold import (
    build_otoshibumi_fold,
    validate_otoshibumi_fold,
    write_outputs,
)


def test_otoshibumi_targets_and_integrity() -> None:
    fold = build_otoshibumi_fold(courses=9)
    report = validate_otoshibumi_fold(fold, courses=9)

    assert report["status"] == "pass"
    assert report["proper_crossing_count"] == 0
    assert report["maekawa_internal_pass_count"] == 17
    assert Counter(fold["edges_assignment"]) == {"B": 25, "M": 19, "V": 18, "F": 17}
    assert Counter(fold["edges_foldAngle"]) == {0.0: 42, -90.0: 10, 90.0: 9, -180.0: 9, 180.0: 9}

    semantics = fold["x_origami_design_semantics"]["crease_groups"]
    assert len(semantics["central_zigzag_180"]["edge_ids"]) == 18
    assert len(semantics["long_left_90"]["edge_ids"]) == 10
    assert len(semantics["long_right_90"]["edge_ids"]) == 9
    assert fold["metadata"]["flatFoldable"] is False


def test_optional_paper_bending_refinement_preserves_manufacturing_targets() -> None:
    fold = build_otoshibumi_fold(courses=9, refine_for_paper_bending=True)
    report = validate_otoshibumi_fold(fold, courses=9)
    semantics = fold["x_origami_design_semantics"]

    assert report["status"] == "pass"
    assert report["proper_crossing_count"] == 0
    assert len(fold["vertices_coords"]) == 140
    assert len(fold["edges_vertices"]) == 367
    assert len(fold["faces_vertices"]) == 228
    assert semantics["simulation_mesh"]["manufacturing_geometry_changed"] is False
    assert len(semantics["crease_groups"]["central_zigzag_180"]["edge_ids"]) == 36


def test_otoshibumi_parameter_guards() -> None:
    with pytest.raises(ValueError, match="courses"):
        build_otoshibumi_fold(courses=1)
    with pytest.raises(ValueError, match="crease x positions"):
        build_otoshibumi_fold(left_crease_x_mm=90, right_crease_x_mm=80)


def test_otoshibumi_writes_loadable_app_payload(tmp_path: Path) -> None:
    outputs = write_outputs(tmp_path, courses=9)
    for path in outputs.values():
        assert path.exists() and path.stat().st_size > 0

    fold = json.loads(outputs["fold"].read_text())
    payload = json.loads(outputs["playground"].read_text())
    report = json.loads(outputs["report"].read_text())
    rebuilt = model_from_payload(payload)

    assert payload["schema"] == "origami_design_playground_v1"
    assert payload["default_progress"] == 0.0
    assert payload["stiffness"] == {
        "axial": 60.0,
        "crease": 0.8,
        "facet": 8.0,
        "fold_angle_scale": 1.0,
        "hinge_rest": "fold_angle",
    }
    assert rebuilt.node_count == len(fold["vertices_coords"]) == 42
    assert len(payload["nodes"]) == 42
    assert len(payload["edges"]) == len(fold["edges_vertices"]) == 79
    assert len(rebuilt.triangles) == 57
    assert report["status"] == "pass"
    assert report["playground_counts"]["nodes"] == 42

    crease_hinges = [row for row in payload["model"]["hinges"] if row["kind"] == "crease"]
    target_degrees = Counter(round(row["rest_angle"] * 180.0 / 3.141592653589793) for row in crease_hinges)
    assert target_degrees == {-180: 9, -90: 10, 90: 9, 180: 9}

    svg = outputs["svg"].read_text()
    assert svg.count("<line ") == 62
    assert 'stroke="#ff0000"' in svg
    assert 'stroke="#0000ff"' in svg
    assert 'stroke="#ffff00"' not in svg


def test_otoshibumi_is_registered_in_nature_origami_library() -> None:
    registry_path = PROJECT_ROOT / "webdemo" / "data" / "os_model_manifest.json"
    baked_path = PROJECT_ROOT / "webdemo" / "data" / "converted" / "otoshibumi_zigzag.json"
    registry = json.loads(registry_path.read_text())
    rows = [row for row in registry["models"] if row["name"] == "otoshibumi_zigzag"]

    assert len(rows) == 1
    assert rows[0]["category"] == "Nature Origami"
    assert rows[0]["status"] == "ready"
    assert rows[0]["prebaked"] is True
    assert rows[0]["baked_file"] == baked_path.name

    payload = json.loads(baked_path.read_text())
    assert payload["schema"] == "origami_design_playground_v1"
    assert payload["name"] == "otoshibumi_zigzag"
    assert len(payload["nodes"]) == 42
    targets = Counter(edge["target_fold_angle_deg"] for edge in payload["edges"])
    assert targets[-180.0] == 9
    assert targets[180.0] == 9
    assert targets[-90.0] == 10
    assert targets[90.0] == 9
