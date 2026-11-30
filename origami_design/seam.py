"""Global seam operator: first-class edge identification for the typed model.

A seam identifies two equal-length boundary edge chains (isometric gluing),
generalizing the local ``wedge_join`` weld of ``add_beta_defect`` to a global
identification (sheet left/right edges -> cylinder, fan halves -> cone).  The
seam lives in ``topology.weld_pairs[]`` as a ``type: "seam"`` record whose
``vertex_pairs`` is the authoritative identification; the bar-and-hinge
compile (scripts/compile_to_bar_hinge.py) lowers it to solver node weld pairs.

Design memo: md/DESIGN_seam_operator.md
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from .model import Design, Edge, Face, Vertex, default_materials


class SeamError(ValueError):
    """Loud failure for seam invariant violations."""


def _coords(design: Design) -> dict[str, np.ndarray]:
    return {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}


def _edge_by_key(design: Design) -> dict[tuple[str, str], Edge]:
    return {edge.key(): edge for edge in design.edges}


def _face_count_per_edge(design: Design) -> dict[tuple[str, str], int]:
    counts: dict[tuple[str, str], int] = {}
    for face in design.faces:
        ring = list(face.vertices)
        for a, b in zip(ring, ring[1:] + ring[:1]):
            key = tuple(sorted((a, b)))
            counts[key] = counts.get(key, 0) + 1
    return counts


def _welded_vertex_ids(design: Design) -> set[str]:
    seen: set[str] = set()
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") == "seam":
            for a, b in weld.get("vertex_pairs", []):
                seen.add(a)
                seen.add(b)
        elif weld.get("type") == "wedge_join":
            seen.update(weld.get("opposite_endpoints", []))
    return seen


def weld_vertex_pairs(design: Design) -> list[tuple[str, str]]:
    """All vertex identifications implied by topology.weld_pairs (seam + wedge_join)."""
    pairs: list[tuple[str, str]] = []
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") == "seam":
            pairs.extend((str(a), str(b)) for a, b in weld.get("vertex_pairs", []))
        elif weld.get("type") == "wedge_join":
            endpoints = weld.get("opposite_endpoints", [])
            if len(endpoints) == 2:
                pairs.append((str(endpoints[0]), str(endpoints[1])))
    return pairs


def euler_characteristic(design: Design, *, apply_welds: bool = True) -> int:
    """Euler characteristic of the (optionally weld-quotiented) cell complex.

    Coordinates are never consulted: V' from union-find over weld vertex
    identifications, E' from distinct canonical edge keys (self-loops dropped),
    F' = face count.  Disk sheet -> 1, cylinder -> 0, sphere -> 2.
    """
    parent: dict[str, str] = {vertex.id: vertex.id for vertex in design.vertices}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    if apply_welds:
        for a, b in weld_vertex_pairs(design):
            ra, rb = find(a), find(b)
            if ra != rb:
                parent[rb] = ra

    v_count = len({find(vertex.id) for vertex in design.vertices})
    edge_keys = set()
    for edge in design.edges:
        a, b = find(edge.vertices[0]), find(edge.vertices[1])
        if a == b:
            continue
        edge_keys.add((a, b) if a < b else (b, a))
    return v_count - len(edge_keys) + len(design.faces)


def _resolve_chain_edges(design: Design, chain: list[str], label: str) -> list[Edge]:
    edges_by_key = _edge_by_key(design)
    face_counts = _face_count_per_edge(design)
    out: list[Edge] = []
    for a, b in zip(chain, chain[1:]):
        key = tuple(sorted((a, b)))
        edge = edges_by_key.get(key)
        if edge is None:
            raise SeamError(f"seam chain {label}: no edge between {a} and {b}")
        if edge.assignment not in {"B", "C"}:
            raise SeamError(
                f"seam chain {label}: edge {edge.id} ({a}-{b}) has assignment "
                f"{edge.assignment!r}; seams may only join free boundary/cut edges"
            )
        if face_counts.get(key, 0) > 1:
            raise SeamError(
                f"seam chain {label}: edge {edge.id} ({a}-{b}) borders "
                f"{face_counts[key]} faces; not a free boundary edge"
            )
        out.append(edge)
    return out


def add_seam(
    design: Design,
    *,
    chain_a: list[str],
    chain_b: list[str],
    seam_id: str = "seam_001",
    join_label: str = "S1",
    joined_assignment: str | list[str] | None = "F",
    joined_fold_angle_deg: float | list[float] | None = None,
    length_tol: float = 1.0e-6,
) -> Design:
    """Identify boundary chain_a with chain_b (chain_a[i] <-> chain_b[i]).

    Returns a modified copy.  Raises SeamError on any invariant violation
    (shape, boundary-ness, isometry, interference with existing welds); checks
    the quotient Euler characteristic against the combinatorial expectation.
    """
    n = len(chain_a)
    if n != len(chain_b):
        raise SeamError(f"seam chains differ in length: {n} vs {len(chain_b)}")
    if n < 2:
        raise SeamError(f"seam chains need >=2 vertices, got {n}")
    if len(set(chain_a)) != n or len(set(chain_b)) != n:
        raise SeamError("seam chains must not repeat vertices")
    overlap = set(chain_a) & set(chain_b)
    if overlap:
        raise SeamError(f"seam chains overlap (self-identification): {sorted(overlap)}")

    out = design.copy()
    known = {vertex.id for vertex in out.vertices}
    missing = [v for v in chain_a + chain_b if v not in known]
    if missing:
        raise SeamError(f"seam chains reference unknown vertices: {missing}")

    already_welded = _welded_vertex_ids(out) & (set(chain_a) | set(chain_b))
    if already_welded:
        raise SeamError(
            f"seam chains touch vertices already in another weld record: {sorted(already_welded)}"
        )

    edges_a = _resolve_chain_edges(out, chain_a, "A")
    edges_b = _resolve_chain_edges(out, chain_b, "B")

    coords = _coords(out)
    length_mismatches = []
    max_rel_mismatch = 0.0
    for idx, (ea, eb) in enumerate(zip(edges_a, edges_b)):
        la = float(np.linalg.norm(coords[chain_a[idx + 1]] - coords[chain_a[idx]]))
        lb = float(np.linalg.norm(coords[chain_b[idx + 1]] - coords[chain_b[idx]]))
        scale = max(la, lb, 1.0e-12)
        rel = abs(la - lb) / scale
        max_rel_mismatch = max(max_rel_mismatch, rel)
        if rel > length_tol:
            length_mismatches.append(
                {"segment": idx, "edge_a": ea.id, "edge_b": eb.id, "length_a": la, "length_b": lb}
            )
    if length_mismatches:
        raise SeamError(f"seam identification is not isometric: {length_mismatches}")

    if isinstance(joined_assignment, str) or joined_assignment is None:
        assignments = [joined_assignment] * (n - 1)
    else:
        assignments = list(joined_assignment)
        if len(assignments) != n - 1:
            raise SeamError(
                f"joined_assignment list length {len(assignments)} != segment count {n - 1}"
            )
    if joined_fold_angle_deg is None or isinstance(joined_fold_angle_deg, (int, float)):
        angles: list[float | None] = [
            None if joined_fold_angle_deg is None else float(joined_fold_angle_deg)
        ] * (n - 1)
    else:
        angles = [float(a) for a in joined_fold_angle_deg]
        if len(angles) != n - 1:
            raise SeamError(
                f"joined_fold_angle_deg list length {len(angles)} != segment count {n - 1}"
            )

    default_angle = {"M": -180.0, "V": 180.0, "F": 0.0}
    for idx, (ea, eb) in enumerate(zip(edges_a, edges_b)):
        assignment = assignments[idx]
        for edge, side, partner in ((ea, "a", eb), (eb, "b", ea)):
            edge.role = "seam_joint"
            edge.meta["seam"] = seam_id
            edge.meta["seam_side"] = side
            edge.meta["seam_partner_edge"] = partner.id
            edge.meta["join_label"] = join_label
            if assignment is not None:
                if assignment not in default_angle:
                    raise SeamError(f"unsupported joined_assignment {assignment!r}")
                edge.assignment = assignment
                edge.target_fold_angle_deg = (
                    angles[idx] if angles[idx] is not None else default_angle[assignment]
                )
                edge.is_simulation_hinge = True

    chi_before = euler_characteristic(out, apply_welds=True)
    vertex_pairs = [[a, b] for a, b in zip(chain_a, chain_b)]
    record = {
        "id": seam_id,
        "type": "seam",
        "join_label": join_label,
        "vertex_pairs": vertex_pairs,
        "edge_pairs": [[ea.id, eb.id] for ea, eb in zip(edges_a, edges_b)],
        "chain_a": list(chain_a),
        "chain_b": list(chain_b),
        "joined_assignment": joined_assignment,
        "fabrication_instruction": (
            f"Roll the sheet and tape seam chain {join_label}: join each ▷{join_label} edge "
            f"onto its ◁{join_label} partner edge-to-edge (no overlap)."
        ),
    }
    out.topology.setdefault("weld_pairs", []).append(record)

    chi_after = euler_characteristic(out, apply_welds=True)
    expected_delta = -(n) + (n - 1)  # open chain: V drops by n, E drops by n-1
    if chi_after - chi_before != expected_delta:
        raise SeamError(
            f"seam Euler characteristic mismatch: chi {chi_before} -> {chi_after}, "
            f"expected delta {expected_delta}"
        )

    out.semantics.setdefault("regions", []).append(
        {
            "id": f"region_{seam_id}",
            "role": "seam_region",
            "vertices": list(chain_a) + list(chain_b),
            "edges": [edge.id for edge in edges_a + edges_b],
            "faces": [],
        }
    )
    out.operators.append(
        {
            "op": "add_seam",
            "params": {
                "seam_id": seam_id,
                "join_label": join_label,
                "chain_a": list(chain_a),
                "chain_b": list(chain_b),
                "joined_assignment": joined_assignment,
            },
            "diagnostics": {
                "vertex_pairs": len(vertex_pairs),
                "edge_pairs": n - 1,
                "euler_characteristic_before": chi_before,
                "euler_characteristic_after": chi_after,
                "max_segment_length_rel_mismatch": max_rel_mismatch,
            },
        }
    )
    return out


def cylinder_seam_chains(design: Design) -> tuple[list[str], list[str]]:
    """Left/right boundary vertex chains of a row/col-tagged grid sheet.

    Works for any generator that stores ``row``/``col`` in vertex meta
    (make_miura_sheet, make_corrugated_cylinder_sheet).  chain_a = col 0,
    chain_b = max col, both ordered by row -> cylinderization pairing.
    """
    tagged = [
        (int(vertex.meta["row"]), int(vertex.meta["col"]), vertex.id)
        for vertex in design.vertices
        if "row" in vertex.meta and "col" in vertex.meta
    ]
    if not tagged:
        raise SeamError("design has no row/col-tagged vertices; cannot infer cylinder seam chains")
    max_col = max(col for _, col, _ in tagged)
    chain_a = [vid for row, col, vid in sorted(tagged) if col == 0]
    chain_b = [vid for row, col, vid in sorted(tagged) if col == max_col]
    if len(chain_a) != len(chain_b) or len(chain_a) < 2:
        raise SeamError(
            f"grid boundary chains malformed: |col0|={len(chain_a)}, |col{max_col}|={len(chain_b)}"
        )
    return chain_a, chain_b


def make_corrugated_cylinder_sheet(
    *,
    rows: int = 2,
    cols: int = 6,
    radius: float = 1.6,
    height: float = 2.4,
    corrugation: float = 0.16,
    design_id: str = "corrugated_cylinder_sheet_001",
) -> tuple[Design, dict[str, list[float]], dict[str, list[float]]]:
    """Typed mirror of bar_hinge_static.make_cylindrical_miura_fold.

    Returns (design, folded_embedding, unfolded_embedding).  The design is the
    flat 2D development (unrolled sheet, duplicated seam column at both ends);
    the embeddings map vertex ids to the 3D folded (corrugated cylinder) and
    smooth-cylinder reference coordinates used by the hand-written anchor demo
    (runs/20260611-115207_bar_hinge_static).  Vertex order, face vertex order,
    and M/V assignment parity replicate the original generator so the compiled
    bar network is identical.
    """
    vertices: list[Vertex] = []
    folded: dict[str, list[float]] = {}
    unfolded: dict[str, list[float]] = {}
    circumference = 2.0 * math.pi * radius
    for r in range(rows + 1):
        z = height * r / rows
        for c in range(cols + 1):
            theta = 2.0 * math.pi * c / cols
            ripple = corrugation * ((-1.0) ** (r + c))
            vid = f"v_r{r}_c{c}"
            vertices.append(
                Vertex(vid, (round(circumference * c / cols, 9), round(z, 9)), {"row": r, "col": c})
            )
            folded[vid] = [
                (radius + ripple) * math.cos(theta),
                (radius + ripple) * math.sin(theta),
                z,
            ]
            unfolded[vid] = [radius * math.cos(theta), radius * math.sin(theta), z]

    def vid(r: int, c: int) -> str:
        return f"v_r{r}_c{c}"

    def vindex(r: int, c: int) -> int:
        return r * (cols + 1) + c

    edges: list[Edge] = []
    seen: set[tuple[str, str]] = set()

    def add_edge(va: str, vb: str, assignment: str) -> None:
        key = tuple(sorted((va, vb)))
        if key in seen:
            return
        seen.add(key)
        angle = -55.0 if assignment == "M" else 55.0 if assignment == "V" else 0.0
        boundary = assignment == "B"
        edges.append(
            Edge(
                id=f"e_{len(edges):03d}",
                vertices=(va, vb),
                assignment=assignment,
                target_fold_angle_deg=angle,
                role="boundary_or_cut" if boundary else "soft_hinge",
                is_manufacturing_crease=not boundary,
                is_simulation_hinge=not boundary,
                k_crease=None if boundary else 0.7,
                k_panel=None,
            )
        )

    faces: list[Face] = []
    for r in range(rows):
        for c in range(cols):
            ring = [vid(r, c), vid(r, c + 1), vid(r + 1, c + 1), vid(r + 1, c)]
            indices = [vindex(r, c), vindex(r, c + 1), vindex(r + 1, c + 1), vindex(r + 1, c)]
            faces.append(Face(f"f_r{r}_c{c}", ring))
            for (va, ia), (vb, ib) in zip(
                zip(ring, indices), list(zip(ring, indices))[1:] + [(ring[0], indices[0])]
            ):
                # replicate the anchor generator's assignment rule exactly,
                # including its original-index parity term
                if r in {0, rows - 1} and (ia // (cols + 1)) in {0, rows} and (ib // (cols + 1)) in {0, rows}:
                    assignment = "B"
                else:
                    assignment = "M" if ((r + c + ia + ib) % 2 == 0) else "V"
                add_edge(va, vb, assignment)

    # the duplicated development columns are free boundaries in the flat sheet;
    # the anchor's M/V values on them are restored by add_seam(joined_assignment=...)
    seam_assignments: list[str] = []
    for r in range(rows):
        ia, ib = vindex(r, 0), vindex(r + 1, 0)
        seam_assignments.append("M" if ((r + 0 + ia + ib) % 2 == 0) else "V")
    edge_by_key = {edge.key(): edge for edge in edges}
    for r in range(rows):
        for c in (0, cols):
            edge = edge_by_key[tuple(sorted((vid(r, c), vid(r + 1, c))))]
            edge.assignment = "B"
            edge.target_fold_angle_deg = 0.0
            edge.role = "boundary_or_cut"
            edge.is_manufacturing_crease = False
            edge.is_simulation_hinge = False
            edge.k_crease = None

    params = {
        "rows": rows,
        "cols": cols,
        "radius": radius,
        "height": height,
        "corrugation": corrugation,
    }
    design = Design(
        design_id=design_id,
        title="corrugated cylinder development (typed mirror of the hand-written seam demo)",
        units="mm",
        source={
            "created_by": "agent",
            "base_pattern": {"type": "CorrugatedCylinderSheet", "params": params},
        },
        vertices=vertices,
        edges=edges,
        faces=faces,
        semantics={"regions": [], "defects": [], "selections": []},
        topology={"weld_pairs": []},
        materials=default_materials(),
        operators=[{"op": "CorrugatedCylinderSheet", "params": params}],
    )
    design.semantics["seam_assignment_hint"] = seam_assignments
    return design, folded, unfolded
