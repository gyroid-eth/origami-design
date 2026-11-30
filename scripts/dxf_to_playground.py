#!/usr/bin/env python3
"""Convert a DXF crease pattern to a playground_v1 JSON payload.

Thin shim over svg_to_playground: parse DXF entities (LINE / LWPOLYLINE),
resolve each entity's fold assignment, synthesize an in-memory SVG with the
converter's stroke-color conventions, and reuse the validated SVG pipeline
(X-crossing split, planar face extraction, orphan-crease demotion, BarHinge
build). No new geometry code.

Assignment resolution, per entity (first match wins):
  1. layer name  (case-insensitive substring):
       mountain|yama|^m$        -> M
       valley|tani|^v$          -> V
       border|boundary|outline|cut|edge -> B
  2. ACI color (group 62): 1=red -> M, 5=blue -> V, 3=green -> C(cut),
       7=white/black -> B
  3. fallback: closed LWPOLYLINE -> B (outline); open entity -> --default-assign
     (default M — real-world CAD crease exports often carry no M/V at all, e.g.
      the 2026-06 earwig diffuser DXF: one default layer, one color. The intent
      is "import geometry now, fix M/V per-edge in the playground UI").

The fallback count is reported loudly so an all-default import is never
mistaken for a real M/V-annotated pattern.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.svg_to_playground import svg_to_playground  # noqa: E402

_LAYER_RULES: list[tuple[tuple[str, ...], str]] = [
    (("mountain", "yama"), "M"),
    (("valley", "tani"), "V"),
    (("border", "boundary", "outline", "cut", "edge"), "B"),
]
_ACI_TO_ASSIGN = {1: "M", 5: "V", 3: "C", 7: "B"}
_ASSIGN_TO_STROKE = {"M": "#ff0000", "V": "#0000ff", "B": "#000000", "C": "#00ff00",
                     "F": "#ffff00", "U": "#ff00ff"}


def _pairs(lines: list[str]):
    for i in range(0, len(lines) - 1, 2):
        yield lines[i].strip(), lines[i + 1].strip()


def parse_dxf_entities(text: str) -> list[dict]:
    """Return [{kind, layer, color, segments:[(x1,y1,x2,y2)...], closed}] from ENTITIES."""
    rows = text.splitlines()
    entities: list[dict] = []
    in_entities = False
    current: dict | None = None
    verts: list[tuple[float, float]] = []
    line_pts: dict[str, float] = {}

    def flush():
        nonlocal current, verts, line_pts
        if current is None:
            return
        segs: list[tuple[float, float, float, float]] = []
        if current["kind"] == "LINE":
            if all(k in line_pts for k in ("10", "20", "11", "21")):
                segs.append((line_pts["10"], line_pts["20"], line_pts["11"], line_pts["21"]))
        else:  # LWPOLYLINE
            for a, b in zip(verts, verts[1:]):
                segs.append((a[0], a[1], b[0], b[1]))
            if current.get("closed") and len(verts) > 2:
                segs.append((verts[-1][0], verts[-1][1], verts[0][0], verts[0][1]))
        if segs:
            current["segments"] = segs
            entities.append(current)
        current, verts, line_pts = None, [], {}

    pending_x: float | None = None
    for code, val in _pairs(rows):
        if code == "2" and val == "ENTITIES":
            in_entities = True
            continue
        if code == "0":
            if val == "ENDSEC" and in_entities:
                flush()
                in_entities = False
                continue
            if in_entities:
                flush()
                if val in ("LINE", "LWPOLYLINE"):
                    current = {"kind": val, "layer": "", "color": None, "closed": False}
                continue
        if not in_entities or current is None:
            continue
        if code == "8":
            current["layer"] = val
        elif code == "62":
            try:
                current["color"] = int(val)
            except ValueError:
                pass
        elif current["kind"] == "LINE" and code in ("10", "20", "11", "21"):
            line_pts[code] = float(val)
        elif current["kind"] == "LWPOLYLINE":
            if code == "10":
                pending_x = float(val)
            elif code == "20" and pending_x is not None:
                verts.append((pending_x, float(val)))
                pending_x = None
            elif code == "70":
                current["closed"] = bool(int(val) & 1)
    flush()
    return entities


def assignment_for_entity(ent: dict, default_assign: str) -> tuple[str, str]:
    """Return (assignment, source) where source in {layer, color, fallback}."""
    layer = (ent.get("layer") or "").strip().lower()
    for keys, assign in _LAYER_RULES:
        if any(k == layer or (len(k) > 2 and k in layer) for k in keys):
            return assign, "layer"
    color = ent.get("color")
    if color in _ACI_TO_ASSIGN:
        return _ACI_TO_ASSIGN[color], "color"
    if ent["kind"] == "LWPOLYLINE" and ent.get("closed"):
        return "B", "fallback"
    return default_assign, "fallback"


def dxf_to_svg_text(dxf_text: str, *, default_assign: str = "M") -> tuple[str, dict]:
    entities = parse_dxf_entities(dxf_text)
    if not entities:
        raise ValueError("no LINE/LWPOLYLINE entities found in DXF ENTITIES section")
    all_pts = [(x, y) for e in entities for (x1, y1, x2, y2) in e["segments"] for (x, y) in ((x1, y1), (x2, y2))]
    minx = min(p[0] for p in all_pts)
    maxx = max(p[0] for p in all_pts)
    miny = min(p[1] for p in all_pts)
    maxy = max(p[1] for p in all_pts)
    pad = 0.02 * max(maxx - minx, maxy - miny, 1.0)
    w = maxx - minx + 2 * pad
    h = maxy - miny + 2 * pad

    def sx(x: float) -> float:
        return x - minx + pad

    def sy(y: float) -> float:
        return maxy - y + pad  # flip: DXF y-up -> SVG y-down

    stats = {"entities": len(entities), "by_source": {"layer": 0, "color": 0, "fallback": 0},
             "by_assign": {}}
    rows = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.3f}mm" height="{h:.3f}mm" '
            f'viewBox="0 0 {w:.3f} {h:.3f}">']
    for ent in entities:
        assign, source = assignment_for_entity(ent, default_assign)
        stats["by_source"][source] += 1
        stats["by_assign"][assign] = stats["by_assign"].get(assign, 0) + len(ent["segments"])
        stroke = _ASSIGN_TO_STROKE[assign]
        for (x1, y1, x2, y2) in ent["segments"]:
            if math.dist((x1, y1), (x2, y2)) <= 1.0e-9:
                continue
            rows.append(f'<line x1="{sx(x1):.4f}" y1="{sy(y1):.4f}" x2="{sx(x2):.4f}" y2="{sy(y2):.4f}" '
                        f'stroke="{stroke}" stroke-width="0.3"/>')
    rows.append("</svg>")
    return "\n".join(rows), stats


def dxf_to_playground(dxf_text: str, *, name: str = "imported_dxf", vert_tol: float = 3.0,
                      default_assign: str = "M", axial_stiffness: float = 100.0,
                      crease_stiffness: float = 0.7, facet_stiffness: float = 0.3) -> tuple[dict, dict]:
    svg_text, stats = dxf_to_svg_text(dxf_text, default_assign=default_assign)
    payload = svg_to_playground(svg_text, name=name, vert_tol=vert_tol,
                                axial_stiffness=axial_stiffness,
                                crease_stiffness=crease_stiffness,
                                facet_stiffness=facet_stiffness)
    payload.setdefault("meta", {})["dxf_import"] = stats
    return payload, stats


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--name", default=None)
    ap.add_argument("--vert-tol", type=float, default=3.0)
    ap.add_argument("--default-assign", choices=("M", "V", "B", "U"), default="M",
                    help="assignment for entities with no layer/color hint (default M)")
    ap.add_argument("--axial", dest="axial_stiffness", type=float, default=100.0)
    ap.add_argument("--crease", dest="crease_stiffness", type=float, default=0.7)
    ap.add_argument("--facet", dest="facet_stiffness", type=float, default=0.3)
    args = ap.parse_args(argv)

    in_path = Path(args.input)
    name = args.name or in_path.stem
    payload, stats = dxf_to_playground(in_path.read_text(errors="replace"), name=name,
                                       vert_tol=args.vert_tol, default_assign=args.default_assign,
                                       axial_stiffness=args.axial_stiffness,
                                       crease_stiffness=args.crease_stiffness,
                                       facet_stiffness=args.facet_stiffness)
    out_path = Path(args.output)
    out_path.write_text(json.dumps(payload))
    model = payload.get("model", {})
    fb = stats["by_source"]["fallback"]
    print(f"wrote {out_path}  (nodes {model.get('node_count')}, bars {len(model.get('bars', []))}, "
          f"tris {len(model.get('triangles', []))}, assign {stats['by_assign']}, "
          f"sources {stats['by_source']})")
    if fb:
        print(f"WARNING: {fb}/{stats['entities']} entities had no layer/color M-V hint and "
              f"got default '{args.default_assign}' — fix per-edge M/V in the playground UI "
              f"before trusting fold results.", file=sys.stderr)
    m_n = stats["by_assign"].get("M", 0)
    v_n = stats["by_assign"].get("V", 0)
    if (m_n == 0) != (v_n == 0):
        print("WARNING: creases are single-colored (all M or all V) — the DXF likely carries "
              "no real mountain/valley information (one 'crease' color). Fix per-edge M/V in "
              "the playground UI before trusting fold results.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
