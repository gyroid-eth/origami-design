from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import minimize


EPS = 1.0e-12


@dataclass(frozen=True)
class Stiffness:
    axial: float = 20.0
    crease: float = 0.7
    panel: float = 0.7
    face: float = 0.2

    @classmethod
    def from_bend_ratio(
        cls,
        bend_ratio: float,
        *,
        axial: float = 20.0,
        crease: float = 0.7,
        face_to_panel: float = 0.2 / 0.7,
        stretch_ratio: float | None = None,
    ) -> "Stiffness":
        if bend_ratio <= 0.0:
            raise ValueError(f"bend_ratio must be positive, got {bend_ratio}")
        if stretch_ratio is not None and stretch_ratio <= 0.0:
            raise ValueError(f"stretch_ratio must be positive, got {stretch_ratio}")
        panel = crease * bend_ratio
        axial = crease * stretch_ratio if stretch_ratio is not None else axial
        return cls(axial=axial, crease=crease, panel=panel, face=panel * face_to_panel)

    @property
    def bend_ratio(self) -> float:
        return self.panel / self.crease if self.crease != 0.0 else math.inf

    @property
    def stretch_ratio(self) -> float:
        return self.axial / self.crease if self.crease != 0.0 else math.inf


@dataclass(frozen=True)
class EdgeTerm:
    vertices: tuple[int, int]
    length0: float
    assignment: str
    full_target_rad: float


@dataclass(frozen=True)
class HingeTerm:
    edge: tuple[int, int]
    faces: tuple[int, int]
    length0: float
    assignment: str
    full_target_rad: float


@dataclass(frozen=True)
class FaceAngleTerm:
    face: int
    vertex: int
    angle0: float


@dataclass
class OneRingPatch:
    vertex_ids: list[str]
    center: int
    outer: list[int]
    coords2d: np.ndarray
    faces: list[tuple[int, int, int]]
    edges: list[EdgeTerm]
    hinges: list[HingeTerm]
    face_angles: list[FaceAngleTerm]
    target_vertex_id: str
    source_fold: str
    construction_note: str

    def target_for(self, term: EdgeTerm | HingeTerm, d_percent: float) -> float:
        if term.assignment in {"M", "V"}:
            return term.full_target_rad * d_percent / 100.0
        return 0.0


def load_fold(path: str | Path) -> dict[str, Any]:
    with Path(path).open() as f:
        return json.load(f)


def unit(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    if norm < EPS:
        return np.zeros_like(vec)
    return vec / norm


def triangle_normal(coords: np.ndarray, face: tuple[int, int, int]) -> np.ndarray:
    a, b, c = (coords[i] for i in face)
    return unit(np.cross(b - a, c - a))


def signed_dihedral(coords: np.ndarray, face_a: tuple[int, int, int], face_b: tuple[int, int, int], edge: tuple[int, int]) -> float:
    n0 = triangle_normal(coords, face_a)
    n1 = triangle_normal(coords, face_b)
    e = unit(coords[edge[1]] - coords[edge[0]])
    y = float(np.dot(np.cross(n0, n1), e))
    x = float(np.clip(np.dot(n0, n1), -1.0, 1.0))
    return math.atan2(y, x)


def triangle_angle(coords: np.ndarray, face: tuple[int, int, int], vertex: int) -> float:
    pos = coords[vertex]
    others = [idx for idx in face if idx != vertex]
    if len(others) != 2:
        raise ValueError("face must be triangular and include vertex")
    v0 = unit(coords[others[0]] - pos)
    v1 = unit(coords[others[1]] - pos)
    return math.acos(float(np.clip(np.dot(v0, v1), -1.0, 1.0)))


def face_angle_target(patch: OneRingPatch, term: FaceAngleTerm, *, beta_deg: float = 0.0) -> float:
    """Return the rest sector angle; beta makes the center vertex non-developable."""
    if term.vertex != patch.center or beta_deg == 0.0:
        return term.angle0
    center_terms = [item for item in patch.face_angles if item.vertex == patch.center]
    center_sum = sum(item.angle0 for item in center_terms)
    target_sum = center_sum - math.radians(beta_deg)
    if target_sum <= 0.0:
        raise ValueError(f"beta_deg={beta_deg} collapses center sector sum")
    return term.angle0 * target_sum / center_sum


def _edge_key(a: int, b: int) -> tuple[int, int]:
    return (a, b) if a < b else (b, a)


def _fold_edge_lookup(fold: dict[str, Any]) -> dict[tuple[int, int], tuple[str, float]]:
    lookup: dict[tuple[int, int], tuple[str, float]] = {}
    assignments = fold.get("edges_assignment", [])
    targets = fold.get("edges_foldAngle", [])
    for idx, (a, b) in enumerate(fold["edges_vertices"]):
        assignment = assignments[idx] if idx < len(assignments) else "F"
        target = targets[idx] if idx < len(targets) and targets[idx] is not None else 0.0
        lookup[_edge_key(int(a), int(b))] = (assignment, math.radians(float(target)))
    return lookup


def build_patch_from_fold(fold: dict[str, Any], *, fold_path: str | Path, target_vertex_id: str = "v_r1_c3") -> OneRingPatch:
    ids = fold.get("x_origami_design_vertex_ids")
    if not ids:
        raise ValueError("FOLD missing x_origami_design_vertex_ids")
    try:
        target_global = ids.index(target_vertex_id)
    except ValueError as exc:
        raise ValueError(f"target vertex not found: {target_vertex_id}") from exc

    source_faces = [tuple(map(int, face)) for face in fold["faces_vertices"] if target_global in face]
    if not source_faces:
        raise ValueError(f"no one-ring faces around {target_vertex_id}")
    if any(len(face) != 3 for face in source_faces):
        raise ValueError("one-ring model expects triangulated FOLD faces")

    used_globals = sorted({idx for face in source_faces for idx in face})
    ordered_globals = [target_global]
    center_xy = np.asarray(fold["vertices_coords"][target_global], dtype=float)
    outer_globals = [idx for idx in used_globals if idx != target_global]
    outer_globals.sort(
        key=lambda idx: math.atan2(
            float(fold["vertices_coords"][idx][1] - center_xy[1]),
            float(fold["vertices_coords"][idx][0] - center_xy[0]),
        )
    )
    ordered_globals.extend(outer_globals)
    local = {global_idx: local_idx for local_idx, global_idx in enumerate(ordered_globals)}
    faces = [tuple(local[idx] for idx in face) for face in source_faces]

    xy = np.asarray([fold["vertices_coords"][idx] for idx in ordered_globals], dtype=float)
    xy = xy - xy[0]
    coords2d = np.zeros((len(ordered_globals), 3), dtype=float)
    coords2d[:, :2] = xy

    edge_lookup = _fold_edge_lookup(fold)
    patch_edges = sorted({_edge_key(a, b) for face in faces for a, b in zip(face, face[1:] + face[:1])})
    reverse_local = {v: k for k, v in local.items()}
    edges: list[EdgeTerm] = []
    for a, b in patch_edges:
        ga, gb = reverse_local[a], reverse_local[b]
        assignment, target = edge_lookup.get(_edge_key(ga, gb), ("F", 0.0))
        edges.append(EdgeTerm((a, b), float(np.linalg.norm(coords2d[b] - coords2d[a])), assignment, target))

    edge_to_faces: dict[tuple[int, int], list[int]] = {}
    for face_idx, face in enumerate(faces):
        for a, b in zip(face, face[1:] + face[:1]):
            edge_to_faces.setdefault(_edge_key(a, b), []).append(face_idx)

    hinges: list[HingeTerm] = []
    edge_lengths = {term.vertices: term.length0 for term in edges}
    for edge, adjacent in sorted(edge_to_faces.items()):
        if len(adjacent) != 2:
            continue
        ga, gb = reverse_local[edge[0]], reverse_local[edge[1]]
        assignment, target = edge_lookup.get(_edge_key(ga, gb), ("F", 0.0))
        hinges.append(HingeTerm(edge, (adjacent[0], adjacent[1]), edge_lengths[edge], assignment, target))

    face_angles = [
        FaceAngleTerm(face_idx, vertex, triangle_angle(coords2d, face, vertex))
        for face_idx, face in enumerate(faces)
        for vertex in face
    ]
    return OneRingPatch(
        vertex_ids=[ids[idx] for idx in ordered_globals],
        center=0,
        outer=list(range(1, len(ordered_globals))),
        coords2d=coords2d,
        faces=faces,
        edges=edges,
        hinges=hinges,
        face_angles=face_angles,
        target_vertex_id=target_vertex_id,
        source_fold=str(fold_path),
        construction_note=(
            "The one-ring is cut directly from the triangulated baseline FOLD. "
            "The d-percent normal Miura embedding is generated by local continuation "
            "of the same spring bar-and-hinge energy, then the outer ring is fixed for the s sweep. "
            "For betaDeg != 0, center-sector face-angle rest targets are scaled so the "
            "one-ring rest sector sum is 360deg - betaDeg; betaDeg=0 is the developable PTD branch."
        ),
    )


def energy(
    patch: OneRingPatch,
    coords: np.ndarray,
    *,
    d_percent: float,
    stiffness: Stiffness,
    include_face_angles: bool = True,
    beta_deg: float = 0.0,
    anchor_coords: np.ndarray | None = None,
    anchor_stiffness: float | None = None,
) -> float:
    total = 0.0
    for term in patch.edges:
        a, b = term.vertices
        length = float(np.linalg.norm(coords[b] - coords[a]))
        total += 0.5 * stiffness.axial * (length - term.length0) ** 2 / max(term.length0, EPS)
    for term in patch.hinges:
        face_a = patch.faces[term.faces[0]]
        face_b = patch.faces[term.faces[1]]
        theta = signed_dihedral(coords, face_a, face_b, term.edge)
        target = patch.target_for(term, d_percent)
        k = stiffness.crease if term.assignment in {"M", "V"} else stiffness.panel
        total += 0.5 * k * (theta - target) ** 2 * term.length0
    if include_face_angles and stiffness.face > 0.0:
        for term in patch.face_angles:
            theta = triangle_angle(coords, patch.faces[term.face], term.vertex)
            total += 0.5 * stiffness.face * (theta - face_angle_target(patch, term, beta_deg=beta_deg)) ** 2
    if anchor_coords is not None and anchor_stiffness is not None and math.isfinite(anchor_stiffness):
        delta = coords[patch.outer] - anchor_coords[patch.outer]
        total += 0.5 * anchor_stiffness * float(np.sum(delta * delta))
    return float(total)


def _coords_from_free_outer(patch: OneRingPatch, flat: np.ndarray) -> np.ndarray:
    coords = patch.coords2d.copy()
    coords[patch.center] = np.zeros(3)
    coords[patch.outer] = flat.reshape((len(patch.outer), 3))
    return coords


def folded_embedding(
    patch: OneRingPatch,
    *,
    d_percent: float,
    stiffness: Stiffness,
    beta_deg: float = 0.0,
    steps: int = 8,
) -> tuple[np.ndarray, dict[str, Any]]:
    coords = patch.coords2d.copy()
    for idx in patch.outer:
        angle = math.atan2(coords[idx, 1], coords[idx, 0])
        coords[idx, 2] = 0.02 * math.sin(2.0 * angle)
    x = coords[patch.outer].reshape(-1)
    history: list[dict[str, Any]] = []
    for current_d in np.linspace(max(d_percent / steps, 1.0e-3), d_percent, steps):
        result = minimize(
            lambda vec: energy(
                patch,
                _coords_from_free_outer(patch, vec),
                d_percent=float(current_d),
                stiffness=stiffness,
                include_face_angles=True,
                beta_deg=beta_deg,
            ),
            x,
            method="L-BFGS-B",
            options={"maxiter": 1200, "ftol": 1.0e-11, "gtol": 1.0e-7},
        )
        x = np.asarray(result.x, dtype=float)
        history.append(
            {
                "d": float(current_d),
                "energy": float(result.fun),
                "success": bool(result.success),
                "iterations": int(result.nit),
                "message": str(result.message),
            }
        )
    return _coords_from_free_outer(patch, x), {"continuation": history}


def outer_plane_frame(coords: np.ndarray, outer: list[int], center: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, float]:
    outer_coords = coords[outer]
    origin = outer_coords.mean(axis=0)
    _, _, vh = np.linalg.svd(outer_coords - origin, full_matrices=False)
    normal = unit(vh[-1])
    s0 = float(np.dot(coords[center] - origin, normal))
    if s0 < 0.0:
        normal = -normal
        s0 = -s0
    u = unit(vh[0])
    v = unit(np.cross(normal, u))
    return origin, u, v, normal, s0


def sweep_center_normal(
    patch: OneRingPatch,
    folded_coords: np.ndarray,
    *,
    d_percent: float,
    stiffness: Stiffness,
    beta_deg: float = 0.0,
    anchor_stiffness: float | None = None,
    points: int = 41,
    sweep_scale: float = 1.25,
) -> tuple[list[dict[str, float]], dict[str, Any]]:
    origin, u, v, normal, s0 = outer_plane_frame(folded_coords, patch.outer, patch.center)
    amplitude = s0 if abs(s0) > 1.0e-6 else 0.35 * max(term.length0 for term in patch.edges)
    s_values = np.linspace(s0, -sweep_scale * amplitude, points)
    outer_coords = folded_coords.copy()
    a0 = float(np.dot(folded_coords[patch.center] - origin, u))
    b0 = float(np.dot(folded_coords[patch.center] - origin, v))
    hard_anchor = anchor_stiffness is None or not math.isfinite(anchor_stiffness)
    free = np.array([a0, b0], dtype=float)
    if not hard_anchor:
        free = np.concatenate([free, outer_coords[patch.outer].reshape(-1)])
    curve: list[dict[str, float]] = []
    diagnostics: list[dict[str, Any]] = []

    def coords_at(ab: np.ndarray, s_value: float) -> np.ndarray:
        coords = outer_coords.copy()
        coords[patch.center] = origin + ab[0] * u + ab[1] * v + s_value * normal
        if not hard_anchor:
            coords[patch.outer] = ab[2:].reshape((len(patch.outer), 3))
        return coords

    for s_value in s_values:
        result = minimize(
            lambda ab: energy(
                patch,
                coords_at(np.asarray(ab, dtype=float), float(s_value)),
                d_percent=d_percent,
                stiffness=stiffness,
                include_face_angles=True,
                beta_deg=beta_deg,
                anchor_coords=outer_coords,
                anchor_stiffness=anchor_stiffness,
            ),
            free,
            method="Powell",
            options={"maxiter": 900 if not hard_anchor else 300, "xtol": 1.0e-9, "ftol": 1.0e-10},
        )
        free = np.asarray(result.x, dtype=float)
        e = energy(
            patch,
            coords_at(free, float(s_value)),
            d_percent=d_percent,
            stiffness=stiffness,
            beta_deg=beta_deg,
            anchor_coords=outer_coords,
            anchor_stiffness=anchor_stiffness,
        )
        curve.append({"s": float(s_value), "E": float(e)})
        diagnostics.append(
            {
                "s": float(s_value),
                "success": bool(result.success),
                "iterations": int(result.nit),
                "message": str(result.message),
                "tangent_a": float(free[0]),
                "tangent_b": float(free[1]),
                "outer_rms_delta": float(
                    np.sqrt(np.mean((coords_at(free, float(s_value))[patch.outer] - outer_coords[patch.outer]) ** 2))
                ),
            }
        )
    meta = {
        "s0": float(s0),
        "normal": [float(x) for x in normal],
        "plane_origin": [float(x) for x in origin],
        "anchor_mode": "hard" if hard_anchor else "soft",
        "anchor_stiffness": None if hard_anchor else float(anchor_stiffness),
        "optimizer": diagnostics,
    }
    return curve, meta


def analyze_curve(curve: list[dict[str, float]]) -> dict[str, Any]:
    energies = np.asarray([row["E"] for row in curve], dtype=float)
    if len(energies) < 3:
        raise ValueError("curve needs at least 3 samples")
    span = max(float(np.ptp(energies)), EPS)
    barrier_tol = max(1.0e-8, 1.0e-4 * span)
    minima: list[int] = []
    if energies[0] <= energies[1] + barrier_tol:
        minima.append(0)
    for idx in range(1, len(energies) - 1):
        if energies[idx] < energies[idx - 1] - barrier_tol and energies[idx] < energies[idx + 1] - barrier_tol:
            minima.append(idx)
    if energies[-1] <= energies[-2] + barrier_tol:
        minima.append(len(energies) - 1)

    initial_idx = int(np.argmin(energies[: max(2, len(energies) // 4)]))
    initial_energy = float(energies[initial_idx])
    basin_energy_tol = max(1.0e-6, 1.0e-3 * max(1.0, abs(initial_energy)))
    later = [idx for idx in minima if 0 < idx < len(energies) - 1 and idx > initial_idx + 1]
    candidate_idx = later[int(np.argmin(energies[later]))] if later else None
    second_idx = None
    peak_idx = int(np.argmax(energies[initial_idx:])) + initial_idx
    forward_barrier = float(energies[peak_idx] - initial_energy)
    reverse_barrier = None
    candidate_well_depth = None
    popped_energy_excess = None
    popped_is_basin = False
    popped_is_low_energy = False
    verdict = "monostable"
    if candidate_idx is not None:
        lo, hi = sorted((initial_idx, candidate_idx))
        peak_idx = lo + int(np.argmax(energies[lo : hi + 1]))
        forward_barrier = float(energies[peak_idx] - initial_energy)
        candidate_well_depth = float(energies[peak_idx] - energies[candidate_idx])
        popped_energy_excess = float(energies[candidate_idx] - initial_energy)
        popped_is_basin = bool(
            energies[candidate_idx] < energies[candidate_idx - 1] - barrier_tol
            and energies[candidate_idx] < energies[candidate_idx + 1] - barrier_tol
        )
        popped_is_low_energy = bool(energies[candidate_idx] <= initial_energy + basin_energy_tol)
        if (
            popped_is_basin
            and popped_is_low_energy
            and forward_barrier > barrier_tol
            and candidate_well_depth > barrier_tol
        ):
            second_idx = candidate_idx
            reverse_barrier = candidate_well_depth
            verdict = "bistable"
    well_depth_popped = reverse_barrier
    return {
        "verdict": verdict,
        "initial_min_index": initial_idx,
        "second_min_index": second_idx,
        "candidate_second_min_index": candidate_idx,
        "peak_index": peak_idx,
        "forward_barrier": forward_barrier,
        "reverse_barrier": reverse_barrier,
        "well_depth_popped": well_depth_popped,
        "candidate_well_depth": candidate_well_depth,
        "popped_energy_excess": popped_energy_excess,
        "popped_is_basin": popped_is_basin,
        "popped_is_low_energy": popped_is_low_energy,
        "basin_energy_tolerance": basin_energy_tol,
        "minima_indices": minima,
        "energy_span": float(span),
    }


def run_one_ring_case(
    *,
    fold_path: str | Path,
    d_percent: float,
    target_vertex_id: str = "v_r1_c3",
    stiffness: Stiffness = Stiffness(),
    beta_deg: float = 0.0,
    anchor_stiffness: float | None = None,
    points: int = 41,
    sweep_scale: float = 1.25,
) -> dict[str, Any]:
    fold = load_fold(fold_path)
    patch = build_patch_from_fold(fold, fold_path=fold_path, target_vertex_id=target_vertex_id)
    folded, fold_meta = folded_embedding(patch, d_percent=d_percent, stiffness=stiffness, beta_deg=beta_deg)
    curve, sweep_meta = sweep_center_normal(
        patch,
        folded,
        d_percent=d_percent,
        stiffness=stiffness,
        beta_deg=beta_deg,
        anchor_stiffness=anchor_stiffness,
        points=points,
        sweep_scale=sweep_scale,
    )
    analysis = analyze_curve(curve)
    result = {
        "d": int(d_percent) if float(d_percent).is_integer() else float(d_percent),
        "target_vertex": target_vertex_id,
        "panelStiffness": stiffness.panel,
        "faceStiffness": stiffness.face,
        "creaseStiffness": stiffness.crease,
        "axialStiffness": stiffness.axial,
        "bendStiffnessRatio": stiffness.bend_ratio,
        "stretchStiffnessRatio": stiffness.stretch_ratio,
        "betaDeg": beta_deg,
        "anchorMode": sweep_meta["anchor_mode"],
        "anchorStiffness": sweep_meta["anchor_stiffness"],
        "s0": sweep_meta["s0"],
        "E0": curve[0]["E"],
        "curve": curve,
        "forward_barrier": analysis["forward_barrier"],
        "reverse_barrier": analysis["reverse_barrier"],
        "verdict": analysis["verdict"],
        "well_depth_popped": analysis["well_depth_popped"],
        "candidate_well_depth": analysis["candidate_well_depth"],
        "popped_energy_excess": analysis["popped_energy_excess"],
        "popped_is_basin": analysis["popped_is_basin"],
        "popped_is_low_energy": analysis["popped_is_low_energy"],
        "analysis": analysis,
        "diagnostics": {
            "geometry": {
                "source_fold": patch.source_fold,
                "target_vertex": patch.target_vertex_id,
                "vertex_ids": patch.vertex_ids,
                "faces": patch.faces,
                "construction": patch.construction_note,
            },
            "folded_embedding": fold_meta,
            "sweep": sweep_meta,
        },
    }
    return result


def save_result(path: str | Path, result: dict[str, Any]) -> None:
    Path(path).write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
