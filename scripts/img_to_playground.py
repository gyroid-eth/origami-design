#!/usr/bin/env python3
"""Convert a scanned/color-coded crease-pattern image to playground_v1 JSON.

Crane-style color convention: red=M, blue=V, green=boundary. Black is also
accepted as boundary for printed crease patterns. The v1 importer deliberately
targets top-down scans and photographs of straight-line patterns; it does not
perform perspective correction or illumination normalization.

Pipeline: HSV color masks -> OpenCV-only morphological skeleton -> straight
segment vectorization -> color-coded SVG -> the validated svg_to_playground
pipeline (snapping, crossing split, face extraction, BarHinge construction).
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import cv2
import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.svg_to_playground import svg_to_playground  # noqa: E402

_CHANNELS = (
    ("red", "M", "#ff0000"),
    ("blue", "V", "#0000ff"),
    ("green", "B", "#00ff00"),
    ("black", "B", "#000000"),
)


def _color_masks(image: np.ndarray) -> dict[str, np.ndarray]:
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    h, s, v = cv2.split(hsv)
    saturated = (s >= 75) & (v >= 55)
    masks = {
        "red": (((h <= 12) | (h >= 168)) & saturated),
        "blue": ((h >= 90) & (h <= 140) & saturated),
        "green": ((h >= 35) & (h <= 89) & saturated),
        # Keep the threshold conservative so grey shadows are not promoted to edges.
        "black": (v <= 70),
    }
    kernel = np.ones((3, 3), np.uint8)
    return {
        key: cv2.morphologyEx((value.astype(np.uint8) * 255), cv2.MORPH_CLOSE, kernel)
        for key, value in masks.items()
    }


def _skeletonize(mask: np.ndarray) -> np.ndarray:
    """Morphological skeletonization using core OpenCV (no ximgproc/skimage)."""
    work = mask.copy()
    skeleton = np.zeros_like(work)
    element = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
    while cv2.countNonZero(work):
        opened = cv2.morphologyEx(work, cv2.MORPH_OPEN, element)
        skeleton = cv2.bitwise_or(skeleton, cv2.subtract(work, opened))
        work = cv2.erode(work, element)
    return skeleton


def _angle_distance(a: float, b: float) -> float:
    d = abs(a - b) % math.pi
    return min(d, math.pi - d)


def _line_fit(points: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    arr = np.asarray(points, dtype=np.float32).reshape(-1, 1, 2)
    vx, vy, x0, y0 = (float(x) for x in cv2.fitLine(arr, cv2.DIST_L2, 0, 0.01, 0.01).reshape(-1))
    if vx < 0 or (abs(vx) < 1.0e-9 and vy < 0):
        vx, vy = -vx, -vy
    ts = [(x - x0) * vx + (y - y0) * vy for x, y in points]
    lo, hi = min(ts), max(ts)
    return x0 + lo * vx, y0 + lo * vy, x0 + hi * vx, y0 + hi * vy


def _merge_collinear(
    lines: list[tuple[float, float, float, float]], *, distance_tol: float, gap_tol: float
) -> list[tuple[float, float, float, float]]:
    """Collapse Hough duplicates/fragments while preserving separate parallel edges."""
    groups: list[list[tuple[float, float]]] = []
    angle_tol = math.radians(8.0)
    for x1, y1, x2, y2 in sorted(
        lines, key=lambda row: -math.hypot(row[2] - row[0], row[3] - row[1])
    ):
        candidate = [(x1, y1), (x2, y2)]
        cdx, cdy = x2 - x1, y2 - y1
        cangle = math.atan2(cdy, cdx) % math.pi
        joined = False
        for points in groups:
            gx1, gy1, gx2, gy2 = _line_fit(points)
            gdx, gdy = gx2 - gx1, gy2 - gy1
            glen = math.hypot(gdx, gdy)
            if glen <= 1.0e-9 or _angle_distance(cangle, math.atan2(gdy, gdx) % math.pi) > angle_tol:
                continue
            ux, uy = gdx / glen, gdy / glen
            nx, ny = -uy, ux
            if max(abs((x - gx1) * nx + (y - gy1) * ny) for x, y in candidate) > distance_tol:
                continue
            base = [((x - gx1) * ux + (y - gy1) * uy) for x, y in points]
            incoming = [((x - gx1) * ux + (y - gy1) * uy) for x, y in candidate]
            if max(min(base) - max(incoming), min(incoming) - max(base), 0.0) > gap_tol:
                continue
            points.extend(candidate)
            joined = True
            break
        if not joined:
            groups.append(candidate)
    merged = [_line_fit(points) for points in groups]
    # A bridge fragment can connect two groups only after it has extended the first one.
    # Re-coalesce until stable so ordering of Hough candidates cannot leave a false break.
    if len(merged) < len(lines):
        return _merge_collinear(merged, distance_tol=distance_tol, gap_tol=gap_tol)
    return merged


def _intersection(a: tuple[float, float, float, float], b: tuple[float, float, float, float]):
    x1, y1, x2, y2 = a
    x3, y3, x4, y4 = b
    den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
    if abs(den) < 1.0e-8:
        return None
    px = ((x1 * y2 - y1 * x2) * (x3 - x4) - (x1 - x2) * (x3 * y4 - y3 * x4)) / den
    py = ((x1 * y2 - y1 * x2) * (y3 - y4) - (y1 - y2) * (x3 * y4 - y3 * x4)) / den
    return px, py


def _extend_endpoints_to_lines(
    lines: list[tuple[float, float, float, float]],
    targets: list[tuple[float, float, float, float]],
    *,
    max_extension: float,
    target_slack: float,
) -> list[tuple[float, float, float, float]]:
    """Extend truncated skeleton/Hough endpoints to nearby line intersections."""
    result = []
    for line in lines:
        endpoints = [[line[0], line[1]], [line[2], line[3]]]
        for endpoint in endpoints:
            best = None
            for target in targets:
                if target is line:
                    continue
                hit = _intersection(line, target)
                if hit is None:
                    continue
                distance = math.dist(endpoint, hit)
                if distance > max_extension:
                    continue
                tx1, ty1, tx2, ty2 = target
                tlen = math.hypot(tx2 - tx1, ty2 - ty1)
                if tlen <= 1.0e-9:
                    continue
                projection = ((hit[0] - tx1) * (tx2 - tx1) + (hit[1] - ty1) * (ty2 - ty1)) / (tlen * tlen)
                if projection < -target_slack / tlen or projection > 1.0 + target_slack / tlen:
                    continue
                if best is None or distance < best[0]:
                    best = (distance, hit)
            if best is not None:
                endpoint[:] = best[1]
        result.append((endpoints[0][0], endpoints[0][1], endpoints[1][0], endpoints[1][1]))
    return result


def _component_pca_fallback(skeleton: np.ndarray, min_length: float) -> list[tuple[float, float, float, float]]:
    """Recover a straight component only when Hough found nothing at all."""
    count, labels, stats, _ = cv2.connectedComponentsWithStats(skeleton, 8)
    lines: list[tuple[float, float, float, float]] = []
    for label in range(1, count):
        if stats[label, cv2.CC_STAT_AREA] < min_length:
            continue
        ys, xs = np.nonzero(labels == label)
        points = list(zip(xs.astype(float), ys.astype(float)))
        line = _line_fit(points)
        if math.hypot(line[2] - line[0], line[3] - line[1]) >= min_length:
            lines.append(line)
    return lines


def _vectorize(mask: np.ndarray) -> tuple[list[tuple[float, float, float, float]], int, int]:
    skeleton = _skeletonize(mask)
    height, width = skeleton.shape
    diag = math.hypot(width, height)
    min_length = max(8.0, diag * 0.045)
    raw = cv2.HoughLinesP(
        skeleton,
        rho=1,
        theta=np.pi / 360.0,
        threshold=max(6, round(min_length * 0.45)),
        minLineLength=round(min_length),
        maxLineGap=max(3, round(diag * 0.012)),
    )
    # OpenCV 4 returns (N,1,4), while OpenCV 5 may return (N,4).
    lines = [] if raw is None else [tuple(float(v) for v in row) for row in np.asarray(raw).reshape(-1, 4)]
    fallback = 0
    if not lines and cv2.countNonZero(skeleton):
        lines = _component_pca_fallback(skeleton, min_length)
        fallback = len(lines)
    merged = _merge_collinear(
        lines,
        distance_tol=max(3.0, diag * 0.012),
        # Colored lines are commonly occluded at crossings/corners by the last ink layer.
        gap_tol=max(6.0, diag * 0.09),
    )
    merged = [
        row for row in merged
        if math.hypot(row[2] - row[0], row[3] - row[1]) >= min_length
    ]
    return merged, fallback, int(cv2.countNonZero(skeleton))


def _boundary_warning(
    segments: list[tuple[float, float, float, float]], vert_tol: float
) -> str | None:
    if not segments:
        return "no green/black boundary segments detected"
    points: list[tuple[float, float]] = []
    degrees: list[int] = []

    def vertex(x: float, y: float) -> int:
        for i, (px, py) in enumerate(points):
            if math.hypot(px - x, py - y) <= vert_tol:
                return i
        points.append((x, y))
        degrees.append(0)
        return len(points) - 1

    for x1, y1, x2, y2 in segments:
        a, b = vertex(x1, y1), vertex(x2, y2)
        if a != b:
            degrees[a] += 1
            degrees[b] += 1
    bad = sum(degree != 2 for degree in degrees)
    if bad:
        return f"boundary is not closed after endpoint snap ({bad} endpoint/branch vertices have degree != 2)"
    return None


def img_to_svg(image: np.ndarray, *, vert_tol: float = 3.0) -> tuple[str, dict[str, Any]]:
    if image is None or image.size == 0 or image.ndim != 3:
        raise ValueError("could not decode a color PNG/JPEG image")
    height, width = image.shape[:2]
    masks = _color_masks(image)
    channel_segments: dict[str, list[tuple[float, float, float, float]]] = {}
    by_color: dict[str, int] = {}
    skeleton_pixels: dict[str, int] = {}
    fallback_segments = 0
    for color, _assign, _stroke in _CHANNELS:
        segments, fallback, pixels = _vectorize(masks[color])
        channel_segments[color] = segments
        by_color[color] = len(segments)
        skeleton_pixels[color] = pixels
        fallback_segments += fallback

    diag = math.hypot(width, height)
    boundary_segments = channel_segments["green"] + channel_segments["black"]
    # Thick/AA strokes can erase tens of centerline pixels at an overdrawn corner. Recover the
    # intended straight-line junction before SVG snapping rather than asking vert_tol to absorb it.
    closed_boundary = _extend_endpoints_to_lines(
        boundary_segments,
        boundary_segments,
        max_extension=max(8.0, diag * 0.13),
        target_slack=max(8.0, diag * 0.13),
    )
    green_n = len(channel_segments["green"])
    channel_segments["green"] = closed_boundary[:green_n]
    channel_segments["black"] = closed_boundary[green_n:]
    for color in ("red", "blue"):
        channel_segments[color] = _extend_endpoints_to_lines(
            channel_segments[color],
            closed_boundary,
            max_extension=max(6.0, diag * 0.06),
            target_slack=max(6.0, diag * 0.06),
        )

    by_assign = {
        "M": by_color["red"],
        "V": by_color["blue"],
        "B": by_color["green"] + by_color["black"],
    }
    warnings: list[str] = []
    if by_assign["M"] == 0:
        warnings.append("no red/M segments detected")
    if by_assign["V"] == 0:
        warnings.append("no blue/V segments detected")
    boundary_segments = channel_segments["green"] + channel_segments["black"]
    boundary_warning = _boundary_warning(boundary_segments, vert_tol)
    if boundary_warning:
        warnings.append(boundary_warning)
    if (by_assign["M"] == 0) != (by_assign["V"] == 0):
        warnings.append(
            "creases are single-colored (all M or all V) — the image likely carries no real "
            "mountain/valley information. Fix per-edge M/V in the playground UI before "
            "trusting fold results."
        )
    if sum(by_assign.values()) == 0:
        raise ValueError("no red, blue, green, or black line segments detected in image")

    all_points = [
        (x, y)
        for segments in channel_segments.values()
        for x1, y1, x2, y2 in segments
        for x, y in ((x1, y1), (x2, y2))
    ]
    min_x = min(point[0] for point in all_points)
    min_y = min(point[1] for point in all_points)
    span_x = max(point[0] for point in all_points) - min_x
    span_y = max(point[1] for point in all_points) - min_y
    rows = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{span_x:.4f}" height="{span_y:.4f}" '
        f'viewBox="0 0 {span_x:.4f} {span_y:.4f}">'
    ]
    for color, _assign, stroke in _CHANNELS:
        for x1, y1, x2, y2 in channel_segments[color]:
            rows.append(
                f'<line x1="{x1 - min_x:.4f}" y1="{y1 - min_y:.4f}" '
                f'x2="{x2 - min_x:.4f}" y2="{y2 - min_y:.4f}" '
                f'stroke="{stroke}" stroke-width="1"/>'
            )
    rows.append("</svg>")
    stats: dict[str, Any] = {
        "image_size": [width, height],
        "vector_bbox_px": [min_x, min_y, span_x, span_y],
        "segments_by_color": by_color,
        "by_assign": by_assign,
        "fallback_segments": fallback_segments,
        "skeleton_pixels_by_color": skeleton_pixels,
        "warnings": warnings,
    }
    return "\n".join(rows), stats


def img_to_playground(
    image: np.ndarray,
    *,
    name: str = "imported_img",
    vert_tol: float = 3.0,
    source_path: str | None = None,
    axial_stiffness: float = 100.0,
    crease_stiffness: float = 0.7,
    facet_stiffness: float = 0.3,
) -> tuple[dict[str, Any], dict[str, Any]]:
    svg_text, stats = img_to_svg(image, vert_tol=vert_tol)
    payload = svg_to_playground(
        svg_text,
        name=name,
        vert_tol=vert_tol,
        source_path=source_path,
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
    )
    payload.setdefault("meta", {})["img_import"] = stats
    payload.setdefault("provenance", {})["source_format"] = "IMG"
    # A raster has no physical length without trusted DPI metadata. Keep this honest so the
    # print exporter applies its dimensionless scaling instead of treating pixels as millimetres.
    payload.setdefault("units", {})["length"] = "pixel"
    return payload, stats


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--name", default=None)
    ap.add_argument("--vert-tol", type=float, default=3.0)
    ap.add_argument("--axial", dest="axial_stiffness", type=float, default=100.0)
    ap.add_argument("--crease", dest="crease_stiffness", type=float, default=0.7)
    ap.add_argument("--facet", dest="facet_stiffness", type=float, default=0.3)
    args = ap.parse_args(argv)

    in_path = Path(args.input)
    image = cv2.imread(str(in_path), cv2.IMREAD_COLOR)
    payload, stats = img_to_playground(
        image,
        name=args.name or in_path.stem,
        vert_tol=args.vert_tol,
        source_path=str(in_path),
        axial_stiffness=args.axial_stiffness,
        crease_stiffness=args.crease_stiffness,
        facet_stiffness=args.facet_stiffness,
    )
    out_path = Path(args.output)
    out_path.write_text(json.dumps(payload, indent=2) + "\n")
    model = payload.get("model", {})
    print(
        f"wrote {out_path}  (nodes {model.get('node_count')}, "
        f"bars {len(model.get('bars', []))}, tris {len(model.get('triangles', []))}, "
        f"segments {stats['segments_by_color']}, fallback {stats['fallback_segments']})"
    )
    for warning in stats["warnings"]:
        print(f"WARNING: {warning}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
