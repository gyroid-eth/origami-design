from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from scripts import analyze_ab  # noqa: E402


FIXTURE_DIR = PROJECT_ROOT / "tests/fixtures/analyze_certify/cert-mr8q9rj7-1316742a"


def _two_node_bar_model():
    positions = np.asarray([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]], dtype=float)
    return analyze_ab.BarHingeModel(
        positions0=positions,
        original_positions=positions.copy(),
        original_to_canonical=[0, 1],
        bars=[analyze_ab.Bar(i=0, j=1, length0=1.0, stiffness=1.0, source="bar:0")],
        hinges=[],
        triangles=[],
        weld_pairs=[],
        preweld_gaps=[],
        metadata={"rest_angle_scale": 1.0},
    )


def test_rest_angle_scale_uses_current_state_fold_progress(tmp_path):
    payload_raw = json.loads((FIXTURE_DIR / "model.json").read_text())
    scale = float(payload_raw["current_state"]["fold_progress"])
    first_nonzero = next(
        index
        for index, hinge in enumerate(payload_raw["model"]["hinges"])
        if abs(float(hinge["rest_angle"])) > 1.0e-9
    )

    _payload, scaled_model, scaled_hash = analyze_ab.load_playground_model(FIXTURE_DIR / "model.json")

    unscaled_payload = dict(payload_raw)
    unscaled_payload.pop("current_state", None)
    unscaled_path = tmp_path / "unscaled.json"
    unscaled_path.write_text(json.dumps(unscaled_payload) + "\n")
    _payload_unscaled, unscaled_model, unscaled_hash = analyze_ab.load_playground_model(unscaled_path)

    assert math.isclose(scaled_model.metadata["rest_angle_scale"], scale)
    assert math.isclose(
        scaled_model.hinges[first_nonzero].rest_angle,
        unscaled_model.hinges[first_nonzero].rest_angle * scale,
        rel_tol=0.0,
        abs_tol=1.0e-12,
    )
    assert scaled_hash != unscaled_hash


def test_current_state_hinge_rest_overrides_scaled_model_rest(tmp_path):
    payload = {
        "schema": "origami_design_playground_v1",
        "model": {
            "node_count": 2,
            "positions0": [[0, 0, 0], [1, 0, 0]],
            "original_positions": [[0, 0, 0], [1, 0, 0]],
            "original_to_canonical": [0, 1],
            "bars": [],
            "hinges": [
                {
                    "edge": [0, 1],
                    "face_a": [0, 1, 0],
                    "face_b": [0, 1, 0],
                    "rest_angle": math.pi,
                    "stiffness": 1,
                    "kind": "crease",
                    "assignment": "V",
                    "source": "fold_edge:0",
                }
            ],
            "triangles": [],
        },
        "rest_angle_scale": 0.25,
        "current_state": {
            "hinges": [
                {"canonical_edge": "0,1", "rest_angle_deg": 83.0},
            ]
        },
    }
    path = tmp_path / "model.json"
    path.write_text(json.dumps(payload) + "\n")

    _payload, model, _hash = analyze_ab.load_playground_model(path)

    assert math.isclose(model.hinges[0].rest_angle, math.radians(83.0), abs_tol=1.0e-12)
    assert model.metadata["rest_angle_source"] == "current_state_hinges"


def test_small_parametric_sheet_runtime_rest_reconstructs_zigzag_target(tmp_path):
    payload = {
        "schema": "origami_design_playground_v1",
        "model_source": "sheet",
        "rest_angle_scale": 0.27,
        "interaction_hints": {
            "generated_sheet_params": {
                "foldProgress": 0.27,
                "restAngleDeg": 48.06,
                "angleDeg": 60,
            },
        },
        "model": {
            "node_count": 4,
            "positions0": [[0, 0, 0], [1, 0, 0], [0.5, 1, 0], [1.5, 1, 0]],
            "original_positions": [[0, 0, 0], [1, 0, 0], [0.5, 1, 0], [1.5, 1, 0]],
            "original_to_canonical": [0, 1, 2, 3],
            "bars": [],
            "hinges": [
                {
                    "edge": [0, 1],
                    "face_a": [0, 1, 2],
                    "face_b": [0, 1, 3],
                    "rest_angle": math.radians(178),
                    "stiffness": 1,
                    "kind": "crease",
                    "assignment": "V",
                    "source": "axial",
                },
                {
                    "edge": [0, 2],
                    "face_a": [0, 2, 1],
                    "face_b": [0, 2, 3],
                    "rest_angle": math.radians(178),
                    "stiffness": 1,
                    "kind": "crease",
                    "assignment": "V",
                    "source": "zigzag",
                },
                {
                    "edge": [1, 2],
                    "face_a": [1, 2, 0],
                    "face_b": [1, 2, 3],
                    "rest_angle": math.radians(20),
                    "stiffness": 1,
                    "kind": "facet_bend",
                    "assignment": "F",
                    "source": "facet",
                },
            ],
            "triangles": [],
        },
    }
    path = tmp_path / "model.json"
    path.write_text(json.dumps(payload) + "\n")

    _payload, model, _hash = analyze_ab.load_playground_model(path)
    zigzag = 2.0 * math.atan(math.tan(math.radians(48.06) / 2.0) / math.cos(math.radians(60)))

    assert math.isclose(model.hinges[0].rest_angle, math.radians(48.06), abs_tol=1.0e-12)
    assert math.isclose(model.hinges[1].rest_angle, -zigzag, abs_tol=1.0e-12)
    assert model.hinges[2].rest_angle == 0.0
    assert model.metadata["rest_angle_source"] == "generated_sheet_params"


def test_playground_anchor_rows_certify_as_fixed_nodes():
    model = _two_node_bar_model()
    payload = {
        "schema": "origami_design_playground_v1",
        "nodes": [
            {"id": "v0", "canonical_index": 0},
            {"id": "v1", "canonical_index": 1},
        ],
        "anchors": [
            {"node": 0, "nodes": [0], "axes": [1, 1, 1]},
            {"node": 1, "nodes": [1], "axes": [1, 1, 1]},
        ],
        "model": {"metadata": {}},
    }
    reaction = analyze_ab.ReactionCoordinate(name="node:0:z", nodes=(0,), axis=2, axis_name="z")

    assert analyze_ab.default_anchor_nodes(payload, model) == [0, 1]
    summary = analyze_ab.certify_single_snapshot(
        payload,
        model,
        model.positions0,
        reaction=reaction,
        maxiter=0,
        include_stability=False,
    )

    assert summary["certify"]["ok"] is True
    assert summary["certify"]["success"] is True
    assert summary["certify"]["drift"] == 0.0


def test_partial_anchor_axes_fail_loud_until_supported():
    model = _two_node_bar_model()
    payload = {
        "anchors": [
            {"node": 0, "nodes": [0], "axes": [1, 0, 1]},
        ],
    }

    with pytest.raises(ValueError, match="partial anchor axes are not supported"):
        analyze_ab.default_anchor_nodes(payload, model)


def test_certify_successful_solver_reports_drift_failure(monkeypatch):
    model = _two_node_bar_model()
    payload = {
        "anchors": [
            {"node": 0, "nodes": [0], "axes": [1, 1, 1]},
        ],
    }
    reaction = analyze_ab.ReactionCoordinate(name="node:1:z", nodes=(1,), axis=2, axis_name="z")

    def solve_with_drift(_model, initial, *, fixed_nodes, **_kwargs):
        assert fixed_nodes == [0]
        shifted = np.asarray(initial, dtype=float).copy()
        shifted[1, 0] += 0.25
        return analyze_ab.ConstrainedSolve(
            positions=shifted,
            success=True,
            message="CONVERGENCE: REL_REDUCTION_OF_F_<=_FACTR*EPSMCH",
            iterations=3,
            energy=0.0,
            max_free_grad=1.0e-8,
        )

    monkeypatch.setattr(analyze_ab, "solve_constrained", solve_with_drift)
    summary = analyze_ab.certify_single_snapshot(
        payload,
        model,
        model.positions0,
        reaction=reaction,
        maxiter=3,
        include_stability=False,
    )

    assert summary["certify"]["success"] is True
    assert summary["certify"]["ok"] is False
    assert summary["certify"]["drift_warn"] is True
    assert summary["certify"]["drift"] > summary["certify"]["drift_threshold"]
    assert summary["certify"]["message"].startswith("certify failed: drift")
    assert "solver: CONVERGENCE" in summary["certify"]["message"]


def test_certify_degenerate_geometry_returns_structured_error(monkeypatch):
    payload, model, model_hash = analyze_ab.load_playground_model(FIXTURE_DIR / "model.json")
    positions = analyze_ab.load_state(FIXTURE_DIR / "state.json", model=model)
    reaction = analyze_ab.resolve_reaction(payload, model, None)

    def raise_degenerate(*_args, **_kwargs):
        raise analyze_ab.DegenerateGeometryError(
            "degenerate hinge geometry in FoldKe derivative",
            iteration=12,
            stage="solve_constrained",
        )

    monkeypatch.setattr(analyze_ab, "solve_constrained", raise_degenerate)
    summary = analyze_ab.certify_single_snapshot(
        payload,
        model,
        positions,
        model_path=FIXTURE_DIR / "model.json",
        model_hash=model_hash,
        reaction=reaction,
        maxiter=0,
        include_stability=False,
    )

    assert summary["certify"]["ok"] is False
    assert summary["certify"]["success"] is False
    assert summary["certify"]["error_code"] == "degenerate_geometry"
    assert summary["certify"]["iterations"] == 12
    assert "certify failed: degenerate geometry at iteration 12" in summary["certify"]["message"]
    assert summary["state"]["positions"]


def test_scaled_midfold_fixture_certify_reaches_drift_judgement():
    payload, model, model_hash = analyze_ab.load_playground_model(FIXTURE_DIR / "model.json")
    positions = analyze_ab.load_state(FIXTURE_DIR / "state.json", model=model)
    reaction = analyze_ab.resolve_reaction(payload, model, None)
    summary = analyze_ab.certify_single_snapshot(
        payload,
        model,
        positions,
        model_path=FIXTURE_DIR / "model.json",
        model_hash=model_hash,
        reaction=reaction,
        maxiter=0,
        include_stability=False,
    )

    assert "error_code" not in summary["certify"]
    assert summary["certify"]["drift"] is not None
    assert summary["certify"]["drift_threshold"] > 0.0
    assert summary["state"]["positions"]
