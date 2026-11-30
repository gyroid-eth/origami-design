"""Regression coverage for Illustrator/CAD ``<style>`` class-based SVG imports."""
from __future__ import annotations

import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
import sys

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.svg_to_playground import (
    _resolved_property,
    _stylesheet_class_properties,
    svg_to_fold,
)


ILLUSTRATOR_CLASS_SVG = """\
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <defs>
    <style>
      .cls-border { fill: none; stroke: #000; }
      .crease { fill: none; stroke-dasharray: 6 3; }
      .cls-mountain { stroke: #f00; }
      .cls-valley { stroke: #00f; }
    </style>
  </defs>
  <polygon class="cls-border" points="0 0 100 0 100 100 0 100"/>
  <line class="crease cls-mountain" x1="0" y1="0" x2="100" y2="100"/>
  <line class="crease cls-valley" x1="100" y1="0" x2="0" y2="100"/>
</svg>
"""


def test_illustrator_class_only_svg_converts_with_expected_topology_and_assignments():
    fold = svg_to_fold(ILLUSTRATOR_CLASS_SVG, vert_tol=0.1)

    assert len(fold["vertices_coords"]) == 5
    assert len(fold["edges_vertices"]) == 8
    assert Counter(fold["edges_assignment"]) == Counter({"B": 4, "M": 2, "V": 2})


def test_css_property_resolution_supports_multiple_classes_and_requested_precedence():
    root = ET.fromstring(
        """\
<svg xmlns="http://www.w3.org/2000/svg">
  <style>
    .base { stroke: black; stroke-dasharray: 9 9; }
    .mountain { stroke: blue; }
    .mountain { stroke: red; }
  </style>
  <line class="base mountain" stroke="blue"
        style="stroke: red; stroke-dasharray: 1 2" x1="0" y1="0" x2="1" y2="1"/>
</svg>
"""
    )
    properties = _stylesheet_class_properties(root)
    line = next(el for el in root.iter() if el.tag.endswith("line"))

    assert _resolved_property(line, "stroke", properties) == "red"
    assert _resolved_property(line, "stroke-dasharray", properties) == "1 2"

    line.attrib.pop("style")
    assert _resolved_property(line, "stroke", properties) == "blue"
    assert _resolved_property(line, "stroke-dasharray", properties) == "9 9"

    line.attrib.pop("stroke")
    assert _resolved_property(line, "stroke", properties) == "red"


def test_unresolved_class_on_geometry_fails_loud_even_when_other_lines_are_valid():
    svg = """\
<svg xmlns="http://www.w3.org/2000/svg">
  <style>.known { stroke: red; }</style>
  <line class="known" x1="0" y1="0" x2="10" y2="10"/>
  <line class="missing" x1="0" y1="10" x2="10" y2="0"/>
</svg>
"""
    with pytest.raises(ValueError, match=r"unresolved SVG class stroke.*missing"):
        svg_to_fold(svg, vert_tol=0.1)
