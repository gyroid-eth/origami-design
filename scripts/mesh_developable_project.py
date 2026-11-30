#!/usr/bin/env python3
"""Experimental Mode B: project a 3D mesh toward zero angle defect.

Input/output may be OBJ or JSON. JSON accepts ``vertices``/``faces`` or
``vertices_coords``/``faces_vertices``. Boundary vertices are fixed; interior
vertices are variables. For every interior vertex the constraint is
``360 - sum(incident corner angles) = 0``. Non-triangular faces additionally get
a normalized coplanarity residual. This is deliberately a standalone v1 CLI,
not a remesher and not a rigid-foldability solver.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
from scipy.optimize import least_squares


def read_mesh(path: Path):
    if path.suffix.lower() == ".obj":
        vertices, faces = [], []
        for raw in path.read_text().splitlines():
            line = raw.strip()
            if line.startswith("v "):
                values = line.split()[1:4]
                if len(values) != 3:
                    raise ValueError(f"bad OBJ vertex line: {raw}")
                vertices.append([float(value) for value in values])
            elif line.startswith("f "):
                face = []
                for token in line.split()[1:]:
                    index = int(token.split("/", 1)[0])
                    face.append(index - 1 if index > 0 else len(vertices) + index)
                if len(face) < 3:
                    raise ValueError(f"bad OBJ face line: {raw}")
                faces.append(face)
        payload = None
    else:
        payload = json.loads(path.read_text())
        vertices = payload.get("vertices", payload.get("vertices_coords"))
        faces = payload.get("faces", payload.get("faces_vertices"))
    if not vertices or not faces:
        raise ValueError("mesh must contain vertices and faces")
    points = np.asarray(vertices, dtype=float)
    if points.ndim != 2 or points.shape[1] != 3 or not np.all(np.isfinite(points)):
        raise ValueError("vertices must be finite xyz rows")
    clean_faces = []
    for face in faces:
        row = [int(index) for index in face]
        if len(row) < 3 or any(index < 0 or index >= len(points) for index in row):
            raise ValueError(f"invalid face {face!r}")
        clean_faces.append(row)
    return points, clean_faces, payload


def edge_counts(faces):
    counts = {}
    for face in faces:
        for index, left in enumerate(face):
            right = face[(index + 1) % len(face)]
            key = tuple(sorted((left, right)))
            counts[key] = counts.get(key, 0) + 1
    return counts


def boundary_vertices(faces):
    return {vertex for edge, count in edge_counts(faces).items() if count == 1 for vertex in edge}


def corner_angle_deg(center, left, right):
    u = left - center
    v = right - center
    nu = float(np.linalg.norm(u))
    nv = float(np.linalg.norm(v))
    if nu <= 1.0e-12 or nv <= 1.0e-12:
        return 0.0
    cosine = float(np.clip(np.dot(u, v) / (nu * nv), -1.0, 1.0))
    return math.degrees(math.acos(cosine))


def incident_corners(faces, vertex_count):
    rows = [[] for _ in range(vertex_count)]
    for face in faces:
        for index, center in enumerate(face):
            rows[center].append((face[index - 1], face[(index + 1) % len(face)]))
    return rows


def angle_defects(points, corners, internal):
    return {
        vertex: 360.0 - sum(
            corner_angle_deg(points[vertex], points[left], points[right])
            for left, right in corners[vertex]
        )
        for vertex in internal
    }


def project(points, faces, *, pins=(), tol=0.1, max_iter=300, mu=1.0e-4,
            max_disp_ratio=None):
    points = np.asarray(points, dtype=float).copy()
    original = points.copy()
    boundary = boundary_vertices(faces)
    internal = sorted(set(range(len(points))) - boundary)
    free = [vertex for vertex in internal if vertex not in set(pins)]
    corners = incident_corners(faces, len(points))
    before = angle_defects(points, corners, internal)
    bbox = float(np.linalg.norm(points.max(axis=0) - points.min(axis=0))) or 1.0

    if not free:
        after_max = max((abs(value) for value in before.values()), default=0.0)
        return points, {
            "converged": after_max < tol, "iterations": 0,
            "max_defect_before_deg": after_max, "max_defect_after_deg": after_max,
            "max_disp": 0.0, "moved_vertices": {}, "worst": before,
        }

    slot = {vertex: index for index, vertex in enumerate(free)}
    x0 = np.concatenate([points[vertex] for vertex in free])

    def set_points(x):
        for vertex, index in slot.items():
            points[vertex] = x[3 * index:3 * index + 3]

    def constraints(x):
        set_points(x)
        defects = angle_defects(points, corners, internal)
        rows = [defects[vertex] for vertex in internal]
        for face in faces:
            if len(face) <= 3:
                continue
            p0, p1, p2 = (points[face[index]] for index in range(3))
            normal = np.cross(p1 - p0, p2 - p0)
            norm = float(np.linalg.norm(normal))
            if norm <= 1.0e-12:
                rows.extend([1.0e6] * (len(face) - 3))
                continue
            normal /= norm
            for vertex in face[3:]:
                rows.append(float(np.dot(points[vertex] - p0, normal)) / bbox * 57.29578)
        regularization = math.sqrt(max(mu, 0.0)) * 180.0 * (x - x0) / bbox
        return np.concatenate([np.asarray(rows), regularization])

    if max_disp_ratio is None:
        lower = np.full_like(x0, -np.inf)
        upper = np.full_like(x0, np.inf)
        method = "lm"
    else:
        if max_disp_ratio <= 0:
            raise ValueError("--max-disp must be positive")
        cap = max_disp_ratio * bbox
        lower, upper = x0 - cap, x0 + cap
        method = "trf"
    solved = least_squares(
        constraints, x0, method=method, bounds=(lower, upper), x_scale="jac",
        ftol=1.0e-12, xtol=1.0e-12, gtol=1.0e-12,
        max_nfev=max(50, max_iter),
    )
    set_points(solved.x)
    after = angle_defects(points, corners, internal)
    before_max = max((abs(value) for value in before.values()), default=0.0)
    after_max = max((abs(value) for value in after.values()), default=0.0)
    moved = {vertex: float(np.linalg.norm(points[vertex] - original[vertex])) for vertex in free}
    moved = {vertex: value for vertex, value in moved.items() if value > 1.0e-9}
    worst = dict(sorted(after.items(), key=lambda row: -abs(row[1]))[:10])
    return points, {
        "converged": after_max < tol,
        "iterations": int(solved.nfev),
        "max_defect_before_deg": before_max,
        "max_defect_after_deg": after_max,
        "max_disp": max(moved.values(), default=0.0),
        "moved_vertices": moved,
        "worst": worst,
    }


def write_mesh(path: Path, points, faces, payload, meta):
    if path.suffix.lower() == ".obj":
        rows = ["# developable projection v1"]
        rows.extend(f"v {x:.12g} {y:.12g} {z:.12g}" for x, y, z in points)
        rows.extend("f " + " ".join(str(index + 1) for index in face) for face in faces)
        path.write_text("\n".join(rows) + "\n")
        return
    out = dict(payload or {})
    vertex_key = "vertices_coords" if "vertices_coords" in out else "vertices"
    face_key = "faces_vertices" if "faces_vertices" in out else "faces"
    out[vertex_key] = points.tolist()
    out[face_key] = faces
    out.setdefault("meta", {})["developable_projection"] = meta
    path.write_text(json.dumps(out, indent=2) + "\n")


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input")
    parser.add_argument("output")
    parser.add_argument("--pin", default="", help="comma-separated zero-based vertex indices")
    parser.add_argument("--tol", type=float, default=0.1)
    parser.add_argument("--max-iter", type=int, default=300)
    parser.add_argument("--mu", type=float, default=1.0e-4)
    parser.add_argument("--max-disp", type=float, default=None,
                        help="hard component displacement bound as bbox fraction")
    parser.add_argument("--quiet", action="store_true")
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        source = Path(args.input)
        target = Path(args.output)
        points, faces, payload = read_mesh(source)
        pins = {int(value) for value in args.pin.split(",") if value.strip()}
        projected, meta = project(
            points, faces, pins=pins, tol=args.tol, max_iter=args.max_iter,
            mu=args.mu, max_disp_ratio=args.max_disp)
        write_mesh(target, projected, faces, payload, meta)
        if not args.quiet:
            print(f"[before] max|angle defect|={meta['max_defect_before_deg']:.6f} deg")
            print(f"[after] iterations={meta['iterations']} "
                  f"max|angle defect|={meta['max_defect_after_deg']:.6f} deg "
                  f"max_disp={meta['max_disp']:.6g}")
        if meta["converged"]:
            return 0
        print(f"[FAIL] developable projection did not reach {args.tol} deg", file=sys.stderr)
        print("Worst-residual interior vertices:", file=sys.stderr)
        for vertex, residual in meta["worst"].items():
            print(f"    v_{vertex}: {residual:+.6f} deg", file=sys.stderr)
        return 1
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
