#!/usr/bin/env python3
"""Embeddability checks for triangular origami mesh states.

The gate is split by face-pair topology:

- edge-sharing hinge pairs use a fold-over dihedral gate;
- vertex-sharing pairs test only edges not incident to shared vertices against
  the opposite triangle;
- disconnected pairs use full strict edge-triangle transversal checks.

Layer contact is reported separately from violations. Near-flat regimes can
disable triangle-triangle piercing checks and keep only the hinge fold-over
gate.
"""

from __future__ import annotations

from typing import Any, Sequence

import numpy as np


DEFAULT_TOL = 1.0e-9
DEFAULT_FOLDOVER_EPS_ANGLE_DEG = 0.5
DEFAULT_VERTEX_EPSILON_SCALE = 1.0e-6
DEFAULT_PLANE_DISTANCE_SCALE = 1.0e-7
DEFAULT_NORMAL_PARALLEL_EPS = 1.0e-8


def _as_positions(positions: Sequence[Sequence[float]]) -> np.ndarray:
    array = np.asarray(positions, dtype=float)
    if array.ndim != 2 or array.shape[1] != 3:
        raise ValueError("positions must be an (n, 3) array")
    if not np.all(np.isfinite(array)):
        raise ValueError("positions must be finite")
    return array


def _as_faces(faces: Sequence[Sequence[int]], vertex_count: int) -> list[tuple[int, int, int]]:
    out: list[tuple[int, int, int]] = []
    for face_index, face in enumerate(faces):
        if len(face) != 3:
            raise ValueError(f"face {face_index} is not triangular")
        tri = tuple(int(v) for v in face)
        if len(set(tri)) != 3:
            raise ValueError(f"face {face_index} is degenerate")
        if any(v < 0 or v >= vertex_count for v in tri):
            raise ValueError(f"face {face_index} references a missing vertex")
        out.append(tri)
    return out


def _triangle_edges(face: tuple[int, int, int]) -> tuple[tuple[int, int], tuple[int, int], tuple[int, int]]:
    return ((face[0], face[1]), (face[1], face[2]), (face[2], face[0]))


def _bbox_diagonal(coords: np.ndarray) -> float:
    if len(coords) == 0:
        return 1.0
    span = np.max(coords, axis=0) - np.min(coords, axis=0)
    return max(float(np.linalg.norm(span)), 1.0)


def _triangle_normal(tri: np.ndarray, *, tol: float) -> np.ndarray | None:
    normal = np.cross(tri[1] - tri[0], tri[2] - tri[0])
    normal_norm = float(np.linalg.norm(normal))
    if normal_norm <= tol:
        return None
    return normal / normal_norm


def _layer_contact(
    tri_a: np.ndarray,
    tri_b: np.ndarray,
    *,
    tol: float,
    plane_distance_epsilon: float,
    normal_parallel_eps: float,
) -> dict[str, float] | None:
    normal_a = _triangle_normal(tri_a, tol=tol)
    normal_b = _triangle_normal(tri_b, tol=tol)
    if normal_a is None or normal_b is None:
        return None
    normal_dot = float(np.dot(normal_a, normal_b))
    if abs(normal_dot) <= 1.0 - normal_parallel_eps:
        return None
    distances = [abs(float(np.dot(point - tri_a[0], normal_a))) for point in tri_b]
    plane_distance = max(distances)
    if plane_distance > plane_distance_epsilon:
        return None
    return {
        "normal_dot": normal_dot,
        "plane_distance": float(plane_distance),
    }


def _segment_triangle_intersection(
    p0: np.ndarray,
    p1: np.ndarray,
    tri: np.ndarray,
    *,
    tol: float,
) -> tuple[np.ndarray, tuple[float, float, float], float] | None:
    direction = p1 - p0
    edge1 = tri[1] - tri[0]
    edge2 = tri[2] - tri[0]
    h = np.cross(direction, edge2)
    det = float(np.dot(edge1, h))
    if abs(det) <= tol:
        return None
    inv_det = 1.0 / det
    s = p0 - tri[0]
    u = inv_det * float(np.dot(s, h))
    if u <= tol or u >= 1.0 - tol:
        return None
    q = np.cross(s, edge1)
    v = inv_det * float(np.dot(direction, q))
    w = 1.0 - u - v
    if v <= tol or w <= tol:
        return None
    t = inv_det * float(np.dot(edge2, q))
    if t <= tol or t >= 1.0 - tol:
        return None
    point = p0 + t * direction
    return point, (u, v, w), t


def _face_dihedral_abs(
    tri_a: np.ndarray,
    tri_b: np.ndarray,
    *,
    tol: float,
) -> float | None:
    normal_a = _triangle_normal(tri_a, tol=tol)
    normal_b = _triangle_normal(tri_b, tol=tol)
    if normal_a is None or normal_b is None:
        return None
    return float(np.arccos(np.clip(np.dot(normal_a, normal_b), -1.0, 1.0)))


def _append_intersection_violations(
    *,
    coords: np.ndarray,
    triangles: list[tuple[int, int, int]],
    source_face_index: int,
    target_face_index: int,
    candidate_edges: Sequence[tuple[int, int]],
    tol: float,
    vertex_epsilon: float,
    shared_vertices: set[int],
    seen: set[tuple[Any, ...]],
    violations: list[dict[str, Any]],
) -> None:
    target_face = triangles[target_face_index]
    tri = coords[list(target_face)]
    for edge in candidate_edges:
        p0 = coords[edge[0]]
        p1 = coords[edge[1]]
        hit = _segment_triangle_intersection(p0, p1, tri, tol=tol)
        if hit is None:
            continue
        point, barycentric, t = hit
        if shared_vertices and any(float(np.linalg.norm(point - coords[vertex])) <= vertex_epsilon for vertex in shared_vertices):
            continue
        key = (
            tuple(sorted(edge)),
            min(source_face_index, target_face_index),
            max(source_face_index, target_face_index),
            target_face_index,
            tuple(int(round(float(value) / tol)) for value in point),
        )
        if key in seen:
            continue
        seen.add(key)
        violations.append(
            {
                "kind": "transversal_edge_face_intersection",
                "edge": [int(edge[0]), int(edge[1])],
                "edge_face": int(source_face_index),
                "face": int(target_face_index),
                "point": [float(value) for value in point],
                "uv": [float(value) for value in barycentric],
                "t": float(t),
            }
        )


def check_embeddability(
    positions: Sequence[Sequence[float]],
    faces: Sequence[Sequence[int]],
    *,
    tol: float = DEFAULT_TOL,
    foldover_eps_angle_deg: float = DEFAULT_FOLDOVER_EPS_ANGLE_DEG,
    vertex_epsilon: float | None = None,
    plane_distance_epsilon: float | None = None,
    normal_parallel_eps: float = DEFAULT_NORMAL_PARALLEL_EPS,
    near_flat: bool = False,
) -> dict[str, Any]:
    """Return self-intersection diagnostics for one triangular mesh state.

    Parameters
    ----------
    positions:
        Vertex coordinates with shape ``(n, 3)``.
    faces:
        Triangular mesh faces as vertex index triples.
    tol:
        Barycentric/segment strict-interior tolerance.
    foldover_eps_angle_deg:
        Edge-sharing face pairs violate the gate when their unsigned normal
        angle is at least ``180 deg - foldover_eps_angle_deg``.
    vertex_epsilon:
        Distance around a shared vertex that is treated as legal contact.
        Defaults to ``1e-6 * bbox_diagonal``.
    plane_distance_epsilon:
        Parallel/coplanar face distance for layer-contact reporting. Defaults
        to ``1e-7 * bbox_diagonal``.
    near_flat:
        If true, skip non-hinge triangle-triangle transversal checks and keep
        only layer-contact reporting plus edge-sharing fold-over checks.

    Returns
    -------
    dict
        ``{"ok": bool, "violations": [...], "layer_contacts": [...]}``.
        Transversal violations record the piercing source edge, source face,
        target face, intersection point, barycentric coordinates ``uv`` =
        ``[u,v,w]``, and segment coordinate ``t``.
    """

    if tol <= 0.0:
        raise ValueError("tol must be positive")
    if foldover_eps_angle_deg <= 0.0:
        raise ValueError("foldover_eps_angle_deg must be positive")
    coords = _as_positions(positions)
    triangles = _as_faces(faces, len(coords))
    l_char = _bbox_diagonal(coords)
    vertex_eps = float(vertex_epsilon) if vertex_epsilon is not None else DEFAULT_VERTEX_EPSILON_SCALE * l_char
    plane_eps = (
        float(plane_distance_epsilon)
        if plane_distance_epsilon is not None
        else DEFAULT_PLANE_DISTANCE_SCALE * l_char
    )
    if vertex_eps <= 0.0 or plane_eps <= 0.0:
        raise ValueError("scaled tolerances must be positive")

    violations: list[dict[str, Any]] = []
    layer_contacts: list[dict[str, Any]] = []
    face_pair_counts = {"edge_shared": 0, "vertex_shared": 0, "disconnected": 0}
    seen: set[tuple[Any, ...]] = set()
    foldover_threshold = np.pi - np.deg2rad(float(foldover_eps_angle_deg))

    for face_a_index in range(len(triangles)):
        face_a = triangles[face_a_index]
        tri_a = coords[list(face_a)]
        for face_b_index in range(face_a_index + 1, len(triangles)):
            face_b = triangles[face_b_index]
            tri_b = coords[list(face_b)]
            shared_vertices = set(face_a) & set(face_b)
            contact = _layer_contact(
                tri_a,
                tri_b,
                tol=tol,
                plane_distance_epsilon=plane_eps,
                normal_parallel_eps=normal_parallel_eps,
            )
            if contact is not None:
                layer_contacts.append(
                    {
                        "faces": [int(face_a_index), int(face_b_index)],
                        **contact,
                    }
                )

            if len(shared_vertices) >= 2:
                face_pair_counts["edge_shared"] += 1
                angle = _face_dihedral_abs(tri_a, tri_b, tol=tol)
                if angle is not None and angle >= foldover_threshold:
                    shared_edge = sorted(shared_vertices)
                    violations.append(
                        {
                            "kind": "edge_shared_foldover",
                            "faces": [int(face_a_index), int(face_b_index)],
                            "shared_edge": [int(shared_edge[0]), int(shared_edge[1])],
                            "dihedral_abs_deg": float(np.rad2deg(angle)),
                            "threshold_deg": float(180.0 - foldover_eps_angle_deg),
                        }
                    )
                continue

            if near_flat:
                continue

            if len(shared_vertices) == 1:
                face_pair_counts["vertex_shared"] += 1
                edges_a = [edge for edge in _triangle_edges(face_a) if edge[0] not in shared_vertices and edge[1] not in shared_vertices]
                edges_b = [edge for edge in _triangle_edges(face_b) if edge[0] not in shared_vertices and edge[1] not in shared_vertices]
            else:
                face_pair_counts["disconnected"] += 1
                edges_a = list(_triangle_edges(face_a))
                edges_b = list(_triangle_edges(face_b))

            _append_intersection_violations(
                coords=coords,
                triangles=triangles,
                source_face_index=face_a_index,
                target_face_index=face_b_index,
                candidate_edges=edges_a,
                tol=tol,
                vertex_epsilon=vertex_eps,
                shared_vertices=shared_vertices,
                seen=seen,
                violations=violations,
            )
            _append_intersection_violations(
                coords=coords,
                triangles=triangles,
                source_face_index=face_b_index,
                target_face_index=face_a_index,
                candidate_edges=edges_b,
                tol=tol,
                vertex_epsilon=vertex_eps,
                shared_vertices=shared_vertices,
                seen=seen,
                violations=violations,
            )

    return {
        "ok": len(violations) == 0,
        "violations": violations,
        "layer_contacts": layer_contacts,
        "layer_contact_count": len(layer_contacts),
        "coplanar_skipped_count": len(layer_contacts),
        "face_pair_counts": face_pair_counts,
        "tolerance": float(tol),
        "vertex_epsilon": float(vertex_eps),
        "plane_distance_epsilon": float(plane_eps),
        "near_flat": bool(near_flat),
    }


__all__ = ["DEFAULT_TOL", "check_embeddability"]
