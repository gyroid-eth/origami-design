#!/usr/bin/env python3
"""Generate a printable Silverberg square-twist fold kit.

The crease pattern is generated from the same angle-based reduced ``LoopCell``
used by ``run_silverberg_reduced_angle.py``: central square + four rhombi +
four corner squares, phi=45 deg.  Only real model creases are drawn; virtual
facet-bending diagonals stay out of the manufacturing drawing.
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

try:
    import fitz
except ImportError:  # optional PDF renderer
    fitz = None
import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.run_silverberg_reduced_angle import AngleC4Builder
from scripts.run_silverberg_reduced_phi_epsilon import LoopCell, RAD

MM_TO_PT = 72.0 / 25.4
A4_WIDTH_MM = 210.0
A4_HEIGHT_MM = 297.0
PHI_DEG = 45.0
CENTRAL_SQUARE_MM = 50.0
SCALE_BAR_MM = 50.0
PATTERN_CENTER_MM = (105.0, 151.0)
ASSIGNMENT_PROBE_FRACTION = 0.30
ASSIGNMENT_PROBE_FRACTIONS = (0.20, 0.30, 0.40)
ASSIGNMENT_PROBE_KB_OVER_KC = 36.0

BLACK = (0.07, 0.07, 0.07)
GREY = (0.48, 0.52, 0.56)
RED = (0.84, 0.15, 0.16)
BLUE = (0.12, 0.47, 0.71)
PANEL_CENTER = (0.94, 0.97, 1.00)
PANEL_CORNER = (1.00, 0.96, 0.93)
PANEL_RHOMB = (0.95, 0.99, 0.94)


@dataclass(frozen=True)
class SegmentMM:
    label: str
    edge: tuple[int, int]
    p0: tuple[float, float]
    p1: tuple[float, float]
    assignment: str
    rho_deg: float

    @property
    def length_mm(self) -> float:
        return math.hypot(self.p1[0] - self.p0[0], self.p1[1] - self.p0[1])


def mm(value: float) -> float:
    return float(value) * MM_TO_PT


def page_point(x_mm: float, y_mm: float) -> fitz.Point:
    return fitz.Point(mm(x_mm), mm(y_mm))


def local_to_page(x_mm: float, y_mm: float, *, center: tuple[float, float] = PATTERN_CENTER_MM) -> tuple[float, float]:
    return center[0] + float(x_mm), center[1] - float(y_mm)


def insert_text(page: fitz.Page, x_mm: float, y_mm: float, text: str, *, size: float = 9.0, color=BLACK) -> None:
    page.insert_text(page_point(x_mm, y_mm), text, fontsize=size, fontname="helv", color=color)


def draw_line_mm(
    page: fitz.Page,
    p0: tuple[float, float],
    p1: tuple[float, float],
    *,
    center: tuple[float, float] = PATTERN_CENTER_MM,
    color=BLACK,
    width_mm: float = 0.35,
    dashes: str | None = None,
    opacity: float = 1.0,
) -> None:
    x0, y0 = local_to_page(*p0, center=center)
    x1, y1 = local_to_page(*p1, center=center)
    page.draw_line(
        page_point(x0, y0),
        page_point(x1, y1),
        color=color,
        width=mm(width_mm),
        dashes=dashes,
        lineCap=1,
        stroke_opacity=opacity,
    )


def draw_poly_mm(page: fitz.Page, points: list[tuple[float, float]], *, fill, opacity: float) -> None:
    page_points = [page_point(*local_to_page(x, y)) for x, y in points]
    page.draw_polyline(page_points, color=None, fill=fill, width=0.0, closePath=True, fill_opacity=opacity)


def _edge_key(i: int, j: int) -> tuple[int, int]:
    return tuple(sorted((int(i), int(j))))


def build_loop_cell(phi_deg: float = PHI_DEG, central_square_mm: float = CENTRAL_SQUARE_MM) -> LoopCell:
    cell = LoopCell(phi_deg, L=central_square_mm)
    AngleC4Builder(cell)
    return cell


def _quad_normal(X: np.ndarray, quad: list[int]) -> np.ndarray:
    pts = [X[i] for i in quad]
    normal = np.zeros(3, dtype=float)
    for p0, p1 in zip(pts, pts[1:] + pts[:1], strict=True):
        normal += np.cross(p0, p1)
    norm = float(np.linalg.norm(normal))
    return normal / norm if norm > 1.0e-12 else normal


def _facet_side_of_edge(cell: LoopCell, quad: list[int], edge: tuple[int, int]) -> str:
    i, j = edge
    a = cell.P[i]
    b = cell.P[j]
    centroid = cell.P[quad].mean(axis=0)
    side = float((b[0] - a[0]) * (centroid[1] - a[1]) - (b[1] - a[1]) * (centroid[0] - a[0]))
    return "left" if side > 0.0 else "right"


def _adjacent_facets(cell: LoopCell, edge: tuple[int, int]) -> list[dict[str, Any]]:
    key = _edge_key(*edge)
    out = []
    for facet in cell.topo.facets:
        quad = facet["quad"]
        edges = {_edge_key(quad[idx], quad[(idx + 1) % 4]) for idx in range(4)}
        if key in edges:
            out.append(facet)
    if len(out) != 2:
        raise ValueError(f"expected two adjacent facets for crease {edge}, got {len(out)}")
    return out


def _folded_branch_probe_config(
    cell: LoopCell,
    *,
    fraction: float = ASSIGNMENT_PROBE_FRACTION,
    steps: int = 9,
) -> np.ndarray:
    builder = AngleC4Builder(cell)
    target_dx = builder.folded_dx + float(fraction) * (builder.flat_dx - builder.folded_dx)
    prev_X: np.ndarray | None = None
    point_X = builder.folded_regularized.copy()
    for dx in np.linspace(builder.folded_dx, target_dx, max(2, steps)):
        point = builder.best_at_opening(
            float(dx),
            kc=1.0,
            kb=ASSIGNMENT_PROBE_KB_OVER_KC,
            alpha_samples=25,
            reference_X=prev_X,
        )
        point_X = point.X
        prev_X = point.X
    return point_X


def oriented_midfold_rho_deg(
    *,
    phi_deg: float = PHI_DEG,
    central_square_mm: float = CENTRAL_SQUARE_MM,
    fraction: float = ASSIGNMENT_PROBE_FRACTION,
) -> list[float]:
    """Return M/V assignment angles away from the flat-fold wrap boundary.

    ``LoopCell.dihedrals`` is correct for the energy calculation, but its sign
    uses implementation edge/triangle order.  For print-kit M/V labels we need a
    manufacturing convention, so each crease is oriented in the flat pattern and
    the left/right facets are identified from the 2D embedding before measuring
    the folded-branch signed angle.
    """
    cell = build_loop_cell(phi_deg=phi_deg, central_square_mm=central_square_mm)
    X = _folded_branch_probe_config(cell, fraction=fraction)
    angles: list[float] = []
    for edge in cell.topo.creases:
        facets = _adjacent_facets(cell, edge)
        left = right = None
        for facet in facets:
            side = _facet_side_of_edge(cell, facet["quad"], edge)
            if side == "left":
                left = facet
            else:
                right = facet
        if left is None or right is None:
            raise ValueError(f"could not orient adjacent facets for crease {edge}")
        n_left = _quad_normal(X, left["quad"])
        n_right = _quad_normal(X, right["quad"])
        tangent = X[edge[1]] - X[edge[0]]
        tangent = tangent / (float(np.linalg.norm(tangent)) + 1.0e-12)
        angle = math.atan2(float(np.dot(np.cross(n_left, n_right), tangent)), float(np.dot(n_left, n_right)))
        angles.append(float(angle * RAD))
    return angles


def assignment_sign_stability(
    *,
    phi_deg: float = PHI_DEG,
    central_square_mm: float = CENTRAL_SQUARE_MM,
    fractions: tuple[float, ...] = ASSIGNMENT_PROBE_FRACTIONS,
) -> dict[str, Any]:
    labels = [f"C{k + 1}" for k in range(4)] + [f"A{k + 1}" for k in range(4)] + [f"B{k + 1}" for k in range(4)]
    rows = []
    signs_by_label: dict[str, set[int]] = {label: set() for label in labels}
    for fraction in fractions:
        rho = oriented_midfold_rho_deg(phi_deg=phi_deg, central_square_mm=central_square_mm, fraction=fraction)
        row = {"fraction": fraction, "rho_deg": rho, "assignments": ["M" if value > 0.0 else "V" for value in rho]}
        rows.append(row)
        for label, value in zip(labels, rho, strict=True):
            signs_by_label[label].add(1 if value > 0.0 else -1)
    sign_changes = [label for label, signs in signs_by_label.items() if len(signs) > 1]
    return {"samples": rows, "sign_changes": sign_changes}


def crease_segments_mm(
    *,
    phi_deg: float = PHI_DEG,
    central_square_mm: float = CENTRAL_SQUARE_MM,
) -> list[SegmentMM]:
    cell = build_loop_cell(phi_deg=phi_deg, central_square_mm=central_square_mm)
    rho_deg = oriented_midfold_rho_deg(phi_deg=phi_deg, central_square_mm=central_square_mm)
    labels = [f"C{k + 1}" for k in range(4)] + [f"A{k + 1}" for k in range(4)] + [f"B{k + 1}" for k in range(4)]
    segments: list[SegmentMM] = []
    for label, edge, rho in zip(labels, cell.topo.creases, rho_deg, strict=True):
        i, j = edge
        assignment = "M" if rho > 0.0 else "V"
        p0 = (float(cell.P[i, 0]), float(cell.P[i, 1]))
        p1 = (float(cell.P[j, 0]), float(cell.P[j, 1]))
        segments.append(SegmentMM(label=label, edge=edge, p0=p0, p1=p1, assignment=assignment, rho_deg=rho))
    return segments


def facet_polygons_mm(
    *,
    phi_deg: float = PHI_DEG,
    central_square_mm: float = CENTRAL_SQUARE_MM,
) -> list[dict[str, Any]]:
    cell = build_loop_cell(phi_deg=phi_deg, central_square_mm=central_square_mm)
    polygons = []
    for facet in cell.topo.facets:
        polygons.append(
            {
                "name": facet["name"],
                "kind": facet["kind"],
                "points": [[float(cell.P[i, 0]), float(cell.P[i, 1])] for i in facet["quad"]],
            }
        )
    return polygons


def boundary_segments_mm(
    *,
    phi_deg: float = PHI_DEG,
    central_square_mm: float = CENTRAL_SQUARE_MM,
) -> list[dict[str, Any]]:
    cell = build_loop_cell(phi_deg=phi_deg, central_square_mm=central_square_mm)
    counts: dict[tuple[int, int], int] = {}
    for facet in cell.topo.facets:
        q = facet["quad"]
        for idx in range(4):
            counts[_edge_key(q[idx], q[(idx + 1) % 4])] = counts.get(_edge_key(q[idx], q[(idx + 1) % 4]), 0) + 1

    out = []
    for i, j in sorted(edge for edge, count in counts.items() if count == 1):
        out.append(
            {
                "edge": [i, j],
                "p0_mm": [float(cell.P[i, 0]), float(cell.P[i, 1])],
                "p1_mm": [float(cell.P[j, 0]), float(cell.P[j, 1])],
                "length_mm": float(np.linalg.norm(cell.P[i] - cell.P[j])),
            }
        )
    return out


def pattern_bbox_mm(
    *,
    phi_deg: float = PHI_DEG,
    central_square_mm: float = CENTRAL_SQUARE_MM,
) -> dict[str, float]:
    cell = build_loop_cell(phi_deg=phi_deg, central_square_mm=central_square_mm)
    mn = cell.P.min(axis=0)
    mx = cell.P.max(axis=0)
    return {
        "min_x_mm": float(mn[0]),
        "max_x_mm": float(mx[0]),
        "min_y_mm": float(mn[1]),
        "max_y_mm": float(mx[1]),
        "width_mm": float(np.ptp(cell.P[:, 0])),
        "height_mm": float(np.ptp(cell.P[:, 1])),
    }


def build_metadata(pdf_path: Path, png_path: Path | None, desktop_pdf: Path | None, out_dir: Path) -> dict[str, Any]:
    scale_start_mm = (18.0, 36.0)
    scale_end_mm = (18.0 + SCALE_BAR_MM, 36.0)
    creases = [
        {
            "label": segment.label,
            "edge": [segment.edge[0], segment.edge[1]],
            "assignment": segment.assignment,
            "rho_deg": segment.rho_deg,
            "p0_mm": [float(v) for v in segment.p0],
            "p1_mm": [float(v) for v in segment.p1],
            "length_mm": segment.length_mm,
        }
        for segment in crease_segments_mm()
    ]
    metadata = {
        "schema": "origami_square_twist_print_kit_v1",
        "page": {
            "size": "A4 portrait",
            "width_mm": A4_WIDTH_MM,
            "height_mm": A4_HEIGHT_MM,
            "width_pt": mm(A4_WIDTH_MM),
            "height_pt": mm(A4_HEIGHT_MM),
        },
        "model": {
            "source": "scripts/run_silverberg_reduced_angle.py AngleC4Builder + LoopCell",
            "phi_deg": PHI_DEG,
            "central_square_side_mm": CENTRAL_SQUARE_MM,
            "crease_assignment_rule": "2D-oriented mid-fold rho_deg > 0 => M, rho_deg < 0 => V",
            "assignment_probe_fraction": ASSIGNMENT_PROBE_FRACTION,
            "assignment_probe_kb_over_kc": ASSIGNMENT_PROBE_KB_OVER_KC,
            "real_crease_count": 12,
            "facet_diagonals_drawn": False,
            "pattern_bbox_mm": pattern_bbox_mm(),
        },
        "assignment_sign_stability": assignment_sign_stability(),
        "facets": facet_polygons_mm(),
        "boundary": boundary_segments_mm(),
        "creases": creases,
        "maekawa": maekawa_vertex_counts(creases),
        "scale_bar": {
            "label": "50 mm scale bar",
            "length_mm": SCALE_BAR_MM,
            "length_pt": mm(SCALE_BAR_MM),
            "p0_mm": [scale_start_mm[0], scale_start_mm[1]],
            "p1_mm": [scale_end_mm[0], scale_end_mm[1]],
        },
        "outputs": {
            "out_dir": str(out_dir),
            "pdf": str(pdf_path),
            "png": None if png_path is None else str(png_path),
            "desktop_pdf": None if desktop_pdf is None else str(desktop_pdf),
        },
    }
    validate_print_kit_metadata(metadata)
    return metadata


def validate_print_kit_metadata(metadata: dict[str, Any], *, tol_mm: float = 1.0e-6) -> None:
    page = metadata["page"]
    if abs(float(page["width_pt"]) / MM_TO_PT - A4_WIDTH_MM) > tol_mm:
        raise AssertionError("PDF page width is not A4 portrait in mm")
    if abs(float(page["height_pt"]) / MM_TO_PT - A4_HEIGHT_MM) > tol_mm:
        raise AssertionError("PDF page height is not A4 portrait in mm")
    model = metadata["model"]
    if abs(float(model["central_square_side_mm"]) - CENTRAL_SQUARE_MM) > tol_mm:
        raise AssertionError("central square is not the requested 50 mm side length")
    bbox = model["pattern_bbox_mm"]
    if float(bbox["width_mm"]) >= A4_WIDTH_MM or float(bbox["height_mm"]) >= 205.0:
        raise AssertionError("pattern does not fit the reserved A4 printable area")
    scale = metadata["scale_bar"]
    if abs(float(scale["length_pt"]) / MM_TO_PT - SCALE_BAR_MM) > tol_mm:
        raise AssertionError("scale bar point length does not convert back to 50 mm")
    if len(metadata["creases"]) != 12:
        raise AssertionError("LoopCell should emit exactly 12 real creases")
    if metadata["assignment_sign_stability"]["sign_changes"]:
        raise AssertionError("M/V sign changed along the folded-branch assignment probe")
    if metadata["model"]["facet_diagonals_drawn"] is not False:
        raise AssertionError("facet-bending diagonals must not be drawn in the print kit")
    for crease in metadata["creases"]:
        if abs(float(crease["length_mm"]) - CENTRAL_SQUARE_MM) > tol_mm:
            raise AssertionError(f"{crease['label']} is not one model edge length")
        expected = "M" if float(crease["rho_deg"]) > 0.0 else "V"
        if crease["assignment"] != expected:
            raise AssertionError(f"{crease['label']} assignment is not derived from rho sign")
    for vertex, counts in metadata["maekawa"].items():
        if abs(int(counts["M"]) - int(counts["V"])) != 2:
            raise AssertionError(f"Maekawa violation at vertex {vertex}: {counts}")


def maekawa_vertex_counts(creases: list[dict[str, Any]] | None = None) -> dict[str, dict[str, Any]]:
    if creases is None:
        creases = [
            {
                "label": segment.label,
                "edge": [segment.edge[0], segment.edge[1]],
                "assignment": segment.assignment,
            }
            for segment in crease_segments_mm()
        ]
    out: dict[str, dict[str, Any]] = {}
    for vertex in range(4):
        incident = [crease for crease in creases if vertex in crease["edge"]]
        assignments = [crease["assignment"] for crease in incident]
        out[f"V{vertex}"] = {
            "M": assignments.count("M"),
            "V": assignments.count("V"),
            "difference_abs": abs(assignments.count("M") - assignments.count("V")),
            "incident": [{"label": crease["label"], "assignment": crease["assignment"]} for crease in incident],
        }
    return out


def draw_print_kit_pdf(pdf_path: Path) -> dict[str, Any]:
    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    doc = fitz.open()
    page = doc.new_page(width=mm(A4_WIDTH_MM), height=mm(A4_HEIGHT_MM))

    insert_text(page, 18.0, 14.0, "Silverberg square twist fold kit", size=15.0)
    insert_text(page, 18.0, 22.0, "A4 / 1:1 mm scale. Print at 100%; turn off fit-to-page.", size=8.5, color=GREY)
    insert_text(
        page,
        18.0,
        29.0,
        "LoopCell phi=45 deg; central square 50 mm; M/V from mid-fold rho sign; facet diagonals omitted.",
        size=8.0,
    )

    page.draw_line(page_point(18.0, 36.0), page_point(68.0, 36.0), color=BLACK, width=mm(0.45), lineCap=1)
    page.draw_line(page_point(18.0, 33.6), page_point(18.0, 38.4), color=BLACK, width=mm(0.45))
    page.draw_line(page_point(68.0, 33.6), page_point(68.0, 38.4), color=BLACK, width=mm(0.45))
    insert_text(page, 18.0, 43.0, "50 mm scale bar", size=8.0)

    legend_x = 118.0
    legend_y = 35.5
    page.draw_line(page_point(legend_x, legend_y), page_point(legend_x + 18.0, legend_y), color=RED, width=mm(0.45), lineCap=1)
    insert_text(page, legend_x + 22.0, legend_y + 1.8, "mountain fold (M)", size=8.0)
    page.draw_line(
        page_point(legend_x, legend_y + 8.0),
        page_point(legend_x + 18.0, legend_y + 8.0),
        color=BLUE,
        width=mm(0.45),
        dashes="[3 2] 0",
        lineCap=1,
    )
    insert_text(page, legend_x + 22.0, legend_y + 9.8, "valley fold (V)", size=8.0)
    page.draw_line(page_point(legend_x, legend_y + 16.0), page_point(legend_x + 18.0, legend_y + 16.0), color=BLACK, width=mm(0.35))
    insert_text(page, legend_x + 22.0, legend_y + 17.8, "sheet boundary", size=8.0)

    fills = {"center": PANEL_CENTER, "sq": PANEL_CORNER, "rh": PANEL_RHOMB}
    for facet in facet_polygons_mm():
        kind = "center" if facet["name"] == "center" else facet["kind"]
        draw_poly_mm(page, [tuple(point) for point in facet["points"]], fill=fills[kind], opacity=0.43)

    for edge in boundary_segments_mm():
        draw_line_mm(page, tuple(edge["p0_mm"]), tuple(edge["p1_mm"]), color=BLACK, width_mm=0.32)

    for segment in crease_segments_mm():
        color = RED if segment.assignment == "M" else BLUE
        dashes = None if segment.assignment == "M" else "[3 2] 0"
        draw_line_mm(page, segment.p0, segment.p1, color=color, width_mm=0.55, dashes=dashes)
        mx = 0.55 * segment.p0[0] + 0.45 * segment.p1[0]
        my = 0.55 * segment.p0[1] + 0.45 * segment.p1[1]
        offset = np.array([mx, my], dtype=float)
        norm = float(np.linalg.norm(offset))
        if norm > 1.0e-9:
            offset = offset / norm * 4.0
        lx, ly = local_to_page(mx + float(offset[0]), my + float(offset[1]))
        insert_text(page, lx, ly, f"{segment.assignment}{segment.label}", size=6.7, color=color)

    bbox = pattern_bbox_mm()
    insert_text(
        page,
        38.0,
        247.5,
        f"sheet envelope {bbox['width_mm']:.1f} x {bbox['height_mm']:.1f} mm; all real creases are 50 mm",
        size=8.0,
        color=GREY,
    )

    instruction_y = 254.0
    insert_text(page, 18.0, instruction_y, "1. Precrease every red solid M and blue dashed V line; leave facet diagonals uncreased.", size=7.7)
    insert_text(page, 18.0, instruction_y + 9.0, "2. Collapse into the square-twist flat stack: this is the model's folded well.", size=7.7)
    insert_text(page, 18.0, instruction_y + 18.0, "3. Open slowly; the pop through the resistance is the bistable barrier, and it pops back on return.", size=7.7)
    insert_text(
        page,
        18.0,
        instruction_y + 32.0,
        "Observation: in the open state, panels remain slightly warped because facet bending stores the open well.",
        size=7.7,
    )

    doc.save(pdf_path)
    doc.close()
    return build_metadata(pdf_path, None, None, pdf_path.parent)


def render_pdf_png(pdf_path: Path, png_path: Path, *, dpi: int = 160) -> Path:
    png_path.parent.mkdir(parents=True, exist_ok=True)
    doc = fitz.open(pdf_path)
    page = doc[0]
    pix = page.get_pixmap(matrix=fitz.Matrix(dpi / 72.0, dpi / 72.0), alpha=False)
    pix.save(png_path)
    doc.close()
    return png_path


def generate_print_kit(out_dir: Path, *, date_label: str, desktop_copy: bool = False) -> dict[str, Any]:
    pdf_path = out_dir / f"origami_square_twist_{date_label}.pdf"
    png_path = out_dir / f"origami_square_twist_{date_label}.png"
    metadata = draw_print_kit_pdf(pdf_path)
    render_pdf_png(pdf_path, png_path)
    desktop_pdf: Path | None = None
    if desktop_copy:
        desktop_pdf = Path.home() / "Desktop" / f"origami_square_twist_{date_label}.pdf"
        desktop_pdf.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(pdf_path, desktop_pdf)
    metadata = build_metadata(pdf_path, png_path, desktop_pdf, out_dir)
    metadata_path = out_dir / "print_kit_metadata.json"
    metadata_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
    metadata["outputs"]["metadata_json"] = str(metadata_path)
    return metadata


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", default=time.strftime("%Y%m%d"))
    parser.add_argument("--timestamp", default=time.strftime("%Y%m%d-%H%M%S"))
    parser.add_argument("--out-dir", type=Path, default=None)
    parser.add_argument("--desktop-copy", action=argparse.BooleanOptionalAction, default=True)
    args = parser.parse_args(argv)

    out_dir = args.out_dir
    if out_dir is None:
        out_dir = PROJECT_ROOT / "attachments" / "silverberg_square_twist_print_kit" / f"{args.timestamp}_print_kit"
    metadata = generate_print_kit(out_dir, date_label=args.date, desktop_copy=bool(args.desktop_copy))
    print(json.dumps(metadata, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
