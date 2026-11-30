from __future__ import annotations

import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from origami_design.compliant_band_generator import (
    ZF_STEP3_ANCHOR,
    build_miura_compliant_band,
    run_zf_endpoint_gate,
    run_zf_pc1,
    worker_consumer_counts,
)


def test_zf_generic_route_matches_hardcoded_pc1():
    result = run_zf_pc1()
    assert result["pass"] is True
    assert result["counts"]["new_node_count"] == 32
    assert result["counts"]["bar_count"] == 72
    assert result["counts"]["rot_spring_count"] == 48
    assert result["checks"]["spr_rest_match"] is True
    assert result["checks"]["integrity"]["rest_energy"]["total"] == 0.0


def test_zf_pc2_anchor_is_positive_after_pc1_identity():
    assert ZF_STEP3_ANCHOR["bistable_positive"] is True
    assert abs(ZF_STEP3_ANCHOR["retained_fraction"] - 0.7815) < 0.02
    assert ZF_STEP3_ANCHOR["released_max_bar_strain"] < 1.0e-2
    assert ZF_STEP3_ANCHOR["reverse_barrier_from_released_state"] > 0.0


def test_push_zero_endpoint_does_not_snap():
    result = run_zf_endpoint_gate()
    assert result["pass"] is True
    assert result["classification"]["displacement_snap_signature"] is False
    assert result["classification"]["bistable_positive"] is False


def test_miura_band_colocates_option_b_weld_gap_and_emits_payload():
    band = build_miura_compliant_band(p_rest=0.0, run_fk=False)
    validation = band.validation
    assert validation["integrity_gate"]["pass"] is True
    assert validation["raw_weld_gap_gate"]["pass"] is False
    assert validation["raw_weld_gap_gate"]["max_gap_m"] > 1.0e-9
    assert validation["co_location_gate"]["pass"] is True
    assert validation["weld_gap_gate"]["pass"] is True
    assert validation["weld_gap_gate"]["max_gap_m"] == 0.0
    assert validation["json_emit_allowed"] is True
    counts = worker_consumer_counts(band.compliant_payload)
    assert counts["node_count"] > band.compliant_model.node_count
    assert counts["bars"] > len(band.compliant_model.bar_connect)
    assert counts["hinges_from_springs"] > band.compliant_model.rot_spring_count
