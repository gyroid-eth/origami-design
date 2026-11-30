"""Regression tests for SVG crease-opacity target fold angles and cut-lip splitting.

Covers the feature/svg-crease-opacity-angle contribution (@chisaki0522):
- Origami Simulator stroke opacity encoding (M = -opacity*180, V = +opacity*180,
  opacity = opacity * stroke-opacity across inline style > attribute > class)
- Opacity preservation across T-junction / crossing planar arrangement splits
- Cut ("C") edge splitting into coincident zero-width boundary lips via split_cut_lips
  and idempotency on re-run
"""

from __future__ import annotations

import copy
import math
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.fold_to_playground import fold_to_playground
from scripts.split_cut_lips import split_cut_lips
from scripts.svg_to_playground import svg_to_fold, svg_to_playground


def test_svg_crease_opacity_scales_target_fold_angle():
    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <style>
        .m30 { stroke: #ff0000; stroke-opacity: 0.3; }
        .v50 { stroke: #0000ff; opacity: 50%; }
      </style>
      <rect x="0" y="0" width="100" height="100" fill="none" stroke="#000000" />
      <line x1="0" y1="50" x2="100" y2="50" class="m30" />
      <line x1="50" y1="0" x2="50" y2="100" class="v50" stroke-opacity="0.5" />
    </svg>"""
    fold = svg_to_fold(svg, vert_tol=0.5)
    m_angles = [
        fa for a, fa in zip(fold["edges_assignment"], fold["edges_foldAngle"]) if a == "M"
    ]
    v_angles = [
        fa for a, fa in zip(fold["edges_assignment"], fold["edges_foldAngle"]) if a == "V"
    ]
    assert len(m_angles) == 2, f"crossing split must produce 2 M segments, got {m_angles}"
    assert len(v_angles) == 2, f"crossing split must produce 2 V segments, got {v_angles}"
    for a in m_angles:
        assert math.isclose(a, -54.0, abs_tol=1e-6), f"expected -54 deg (0.3*-180), got {a}"
    for a in v_angles:
        assert math.isclose(a, 45.0, abs_tol=1e-6), f"expected +45 deg (0.5*0.5*180), got {a}"


def test_split_cut_lips_opens_interior_slit_and_is_idempotent():
    # Two-by-two grid with an interior cut ("C") from center (50,50) to right edge (100,50).
    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <rect x="0" y="0" width="100" height="100" fill="none" stroke="#000000" />
      <line x1="50" y1="0" x2="50" y2="100" stroke="#0000ff" opacity="0.5" />
      <line x1="0" y1="50" x2="50" y2="50" stroke="#ff0000" opacity="0.5" />
      <line x1="50" y1="50" x2="100" y2="50" stroke="#00ff00" />
    </svg>"""
    payload = svg_to_playground(svg, name="slit_test", vert_tol=0.5)
    cut_split = payload["provenance"].get("cut_split")
    assert cut_split is not None, "cut edge must trigger split_cut_lips"
    assert cut_split["split_vertices"] >= 1
    assert cut_split["cut_edges"] == 1
    assert all(e["assignment"] != "C" for e in payload["edges"]), "split cuts must become boundary lips"
    cut_lips = [e for e in payload["edges"] if e.get("cut_lip")]
    assert len(cut_lips) == 2, f"single interior cut must produce 2 boundary lips, got {len(cut_lips)}"
    # Idempotent: calling split_cut_lips again is a no-op.
    before = copy.deepcopy(payload)
    assert split_cut_lips(payload) is None
    assert payload == before


def test_split_cut_lips_noop_when_no_cuts():
    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <rect x="0" y="0" width="100" height="100" fill="none" stroke="#000000" />
      <line x1="0" y1="50" x2="100" y2="50" stroke="#ff0000" />
    </svg>"""
    fold = svg_to_fold(svg, vert_tol=0.5)
    payload = fold_to_playground(fold, name="no_cuts")
    assert "cut_split" not in payload["provenance"]
    assert split_cut_lips(payload) is None
