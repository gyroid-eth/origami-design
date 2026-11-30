from __future__ import annotations

import math
from typing import Any, Sequence

import numpy as np


def as_point(value: Sequence[float]) -> np.ndarray:
    if len(value) != 2:
        raise ValueError(f"expected 2D point, got {value!r}")
    return np.asarray([float(value[0]), float(value[1])], dtype=float)


def affine_3x3(transform: Sequence[Sequence[float]] | np.ndarray) -> np.ndarray:
    """Normalize a 2x3 or 3x3 affine transform to a 3x3 homogeneous matrix."""

    matrix = np.asarray(transform, dtype=float)
    if matrix.shape == (2, 3):
        return np.vstack([matrix, np.array([0.0, 0.0, 1.0])])
    if matrix.shape == (3, 3):
        return matrix
    raise ValueError(f"expected 2x3 or 3x3 affine transform, got shape {matrix.shape}")


def apply_affine(point: np.ndarray, transform: Sequence[Sequence[float]] | np.ndarray) -> np.ndarray:
    """Apply a homogeneous affine transform to one 2D point."""

    matrix = affine_3x3(transform)
    out = matrix @ np.array([float(point[0]), float(point[1]), 1.0])
    if abs(float(out[2])) <= 1.0e-12:
        raise ValueError("affine transform produced a point at infinity")
    return np.asarray([float(out[0] / out[2]), float(out[1] / out[2])], dtype=float)


def translate(dx: float, dy: float) -> np.ndarray:
    """Return a 3x3 translation matrix."""

    return np.asarray([[1.0, 0.0, float(dx)], [0.0, 1.0, float(dy)], [0.0, 0.0, 1.0]], dtype=float)


def rotation(theta: float, center: Sequence[float] = (0.0, 0.0)) -> np.ndarray:
    """Return a 3x3 rotation matrix for radians about a 2D center."""

    c = as_point(center)
    cos_t = math.cos(float(theta))
    sin_t = math.sin(float(theta))
    base = np.asarray([[cos_t, -sin_t, 0.0], [sin_t, cos_t, 0.0], [0.0, 0.0, 1.0]], dtype=float)
    return translate(c[0], c[1]) @ base @ translate(-c[0], -c[1])


def scaling(s: float, center: Sequence[float] = (0.0, 0.0)) -> np.ndarray:
    """Return a uniform 3x3 scale matrix about a 2D center."""

    c = as_point(center)
    factor = float(s)
    base = np.asarray([[factor, 0.0, 0.0], [0.0, factor, 0.0], [0.0, 0.0, 1.0]], dtype=float)
    return translate(c[0], c[1]) @ base @ translate(-c[0], -c[1])


def mirror(axis_p1: Sequence[float], axis_p2: Sequence[float]) -> np.ndarray:
    """Return a 3x3 reflection matrix across the line through two points."""

    p1 = as_point(axis_p1)
    p2 = as_point(axis_p2)
    direction = p2 - p1
    if float(np.linalg.norm(direction)) <= 1.0e-12:
        raise ValueError("mirror axis needs two distinct points")
    angle = math.atan2(float(direction[1]), float(direction[0]))
    reflect_x = np.asarray([[1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, 1.0]], dtype=float)
    return translate(p1[0], p1[1]) @ rotation(angle) @ reflect_x @ rotation(-angle) @ translate(-p1[0], -p1[1])


def orient2d(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> float:
    """Determinant predicate: positive when c is left of directed segment a->b."""

    return float((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))


def project_to_segment(point: np.ndarray, a: np.ndarray, b: np.ndarray, *, tol: float) -> tuple[float, float]:
    ab = b - a
    denom = float(np.dot(ab, ab))
    if denom <= tol * tol:
        return 0.0, float(np.linalg.norm(point - a))
    t = float(np.dot(point - a, ab) / denom)
    t_clamped = max(0.0, min(1.0, t))
    closest = a + t_clamped * ab
    return t_clamped, float(np.linalg.norm(point - closest))


def on_segment(point: np.ndarray, a: np.ndarray, b: np.ndarray, *, tol: float) -> bool:
    _t, distance = project_to_segment(point, a, b, tol=tol)
    if distance > tol:
        return False
    lo = np.minimum(a, b) - tol
    hi = np.maximum(a, b) + tol
    return bool(np.all(point >= lo) and np.all(point <= hi))


def segment_intersection(
    p: np.ndarray,
    p2: np.ndarray,
    q: np.ndarray,
    q2: np.ndarray,
    *,
    tol: float,
) -> dict[str, Any] | None:
    """Return point/overlap segment intersection using one tolerance."""

    r = p2 - p
    s = q2 - q
    rxs = orient2d(np.zeros(2), r, s)
    qmp = q - p
    qmpxr = orient2d(np.zeros(2), qmp, r)
    if abs(rxs) <= tol and abs(qmpxr) <= tol:
        rr = float(np.dot(r, r))
        if rr <= tol * tol:
            return {"kind": "point", "point": p.copy(), "t": 0.0, "u": 0.0} if on_segment(p, q, q2, tol=tol) else None
        t0 = float(np.dot(q - p, r) / rr)
        t1 = float(np.dot(q2 - p, r) / rr)
        lo, hi = sorted((t0, t1))
        if hi < -tol or lo > 1.0 + tol:
            return None
        lo_c = max(0.0, lo)
        hi_c = min(1.0, hi)
        if abs(lo_c - hi_c) <= tol:
            point = p + lo_c * r
            return {"kind": "point", "point": point, "t": lo_c, "u": project_to_segment(point, q, q2, tol=tol)[0]}
        return {"kind": "overlap", "t0": lo_c, "t1": hi_c}
    if abs(rxs) <= tol:
        return None
    t = orient2d(np.zeros(2), qmp, s) / rxs
    u = orient2d(np.zeros(2), qmp, r) / rxs
    if -tol <= t <= 1.0 + tol and -tol <= u <= 1.0 + tol:
        tc = max(0.0, min(1.0, float(t)))
        uc = max(0.0, min(1.0, float(u)))
        return {"kind": "point", "point": p + tc * r, "t": tc, "u": uc}
    return None


def point_in_polygon(point: np.ndarray, vertices: list[np.ndarray], *, tol: float) -> bool:
    inside = False
    x, y = float(point[0]), float(point[1])
    n = len(vertices)
    for i in range(n):
        a = vertices[i]
        b = vertices[(i + 1) % n]
        if on_segment(point, a, b, tol=tol):
            return True
        yi = float(a[1])
        yj = float(b[1])
        if (yi > y) != (yj > y):
            denom = yj - yi
            if abs(denom) <= tol:
                continue
            x_cross = float(a[0]) + (y - yi) * float(b[0] - a[0]) / denom
            if x_cross >= x - tol:
                inside = not inside
    return inside
