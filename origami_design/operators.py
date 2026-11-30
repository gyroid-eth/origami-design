from __future__ import annotations

import math
from typing import Any

import numpy as np

from .model import Design, Edge, Face, Vertex, default_materials


def _edge_id(prefix: str, index: int) -> str:
    return f"{prefix}_{index:03d}"


def _canonical_miura_assignment(family: str, row: int, col: int) -> str:
    """Canonical Miura-ori M/V reference for this row/col grid.

    This is matched to Origami Simulator's bundled
    ``assets/Tessellations/miura-ori.svg`` with red stroke = M and blue stroke =
    V.  A per-vertex Maekawa check alone would not catch the globally plausible
    but rib/axial phase-shifted variants.
    """
    if family == "axial":
        return "V" if (row + col) % 2 == 0 else "M"
    if family == "zigzag":
        return "M" if col % 2 == 0 else "V"
    raise ValueError(f"unknown Miura edge family: {family!r}")


def _shortest_quad_diagonal(
    coords: dict[str, np.ndarray],
    quad: tuple[str, str, str, str],
) -> tuple[str, str]:
    """Facet-bend diagonal convention for Miura panels.

    Physical pop-through paper evidence shows the panel-bending line follows
    the short diagonal, connecting the obtuse corners of each parallelogram.
    """
    v0, v1, v2, v3 = quad
    d02 = float(np.linalg.norm(coords[v0] - coords[v2]))
    d13 = float(np.linalg.norm(coords[v1] - coords[v3]))
    return (v1, v3) if d13 < d02 else (v0, v2)


def _face_vertices_with_fan_diagonal(
    quad: tuple[str, str, str, str],
    diagonal: tuple[str, str],
) -> list[str]:
    """Rotate a cyclic quad so generic fan triangulation uses ``diagonal``."""
    v0, v1, v2, v3 = quad
    key = tuple(sorted(diagonal))
    if key == tuple(sorted((v0, v2))):
        return [v0, v1, v2, v3]
    if key == tuple(sorted((v1, v3))):
        return [v1, v2, v3, v0]
    raise ValueError(f"diagonal {diagonal!r} is not a diagonal of quad {quad!r}")


def _miura_edge_grid_position(edge: Edge) -> tuple[str, int, int] | None:
    family = edge.meta.get("miura_edge_family")
    if family not in {"axial", "zigzag"}:
        return None
    coords: list[tuple[int, int]] = []
    for vertex_id in edge.vertices:
        try:
            _, row_part, col_part = vertex_id.split("_")
            coords.append((int(row_part[1:]), int(col_part[1:])))
        except (ValueError, IndexError) as exc:
            raise ValueError(f"non-grid Miura edge {edge.id}: {edge.vertices}") from exc
    if family == "axial":
        row = coords[0][0]
        col = min(coord[1] for coord in coords)
    else:
        row = min(coord[0] for coord in coords)
        col = coords[0][1]
    return family, row, col


def assert_canonical_miura_mv(design: Design, *, exempt_vertices: set[str] | None = None) -> None:
    """Assert direct all-edge parity with the canonical Miura-ori reference."""
    exempt_vertices = exempt_vertices or set()
    mismatches: list[str] = []
    for edge in design.edges:
        grid = _miura_edge_grid_position(edge)
        if grid is None:
            continue
        if set(edge.vertices) & exempt_vertices:
            continue
        family, row, col = grid
        expected = _canonical_miura_assignment(family, row, col)
        if edge.assignment != expected:
            mismatches.append(f"{edge.id}:{edge.vertices}:{edge.assignment}!={expected}")
    if mismatches:
        preview = ", ".join(mismatches[:8])
        raise AssertionError(f"Miura M/V assignment differs from canonical reference: {preview}")


def make_miura_sheet(
    *,
    rows: int = 3,
    cols: int = 6,
    a: float = 20.0,
    b: float = 30.0,
    angle_deg: float = 60.0,
    mv_phase: str = "standard",
    design_id: str = "miura_beta_001",
) -> Design:
    theta = math.radians(angle_deg)
    dx = b * math.cos(theta)
    dy = b * math.sin(theta)

    vertices: list[Vertex] = []
    for r in range(rows + 1):
        for c in range(cols + 1):
            x = c * a + (dx if r % 2 else 0.0)
            y = r * dy
            vertices.append(Vertex(f"v_r{r}_c{c}", (round(x, 9), round(y, 9)), {"row": r, "col": c}))

    def vid(r: int, c: int) -> str:
        return f"v_r{r}_c{c}"

    edges: list[Edge] = []

    def add_edge(v0: str, v1: str, assignment: str, prefix: str, physical: bool = True) -> None:
        idx = len(edges)
        is_boundary = prefix == "boundary"
        edges.append(
            Edge(
                id=_edge_id("e" if physical else "e_panel", idx),
                vertices=(v0, v1),
                assignment=assignment if physical else "F",
                target_fold_angle_deg=(-180.0 if assignment == "M" else 180.0 if assignment == "V" else 0.0),
                role="soft_hinge" if physical and not is_boundary else "boundary_or_cut",
                is_manufacturing_crease=physical and not is_boundary,
                is_simulation_hinge=physical and not is_boundary,
                k_crease=0.7 if physical and not is_boundary else None,
                k_panel=None,
                meta={"miura_edge_family": prefix},
            )
        )

    # Canonical Miura-ori M/V from Origami Simulator's official miura-ori.svg:
    #   - axial (horizontal) creases: checkerboard, V when (r + c) is even.
    #   - zigzag/herringbone ribs: column parity only, M on even columns.
    # This direct all-edge parity is the actual recurrence guard; Maekawa alone
    # still passes for several non-canonical phase-shifted assignments.
    for r in range(rows + 1):
        for c in range(cols):
            boundary = r in {0, rows}
            assignment = "B" if boundary else _canonical_miura_assignment("axial", r, c)
            add_edge(vid(r, c), vid(r, c + 1), assignment, "boundary" if boundary else "axial")

    for r in range(rows):
        for c in range(cols + 1):
            boundary = c in {0, cols}
            assignment = "B" if boundary else _canonical_miura_assignment("zigzag", r, c)
            add_edge(vid(r, c), vid(r + 1, c), assignment, "boundary" if boundary else "zigzag")

    coord_by_id = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in vertices}
    faces: list[Face] = []
    for r in range(rows):
        for c in range(cols):
            quad = (vid(r, c), vid(r, c + 1), vid(r + 1, c + 1), vid(r + 1, c))
            diagonal = _shortest_quad_diagonal(coord_by_id, quad)
            faces.append(
                Face(
                    f"f_r{r}_c{c}",
                    _face_vertices_with_fan_diagonal(quad, diagonal),
                    meta={
                        "preferred_panel_diagonal": list(diagonal),
                        "preferred_panel_diagonal_rule": "short_diagonal_paper_popthrough_evidence",
                    },
                )
            )

    params = {"rows": rows, "cols": cols, "a": a, "b": b, "angle_deg": angle_deg, "mv_phase": mv_phase}
    design = Design(
        design_id=design_id,
        title="Miura sheet with one beta lock defect",
        units="mm",
        source={"created_by": "agent", "base_pattern": {"type": "MiuraSheet", "params": params}},
        vertices=vertices,
        edges=edges,
        faces=faces,
        semantics={"regions": [], "defects": [], "selections": []},
        topology={"weld_pairs": []},
        materials=default_materials(),
        operators=[{"op": "MiuraSheet", "params": params, "diagnostics_ref": "diagnostics.steps.0"}],
    )
    assert_canonical_miura_mv(design)
    return design


def select_vertices(
    design: Design,
    *,
    predicate: str = "candidate_miura_lock_vertices+vertices_off_daily_fold_path",
    limit: int = 3,
) -> list[str]:
    params = design.source["base_pattern"]["params"]
    rows = int(params["rows"])
    cols = int(params["cols"])
    center = (rows // 2, cols // 2)
    daily_fold_path = {(r, 1) for r in range(1, rows)}
    daily_fold_path |= {(r, cols - 1) for r in range(1, rows)}

    candidates: list[tuple[float, str, dict[str, Any]]] = []
    for vertex in design.vertices:
        row = int(vertex.meta.get("row", -1))
        col = int(vertex.meta.get("col", -1))
        if row <= 0 or row >= rows or col <= 0 or col >= cols:
            continue
        off_daily = (row, col) not in daily_fold_path
        axial_main = col in {cols // 2, (cols + 1) // 2}
        circumferential = row == rows // 2
        if not off_daily:
            continue
        if not (axial_main or circumferential):
            continue
        score = abs(row - center[0]) + abs(col - center[1])
        candidates.append(
            (
                score,
                vertex.id,
                {
                    "vertex": vertex.id,
                    "predicate": predicate,
                    "reason": "internal Miura vertex on main ridge, excluded from coarse daily partial-fold path",
                    "row": row,
                    "col": col,
                    "vertices_off_daily_fold_path": off_daily,
                },
            )
        )
    candidates.sort(key=lambda item: (item[0], item[1]))
    selected = [vertex_id for _, vertex_id, _ in candidates[:limit]]
    design.semantics.setdefault("selections", []).append(
        {
            "id": "selection_lock_candidates_001",
            "predicate": predicate,
            "vertices": selected,
            "candidates": [entry for _, _, entry in candidates[:limit]],
        }
    )
    design.operators.append(
        {
            "op": "select_vertices",
            "params": {"predicate": predicate, "limit": limit},
            "diagnostics_ref": "diagnostics.steps.1",
        }
    )
    return selected


def add_beta_defect(
    design: Design,
    *,
    vertex_id: str,
    beta_deg: float = 8.0,
    region_id: str = "lock_001",
) -> Design:
    out = design.copy(design_id=f"{design.design_id}_beta")
    coords = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in out.vertices}
    incident = out.incident_edges(vertex_id)
    if len(incident) < 4:
        raise ValueError(f"beta defect target needs >=4 manufacturing creases, got {len(incident)} at {vertex_id}")
    if beta_deg < 0.0:
        raise ValueError(f"beta_deg must be non-negative, got {beta_deg}")
    if beta_deg == 0.0:
        out.operators.append(
            {
                "op": "add_beta_defect",
                "params": {
                    "vertex": vertex_id,
                    "beta_deg": beta_deg,
                    "implementation": "cut_wedge_join",
                    "target_state": "deployed",
                    "region_id": region_id,
                    "degenerate_policy": "no_op",
                },
                "diagnostics_ref": "diagnostics.steps.2",
            }
        )
        return out

    def other(edge: Edge) -> str:
        return edge.vertices[1] if edge.vertices[0] == vertex_id else edge.vertices[0]

    center = coords[vertex_id]
    ordered = sorted(incident, key=lambda edge: math.atan2(*(coords[other(edge)] - center)[::-1]))
    dirs = []
    for edge in ordered:
        neighbor = other(edge)
        vec = coords[neighbor] - center
        dirs.append(math.atan2(vec[1], vec[0]))
    sectors = []
    for idx, (a0, a1) in enumerate(zip(dirs, dirs[1:] + [dirs[0] + 2 * math.pi])):
        sectors.append((a1 - a0, idx, a0, a1))
    selected_sector, sector_index, sector_start, _ = max(sectors, key=lambda item: item[0])
    wedge_angle = math.radians(beta_deg)
    if wedge_angle >= selected_sector:
        raise ValueError(
            f"beta_deg={beta_deg} must be smaller than selected sector "
            f"{math.degrees(selected_sector):.9f} deg at {vertex_id}"
        )

    def path_on_face(vertices: list[str], start: str, end: str) -> list[str]:
        if start not in vertices or end not in vertices:
            raise ValueError(f"face path endpoints missing: {start}, {end}")
        out_path = [start]
        idx = vertices.index(start)
        for _ in range(len(vertices)):
            if out_path[-1] == end:
                return out_path
            idx = (idx + 1) % len(vertices)
            out_path.append(vertices[idx])
        raise ValueError(f"could not walk face path from {start} to {end}")

    def unique_cycle(vertices: list[str]) -> list[str]:
        cleaned: list[str] = []
        for item in vertices:
            if not cleaned or cleaned[-1] != item:
                cleaned.append(item)
        if len(cleaned) > 1 and cleaned[0] == cleaned[-1]:
            cleaned.pop()
        return cleaned

    def boundary_dart_candidate(edge: Edge, face: Face) -> dict[str, Any] | None:
        a_id, b_id = edge.vertices
        if not (
            _has_directed_edge(face.vertices, a_id, b_id)
            or _has_directed_edge(face.vertices, b_id, a_id)
        ):
            return None
        start_id, end_id = (a_id, b_id) if _has_directed_edge(face.vertices, a_id, b_id) else (b_id, a_id)
        start = coords[start_id]
        end = coords[end_id]
        segment = end - start
        segment_len = float(np.linalg.norm(segment))
        if segment_len <= 1.0e-12:
            return None
        tangent = segment / segment_len
        projection = float(np.dot(center - start, tangent))
        foot = start + projection * tangent
        distance = float(np.linalg.norm(center - foot))
        if distance <= 1.0e-9:
            return None
        half_chord = distance * math.tan(wedge_angle / 2.0)
        if projection - half_chord <= 1.0e-9 or projection + half_chord >= segment_len - 1.0e-9:
            return None
        point_a = foot - half_chord * tangent
        point_b = foot + half_chord * tangent
        cut_len_a = float(np.linalg.norm(point_a - center))
        cut_len_b = float(np.linalg.norm(point_b - center))
        return {
            "edge": edge,
            "face": face,
            "boundary_start": start_id,
            "boundary_end": end_id,
            "point_a": point_a,
            "point_b": point_b,
            "cut_len": 0.5 * (cut_len_a + cut_len_b),
            "length_error": abs(cut_len_a - cut_len_b),
        }

    boundary_candidates: list[dict[str, Any]] = []
    for edge in out.edges:
        if edge.is_manufacturing_crease or edge.is_simulation_hinge:
            continue
        if edge.assignment not in {"B", "C"} or vertex_id in edge.vertices:
            continue
        for face in out.faces:
            if vertex_id not in face.vertices:
                continue
            if edge.vertices[0] not in face.vertices or edge.vertices[1] not in face.vertices:
                continue
            candidate = boundary_dart_candidate(edge, face)
            if candidate is not None:
                boundary_candidates.append(candidate)
    if not boundary_candidates:
        raise ValueError(
            f"could not place beta boundary dart from {vertex_id}: no boundary edge can host "
            f"two equal-length cut endpoints with opening angle {beta_deg:g} deg"
        )
    dart = min(boundary_candidates, key=lambda item: (item["cut_len"], item["edge"].id, item["face"].id))
    if dart["length_error"] > 1.0e-6:
        raise ValueError(f"internal error: dart cut lengths differ by {dart['length_error']:.6g}")

    def rounded_point(point: np.ndarray) -> tuple[float, float]:
        return (round(float(point[0]), 9), round(float(point[1]), 9))

    cut_a_vertex = "v_wedge_beta_a"
    cut_b_vertex = "v_wedge_beta_b"
    boundary_edge = dart["edge"]
    target_face = dart["face"]
    boundary_start = dart["boundary_start"]
    boundary_end = dart["boundary_end"]
    out.vertices.append(
        Vertex(
            cut_a_vertex,
            rounded_point(dart["point_a"]),
            {
                "role": "wedge_cut_boundary_endpoint",
                "defect": "defect_beta_001",
                "cut_path_terminal": "boundary",
                "boundary_dart_endpoint": True,
                "boundary_edge": boundary_edge.id,
                "join_side": "a",
            },
        )
    )
    out.vertices.append(
        Vertex(
            cut_b_vertex,
            rounded_point(dart["point_b"]),
            {
                "role": "wedge_cut_boundary_endpoint",
                "defect": "defect_beta_001",
                "cut_path_terminal": "boundary",
                "boundary_dart_endpoint": True,
                "boundary_edge": boundary_edge.id,
                "join_side": "b",
            },
        )
    )
    coords[cut_a_vertex] = np.asarray(dart["point_a"], dtype=float)
    coords[cut_b_vertex] = np.asarray(dart["point_b"], dtype=float)
    cut_a_edge = "e_cut_beta_a"
    cut_b_edge = "e_cut_beta_b"
    out.edges.append(
        Edge(
            cut_a_edge,
            (vertex_id, cut_a_vertex),
            "C",
            0.0,
            "wedge_cut",
            False,
            False,
            None,
            None,
            {"defect": "defect_beta_001", "join_label": "A", "join_side": "a"},
        )
    )
    out.edges.append(
        Edge(
            cut_b_edge,
            (vertex_id, cut_b_vertex),
            "C",
            0.0,
            "wedge_cut",
            False,
            False,
            None,
            None,
            {"defect": "defect_beta_001", "join_label": "A", "join_side": "b"},
        )
    )
    boundary_edge.vertices = (boundary_start, cut_a_vertex)
    boundary_edge.meta["split_by"] = "defect_beta_001"
    boundary_edge.meta["split_segment"] = "boundary_before_dart"
    cut_boundary_edge = "e_cut_beta_boundary_after"
    out.edges.append(
        Edge(
            cut_boundary_edge,
            (cut_b_vertex, boundary_end),
            boundary_edge.assignment,
            boundary_edge.target_fold_angle_deg,
            boundary_edge.role,
            boundary_edge.is_manufacturing_crease,
            boundary_edge.is_simulation_hinge,
            boundary_edge.k_crease,
            boundary_edge.k_panel,
            {**boundary_edge.meta, "split_segment": "boundary_after_dart"},
        )
    )

    left_face_vertices = unique_cycle(
        [boundary_start, cut_a_vertex] + path_on_face(target_face.vertices, vertex_id, boundary_start)[:-1]
    )
    right_path = path_on_face(target_face.vertices, boundary_end, vertex_id)
    right_face_vertices = [
        unique_cycle([cut_b_vertex, right_path[index], right_path[index + 1]])
        for index in range(len(right_path) - 1)
    ]
    right_face_vertices = [vertices for vertices in right_face_vertices if len(vertices) >= 3]
    if len(left_face_vertices) < 3 or not right_face_vertices:
        raise ValueError(
            f"failed to split boundary dart face {target_face.id}: "
            f"left={left_face_vertices}, right={right_face_vertices}"
        )
    existing_edge_keys = {edge.key() for edge in out.edges}
    for index, vertex in enumerate(right_path[1:-1]):
        key = tuple(sorted((cut_b_vertex, vertex)))
        if key in existing_edge_keys:
            continue
        out.edges.append(
            Edge(
                id=f"e_panel_beta_dart_{index}",
                vertices=(cut_b_vertex, vertex),
                assignment="F",
                target_fold_angle_deg=0.0,
                role="simulation_panel_hinge",
                is_manufacturing_crease=False,
                is_simulation_hinge=True,
                k_crease=0.7,
                k_panel=0.7,
                meta={"source_face": target_face.id, "stiffness_role": "panel_hinge", "split_by": "defect_beta_001"},
            )
        )
        existing_edge_keys.add(key)
    left_face_id = f"{target_face.id}_dart_a"
    right_face_ids = [f"{target_face.id}_dart_b{index}" for index in range(len(right_face_vertices))]
    face_index = out.faces.index(target_face)
    out.faces[face_index : face_index + 1] = [
        Face(
            left_face_id,
            left_face_vertices,
            target_face.role,
            {
                **target_face.meta,
                "wedge_trimmed_by": "defect_beta_001",
                "wedge_boundary_edges": [boundary_edge.id, cut_a_edge],
                "removed_wedge_edge": [cut_a_vertex, cut_b_vertex],
            },
        ),
        *[
            Face(
                face_id,
                vertices,
                target_face.role,
                {
                    **target_face.meta,
                    "wedge_trimmed_by": "defect_beta_001",
                    "wedge_boundary_edges": [cut_b_edge, cut_boundary_edge],
                    "removed_wedge_edge": [cut_a_vertex, cut_b_vertex],
                },
            )
            for face_id, vertices in zip(right_face_ids, right_face_vertices, strict=True)
        ],
    ]

    edge_ids = [edge.id for edge in incident] + [cut_a_edge, cut_b_edge]
    out.topology.setdefault("weld_pairs", []).append(
        {
            "id": "weld_beta_001",
            "type": "wedge_join",
            "defect": "defect_beta_001",
            "vertex": vertex_id,
            "edge_a": cut_a_edge,
            "edge_b": cut_b_edge,
            "opposite_endpoints": [cut_a_vertex, cut_b_vertex],
            "join_label": "A",
            "cut_topology": "boundary_dart",
            "boundary_edge": boundary_edge.id,
            "boundary_endpoints": [cut_a_vertex, cut_b_vertex],
            "fabrication_instruction": (
                f"Cut a boundary-reaching dart from {vertex_id} to boundary edge {boundary_edge.id}; "
                f"remove the wedge and tape edge {cut_a_edge} to edge {cut_b_edge}."
            ),
        }
    )
    out.semantics.setdefault("regions", []).append(
        {"id": region_id, "role": "lock_region", "vertices": [vertex_id], "edges": edge_ids, "faces": _faces_at(out, vertex_id)}
    )
    out.semantics.setdefault("defects", []).append(
        {
            "id": "defect_beta_001",
            "type": "beta",
            "vertex": vertex_id,
            "beta_deg": beta_deg,
            "implementation": "cut_wedge_join",
            "target_state": "deployed",
            "realization": {
                "method": "cut_wedge_join",
                "cut_topology": "boundary_dart",
                "wedge_angle_deg": beta_deg,
                "intrinsic_sector_sum_deg": round(360.0 - beta_deg, 9),
                "cut_edges": [cut_a_edge, cut_b_edge],
                "boundary_edge": boundary_edge.id,
                "added_boundary_edge": cut_boundary_edge,
                "boundary_endpoints": [cut_a_vertex, cut_b_vertex],
                "weld_pair": "weld_beta_001",
                "split_faces": [left_face_id, *right_face_ids],
                "removed_wedge_polygon": [vertex_id, cut_a_vertex, cut_b_vertex],
                "moved_vertices": [],
                "adjusted_edges": [],
                "sidecar_metadata_only": False,
                "diagnostics_must_ignore_sector_metadata": True,
                "coordinate_delta": {},
            },
        }
    )
    out.operators.append(
        {
            "op": "add_beta_defect",
            "params": {
                "vertex": vertex_id,
                "beta_deg": beta_deg,
                "implementation": "cut_wedge_join",
                "target_state": "deployed",
                "region_id": region_id,
            },
            "diagnostics_ref": "diagnostics.steps.2",
        }
    )
    _assert_wedge_join_boundary_darts(out)
    return out


def add_tucked_beta_defect(
    design: Design,
    *,
    vertex_id: str,
    beta_deg: float = 20.0,
    base_edge: tuple[str, str] = ("v_r2_c2", "v_r2_c3"),
    base_anchor: str = "v_r2_c3",
    base_point_policy: str = "exact_on_crease",
    tuck_side: str = "underside",
    seam_closure: str = "glue_or_tape",
    region_id: str = "lock_001",
) -> Design:
    out = design.copy(design_id=f"{design.design_id}_tucked_beta", title="Miura sheet with tucked beta dart")
    coords = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in out.vertices}
    incident = out.incident_edges(vertex_id)
    if len(incident) < 4:
        raise ValueError(f"tucked beta target needs >=4 manufacturing creases, got {len(incident)} at {vertex_id}")
    if beta_deg <= 0.0:
        raise ValueError(f"beta_deg must be positive for tucked beta dart, got {beta_deg}")
    if base_point_policy != "exact_on_crease":
        raise ValueError("only exact_on_crease is implemented for tucked beta dart v0.1")
    if base_anchor not in base_edge:
        raise ValueError(f"base_anchor {base_anchor} must be one endpoint of base_edge {base_edge}")

    t = coords[vertex_id]
    b = coords[base_anchor]
    other_base = base_edge[0] if base_edge[1] == base_anchor else base_edge[1]
    q = coords[other_base]
    base_vec = q - b
    base_len = float(np.linalg.norm(base_vec))
    if base_len <= 1e-12:
        raise ValueError(f"base_edge {base_edge} is degenerate")

    tb_angle = math.atan2((b - t)[1], (b - t)[0])
    p_ray = tb_angle + math.radians(beta_deg)
    ray = np.asarray([math.cos(p_ray), math.sin(p_ray)])
    mat = np.column_stack((ray, -base_vec))
    rhs = b - t
    try:
        ray_scale, base_scale = np.linalg.solve(mat, rhs)
    except np.linalg.LinAlgError as exc:
        raise ValueError("tuck dart ray is parallel to base edge") from exc
    if ray_scale <= 0.0 or not (0.0 <= base_scale <= 1.0):
        raise ValueError(
            f"beta_deg={beta_deg} does not intersect base_edge {base_edge} within the segment "
            f"(ray_scale={ray_scale:.6g}, base_scale={base_scale:.6g})"
        )
    p = t + ray_scale * ray
    p_id = "v_tuck_beta_p"
    out.vertices.append(
        Vertex(
            p_id,
            (round(float(p[0]), 9), round(float(p[1]), 9)),
            {"role": "tuck_base_point", "base_edge": list(base_edge), "defect": "defect_tucked_beta_001"},
        )
    )
    coords[p_id] = p

    base = _find_edge_between(out, base_edge[0], base_edge[1])
    base.vertices = (other_base, p_id)
    base.meta["split_from"] = list(base_edge)
    base.meta["split_by"] = "defect_tucked_beta_001"
    base.meta["base_remainder"] = True

    base_hinge_id = "e_tuck_beta_base"
    tuck_leg_id = "e_tuck_beta_leg_p"
    out.edges.append(
        Edge(
            base_hinge_id,
            (p_id, base_anchor),
            "M" if tuck_side == "underside" else "V",
            -180.0 if tuck_side == "underside" else 180.0,
            "tuck_base_hinge",
            True,
            True,
            0.7,
            None,
            {"defect": "defect_tucked_beta_001", "tuck_label": "TUCK A", "base_is_cut": False},
        )
    )
    out.edges.append(
        Edge(
            tuck_leg_id,
            (vertex_id, p_id),
            "F",
            0.0,
            "tuck_seam",
            False,
            False,
            None,
            None,
            {"defect": "defect_tucked_beta_001", "tuck_label": "TUCK A", "seam_side": "p"},
        )
    )
    anchor_leg = _find_edge_between(out, vertex_id, base_anchor)
    anchor_leg.role = "tuck_seam"
    anchor_leg.meta["defect"] = "defect_tucked_beta_001"
    anchor_leg.meta["tuck_label"] = "TUCK A"
    anchor_leg.meta["seam_side"] = "b"

    replaced_visible = []
    inserted_base = []
    for face in out.faces:
        if vertex_id in face.vertices and base_anchor in face.vertices and other_base in face.vertices:
            face.vertices = [p_id if vertex == base_anchor else vertex for vertex in face.vertices]
            face.meta["visible_tuck_cutout"] = "defect_tucked_beta_001"
            replaced_visible.append(face.id)
        elif _has_directed_edge(face.vertices, other_base, base_anchor):
            _replace_face_edge(face.vertices, other_base, base_anchor, [p_id])
            face.meta["base_edge_split_by"] = "defect_tucked_beta_001"
            inserted_base.append(face.id)
        elif _has_directed_edge(face.vertices, base_anchor, other_base):
            _replace_face_edge(face.vertices, base_anchor, other_base, [p_id])
            face.meta["base_edge_split_by"] = "defect_tucked_beta_001"
            inserted_base.append(face.id)
    if not replaced_visible:
        raise ValueError(f"failed to replace visible tuck face at {vertex_id}/{base_anchor}/{other_base}")
    if not inserted_base:
        raise ValueError(f"failed to insert base point {p_id} into adjacent base face")

    hidden_face_id = "f_tuck_beta_dart"
    out.faces.append(
        Face(
            hidden_face_id,
            [vertex_id, base_anchor, p_id],
            "hidden_tuck_layer",
            {
                "defect": "defect_tucked_beta_001",
                "visible_manifold": False,
                "tuck_side": tuck_side,
                "intentional_overlap": True,
            },
        )
    )

    realized = _angle_deg(coords[base_anchor] - t, coords[p_id] - t)
    out.topology.setdefault("tuck_constraints", []).append(
        {
            "id": "tuck_beta_001",
            "type": "tucked_beta_dart",
            "defect": "defect_tucked_beta_001",
            "vertex": vertex_id,
            "base_hinge": base_hinge_id,
            "tuck_polygon": [vertex_id, base_anchor, p_id],
            "seam_legs": [anchor_leg.id, tuck_leg_id],
            "paired_seam_label": "TUCK A",
            "realized_beta_deg": realized,
            "seam_closure": seam_closure,
            "fabrication_instruction": "Fold TUCK A triangle to the underside along the base hinge; align and glue seam legs. Do not cut the base.",
        }
    )
    out.topology.setdefault("layer_order", []).append(
        {
            "id": "layer_order_tuck_beta_001",
            "scope": "intentional_tuck_overlap",
            "polygon": [vertex_id, base_anchor, p_id],
            "layer": "below" if tuck_side == "underside" else "above",
            "relative_to": "main_sheet",
        }
    )
    edge_ids = [edge.id for edge in incident] + [base_hinge_id, tuck_leg_id]
    out.semantics.setdefault("regions", []).append(
        {"id": region_id, "role": "lock_region", "vertices": [vertex_id], "edges": edge_ids, "faces": _faces_at(out, vertex_id)}
    )
    out.semantics.setdefault("defects", []).append(
        {
            "id": "defect_tucked_beta_001",
            "type": "beta_tuck",
            "vertex": vertex_id,
            "beta_deg": beta_deg,
            "realized_beta_deg": realized,
            "implementation": "tucked_beta_defect",
            "target_state": "deployed",
            "realization": {
                "method": "tucked_beta_defect",
                "base_edge": list(base_edge),
                "base_anchor": base_anchor,
                "base_point": p_id,
                "base_is_cut": False,
                "base_is_fold_hinge": True,
                "tuck_polygon": [vertex_id, base_anchor, p_id],
                "tuck_constraint": "tuck_beta_001",
                "layer_order": "layer_order_tuck_beta_001",
                "effective_sector_sum_deg": round(360.0 - realized, 9),
                "sidecar_metadata_only": False,
                "diagnostics_must_use_visible_manifold": True,
            },
        }
    )
    out.operators.append(
        {
            "op": "add_tucked_beta_defect",
            "params": {
                "vertex": vertex_id,
                "beta_deg": beta_deg,
                "base_edge": list(base_edge),
                "base_anchor": base_anchor,
                "base_point_policy": base_point_policy,
                "tuck_side": tuck_side,
                "seam_closure": seam_closure,
                "target_state": "deployed",
                "region_id": region_id,
            },
            "diagnostics_ref": "diagnostics.steps.2",
        }
    )
    return out


def add_ptd(
    design: Design,
    *,
    vertex_id: str,
    polarity: str = "invert_local_mv",
    radius: str = "one_ring",
    region_id: str = "lock_001",
) -> Design:
    if polarity not in {"invert_local_mv", "pop_up", "pop_down"}:
        raise ValueError(f"unsupported PTD polarity {polarity!r}")
    if radius != "one_ring":
        raise ValueError(f"unsupported PTD radius {radius!r}")

    out = design.copy(design_id=f"{design.design_id}_ptd", title="Miura sheet with pop-through defect")
    incident = [edge for edge in out.incident_edges(vertex_id) if edge.assignment in {"M", "V"}]
    if len(incident) < 4:
        raise ValueError(f"PTD target needs >=4 incident M/V manufacturing creases, got {len(incident)} at {vertex_id}")

    affected_edges = []
    assignment_flips = []
    for edge in incident:
        before = edge.assignment
        after = "V" if before == "M" else "M"
        edge.assignment = after
        edge.target_fold_angle_deg = 180.0 if after == "V" else -180.0
        edge.meta["ptd_defect"] = "defect_ptd_001"
        edge.meta["baseline_assignment"] = before
        edge.meta["ptd_assignment"] = after
        affected_edges.append(edge.id)
        assignment_flips.append({"edge": edge.id, "baseline": before, "ptd": after})

    affected_faces = _faces_at(out, vertex_id)
    out.topology.setdefault("ptd_constraints", []).append(
        {
            "id": "ptd_001",
            "type": "pop_through_defect",
            "defect": "defect_ptd_001",
            "vertex": vertex_id,
            "affected_edges": affected_edges,
            "affected_faces": affected_faces,
            "polarity": polarity,
            "radius": radius,
            "fabrication_instruction": "PTD A: pop this vertex through after precreasing. Do not cut or tape.",
        }
    )
    out.semantics.setdefault("regions", []).append(
        {"id": region_id, "role": "lock_region", "vertices": [vertex_id], "edges": affected_edges, "faces": affected_faces}
    )
    out.semantics.setdefault("defects", []).append(
        {
            "id": "defect_ptd_001",
            "type": "ptd",
            "vertex": vertex_id,
            "polarity": polarity,
            "radius": radius,
            "implementation": "pop_through_defect",
            "target_state": "deployed",
            "realization": {
                "method": "pop_through_defect",
                "angle_deficit_deg": 0.0,
                "effective_sector_sum_deg": None,
                "creates_cone_point": False,
                "requires_cut": False,
                "requires_glue_or_tape": False,
                "affected_edges": affected_edges,
                "affected_faces": affected_faces,
                "assignment_flips": assignment_flips,
                "coordinate_delta": {},
                "face_topology_delta": {},
            },
        }
    )
    out.operators.append(
        {
            "op": "add_ptd",
            "params": {
                "vertex": vertex_id,
                "polarity": polarity,
                "radius": radius,
                "target_state": "deployed",
                "region_id": region_id,
            },
            "diagnostics_ref": "diagnostics.steps.2",
        }
    )
    return out


def _find_edge_between(design: Design, a: str, b: str) -> Edge:
    key = tuple(sorted((a, b)))
    for edge in design.edges:
        if edge.key() == key:
            return edge
    raise ValueError(f"missing edge between {a} and {b}")


def _assert_wedge_join_boundary_darts(design: Design) -> None:
    coords = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") != "wedge_join":
            continue
        if weld.get("cut_topology") != "boundary_dart":
            raise ValueError(f"wedge_join {weld.get('id')} must be a boundary_dart, got {weld.get('cut_topology')!r}")
        vertex_id = str(weld.get("vertex"))
        edge_a = design.edge(str(weld["edge_a"]))
        edge_b = design.edge(str(weld["edge_b"]))
        if vertex_id not in edge_a.vertices or vertex_id not in edge_b.vertices:
            raise ValueError(f"wedge_join {weld.get('id')} cut edges must share defect vertex {vertex_id}")
        endpoints = [
            edge_a.vertices[1] if edge_a.vertices[0] == vertex_id else edge_a.vertices[0],
            edge_b.vertices[1] if edge_b.vertices[0] == vertex_id else edge_b.vertices[0],
        ]
        if list(weld.get("opposite_endpoints", [])) != endpoints:
            raise ValueError(f"wedge_join {weld.get('id')} opposite_endpoints do not match cut-edge terminals")
        if _find_edge_between_or_none(design, endpoints[0], endpoints[1]) is not None:
            raise ValueError(f"wedge_join {weld.get('id')} leaves an internal wedge tip/base edge between terminals")
        for endpoint in endpoints:
            meta = design.vertex(endpoint).meta
            if meta.get("cut_path_terminal") != "boundary":
                raise ValueError(f"wedge_join {weld.get('id')} endpoint {endpoint} is not marked as a boundary terminal")
            incident_boundary = [
                edge
                for edge in design.edges
                if endpoint in edge.vertices
                and edge.id not in {edge_a.id, edge_b.id}
                and edge.assignment in {"B", "C"}
                and not edge.is_manufacturing_crease
                and not edge.is_simulation_hinge
                and not set(edge.vertices) == set(endpoints)
            ]
            if not incident_boundary:
                raise ValueError(f"wedge_join {weld.get('id')} endpoint {endpoint} is not on a material boundary edge")
        len_a = float(np.linalg.norm(coords[edge_a.vertices[0]] - coords[edge_a.vertices[1]]))
        len_b = float(np.linalg.norm(coords[edge_b.vertices[0]] - coords[edge_b.vertices[1]]))
        if abs(len_a - len_b) > 1.0e-6:
            raise ValueError(f"wedge_join {weld.get('id')} cut lengths differ: {len_a:.9g} vs {len_b:.9g}")


def _find_edge_between_or_none(design: Design, a: str, b: str) -> Edge | None:
    key = tuple(sorted((a, b)))
    for edge in design.edges:
        if edge.key() == key:
            return edge
    return None


def _angle_deg(a: np.ndarray, b: np.ndarray) -> float:
    denom = max(float(np.linalg.norm(a) * np.linalg.norm(b)), 1e-12)
    cosang = float(np.dot(a, b) / denom)
    return math.degrees(math.acos(max(-1.0, min(1.0, cosang))))


def _has_directed_edge(vertices: list[str], a: str, b: str) -> bool:
    return any(x == a and y == b for x, y in zip(vertices, vertices[1:] + vertices[:1]))


def _replace_face_edge(vertices: list[str], a: str, b: str, inserts: list[str]) -> bool:
    for idx, (x, y) in enumerate(zip(vertices, vertices[1:] + vertices[:1])):
        if x != a or y != b:
            continue
        insert_at = idx + 1
        vertices[insert_at:insert_at] = inserts
        return True
    return False


def _sector_angles_deg(design: Design, vertex_id: str) -> list[float]:
    coords = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}
    center = coords[vertex_id]
    dirs = []
    for edge in design.incident_edges(vertex_id):
        other = edge.vertices[1] if edge.vertices[0] == vertex_id else edge.vertices[0]
        d = coords[other] - center
        dirs.append(math.atan2(d[1], d[0]))
    dirs.sort()
    angles = []
    for a0, a1 in zip(dirs, dirs[1:] + [dirs[0] + 2 * math.pi]):
        angles.append(math.degrees(a1 - a0))
    return angles


def _faces_at(design: Design, vertex_id: str) -> list[str]:
    return [face.id for face in design.faces if vertex_id in face.vertices]


def triangulate_faces(design: Design, *, policy: str = "simulation_shortest_diagonal") -> Design:
    out = design.copy()
    coords = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in out.vertices}
    existing = {edge.key() for edge in out.edges}
    new_faces: list[Face] = []
    panel_index = 0
    for face in out.faces:
        if len(face.vertices) != 4:
            new_faces.append(face)
            continue
        v0, v1, v2, v3 = face.vertices
        preferred = face.meta.get("preferred_panel_diagonal")
        preferred_key = None
        if isinstance(preferred, list) and len(preferred) == 2 and set(preferred) <= set(face.vertices):
            preferred_key = tuple(sorted((str(preferred[0]), str(preferred[1]))))
        d02 = float(np.linalg.norm(coords[v0] - coords[v2]))
        d13 = float(np.linalg.norm(coords[v1] - coords[v3]))
        if preferred_key == tuple(sorted((v0, v2))):
            diag = (v0, v2)
            tris = [[v0, v1, v2], [v0, v2, v3]]
        elif preferred_key == tuple(sorted((v1, v3))):
            diag = (v1, v3)
            tris = [[v0, v1, v3], [v1, v2, v3]]
        elif policy == "simulation_shortest_diagonal":
            if d13 < d02:
                diag = (v1, v3)
                tris = [[v0, v1, v3], [v1, v2, v3]]
            else:
                diag = (v0, v2)
                tris = [[v0, v1, v2], [v0, v2, v3]]
        elif policy in {"simulation_opposite_shortest_diagonal", "simulation_longest_diagonal"}:
            if d13 < d02:
                diag = (v0, v2)
                tris = [[v0, v1, v2], [v0, v2, v3]]
            else:
                diag = (v1, v3)
                tris = [[v0, v1, v3], [v1, v2, v3]]
        else:
            raise ValueError(f"unknown triangulation policy: {policy!r}")
        if tuple(sorted(diag)) not in existing:
            edge = Edge(
                id=_edge_id("e_panel", panel_index),
                vertices=diag,
                assignment="F",
                target_fold_angle_deg=0.0,
                role="simulation_panel_hinge",
                is_manufacturing_crease=False,
                is_simulation_hinge=True,
                k_crease=0.7,
                k_panel=0.7,
                meta={
                    "source_face": face.id,
                    "stiffness_role": "panel_hinge",
                    "diagonal_rule": face.meta.get("preferred_panel_diagonal_rule", policy),
                },
            )
            out.edges.append(edge)
            existing.add(tuple(sorted(diag)))
            panel_index += 1
        new_faces.extend(
            [
                Face(f"{face.id}_t0", tris[0], face.role, {"triangulated_from": face.id}),
                Face(f"{face.id}_t1", tris[1], face.role, {"triangulated_from": face.id}),
            ]
        )
    out.faces = new_faces
    out.materials.setdefault("edge_overrides", []).extend(
        [
            {
                "edge": edge.id,
                "is_manufacturing_crease": False,
                "is_simulation_hinge": True,
                "stiffness_role": "panel_hinge",
                "k_crease": edge.k_crease,
                "k_panel": edge.k_panel,
            }
            for edge in out.edges
            if edge.role == "simulation_panel_hinge"
        ]
    )
    out.operators.append(
        {
            "op": "triangulate_faces",
            "params": {
                "policy": policy,
                "physical_crease": False,
                "simulation_hinge": True,
                "stiffness_role": "panel_hinge",
            },
            "diagnostics_ref": "diagnostics.steps.3",
        }
    )
    return out


def assign_mv(design: Design, *, strategy: str = "miura_standard_with_defect") -> Design:
    out = design.copy()
    intentional = {
        defect["vertex"]
        for defect in out.semantics.get("defects", [])
        if defect.get("type") in {"beta", "beta_tuck", "ptd"}
    }
    for edge in out.edges:
        if edge.assignment == "M":
            edge.target_fold_angle_deg = -180.0
        elif edge.assignment == "V":
            edge.target_fold_angle_deg = 180.0
        elif edge.assignment in {"B", "C"}:
            edge.target_fold_angle_deg = 0.0
        else:
            edge.assignment = "F"
            edge.target_fold_angle_deg = 0.0
    out.semantics["intentional_non_flat_foldable_vertices"] = sorted(intentional)
    out.operators.append(
        {"op": "assign_mv", "params": {"strategy": strategy}, "diagnostics_ref": "diagnostics.steps.4"}
    )
    return out
