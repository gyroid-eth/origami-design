from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from origami_design.operators import make_miura_sheet
from origami_design.render_2d import render_cut_map_svg
from origami_design.seam import (
    SeamError,
    add_seam,
    cylinder_seam_chains,
    euler_characteristic,
    make_corrugated_cylinder_sheet,
)
from scripts.compile_to_bar_hinge import (
    ANCHOR_OPEN_STIFFNESS,
    ANCHOR_STIFFNESS_RATIO,
    ANCHOR_WELDED_STIFFNESS,
    _bar_signature,
    _hinge_signature,
    compile_design,
    typed_seam_demo,
)


# ---------------------------------------------------------------- topology


def test_miura_sheet_cylinderization_topology():
    design = make_miura_sheet(rows=3, cols=6)
    assert euler_characteristic(design) == 1  # disk

    chain_a, chain_b = cylinder_seam_chains(design)
    assert len(chain_a) == len(chain_b) == 4
    seamed = add_seam(design, chain_a=chain_a, chain_b=chain_b, joined_assignment="V")

    assert euler_characteristic(seamed) == 0  # cylinder
    assert euler_characteristic(design) == 1  # input untouched (operator returns a copy)
    assert not design.topology["weld_pairs"]

    records = [w for w in seamed.topology["weld_pairs"] if w.get("type") == "seam"]
    assert len(records) == 1
    record = records[0]
    assert record["vertex_pairs"] == [[a, b] for a, b in zip(chain_a, chain_b)]
    assert len(record["edge_pairs"]) == len(chain_a) - 1
    assert "tape" in record["fabrication_instruction"]

    for edge_a_id, edge_b_id in record["edge_pairs"]:
        for edge_id in (edge_a_id, edge_b_id):
            edge = seamed.edge(edge_id)
            assert edge.role == "seam_joint"
            assert edge.assignment == "V"
            assert edge.is_simulation_hinge
            assert not edge.is_manufacturing_crease

    step = seamed.operators[-1]
    assert step["op"] == "add_seam"
    assert step["diagnostics"]["euler_characteristic_before"] == 1
    assert step["diagnostics"]["euler_characteristic_after"] == 0


def test_seam_invariants_reject_bad_chains():
    design = make_miura_sheet(rows=3, cols=6)
    chain_a, chain_b = cylinder_seam_chains(design)

    with pytest.raises(SeamError, match="differ in length"):
        add_seam(design, chain_a=chain_a, chain_b=chain_b[:-1])
    with pytest.raises(SeamError, match=">=2"):
        add_seam(design, chain_a=chain_a[:1], chain_b=chain_b[:1])
    with pytest.raises(SeamError, match="overlap"):
        add_seam(design, chain_a=chain_a, chain_b=chain_a)
    with pytest.raises(SeamError, match="unknown vertices"):
        add_seam(design, chain_a=chain_a, chain_b=[f"v_nope_{i}" for i in range(len(chain_a))])

    # interior (non-boundary) chain: column 1 zigzag is a real crease line
    interior = [f"v_r{r}_c1" for r in range(4)]
    with pytest.raises(SeamError, match="boundary"):
        add_seam(design, chain_a=interior, chain_b=chain_b)

    # non-isometric pairing: bottom row horizontals (length a=20) vs left
    # column zigzags (length b=30) are both boundary chains of equal count
    bottom = [f"v_r0_c{c}" for c in range(4)]
    with pytest.raises(SeamError, match="isometric"):
        add_seam(design, chain_a=bottom, chain_b=chain_b)

    # double-welding the same chain must be rejected
    seamed = add_seam(design, chain_a=chain_a, chain_b=chain_b)
    with pytest.raises(SeamError, match="already in another weld"):
        add_seam(seamed, chain_a=chain_a, chain_b=chain_b, seam_id="seam_002")


def test_cut_map_carries_seam_join_instructions(tmp_path):
    design = make_miura_sheet(rows=3, cols=6)
    chain_a, chain_b = cylinder_seam_chains(design)
    seamed = add_seam(design, chain_a=chain_a, chain_b=chain_b, join_label="S1")
    out = tmp_path / "cut_map.svg"
    render_cut_map_svg(seamed, out)
    svg = out.read_text()
    assert "&#9655;S1" in svg  # ▷S1 on chain A edges
    assert "&#9665;S1" in svg  # ◁S1 on chain B edges
    assert "Seam S1" in svg  # assembly instruction line
    assert "#e67e22" in svg  # seam edges drawn in the seam style


# ---------------------------------------------------------------- compile


def test_compile_requires_closed_seam_embedding():
    design = make_miura_sheet(rows=3, cols=6)
    chain_a, chain_b = cylinder_seam_chains(design)
    seamed = add_seam(design, chain_a=chain_a, chain_b=chain_b)
    # flat 2D development: seam-paired vertices are a sheet-width apart
    with pytest.raises(SeamError, match="preweld gap"):
        compile_design(seamed, max_preweld_gap=1.0e-9)


def test_compile_welds_share_dofs():
    design, folded, _ = make_corrugated_cylinder_sheet(rows=2, cols=6)
    chain_a, chain_b = cylinder_seam_chains(design)
    seamed = add_seam(
        design,
        chain_a=chain_a,
        chain_b=chain_b,
        joined_assignment=design.semantics["seam_assignment_hint"],
    )
    compiled = compile_design(seamed, embedding=folded, max_preweld_gap=1.0e-9)
    model = compiled.model
    assert model.original_node_count == 21
    assert model.node_count == 18  # 3 vertex pairs merged
    assert len(model.weld_pairs) == 3
    for a, b in model.weld_pairs:
        assert model.original_to_canonical[a] == model.original_to_canonical[b]
    # FOLD artifact carries solver-consumable index pairs + typed records
    assert compiled.fold["x_origami_design_weld_pairs"] == compiled.weld_pairs
    assert compiled.fold["x_origami_design_weld_records"][0]["type"] == "seam"


# ------------------------------------------------------- positive control


@pytest.fixture(scope="module")
def demo():
    return typed_seam_demo()


def test_positive_control_matches_handwritten_demo(demo):
    """typed MiuraSheet development -> add_seam -> compile reproduces the
    hand-written cylindrical seam demo (anchor runs/20260611-115207)."""
    typed_model = demo["welded_model"]
    hw_model = demo["hw_model"]
    assert typed_model.node_count == hw_model.node_count
    assert _bar_signature(typed_model) == _bar_signature(hw_model)
    assert _hinge_signature(typed_model) == _hinge_signature(hw_model)
    assert max(typed_model.preweld_gaps) < 1.0e-9

    welded = float(demo["welded_response"].stiffness)
    open_ = float(demo["open_response"].stiffness)
    hw_welded = float(demo["hw_welded_response"].stiffness)
    hw_open = float(demo["hw_open_response"].stiffness)

    assert welded == pytest.approx(hw_welded, rel=1.0e-6)
    assert open_ == pytest.approx(hw_open, rel=1.0e-4)


def test_positive_control_matches_anchor_constants(demo):
    welded = float(demo["welded_response"].stiffness)
    open_ = float(demo["open_response"].stiffness)
    ratio = welded / open_
    assert welded == pytest.approx(ANCHOR_WELDED_STIFFNESS, rel=1.0e-6)
    assert open_ == pytest.approx(ANCHOR_OPEN_STIFFNESS, rel=1.0e-3)
    assert ratio == pytest.approx(ANCHOR_STIFFNESS_RATIO, rel=1.0e-3)
    assert ratio > 1.0e7  # the headline claim: welding closes the surface


def test_positive_control_euler_characteristics(demo):
    assert euler_characteristic(demo["design"]) == 1
    assert euler_characteristic(demo["seamed"]) == 0
    np.testing.assert_array_equal(
        demo["welded_model"].original_to_canonical, demo["hw_model"].original_to_canonical
    )
