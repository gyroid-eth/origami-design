#!/usr/bin/env python3
"""Generate larger baseline Miura patches for future PTD protocols.

This is pure infrastructure: it does not implement psi continuation or any
barrier measurement. The output is a triangulated baseline FOLD plus node-index
metadata for later boundary-condition selection.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter, defaultdict, deque
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from origami_design.diagnostics import run_diagnostics  # noqa: E402
from origami_design.export_fold import fold_dict, write_design_outputs, write_json  # noqa: E402
from origami_design.operators import assign_mv, make_miura_sheet, triangulate_faces  # noqa: E402
from origami_design.render_2d import render_crease_diagnostic_svg, render_cut_map_svg  # noqa: E402


def vertex_index_map(design) -> dict[str, int]:
    return {vertex.id: index for index, vertex in enumerate(design.vertices)}


def choose_central_vertex(design, target_vertex: str | None = None) -> str:
    params = design.source["base_pattern"]["params"]
    rows = int(params["rows"])
    cols = int(params["cols"])
    if target_vertex is not None:
        design.vertex(target_vertex)
        return target_vertex
    center = (rows / 2.0, cols / 2.0)
    candidates = []
    for vertex in design.vertices:
        row = int(vertex.meta.get("row", -1))
        col = int(vertex.meta.get("col", -1))
        if row <= 0 or row >= rows or col <= 0 or col >= cols:
            continue
        score = (row - center[0]) ** 2 + (col - center[1]) ** 2
        candidates.append((score, abs(row - center[0]) + abs(col - center[1]), row, col, vertex.id))
    if not candidates:
        raise ValueError("no internal central target candidates")
    candidates.sort()
    return candidates[0][-1]


def adjacency(design, *, manufacturing_only: bool) -> dict[str, set[str]]:
    graph: dict[str, set[str]] = {vertex.id: set() for vertex in design.vertices}
    for edge in design.edges:
        if manufacturing_only and not edge.is_manufacturing_crease:
            continue
        a, b = edge.vertices
        graph[a].add(b)
        graph[b].add(a)
    return graph


def ordered_ring(graph: dict[str, set[str]], source: str, distance: int) -> set[str]:
    seen = {source}
    queue: deque[tuple[str, int]] = deque([(source, 0)])
    out: set[str] = set()
    while queue:
        node, dist = queue.popleft()
        if dist == distance:
            out.add(node)
            continue
        for nxt in sorted(graph[node]):
            if nxt in seen:
                continue
            seen.add(nxt)
            queue.append((nxt, dist + 1))
    out.discard(source)
    return out


def perimeter_vertices(design) -> set[str]:
    params = design.source["base_pattern"]["params"]
    rows = int(params["rows"])
    cols = int(params["cols"])
    return {
        vertex.id
        for vertex in design.vertices
        if int(vertex.meta.get("row", -1)) in {0, rows} or int(vertex.meta.get("col", -1)) in {0, cols}
    }


def corner_vertices(design) -> set[str]:
    params = design.source["base_pattern"]["params"]
    rows = int(params["rows"])
    cols = int(params["cols"])
    return {
        vertex.id
        for vertex in design.vertices
        if (int(vertex.meta.get("row", -1)), int(vertex.meta.get("col", -1)))
        in {(0, 0), (0, cols), (rows, 0), (rows, cols)}
    }


def index_rows(design, vertex_ids: set[str]) -> list[dict[str, Any]]:
    index = vertex_index_map(design)
    vertices = {vertex.id: vertex for vertex in design.vertices}
    rows = []
    for vertex_id in sorted(vertex_ids, key=lambda item: index[item]):
        vertex = vertices[vertex_id]
        rows.append(
            {
                "id": vertex_id,
                "index": index[vertex_id],
                "row": vertex.meta.get("row"),
                "col": vertex.meta.get("col"),
                "coord": [vertex.coord[0], vertex.coord[1]],
            }
        )
    return rows


def incident_real_creases(design, vertex_id: str) -> list[dict[str, Any]]:
    index = vertex_index_map(design)
    edge_index = {edge.id: idx for idx, edge in enumerate(design.edges)}
    rows = []
    for edge in design.incident_edges(vertex_id):
        if edge.assignment not in {"M", "V"}:
            continue
        other = edge.vertices[1] if edge.vertices[0] == vertex_id else edge.vertices[0]
        rows.append(
            {
                "edge_id": edge.id,
                "edge_index": edge_index[edge.id],
                "edge_vertices": [index[edge.vertices[0]], index[edge.vertices[1]]],
                "vertex_ids": list(edge.vertices),
                "neighbor_id": other,
                "neighbor_index": index[other],
                "assignment": edge.assignment,
                "target_fold_angle_deg": edge.target_fold_angle_deg,
            }
        )
    rows.sort(key=lambda item: item["edge_index"])
    return rows


def bc_set_diagnostics(metadata: dict[str, Any]) -> dict[str, Any]:
    sets = {
        name: {row["id"] for row in rows}
        for name, rows in metadata["sets"].items()
    }
    indices = {
        row["id"]: row["index"]
        for rows in metadata["sets"].values()
        for row in rows
    }

    def indexed(vertex_ids: set[str]) -> list[int]:
        return sorted(indices[vertex_id] for vertex_id in vertex_ids)

    real_two_ring_free = (
        {metadata["target_vertex"]["id"]}
        | sets["real_one_ring"]
        | sets["real_outer_ring"]
    )
    overlaps = {
        "real_one_ring__perimeter": indexed(sets["real_one_ring"] & sets["perimeter"]),
        "real_outer_ring__perimeter": indexed(sets["real_outer_ring"] & sets["perimeter"]),
        "real_one_ring__real_outer_ring": indexed(sets["real_one_ring"] & sets["real_outer_ring"]),
        "graph_one_ring__perimeter": indexed(sets["graph_one_ring_including_panel_hinges"] & sets["perimeter"]),
        "graph_outer_ring__perimeter": indexed(sets["graph_outer_ring_including_panel_hinges"] & sets["perimeter"]),
        "real_two_ring_free__perimeter": indexed(real_two_ring_free & sets["perimeter"]),
    }
    return {
        "schema": "miura_patch_bc_set_diagnostics_v1",
        "real_two_ring_free_indices": indexed(real_two_ring_free),
        "overlaps": overlaps,
        "clean_real_two_ring_free_vs_perimeter": not overlaps["real_two_ring_free__perimeter"],
        "note": (
            "If clean_real_two_ring_free_vs_perimeter is false, central two-ring free "
            "and perimeter-constrained BCs conflict for that patch size."
        ),
    }


def build_index_metadata(design, target_vertex: str) -> dict[str, Any]:
    real_graph = adjacency(design, manufacturing_only=True)
    full_graph = adjacency(design, manufacturing_only=False)
    real_one_ring = ordered_ring(real_graph, target_vertex, 1)
    graph_one_ring = ordered_ring(full_graph, target_vertex, 1)
    real_outer_ring = ordered_ring(real_graph, target_vertex, 2)
    graph_outer_ring = ordered_ring(full_graph, target_vertex, 2)
    perimeter = perimeter_vertices(design)
    corners = corner_vertices(design)
    internal = {vertex.id for vertex in design.vertices} - perimeter
    index = vertex_index_map(design)
    target = design.vertex(target_vertex)
    central_candidates = []
    params = design.source["base_pattern"]["params"]
    center = (float(params["rows"]) / 2.0, float(params["cols"]) / 2.0)
    for vertex in design.vertices:
        row = int(vertex.meta.get("row", -1))
        col = int(vertex.meta.get("col", -1))
        if vertex.id in internal:
            score = (row - center[0]) ** 2 + (col - center[1]) ** 2
            central_candidates.append({"id": vertex.id, "index": index[vertex.id], "row": row, "col": col, "score": score})
    central_candidates.sort(key=lambda item: (item["score"], item["row"], item["col"]))
    metadata = {
        "schema": "miura_patch_index_map_v1",
        "target_vertex": {
            "id": target_vertex,
            "index": index[target_vertex],
            "row": target.meta.get("row"),
            "col": target.meta.get("col"),
            "coord": [target.coord[0], target.coord[1]],
        },
        "central_candidates": central_candidates[:8],
        "incident_real_creases": incident_real_creases(design, target_vertex),
        "sets": {
            "real_one_ring": index_rows(design, real_one_ring),
            "graph_one_ring_including_panel_hinges": index_rows(design, graph_one_ring),
            "real_outer_ring": index_rows(design, real_outer_ring),
            "graph_outer_ring_including_panel_hinges": index_rows(design, graph_outer_ring),
            "perimeter": index_rows(design, perimeter),
            "corners": index_rows(design, corners),
            "interior": index_rows(design, internal),
        },
    }
    metadata["bc_set_diagnostics"] = bc_set_diagnostics(metadata)
    return metadata


def validate_fold(fold: dict[str, Any]) -> dict[str, Any]:
    vertices = fold["vertices_coords"]
    edges = fold["edges_vertices"]
    faces = fold["faces_vertices"]
    n_vertices = len(vertices)
    invalid_edges = [
        {"edge_index": idx, "vertices": edge}
        for idx, edge in enumerate(edges)
        if len(edge) != 2 or any(vertex < 0 or vertex >= n_vertices for vertex in edge) or edge[0] == edge[1]
    ]
    invalid_faces = [
        {"face_index": idx, "vertices": face}
        for idx, face in enumerate(faces)
        if len(face) < 3 or any(vertex < 0 or vertex >= n_vertices for vertex in face) or len(set(face)) != len(face)
    ]
    edge_keys = [tuple(sorted(edge)) for edge in edges]
    duplicate_edges = [
        {"edge_key": list(key), "count": count}
        for key, count in Counter(edge_keys).items()
        if count > 1
    ]
    edge_set = set(edge_keys)
    face_edge_usage: Counter[tuple[int, int]] = Counter()
    missing_face_edges = []
    for face_index, face in enumerate(faces):
        for a, b in zip(face, face[1:] + face[:1]):
            key = tuple(sorted((a, b)))
            if key not in edge_set:
                missing_face_edges.append({"face_index": face_index, "edge_vertices": list(key)})
            face_edge_usage[key] += 1
    unused_edges = [
        {"edge_index": idx, "vertices": edge}
        for idx, edge in enumerate(edges)
        if tuple(sorted(edge)) not in face_edge_usage
    ]
    overused_edges = [
        {"edge_vertices": list(key), "face_count": count}
        for key, count in face_edge_usage.items()
        if count > 2
    ]
    dangling_vertices = sorted(set(range(n_vertices)) - {vertex for edge in edges for vertex in edge})
    checks = {
        "invalid_edges": invalid_edges,
        "invalid_faces": invalid_faces,
        "duplicate_edges": duplicate_edges,
        "missing_face_edges": missing_face_edges,
        "unused_edges": unused_edges,
        "overused_edges": overused_edges,
        "dangling_vertices": dangling_vertices,
    }
    return {
        "status": "pass" if all(not value for value in checks.values()) else "fail",
        "counts": {"vertices": n_vertices, "edges": len(edges), "faces": len(faces)},
        "checks": checks,
    }


def draw_index_closeup(design, metadata: dict[str, Any], out_path: Path, *, size: int = 1200) -> None:
    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    target_id = metadata["target_vertex"]["id"]
    highlight_ids = {
        row["id"] for row in metadata["sets"]["real_one_ring"]
    } | {
        row["id"] for row in metadata["sets"]["real_outer_ring"]
    } | {target_id}
    xs = [coords[vertex_id][0] for vertex_id in highlight_ids]
    ys = [coords[vertex_id][1] for vertex_id in highlight_ids]
    cx = (min(xs) + max(xs)) / 2.0
    cy = (min(ys) + max(ys)) / 2.0
    radius = max(max(xs) - min(xs), max(ys) - min(ys), 60.0) * 0.8
    xmin, xmax = cx - radius, cx + radius
    ymin, ymax = cy - radius, cy + radius
    pad = 80
    image = Image.new("RGB", (size, size), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default()

    def sx(x: float) -> float:
        return pad + (x - xmin) / (xmax - xmin) * (size - 2 * pad)

    def sy(y: float) -> float:
        return size - pad - (y - ymin) / (ymax - ymin) * (size - 2 * pad)

    real_one_ring = {row["id"] for row in metadata["sets"]["real_one_ring"]}
    real_outer_ring = {row["id"] for row in metadata["sets"]["real_outer_ring"]}
    perimeter = {row["id"] for row in metadata["sets"]["perimeter"]}
    for edge in design.edges:
        a, b = edge.vertices
        x0, y0 = coords[a]
        x1, y1 = coords[b]
        if max(x0, x1) < xmin or min(x0, x1) > xmax or max(y0, y1) < ymin or min(y0, y1) > ymax:
            continue
        if edge.assignment == "M":
            color, width = "#d62728", 3
        elif edge.assignment == "V":
            color, width = "#1f77b4", 3
        elif edge.assignment == "B":
            color, width = "#111111", 3
        else:
            color, width = "#bbbbbb", 1
        draw.line((sx(x0), sy(y0), sx(x1), sy(y1)), fill=color, width=width)
    index = vertex_index_map(design)
    for vertex in design.vertices:
        x, y = vertex.coord
        if not (xmin <= x <= xmax and ymin <= y <= ymax):
            continue
        if vertex.id == target_id:
            fill, r = "#00a000", 8
        elif vertex.id in real_one_ring:
            fill, r = "#ffbf00", 6
        elif vertex.id in real_outer_ring:
            fill, r = "#7b3294", 5
        elif vertex.id in perimeter:
            fill, r = "#333333", 4
        else:
            fill, r = "#777777", 4
        px, py = sx(x), sy(y)
        draw.ellipse((px - r, py - r, px + r, py + r), fill=fill, outline="black")
        draw.text((px + 7, py - 7), str(index[vertex.id]), fill="black", font=font)
    draw.text((24, 24), f"{design.design_id}: target {target_id} idx {metadata['target_vertex']['index']}", fill="black", font=font)
    draw.text((24, 46), "green=target, yellow=real one-ring, purple=real outer-ring", fill="black", font=font)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    image.save(out_path)


def build_patch(*, rows: int, cols: int, target_vertex: str | None = None, design_id: str | None = None):
    design_id = design_id or f"miura_patch_{rows}x{cols}_baseline"
    base = make_miura_sheet(rows=rows, cols=cols, design_id=design_id)
    design = assign_mv(triangulate_faces(base.copy(design_id=design_id, title=f"Miura {rows}x{cols} baseline patch")))
    target = choose_central_vertex(design, target_vertex)
    design.semantics.setdefault("regions", []).append(
        {
            "id": "central_ptd_candidate_region",
            "role": "ptd_candidate_region",
            "vertices": [target],
            "note": "infrastructure only; no PTD continuation constraints applied",
        }
    )
    design.operators.append(
        {
            "op": "choose_central_patch_target",
            "params": {"target_vertex": target, "rows": rows, "cols": cols},
            "diagnostics_ref": "diagnostics.steps.patch_target",
        }
    )
    return design, target


def write_patch(rows: int, cols: int, out_dir: Path, target_vertex: str | None = None) -> dict[str, Any]:
    design, target = build_patch(rows=rows, cols=cols, target_vertex=target_vertex)
    write_design_outputs(design, out_dir)
    render_cut_map_svg(design, out_dir / "cut_map.svg")
    render_crease_diagnostic_svg(design, out_dir / "crease_diagnostic.svg")
    metadata = build_index_metadata(design, target)
    write_json(out_dir / "patch_metadata.json", metadata)
    fold = fold_dict(design)
    fold_validation = validate_fold(fold)
    diagnostics = run_diagnostics(design, run_id=out_dir.name)
    validation = {
        "schema": "miura_patch_validation_v1",
        "fold_validation": fold_validation,
        "diagnostics_status": diagnostics["status"],
        "topology_integrity": diagnostics["checks"]["topology_integrity"],
        "self_intersection": diagnostics["checks"]["self_intersection"],
        "mesh_quality": diagnostics["checks"]["mesh_quality"],
        "pass": (
            fold_validation["status"] == "pass"
            and diagnostics["checks"]["topology_integrity"]["status"] == "pass"
            and diagnostics["checks"]["self_intersection"]["status"] == "pass"
        ),
    }
    write_json(out_dir / "diagnostics.json", diagnostics)
    write_json(out_dir / "patch_validation.json", validation)
    draw_index_closeup(design, metadata, out_dir / "views" / "node_index_closeup.png")
    return {
        "out_dir": str(out_dir),
        "rows": rows,
        "cols": cols,
        "target_vertex": metadata["target_vertex"],
        "counts": fold_validation["counts"],
        "validation_pass": validation["pass"],
        "one_ring_indices": [row["index"] for row in metadata["sets"]["real_one_ring"]],
        "outer_ring_indices": [row["index"] for row in metadata["sets"]["real_outer_ring"]],
        "perimeter_count": len(metadata["sets"]["perimeter"]),
        "corner_indices": [row["index"] for row in metadata["sets"]["corners"]],
        "bc_set_diagnostics": metadata["bc_set_diagnostics"],
    }


def parse_size(text: str) -> tuple[int, int]:
    if "x" not in text:
        value = int(text)
        return value, value
    left, right = text.lower().split("x", 1)
    return int(left), int(right)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sizes", nargs="+", default=["4x4", "5x5"], help="Patch cell sizes, e.g. 4x4 5x5.")
    parser.add_argument("--out-root", type=Path, default=PROJECT_ROOT / "runs")
    parser.add_argument("--run-prefix", default="20260608-ptd_patch")
    parser.add_argument("--target-vertex", default=None)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    summaries = []
    for size in args.sizes:
        rows, cols = parse_size(size)
        out_dir = args.out_root / f"{args.run_prefix}_{rows}x{cols}_baseline"
        summaries.append(write_patch(rows, cols, out_dir, target_vertex=args.target_vertex))
    print(json.dumps({"generated": summaries}, indent=2))


if __name__ == "__main__":
    main()
