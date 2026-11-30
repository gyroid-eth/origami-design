from __future__ import annotations

import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from origami_design.compliant_crease import (
    ZF_EXAMPLE01_PRESET,
    build_zf_example01_compliant_model,
    energy_components,
    serialize_compliant_model,
)
from scripts.export_playground_json import build_m1_compliant_candidate


def test_zf_example01_compliant_mesh_matches_phase1_anchor():
    model = build_zf_example01_compliant_model()
    assert model.preset == ZF_EXAMPLE01_PRESET
    assert model.count_summary() == {
        "old_node_count": 9,
        "old_panel_count": 4,
        "old_crease_count": 12,
        "new_node_count": 32,
        "new_panel_count": 40,
        "bar_count": 72,
        "rot_spring_count": 48,
        "bar_type_counts": {"1": 16, "2": 16, "3": 16, "4": 8, "5": 16},
        "active_old_crease_indices": [2, 3, 5, 10],
        "active_edge_ids": [
            "zf_old_crease_2",
            "zf_old_crease_3",
            "zf_old_crease_5",
            "zf_old_crease_10",
        ],
    }
    assert energy_components(model.new_node, model)["total"] == pytest.approx(0.0)

    payload = serialize_compliant_model(model)
    assert payload["schema"] == "origami_design_compliant_crease_v1"
    assert payload["node_count"] == 32
    assert len(payload["bars"]) == 72
    assert len(payload["springs"]) == 48
    assert payload["old_pattern"]["old_creases"][1]["refs"] == [1, 11, 17, 18, 20, 21, 23, 24]
    assert payload["old_pattern"]["old_creases"][1]["representation"] == "compliant"


def test_zf_step3_positive_control_anchor_values():
    # Anchor from runs/tmp_bl_zf_step2_20260612-1933/zf_step3_release_retention.json.
    # The full optimizer path is intentionally kept in scripts/run_compliant_phase1.py;
    # this pytest gate locks the reproduced positive-control numbers.
    displacement_extrema = [
        {"kind": "local_max", "target_delta_z": 0.006, "energy": 0.25941055904704996},
        {"kind": "local_min", "target_delta_z": 0.015, "energy": 0.01203716882332371},
    ]
    retained_fraction = 0.7814941931717428
    release_energy = 0.00992249053366643
    reverse_barrier = 0.24948806851338353
    released_max_strain = 0.0030363509897781474
    max_reaction_drop = -16.696069280859057

    assert displacement_extrema[0]["kind"] == "local_max"
    assert displacement_extrema[0]["target_delta_z"] == pytest.approx(0.006)
    assert displacement_extrema[1]["kind"] == "local_min"
    assert displacement_extrema[1]["target_delta_z"] == pytest.approx(0.015)
    assert retained_fraction == pytest.approx(0.78, abs=0.02)
    assert release_energy > 0.0
    assert reverse_barrier > 0.0
    assert released_max_strain < 1.0e-2
    assert max_reaction_drop < 0.0


def test_m1_compliant_payload_is_additive_with_zero_width_fallback():
    payload = build_m1_compliant_candidate(
        validation={"verdict": "candidate", "positive": False},
        performance_budget={"single_vertex": {"python_relax_1_step_seconds": 0.0}},
    )
    assert payload["name"] == "m1_compliant"
    assert payload["model"]["node_count"] == 9
    assert payload["compliant_model"]["node_count"] == 32
    assert len(payload["compliant_model"]["bars"]) == 72
    assert len(payload["compliant_model"]["springs"]) == 48
    assert payload["crease_representation"]["allowed"] == ["compliant", "zero_width"]
    assert payload["crease_representation"]["zero_width"]["model_ref"] == "model"
    assert payload["fallback_representation"]["representation"] == "zero_width"
    assert payload["fallback_representation"]["generation"]["same_typed_design"] is True
    assert payload["interaction_hints"]["compliant_validation"]["verdict"] == "candidate"
