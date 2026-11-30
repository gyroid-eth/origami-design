#!/usr/bin/env python3
"""Flat-fold footprint metrics for Phase 3 storage screening.

The implementation folds a 2D facet graph by reflecting each adjacent facet
across its shared crease.  This is a first-order flat-fold projection: it
measures footprint area, bounding box, and overlap layer count, while leaving
strict layer ordering and collision resolution to later phases.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from origami_design.operators import make_miura_sheet  # noqa: E402
from scripts.run_silverberg_reduced_phi_epsilon import LoopCell  # noqa: E402

try:  # pragma: no cover - fallback is kept for portability outside this env.
    from shapely.geometry import Point, Polygon
    from shapely.ops import unary_union

    HAS_SHAPELY = True
except Exception:  # pragma: no cover
    Point = Polygon = None
    unary_union = None
    HAS_SHAPELY = False

EPS = 1.0e-12


@dataclass(frozen=True)
class FoldPattern:
    name: str
    vertices: np.ndarray
    facets: list[list[int]]
    facet_names: list[str]
    units: str
    metadata: dict[str, Any]


@dataclass(frozen=True)
class FlatFoldPlacement:
    pattern: FoldPattern
    polygons: list[np.ndarray]
    transforms: dict[int, tuple[np.ndarray, np.ndarray]]
    max_cycle_error: float
    unplaced_facets: list[int]


def polygon_area(poly: np.ndarray) -> float:
    p = np.asarray(poly, dtype=float)
    if len(p) < 3:
        return 0.0
    return float(0.5 * abs(np.dot(p[:, 0], np.roll(p[:, 1], -1)) - np.dot(p[:, 1], np.roll(p[:, 0], -1))))


def convex_hull(points: np.ndarray) -> np.ndarray:
    pts = sorted(set(map(tuple, np.round(np.asarray(points, dtype=float), 12))))
    if len(pts) <= 1:
        return np.asarray(pts, dtype=float)

    def cross(o: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[tuple[float, float]] = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= EPS:
            lower.pop()
        lower.append(p)
    upper: list[tuple[float, float]] = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= EPS:
            upper.pop()
        upper.append(p)
    return np.asarray(lower[:-1] + upper[:-1], dtype=float)


def reflection_transform(p0: np.ndarray, p1: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    axis = np.asarray(p1, dtype=float) - np.asarray(p0, dtype=float)
    length = float(np.linalg.norm(axis))
    if length <= EPS:
        raise ValueError("cannot reflect across a degenerate crease")
    u = axis / length
    matrix = 2.0 * np.outer(u, u) - np.eye(2)
    offset = np.asarray(p0, dtype=float) - matrix @ np.asarray(p0, dtype=float)
    return matrix, offset


def facet_adjacency(facets: Sequence[Sequence[int]]) -> dict[int, list[tuple[int, tuple[int, int]]]]:
    edge_to_facets: dict[tuple[int, int], list[int]] = {}
    for facet_index, facet in enumerate(facets):
        for a, b in zip(facet, list(facet[1:]) + [facet[0]]):
            edge_to_facets.setdefault(tuple(sorted((int(a), int(b)))), []).append(facet_index)
    adjacency: dict[int, list[tuple[int, tuple[int, int]]]] = {i: [] for i in range(len(facets))}
    for edge, owners in edge_to_facets.items():
        if len(owners) != 2:
            continue
        a, b = owners
        adjacency[a].append((b, edge))
        adjacency[b].append((a, edge))
    return adjacency


def flat_fold_place(pattern: FoldPattern, *, seed_facet: int = 0) -> FlatFoldPlacement:
    vertices = np.asarray(pattern.vertices, dtype=float)
    adjacency = facet_adjacency(pattern.facets)
    transforms: dict[int, tuple[np.ndarray, np.ndarray]] = {int(seed_facet): (np.eye(2), np.zeros(2))}
    queue = [int(seed_facet)]
    max_cycle_error = 0.0

    while queue:
        current = queue.pop(0)
        current_matrix, current_offset = transforms[current]
        for neighbor, edge in adjacency[current]:
            p0 = current_matrix @ vertices[edge[0]] + current_offset
            p1 = current_matrix @ vertices[edge[1]] + current_offset
            reflected_matrix, reflected_offset = reflection_transform(p0, p1)
            next_matrix = reflected_matrix @ current_matrix
            next_offset = reflected_matrix @ current_offset + reflected_offset
            if neighbor not in transforms:
                transforms[neighbor] = (next_matrix, next_offset)
                queue.append(neighbor)
                continue
            old_matrix, old_offset = transforms[neighbor]
            facet_vertices = np.asarray(pattern.facets[neighbor], dtype=int)
            old_points = vertices[facet_vertices] @ old_matrix.T + old_offset
            new_points = vertices[facet_vertices] @ next_matrix.T + next_offset
            max_cycle_error = max(max_cycle_error, float(np.sqrt(np.mean((old_points - new_points) ** 2))))

    polygons = []
    for facet_index, facet in enumerate(pattern.facets):
        if facet_index not in transforms:
            continue
        matrix, offset = transforms[facet_index]
        polygons.append(vertices[np.asarray(facet, dtype=int)] @ matrix.T + offset)
    unplaced = [idx for idx in range(len(pattern.facets)) if idx not in transforms]
    return FlatFoldPlacement(pattern, polygons, transforms, max_cycle_error, unplaced)


def _point_in_poly(point: np.ndarray, poly: np.ndarray) -> bool:
    x, y = float(point[0]), float(point[1])
    inside = False
    for p0, p1 in zip(poly, np.roll(poly, -1, axis=0)):
        x0, y0 = p0
        x1, y1 = p1
        if abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) <= 1.0e-10:
            if min(x0, x1) - 1.0e-10 <= x <= max(x0, x1) + 1.0e-10 and min(y0, y1) - 1.0e-10 <= y <= max(y0, y1) + 1.0e-10:
                return True
        if (y0 > y) != (y1 > y):
            x_cross = (x1 - x0) * (y - y0) / (y1 - y0 + 1.0e-300) + x0
            if x < x_cross:
                inside = not inside
    return inside


def _analysis_points_shapely(polygons: list[np.ndarray]) -> tuple[Any, list[Any]]:
    shapely_polys = [Polygon(poly).buffer(0) for poly in polygons]
    valid = [poly for poly in shapely_polys if not poly.is_empty and poly.area > EPS]
    union = unary_union(valid)
    points = [poly.representative_point() for poly in valid]
    for i, poly_i in enumerate(valid):
        for poly_j in valid[i + 1 :]:
            inter = poly_i.intersection(poly_j)
            if not inter.is_empty and float(inter.area) > 1.0e-10:
                points.append(inter.representative_point())
    return union, points


def _layer_count_at(point: Any, shapely_polys: list[Any] | None, polygons: list[np.ndarray]) -> int:
    if shapely_polys is not None:
        return int(sum(poly.covers(point) for poly in shapely_polys))
    pt = np.asarray(point, dtype=float)
    return int(sum(_point_in_poly(pt, poly) for poly in polygons))


def layer_grid(polygons: list[np.ndarray], *, grid: int = 120) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    all_points = np.vstack(polygons)
    lo = all_points.min(axis=0)
    hi = all_points.max(axis=0)
    span = np.maximum(hi - lo, 1.0e-9)
    pad = 0.04 * span
    xs = np.linspace(lo[0] - pad[0], hi[0] + pad[0], grid)
    ys = np.linspace(lo[1] - pad[1], hi[1] + pad[1], grid)
    counts = np.zeros((grid, grid), dtype=int)
    shapely_polys = None
    if HAS_SHAPELY:
        shapely_polys = [Polygon(poly).buffer(0) for poly in polygons]
    for yi, y in enumerate(ys):
        for xi, x in enumerate(xs):
            point = Point(float(x), float(y)) if HAS_SHAPELY else np.array([x, y], dtype=float)
            counts[yi, xi] = _layer_count_at(point, shapely_polys, polygons)
    return xs, ys, counts


def analyze_placement(placement: FlatFoldPlacement, *, grid: int = 120) -> dict[str, Any]:
    polygons = placement.polygons
    if not polygons:
        raise ValueError("no placed polygons")
    sheet_area = float(sum(polygon_area(placement.pattern.vertices[np.asarray(facet, dtype=int)]) for facet in placement.pattern.facets))
    all_points = np.vstack(polygons)
    bbox_min = all_points.min(axis=0)
    bbox_max = all_points.max(axis=0)
    hull = convex_hull(all_points)
    hull_area = polygon_area(hull)

    area_method = "convex_hull_fallback"
    footprint_area = hull_area
    max_layers = 0
    if HAS_SHAPELY:
        union, representative_points = _analysis_points_shapely(polygons)
        footprint_area = float(union.area)
        area_method = "shapely_union"
        shapely_polys = [Polygon(poly).buffer(0) for poly in polygons]
        max_layers = max(_layer_count_at(point, shapely_polys, polygons) for point in representative_points)
    else:  # pragma: no cover
        candidates = [poly.mean(axis=0) for poly in polygons] + [point for poly in polygons for point in poly]
        max_layers = max(_layer_count_at(point, None, polygons) for point in candidates)

    xs, ys, layers = layer_grid(polygons, grid=grid)
    max_layers = max(int(max_layers), int(layers.max()))
    return {
        "schema": "flat_fold_footprint_case_v1",
        "pattern": placement.pattern.name,
        "units": placement.pattern.units,
        "metadata": placement.pattern.metadata,
        "metrics": {
            "sheet_area": sheet_area,
            "footprint_area": footprint_area,
            "footprint_area_over_sheet_area": footprint_area / max(sheet_area, EPS),
            "convex_hull_area": hull_area,
            "max_layers": int(max_layers),
            "bbox": {
                "min": [float(v) for v in bbox_min],
                "max": [float(v) for v in bbox_max],
                "width": float(bbox_max[0] - bbox_min[0]),
                "height": float(bbox_max[1] - bbox_min[1]),
            },
            "facet_count": len(placement.pattern.facets),
            "area_method": area_method,
        },
        "diagnostics": {
            "max_cycle_error": float(placement.max_cycle_error),
            "unplaced_facets": [int(v) for v in placement.unplaced_facets],
            "grid_max_layers": int(layers.max()),
        },
        "_runtime": {"polygons": polygons, "grid_x": xs, "grid_y": ys, "layer_grid": layers},
    }


def make_miura_pattern(*, rows: int = 3, cols: int = 3, a: float = 20.0, b: float = 30.0, angle_deg: float = 60.0) -> FoldPattern:
    design = make_miura_sheet(rows=rows, cols=cols, a=a, b=b, angle_deg=angle_deg)
    vertex_ids = [vertex.id for vertex in design.vertices]
    index = {vertex_id: idx for idx, vertex_id in enumerate(vertex_ids)}
    vertices = np.asarray([design.vertex(vertex_id).coord for vertex_id in vertex_ids], dtype=float)
    facets = [[index[vertex_id] for vertex_id in face.vertices] for face in design.faces]
    cell_area = a * b * math.sin(math.radians(angle_deg))
    return FoldPattern(
        name=f"miura_{rows}x{cols}",
        vertices=vertices,
        facets=facets,
        facet_names=[face.id for face in design.faces],
        units=design.units,
        metadata={
            "source": "origami_design.operators.make_miura_sheet",
            "rows": int(rows),
            "cols": int(cols),
            "a": float(a),
            "b": float(b),
            "angle_deg": float(angle_deg),
            "one_cell_area": float(cell_area),
            "theory_note": "Flat-folded Miura should occupy O(1 cell area) with O(rows*cols) overlapping panel layers.",
        },
    )


def make_loopcell_pattern(*, phi_deg: float = 45.0, L: float = 1.0) -> FoldPattern:
    cell = LoopCell(phi_deg, L=L)
    facets = [list(facet["quad"]) for facet in cell.topo.facets]
    return FoldPattern(
        name=f"loopcell_phi{phi_deg:g}",
        vertices=np.asarray(cell.P, dtype=float),
        facets=facets,
        facet_names=[str(facet["name"]) for facet in cell.topo.facets],
        units="L",
        metadata={
            "source": "scripts.run_silverberg_reduced_phi_epsilon.LoopCell",
            "phi_deg": float(phi_deg),
            "L": float(L),
            "theory_note": "Square-twist unit: central square plus four corner squares and four rhombi.",
        },
    )


def make_single_vertex_fan_pattern(sector_angles_deg: Sequence[float], *, radius: float = 1.0) -> FoldPattern:
    sectors = [float(v) for v in sector_angles_deg]
    angles = [0.0]
    for value in sectors:
        angles.append(angles[-1] + math.radians(value))
    vertices = [[0.0, 0.0]]
    for angle in angles:
        vertices.append([radius * math.cos(angle), radius * math.sin(angle)])
    facets = [[0, i + 1, i + 2] for i in range(len(sectors))]
    return FoldPattern(
        name="single_vertex_fan",
        vertices=np.asarray(vertices, dtype=float),
        facets=facets,
        facet_names=[f"sector_{idx}" for idx in range(len(sectors))],
        units="radius",
        metadata={
            "source": "sector-angle fan",
            "sector_angles_deg": sectors,
            "radius": float(radius),
            "theory_note": "Single-vertex fan footprint used as a reduced storage proxy for Waitukaitis/Faber adapters.",
        },
    )


def compact_metrics(case: dict[str, Any]) -> dict[str, Any]:
    metrics = case["metrics"]
    return {
        "pattern": case["pattern"],
        "footprint_area_over_sheet_area": float(metrics["footprint_area_over_sheet_area"]),
        "footprint_area": float(metrics["footprint_area"]),
        "sheet_area": float(metrics["sheet_area"]),
        "max_layers": int(metrics["max_layers"]),
        "bbox": metrics["bbox"],
        "facet_count": int(metrics["facet_count"]),
        "area_method": str(metrics["area_method"]),
    }


def analyze_pattern(pattern: FoldPattern, *, grid: int = 120) -> dict[str, Any]:
    return analyze_placement(flat_fold_place(pattern), grid=grid)


def miura_footprint_metrics(*, rows: int = 3, cols: int = 3, a: float = 20.0, b: float = 30.0, angle_deg: float = 60.0, grid: int = 120) -> dict[str, Any]:
    return compact_metrics(analyze_pattern(make_miura_pattern(rows=rows, cols=cols, a=a, b=b, angle_deg=angle_deg), grid=grid))


def loopcell_footprint_metrics(*, phi_deg: float = 45.0, L: float = 1.0, grid: int = 120) -> dict[str, Any]:
    return compact_metrics(analyze_pattern(make_loopcell_pattern(phi_deg=phi_deg, L=L), grid=grid))


def single_vertex_footprint_metrics(sector_angles_deg: Sequence[float], *, grid: int = 80) -> dict[str, Any]:
    return compact_metrics(analyze_pattern(make_single_vertex_fan_pattern(sector_angles_deg), grid=grid))


def _strip_runtime(case: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in case.items() if key != "_runtime"}


def plot_footprint_case(case: dict[str, Any], out_path: Path) -> Path:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.collections import PatchCollection
    from matplotlib.patches import Polygon as MplPolygon

    polygons = case["_runtime"]["polygons"]
    xs = case["_runtime"]["grid_x"]
    ys = case["_runtime"]["grid_y"]
    layers = case["_runtime"]["layer_grid"]
    fig, axes = plt.subplots(1, 2, figsize=(10.5, 4.8))

    patches = [MplPolygon(poly, closed=True) for poly in polygons]
    collection = PatchCollection(patches, cmap="tab20", alpha=0.36, edgecolor="#1f2937", linewidth=1.0)
    collection.set_array(np.arange(len(patches)))
    axes[0].add_collection(collection)
    axes[0].autoscale_view()
    axes[0].set_aspect("equal", adjustable="box")
    axes[0].set_title(f"{case['pattern']} flat-fold facets")
    axes[0].set_xlabel(case["units"])
    axes[0].set_ylabel(case["units"])

    image = axes[1].imshow(
        layers,
        origin="lower",
        extent=(float(xs[0]), float(xs[-1]), float(ys[0]), float(ys[-1])),
        cmap="magma",
        interpolation="nearest",
        aspect="equal",
    )
    for poly in polygons:
        closed = np.vstack([poly, poly[0]])
        axes[1].plot(closed[:, 0], closed[:, 1], color="white", linewidth=0.45, alpha=0.65)
    axes[1].set_title(f"layer heatmap, max={case['metrics']['max_layers']}")
    axes[1].set_xlabel(case["units"])
    axes[1].set_ylabel(case["units"])
    fig.colorbar(image, ax=axes[1], fraction=0.046, pad=0.04, label="covering facets")
    fig.suptitle(
        f"area/sheet={case['metrics']['footprint_area_over_sheet_area']:.3g}, "
        f"bbox={case['metrics']['bbox']['width']:.3g} x {case['metrics']['bbox']['height']:.3g}"
    )
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=150)
    plt.close(fig)
    return out_path


def _case_for_pattern(args: argparse.Namespace, pattern_name: str) -> tuple[str, FoldPattern]:
    if pattern_name == "miura":
        return "miura_3x3", make_miura_pattern(rows=args.rows, cols=args.cols, a=args.a, b=args.b, angle_deg=args.angle_deg)
    if pattern_name == "loopcell":
        return "loopcell_phi45", make_loopcell_pattern(phi_deg=args.phi_deg, L=args.L)
    if pattern_name == "single-vertex":
        return "single_vertex", make_single_vertex_fan_pattern([float(v) for v in args.sector_angles])
    raise ValueError(pattern_name)


def run_footprint(args: argparse.Namespace) -> dict[str, Any]:
    out_dir = args.out_dir or (PROJECT_ROOT / "runs" / f"{args.timestamp}_footprint")
    out_dir.mkdir(parents=True, exist_ok=True)
    pattern_names = ["miura", "loopcell"] if args.pattern == "all" else [args.pattern]
    cases = []
    outputs: dict[str, str] = {"summary_json": str(out_dir / "summary.json")}
    for pattern_name in pattern_names:
        label, pattern = _case_for_pattern(args, pattern_name)
        case = analyze_pattern(pattern, grid=args.grid)
        png_path = plot_footprint_case(case, out_dir / f"{label}_flat_fold_footprint.png")
        outputs[f"{label}_png"] = str(png_path)
        cases.append(_strip_runtime(case))

    summary = {
        "schema": "flat_fold_footprint_run_v1",
        "patterns": pattern_names,
        "cases": cases,
        "outputs": outputs,
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pattern", choices=["all", "miura", "loopcell", "single-vertex"], default="all")
    parser.add_argument("--rows", type=int, default=3)
    parser.add_argument("--cols", type=int, default=3)
    parser.add_argument("--a", type=float, default=20.0)
    parser.add_argument("--b", type=float, default=30.0)
    parser.add_argument("--angle-deg", type=float, default=60.0)
    parser.add_argument("--phi-deg", type=float, default=45.0)
    parser.add_argument("--L", type=float, default=1.0)
    parser.add_argument("--sector-angles", type=float, nargs="+", default=[60.0, 120.0, 60.0, 120.0])
    parser.add_argument("--grid", type=int, default=120)
    parser.add_argument("--timestamp", default=time.strftime("%Y%m%d-%H%M%S"))
    parser.add_argument("--out-dir", type=Path, default=None)
    args = parser.parse_args(argv)

    summary = run_footprint(args)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
