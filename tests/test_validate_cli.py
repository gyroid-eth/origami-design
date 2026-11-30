from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from origami_design.authoring import add_vertex, connect, rectangular_sheet, yoshimura
from origami_design.authoring.components import miura_sheet


PROJECT_ROOT = Path(__file__).resolve().parents[1]


def _write_design(path: Path, design) -> Path:
    path.write_text(json.dumps(design.to_dict()) + "\n")
    return path


def _write_payload(path: Path, payload: dict) -> Path:
    path.write_text(json.dumps(payload) + "\n")
    return path


def _run_validate(path: Path, out_dir: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "origami_design.cli", "validate", str(path), "--out", str(out_dir)],
        cwd=PROJECT_ROOT,
        text=True,
        capture_output=True,
        check=False,
    )


def test_validate_cli_green_for_miura_and_yoshimura(tmp_path: Path):
    miura_path = _write_design(tmp_path / "miura.json", miura_sheet(rows=2, cols=2, angle_deg=60.0))
    yoshimura_path = _write_design(tmp_path / "yoshimura.json", yoshimura(rows=1, cols=6, width=120.0))

    miura_result = _run_validate(miura_path, tmp_path / "miura_out")
    yoshimura_result = _run_validate(yoshimura_path, tmp_path / "yoshimura_out")

    assert miura_result.returncode == 0, miura_result.stderr + miura_result.stdout
    assert yoshimura_result.returncode == 0, yoshimura_result.stderr + yoshimura_result.stdout
    for name in ("miura_out", "yoshimura_out"):
        report = json.loads((tmp_path / name / "report.json").read_text())
        assert report["status"] == "pass"
        assert Path(report["outputs"]["cp_png"]).stat().st_size > 1_000
        assert Path(report["outputs"]["violations_png"]).stat().st_size > 1_000
        assert Path(report["outputs"]["playground_payload_json"]).is_file()


def test_validate_cli_red_for_face_coverage_and_maekawa(tmp_path: Path):
    broken_coverage = yoshimura(rows=1, cols=6, width=120.0)
    broken_coverage.faces = broken_coverage.faces[:-1]
    coverage_path = _write_design(tmp_path / "broken_coverage.json", broken_coverage)

    bad_vertex = rectangular_sheet(width=10.0, height=10.0, design_id="bad_maekawa")
    bad_vertex = add_vertex(bad_vertex, (5.0, 5.0))
    for vertex_id in ("v_000", "v_001", "v_002", "v_003"):
        bad_vertex = connect(bad_vertex, "v_004", vertex_id, "M")
    maekawa_path = _write_design(tmp_path / "bad_maekawa.json", bad_vertex)

    coverage_result = _run_validate(coverage_path, tmp_path / "coverage_out")
    maekawa_result = _run_validate(maekawa_path, tmp_path / "maekawa_out")

    assert coverage_result.returncode == 1
    assert maekawa_result.returncode == 1
    coverage_report = json.loads((tmp_path / "coverage_out" / "report.json").read_text())
    maekawa_report = json.loads((tmp_path / "maekawa_out" / "report.json").read_text())
    assert coverage_report["checks"]["face_coverage"]["status"] == "fail"
    assert maekawa_report["checks"]["maekawa"]["status"] == "fail"
    assert any(row["vertex"] == "v_004" for row in maekawa_report["checks"]["maekawa"]["violations"])


def test_validate_cli_playground_self_intersection_warning_controls(tmp_path: Path):
    clean_path = PROJECT_ROOT / "webdemo" / "data" / "playground_miura_vertex.json"
    clean_result = _run_validate(clean_path, tmp_path / "clean_out")
    assert clean_result.returncode == 0, clean_result.stderr + clean_result.stdout
    clean_report = json.loads((tmp_path / "clean_out" / "report.json").read_text())
    clean_check = clean_report["checks"]["self_intersection"]
    assert clean_report["status"] == "pass"
    assert clean_check["status"] == "pass"
    assert clean_check["pair_count"] == 0

    crossing = {
        "schema": "origami_design_playground_v1",
        "name": "crossing_triangles",
        "model": {
            "node_count": 6,
            "positions0": [
                [-1.0, -1.0, 0.0],
                [1.0, -1.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, -0.25, -1.0],
                [0.0, -0.25, 1.0],
                [0.0, 0.75, 0.0],
            ],
            "original_positions": [
                [-1.0, -1.0, 0.0],
                [1.0, -1.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, -0.25, -1.0],
                [0.0, -0.25, 1.0],
                [0.0, 0.75, 0.0],
            ],
            "triangles": [[0, 1, 2], [3, 4, 5]],
        },
    }
    crossing_path = _write_payload(tmp_path / "crossing.json", crossing)
    crossing_result = _run_validate(crossing_path, tmp_path / "crossing_out")
    assert crossing_result.returncode == 0, crossing_result.stderr + crossing_result.stdout
    crossing_report = json.loads((tmp_path / "crossing_out" / "report.json").read_text())
    crossing_check = crossing_report["checks"]["self_intersection"]
    assert crossing_report["status"] == "pass"
    assert crossing_check["status"] == "warning"
    assert crossing_check["severity"] == "warning"
    assert crossing_check["pair_count"] >= 1
    assert crossing_check["states"][0]["pairs"][0]["face_a"] == 0
    assert crossing_check["states"][0]["pairs"][0]["face_b"] == 1
    assert Path(crossing_report["outputs"]["self_intersection_png"]).stat().st_size > 1_000
