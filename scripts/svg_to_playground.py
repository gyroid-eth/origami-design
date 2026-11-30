#!/usr/bin/env python3
"""Convert an SVG crease pattern into a playground_v1 JSON payload.

Many origami sources (incl. several OrigamiSimulator examples — miura-ori.svg, tessellations)
ship as SVG-only crease patterns, not FOLD. This is the SVG import bridge: it parses the SVG
into a FOLD-equivalent (vertices / edges+assignment / faces) and then reuses the FOLD->playground
path (fold_to_playground) — so all the FOLD-side robustness (null-safe, X-Z dev plane, CP layer)
and the BarHingeModel build come for free. Only the SVG parse + planar face extraction are new.

STROKE COLOR -> ASSIGNMENT (matches OS pattern.js typeForStroke, case-insensitive):
  black  #000 -> B (border)     red    #f00 -> M (mountain)   blue #00f -> V (valley)
  green  #0f0 -> C (cut)        yellow #ff0 -> F (facet/triangulation)  magenta #f0f -> U (hinge)
Fold angles default like OS importer: M=-180, V=+180, F=0, B/C/U/unknown -> null.

CLI:  python3 scripts/svg_to_playground.py <in.svg> <out.json> [--vert-tol 3] [--name N]
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.fold_to_playground import fold_to_playground  # noqa: E402

# stroke (lowercased, whitespace-stripped) -> FOLD assignment. Covers hex-3/hex-6/named/rgb.
_STROKE_TYPE = {
    "border": ("#000000", "#000", "black", "rgb(0,0,0)"),
    "M": ("#ff0000", "#f00", "red", "rgb(255,0,0)"),
    "V": ("#0000ff", "#00f", "blue", "rgb(0,0,255)"),
    "C": ("#00ff00", "#0f0", "green", "rgb(0,255,0)"),
    "F": ("#ffff00", "#ff0", "yellow", "rgb(255,255,0)"),
    "U": ("#ff00ff", "#f0f", "magenta", "rgb(255,0,255)"),
}
_STROKE_TO_ASSIGN: dict[str, str] = {}
for _a, _cols in _STROKE_TYPE.items():
    for _c in _cols:
        _STROKE_TO_ASSIGN[_c] = "B" if _a == "border" else _a


def _assignment_for_stroke(stroke: str | None) -> str | None:
    if not stroke:
        return None
    s = stroke.strip().lower().replace(" ", "")
    return _STROKE_TO_ASSIGN.get(s)


def _local(tag: str) -> str:
    return tag.split("}")[-1]


def _css_property(declarations: str, name: str) -> str | None:
    """Return one property from a small SVG/CSS declaration block.

    Crease-pattern exports only need ordinary ``name: value;`` declarations.  Keeping this
    parser deliberately bounded avoids pretending to implement a full CSS cascade while still
    handling Illustrator's generated ``<style>.cls-N { stroke: ... }</style>`` output.
    """
    wanted = name.strip().lower()
    value = None
    for declaration in declarations.split(";"):
        key, separator, candidate = declaration.partition(":")
        if separator and key.strip().lower() == wanted:
            value = re.sub(r"\s*!important\s*$", "", candidate.strip(), flags=re.IGNORECASE)
    return value or None


def _css_declarations(declarations: str) -> dict[str, str]:
    """Parse the bounded ``name: value;`` subset used by SVG presentation CSS."""
    properties: dict[str, str] = {}
    for declaration in declarations.split(";"):
        key, separator, candidate = declaration.partition(":")
        if not separator:
            continue
        name = key.strip().lower()
        value = re.sub(r"\s*!important\s*$", "", candidate.strip(), flags=re.IGNORECASE)
        if name and value:
            properties[name] = value
    return properties


def _stylesheet_class_properties(
    root: ET.Element,
) -> dict[str, dict[str, tuple[int, str]]]:
    """Resolve simple class-selector properties in document order.

    Adobe/Illustrator SVGs commonly store every geometry element as ``class="cls-1"`` and keep
    stroke, dash pattern, and other presentation values in a ``<style>`` block.

    The supported subset is intentionally explicit: simple selectors such as ``.cls-1`` and
    comma-separated groups only. Tag, id, descendant, compound, and pseudo-class selectors are
    outside this importer. The stored rule order lets an element with multiple classes use the
    last matching declaration for each property, matching the equal-specificity CSS cascade.
    """
    class_properties: dict[str, dict[str, tuple[int, str]]] = {}
    rule_order = 0
    for el in root.iter():
        if _local(el.tag) != "style":
            continue
        css = re.sub(r"/\*.*?\*/", "", "".join(el.itertext()), flags=re.DOTALL)
        for selector_block, declarations in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
            properties = _css_declarations(declarations)
            for selector in selector_block.split(","):
                match = re.fullmatch(r"\.([A-Za-z_][\w-]*)", selector.strip())
                if not match:
                    continue
                class_name = match.group(1)
                resolved = class_properties.setdefault(class_name, {})
                for property_name, value in properties.items():
                    resolved[property_name] = (rule_order, value)
            rule_order += 1
    return class_properties


def _stylesheet_class_strokes(root: ET.Element) -> dict[str, tuple[int, str]]:
    """Compatibility view of class styles containing only ``stroke`` declarations."""
    return {
        class_name: properties["stroke"]
        for class_name, properties in _stylesheet_class_properties(root).items()
        if "stroke" in properties
    }


def _resolved_property(
    el: ET.Element,
    name: str,
    class_properties: dict[str, dict[str, tuple[int, str]]] | None = None,
) -> str | None:
    """Resolve one SVG presentation property with the importer's bounded cascade.

    The requested precedence is inline ``style`` > presentation attribute > simple class.
    Within the class tier, later stylesheet rules win; multiple classes are supported.
    """
    inline_value = _css_property(el.get("style") or "", name)
    if inline_value is not None:
        return inline_value

    attribute_value = el.get(name)
    if attribute_value is not None:
        return attribute_value

    if not class_properties:
        return None
    matches = [
        properties[name]
        for class_name in (el.get("class") or "").split()
        if (properties := class_properties.get(class_name)) is not None and name in properties
    ]
    return max(matches, key=lambda item: item[0])[1] if matches else None


def _embedded_fold_from_svg(root: ET.Element) -> dict[str, Any] | None:
    """Return an origami-design FOLD sidecar embedded in <metadata>, if present."""
    for el in root.iter():
        if _local(el.tag) != "metadata":
            continue
        if el.get("id") != "origami-design-metadata":
            continue
        text = "".join(el.itertext()).strip()
        if not text:
            continue
        try:
            payload = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid origami-design SVG metadata JSON: {exc}") from exc
        fold = payload.get("fold") if isinstance(payload, dict) else None
        if isinstance(fold, dict):
            return fold
    return None


# --- SVG geometry parsing: each element -> list of (x0,y0,x1,y1) segments ----------------
_NUM = re.compile(r"[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?")


def _path_segments(d: str) -> list[tuple[float, float, float, float]]:
    """Parse an SVG path 'd' into straight segments. Supports M/m L/l H/h V/v Z/z (the crease-
    pattern subset; curve commands are skipped with their points, conservatively)."""
    tokens = re.findall(r"[MmLlHhVvZzCcSsQqTtAa]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?", d)
    segs: list[tuple[float, float, float, float]] = []
    i = 0
    cx = cy = 0.0
    sx = sy = 0.0  # subpath start
    cmd = None
    have_start = False

    def nextnum() -> float:
        nonlocal i
        v = float(tokens[i])
        i += 1
        return v

    while i < len(tokens):
        t = tokens[i]
        if re.match(r"[A-Za-z]", t):
            cmd = t
            i += 1
            if cmd in ("Z", "z"):
                if have_start and (cx, cy) != (sx, sy):
                    segs.append((cx, cy, sx, sy))
                cx, cy = sx, sy
                continue
        # implicit repeat of previous command if a number appears with no new letter
        if cmd in ("M", "m"):
            x = nextnum(); y = nextnum()
            if cmd == "m" and have_start:
                x += cx; y += cy
            cx, cy = x, y
            sx, sy = x, y
            have_start = True
            cmd = "L" if cmd == "M" else "l"  # subsequent pairs are linetos
        elif cmd in ("L", "l"):
            x = nextnum(); y = nextnum()
            if cmd == "l":
                x += cx; y += cy
            segs.append((cx, cy, x, y)); cx, cy = x, y
        elif cmd in ("H", "h"):
            x = nextnum()
            if cmd == "h":
                x += cx
            segs.append((cx, cy, x, cy)); cx = x
        elif cmd in ("V", "v"):
            y = nextnum()
            if cmd == "v":
                y += cy
            segs.append((cx, cy, cx, y)); cy = y
        else:
            # unsupported (curve) command: consume one number to avoid an infinite loop
            i += 1
    return segs


def _poly_segments(points: str, closed: bool) -> list[tuple[float, float, float, float]]:
    nums = [float(n) for n in _NUM.findall(points)]
    pts = list(zip(nums[0::2], nums[1::2]))
    segs = [(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]) for k in range(len(pts) - 1)]
    if closed and len(pts) > 2:
        segs.append((pts[-1][0], pts[-1][1], pts[0][0], pts[0][1]))
    return segs


def _element_segments(el) -> list[tuple[float, float, float, float]]:
    name = _local(el.tag)
    if name == "path":
        return _path_segments(el.get("d", ""))
    if name == "line":
        g = lambda k: float(el.get(k, "0"))  # noqa: E731
        return [(g("x1"), g("y1"), g("x2"), g("y2"))]
    if name in ("polyline", "polygon"):
        return _poly_segments(el.get("points", ""), closed=(name == "polygon"))
    if name == "rect":
        x = float(el.get("x", "0")); y = float(el.get("y", "0"))
        w = float(el.get("width", "0")); h = float(el.get("height", "0"))
        return [(x, y, x + w, y), (x + w, y, x + w, y + h),
                (x + w, y + h, x, y + h), (x, y + h, x, y)]
    return []


def _stroke_of(
    el: ET.Element,
    class_properties: dict[str, dict[str, tuple[int, str]]] | None = None,
) -> str | None:
    return _resolved_property(el, "stroke", class_properties)


def _opacity_value(raw: str | None) -> float:
    """Parse one SVG opacity value ("0.3", "30%"); missing or unparsable -> 1, clamped to [0, 1]."""
    if raw is None:
        return 1.0
    text = raw.strip()
    try:
        value = float(text[:-1]) / 100.0 if text.endswith("%") else float(text)
    except ValueError:
        return 1.0
    if not math.isfinite(value):
        return 1.0
    return min(1.0, max(0.0, value))


def _crease_opacity(
    el: ET.Element,
    class_properties: dict[str, dict[str, tuple[int, str]]] | None = None,
) -> float:
    """Origami Simulator's fold-angle encoding: element opacity x stroke-opacity."""
    return (
        _opacity_value(_resolved_property(el, "opacity", class_properties))
        * _opacity_value(_resolved_property(el, "stroke-opacity", class_properties))
    )


def _fold_angle_for(assignment: str, opacity: float) -> float | None:
    if assignment == "M":
        return -180.0 * opacity + 0.0  # + 0.0 keeps opacity 0 from emitting -0.0
    if assignment == "V":
        return 180.0 * opacity
    if assignment == "F":
        return 0.0
    return None


# --- planar arrangement: split edges at T-junctions and X-crossings -------------------------
def _segment_crossing(p1, p2, p3, p4):
    """Interior intersection point of segments p1p2 and p3p4, or None.

    Excludes endpoint touches (t/u at 0 or 1 -> those are T-junctions, handled by
    _arrange_planar) and parallel/collinear segments. Used to insert a vertex where two creases
    CROSS with no shared endpoint (origami bases draw crossing creases through a common point
    without an explicit vertex there).
    """
    x1, y1 = p1; x2, y2 = p2; x3, y3 = p3; x4, y4 = p4
    if (min(x1, x2) > max(x3, x4) or max(x1, x2) < min(x3, x4)
            or min(y1, y2) > max(y3, y4) or max(y1, y2) < min(y3, y4)):
        return None  # bounding boxes disjoint
    den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
    if abs(den) < 1e-9:
        return None  # parallel / collinear
    t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den
    u = ((x1 - x3) * (y1 - y2) - (y1 - y3) * (x1 - x2)) / den
    if 1e-6 < t < 1.0 - 1e-6 and 1e-6 < u < 1.0 - 1e-6:
        return (x1 + t * (x2 - x1), y1 + t * (y2 - y1))
    return None


def _arrange_planar(
    coords: list[list[float]],
    edges: list[tuple[int, int]],
    edge_assign: dict[tuple[int, int], str],
    tol: float,
    edge_opacity: dict[tuple[int, int], float] | None = None,
) -> tuple[list[tuple[int, int]], dict[tuple[int, int], str]]:
    """Resolve T-junctions: split any edge at the existing vertices lying on its interior.

    OS-authored crease-pattern SVGs draw the border as long path segments and let M/V creases
    *end on the interior of a border edge* (a T-junction) without inserting a shared vertex.
    Without splitting, those crease endpoints become degree-1 dangling stubs, the half-edge
    face tracer walks them out-and-back, and emits non-simple faces (repeated vertices) that
    blow up from_fold's triangulation (``degenerate edge with identical endpoints``).

    Splitting an edge inherits the parent's assignment (a split border stays "B"). Idempotent
    by iteration: re-run until no edge gains an interior vertex (capped).

    When ``edge_opacity`` is given, each split piece also inherits the parent's crease opacity
    (its target fold angle); the dict is rewritten in place to the arranged edge keys.
    """
    def _interior_hits(i: int, j: int) -> list[tuple[float, int]]:
        ax, ay = coords[i]; bx, by = coords[j]
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        if L2 < 1e-12:
            return []
        hits = []
        for v in range(len(coords)):
            if v == i or v == j:
                continue
            px, py = coords[v]
            t = ((px - ax) * dx + (py - ay) * dy) / L2
            if t <= 1e-3 or t >= 1.0 - 1e-3:
                continue
            cx, cy = ax + t * dx, ay + t * dy
            if math.hypot(px - cx, py - cy) <= tol:
                hits.append((t, v))
        hits.sort()
        return hits

    for _ in range(8):
        new_edges: list[tuple[int, int]] = []
        new_assign: dict[tuple[int, int], str] = {}
        new_opacity: dict[tuple[int, int], float] = {}

        def _add(i: int, j: int, a: str, o: float) -> None:
            if i == j:
                return
            k = (i, j) if i < j else (j, i)
            if k not in new_assign:
                new_assign[k] = a
                new_opacity[k] = o
                new_edges.append(k)
            elif new_assign[k] == "B" and a in ("M", "V"):
                new_assign[k] = a
                new_opacity[k] = o

        changed = False
        for (i, j) in edges:
            key = (i, j) if i < j else (j, i)
            a = edge_assign[key]
            o = edge_opacity.get(key, 1.0) if edge_opacity is not None else 1.0
            hits = _interior_hits(i, j)
            if hits:
                changed = True
                chain = [i] + [v for _, v in hits] + [j]
                for k in range(len(chain) - 1):
                    _add(chain[k], chain[k + 1], a, o)
            else:
                _add(i, j, a, o)
        edges, edge_assign = new_edges, new_assign
        if edge_opacity is not None:
            edge_opacity.clear()
            edge_opacity.update(new_opacity)
        if not changed:
            break
    return edges, edge_assign


# --- planar face extraction (replicates FOLD.js vertices_vertices_to_faces_vertices) -------
def _extract_faces(coords: list[list[float]], edges: list[tuple[int, int]]) -> list[list[int]]:
    """Trace the bounded faces of a planar straight-line graph via half-edge walking
    (sort neighbours by angle; from each directed half-edge take the next clockwise turn).
    Positive-area walks are bounded faces; non-positive walks are the exterior/cut side."""
    nbrs: dict[int, list[int]] = {i: [] for i in range(len(coords))}
    eset = set()
    for a, b in edges:
        if a == b:
            continue
        if (a, b) not in eset:
            nbrs[a].append(b); eset.add((a, b))
        if (b, a) not in eset:
            nbrs[b].append(a); eset.add((b, a))

    def ang(u: int, v: int) -> float:
        return math.atan2(coords[v][1] - coords[u][1], coords[v][0] - coords[u][0])

    def dist2(u: int, v: int) -> float:
        dx = coords[v][0] - coords[u][0]
        dy = coords[v][1] - coords[u][1]
        return dx * dx + dy * dy

    for u in nbrs:
        nbrs[u].sort(key=lambda v, u=u: (ang(u, v), dist2(u, v), v))

    def signed_area(f: list[int]) -> float:
        s = 0.0
        for k in range(len(f)):
            x0, y0 = coords[f[k]]; x1, y1 = coords[f[(k + 1) % len(f)]]
            s += x0 * y1 - x1 * y0
        return s * 0.5

    def simple_cycles_from_closed_walk(walk: list[int]) -> list[list[int]]:
        """Split a closed walk with repeated vertices into simple cycles.

        Degenerate stubs on the exterior can make the outer walk non-simple, and near-duplicate
        SVG vertices can make one bounded walk contain several valid simple faces. Decomposing
        by repeated vertices lets bounded sub-cycles survive without sending repeated vertices
        into from_fold's triangulator.
        """
        cycles: list[list[int]] = []
        stack: list[int] = []
        pos: dict[int, int] = {}
        for v in walk:
            if v in pos:
                start = pos[v]
                cycle = stack[start:]
                if len(cycle) >= 3 and len(set(cycle)) == len(cycle):
                    cycles.append(cycle)
                for old in stack[start:]:
                    pos.pop(old, None)
                stack = stack[:start]
            stack.append(v)
            pos[v] = len(stack) - 1
        return cycles

    visited: set[tuple[int, int]] = set()
    faces: list[list[int]] = []
    failed: set[tuple[int, int]] = set()
    area_eps = 1e-9
    for a, b in sorted(eset):
        if (a, b) in visited:
            continue
        if (a, b) in failed:
            continue
        face = [a]
        path_edges: list[tuple[int, int]] = []
        cur, nxt = a, b
        ok = True
        while True:
            path_edges.append((cur, nxt))
            face.append(nxt)
            ring = nbrs[nxt]
            # incoming direction nxt->cur; next face edge = most-clockwise turn = the neighbour
            # just BEFORE `cur` in CCW order around nxt.
            j = ring.index(cur)
            prv = ring[(j - 1) % len(ring)]
            cur, nxt = nxt, prv
            if (cur, nxt) == (a, b):
                break
            if (cur, nxt) in visited or (cur, nxt) in path_edges or len(face) > len(coords) + 2:
                ok = False
                break
        if not ok or len(face) < 4 or face[0] != face[-1]:
            failed.update(path_edges)
            continue

        visited.update(path_edges)
        walk = face[:-1]
        candidates = [walk] if len(set(walk)) == len(walk) else simple_cycles_from_closed_walk(face)
        for simple in candidates:
            if len(set(simple)) != len(simple):
                continue
            area = signed_area(simple)
            if area > area_eps:
                faces.append(simple)
    return faces


def svg_to_fold(svg_text: str, *, vert_tol: float = 3.0, flip_y: bool = True) -> dict[str, Any]:
    """Parse an SVG crease pattern -> FOLD dict (vertices_coords / edges_vertices /
    edges_assignment / edges_foldAngle / faces_vertices)."""
    root = ET.fromstring(svg_text)
    embedded = _embedded_fold_from_svg(root)
    if embedded is not None:
        return embedded
    class_properties = _stylesheet_class_properties(root)
    raw_segs: list[tuple[float, float, float, float, str, float]] = []  # x0,y0,x1,y1,assignment,opacity
    bad_colors: set[str] = set()
    unresolved_classes: set[str] = set()
    for el in root.iter():
        if _local(el.tag) not in ("path", "line", "polyline", "polygon", "rect"):
            continue
        segments = _element_segments(el)
        if not segments:
            continue
        stroke = _stroke_of(el, class_properties)
        assignment = _assignment_for_stroke(stroke)
        if assignment is None:
            if stroke:
                bad_colors.add(stroke)
            elif el.get("class"):
                class_names = (el.get("class") or "").split()
                unresolved_classes.update(
                    class_name
                    for class_name in class_names
                    if class_name not in class_properties
                    or "stroke" not in class_properties[class_name]
                )
            continue
        opacity = _crease_opacity(el, class_properties)
        for (x0, y0, x1, y1) in segments:
            raw_segs.append((x0, y0, x1, y1, assignment, opacity))
    if unresolved_classes:
        raise ValueError(
            "unresolved SVG class stroke on geometry "
            f"(classes: {sorted(unresolved_classes)}; only simple .class selectors are supported)"
        )
    if not raw_segs:
        raise ValueError(f"no stroked crease segments found (unrecognized colors: {sorted(bad_colors)})")

    # SVG y grows downward; flip to math-up so the development isn't mirrored.
    if flip_y:
        ys = [c for s in raw_segs for c in (s[1], s[3])]
        ymax = max(ys)
        raw_segs = [(x0, ymax - y0, x1, ymax - y1, a, o) for (x0, y0, x1, y1, a, o) in raw_segs]

    # Vertex dedup on a tolerance grid.  The bucket is only an acceleration structure: check
    # neighbouring cells by Euclidean distance so points within vert_tol but straddling a grid
    # boundary still merge.
    coords: list[list[float]] = []
    buckets: dict[tuple[int, int], list[int]] = {}
    tol = max(vert_tol, 1e-9)
    tol2 = tol * tol

    def vid(x: float, y: float) -> int:
        gx, gy = math.floor(x / tol), math.floor(y / tol)
        best: int | None = None
        best_d2 = tol2
        for ox in (-1, 0, 1):
            for oy in (-1, 0, 1):
                for candidate in buckets.get((gx + ox, gy + oy), []):
                    dx = coords[candidate][0] - x
                    dy = coords[candidate][1] - y
                    d2 = dx * dx + dy * dy
                    if d2 <= tol2 and (best is None or d2 < best_d2):
                        best = candidate
                        best_d2 = d2
        if best is not None:
            return best
        buckets.setdefault((gx, gy), []).append(len(coords))
        coords.append([x, y])
        return len(coords) - 1

    edges: list[tuple[int, int]] = []
    edge_assign: dict[tuple[int, int], str] = {}
    edge_opacity: dict[tuple[int, int], float] = {}
    for (x0, y0, x1, y1, a, o) in raw_segs:
        i, j = vid(x0, y0), vid(x1, y1)
        if i == j:
            continue
        key = (i, j) if i < j else (j, i)
        if key not in edge_assign:
            edge_assign[key] = a
            edge_opacity[key] = o
            edges.append(key)
        # M/V/B precedence: a real crease beats a border duplicate
        elif edge_assign[key] == "B" and a in ("M", "V"):
            edge_assign[key] = a
            edge_opacity[key] = o

    # Resolve edge-edge CROSSINGS (X-intersections with no shared endpoint) by inserting a
    # vertex at each crossing, BEFORE T-junction arrangement. Origami bases (birdBase, bird/
    # frog/preliminary bases) draw creases that cross at a common point without an explicit
    # vertex there; without this the crossing region forms no faces -> those creases border
    # <2 faces -> from_fold builds no hinge -> the CP crease "resolves to no worker hinge"
    # (S1 canonical-consistency error) and the fold is incomplete/crumples. Crossing points
    # dedup onto the vertex grid, so concurrent creases (e.g. 4 diagonals through one centre)
    # share a single vertex. Tessellations (miura etc.) have no crossings -> no-op.
    n_edges0 = len(edges)
    for i in range(n_edges0):
        ai, bi = edges[i]
        for j in range(i + 1, n_edges0):
            aj, bj = edges[j]
            if len({ai, bi, aj, bj}) < 4:
                continue  # share an endpoint -> not an interior crossing
            p = _segment_crossing(coords[ai], coords[bi], coords[aj], coords[bj])
            if p is not None:
                vid(p[0], p[1])  # add crossing vertex (deduped); _arrange_planar splits at it

    # Resolve T-junctions (crease endpoints on an edge interior) AND split the crossed edges at
    # the crossing vertices just added — _arrange_planar splits every edge at interior vertices.
    edges, edge_assign = _arrange_planar(coords, edges, edge_assign, tol, edge_opacity)
    faces = _extract_faces(coords, edges)

    return {
        "file_spec": 1.1,
        "file_classes": ["singleModel"],
        "frame_classes": ["creasePattern"],
        "vertices_coords": coords,
        "edges_vertices": [list(e) for e in edges],
        "edges_assignment": [edge_assign[e] for e in edges],
        "edges_foldAngle": [_fold_angle_for(edge_assign[e], edge_opacity.get(e, 1.0)) for e in edges],
        "faces_vertices": faces,
        "x_origami_design_vertex_ids": [f"v_{k}" for k in range(len(coords))],
        "x_origami_design_edge_ids": [f"e_{k}" for k in range(len(edges))],
        "x_origami_design_face_ids": [f"f_{k}" for k in range(len(faces))],
    }


def _canonicalize_hinge_faces(model: dict[str, Any]) -> int:
    """Order each hinge's (face_a, face_b) by the stored edge direction so signed_dihedral's
    SIGN matches the FOLD foldAngle (M/V) convention.

    Root cause of the SVG-path crumple (2026-06-16): ``BarHingeModel.from_fold`` assigns
    ``face_a = triangles[adjacent[0]]`` / ``face_b = triangles[adjacent[1]]`` in adjacency-
    DISCOVERY order. ``signed_dihedral(face_a, face_b, edge)`` (bar_hinge_static.py) flips sign
    when face_a/face_b swap, so the rest angle from edges_foldAngle (M=-pi / V=+pi) only drives
    the correct PHYSICAL direction if (face_a, face_b) follow a canonical order. For an authored
    FOLD the discovery order happens to be consistent; for an SVG-EXTRACTED triangulation it is
    not — ~37% of creases got inverted (valley driven as mountain) -> global incompatibility ->
    crumple, even on standard 60/120 geometry that the FOLD path folds clean (verified: swapping
    the mismatched faces turns crumple -> clean N=3).

    The FOLD-spec convention: with CCW-wound faces, the directed edge (edge[0]->edge[1]) appears
    forward in exactly one adjacent face. Make that face_a. Idempotent; harmless on facet_bend
    (rest 0) and boundary. Returns the number of swaps (diagnostic).
    """
    def _forward_in(face: Sequence[int], u: int, v: int) -> bool:
        n = len(face)
        return any(face[i] == u and face[(i + 1) % n] == v for i in range(n))

    swaps = 0
    for h in model.get("hinges", []):
        edge = h.get("edge")
        fa, fb = h.get("face_a"), h.get("face_b")
        if not edge or fa is None or fb is None:
            continue
        u, v = edge
        # swap only when face_b is the forward face and face_a is not (unambiguous case)
        if _forward_in(fb, u, v) and not _forward_in(fa, u, v):
            h["face_a"], h["face_b"] = fb, fa
            swaps += 1
    return swaps


def _downgrade_orphan_creases(payload: dict[str, Any]) -> int:
    """Enforce the S1 invariant: a CP edge with role 'crease' MUST resolve to a model hinge.

    A crease (M/V) edge that borders fewer than two faces cannot host a dihedral hinge — it is
    effectively a BOUNDARY edge (e.g. an SVG crease line drawn along the sheet perimeter). The
    bar-and-hinge model has no hinge for it, so the headless S1 canonical-consistency check
    rightly flags it ("edge ... role crease ... resolved to no worker hinge"). Downgrade such
    edges to role 'boundary' (sim/manufacturing flags off) so the CP claims match the model.

    Runs AFTER the crossing/T-junction arrangement, so genuine interior creases already have
    their faces and hinges; only true 1-face boundary creases remain to downgrade (sub-mode 2).

    IMPORTANT — only downgrade edges that border FEWER THAN 2 triangles (genuine boundary).
    A crease that borders MORE than 2 triangles is NON-MANIFOLD (sub-mode 3, e.g. waterbomb):
    it is a real interior crease whose hinge can't be built from an ambiguous >2-face fan.
    Downgrading it to 'boundary' would silently mislabel a real fold as a sheet edge and hide
    the defect, so we LEAVE it as an orphan — the S1 check then correctly keeps flagging
    sub-mode 3 until it is fixed separately. Returns the number downgraded.
    """
    hinge_edges = {tuple(sorted(h["edge"])) for h in payload["model"].get("hinges", [])}
    tris = payload["model"].get("triangles", [])
    tri_count: dict[tuple[int, int], int] = {}
    for t in tris:
        for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            k = (a, b) if a < b else (b, a)
            tri_count[k] = tri_count.get(k, 0) + 1
    n = 0
    for e in payload.get("edges", []):
        key = tuple(sorted(e["canonical"]))
        if e.get("role") == "crease" and key not in hinge_edges and tri_count.get(key, 0) < 2:
            e["role"] = "boundary"
            e["is_simulation_hinge"] = False
            e["is_manufacturing_crease"] = False
            n += 1
    return n


def svg_to_playground(svg_text: str, *, name: str = "imported_svg", vert_tol: float = 3.0,
                      source_path: str | None = None, **fold_kwargs: Any) -> dict[str, Any]:
    fold = svg_to_fold(svg_text, vert_tol=vert_tol)
    payload = fold_to_playground(fold, name=name, source_path=source_path, **fold_kwargs)
    payload["provenance"]["source_format"] = "SVG"
    # Fix the SVG-path crumple: align hinge face order with the foldAngle sign convention.
    payload["provenance"]["hinge_face_canonical_swaps"] = _canonicalize_hinge_faces(payload["model"])
    # S1 sub-mode 2: downgrade 1-face boundary creases that cannot host a hinge.
    payload["provenance"]["orphan_creases_downgraded"] = _downgrade_orphan_creases(payload)
    # Imported crease patterns load FLAT (user folds them). default_progress=1 loads into the
    # near-flat singularity and hangs the worker (NobleEuler, gallery). Drivers/benches set
    # progress explicitly when they want to fold.
    payload["default_progress"] = 0.0
    return payload


def convert_file(in_path: str | Path, out_path: str | Path, *, name: str | None = None,
                 vert_tol: float = 3.0, **fold_kwargs: Any) -> dict[str, Any]:
    in_path = Path(in_path)
    payload = svg_to_playground(in_path.read_text(), name=name or in_path.stem,
                                vert_tol=vert_tol, source_path=str(in_path), **fold_kwargs)
    Path(out_path).write_text(json.dumps(payload, indent=2) + "\n")
    return payload


def parse_args(argv=None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("input", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--name", default=None)
    p.add_argument("--vert-tol", type=float, default=3.0, dest="vert_tol")
    p.add_argument("--axial", type=float, default=20.0, dest="axial_stiffness")
    p.add_argument("--crease", type=float, default=0.7, dest="crease_stiffness")
    p.add_argument("--facet", type=float, default=0.7, dest="facet_stiffness")
    return p.parse_args(argv)


def main(argv=None) -> int:
    a = parse_args(argv)
    payload = convert_file(a.input, a.output, name=a.name, vert_tol=a.vert_tol,
                           axial_stiffness=a.axial_stiffness, crease_stiffness=a.crease_stiffness,
                           facet_stiffness=a.facet_stiffness)
    m = payload["model"]
    crease = sum(1 for h in m["hinges"] if h["kind"] != "facet_bend")
    print(f"wrote {a.output}  (nodes {m['node_count']}, bars {len(m['bars'])}, "
          f"hinges {len(m['hinges'])} [crease {crease}], faces {len(payload['edges'])}e/"
          f"{len(m['triangles'])}tri)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
