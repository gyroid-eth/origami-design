#!/usr/bin/env python3
"""Compile a typed OrigamiDesign (seams included) into the bar-and-hinge solver.

This is the Phase 3 wiring between the typed model (design authority) and
``scripts/bar_hinge_static.py`` (import-only, solver authority): it lowers
``topology.weld_pairs`` records — global ``seam`` chains and local
``wedge_join`` welds — to solver node index pairs, optionally re-embeds the 2D
development in a 3D folded state, and gates against silent seam collapse via
``max_preweld_gap``.

Running as a script executes the positive control: the typed mirror of the
hand-written cylindrical Miura seam demo (anchor
``runs/20260611-115207_bar_hinge_static``) is cylinderized with ``add_seam``,
compiled, and must reproduce the anchor's welded/open stiffness ratio.

Design memo: md/DESIGN_seam_operator.md
"""

from __future__ import annotations

import argparse
import json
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

from origami_design.export_fold import fold_dict
from origami_design.model import Design
from origami_design.render_2d import render_cut_map_svg
from origami_design.seam import (
    SeamError,
    add_seam,
    cylinder_seam_chains,
    euler_characteristic,
    make_corrugated_cylinder_sheet,
    weld_vertex_pairs,
)
from scripts.bar_hinge_static import BarHingeModel, make_cylindrical_miura_fold

EPS = 1.0e-12

# Anchor numbers from runs/20260611-115207_bar_hinge_static/summary.json
# (hand-written cylindrical Miura seam demo, rows=2 cols=6, axial 40 /
# crease 0.9 / facet 3.0, bottom fixed, unit z load on the top ring).
ANCHOR_WELDED_STIFFNESS = 58.5516473710095
ANCHOR_OPEN_STIFFNESS = 2.0081671164721567e-06
ANCHOR_STIFFNESS_RATIO = 29156760.35661314


@dataclass(frozen=True)
class CompiledModel:
    model: BarHingeModel
    fold: dict[str, Any]
    vertex_index: dict[str, int]
    weld_pairs: list[list[int]]


def weld_index_pairs(design: Design, vertex_index: dict[str, int]) -> list[list[int]]:
    """Lower all weld records (seam vertex_pairs + wedge_join endpoints) to index pairs."""
    pairs = []
    for a, b in weld_vertex_pairs(design):
        if a not in vertex_index or b not in vertex_index:
            raise SeamError(f"weld pair references unknown vertex: {(a, b)!r}")
        pairs.append([vertex_index[a], vertex_index[b]])
    return pairs


def _quad_diagonal_for_triangulation(design: Design, face_vertices: Sequence[str], diagonal: str) -> tuple[str, str]:
    if len(face_vertices) != 4:
        raise ValueError("triangulation can only be applied to quad faces")
    coords = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}
    candidates = [(face_vertices[0], face_vertices[2]), (face_vertices[1], face_vertices[3])]

    def slope_score(pair: tuple[str, str]) -> float:
        delta = coords[pair[1]] - coords[pair[0]]
        return float(delta[0] * delta[1])

    if diagonal == "ne":
        return max(candidates, key=slope_score)
    if diagonal == "nw":
        return min(candidates, key=slope_score)
    raise ValueError(f"unknown triangulation diagonal {diagonal!r}")


def _quad_split(face_vertices: Sequence[str], diagonal_vertices: tuple[str, str]) -> tuple[list[str], list[str]]:
    a_id, b_id = diagonal_vertices
    ia = face_vertices.index(a_id)
    ib = face_vertices.index(b_id)
    lo, hi = sorted((ia, ib))
    first = list(face_vertices[lo : hi + 1])
    second = list(face_vertices[hi:]) + list(face_vertices[: lo + 1])
    if len(first) != 3 or len(second) != 3:
        raise ValueError(f"diagonal {diagonal_vertices!r} is not a quad diagonal")
    return first, second


def _apply_explicit_face_triangulations(fold: dict[str, Any], design: Design, vertex_index: dict[str, int]) -> None:
    """Lower authoring face.meta['triangulation'] to explicit triangular faces and F edges."""

    edges_vertices = fold.setdefault("edges_vertices", [])
    edges_assignment = fold.setdefault("edges_assignment", [])
    edges_fold_angle = fold.setdefault("edges_foldAngle", [])
    edge_ids = fold.setdefault("x_origami_design_edge_ids", [f"fold_edge_{i}" for i in range(len(edges_vertices))])
    existing_edges = {tuple(sorted(map(int, edge))): idx for idx, edge in enumerate(edges_vertices)}

    faces_vertices: list[list[int]] = []
    face_ids: list[str] = []
    records: list[dict[str, Any]] = []
    for face in design.faces:
        diagonal = face.meta.get("triangulation")
        if diagonal is None:
            faces_vertices.append([vertex_index[v] for v in face.vertices])
            face_ids.append(face.id)
            continue
        if diagonal not in {"ne", "nw"}:
            raise ValueError(f"face {face.id} has invalid triangulation {diagonal!r}")
        if len(face.vertices) != 4:
            raise ValueError(f"face {face.id} has triangulation on a non-quad face")
        diagonal_vertices = _quad_diagonal_for_triangulation(design, face.vertices, str(diagonal))
        tri_a, tri_b = _quad_split(face.vertices, diagonal_vertices)
        faces_vertices.append([vertex_index[v] for v in tri_a])
        faces_vertices.append([vertex_index[v] for v in tri_b])
        face_ids.append(f"{face.id}_tri0")
        face_ids.append(f"{face.id}_tri1")

        diagonal_key = tuple(sorted(vertex_index[v] for v in diagonal_vertices))
        if diagonal_key not in existing_edges:
            edge_id = f"facet_{face.id}_{diagonal}"
            edges_vertices.append([vertex_index[diagonal_vertices[0]], vertex_index[diagonal_vertices[1]]])
            edges_assignment.append("F")
            edges_fold_angle.append(0.0)
            edge_ids.append(edge_id)
            existing_edges[diagonal_key] = len(edges_vertices) - 1
        else:
            edge_id = str(edge_ids[existing_edges[diagonal_key]])
        records.append(
            {
                "face_id": face.id,
                "diagonal": diagonal,
                "diagonal_vertices": list(diagonal_vertices),
                "facet_edge_id": edge_id,
            }
        )
    if records:
        fold["faces_vertices"] = faces_vertices
        fold["x_origami_design_face_ids"] = face_ids
        fold["x_origami_design_face_triangulations"] = records


def compile_design(
    design: Design,
    *,
    embedding: dict[str, Sequence[float]] | None = None,
    axial_stiffness: float = 20.0,
    crease_stiffness: float = 0.7,
    facet_stiffness: float = 0.7,
    fold_angle_scale: float = 1.0,
    max_preweld_gap: float | None = None,
) -> CompiledModel:
    """Typed Design -> BarHingeModel.

    The typed model stays a 2D development; ``embedding`` (vertex_id -> 3D
    coordinate) supplies the folded state at compile time.  Seam welds become
    shared solver DOFs (node identification, not penalty springs).  When
    ``max_preweld_gap`` is set, compiling a seam whose paired vertices do not
    coincide in the embedding fails loudly instead of silently averaging the
    sheet into a crushed shape.
    """
    fold = fold_dict(design)
    vertex_index = {vertex.id: idx for idx, vertex in enumerate(design.vertices)}
    _apply_explicit_face_triangulations(fold, design, vertex_index)
    if embedding is not None:
        missing = [vid for vid in vertex_index if vid not in embedding]
        if missing:
            raise SeamError(f"embedding is missing vertices: {missing[:8]}")
        fold["vertices_coords"] = [
            [float(x) for x in embedding[vertex.id]] for vertex in design.vertices
        ]
        fold["frame_attributes"] = ["3D"]
    pairs = weld_index_pairs(design, vertex_index)
    # keep the typed records for traceability, but make the FOLD artifact
    # directly consumable by BarHingeModel.from_fold (which expects index pairs)
    fold["x_origami_design_weld_records"] = fold.get("x_origami_design_weld_pairs", [])
    fold["x_origami_design_weld_pairs"] = pairs
    model = BarHingeModel.from_fold(
        fold,
        weld_pairs=pairs,
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
        fold_angle_scale=fold_angle_scale,
    )
    if max_preweld_gap is not None:
        gap = max(model.preweld_gaps, default=0.0)
        if gap > max_preweld_gap:
            raise SeamError(
                f"max preweld gap {gap:.6g} exceeds {max_preweld_gap:.6g}; "
                "provide an embedding in which seam-paired vertices coincide"
            )
    return CompiledModel(model=model, fold=fold, vertex_index=vertex_index, weld_pairs=pairs)


def canonical_average(model: BarHingeModel, original_positions: np.ndarray) -> np.ndarray:
    """Average original-node positions onto canonical nodes (anchor-demo convention)."""
    points = np.zeros_like(model.positions0)
    counts = np.zeros(model.node_count)
    for original_index, canonical in enumerate(model.original_to_canonical):
        points[canonical] += original_positions[original_index]
        counts[canonical] += 1.0
    counts[counts == 0.0] = 1.0
    return points / counts[:, None]


def _ring_nodes(coords: np.ndarray, *, z_value: float) -> list[int]:
    return [idx for idx, coord in enumerate(coords) if abs(float(coord[2]) - z_value) < 1.0e-9]


def typed_seam_demo(
    *,
    rows: int = 2,
    cols: int = 6,
    axial_stiffness: float = 40.0,
    crease_stiffness: float = 0.9,
    facet_stiffness: float = 3.0,
) -> dict[str, Any]:
    """Positive control: typed path reproduction of the hand-written seam demo.

    Returns everything needed for asserts and rendering: the seamed design,
    compiled welded/open models, linear responses, and the freshly recomputed
    hand-written reference (same procedure as bar_hinge_static.run_demo).
    """
    design, folded, unfolded = make_corrugated_cylinder_sheet(rows=rows, cols=cols)
    chain_a, chain_b = cylinder_seam_chains(design)
    seamed = add_seam(
        design,
        chain_a=chain_a,
        chain_b=chain_b,
        seam_id="seam_cylinder_001",
        join_label="S1",
        joined_assignment=design.semantics["seam_assignment_hint"],
    )

    welded = compile_design(
        seamed,
        embedding=folded,
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
        max_preweld_gap=1.0e-9,
    )
    open_compiled = compile_design(
        design,
        embedding=folded,
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
    )

    folded_original = np.asarray([folded[v.id] for v in seamed.vertices], dtype=float)
    unfolded_original = np.asarray([unfolded[v.id] for v in seamed.vertices], dtype=float)
    folded_canonical = canonical_average(welded.model, folded_original)
    unfolded_canonical = canonical_average(welded.model, unfolded_original)
    welded_model = welded.model.copy_with_hinge_rest_from_positions(folded_canonical)
    open_model = open_compiled.model.copy_with_hinge_rest_from_positions(
        canonical_average(open_compiled.model, folded_original)
    )

    bottom = _ring_nodes(folded_original, z_value=0.0)
    top = _ring_nodes(folded_original, z_value=float(np.max(folded_original[:, 2])))
    welded_response = welded_model.linear_response(
        fixed_nodes=bottom, load_nodes=top, load_axis=[0.0, 0.0, 1.0], load_total=1.0
    )
    open_response = open_model.linear_response(
        fixed_nodes=bottom, load_nodes=top, load_axis=[0.0, 0.0, 1.0], load_total=1.0
    )

    # hand-written reference, recomputed fresh with the identical procedure
    fold_hw, weld_hw, folded_hw, unfolded_hw = make_cylindrical_miura_fold(rows=rows, cols=cols)
    hw_model0 = BarHingeModel.from_fold(
        fold_hw,
        weld_pairs=weld_hw,
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
    )
    hw_model = hw_model0.copy_with_hinge_rest_from_positions(
        canonical_average(hw_model0, folded_hw)
    )
    hw_welded_response = hw_model.linear_response(
        fixed_nodes=_ring_nodes(folded_hw, z_value=0.0),
        load_nodes=_ring_nodes(folded_hw, z_value=float(np.max(folded_hw[:, 2]))),
        load_axis=[0.0, 0.0, 1.0],
        load_total=1.0,
    )
    hw_open_model0 = BarHingeModel.from_fold(
        {**fold_hw, "x_origami_design_weld_pairs": []},
        weld_pairs=[],
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
    )
    hw_open_model = hw_open_model0.copy_with_hinge_rest_from_positions(folded_hw)
    hw_open_response = hw_open_model.linear_response(
        fixed_nodes=_ring_nodes(folded_hw, z_value=0.0),
        load_nodes=_ring_nodes(folded_hw, z_value=float(np.max(folded_hw[:, 2]))),
        load_axis=[0.0, 0.0, 1.0],
        load_total=1.0,
    )

    return {
        "design": design,
        "seamed": seamed,
        "folded_embedding": folded,
        "unfolded_embedding": unfolded,
        "welded_compiled": welded,
        "open_compiled": open_compiled,
        "welded_model": welded_model,
        "open_model": open_model,
        "folded_canonical": folded_canonical,
        "unfolded_canonical": unfolded_canonical,
        "bottom_nodes": bottom,
        "top_nodes": top,
        "welded_response": welded_response,
        "open_response": open_response,
        "hw_model": hw_model,
        "hw_welded_response": hw_welded_response,
        "hw_open_response": hw_open_response,
    }


def _bar_signature(model: BarHingeModel) -> set[tuple[int, int, float, float]]:
    return {
        (bar.i, bar.j, round(bar.length0, 10), round(bar.stiffness, 10)) for bar in model.bars
    }


def _hinge_signature(model: BarHingeModel) -> set[tuple[tuple[int, int], str, float]]:
    return {(hinge.edge, hinge.kind, round(hinge.stiffness, 10)) for hinge in model.hinges}


def plot_seam_states(demo: dict[str, Any], out_path: Path, *, title: str) -> None:
    """States render per the v2 convention: role-coloured fold lines (M red
    solid / V blue dashed / B black / facet gray dotted / seam orange), shared
    z colormap with colorbar, two cameras, fixed/load markers, plus a top-down
    heatmap of the welded unit-load displacement field."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import matplotlib.tri as mtri
    from matplotlib import cm, colors
    from matplotlib.lines import Line2D
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection

    model: BarHingeModel = demo["welded_model"]
    seamed: Design = demo["seamed"]
    compiled: CompiledModel = demo["welded_compiled"]
    states = {
        "open development (reference cylinder)": demo["unfolded_canonical"],
        "welded seam solve (corrugated cylinder)": demo["folded_canonical"],
    }
    arrays = [np.asarray(points, dtype=float) for points in states.values()]
    all_z = np.concatenate([points[:, 2] for points in arrays])
    z_norm = colors.Normalize(vmin=float(np.min(all_z)), vmax=float(np.max(all_z)))
    z_cmap = plt.get_cmap("viridis")

    seam_keys = set()
    for weld in seamed.topology.get("weld_pairs", []):
        if weld.get("type") != "seam":
            continue
        for ea_id, eb_id in weld.get("edge_pairs", []):
            for edge_id in (ea_id, eb_id):
                edge = seamed.edge(edge_id)
                a = int(model.original_to_canonical[compiled.vertex_index[edge.vertices[0]]])
                b = int(model.original_to_canonical[compiled.vertex_index[edge.vertices[1]]])
                if a != b:
                    seam_keys.add((a, b) if a < b else (b, a))

    edge_styles = []
    for edge in seamed.edges:
        a = int(model.original_to_canonical[compiled.vertex_index[edge.vertices[0]]])
        b = int(model.original_to_canonical[compiled.vertex_index[edge.vertices[1]]])
        if a == b:
            continue
        key = (a, b) if a < b else (b, a)
        style = {"edge": key, "color": "#999999", "linestyle": ":", "linewidth": 0.7, "alpha": 0.5}
        if key in seam_keys:
            style.update(color="#e67e22", linestyle="-", linewidth=2.6, alpha=1.0)
        elif edge.assignment == "M":
            style.update(color="#d62728", linestyle="-", linewidth=1.6, alpha=0.95)
        elif edge.assignment == "V":
            style.update(color="#1f77b4", linestyle="--", linewidth=1.6, alpha=0.95)
        elif edge.assignment == "B":
            style.update(color="#111111", linestyle="-", linewidth=1.9, alpha=1.0)
        edge_styles.append(style)

    points_all = np.concatenate(arrays, axis=0)
    center = points_all.mean(axis=0)
    span = max(float(np.max(np.linalg.norm(points_all - center, axis=1))), 1.0)
    bottom = sorted(set(model.canonical_indices(demo["bottom_nodes"])))
    top = sorted(set(model.canonical_indices(demo["top_nodes"])))

    fig = plt.figure(figsize=(16.0, 8.4), dpi=170)
    fig.suptitle(title, fontsize=13, y=0.985)
    grid = [(0, "oblique", 20, -56), (1, "side", 5, -88)]
    axes3d = {}
    for col, (name, positions) in enumerate(states.items()):
        for row, _, elev, azim in grid:
            ax = fig.add_subplot(2, 3, row * 3 + col + 1, projection="3d")
            facecolors = []
            polys = []
            for tri in model.triangles:
                pts = positions[list(tri)]
                polys.append(pts)
                facecolors.append(z_cmap(z_norm(float(np.mean(pts[:, 2])))))
            ax.add_collection3d(
                Poly3DCollection(polys, facecolors=facecolors, edgecolors="none", alpha=0.88)
            )
            for style in edge_styles:
                i, j = style["edge"]
                seg = positions[[i, j]]
                ax.plot(
                    seg[:, 0],
                    seg[:, 1],
                    seg[:, 2],
                    color=style["color"],
                    linestyle=style["linestyle"],
                    linewidth=style["linewidth"],
                    alpha=style["alpha"],
                )
            fixed_points = positions[bottom]
            ax.scatter(
                fixed_points[:, 0], fixed_points[:, 1], fixed_points[:, 2],
                marker="^", s=26, c="#111111", edgecolors="#ffffff", linewidths=0.4,
                depthshade=False,
            )
            load_points = positions[top]
            ax.scatter(
                load_points[:, 0], load_points[:, 1], load_points[:, 2],
                marker="o", s=30, c="#ff4fa3", edgecolors="#111111", linewidths=0.5,
                depthshade=False,
            )
            for node in top:
                ax.quiver(
                    positions[node, 0], positions[node, 1], positions[node, 2],
                    0.0, 0.0, 0.16 * span, color="#ff4fa3", linewidth=1.6,
                    arrow_length_ratio=0.35,
                )
            ax.set_title(f"{name} [{'oblique' if row == 0 else 'side'}]", fontsize=9)
            ax.view_init(elev=elev, azim=azim)
            for axis in ("x", "y", "z"):
                getattr(ax, f"set_{axis}lim")(center["xyz".index(axis)] - span, center["xyz".index(axis)] + span)
            ax.set_box_aspect((1, 1, 1))
            ax.set_xticks([])
            ax.set_yticks([])
            ax.set_zticks([])
            axes3d[(row, col)] = ax

    # top-down heatmap of the welded unit-load displacement field (z component)
    folded = demo["folded_canonical"]
    disp = demo["welded_response"].displacement_vector[:, 2]
    triangulation = mtri.Triangulation(folded[:, 0], folded[:, 1], np.asarray(model.triangles))
    tri_disp = np.asarray([float(np.mean(disp[list(tri)])) for tri in model.triangles])
    dmax = max(float(np.max(np.abs(tri_disp))), 1.0e-12)
    ax_delta = fig.add_subplot(2, 3, 3)
    mappable = ax_delta.tripcolor(
        triangulation, facecolors=tri_disp, cmap="coolwarm", vmin=-dmax, vmax=dmax,
        edgecolors="none", alpha=0.95,
    )
    for style in edge_styles:
        i, j = style["edge"]
        ax_delta.plot(
            folded[[i, j], 0], folded[[i, j], 1],
            color=style["color"], linestyle=style["linestyle"],
            linewidth=max(style["linewidth"] * 0.7, 0.5), alpha=style["alpha"],
        )
    ax_delta.set_aspect("equal")
    ax_delta.set_title("welded linear response: dz per face (top view)", fontsize=9)
    ax_delta.set_xticks([])
    ax_delta.set_yticks([])
    fig.colorbar(mappable, ax=ax_delta, shrink=0.85, label="dz under unit +z load")

    ax_legend = fig.add_subplot(2, 3, 6)
    ax_legend.axis("off")
    sm = cm.ScalarMappable(norm=z_norm, cmap=z_cmap)
    fig.colorbar(sm, ax=ax_legend, shrink=0.8, label="z (shared scale)")
    handles = [
        Line2D([], [], color="#e67e22", linestyle="-", linewidth=2.6, label="seam (welded DOFs)"),
        Line2D([], [], color="#d62728", linestyle="-", linewidth=1.6, label="M crease"),
        Line2D([], [], color="#1f77b4", linestyle="--", linewidth=1.6, label="V crease"),
        Line2D([], [], color="#111111", linestyle="-", linewidth=1.9, label="boundary"),
        Line2D([], [], color="#999999", linestyle=":", linewidth=0.7, label="facet diagonal"),
        Line2D([], [], color="#111111", marker="^", linestyle="", label="fixed (bottom ring)"),
        Line2D([], [], color="#ff4fa3", marker="o", linestyle="", label="loaded (top ring, +z)"),
    ]
    ax_legend.legend(handles=handles, loc="center left", fontsize=8, frameon=False)
    stats = (
        f"welded stiffness  {demo['welded_response'].stiffness:.4f}\n"
        f"open stiffness    {demo['open_response'].stiffness:.3e}\n"
        f"ratio             {demo['welded_response'].stiffness / demo['open_response'].stiffness:.3e}"
    )
    ax_legend.text(0.02, 0.06, stats, fontsize=8, family="monospace", transform=ax_legend.transAxes)

    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path)
    plt.close(fig)


def run_positive_control(out_dir: Path) -> dict[str, Any]:
    demo = typed_seam_demo()
    seamed: Design = demo["seamed"]
    welded: CompiledModel = demo["welded_compiled"]
    welded_stiffness = float(demo["welded_response"].stiffness)
    open_stiffness = float(demo["open_response"].stiffness)
    ratio = welded_stiffness / open_stiffness
    hw_welded = float(demo["hw_welded_response"].stiffness)
    hw_open = float(demo["hw_open_response"].stiffness)

    def rel(a: float, b: float) -> float:
        return abs(a - b) / max(abs(b), EPS)

    bars_equal = _bar_signature(demo["welded_model"]) == _bar_signature(demo["hw_model"])
    hinges_equal = _hinge_signature(demo["welded_model"]) == _hinge_signature(demo["hw_model"])
    checks = {
        "typed_vs_handwritten_welded_rel": rel(welded_stiffness, hw_welded),
        "typed_vs_handwritten_open_rel": rel(open_stiffness, hw_open),
        "typed_vs_anchor_welded_rel": rel(welded_stiffness, ANCHOR_WELDED_STIFFNESS),
        "typed_vs_anchor_open_rel": rel(open_stiffness, ANCHOR_OPEN_STIFFNESS),
        "typed_vs_anchor_ratio_rel": rel(ratio, ANCHOR_STIFFNESS_RATIO),
        "bar_network_identical_to_handwritten": bars_equal,
        "hinge_set_identical_to_handwritten": hinges_equal,
        "canonical_nodes": demo["welded_model"].node_count,
        "handwritten_canonical_nodes": demo["hw_model"].node_count,
        "euler_characteristic_open": euler_characteristic(demo["design"]),
        "euler_characteristic_seamed": euler_characteristic(seamed),
        "max_preweld_gap": max(demo["welded_model"].preweld_gaps, default=0.0),
    }
    status = (
        bars_equal
        and hinges_equal
        and checks["typed_vs_handwritten_welded_rel"] < 1.0e-6
        and checks["typed_vs_anchor_welded_rel"] < 1.0e-6
        and checks["typed_vs_anchor_ratio_rel"] < 1.0e-3
        and checks["euler_characteristic_open"] == 1
        and checks["euler_characteristic_seamed"] == 0
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "design_seamed.json").write_text(
        json.dumps(seamed.to_dict(), ensure_ascii=False, indent=2) + "\n"
    )
    (out_dir / "compiled.fold").write_text(json.dumps(welded.fold, indent=2) + "\n")
    render_cut_map_svg(seamed, out_dir / "cut_map.svg")
    plot_seam_states(
        demo,
        out_dir / "seam_states.png",
        title="typed seam operator positive control: development vs welded cylinder",
    )

    summary = {
        "schema": "seam_operator_positive_control_v1",
        "out_dir": str(out_dir),
        "status": "pass" if status else "fail",
        "anchor_run": "runs/20260611-115207_bar_hinge_static",
        "typed_path": {
            "welded_linear_stiffness": welded_stiffness,
            "open_linear_stiffness": open_stiffness,
            "stiffness_ratio_welded_over_open": ratio,
        },
        "handwritten_path_recomputed": {
            "welded_linear_stiffness": hw_welded,
            "open_linear_stiffness": hw_open,
            "stiffness_ratio_welded_over_open": hw_welded / hw_open,
        },
        "anchor_recorded": {
            "welded_linear_stiffness": ANCHOR_WELDED_STIFFNESS,
            "open_linear_stiffness": ANCHOR_OPEN_STIFFNESS,
            "stiffness_ratio_welded_over_open": ANCHOR_STIFFNESS_RATIO,
        },
        "checks": checks,
        "artifacts": {
            "design_json": str(out_dir / "design_seamed.json"),
            "fold": str(out_dir / "compiled.fold"),
            "cut_map_svg": str(out_dir / "cut_map.svg"),
            "states_png": str(out_dir / "seam_states.png"),
        },
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    return summary


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-root", type=Path, default=PROJECT_ROOT / "runs")
    parser.add_argument("--run-id", default=None)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    run_id = args.run_id or time.strftime("%Y%m%d-%H%M%S_seam_operator")
    summary = run_positive_control(args.out_root / run_id)
    print(json.dumps(summary, indent=2))
    if summary["status"] != "pass":
        sys.exit(1)


if __name__ == "__main__":
    main()
