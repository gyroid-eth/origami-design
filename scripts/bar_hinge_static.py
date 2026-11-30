#!/usr/bin/env python3
"""Numpy bar-and-hinge static solver with first-class seam node welding.

The mechanics follow the Origami Simulator bar/crease primitives:
`js/staticSolver.js`, `js/rigidSolver.js`, `js/beam.js`, and `js/crease.js`
from Amanda Ghassaei's Origami Simulator (MIT License, 2018).  The static
solve here is energy-minimizing rather than a frame-by-frame dynamic relaxation:
bar stretch, crease rotation springs, and virtual facet-bending hinges are
summed as a scalar energy and minimized with scipy.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from collections import Counter
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Iterable, Sequence

import numpy as np
from scipy.optimize import minimize

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

DEG = math.pi / 180.0
RAD = 180.0 / math.pi
EPS = 1.0e-12


@dataclass(frozen=True)
class Bar:
    i: int
    j: int
    length0: float
    stiffness: float
    source: str


@dataclass(frozen=True)
class Hinge:
    edge: tuple[int, int]
    face_a: tuple[int, int, int]
    face_b: tuple[int, int, int]
    rest_angle: float
    stiffness: float
    kind: str
    assignment: str
    source: str


@dataclass(frozen=True)
class StaticSolveResult:
    positions: np.ndarray
    success: bool
    message: str
    iterations: int
    energy: float
    components: dict[str, float]
    max_bar_strain: float
    rms_bar_strain: float


@dataclass(frozen=True)
class LinearResponse:
    displacement: float
    stiffness: float
    compliance: float
    rank: int
    condition: float
    displacement_vector: np.ndarray


class UnionFind:
    def __init__(self, n: int):
        self.parent = list(range(n))
        self.rank = [0] * n

    def find(self, item: int) -> int:
        parent = self.parent[item]
        if parent != item:
            self.parent[item] = self.find(parent)
        return self.parent[item]

    def union(self, a: int, b: int) -> None:
        ra = self.find(a)
        rb = self.find(b)
        if ra == rb:
            return
        if self.rank[ra] < self.rank[rb]:
            ra, rb = rb, ra
        self.parent[rb] = ra
        if self.rank[ra] == self.rank[rb]:
            self.rank[ra] += 1


def _as_array3(coords: Sequence[Sequence[float]]) -> np.ndarray:
    out = []
    for coord in coords:
        if len(coord) == 2:
            out.append([float(coord[0]), float(coord[1]), 0.0])
        elif len(coord) == 3:
            out.append([float(coord[0]), float(coord[1]), float(coord[2])])
        else:
            raise ValueError(f"vertex coordinate must have length 2 or 3; got {coord!r}")
    return np.asarray(out, dtype=float)


def _edge_key(a: int, b: int) -> tuple[int, int]:
    if a == b:
        raise ValueError("degenerate edge with identical endpoints")
    return (a, b) if a < b else (b, a)


def _norm(vec: np.ndarray) -> float:
    return float(np.linalg.norm(vec))


def _unit(vec: np.ndarray) -> np.ndarray:
    length = _norm(vec)
    if length <= EPS:
        return np.zeros(3, dtype=float)
    return vec / length


def triangle_normal(points: np.ndarray, face: Sequence[int]) -> np.ndarray:
    a, b, c = (points[int(index)] for index in face)
    normal = np.cross(b - a, c - a)
    return _unit(normal)


def signed_dihedral(points: np.ndarray, face_a: Sequence[int], face_b: Sequence[int], edge: tuple[int, int]) -> float:
    """OS-style signed dihedral angle between two oriented triangular faces."""
    n1 = triangle_normal(points, face_a)
    n2 = triangle_normal(points, face_b)
    edge_vec = _unit(points[edge[1]] - points[edge[0]])
    dot = float(np.clip(np.dot(n1, n2), -1.0, 1.0))
    return float(math.atan2(float(np.dot(np.cross(n1, edge_vec), n2)), dot))


def wrapped_angle_diff(angle: float, rest: float) -> float:
    return float(math.atan2(math.sin(angle - rest), math.cos(angle - rest)))


def _edge_direction_in_face(face: Sequence[int], edge: tuple[int, int]) -> int:
    """Return +1 if face traverses edge[0]->edge[1], -1 for the reverse, 0 if absent."""
    a, b = edge
    values = [int(v) for v in face]
    for i, v in enumerate(values):
        nxt = values[(i + 1) % len(values)]
        if v == a and nxt == b:
            return 1
        if v == b and nxt == a:
            return -1
    return 0


def _orient_crease_faces_for_fold_angle(
    face_a: tuple[int, int, int],
    face_b: tuple[int, int, int],
    edge: tuple[int, int],
) -> tuple[tuple[int, int, int], tuple[int, int, int]]:
    """Order adjacent crease faces so positive FOLD foldAngle gives positive dihedral.

    `edge` is the canonical sorted node pair used by `signed_dihedral`.  For an
    consistently wound triangle mesh, one adjacent triangle traverses that edge
    in the sorted direction and the other traverses it in reverse.  Using the
    sorted-direction face as `face_a` aligns imported FOLD `edges_foldAngle`
    (V positive, M negative) with solver.js/Python signed-dihedral diagnostics.
    """
    da = _edge_direction_in_face(face_a, edge)
    db = _edge_direction_in_face(face_b, edge)
    if da < 0 and db > 0:
        return face_b, face_a
    return face_a, face_b


def _best_fan_rotation(
    clean: Sequence[int],
    positions: np.ndarray | None,
) -> list[int]:
    """Rotate a polygon so the fan from clean[0] uses the SHORT INTERIOR diagonal(s).

    Fan triangulation anchors at clean[0], so a quad's virtual (facet_bend) diagonal is
    clean[0]-clean[2]. For a distorted parallelogram that may be the LONG diagonal -> near-
    degenerate slivers (solver hang / wrong bending) and a visibly wrong crease. Pick the
    rotation minimizing the fan's internal-diagonal length = the SHORT diagonal (joining the
    obtuse corners), matching origami_design/operators.py:_shortest_quad_diagonal. Ties keep
    clean[0] (squares unchanged).

    GUARD (interior-constraint): a CONCAVE quad has one interior and one exterior diagonal;
    the shorter one can be the exterior, whose fan makes an inverted (opposite-winding)
    triangle. Only consider rotations whose fan triangles ALL share the polygon's winding sign
    (= interior diagonal), then minimize length among those. Convex quad: both interior
    (unchanged). Concave n-gon with no valid single-vertex fan (needs ear-clipping, deferred)
    => fall back to legacy fan-from-0. positions None => legacy fan-from-0.
    """
    n = len(clean)
    if n <= 3 or positions is None:
        return list(clean)

    def _area2(idxs: Sequence[int]) -> float:  # 2x signed area in flat xy
        s = 0.0
        for i in range(len(idxs)):
            a = positions[idxs[i]]
            b = positions[idxs[(i + 1) % len(idxs)]]
            s += a[0] * b[1] - b[0] * a[1]
        return s

    def _tri2(a: int, b: int, c: int) -> float:
        pa, pb, pc = positions[a], positions[b], positions[c]
        return (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0])

    poly_sign = np.sign(_area2(clean))
    best: list[int] | None = None
    best_sum = math.inf
    for k in range(n):
        valid = True
        for i in range(1, n - 1):
            s = np.sign(_tri2(clean[k], clean[(k + i) % n], clean[(k + i + 1) % n]))
            # skip degenerate (s==0, collinear); only opposite-winding is an inversion
            if poly_sign != 0 and s != 0 and s != poly_sign:
                valid = False
                break
        if not valid:
            continue
        ssum = 0.0
        for off in range(2, n - 1):
            ssum += float(np.linalg.norm(positions[clean[k]] - positions[clean[(k + off) % n]]))
        if ssum < best_sum - 1.0e-12:
            best_sum = ssum
            best = [clean[(k + t) % n] for t in range(n)]
    return best if best is not None else list(clean)  # concave n-gon (ear-clip deferred) => legacy


def _triangulate_faces_with_provenance(
    faces: Sequence[Sequence[int]],
    positions: np.ndarray | None = None,
) -> tuple[
    list[tuple[int, int, int]],
    dict[tuple[int, int], list[int]],
    set[tuple[int, int]],
    list[int],
]:
    """Fan-triangulate FOLD faces and mark intra-panel virtual diagonals.

    When ``positions`` (flat layout) is supplied, each polygon is rotated so the fan uses the
    SHORT diagonal (``_best_fan_rotation``); omitted => legacy fan-from-clean[0].
    """
    triangles: list[tuple[int, int, int]] = []
    edge_to_faces: dict[tuple[int, int], list[int]] = {}
    virtual_edges: set[tuple[int, int]] = set()
    triangle_parent_faces: list[int] = []

    def add_tri(tri: tuple[int, int, int], parent_face: int) -> bool:
        if len(set(tri)) < 3:
            return False
        if positions is not None:
            pa, pb, pc = (positions[i] for i in tri)
            normal = np.cross(pb - pa, pc - pa)
            if float(np.dot(normal, normal)) <= EPS:
                return False
        face_index = len(triangles)
        triangles.append(tri)
        triangle_parent_faces.append(parent_face)
        for a, b in zip(tri, tri[1:] + tri[:1]):
            try:
                key = _edge_key(a, b)
            except ValueError:
                continue
            edge_to_faces.setdefault(key, []).append(face_index)
        return True

    for parent_face, face in enumerate(faces):
        clean = [int(v) for v in face]
        if len(set(clean)) < 3:
            continue
        if len(clean) == 3:
            add_tri((clean[0], clean[1], clean[2]), parent_face)
            continue
        clean = _best_fan_rotation(clean, positions)
        anchor = clean[0]
        for offset in range(1, len(clean) - 1):
            if add_tri((anchor, clean[offset], clean[offset + 1]), parent_face):
                if offset > 1:
                    virtual_edges.add(_edge_key(anchor, clean[offset]))
                if offset < len(clean) - 2:
                    virtual_edges.add(_edge_key(anchor, clean[offset + 1]))
    return triangles, edge_to_faces, virtual_edges, triangle_parent_faces


def triangulate_faces_with_virtual_edges(
    faces: Sequence[Sequence[int]],
    positions: np.ndarray | None = None,
) -> tuple[list[tuple[int, int, int]], dict[tuple[int, int], list[int]], set[tuple[int, int]]]:
    """Compatibility wrapper retaining the public three-value return contract."""
    triangles, edge_to_faces, virtual_edges, _parents = _triangulate_faces_with_provenance(
        faces,
        positions,
    )
    return triangles, edge_to_faces, virtual_edges


class BarHingeModel:
    """Canonical-node bar-and-hinge model.

    Original FOLD vertices are mapped through `original_to_canonical`.  Seam
    welds are therefore not penalty springs: paired seam nodes share one DOF.
    """

    def __init__(
        self,
        *,
        positions0: np.ndarray,
        original_positions: np.ndarray,
        original_to_canonical: Sequence[int],
        bars: Sequence[Bar],
        hinges: Sequence[Hinge],
        triangles: Sequence[Sequence[int]],
        weld_pairs: Sequence[Sequence[int]],
        preweld_gaps: Sequence[float],
        metadata: dict[str, Any] | None = None,
    ):
        self.positions0 = np.asarray(positions0, dtype=float)
        self.original_positions = np.asarray(original_positions, dtype=float)
        self.original_to_canonical = np.asarray(original_to_canonical, dtype=int)
        self.bars = list(bars)
        self.hinges = list(hinges)
        self.triangles = [tuple(int(v) for v in tri) for tri in triangles]
        self.weld_pairs = [tuple(int(v) for v in pair) for pair in weld_pairs]
        self.preweld_gaps = [float(gap) for gap in preweld_gaps]
        self.metadata = metadata or {}

    @classmethod
    def from_fold(
        cls,
        fold: dict[str, Any],
        *,
        weld_pairs: Sequence[Sequence[int]] | None = None,
        axial_stiffness: float = 20.0,
        crease_stiffness: float = 0.7,
        facet_stiffness: float = 0.7,
        fold_angle_scale: float = 1.0,
        weld_strategy: str = "average",
    ) -> "BarHingeModel":
        original_positions = _as_array3(fold["vertices_coords"])
        n_original = len(original_positions)
        fold_weld_pairs = fold.get("x_origami_design_weld_pairs", []) or fold.get("weld_pairs", [])
        pairs = [tuple(map(int, pair)) for pair in (weld_pairs if weld_pairs is not None else fold_weld_pairs)]

        uf = UnionFind(n_original)
        preweld_gaps = []
        for a, b in pairs:
            if a < 0 or a >= n_original or b < 0 or b >= n_original:
                raise ValueError(f"weld pair out of range: {(a, b)!r}")
            preweld_gaps.append(_norm(original_positions[a] - original_positions[b]))
            uf.union(a, b)

        root_to_canonical: dict[int, int] = {}
        original_to_canonical = []
        for index in range(n_original):
            root = uf.find(index)
            if root not in root_to_canonical:
                root_to_canonical[root] = len(root_to_canonical)
            original_to_canonical.append(root_to_canonical[root])

        n_canonical = len(root_to_canonical)
        positions0 = np.zeros((n_canonical, 3), dtype=float)
        counts = np.zeros(n_canonical, dtype=float)
        if weld_strategy not in {"average", "first"}:
            raise ValueError(f"unsupported weld_strategy={weld_strategy!r}")
        for original_index, canonical_index in enumerate(original_to_canonical):
            if weld_strategy == "first" and counts[canonical_index] > 0:
                continue
            positions0[canonical_index] += original_positions[original_index]
            counts[canonical_index] += 1.0
        counts[counts == 0.0] = 1.0
        positions0 /= counts[:, None]

        edge_assignments = fold.get("edges_assignment", [])
        edge_angles = fold.get("edges_foldAngle", [])
        edge_props: dict[tuple[int, int], dict[str, Any]] = {}
        edge_records_by_key: dict[tuple[int, int], list[dict[str, Any]]] = {}
        bars_by_key: dict[tuple[int, int], Bar] = {}

        for edge_index, edge in enumerate(fold.get("edges_vertices", [])):
            a0, b0 = int(edge[0]), int(edge[1])
            a = original_to_canonical[a0]
            b = original_to_canonical[b0]
            if a == b:
                continue
            key = _edge_key(a, b)
            assignment = str(edge_assignments[edge_index]) if edge_index < len(edge_assignments) else "U"
            raw_angle = edge_angles[edge_index] if edge_index < len(edge_angles) else None
            rest = None if raw_angle is None else float(raw_angle) * DEG * fold_angle_scale
            record = {
                "assignment": assignment,
                "rest_angle": rest,
                "source": f"fold_edge:{edge_index}",
                "original_edge": _edge_key(a0, b0),
                "is_virtual": False,
            }
            edge_records_by_key.setdefault(key, []).append(record)
            edge_props.setdefault(
                key,
                record,
            )
            length0 = _norm(positions0[b] - positions0[a])
            if length0 > EPS and key not in bars_by_key:
                bars_by_key[key] = Bar(a, b, length0, axial_stiffness / length0, f"fold_edge:{edge_index}")

        original_faces = fold.get("faces_vertices", [])
        canonical_faces = []
        canonical_face_sources: list[int] = []
        for original_face_index, face in enumerate(original_faces):
            mapped = [int(original_to_canonical[int(v)]) for v in face]
            if len(set(mapped)) >= 3:
                canonical_faces.append(mapped)
                canonical_face_sources.append(original_face_index)

        triangles, edge_to_faces, virtual_edges, triangle_parent_faces = _triangulate_faces_with_provenance(
            canonical_faces,
            positions0,
        )
        triangles_by_original_face: dict[int, list[int]] = {}
        for triangle_index, canonical_face_index in enumerate(triangle_parent_faces):
            source_face_index = canonical_face_sources[canonical_face_index]
            triangles_by_original_face.setdefault(source_face_index, []).append(triangle_index)
        for key in virtual_edges:
            a, b = key
            length0 = _norm(positions0[b] - positions0[a])
            if length0 <= EPS:
                continue
            edge_props.setdefault(
                key,
                {
                    "assignment": "F",
                    "rest_angle": 0.0,
                    "source": "virtual_panel_diagonal",
                    "is_virtual": True,
                },
            )
            bars_by_key.setdefault(key, Bar(a, b, length0, axial_stiffness / length0, "virtual_panel_diagonal"))

        hinges: list[Hinge] = []
        preserved_nonmanifold_hinges = 0

        def append_hinge(
            key: tuple[int, int],
            prop: dict[str, Any],
            face_a: tuple[int, int, int],
            face_b: tuple[int, int, int],
        ) -> bool:
            assignment = str(prop["assignment"])
            rest_angle = prop["rest_angle"]
            is_facet = bool(prop.get("is_virtual")) or assignment == "F"
            if assignment in {"B", "C"} and not is_facet:
                return False
            if rest_angle is None:
                return False
            length = _norm(positions0[key[1]] - positions0[key[0]])
            if length <= EPS:
                return False
            if is_facet:
                kind = "facet_bend"
                stiffness = facet_stiffness * length
            else:
                kind = "crease"
                stiffness = crease_stiffness * length
                face_a, face_b = _orient_crease_faces_for_fold_angle(face_a, face_b, key)
            hinges.append(
                Hinge(
                    edge=key,
                    face_a=face_a,
                    face_b=face_b,
                    rest_angle=float(rest_angle),
                    stiffness=float(stiffness),
                    kind=kind,
                    assignment=assignment,
                    source=str(prop["source"]),
                )
            )
            return True

        for key, adjacent in edge_to_faces.items():
            if len(adjacent) < 2:
                continue
            if len(adjacent) == 2:
                prop = edge_props.get(key)
                if prop is not None:
                    append_hinge(key, prop, triangles[adjacent[0]], triangles[adjacent[1]])
                continue

            # A welded junction may place 3+ material faces on one canonical
            # edge. Preserve each authored pre-weld edge's own two face owners;
            # never synthesize all combinations from the nonmanifold fan.
            for prop in edge_records_by_key.get(key, []):
                original_edge = prop["original_edge"]
                owner_faces = [
                    face_index
                    for face_index, face in enumerate(original_faces)
                    if _edge_direction_in_face(face, original_edge) != 0
                ]
                if len(owner_faces) != 2:
                    continue
                paired_triangles: list[tuple[int, int, int]] = []
                for owner_face in owner_faces:
                    matches = [
                        triangles[triangle_index]
                        for triangle_index in triangles_by_original_face.get(owner_face, [])
                        if key[0] in triangles[triangle_index] and key[1] in triangles[triangle_index]
                    ]
                    if len(matches) != 1:
                        paired_triangles = []
                        break
                    paired_triangles.append(matches[0])
                if len(paired_triangles) == 2 and append_hinge(key, prop, *paired_triangles):
                    preserved_nonmanifold_hinges += 1

            # Virtual panel diagonals are paired within their source material
            # face, not across other faces that happen to weld onto the edge.
            if key in virtual_edges:
                for triangle_indices in triangles_by_original_face.values():
                    local = [index for index in triangle_indices if index in adjacent]
                    if len(local) == 2:
                        prop = {
                            "assignment": "F",
                            "rest_angle": 0.0,
                            "source": "virtual_panel_diagonal",
                            "is_virtual": True,
                        }
                        if append_hinge(key, prop, triangles[local[0]], triangles[local[1]]):
                            preserved_nonmanifold_hinges += 1

        return cls(
            positions0=positions0,
            original_positions=original_positions,
            original_to_canonical=original_to_canonical,
            bars=list(bars_by_key.values()),
            hinges=hinges,
            triangles=triangles,
            weld_pairs=pairs,
            preweld_gaps=preweld_gaps,
            metadata={
                "source": "FOLD",
                "axial_stiffness": axial_stiffness,
                "crease_stiffness": crease_stiffness,
                "facet_stiffness": facet_stiffness,
                "fold_angle_scale": fold_angle_scale,
                "weld_strategy": weld_strategy,
                "nonmanifold_edge_count": sum(len(faces) > 2 for faces in edge_to_faces.values()),
                "preserved_nonmanifold_hinge_count": preserved_nonmanifold_hinges,
            },
        )

    @property
    def node_count(self) -> int:
        return int(self.positions0.shape[0])

    @property
    def original_node_count(self) -> int:
        return int(self.original_positions.shape[0])

    def copy_with_hinge_rest_from_positions(self, positions: np.ndarray) -> "BarHingeModel":
        points = np.asarray(positions, dtype=float)
        hinges = [
            replace(hinge, rest_angle=signed_dihedral(points, hinge.face_a, hinge.face_b, hinge.edge))
            for hinge in self.hinges
        ]
        return BarHingeModel(
            positions0=self.positions0.copy(),
            original_positions=self.original_positions.copy(),
            original_to_canonical=self.original_to_canonical.copy(),
            bars=self.bars,
            hinges=hinges,
            triangles=self.triangles,
            weld_pairs=self.weld_pairs,
            preweld_gaps=self.preweld_gaps,
            metadata={**self.metadata, "hinge_rest_source": "positions"},
        )

    def expand_positions(self, canonical_positions: np.ndarray) -> np.ndarray:
        points = np.asarray(canonical_positions, dtype=float)
        return points[self.original_to_canonical]

    def canonical_indices(self, original_indices: Iterable[int]) -> list[int]:
        return sorted({int(self.original_to_canonical[int(index)]) for index in original_indices})

    def canonical_forces(self, original_forces: dict[int, Sequence[float]] | None = None) -> np.ndarray:
        forces = np.zeros_like(self.positions0)
        if not original_forces:
            return forces
        for original_index, vec in original_forces.items():
            forces[int(self.original_to_canonical[int(original_index)])] += np.asarray(vec, dtype=float)
        return forces

    def components(self, positions: np.ndarray) -> dict[str, float]:
        points = np.asarray(positions, dtype=float)
        axial = 0.0
        for bar in self.bars:
            length = _norm(points[bar.j] - points[bar.i])
            axial += 0.5 * bar.stiffness * (length - bar.length0) ** 2
        crease = 0.0
        facet_bend = 0.0
        for hinge in self.hinges:
            theta = signed_dihedral(points, hinge.face_a, hinge.face_b, hinge.edge)
            value = 0.5 * hinge.stiffness * wrapped_angle_diff(theta, hinge.rest_angle) ** 2
            if hinge.kind == "facet_bend":
                facet_bend += value
            else:
                crease += value
        return {"axial": float(axial), "crease": float(crease), "facet_bend": float(facet_bend)}

    def energy(self, positions: np.ndarray, external_forces: np.ndarray | None = None) -> float:
        comps = self.components(positions)
        total = float(sum(comps.values()))
        if external_forces is not None:
            total -= float(np.sum(np.asarray(external_forces, dtype=float) * np.asarray(positions, dtype=float)))
        return total

    def bar_strains(self, positions: np.ndarray) -> np.ndarray:
        points = np.asarray(positions, dtype=float)
        strains = []
        for bar in self.bars:
            length = _norm(points[bar.j] - points[bar.i])
            strains.append((length - bar.length0) / max(bar.length0, EPS))
        return np.asarray(strains, dtype=float)

    def hinge_angle_rows(self, positions: np.ndarray) -> list[dict[str, Any]]:
        points = np.asarray(positions, dtype=float)
        rows = []
        for idx, hinge in enumerate(self.hinges):
            theta = signed_dihedral(points, hinge.face_a, hinge.face_b, hinge.edge)
            rows.append(
                {
                    "index": idx,
                    "edge": list(hinge.edge),
                    "kind": hinge.kind,
                    "assignment": hinge.assignment,
                    "theta_deg": theta * RAD,
                    "rest_deg": hinge.rest_angle * RAD,
                    "residual_deg": wrapped_angle_diff(theta, hinge.rest_angle) * RAD,
                    "source": hinge.source,
                }
            )
        return rows

    def bar_rigidity_matrix(self, positions: np.ndarray | None = None) -> np.ndarray:
        points = self.positions0 if positions is None else np.asarray(positions, dtype=float)
        matrix = np.zeros((len(self.bars), 3 * self.node_count), dtype=float)
        for row, bar in enumerate(self.bars):
            direction = _unit(points[bar.j] - points[bar.i])
            matrix[row, 3 * bar.i : 3 * bar.i + 3] = -direction
            matrix[row, 3 * bar.j : 3 * bar.j + 3] = direction
        return matrix

    def linear_bar_stiffness(self, positions: np.ndarray | None = None) -> np.ndarray:
        r = self.bar_rigidity_matrix(positions)
        weights = np.diag([bar.stiffness for bar in self.bars])
        return r.T @ weights @ r

    def solve(
        self,
        *,
        initial_positions: np.ndarray | None = None,
        fixed_nodes: Iterable[int] | None = None,
        external_forces: np.ndarray | None = None,
        maxiter: int = 500,
        tolerance: float = 1.0e-9,
    ) -> StaticSolveResult:
        start = self.positions0.copy() if initial_positions is None else np.asarray(initial_positions, dtype=float).copy()
        if start.shape != self.positions0.shape:
            raise ValueError(f"initial positions shape {start.shape} != {self.positions0.shape}")
        fixed = set(self.canonical_indices(fixed_nodes or []))
        if not fixed and self.node_count:
            fixed.add(0)
        mask = np.ones(start.shape, dtype=bool)
        for node in fixed:
            mask[int(node), :] = False
        fixed_template = start.copy()
        x0 = start[mask]
        forces = None if external_forces is None else np.asarray(external_forces, dtype=float)

        def unpack(vec: np.ndarray) -> np.ndarray:
            points = fixed_template.copy()
            points[mask] = vec
            return points

        def objective(vec: np.ndarray) -> float:
            return self.energy(unpack(vec), forces)

        result = minimize(
            objective,
            x0,
            method="L-BFGS-B",
            options={"maxiter": int(maxiter), "ftol": tolerance, "gtol": tolerance, "maxls": 40},
        )
        positions = unpack(np.asarray(result.x, dtype=float))
        comps = self.components(positions)
        strains = self.bar_strains(positions)
        effective_success = bool(result.success) or float(sum(comps.values())) <= max(1.0e-10, tolerance * 100.0)
        message = str(result.message)
        if effective_success and not result.success:
            message = f"{message} (accepted: zero-energy stationary state)"
        return StaticSolveResult(
            positions=positions,
            success=effective_success,
            message=message,
            iterations=int(result.nit),
            energy=float(sum(comps.values())),
            components=comps,
            max_bar_strain=float(np.max(np.abs(strains))) if strains.size else 0.0,
            rms_bar_strain=float(np.sqrt(np.mean(strains**2))) if strains.size else 0.0,
        )

    def linear_response(
        self,
        *,
        fixed_nodes: Iterable[int],
        load_nodes: Iterable[int],
        load_axis: Sequence[float],
        load_total: float = 1.0,
        positions: np.ndarray | None = None,
        regularization: float = 1.0e-8,
    ) -> LinearResponse:
        points = self.positions0 if positions is None else np.asarray(positions, dtype=float)
        fixed = set(self.canonical_indices(fixed_nodes))
        loaded = self.canonical_indices(load_nodes)
        axis = _unit(np.asarray(load_axis, dtype=float))
        if not loaded:
            raise ValueError("load_nodes resolves to an empty canonical set")
        k_full = self.linear_bar_stiffness(points)
        dof_mask = np.ones(3 * self.node_count, dtype=bool)
        for node in fixed:
            dof_mask[3 * node : 3 * node + 3] = False
        k = k_full[np.ix_(dof_mask, dof_mask)]
        k = k + np.eye(k.shape[0]) * regularization
        force = np.zeros(3 * self.node_count, dtype=float)
        for node in loaded:
            force[3 * node : 3 * node + 3] += axis * (load_total / len(loaded))
        f = force[dof_mask]
        disp_free = np.linalg.solve(k, f)
        disp = np.zeros(3 * self.node_count, dtype=float)
        disp[dof_mask] = disp_free
        mean_disp = float(np.mean([np.dot(disp[3 * node : 3 * node + 3], axis) for node in loaded]))
        stiffness = float(load_total / mean_disp) if abs(mean_disp) > EPS else math.inf
        rank = int(np.linalg.matrix_rank(k))
        condition = float(np.linalg.cond(k))
        return LinearResponse(
            displacement=mean_disp,
            stiffness=stiffness,
            compliance=float(mean_disp / load_total),
            rank=rank,
            condition=condition,
            displacement_vector=disp.reshape((self.node_count, 3)),
        )

    def load_displacement_curve(
        self,
        *,
        fixed_nodes: Iterable[int],
        load_nodes: Iterable[int],
        load_axis: Sequence[float],
        loads: Sequence[float],
        initial_positions: np.ndarray | None = None,
        maxiter: int = 300,
    ) -> list[dict[str, Any]]:
        axis = _unit(np.asarray(load_axis, dtype=float))
        loaded = self.canonical_indices(load_nodes)
        if not loaded:
            raise ValueError("load_nodes resolves to an empty canonical set")
        reference = self.positions0.copy() if initial_positions is None else np.asarray(initial_positions, dtype=float).copy()
        seed = reference.copy()
        rows = []
        for load in loads:
            forces = np.zeros_like(self.positions0)
            for node in loaded:
                forces[node] += axis * (float(load) / len(loaded))
            result = self.solve(
                initial_positions=seed,
                fixed_nodes=fixed_nodes,
                external_forces=forces,
                maxiter=maxiter,
                tolerance=1.0e-8,
            )
            seed = result.positions
            displacement = float(np.mean([(result.positions[node] - reference[node]) @ axis for node in loaded]))
            rows.append(
                {
                    "load": float(load),
                    "displacement": displacement,
                    "energy": result.energy,
                    "components": result.components,
                    "success": result.success,
                    "max_bar_strain": result.max_bar_strain,
                }
            )
        return rows

    def integrity(self, positions: np.ndarray | None = None) -> dict[str, Any]:
        points = self.positions0 if positions is None else np.asarray(positions, dtype=float)
        strains = self.bar_strains(points)
        overused_edges = []
        supported_nonmanifold_edges = []
        edge_faces: dict[tuple[int, int], list[tuple[int, int, int]]] = {}
        for tri in self.triangles:
            for a, b in zip(tri, tri[1:] + tri[:1]):
                key = _edge_key(a, b)
                edge_faces.setdefault(key, []).append(tri)
        for key, incident_faces in edge_faces.items():
            count = len(incident_faces)
            if count > 2:
                paired = [hinge for hinge in self.hinges if hinge.edge == key]
                paired_faces = [face for hinge in paired for face in (hinge.face_a, hinge.face_b)]
                # Exact winding-aware multiset coverage catches both missing
                # and duplicate face pairing even when hinge_count looks right.
                if Counter(paired_faces) == Counter(incident_faces):
                    supported_nonmanifold_edges.append(
                        {"edge": list(key), "face_count": count, "hinge_count": len(paired)}
                    )
                else:
                    overused_edges.append(
                        {"edge": list(key), "face_count": count, "hinge_count": len(paired)}
                    )
        return {
            "original_nodes": self.original_node_count,
            "canonical_nodes": self.node_count,
            "weld_pair_count": len(self.weld_pairs),
            "max_preweld_gap": max(self.preweld_gaps, default=0.0),
            "bars": len(self.bars),
            "hinges": len(self.hinges),
            "triangles": len(self.triangles),
            "max_bar_strain": float(np.max(np.abs(strains))) if strains.size else 0.0,
            "rms_bar_strain": float(np.sqrt(np.mean(strains**2))) if strains.size else 0.0,
            "supported_nonmanifold_edges": supported_nonmanifold_edges,
            "overused_edges": overused_edges,
            "pass": (not overused_edges),
        }


def make_rectangular_plate_fold(nx: int = 3, ny: int = 1, *, dx: float = 1.0, dy: float = 1.0) -> dict[str, Any]:
    vertices = [[i * dx, j * dy, 0.0] for j in range(ny + 1) for i in range(nx + 1)]

    def vid(i: int, j: int) -> int:
        return j * (nx + 1) + i

    edges: list[list[int]] = []
    assignments: list[str] = []
    angles: list[float] = []
    seen: set[tuple[int, int]] = set()

    def add_edge(a: int, b: int, assignment: str) -> None:
        key = _edge_key(a, b)
        if key in seen:
            return
        seen.add(key)
        edges.append([a, b])
        assignments.append(assignment)
        angles.append(0.0)

    faces = []
    for j in range(ny):
        for i in range(nx):
            face = [vid(i, j), vid(i + 1, j), vid(i + 1, j + 1), vid(i, j + 1)]
            faces.append(face)
            for a, b in zip(face, face[1:] + face[:1]):
                boundary = a in {vid(0, 0), vid(nx, 0), vid(0, ny), vid(nx, ny)} and b in {
                    vid(0, 0),
                    vid(nx, 0),
                    vid(0, ny),
                    vid(nx, ny),
                }
                add_edge(a, b, "B" if boundary else "F")
    return {
        "file_spec": 1.2,
        "vertices_coords": vertices,
        "edges_vertices": edges,
        "edges_assignment": assignments,
        "edges_foldAngle": angles,
        "faces_vertices": faces,
    }


def make_cylindrical_miura_fold(
    *,
    rows: int = 3,
    cols: int = 8,
    radius: float = 1.6,
    height: float = 2.4,
    corrugation: float = 0.16,
) -> tuple[dict[str, Any], list[list[int]], np.ndarray, np.ndarray]:
    """Return a tiny cylindrical Miura-like mesh with duplicated seam column."""
    vertices_folded = []
    vertices_unfolded = []
    for r in range(rows + 1):
        z = height * r / rows
        for c in range(cols + 1):
            theta = 2.0 * math.pi * c / cols
            ripple = corrugation * ((-1.0) ** (r + c))
            vertices_folded.append([(radius + ripple) * math.cos(theta), (radius + ripple) * math.sin(theta), z])
            vertices_unfolded.append([radius * math.cos(theta), radius * math.sin(theta), z])

    def vid(r: int, c: int) -> int:
        return r * (cols + 1) + c

    edges: list[list[int]] = []
    assignments: list[str] = []
    angles: list[float] = []
    seen: set[tuple[int, int]] = set()

    def add_edge(a: int, b: int, assignment: str) -> None:
        key = _edge_key(a, b)
        if key in seen:
            return
        seen.add(key)
        edges.append([a, b])
        assignments.append(assignment)
        if assignment == "M":
            angles.append(-55.0)
        elif assignment == "V":
            angles.append(55.0)
        else:
            angles.append(0.0)

    faces = []
    for r in range(rows):
        for c in range(cols):
            face = [vid(r, c), vid(r, c + 1), vid(r + 1, c + 1), vid(r + 1, c)]
            faces.append(face)
            for a, b in zip(face, face[1:] + face[:1]):
                if r in {0, rows - 1} and (a // (cols + 1)) in {0, rows} and (b // (cols + 1)) in {0, rows}:
                    assignment = "B"
                else:
                    assignment = "M" if ((r + c + a + b) % 2 == 0) else "V"
                add_edge(a, b, assignment)

    weld_pairs = [[vid(r, 0), vid(r, cols)] for r in range(rows + 1)]
    fold = {
        "file_spec": 1.2,
        "file_creator": "scripts/bar_hinge_static.py",
        "file_title": "minimal cylindrical Miura seam demo",
        "vertices_coords": vertices_folded,
        "edges_vertices": edges,
        "edges_assignment": assignments,
        "edges_foldAngle": angles,
        "faces_vertices": faces,
        "x_origami_design_weld_pairs": weld_pairs,
    }
    return fold, weld_pairs, np.asarray(vertices_folded, dtype=float), np.asarray(vertices_unfolded, dtype=float)


def plot_mesh_states(
    model: BarHingeModel,
    states: dict[str, np.ndarray],
    out_path: Path,
    *,
    title: str = "bar-and-hinge states",
) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection

    count = len(states)
    fig = plt.figure(figsize=(5.0 * count, 4.5), dpi=160)
    all_points = np.vstack([points for points in states.values()])
    center = all_points.mean(axis=0)
    radius = max(float(np.max(np.linalg.norm(all_points - center, axis=1))), 1.0)
    for idx, (label, points) in enumerate(states.items(), start=1):
        ax = fig.add_subplot(1, count, idx, projection="3d")
        polys = [[points[a], points[b], points[c]] for a, b, c in model.triangles]
        collection = Poly3DCollection(polys, alpha=0.52, facecolor="#7fb3d5", edgecolor="#1f2d3a", linewidth=0.45)
        ax.add_collection3d(collection)
        for bar in model.bars:
            seg = points[[bar.i, bar.j]]
            ax.plot(seg[:, 0], seg[:, 1], seg[:, 2], color="#243746", linewidth=0.7)
        ax.set_title(label)
        ax.set_xlim(center[0] - radius, center[0] + radius)
        ax.set_ylim(center[1] - radius, center[1] + radius)
        ax.set_zlim(center[2] - radius, center[2] + radius)
        ax.set_box_aspect((1, 1, 1))
        ax.view_init(elev=24, azim=-52)
        ax.set_axis_off()
    fig.suptitle(title)
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path)
    plt.close(fig)


def plot_load_curve(curve: Sequence[dict[str, Any]], out_path: Path) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    loads = [row["load"] for row in curve]
    displacements = [row["displacement"] for row in curve]
    fig, ax = plt.subplots(figsize=(6.0, 4.0), dpi=160)
    ax.plot(displacements, loads, marker="o", color="#b23a48", linewidth=2.0)
    ax.axhline(0.0, color="#777777", linewidth=0.8)
    ax.axvline(0.0, color="#777777", linewidth=0.8)
    ax.set_xlabel("mean loaded-node displacement")
    ax.set_ylabel("total applied load")
    ax.set_title("cylindrical seam demo load-displacement")
    ax.grid(True, color="#dddddd", linewidth=0.7)
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path)
    plt.close(fig)


def run_demo(out_dir: Path) -> dict[str, Any]:
    fold, weld_pairs, folded_original, unfolded_original = make_cylindrical_miura_fold(rows=2, cols=6)
    model0 = BarHingeModel.from_fold(fold, weld_pairs=weld_pairs, axial_stiffness=40.0, crease_stiffness=0.9, facet_stiffness=3.0)
    folded_canonical = np.zeros_like(model0.positions0)
    unfolded_canonical = np.zeros_like(model0.positions0)
    counts = np.zeros(model0.node_count)
    for original_index, canonical in enumerate(model0.original_to_canonical):
        folded_canonical[canonical] += folded_original[original_index]
        unfolded_canonical[canonical] += unfolded_original[original_index]
        counts[canonical] += 1.0
    folded_canonical /= counts[:, None]
    unfolded_canonical /= counts[:, None]
    model = model0.copy_with_hinge_rest_from_positions(folded_canonical)

    bottom = [idx for idx, coord in enumerate(folded_original) if abs(coord[2] - 0.0) < 1.0e-9]
    top = [idx for idx, coord in enumerate(folded_original) if abs(coord[2] - np.max(folded_original[:, 2])) < 1.0e-9]
    folded_result = model.solve(initial_positions=folded_canonical, fixed_nodes=bottom, maxiter=200)
    loads = np.linspace(-0.05, 0.05, 5)
    curve = model.load_displacement_curve(
        fixed_nodes=bottom,
        load_nodes=top,
        load_axis=[0.0, 0.0, 1.0],
        loads=loads,
        initial_positions=folded_result.positions,
        maxiter=80,
    )
    welded_response = model.linear_response(fixed_nodes=bottom, load_nodes=top, load_axis=[0.0, 0.0, 1.0], load_total=1.0)
    open_model = BarHingeModel.from_fold(
        {**fold, "x_origami_design_weld_pairs": []},
        weld_pairs=[],
        axial_stiffness=40.0,
        crease_stiffness=0.9,
        facet_stiffness=3.0,
    ).copy_with_hinge_rest_from_positions(folded_original)
    open_response = open_model.linear_response(fixed_nodes=bottom, load_nodes=top, load_axis=[0.0, 0.0, 1.0], load_total=1.0)

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "cylindrical_miura.fold").write_text(json.dumps(fold, indent=2) + "\n")
    (out_dir / "load_displacement.json").write_text(json.dumps(curve, indent=2) + "\n")
    plot_load_curve(curve, out_dir / "load_displacement.png")
    plot_mesh_states(
        model,
        {"folded seam solve": folded_result.positions, "unfolded reference": unfolded_canonical},
        out_dir / "cylindrical_miura_states.png",
        title="minimal welded cylindrical Miura demo",
    )

    summary = {
        "schema": "bar_hinge_static_demo_v1",
        "out_dir": str(out_dir),
        "source_files": [
            "~/code/origami-refs/OrigamiSimulator/js/staticSolver.js",
            "~/code/origami-refs/OrigamiSimulator/js/rigidSolver.js",
            "~/code/origami-refs/OrigamiSimulator/js/beam.js",
            "~/code/origami-refs/OrigamiSimulator/js/crease.js",
        ],
        "model": model.integrity(folded_result.positions),
        "folded_solve": {
            "success": folded_result.success,
            "message": folded_result.message,
            "iterations": folded_result.iterations,
            "energy": folded_result.energy,
            "components": folded_result.components,
            "max_bar_strain": folded_result.max_bar_strain,
            "rms_bar_strain": folded_result.rms_bar_strain,
        },
        "seam_demo": {
            "weld_pairs": weld_pairs,
            "preweld_gap_max": max(model.preweld_gaps, default=0.0),
            "canonical_nodes": model.node_count,
            "original_nodes": model.original_node_count,
            "welded_linear_stiffness": welded_response.stiffness,
            "open_linear_stiffness": open_response.stiffness,
            "stiffness_ratio_welded_over_open": welded_response.stiffness / open_response.stiffness,
        },
        "artifacts": {
            "fold": str(out_dir / "cylindrical_miura.fold"),
            "load_json": str(out_dir / "load_displacement.json"),
            "load_png": str(out_dir / "load_displacement.png"),
            "states_png": str(out_dir / "cylindrical_miura_states.png"),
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
    run_id = args.run_id or time.strftime("%Y%m%d-%H%M%S_bar_hinge_static")
    summary = run_demo(args.out_root / run_id)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
