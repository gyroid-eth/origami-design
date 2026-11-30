#!/usr/bin/env python3
"""Self-intersection (contact) diagnostics for bar-hinge triangle meshes.

Implements Moller's 1997 fast triangle-triangle intersection test
("A Fast Triangle-Triangle Intersection Test"). Kept independent of
analyze_ab.py / bar_hinge_static.py so it can be imported from headless
tools and tests without pulling in the full analyzer.

Coplanar handling: the reference algorithm's `NEWCOMPUTE_INTERVALS` has a
"triangles are coplanar" branch that requires a dedicated 2D overlap test.
This module intentionally does NOT implement that branch: coplanar (or
near-parallel-plane) triangle pairs are reported as non-intersecting. This
is deliberate for the origami use case, where flat/near-flat states put many
facets into the same plane and a naive 2D overlap test would produce a flood
of false positives for facets that are merely coplanar, not overlapping.
Genuine coplanar overlaps (e.g. two facets folded flush onto each other)
are a known blind spot -- see count_self_intersections docstring.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

import numpy as np

# Absolute tolerance for snapping small plane-distance / normal-component
# values to exact zero before sign comparisons. Coordinates in this project
# are in "model units" (~O(1-100)), so 1e-9 is far below any physically
# meaningful separation while still comfortably above float64 noise for
# these magnitudes.
DEFAULT_EPS = 1.0e-9


@dataclass(frozen=True)
class PointTriangleDistance:
    distance: float
    closest: np.ndarray
    barycentric: tuple[float, float, float]
    grad_point: np.ndarray
    grad_triangle: np.ndarray


@dataclass(frozen=True)
class SegmentSegmentDistance:
    distance: float
    closest_a: np.ndarray
    closest_b: np.ndarray
    s: float
    t: float
    grad_a0: np.ndarray
    grad_a1: np.ndarray
    grad_b0: np.ndarray
    grad_b1: np.ndarray


@dataclass(frozen=True)
class ContactPenaltyResult:
    energy: float
    gradient: np.ndarray
    active_element_count: int
    active_triangle_pair_count: int
    min_distance: float | None
    active_pairs: list[dict[str, object]]


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


def point_triangle_distance_gradient(
    point: Sequence[float],
    triangle: Sequence[Sequence[float]],
    *,
    eps: float = DEFAULT_EPS,
) -> PointTriangleDistance:
    """Closest point distance from a point to a triangle, with d gradients.

    Gradients are for the distance ``d`` itself, not squared distance.  The
    triangle gradient is distributed to vertices by the closest-point
    barycentric weights.  At exact zero distance the direction is undefined;
    this returns zero gradients rather than inventing a normal.
    """
    p = np.asarray(point, dtype=float)
    a, b, c = (np.asarray(v, dtype=float) for v in triangle)
    ab = b - a
    ac = c - a
    ap = p - a
    d1 = float(np.dot(ab, ap))
    d2 = float(np.dot(ac, ap))
    if d1 <= 0.0 and d2 <= 0.0:
        bary = (1.0, 0.0, 0.0)
    else:
        bp = p - b
        d3 = float(np.dot(ab, bp))
        d4 = float(np.dot(ac, bp))
        if d3 >= 0.0 and d4 <= d3:
            bary = (0.0, 1.0, 0.0)
        else:
            vc = d1 * d4 - d3 * d2
            if vc <= 0.0 and d1 >= 0.0 and d3 <= 0.0:
                denom = max(d1 - d3, eps)
                v = d1 / denom
                bary = (1.0 - v, v, 0.0)
            else:
                cp = p - c
                d5 = float(np.dot(ab, cp))
                d6 = float(np.dot(ac, cp))
                if d6 >= 0.0 and d5 <= d6:
                    bary = (0.0, 0.0, 1.0)
                else:
                    vb = d5 * d2 - d1 * d6
                    if vb <= 0.0 and d2 >= 0.0 and d6 <= 0.0:
                        denom = max(d2 - d6, eps)
                        w = d2 / denom
                        bary = (1.0 - w, 0.0, w)
                    else:
                        va = d3 * d6 - d5 * d4
                        edge_bc = (d4 - d3, d5 - d6)
                        if va <= 0.0 and edge_bc[0] >= 0.0 and edge_bc[1] >= 0.0:
                            denom = max(edge_bc[0] + edge_bc[1], eps)
                            w = edge_bc[0] / denom
                            bary = (0.0, 1.0 - w, w)
                        else:
                            denom = max(va + vb + vc, eps)
                            v = vb / denom
                            w = vc / denom
                            bary = (1.0 - v - w, v, w)
    closest = bary[0] * a + bary[1] * b + bary[2] * c
    diff = p - closest
    distance = float(np.linalg.norm(diff))
    if distance <= eps:
        unit = np.zeros(3, dtype=float)
    else:
        unit = diff / distance
    grad_triangle = np.vstack([-bary[0] * unit, -bary[1] * unit, -bary[2] * unit])
    return PointTriangleDistance(
        distance=distance,
        closest=closest,
        barycentric=(float(bary[0]), float(bary[1]), float(bary[2])),
        grad_point=unit,
        grad_triangle=grad_triangle,
    )


def segment_segment_distance_gradient(
    a0: Sequence[float],
    a1: Sequence[float],
    b0: Sequence[float],
    b1: Sequence[float],
    *,
    eps: float = DEFAULT_EPS,
) -> SegmentSegmentDistance:
    """Closest segment-segment distance, with gradients of ``d``.

    Uses the standard Ericson closest-points case split.  Gradients are a.e.
    valid away from the usual parameter clamp boundaries.
    """
    p1 = np.asarray(a0, dtype=float)
    q1 = np.asarray(a1, dtype=float)
    p2 = np.asarray(b0, dtype=float)
    q2 = np.asarray(b1, dtype=float)
    d1 = q1 - p1
    d2 = q2 - p2
    r = p1 - p2
    a = float(np.dot(d1, d1))
    e = float(np.dot(d2, d2))
    f = float(np.dot(d2, r))

    if a <= eps and e <= eps:
        s = 0.0
        t = 0.0
    elif a <= eps:
        s = 0.0
        t = _clamp01(f / max(e, eps))
    else:
        c = float(np.dot(d1, r))
        if e <= eps:
            t = 0.0
            s = _clamp01(-c / max(a, eps))
        else:
            b = float(np.dot(d1, d2))
            denom = a * e - b * b
            if abs(denom) > eps:
                s = _clamp01((b * f - c * e) / denom)
            else:
                s = 0.0
            tnom = b * s + f
            if tnom < 0.0:
                t = 0.0
                s = _clamp01(-c / max(a, eps))
            elif tnom > e:
                t = 1.0
                s = _clamp01((b - c) / max(a, eps))
            else:
                t = tnom / e
    closest_a = p1 + s * d1
    closest_b = p2 + t * d2
    diff = closest_a - closest_b
    distance = float(np.linalg.norm(diff))
    if distance <= eps:
        unit = np.zeros(3, dtype=float)
    else:
        unit = diff / distance
    return SegmentSegmentDistance(
        distance=distance,
        closest_a=closest_a,
        closest_b=closest_b,
        s=float(s),
        t=float(t),
        grad_a0=(1.0 - s) * unit,
        grad_a1=s * unit,
        grad_b0=-(1.0 - t) * unit,
        grad_b1=-t * unit,
    )


def _compute_intervals(
    vv0: float,
    vv1: float,
    vv2: float,
    d0: float,
    d1: float,
    d2: float,
    d0d1: float,
    d0d2: float,
) -> tuple[float, float] | None:
    """Project the edge(s) crossing the zero-plane onto the D-axis.

    Exactly one vertex is isolated on one side of the plane (the other two
    share the opposite sign, or are exactly on the plane); this returns the
    interval swept by the two crossing edges along the 1-D coordinate
    ``vv*``. Returns None if all three signed distances are zero (the
    triangle lies exactly in the other triangle's plane).
    """
    if d0d1 > 0.0:
        # d0, d1 same sign -> v2 is isolated
        a, b, c = vv2, vv0 - vv2, vv1 - vv2
        x0, x1 = d2 - d0, d2 - d1
        da = d2
    elif d0d2 > 0.0:
        # d0, d2 same sign -> v1 is isolated
        a, b, c = vv1, vv0 - vv1, vv2 - vv1
        x0, x1 = d1 - d0, d1 - d2
        da = d1
    elif d1 * d2 > 0.0 or d0 != 0.0:
        # d1, d2 same sign (or d0 alone is nonzero) -> v0 is isolated
        a, b, c = vv0, vv1 - vv0, vv2 - vv0
        x0, x1 = d0 - d1, d0 - d2
        da = d0
    elif d1 != 0.0:
        a, b, c = vv1, vv0 - vv1, vv2 - vv1
        x0, x1 = d1 - d0, d1 - d2
        da = d1
    elif d2 != 0.0:
        a, b, c = vv2, vv0 - vv2, vv1 - vv2
        x0, x1 = d2 - d0, d2 - d1
        da = d2
    else:
        return None
    isect0 = a + b * da / x0
    isect1 = a + c * da / x1
    return isect0, isect1


def tri_tri_intersect(
    v: Sequence[Sequence[float]],
    u: Sequence[Sequence[float]],
    *,
    eps: float = DEFAULT_EPS,
) -> bool:
    """Return True iff triangles ``v`` and ``u`` (each 3x3 points) intersect.

    Coplanar / parallel-plane triangle pairs are treated as non-intersecting
    (see module docstring).
    """
    v0, v1, v2 = (np.asarray(p, dtype=float) for p in v)
    u0, u1, u2 = (np.asarray(p, dtype=float) for p in u)

    # Plane of U; signed distances of V's vertices to it.
    n2 = np.cross(u1 - u0, u2 - u0)
    d2 = -np.dot(n2, u0)
    du0 = float(np.dot(n2, v0) + d2)
    du1 = float(np.dot(n2, v1) + d2)
    du2 = float(np.dot(n2, v2) + d2)
    if abs(du0) < eps:
        du0 = 0.0
    if abs(du1) < eps:
        du1 = 0.0
    if abs(du2) < eps:
        du2 = 0.0
    du0du1 = du0 * du1
    du0du2 = du0 * du2
    if du0du1 > 0.0 and du0du2 > 0.0:
        # All of V strictly on one side of U's plane.
        return False

    # Plane of V; signed distances of U's vertices to it.
    n1 = np.cross(v1 - v0, v2 - v0)
    d1 = -np.dot(n1, v0)
    dv0 = float(np.dot(n1, u0) + d1)
    dv1 = float(np.dot(n1, u1) + d1)
    dv2 = float(np.dot(n1, u2) + d1)
    if abs(dv0) < eps:
        dv0 = 0.0
    if abs(dv1) < eps:
        dv1 = 0.0
    if abs(dv2) < eps:
        dv2 = 0.0
    dv0dv1 = dv0 * dv1
    dv0dv2 = dv0 * dv2
    if dv0dv1 > 0.0 and dv0dv2 > 0.0:
        # All of U strictly on one side of V's plane.
        return False

    # Direction of the line where the two planes meet; project onto its
    # dominant axis to get a 1-D coordinate for interval comparison.
    d = np.cross(n1, n2)
    max_component = int(np.argmax(np.abs(d)))
    if abs(d[max_component]) < eps:
        # Planes are parallel (coplanar or non-intersecting parallel planes).
        return False

    vp0, vp1, vp2 = v0[max_component], v1[max_component], v2[max_component]
    up0, up1, up2 = u0[max_component], u1[max_component], u2[max_component]

    # V's own crossing interval uses V's projected coords with V's distances
    # to U's plane (du*); U's crossing interval uses U's projected coords
    # with U's distances to V's plane (dv*).
    isect_v = _compute_intervals(vp0, vp1, vp2, du0, du1, du2, du0du1, du0du2)
    if isect_v is None:
        return False
    isect_u = _compute_intervals(up0, up1, up2, dv0, dv1, dv2, dv0dv1, dv0dv2)
    if isect_u is None:
        return False

    v_lo, v_hi = sorted(isect_v)
    u_lo, u_hi = sorted(isect_u)
    if v_hi < u_lo - eps or u_hi < v_lo - eps:
        return False
    return True


def count_self_intersections(
    positions: Sequence[Sequence[float]],
    triangles: Sequence[Sequence[int]],
    *,
    exclude_shared_vertices: bool = True,
    eps: float = DEFAULT_EPS,
) -> list[tuple[int, int]]:
    """Return the list of (i, j) triangle-index pairs that intersect.

    Only non-adjacent triangle pairs are checked when
    ``exclude_shared_vertices`` is True (the default): pairs that share at
    least one vertex index are physically adjacent facets and are excluded,
    since they are expected to touch along their shared edge/vertex.

    O(F^2) all-pairs comparison. Current origami-design models are 12-200
    facets, so this is not a bottleneck; if a model with >200 facets shows
    up, add an AABB broad-phase pass in front of this loop (must produce
    results identical to the full all-pairs comparison -- no silent
    coverage caps).

    Known blind spot: coplanar overlaps are not detected (see module
    docstring on tri_tri_intersect). A facet folded exactly flush onto
    another (0-gap flat contact) will not be flagged here.
    """
    positions_arr = np.asarray(positions, dtype=float)
    tris = [tuple(int(v) for v in tri) for tri in triangles]
    n = len(tris)
    pairs: list[tuple[int, int]] = []
    for i in range(n):
        tri_i = tris[i]
        set_i = set(tri_i)
        v = positions_arr[list(tri_i)]
        for j in range(i + 1, n):
            tri_j = tris[j]
            if exclude_shared_vertices and (set_i & set(tri_j)):
                continue
            u = positions_arr[list(tri_j)]
            if tri_tri_intersect(v, u, eps=eps):
                pairs.append((i, j))
    return pairs


def contact_penalty(
    positions: Sequence[Sequence[float]],
    triangles: Sequence[Sequence[int]],
    *,
    d0: float,
    stiffness: float,
    exclude_shared_vertices: bool = True,
    eps: float = DEFAULT_EPS,
) -> ContactPenaltyResult:
    """Repulsive contact penalty for non-adjacent triangle pairs.

    For every non-adjacent triangle pair, this sums all 6 vertex-face and all
    9 edge-edge element penalties:

        ``stiffness * max(0, d0 - d)^2``

    The element-wise sum is intentionally not a min-distance penalty; it keeps
    the objective a.e. differentiable and avoids non-smooth min switches.
    """
    points = np.asarray(positions, dtype=float)
    tris = [tuple(int(v) for v in tri) for tri in triangles]
    grad = np.zeros_like(points)
    energy = 0.0
    active_pairs: list[dict[str, object]] = []
    active_triangle_pairs: set[tuple[int, int]] = set()
    min_distance: float | None = None
    cutoff = float(d0)
    k = float(stiffness)
    tri_edges = ((0, 1), (1, 2), (2, 0))

    def update_min(distance: float) -> None:
        nonlocal min_distance
        if min_distance is None or float(distance) < min_distance:
            min_distance = float(distance)

    def add_active(
        *,
        kind: str,
        tri_pair: tuple[int, int],
        nodes: Sequence[int],
        distance: float,
        local_grads: Sequence[np.ndarray],
        meta: dict[str, object] | None = None,
    ) -> None:
        nonlocal energy
        update_min(distance)
        if not float(distance) < cutoff:
            return
        gap = cutoff - float(distance)
        energy += k * gap * gap
        scale = -2.0 * k * gap
        for node, local_grad in zip(nodes, local_grads, strict=True):
            grad[int(node)] += scale * np.asarray(local_grad, dtype=float)
        active_triangle_pairs.add(tri_pair)
        record: dict[str, object] = {
            "kind": kind,
            "triangles": [int(tri_pair[0]), int(tri_pair[1])],
            "nodes": [int(node) for node in nodes],
            "distance": float(distance),
        }
        if meta:
            record.update(meta)
        active_pairs.append(record)

    for i, tri_i in enumerate(tris):
        set_i = set(tri_i)
        coords_i = points[list(tri_i)]
        for j in range(i + 1, len(tris)):
            tri_j = tris[j]
            if exclude_shared_vertices and (set_i & set(tri_j)):
                continue
            coords_j = points[list(tri_j)]
            tri_pair = (i, j)

            for local_index, node in enumerate(tri_i):
                result = point_triangle_distance_gradient(points[node], coords_j, eps=eps)
                add_active(
                    kind="vertex_face",
                    tri_pair=tri_pair,
                    nodes=(node, *tri_j),
                    distance=result.distance,
                    local_grads=(result.grad_point, *result.grad_triangle),
                    meta={
                        "vertex_triangle": i,
                        "face_triangle": j,
                        "barycentric": [float(v) for v in result.barycentric],
                        "local_vertex": int(local_index),
                    },
                )

            for local_index, node in enumerate(tri_j):
                result = point_triangle_distance_gradient(points[node], coords_i, eps=eps)
                add_active(
                    kind="vertex_face",
                    tri_pair=tri_pair,
                    nodes=(node, *tri_i),
                    distance=result.distance,
                    local_grads=(result.grad_point, *result.grad_triangle),
                    meta={
                        "vertex_triangle": j,
                        "face_triangle": i,
                        "barycentric": [float(v) for v in result.barycentric],
                        "local_vertex": int(local_index),
                    },
                )

            for edge_i in tri_edges:
                nodes_i = (tri_i[edge_i[0]], tri_i[edge_i[1]])
                for edge_j in tri_edges:
                    nodes_j = (tri_j[edge_j[0]], tri_j[edge_j[1]])
                    result = segment_segment_distance_gradient(
                        points[nodes_i[0]],
                        points[nodes_i[1]],
                        points[nodes_j[0]],
                        points[nodes_j[1]],
                        eps=eps,
                    )
                    add_active(
                        kind="edge_edge",
                        tri_pair=tri_pair,
                        nodes=(*nodes_i, *nodes_j),
                        distance=result.distance,
                        local_grads=(
                            result.grad_a0,
                            result.grad_a1,
                            result.grad_b0,
                            result.grad_b1,
                        ),
                        meta={
                            "edge_a": [int(nodes_i[0]), int(nodes_i[1])],
                            "edge_b": [int(nodes_j[0]), int(nodes_j[1])],
                            "s": float(result.s),
                            "t": float(result.t),
                        },
                    )

    return ContactPenaltyResult(
        energy=float(energy),
        gradient=grad,
        active_element_count=int(len(active_pairs)),
        active_triangle_pair_count=int(len(active_triangle_pairs)),
        min_distance=None if min_distance is None else float(min_distance),
        active_pairs=active_pairs,
    )
