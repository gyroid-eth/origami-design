"""DXF importer regression tests (scripts/dxf_to_playground.py).

Synthetic fixtures only (no third-party CAD files): a unit square boundary
(closed LWPOLYLINE, no layer/color hints -> B via closed-outline fallback)
with one diagonal LINE crease, in three annotation flavors:
  * layer-name annotated (layer "mountain" -> M)
  * ACI-color annotated  (color 5 -> V)
  * unannotated          (-> default assign + fallback accounting)
"""
from __future__ import annotations

import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.dxf_to_playground import (  # noqa: E402
    assignment_for_entity,
    dxf_to_playground,
    parse_dxf_entities,
)


def _dxf(pairs: list[tuple[str, str]]) -> str:
    rows: list[str] = []
    for code, val in pairs:
        rows.append(code)
        rows.append(val)
    return "\n".join(rows) + "\n"


def _square_with_diagonal(crease_meta: list[tuple[str, str]]) -> str:
    return _dxf([
        ("0", "SECTION"), ("2", "ENTITIES"),
        # closed unit-square boundary, no hints
        ("0", "LWPOLYLINE"), ("8", "0"), ("70", "1"),
        ("10", "0"), ("20", "0"), ("10", "100"), ("20", "0"),
        ("10", "100"), ("20", "100"), ("10", "0"), ("20", "100"),
        # one diagonal crease
        ("0", "LINE"), *crease_meta,
        ("10", "0"), ("20", "0"), ("11", "100"), ("21", "100"),
        ("0", "ENDSEC"), ("0", "EOF"),
    ])


def test_parse_extracts_entities_and_closure():
    ents = parse_dxf_entities(_square_with_diagonal([("8", "0")]))
    kinds = sorted(e["kind"] for e in ents)
    assert kinds == ["LINE", "LWPOLYLINE"]
    poly = next(e for e in ents if e["kind"] == "LWPOLYLINE")
    assert poly["closed"] is True
    assert len(poly["segments"]) == 4  # closure segment included


def test_layer_name_wins_over_color_and_fallback():
    ents = parse_dxf_entities(_square_with_diagonal([("8", "mountain"), ("62", "5")]))
    line = next(e for e in ents if e["kind"] == "LINE")
    assert assignment_for_entity(line, "M") == ("M", "layer")


def test_aci_color_used_when_layer_is_uninformative():
    ents = parse_dxf_entities(_square_with_diagonal([("8", "0"), ("62", "5")]))
    line = next(e for e in ents if e["kind"] == "LINE")
    assert assignment_for_entity(line, "M") == ("V", "color")


def test_closed_outline_falls_back_to_border():
    ents = parse_dxf_entities(_square_with_diagonal([("8", "0")]))
    poly = next(e for e in ents if e["kind"] == "LWPOLYLINE")
    assert assignment_for_entity(poly, "M") == ("B", "fallback")


def test_end_to_end_payload_builds_and_reports_stats():
    payload, stats = dxf_to_playground(
        _square_with_diagonal([("8", "0"), ("62", "1")]), name="unit_square")
    model = payload["model"]
    assert payload["schema"] == "origami_design_playground_v1"
    assert model["node_count"] == 4
    assert len(model["triangles"]) == 2
    # 1 crease hinge (the diagonal, M via ACI red)
    creases = [h for h in model["hinges"] if h.get("kind") == "crease"]
    assert len(creases) == 1
    assert stats["by_assign"] == {"B": 4, "M": 1}
    assert stats["by_source"] == {"layer": 0, "color": 1, "fallback": 1}
    assert payload["meta"]["dxf_import"] == stats


def test_default_assign_applies_to_unannotated_creases():
    payload, stats = dxf_to_playground(
        _square_with_diagonal([("8", "0")]), name="unit_square", default_assign="V")
    creases = [h for h in payload["model"]["hinges"] if h.get("kind") == "crease"]
    assert len(creases) == 1
    assert stats["by_assign"] == {"B": 4, "V": 1}
    assert stats["by_source"]["fallback"] == 2  # outline + unannotated crease
