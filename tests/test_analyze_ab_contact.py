from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def _run_analyze(args: list[str], *, timeout: int = 180) -> dict:
    result = subprocess.run(
        [sys.executable, str(PROJECT_ROOT / "scripts/analyze_ab.py"), *args],
        cwd=PROJECT_ROOT,
        check=True,
        text=True,
        capture_output=True,
        timeout=timeout,
    )
    return json.loads(result.stdout)


def test_miura_contact_penalty_negative_control_keeps_barrier(tmp_path: Path) -> None:
    fixture = PROJECT_ROOT / "tests/fixtures/miura3x3_node6_snap"
    out_dir = tmp_path / "miura_contact"
    summary = _run_analyze(
        [
            "--model",
            str(fixture / "model.json"),
            "--state-a",
            str(fixture / "state_a.json"),
            "--state-b",
            str(fixture / "state_b.json"),
            "--contact",
            "penalty",
            "--dump-states",
            "--out",
            str(out_dir),
        ],
    )
    assert summary["inputs"]["saddle_method"] == "arclength"
    assert summary["inputs"]["chain_arclength_fallback"] is False
    assert summary["contact"]["enabled"] is True
    assert summary["contact"]["applied_to_path"] is False
    assert summary["barrier"]["forward_A_to_B"] == pytest.approx(0.1309351921467694, abs=1.0e-9)
    assert summary["barrier"]["reverse_B_to_A"] == pytest.approx(2.0385613346206286, abs=1.0e-9)
    assert summary["feasibility"]["path_clean"] is True
    assert (out_dir / "energy_force_curve.png").stat().st_size > 10_000


def test_kresling_contact_penalty_smoke_from_clean_symmetric_band(tmp_path: Path) -> None:
    job = Path("/tmp/origami-analyze/jobs/job-mrd74g6r-de79893a")
    if not (job / "model.json").exists():
        pytest.skip("Kresling contact smoke fixture is generated under /tmp by the live analyzer job")
    out_dir = tmp_path / "kresling_contact"
    summary = _run_analyze(
        [
            "--model",
            str(job / "model.json"),
            "--state-a",
            str(job / "state_a.json"),
            "--state-b",
            str(job / "state_b.json"),
            "--saddle-method",
            "chain",
            "--contact",
            "penalty",
            "--contact-initial-states-dir",
            str(job / "out/states"),
            "--dump-states",
            "--out",
            str(out_dir),
        ],
        timeout=240,
    )
    assert summary["inputs"]["saddle_method"] == "chain"
    assert summary["contact"]["applied_to_path"] is True
    assert summary["contact"]["barrier_kind"] in {"contact_limited", "free_saddle"}
    assert summary["feasibility"]["checked_states"] >= 2 * summary["chain"]["state_count"] - 1
    assert summary["feasibility"]["path_clean"] is True
    forward = summary["rate_limiting_barrier"]["forward_A_to_B"]["barrier"]
    assert 94.7 < float(forward) <= 1535.0
    assert (out_dir / "energy_force_curve.png").stat().st_size > 10_000
