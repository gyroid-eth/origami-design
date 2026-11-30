#!/usr/bin/env python3
"""cp_flatfold_project.py — Mode A of the constraint-projection v1 tool.

Project a playground_v1 crease-pattern (flat CP) onto the flat-foldable manifold
by driving each INTERNAL vertex's Kawasaki alternating-angle residual to 0, moving
2D vertex coordinates with a minimal-displacement (Levenberg-Marquardt toward x0)
Gauss-Newton projection. Method = clean implementation of the constraint-residual
projection in Tachi 2010 "Freeform Variations of Origami" (public paper; NO code
from Freeform Origami / Crane is referenced).

The ordinary Kawasaki residual and interior-vertex classification are a faithful port of the
playground's computeVertexDiagnostics()/getVertexFoldabilityLive() (webdemo/
playground.html) so `--check-consistency` reproduces the live diagnostic exactly.

Developability (angle sum = 2pi) is identically satisfied for an unwelded planar
CP. With --weld-pairs, the prospective quotient can expose a slit angle defect,
so both quotient developability and Kawasaki are constrained. Maekawa
(|M-V|=2) is discrete and is NOT optimized — violating vertices are reported only.

Usage:
    cp_flatfold_project.py input.json output.json \
        [--weld-pairs '[[39,1],[35,37]]'] [--pin v_0,v_5] \
        [--keep-boundary-lengths] [--max-disp 0.05] \
        [--tol 0.1] [--max-iter 200] [--mu 1e-2] [--check-consistency] [--quiet]

Exit codes: 0 = converged (max constraint residual < tol); 1 = did NOT converge (loud fail,
prints the worst-residual vertices); 2 = usage / input error.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from dataclasses import dataclass, field, replace

import numpy as np
from scipy.optimize import least_squares

TAU = 2.0 * math.pi


# ─────────────────────────────────────────────────────────────────────────────
# Geometry primitives — byte-for-byte transcription of the playground helpers
# (angleBetween / signedAngleAround / normalizeAngleRad / angleInArcRad /
# uniqueAnglesRad / sectorAnglesFromCorners) so residuals match the live UI.
# ─────────────────────────────────────────────────────────────────────────────
def _angle_between(v0, v1):
    n0 = math.hypot(v0[0], v0[1])
    n1 = math.hypot(v1[0], v1[1])
    if n0 <= 1e-12 or n1 <= 1e-12:
        return 0.0
    dot = (v0[0] * v1[0] + v0[1] * v1[1]) / (n0 * n1)
    return math.acos(max(-1.0, min(1.0, dot))) * 180.0 / math.pi


def _corner_angle_gradients(center, left, right):
    """Closed-form gradient of angle(left-center, right-center), in degrees."""
    u = np.asarray(left, dtype=float) - np.asarray(center, dtype=float)
    v = np.asarray(right, dtype=float) - np.asarray(center, dtype=float)
    nu = float(np.linalg.norm(u))
    nv = float(np.linalg.norm(v))
    if nu <= 1.0e-12 or nv <= 1.0e-12:
        return np.zeros(2), np.zeros(2), np.zeros(2)
    cosine = float(np.clip(np.dot(u, v) / (nu * nv), -1.0, 1.0))
    sine = math.sqrt(max(1.0e-24, 1.0 - cosine * cosine))
    grad_u = -(v / (nu * nv) - cosine * u / (nu * nu)) / sine
    grad_v = -(u / (nu * nv) - cosine * v / (nv * nv)) / sine
    factor = 180.0 / math.pi
    grad_left = factor * grad_u
    grad_right = factor * grad_v
    grad_center = -(grad_left + grad_right)
    return grad_center, grad_left, grad_right


def _signed_angle_around(v):
    return math.atan2(v[1], v[0])


def _norm_rad(value):
    w = value % TAU
    return w + TAU if w < 0 else w


def _angle_in_arc(value, start, end):
    ae = end
    if ae <= start:
        ae += TAU
    av = value
    if av < start:
        av += TAU
    return av >= start - 1e-9 and av < ae - 1e-9


def _unique_angles(values):
    s = sorted(values)
    u = []
    for v in s:
        if not u or abs(v - u[-1]) > 1e-7:
            u.append(v)
    if len(u) > 1 and abs(u[0] + TAU - u[-1]) <= 1e-7:
        u.pop()
    return u


def _sector_angles_from_corners(corners, crease_dirs):
    """Port of sectorAnglesFromCorners: distribute triangle-corner angles into the
    arcs between consecutive crease directions. Falls back to raw corner angles when
    assignment is incomplete (degenerate / non-flat coords)."""
    directions = _unique_angles(crease_dirs)
    if len(directions) < 2:
        return [c["angleDeg"] for c in corners]
    sectors = [0.0] * len(directions)
    assigned = 0
    for c in corners:
        a = _norm_rad(c["order"])
        for i in range(len(directions)):
            if _angle_in_arc(a, directions[i], directions[(i + 1) % len(directions)]):
                sectors[i] += c["angleDeg"]
                assigned += 1
                break
    return sectors if assigned == len(corners) else [c["angleDeg"] for c in corners]


def _sector_corner_groups(corners, crease_dirs):
    """Freeze the playground angular grouping as triangle-corner identities."""
    directions = _unique_angles(crease_dirs)
    if len(directions) < 2:
        return [[row["corner"]] for row in corners]
    groups = [[] for _ in directions]
    assigned = 0
    for row in corners:
        angle = _norm_rad(row["order"])
        for index in range(len(directions)):
            if _angle_in_arc(angle, directions[index], directions[(index + 1) % len(directions)]):
                groups[index].append(row["corner"])
                assigned += 1
                break
    return groups if assigned == len(corners) else [[row["corner"]] for row in corners]


# ─────────────────────────────────────────────────────────────────────────────
# Pattern model
# ─────────────────────────────────────────────────────────────────────────────
@dataclass
class Pattern:
    payload: dict
    nodes: list
    node_by_id: dict
    canonical_nodes: dict            # ci -> representative node dict
    dup_counts: dict                 # ci -> #pre-weld copies
    incident: dict                   # ci -> [edge dict, ...]
    edges: list
    triangles: list                  # canonical-index faces (may be [])
    pos: dict = field(default_factory=dict)   # ci -> np.array([x, y]) (live)

    def dev_of(self, ci):
        return self.pos[ci]


def _triangles_from_payload(payload):
    """Prefer model.triangles (canonical numbering) — matches pattern.triangles in
    the playground. faces_vertices is ORIGINAL numbering, so only usable when the
    canonical map is identity (unwelded flat CP)."""
    m = payload.get("model") or {}
    tris = m.get("triangles")
    if isinstance(tris, list) and tris:
        return [list(t) for t in tris if isinstance(t, (list, tuple)) and len(t) >= 3]
    o2c = m.get("original_to_canonical")
    fv = payload.get("faces_vertices")
    if isinstance(fv, list) and fv:
        if isinstance(o2c, list) and o2c:
            return [[o2c[i] for i in t] for t in fv if len(t) >= 3]
        # identity fallback
        return [list(t) for t in fv if len(t) >= 3]
    return []


def build_pattern(payload) -> Pattern:
    nodes = payload.get("nodes") or []
    if not nodes:
        raise ValueError("payload has no `nodes` (need a playground_v1 CP payload)")
    node_by_id = {n["id"]: n for n in nodes}
    canonical_nodes = {}
    dup_counts = {}
    for n in nodes:
        ci = n.get("canonical_index")
        if not isinstance(ci, int):
            continue
        canonical_nodes.setdefault(ci, n)
        dup_counts[ci] = dup_counts.get(ci, 0) + 1
    edges = payload.get("edges") or []
    incident = {}
    for e in edges:
        for vid in e.get("vertices", []):
            nd = node_by_id.get(vid)
            if not nd:
                continue
            incident.setdefault(nd["canonical_index"], []).append(e)
    triangles = _triangles_from_payload(payload)
    pat = Pattern(
        payload=payload, nodes=nodes, node_by_id=node_by_id,
        canonical_nodes=canonical_nodes, dup_counts=dup_counts,
        incident=incident, edges=edges, triangles=triangles,
    )
    for ci, node in canonical_nodes.items():
        d = node.get("dev") or node.get("rest3d") or [0.0, 0.0]
        pat.pos[ci] = np.array([float(d[0]), float(d[1])], dtype=float)
    return pat


# ─────────────────────────────────────────────────────────────────────────────
# Vertex diagnostics — faithful port of computeVertexDiagnostics()
# ─────────────────────────────────────────────────────────────────────────────
@dataclass
class VertexDiag:
    ci: int
    vertex_id: str
    internal: bool
    welded: bool
    boundary: bool
    crease_count: int
    crease_neighbor_ci: list          # canonical index of each crease neighbour
    n_sectors: int
    kawasaki_deg: float | None        # via faithful sectorAnglesFromCorners (=live UI)
    mountain: int
    valley: int
    maekawa_delta: int | None         # |M-V|-2 (None if unknown assignment)
    developability_deg: float | None = None
    member_ci: tuple = ()
    weld_affected: bool = False
    sector_drop: dict = field(default_factory=dict)
    sector_corners: tuple = ()


def _crease_neighbor_cis(pat: Pattern, ci: int):
    """Canonical index of the far endpoint of each incident CREASE edge, in payload
    order (matches computeVertexDiagnostics.creaseEdges ordering)."""
    out = []
    node = pat.canonical_nodes[ci]
    for e in pat.incident.get(ci, []):
        if e.get("role") != "crease":
            continue
        other_id = None
        for vid in e.get("vertices", []):
            ep = pat.node_by_id.get(vid)
            if ep and ep["canonical_index"] != ci:
                other_id = vid
                break
        if other_id is None:
            continue
        other = pat.node_by_id.get(other_id)
        out.append(other["canonical_index"])
    return out


def _crease_dirs(pat: Pattern, ci: int, neighbor_cis):
    node_xy = pat.pos[ci]
    dirs = []
    for nci in neighbor_cis:
        vec = pat.pos[nci] - node_xy
        if math.hypot(vec[0], vec[1]) <= 1e-12:
            continue
        dirs.append(_norm_rad(_signed_angle_around(vec)))
    return dirs


def _corner_rows(pat: Pattern):
    rows = {}
    for face in pat.triangles:
        if len(face) < 3:
            continue
        for i in range(3):
            c = pat.canonical_nodes.get(face[i])
            left = pat.canonical_nodes.get(face[(i + 1) % 3])
            right = pat.canonical_nodes.get(face[(i + 2) % 3])
            if not (c and left and right):
                continue
            pc = pat.pos[c["canonical_index"]]
            pl = pat.pos[left["canonical_index"]]
            pr = pat.pos[right["canonical_index"]]
            v0 = [pl[0] - pc[0], pl[1] - pc[1]]
            v1 = [pr[0] - pc[0], pr[1] - pc[1]]
            bis = [v0[0] + v1[0], v0[1] + v1[1]]
            order = _signed_angle_around(bis if math.hypot(bis[0], bis[1]) > 1e-12 else v0)
            rows.setdefault(c["canonical_index"], []).append(
                {"angleDeg": _angle_between(v0, v1), "order": order,
                 "corner": (c["canonical_index"], left["canonical_index"],
                            right["canonical_index"])})
    return rows


def compute_diagnostics(pat: Pattern) -> dict:
    """Return {ci: VertexDiag}. kawasaki_deg uses the faithful corner-sector port
    (identical to the live playground diagnostic) when triangles are present."""
    corner_rows = _corner_rows(pat)
    out = {}
    for ci, node in pat.canonical_nodes.items():
        edges_i = pat.incident.get(ci, [])
        crease_edges = [e for e in edges_i if e.get("role") == "crease"]
        has_boundary = any(e.get("role") in ("boundary", "seam") for e in edges_i)
        welded = pat.dup_counts.get(ci, 0) > 1
        internal = (not has_boundary) and (not welded) and len(crease_edges) >= 2
        neighbor_cis = _crease_neighbor_cis(pat, ci)
        crease_dirs = _crease_dirs(pat, ci, neighbor_cis)

        assignments = [e.get("assignment") for e in crease_edges if e.get("assignment")]
        known_mv = len(assignments) == len(crease_edges) and all(a in ("M", "V") for a in assignments)
        mountain = sum(1 for a in assignments if a == "M")
        valley = sum(1 for a in assignments if a == "V")
        maekawa_delta = (abs(mountain - valley) - 2) if known_mv else None

        corners = sorted(corner_rows.get(ci, []), key=lambda r: r["order"])
        sectors = _sector_angles_from_corners(corners, crease_dirs) if corners else []
        sector_corners = _sector_corner_groups(corners, crease_dirs) if corners else []
        kaw = None
        if internal and len(sectors) >= 4 and len(sectors) % 2 == 0:
            even = sum(v for i, v in enumerate(sectors) if i % 2 == 0)
            odd = sum(v for i, v in enumerate(sectors) if i % 2 == 1)
            kaw = even - odd
        elif internal and not corners:
            # No triangulation available: use the gap formula directly (identical to
            # the sector port on a valid flat CP — see kawasaki_gap()).
            kaw = _kawasaki_gap_from_dirs(crease_dirs)

        out[ci] = VertexDiag(
            ci=ci, vertex_id=node.get("id", f"v_{ci}"), internal=internal,
            welded=welded, boundary=has_boundary, crease_count=len(crease_edges),
            crease_neighbor_ci=neighbor_cis, n_sectors=len(sectors),
            kawasaki_deg=kaw, mountain=mountain, valley=valley,
            maekawa_delta=maekawa_delta,
            developability_deg=(sum(v["angleDeg"] for v in corners) - 360.0)
            if internal and corners else None,
            member_ci=(ci,),
            sector_corners=tuple(tuple(group) for group in sector_corners),
        )
    return out


def _union_groups(indices, weld_pairs):
    parent = {int(i): int(i) for i in indices}

    def find(value):
        root = value
        while parent[root] != root:
            root = parent[root]
        while parent[value] != value:
            nxt = parent[value]
            parent[value] = root
            value = nxt
        return root

    for left, right in weld_pairs:
        if left not in parent or right not in parent:
            raise ValueError(f"weld pair ({left}, {right}) references an unknown node")
        a, b = find(left), find(right)
        if a != b:
            parent[b] = a

    groups = {}
    for value in parent:
        groups.setdefault(find(value), []).append(value)
    return find, groups


def compute_weld_diagnostics(pat: Pattern, weld_pairs, template=None) -> dict:
    """Diagnostics on the quotient topology created by prospective welds.

    The input remains the *pre-weld flat CP*. Boundary edges that become duplicate
    edges after node identification form one seam crease. Triangle corner angles
    are still measured at their original pre-weld nodes, which removes the slit
    wedge from the fused sector fan without inventing a projected weld coordinate.

    At a weld-affected interior vertex we enforce both Tachi's developability
    equation (sum(theta)-360=0) and Kawasaki's alternating-angle equation. The
    former is the +/-10 degree defect in the earwig slit; a planar CP without a
    prospective weld satisfies it identically and uses compute_diagnostics().
    """
    find, groups = _union_groups(pat.canonical_nodes, weld_pairs)
    edge_groups = {}
    for edge in pat.edges:
        endpoints = []
        for vertex_id in edge.get("vertices", []):
            node = pat.node_by_id.get(vertex_id)
            if node is not None:
                endpoints.append(node["canonical_index"])
        if len(endpoints) != 2:
            continue
        key = tuple(sorted((find(endpoints[0]), find(endpoints[1]))))
        if key[0] == key[1]:
            continue
        edge_groups.setdefault(key, []).append(edge)

    seam_keys = {
        key for key, edges in edge_groups.items()
        if sum(edge.get("role") in ("boundary", "seam") for edge in edges) >= 2
    }
    corner_rows = _corner_rows(pat)
    out = {}
    for root, members in groups.items():
        incident_groups = [(key, edges) for key, edges in edge_groups.items() if root in key]
        boundary = any(
            key not in seam_keys
            and any(edge.get("role") in ("boundary", "seam") for edge in edges)
            for key, edges in incident_groups
        )
        crease_groups = [
            (key, edges) for key, edges in incident_groups
            if key in seam_keys or any(edge.get("role") == "crease" for edge in edges)
        ]
        weld_affected = len(members) > 1 or any(key in seam_keys for key, _ in incident_groups)
        internal = (not boundary) and len(crease_groups) >= 2

        sector_drop = {}
        sector_corners = []
        if template is not None and root in template and template[root].sector_corners:
            sector_corners = [list(group) for group in template[root].sector_corners]
        else:
            for ci in members:
                directions = []
                for _key, edges in crease_groups:
                    for edge in edges:
                        endpoints = [
                            pat.node_by_id[vertex_id]["canonical_index"]
                            for vertex_id in edge.get("vertices", [])
                            if vertex_id in pat.node_by_id
                        ]
                        if len(endpoints) != 2 or ci not in endpoints:
                            continue
                        other = endpoints[1] if endpoints[0] == ci else endpoints[0]
                        vector = pat.pos[other] - pat.pos[ci]
                        if np.linalg.norm(vector) > 1.0e-12:
                            directions.append(_norm_rad(math.atan2(vector[1], vector[0])))
                rows = sorted(corner_rows.get(ci, []), key=lambda row: row["order"])
                unique_dirs = _unique_angles(directions)
                groups_here = [[] for _ in unique_dirs]
                for row in rows:
                    angle = _norm_rad(row["order"])
                    for index in range(len(unique_dirs)):
                        if _angle_in_arc(angle, unique_dirs[index],
                                         unique_dirs[(index + 1) % len(unique_dirs)]):
                            groups_here[index].append(row["corner"])
                            break
                dropped = {index for index, group in enumerate(groups_here) if not group}
                sector_drop[ci] = tuple(sorted(dropped))
                sector_corners.extend(group for group in groups_here if group)

        sectors = []
        for group in sector_corners:
            value = 0.0
            for center, left, right in group:
                v0 = pat.pos[left] - pat.pos[center]
                v1 = pat.pos[right] - pat.pos[center]
                value += _angle_between(v0, v1)
            sectors.append(value)

        kawasaki = None
        developability = None
        if internal and len(sectors) >= 4 and len(sectors) % 2 == 0:
            kawasaki = sum(sectors[::2]) - sum(sectors[1::2])
            if weld_affected:
                developability = sum(sectors) - 360.0

        assignments = []
        for _key, edges in crease_groups:
            assignment = next(
                (edge.get("assignment") for edge in edges
                 if edge.get("assignment") in ("M", "V")),
                None,
            )
            if assignment is not None:
                assignments.append(assignment)
        known_mv = len(assignments) == len(crease_groups)
        mountain = assignments.count("M")
        valley = assignments.count("V")
        member_ids = [pat.canonical_nodes[ci].get("id", f"v_{ci}") for ci in members]
        out[root] = VertexDiag(
            ci=root,
            vertex_id=member_ids[0] if len(member_ids) == 1
            else "weld(" + ",".join(member_ids) + ")",
            internal=internal,
            welded=len(members) > 1,
            boundary=boundary,
            crease_count=len(crease_groups),
            crease_neighbor_ci=[],
            n_sectors=len(sectors),
            kawasaki_deg=kawasaki,
            mountain=mountain,
            valley=valley,
            maekawa_delta=(abs(mountain - valley) - 2) if known_mv else None,
            developability_deg=developability,
            member_ci=tuple(members),
            weld_affected=weld_affected,
            sector_drop=sector_drop,
            sector_corners=tuple(tuple(group) for group in sector_corners),
        )
    return out


def compute_projection_diagnostics(pat: Pattern, weld_pairs=None, template=None) -> dict:
    return (compute_weld_diagnostics(pat, weld_pairs, template=template)
            if weld_pairs else compute_diagnostics(pat))


def evaluate_weld_template(pat: Pattern, template: dict) -> dict:
    """Fast residual evaluation on a frozen weld-sector combinatorial chart."""
    out = {}
    for ci, diag in template.items():
        if not diag.sector_corners:
            out[ci] = diag
            continue
        sectors = []
        for group in diag.sector_corners:
            value = 0.0
            for center, left, right in group:
                value += _angle_between(
                    pat.pos[left] - pat.pos[center],
                    pat.pos[right] - pat.pos[center],
                )
            sectors.append(value)
        kawasaki = None
        developability = None
        if diag.internal and len(sectors) >= 4 and len(sectors) % 2 == 0:
            kawasaki = sum(sectors[::2]) - sum(sectors[1::2])
            if diag.weld_affected:
                developability = sum(sectors) - 360.0
        out[ci] = replace(
            diag,
            kawasaki_deg=kawasaki,
            developability_deg=developability,
            n_sectors=len(sectors),
        )
    return out


def _kawasaki_gap_from_dirs(crease_dirs):
    """Kawasaki alternating-sum residual (deg) from the raw crease directions of an
    INTERNAL vertex. For a valid flat CP the corners tile the neighbourhood, so the
    sum of triangle-corner angles inside each crease-to-crease arc equals that arc's
    angular width — hence this equals sectorAnglesFromCorners exactly (verified to
    <1e-12 deg on every internal vertex of the earwig CP)."""
    dirs = _unique_angles(crease_dirs)
    n = len(dirs)
    if n < 4 or n % 2 != 0:
        return None
    gaps = [((dirs[(i + 1) % n] - dirs[i]) % TAU) * 180.0 / math.pi for i in range(n)]
    even = sum(g for i, g in enumerate(gaps) if i % 2 == 0)
    odd = sum(g for i, g in enumerate(gaps) if i % 2 == 1)
    return even - odd


# ─────────────────────────────────────────────────────────────────────────────
# Projection solver — Gauss-Newton with LM damping toward x0 (min displacement)
# ─────────────────────────────────────────────────────────────────────────────
@dataclass
class SolveResult:
    converged: bool
    iterations: int
    max_res_before: float
    max_res_after: float
    moved: dict                 # ci -> displacement magnitude
    worst: list                 # [(ci, vertex_id, residual_deg), ...] worst first
    free_ci: list
    max_kawasaki_before: float = 0.0
    max_kawasaki_after: float = 0.0
    max_developability_before: float = 0.0
    max_developability_after: float = 0.0


def _boundary_edges(pat: Pattern, free_boundary_ci: set):
    """Boundary/seam edges whose length we preserve when --keep-boundary-lengths."""
    seen = set()
    out = []
    for e in pat.edges:
        if e.get("role") not in ("boundary", "seam"):
            continue
        vs = e.get("vertices", [])
        if len(vs) != 2:
            continue
        a = pat.node_by_id.get(vs[0])
        b = pat.node_by_id.get(vs[1])
        if not a or not b:
            continue
        ca, cb = a["canonical_index"], b["canonical_index"]
        key = tuple(sorted((ca, cb)))
        if key in seen:
            continue
        seen.add(key)
        out.append((ca, cb))
    return out


def project_flatfoldable(pat: Pattern, diags: dict, *, pins=None,
                         keep_boundary_lengths=False, tol=0.1, max_iter=200,
                         mu=1e-2, max_disp=None, weld_pairs=None,
                         verbose=True) -> SolveResult:
    pins = set(pins or [])
    constraint_rows = []
    for ci, diag in diags.items():
        if not diag.internal:
            continue
        if diag.developability_deg is not None and diag.weld_affected:
            constraint_rows.append((ci, "developability_deg"))
        if diag.kawasaki_deg is not None:
            constraint_rows.append((ci, "kawasaki_deg"))
    constrained_ci = sorted({ci for ci, _kind in constraint_rows})
    free_ci = sorted({member for ci in constrained_ci for member in diags[ci].member_ci
                      if member not in pins})
    # Prospective weld endpoints are boundary nodes in the cut CP but become one
    # quotient vertex. They must be allowed to meet; all unrelated boundary nodes
    # remain fixed unless --keep-boundary-lengths explicitly frees them.
    free_ci = sorted(set(free_ci) | {
        member for pair in (weld_pairs or []) for member in pair if member not in pins
    })

    free_boundary_ci = set()
    boundary_pairs = []
    boundary_len0 = []
    if keep_boundary_lengths:
        # Free the boundary vertices too, but pin their incident edge lengths.
        for ci, d in diags.items():
            if d.boundary:
                free_boundary_ci.update(member for member in d.member_ci if member not in pins)
        free_ci = sorted(set(free_ci) | free_boundary_ci)
        boundary_pairs = _boundary_edges(pat, free_boundary_ci)
        boundary_len0 = [float(np.linalg.norm(pat.pos[a] - pat.pos[b]))
                         for (a, b) in boundary_pairs]

    slot = {ci: i for i, ci in enumerate(free_ci)}
    x0 = np.concatenate([pat.pos[ci] for ci in free_ci]) if free_ci else np.zeros(0)
    scale = _bbox_diag(pat)
    weld_scale = 180.0 / max(scale, 1.0e-12)

    def set_positions(x):
        for ci in free_ci:
            i = slot[ci]
            pat.pos[ci] = x[2 * i:2 * i + 2]

    def enforce_displacement_cap(x):
        """Project each vertex displacement onto its --max-disp disk.

        This makes --max-disp a real feasibility bound, rather than a warning
        emitted after an already-invalid result has been written.
        """
        if max_disp is None:
            return x
        bounded = np.asarray(x, dtype=float).copy().reshape((-1, 2))
        origin = x0.reshape((-1, 2))
        delta = bounded - origin
        lengths = np.linalg.norm(delta, axis=1)
        outside = lengths > max_disp
        if np.any(outside):
            delta[outside] *= (max_disp / lengths[outside])[:, None]
            bounded = origin + delta
        return bounded.reshape(-1)

    def residual(x):
        set_positions(x)
        current = evaluate_weld_template(pat, diags)
        r = []
        for ci, kind in constraint_rows:
            value = getattr(current[ci], kind)
            # A trial step that collapses/reorders a sector fan has left the
            # current topological chart. Give line search a loud finite penalty
            # so it backtracks instead of treating a missing condition as zero.
            r.append(1.0e6 if value is None else float(value))
        for left, right in weld_pairs or []:
            delta = (pat.pos[left] - pat.pos[right]) * weld_scale
            r.extend((float(delta[0]), float(delta[1])))
        if keep_boundary_lengths:
            for (a, b), l0 in zip(boundary_pairs, boundary_len0):
                length = float(np.linalg.norm(pat.pos[a] - pat.pos[b]))
                # deg-scaled so it is commensurate with the Kawasaki residuals
                r.append((length - l0) / max(l0, 1e-9) * 57.29578)
        return np.array(r, dtype=float)

    def maxima(rows):
        kawasaki = max((abs(d.kawasaki_deg) for d in rows.values()
                        if d.internal and d.kawasaki_deg is not None), default=0.0)
        developability = max((abs(d.developability_deg) for d in rows.values()
                              if d.internal and d.weld_affected
                              and d.developability_deg is not None), default=0.0)
        return kawasaki, developability, max(kawasaki, developability)

    max_k_before, max_d_before, max_res_before = maxima(diags)

    if not free_ci:
        return SolveResult(
            converged=max_res_before < tol, iterations=0,
            max_res_before=max_res_before, max_res_after=max_res_before,
            moved={}, worst=_worst_list(diags, constrained_ci),
            free_ci=[],
            max_kawasaki_before=max_k_before, max_kawasaki_after=max_k_before,
            max_developability_before=max_d_before,
            max_developability_after=max_d_before,
        )

    def objective(x):
        constraints = residual(x)
        if mu <= 0:
            return constraints
        # Dimensionless, deliberately weak shape regularization. TRF's
        # pseudoinverse-like step supplies the primary minimum-displacement bias;
        # this term only resolves the remaining null space.
        regularization = (math.sqrt(mu) * 180.0
                          * (x - x0) / max(scale, 1.0e-12))
        return np.concatenate([constraints, regularization])

    def objective_jacobian(x):
        set_positions(x)
        base_rows = len(constraint_rows) + 2 * len(weld_pairs or []) + len(boundary_pairs)
        extra_rows = x.size if mu > 0 else 0
        jac = np.zeros((base_rows + extra_rows, x.size), dtype=float)

        def add_gradient(row, vertex, gradient, coefficient=1.0):
            if vertex not in slot:
                return
            column = 2 * slot[vertex]
            jac[row, column:column + 2] += coefficient * gradient

        for row_index, (ci, kind) in enumerate(constraint_rows):
            diag = diags[ci]
            for sector_index, group in enumerate(diag.sector_corners):
                coefficient = (1.0 if kind == "developability_deg"
                               else (1.0 if sector_index % 2 == 0 else -1.0))
                for center, left, right in group:
                    gradients = _corner_angle_gradients(
                        pat.pos[center], pat.pos[left], pat.pos[right])
                    add_gradient(row_index, center, gradients[0], coefficient)
                    add_gradient(row_index, left, gradients[1], coefficient)
                    add_gradient(row_index, right, gradients[2], coefficient)

        offset = len(constraint_rows)
        for pair_index, (left, right) in enumerate(weld_pairs or []):
            row_x = offset + 2 * pair_index
            row_y = row_x + 1
            add_gradient(row_x, left, np.array([weld_scale, 0.0]))
            add_gradient(row_x, right, np.array([-weld_scale, 0.0]))
            add_gradient(row_y, left, np.array([0.0, weld_scale]))
            add_gradient(row_y, right, np.array([0.0, -weld_scale]))

        offset += 2 * len(weld_pairs or [])
        for boundary_index, ((a, b), l0) in enumerate(zip(boundary_pairs, boundary_len0)):
            delta = pat.pos[a] - pat.pos[b]
            length = float(np.linalg.norm(delta))
            if length <= 1.0e-12:
                continue
            gradient = delta / length * (57.29578 / max(l0, 1.0e-9))
            add_gradient(offset + boundary_index, a, gradient)
            add_gradient(offset + boundary_index, b, -gradient)

        if mu > 0:
            reg = math.sqrt(mu) * 180.0 / max(scale, 1.0e-12)
            jac[base_rows:, :] = reg * np.eye(x.size)
        return jac

    if max_disp is None:
        lower = np.full_like(x0, -np.inf)
        upper = np.full_like(x0, np.inf)
    else:
        # Component bounds keep the trust region local. The exact circular cap is
        # applied once more below and any resulting infeasibility is reported.
        lower = x0 - max_disp
        upper = x0 + max_disp
    method = "trf" if max_disp is not None else "lm"
    optimized = least_squares(
        objective,
        x0,
        method=method,
        jac=objective_jacobian,
        bounds=(lower, upper),
        x_scale="jac",
        ftol=1.0e-12,
        xtol=1.0e-12,
        gtol=1.0e-12,
        max_nfev=max(50, max_iter),
    )
    x = enforce_displacement_cap(optimized.x)
    it = int(optimized.nfev)

    set_positions(x)
    # Recompute the full diagnostic residual (all internal vertices) post-move.
    diags_after = evaluate_weld_template(pat, diags)
    max_k_after, max_d_after, max_res_after = maxima(diags_after)
    moved = {}
    for ci in free_ci:
        i = slot[ci]
        d = float(np.linalg.norm(x[2 * i:2 * i + 2] - x0[2 * i:2 * i + 2]))
        if d > 1e-9:
            moved[ci] = d
    worst = _worst_list(diags_after, constrained_ci)
    converged = max_res_after < tol
    return SolveResult(
        converged=converged, iterations=it, max_res_before=max_res_before,
        max_res_after=max_res_after, moved=moved, worst=worst, free_ci=free_ci,
        max_kawasaki_before=max_k_before, max_kawasaki_after=max_k_after,
        max_developability_before=max_d_before,
        max_developability_after=max_d_after,
    )


def _worst_list(diags, constrained_ci, topn=10):
    rows = []
    for ci in constrained_ci:
        d = diags.get(ci)
        if d is None:
            continue
        if d.weld_affected and d.developability_deg is not None:
            rows.append((ci, f"{d.vertex_id}:developability", d.developability_deg))
        if d.kawasaki_deg is not None:
            rows.append((ci, f"{d.vertex_id}:kawasaki", d.kawasaki_deg))
    rows.sort(key=lambda t: -abs(t[2]))
    return rows[:topn]


# ─────────────────────────────────────────────────────────────────────────────
# Payload write-back
# ─────────────────────────────────────────────────────────────────────────────
def apply_positions_to_payload(pat: Pattern, solve: SolveResult, meta: dict):
    """Write projected 2D coords into every coordinate representation the importer
    may read, and rebuild bar rest lengths from the projected CP.

    The canonical model is the headless worker's authority. Updating only
    ``nodes[].dev`` would make the UI diagnostic look corrected while the solver
    still used the old material geometry, so positions0/original_positions/bars
    are updated together and explicitly flattened to z=0.
    """
    payload = pat.payload
    for node in pat.nodes:
        ci = node.get("canonical_index")
        if ci in pat.pos:
            xy = pat.pos[ci]
            node["dev"] = [float(xy[0]), float(xy[1])]
            node["rest3d"] = [float(xy[0]), float(xy[1]), 0.0]
    m = payload.get("model")
    if isinstance(m, dict):
        o2c = m.get("original_to_canonical")
        p0 = m.get("positions0")
        if isinstance(p0, list):
            for ci, node in pat.canonical_nodes.items():
                if 0 <= ci < len(p0) and isinstance(p0[ci], list) and len(p0[ci]) >= 2:
                    p0[ci][0] = float(pat.pos[ci][0])
                    p0[ci][1] = float(pat.pos[ci][1])
                    if len(p0[ci]) >= 3:
                        p0[ci][2] = 0.0
        op = m.get("original_positions")
        if isinstance(op, list) and isinstance(o2c, list):
            for orig_idx, ci in enumerate(o2c):
                if 0 <= orig_idx < len(op) and ci in pat.pos and len(op[orig_idx]) >= 2:
                    op[orig_idx][0] = float(pat.pos[ci][0])
                    op[orig_idx][1] = float(pat.pos[ci][1])
                    if len(op[orig_idx]) >= 3:
                        op[orig_idx][2] = 0.0
        for bar in m.get("bars") or []:
            i, j = bar.get("i"), bar.get("j")
            if i in pat.pos and j in pat.pos:
                length = float(np.linalg.norm(pat.pos[i] - pat.pos[j]))
                if not math.isfinite(length) or length <= 1.0e-12:
                    raise ValueError(f"projection collapsed model bar ({i}, {j})")
                bar["length0"] = length

    flat_rows = payload.get("x_flat_development")
    if isinstance(flat_rows, list):
        for index, node in enumerate(pat.nodes):
            ci = node.get("canonical_index")
            if index < len(flat_rows) and ci in pat.pos:
                flat_rows[index] = [float(pat.pos[ci][0]), float(pat.pos[ci][1]), 0.0]
    # A realized state belongs to the old material metric. Keeping it would make
    # loadDocument restore stale 3D coordinates on top of the projected bars and
    # can fail before the first flat settle/weld. Geometry projection therefore
    # resets the document to its new flat rest state.
    payload.pop("current_state", None)
    payload.pop("currentState", None)
    payload["default_progress"] = 0.0
    payload["fold_progress"] = 0.0
    payload["rest_angle_scale"] = 0.0
    payload["meta"] = payload.get("meta") or {}
    payload["meta"]["flatfold_projection"] = meta


# ─────────────────────────────────────────────────────────────────────────────
# CLI
# ─────────────────────────────────────────────────────────────────────────────
def _bbox_diag(pat: Pattern):
    pts = np.array(list(pat.pos.values()))
    if pts.size == 0:
        return 1.0
    return float(np.linalg.norm(pts.max(axis=0) - pts.min(axis=0))) or 1.0


def _resolve_node_ref(pat: Pattern, value):
    if isinstance(value, str) and value in pat.node_by_id:
        return pat.node_by_id[value]["canonical_index"]
    try:
        index = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"unknown node reference {value!r}") from exc
    by_original = {
        int(node.get("original_index")): node
        for node in pat.nodes if isinstance(node.get("original_index"), int)
    }
    if index in by_original:
        return by_original[index]["canonical_index"]
    if 0 <= index < len(pat.nodes):
        return pat.nodes[index]["canonical_index"]
    if index in pat.canonical_nodes:
        return index
    raise ValueError(f"unknown node reference {value!r}")


def _parse_weld_pairs(pat: Pattern, raw):
    if not raw:
        return []
    value = json.loads(raw)
    if not isinstance(value, list):
        raise ValueError("--weld-pairs must be a JSON list of two-node pairs")
    pairs = []
    for row in value:
        if not isinstance(row, list) or len(row) != 2:
            raise ValueError("--weld-pairs entries must each contain exactly two nodes")
        left, right = (_resolve_node_ref(pat, row[0]), _resolve_node_ref(pat, row[1]))
        if left == right:
            raise ValueError(f"weld pair {row!r} identifies a node with itself")
        pairs.append((left, right))
    return pairs


def run(args) -> int:
    with open(args.input) as fh:
        payload = json.load(fh)
    if payload.get("schema") != "origami_design_playground_v1":
        raise ValueError("expected schema='origami_design_playground_v1'")
    pat = build_pattern(payload)
    if payload.get("interaction_hints", {}).get("welded_closed") is True \
            or any(count > 1 for count in pat.dup_counts.values()):
        raise ValueError(
            "welded payloads are not valid Mode A inputs because their dev coordinates "
            "are not a flat development; pass the pre-weld flat CP with --weld-pairs"
        )
    weld_pairs = _parse_weld_pairs(pat, args.weld_pairs)
    playground_diags = compute_diagnostics(pat)
    diags = compute_projection_diagnostics(pat, weld_pairs)
    if any(d.internal and d.kawasaki_deg is not None and not d.sector_corners
           for d in diags.values()):
        raise ValueError("projection requires model.triangles or faces_vertices to freeze sector topology")

    internal = [d for d in playground_diags.values()
                if d.internal and d.kawasaki_deg is not None]
    if args.check_consistency:
        # Cross-check the faithful corner-sector residual against the pure gap formula
        # on every internal vertex (must agree — proves the reported diagnostic equals
        # the live playground computeVertexDiagnostics()).
        worst = 0.0
        for d in internal:
            gap = _kawasaki_gap_from_dirs(_crease_dirs(pat, d.ci, d.crease_neighbor_ci))
            if gap is not None:
                worst = max(worst, abs(gap - d.kawasaki_deg))
        print(f"[check] corner-sector vs gap-formula max disagreement: {worst:.3e} deg "
              f"over {len(internal)} internal vertices")
        if worst > 1.0e-6:
            raise ValueError(
                "input dev coordinates are not a consistent planar CP: playground "
                f"corner-sector residual disagrees with crease-ray residual by {worst:.6g} deg"
            )

    if not args.quiet:
        max_k = max((abs(d.kawasaki_deg) for d in diags.values()
                     if d.internal and d.kawasaki_deg is not None), default=0.0)
        max_g = max((abs(d.developability_deg) for d in diags.values()
                     if d.internal and d.weld_affected
                     and d.developability_deg is not None), default=0.0)
        n_viol = sum(
            1 for d in diags.values() if d.internal and (
                (d.kawasaki_deg is not None and abs(d.kawasaki_deg) >= args.tol)
                or (d.weld_affected and d.developability_deg is not None
                    and abs(d.developability_deg) >= args.tol)
            )
        )
        print(f"[before] quotient-internal vertices={sum(d.internal for d in diags.values())} "
              f"max|Kawasaki|={max_k:.4f} deg  max|developability|={max_g:.4f} deg "
              f"violating_vertices(>= {args.tol})={n_viol}")
        # Maekawa is reported, NOT optimized (discrete).
        mk = [d for d in diags.values() if d.internal and d.maekawa_delta not in (None, 0)]
        if mk:
            print(f"[maekawa] {len(mk)} internal vertex(es) violate |M-V|=2 "
                  f"(diagnostic only, not projected): "
                  + ", ".join(f"{d.vertex_id}(M{d.mountain}/V{d.valley})" for d in mk[:8]))

    pins = [p.strip() for p in args.pin.split(",") if p.strip()] if args.pin else []
    # resolve pin vertex ids -> canonical indices
    pin_ci = set()
    for p in pins:
        nd = pat.node_by_id.get(p)
        if nd is not None:
            pin_ci.add(nd["canonical_index"])
        else:
            try:
                pin_ci.add(int(p))
            except ValueError:
                print(f"[warn] pin '{p}' not found as vertex id or canonical index", file=sys.stderr)

    bbox_before = _bbox_diag(pat)
    weld_gap_before = max((float(np.linalg.norm(pat.pos[a] - pat.pos[b]))
                           for a, b in weld_pairs), default=0.0)
    max_disp_units = None
    if args.max_disp is not None:
        if args.max_disp <= 0:
            raise ValueError("--max-disp must be positive")
        max_disp_units = args.max_disp * bbox_before

    solve = project_flatfoldable(
        pat, diags, pins=pin_ci, keep_boundary_lengths=args.keep_boundary_lengths,
        tol=args.tol, max_iter=args.max_iter, mu=args.mu, max_disp=max_disp_units,
        weld_pairs=weld_pairs, verbose=not args.quiet,
    )

    max_moved = max(solve.moved.values(), default=0.0)
    weld_gap_after = max((float(np.linalg.norm(pat.pos[a] - pat.pos[b]))
                          for a, b in weld_pairs), default=0.0)
    bbox = bbox_before
    if not args.quiet:
        print(f"[after]  iterations={solve.iterations} "
              f"max|Kawasaki|={solve.max_kawasaki_after:.4f} deg  "
              f"max|developability|={solve.max_developability_after:.4f} deg  "
              f"moved_vertices={len(solve.moved)}  "
              f"max_disp={max_moved:.4f} ({100*max_moved/bbox:.2f}% of bbox diag)")

    meta = {
        "method": "gauss_newton_lm_projection",
        "reference": "Tachi 2010 Freeform Variations of Origami (paper-only clean impl)",
        "iterations": solve.iterations,
        "max_residual_before_deg": round(solve.max_res_before, 6),
        "max_residual_after_deg": round(solve.max_res_after, 6),
        "max_kawasaki_before_deg": round(solve.max_kawasaki_before, 6),
        "max_kawasaki_after_deg": round(solve.max_kawasaki_after, 6),
        "max_developability_before_deg": round(solve.max_developability_before, 6),
        "max_developability_after_deg": round(solve.max_developability_after, 6),
        "tol_deg": args.tol,
        "moved_vertices": {pat.canonical_nodes[ci].get("id", f"v_{ci}"): round(v, 6)
                           for ci, v in sorted(solve.moved.items(), key=lambda kv: -kv[1])},
        "max_disp": round(max_moved, 6),
        "max_disp_ratio_bbox": round(max_moved / bbox, 6),
        "pins": sorted(pin_ci),
        "keep_boundary_lengths": args.keep_boundary_lengths,
        "weld_pairs": [list(pair) for pair in weld_pairs],
        "max_weld_pair_gap_before": round(weld_gap_before, 9),
        "max_weld_pair_gap_after": round(weld_gap_after, 9),
        "converged": solve.converged,
    }

    if not solve.converged:
        print("\n[FAIL] projection did NOT reach flat-foldable tolerance "
              f"(max constraint residual={solve.max_res_after:.4f} deg >= tol={args.tol}).",
              file=sys.stderr)
        print("Worst-residual internal vertices (after projection):", file=sys.stderr)
        for ci, vid, res in solve.worst:
            print(f"    {vid} (ci={ci}): {res:+.4f} deg", file=sys.stderr)
        print("Likely structurally over-constrained (pins/boundary leave no DOF to "
              "satisfy developability/Kawasaki). Loosen pins, enable --keep-boundary-lengths, or "
              "accept that this CP is not flat-foldable with the fixed vertices.",
              file=sys.stderr)
        # still write output so the partial result is inspectable
        apply_positions_to_payload(pat, solve, meta)
        with open(args.output, "w") as fh:
            json.dump(payload, fh, indent=1)
        return 1

    apply_positions_to_payload(pat, solve, meta)
    with open(args.output, "w") as fh:
        json.dump(payload, fh, indent=1)
    if not args.quiet:
        print(f"[ok] wrote {args.output}")
    return 0


def build_parser():
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("input", help="input playground_v1 CP payload (json)")
    p.add_argument("output", help="output payload with projected coords + meta")
    p.add_argument("--pin", default="", help="comma-separated vertex ids or canonical "
                   "indices to hold fixed (e.g. v_0,v_5)")
    p.add_argument("--weld-pairs", default="",
                   help="JSON node-pair list defining a prospective weld quotient, "
                        "e.g. '[[39,1],[35,37]]'; input must remain pre-weld and flat")
    p.add_argument("--keep-boundary-lengths", action="store_true",
                   help="free boundary vertices but preserve their edge lengths "
                        "(default: boundary fully fixed)")
    p.add_argument("--max-disp", type=float, default=None,
                   help="hard per-vertex displacement cap as a fraction of the input "
                        "bbox diagonal; infeasible caps fail loudly")
    p.add_argument("--tol", type=float, default=0.1,
                   help="convergence tolerance on max|Kawasaki| in deg (default 0.1)")
    p.add_argument("--max-iter", type=int, default=200)
    p.add_argument("--mu", type=float, default=1e-2,
                   help="LM damping toward x0 (larger = smaller displacement, slower "
                        "feasibility; default 1e-2)")
    p.add_argument("--check-consistency", action="store_true",
                   help="assert the corner-sector residual equals the gap formula on "
                        "every internal vertex (playground-diagnostic parity)")
    p.add_argument("--quiet", action="store_true")
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        return run(args)
    except (ValueError, KeyError, json.JSONDecodeError) as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
