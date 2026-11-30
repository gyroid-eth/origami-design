#!/usr/bin/env python3
"""Angle-based Silverberg reduced loop-closure model.

This is the additive implementation requested by the 2026-06-09 handoff.  It
keeps the validated topology/energy/rendering code in
``run_silverberg_reduced_phi_epsilon.py`` and replaces the fragile free-node
least-squares scan with a C4-symmetric rigid construction:

* the central square is fixed in z=0;
* unique nodes A0/B0/S0 generate all outer nodes by 90 degree rotations;
* a prescribed opening fixes the xy radius of S0;
* one remaining angular parameter moves S0 on the sphere around V0;
* A0 and B0 are reconstructed by three-sphere intersections.

Every emitted configuration is therefore bar-rigid by construction.  The only
continuous search left at each opening is the one angular facet-bending DOF.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import numpy as np
from scipy.optimize import minimize_scalar

from scripts.run_silverberg_reduced_phi_epsilon import (
    LoopCell,
    RAD,
    count_stable,
    folded_flat_config,
    render_states_3d,
    rigid_branch_openings,
)
DEFAULT_KB_VALUES = [1.0, 10.0, 36.0, 100.0, 1000.0]
DEFAULT_PHI_GRID = [10.0, 15.0, 18.0, 20.0, 22.0, 24.0, 25.0, 28.0, 30.0, 35.0, 40.0, 45.0]
DEFAULT_PHI_SWEEP_KB = [10.0, 36.0, 100.0, 1000.0]
BAR_TOL = 1.0e-7
EPS = 1.0e-12
OPEN_MAX_RHO_DEG = 35.0
OPEN_Z_RANGE_OVER_L = 0.35
CONTINUITY_SLACK_RMS = 0.03


def _rz90(p: np.ndarray) -> np.ndarray:
    return np.array([-p[1], p[0], p[2]], dtype=float)


def _rot_c4(p: np.ndarray, k: int) -> np.ndarray:
    q = np.array(p, dtype=float)
    for _ in range(k % 4):
        q = _rz90(q)
    return q


def _edge_length(cell: LoopCell, edge: tuple[int, int]) -> float:
    return dict(cell.topo.bars)[tuple(sorted(edge))]


def config_rms_distance(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.sqrt(np.mean((np.asarray(a, dtype=float) - np.asarray(b, dtype=float)) ** 2)))


def config_metrics(cell: LoopCell, X: np.ndarray) -> dict[str, Any]:
    cr, dg = cell.dihedrals(X)
    z = np.asarray(X, dtype=float)[:, 2]
    max_rho = float(np.max(np.abs(cr)) * RAD)
    max_psi = float(np.max(np.abs(dg)) * RAD)
    z_range = float(np.ptp(z))
    return {
        "dx_over_L": float(cell.opening(X) / cell.L),
        "max_rho_deg": max_rho,
        "max_psi_deg": max_psi,
        "z_min": float(np.min(z)),
        "z_max": float(np.max(z)),
        "z_range": z_range,
        "z_range_over_L": float(z_range / cell.L),
        "rho_deg": [float(v * RAD) for v in cr],
        "psi_deg": [float(v * RAD) for v in dg],
        "open_like": max_rho <= OPEN_MAX_RHO_DEG and z_range <= OPEN_Z_RANGE_OVER_L * cell.L,
    }


def stable_role(cell: LoopCell, X: np.ndarray, *, folded_dx: float, flat_dx: float) -> str:
    metrics = config_metrics(cell, X)
    dx = cell.opening(X)
    if metrics["open_like"] or abs(dx - flat_dx) <= 1.0e-7 * cell.L:
        return "physical_open"
    if abs(dx - folded_dx) <= 1.0e-6 * cell.L or metrics["max_rho_deg"] >= 135.0:
        return "physical_folded"
    return "spurious_folded_branch"


def _normalise_square_diagonals(cell: LoopCell) -> None:
    """Use deterministic square diagonals for the local angle model.

    ``build_topology`` chooses the shorter diagonal, and square facets are exact
    ties.  Floating-point tie noise can flip the virtual crease between V-S and
    A-B as phi changes.  The angle construction below uses the V-S diagonal for
    the four corner squares, so we normalise the local ``LoopCell`` topology
    without touching the source module.
    """
    facets = cell.topo.facets
    for f in facets:
        if f["kind"] != "sq":
            continue
        q = f["quad"]
        f["diag"] = (q[0], q[2])

    tris: list[tuple[int, int, int]] = []
    for f in facets:
        q, d = f["quad"], f["diag"]
        if set(d) == {q[0], q[2]}:
            tris += [(q[0], q[1], q[2]), (q[0], q[2], q[3])]
        else:
            tris += [(q[1], q[2], q[3]), (q[1], q[3], q[0])]

    bars: dict[tuple[int, int], float] = {}
    X0 = cell.X0
    for t in tris:
        for e in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            key = tuple(sorted(e))
            bars[key] = float(np.linalg.norm(X0[e[0]] - X0[e[1]]))

    edge_faces: dict[tuple[int, int], list[int]] = {}
    for ti, t in enumerate(tris):
        for e in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            edge_faces.setdefault(tuple(sorted(e)), []).append(ti)

    cell.topo.tris = tris
    cell.topo.bars = list(bars.items())
    cell.topo.diags = [tuple(sorted(f["diag"])) for f in facets]
    cell.topo.diag_kind = [f["kind"] for f in facets]
    cell.topo.edge_faces = edge_faces
    cell.crease_faces = [cell.topo.edge_faces[e] for e in cell.topo.creases]
    cell.diag_faces = [cell.topo.edge_faces[e] for e in cell.topo.diags]
    bar_map = dict(cell.topo.bars)
    cell.crease_len = np.array([bar_map[e] for e in cell.topo.creases])
    cell.diag_len = np.array([bar_map[e] for e in cell.topo.diags])
    phi = cell.phi_deg * math.pi / 180.0
    cell.lam = np.array(
        [math.sqrt(2.0) if k == "sq" else 2.0 * math.sin(phi / 2.0) for k in cell.topo.diag_kind]
    )
    cell.rest = None


def _sphere3(
    c1: np.ndarray,
    r1: float,
    c2: np.ndarray,
    r2: float,
    c3: np.ndarray,
    r3: float,
    *,
    tol: float = 1.0e-10,
) -> list[np.ndarray]:
    """Return intersections of three spheres.

    Degenerate collinear center cases occur at the exact flat-folded endpoint.
    Those endpoint configurations are inserted explicitly by ``AngleC4Builder``;
    this helper intentionally returns no points for such singular cases.
    """
    c1 = np.asarray(c1, dtype=float)
    c2 = np.asarray(c2, dtype=float)
    c3 = np.asarray(c3, dtype=float)
    v12 = c2 - c1
    d = float(np.linalg.norm(v12))
    if d < tol:
        return []

    ex = v12 / d
    x = (r1 * r1 - r2 * r2 + d * d) / (2.0 * d)
    h2 = r1 * r1 - x * x
    if h2 < -BAR_TOL:
        return []
    h2 = max(0.0, h2)

    v13 = c3 - c1
    i = float(np.dot(ex, v13))
    u = v13 - i * ex
    uj = float(np.linalg.norm(u))
    if uj < tol:
        return []
    ey = u / uj
    j = float(np.dot(ey, v13))
    if abs(j) < tol:
        return []

    y = (r1 * r1 - r3 * r3 + i * i + j * j - 2.0 * i * x) / (2.0 * j)
    z2 = h2 - y * y
    if z2 < -BAR_TOL:
        return []
    z2 = max(0.0, z2)

    base = c1 + x * ex + y * ey
    ez = np.cross(ex, ey)
    if z2 < 1.0e-14:
        return [base]
    z = math.sqrt(z2)
    return [base + z * ez, base - z * ez]


def install_folded_rest(cell: LoopCell) -> np.ndarray:
    """Set crease rest angles to the folded-flat endpoint dihedrals.

    Kept as a small public helper for explicit endpoint checks.  The angle scan
    itself uses the nondegenerate folded-branch signs because this endpoint is a
    flat-fold singularity where all signed dihedrals collapse to +pi.
    """
    folded = folded_flat_config(cell)
    cell.rest = cell.dihedrals(folded)[0]
    return folded


@dataclass
class AnglePoint:
    dx: float
    alpha: float
    X: np.ndarray
    U: float
    Uc: float
    Ub: float
    max_bar: float
    max_psi: float
    branch: str


@dataclass
class AngleC4Builder:
    """C4-symmetric rigid coordinate builder for one ``LoopCell``."""

    cell: LoopCell

    def __post_init__(self) -> None:
        _normalise_square_diagonals(self.cell)
        self.L = float(self.cell.L)
        self.v0 = self.cell.X0[0].copy()
        self.v3 = self.cell.X0[3].copy()
        self.folded = folded_flat_config(self.cell)
        self.folded_regularized = self.folded.copy()
        self.folded_dx = self.cell.opening(self.folded)
        self.flat_dx = self.cell.flat_dx
        self.folded_alpha = math.atan2(float(self.folded[12, 1]), float(self.folded[12, 0]))
        self.flat_alpha = math.atan2(float(self.cell.X0[12, 1]), float(self.cell.X0[12, 0]))
        self.corner_diag = _edge_length(self.cell, (0, 12))
        self.rhomb_diag = _edge_length(self.cell, (3, 4))
        self._candidate_cache: dict[tuple[float, float], list[np.ndarray]] = {}
        self.cell.rest = self._folded_branch_rest_angles()

    def _folded_branch_rest_angles(self) -> np.ndarray:
        """Crease rest angles read from a nondegenerate folded-branch probe."""
        span_dx = self.flat_dx - self.folded_dx
        probe_dx = self.folded_dx + max(1.0e-4 * span_dx, 1.0e-6 * self.L)
        interval = self.alpha_interval(probe_dx)
        folded_cr, _ = self.cell.dihedrals(self.folded)
        fallback = np.sign(folded_cr)
        fallback[fallback == 0.0] = 1.0
        if interval is None:
            return folded_cr

        lo, hi = interval
        span = hi - lo
        best: np.ndarray | None = None
        best_dist = math.inf
        for frac in (1.0e-6, 1.0e-5, 1.0e-4, 1.0e-3, 5.0e-3, 1.0e-2, 2.0e-2, 5.0e-2):
            alpha = lo + span * frac
            for X in self.candidates(probe_dx, alpha):
                dist = float(np.linalg.norm(X - self.folded))
                if dist < best_dist:
                    best_dist = dist
                    best = X
        if best is None:
            return folded_cr

        self.folded_regularized = best.copy()
        cr, _ = self.cell.dihedrals(best)
        signs = np.sign(cr)
        signs[signs == 0.0] = fallback[signs == 0.0]
        return np.where(np.abs(cr) > 1.0e-6, cr, signs * math.pi)

    def alpha_interval(self, dx: float) -> tuple[float, float] | None:
        """Valid alpha interval where S0 can satisfy |S0 - V0| = sqrt(2) L."""
        r = dx / 2.0
        vxy = self.v0[:2]
        vnorm = float(np.linalg.norm(vxy))
        if r <= EPS or vnorm <= EPS:
            return None
        target = self.corner_diag
        beta = math.atan2(float(vxy[1]), float(vxy[0]))
        threshold = (r * r + vnorm * vnorm - target * target) / (2.0 * r * vnorm)
        if threshold > 1.0 + 1.0e-10:
            return None
        if threshold <= -1.0:
            return beta - math.pi, beta + math.pi
        half = math.acos(max(-1.0, min(1.0, threshold)))
        return beta - half, beta + half

    def _s0_from_alpha(self, dx: float, alpha: float, z_sign: float) -> np.ndarray | None:
        r = dx / 2.0
        xy = np.array([r * math.cos(alpha), r * math.sin(alpha)], dtype=float)
        z2 = self.corner_diag * self.corner_diag - float(np.sum((xy - self.v0[:2]) ** 2))
        if z2 < -BAR_TOL:
            return None
        z = math.sqrt(max(0.0, z2))
        return np.array([xy[0], xy[1], z_sign * z], dtype=float)

    def _build_from_unique(self, A: np.ndarray, B: np.ndarray, S: np.ndarray) -> np.ndarray:
        X = np.zeros((16, 3), dtype=float)
        for k in range(4):
            X[k] = _rot_c4(self.v0, k)
            X[4 + k] = _rot_c4(A, k)
            X[8 + k] = _rot_c4(B, k)
            X[12 + k] = _rot_c4(S, k)
        return X

    def endpoint_config(self, dx: float) -> np.ndarray | None:
        if abs(dx - self.folded_dx) < 1.0e-9:
            return self.folded_regularized.copy()
        if abs(dx - self.flat_dx) < 1.0e-9:
            return self.cell.X0.copy()
        return None

    def candidates(self, dx: float, alpha: float) -> list[np.ndarray]:
        key = (round(float(dx), 10), round(float(alpha), 10))
        cached = self._candidate_cache.get(key)
        if cached is not None:
            return [x.copy() for x in cached]

        out: list[np.ndarray] = []
        for z_sign in (1.0, -1.0):
            S = self._s0_from_alpha(dx, alpha, z_sign)
            if S is None:
                continue
            for A in _sphere3(self.v0, self.L, S, self.L, self.v3, self.rhomb_diag):
                A1 = _rz90(A)
                for B in _sphere3(self.v0, self.L, S, self.L, A1, self.L):
                    X = self._build_from_unique(A, B, S)
                    if float(np.max(np.abs(self.cell.bar_residual(X)))) < BAR_TOL:
                        out.append(X)

        self._candidate_cache[key] = [x.copy() for x in out]
        return out

    def _branch_label(self, dx: float, alpha: float) -> str:
        if abs(dx - self.folded_dx) < 1.0e-7:
            return "folded"
        if abs(dx - self.flat_dx) < 1.0e-7:
            return "unfolded"
        return "folded-side" if abs(alpha - self.folded_alpha) <= abs(alpha - self.flat_alpha) else "flat-side"

    def best_at_opening(
        self,
        dx: float,
        *,
        kc: float,
        kb: float,
        alpha_samples: int = 25,
        refine_count: int = 0,
        alpha_bounds: tuple[float, float] | None = None,
        reference_X: np.ndarray | None = None,
        continuity_slack: float = CONTINUITY_SLACK_RMS,
    ) -> AnglePoint:
        endpoint = self.endpoint_config(dx)
        if endpoint is not None:
            U, Uc, Ub = self.cell.energy(endpoint, kc, kb)
            _, dg = self.cell.dihedrals(endpoint)
            alpha = math.atan2(float(endpoint[12, 1]), float(endpoint[12, 0]))
            return AnglePoint(
                dx=dx,
                alpha=alpha,
                X=endpoint,
                U=U,
                Uc=Uc,
                Ub=Ub,
                max_bar=float(np.max(np.abs(self.cell.bar_residual(endpoint)))),
                max_psi=float(np.max(np.abs(dg))),
                branch=self._branch_label(dx, alpha),
            )

        interval = self.alpha_interval(dx)
        if interval is None:
            raise ValueError(f"opening {dx:.6g} is outside the C4 angle domain")
        lo, hi = interval
        if alpha_bounds is not None:
            lo = max(lo, alpha_bounds[0])
            hi = min(hi, alpha_bounds[1])
            if hi <= lo:
                raise ValueError(f"alpha branch window misses opening {dx:.6g}")
        pad = max((hi - lo) * 1.0e-7, 1.0e-9)
        lo_i, hi_i = lo + pad, hi - pad

        def eval_alpha(alpha: float) -> tuple[float, np.ndarray | None, float]:
            configs = self.candidates(dx, alpha)
            if not configs:
                return math.inf, None, math.inf
            energies = [self.cell.energy(X, kc, kb)[0] for X in configs]
            if reference_X is None:
                best_i = int(np.argmin(energies))
                return float(energies[best_i]), configs[best_i], 0.0
            distances = [config_rms_distance(X, reference_X) for X in configs]
            min_dist = min(distances)
            eligible = [i for i, d in enumerate(distances) if d <= min_dist + continuity_slack]
            best_i = min(eligible, key=lambda i: energies[i])
            return float(energies[best_i]), configs[best_i], float(distances[best_i])

        span = hi_i - lo_i
        edge_fracs = np.array([1.0e-6, 1.0e-5, 1.0e-4, 1.0e-3, 5.0e-3, 1.0e-2, 2.0e-2, 5.0e-2])
        edge_samples = np.concatenate([lo + span * edge_fracs, hi - span * edge_fracs])
        uniform = np.linspace(lo_i, hi_i, max(9, alpha_samples))
        samples = np.unique(np.clip(np.concatenate([uniform, edge_samples]), lo_i, hi_i))
        scored: list[tuple[float, float, np.ndarray, float]] = []
        for alpha in samples:
            U, X, distance = eval_alpha(float(alpha))
            if X is not None and math.isfinite(U):
                scored.append((U, float(alpha), X, distance))
        if not scored:
            raise ValueError(f"no valid C4 rigid configurations at opening {dx:.6g}")

        if reference_X is None:
            scored.sort(key=lambda t: t[0])
            eligible_scored = scored
        else:
            min_distance = min(t[3] for t in scored)
            eligible_scored = [t for t in scored if t[3] <= min_distance + continuity_slack]
            eligible_scored.sort(key=lambda t: t[0])
            scored.sort(key=lambda t: (t[3], t[0]))
        step = (hi_i - lo_i) / max(1, len(samples) - 1)
        refine_seeds = sorted({alpha for _, alpha, _, _ in eligible_scored[:max(0, refine_count)]})
        best = eligible_scored[0]

        for alpha0 in refine_seeds:
            a = max(lo_i, alpha0 - 2.5 * step)
            b = min(hi_i, alpha0 + 2.5 * step)
            if b <= a:
                continue

            def objective(alpha: float) -> float:
                U, _, _ = eval_alpha(alpha)
                return U if math.isfinite(U) else 1.0e30

            res = minimize_scalar(objective, bounds=(a, b), method="bounded", options={"xatol": 1.0e-10})
            U, X, distance = eval_alpha(float(res.x))
            if (
                X is not None
                and math.isfinite(U)
                and U < best[0]
                and (reference_X is None or distance <= best[3] + continuity_slack)
            ):
                best = (U, float(res.x), X, distance)

        U, alpha, X, _ = best
        U, Uc, Ub = self.cell.energy(X, kc, kb)
        _, dg = self.cell.dihedrals(X)
        return AnglePoint(
            dx=dx,
            alpha=alpha,
            X=X,
            U=U,
            Uc=Uc,
            Ub=Ub,
            max_bar=float(np.max(np.abs(self.cell.bar_residual(X)))),
            max_psi=float(np.max(np.abs(dg))),
            branch=self._branch_label(dx, alpha),
        )


def fold_scan_angle(
    cell: LoopCell,
    kb_over_kc: float,
    *,
    kc: float = 1.0,
    n: int = 41,
    alpha_samples: int = 25,
    refine_count: int = 0,
    branch_window: float = 0.35,
) -> dict[str, Any]:
    builder = AngleC4Builder(cell)
    kb = kb_over_kc * kc
    dxs = np.linspace(builder.folded_dx, builder.flat_dx, n)

    def branch_pass(indices: Iterable[int], start_alpha: float) -> dict[int, AnglePoint]:
        out: dict[int, AnglePoint] = {}
        prev_alpha = start_alpha
        prev_X: np.ndarray | None = None
        step_rms: dict[int, float] = {}
        for idx in indices:
            dx = float(dxs[idx])
            interval = builder.alpha_interval(dx)
            bounds = None
            if interval is not None and idx not in (0, n - 1):
                width = (interval[1] - interval[0]) * branch_window
                bounds = (prev_alpha - width, prev_alpha + width)
            try:
                point = builder.best_at_opening(
                    dx,
                    kc=kc,
                    kb=kb,
                    alpha_samples=alpha_samples,
                    refine_count=refine_count,
                    alpha_bounds=bounds,
                    reference_X=prev_X,
                )
            except ValueError:
                point = builder.best_at_opening(
                    dx,
                    kc=kc,
                    kb=kb,
                    alpha_samples=alpha_samples,
                    refine_count=max(0, refine_count - 1),
                    reference_X=prev_X,
                )
            out[idx] = point
            step_rms[idx] = 0.0 if prev_X is None else config_rms_distance(point.X, prev_X)
            prev_X = point.X
            prev_alpha = point.alpha
        out["_step_rms"] = step_rms  # type: ignore[index]
        return out

    folded_branch = branch_pass(range(n), builder.folded_alpha)
    flat_branch = branch_pass(range(n - 1, -1, -1), builder.flat_alpha)
    folded_steps = folded_branch.pop("_step_rms")  # type: ignore[arg-type]
    flat_steps = flat_branch.pop("_step_rms")  # type: ignore[arg-type]
    points: list[AnglePoint] = []
    chosen_branch: list[str] = []
    for i in range(n):
        pf = folded_branch[i]
        pu = flat_branch[i]
        if pf.U <= pu.U:
            points.append(pf)
            chosen_branch.append("folded")
        else:
            points.append(pu)
            chosen_branch.append("unfolded")

    return {
        "dx": dxs,
        "dx_over_L": dxs / cell.L,
        "delta_x_over_L": (dxs - builder.folded_dx) / cell.L,
        "U": np.array([p.U for p in points]),
        "Uc": np.array([p.Uc for p in points]),
        "Ub": np.array([p.Ub for p in points]),
        "psi": np.array([p.max_psi for p in points]),
        "max_bar": np.array([p.max_bar for p in points]),
        "alpha": np.array([p.alpha for p in points]),
        "branch": chosen_branch,
        "configs": [p.X for p in points],
        "U_folded": np.array([folded_branch[i].U for i in range(n)]),
        "U_unfolded": np.array([flat_branch[i].U for i in range(n)]),
        "folded_branch_configs": [folded_branch[i].X for i in range(n)],
        "flat_branch_configs": [flat_branch[i].X for i in range(n)],
        "folded_branch_step_rms": np.array([folded_steps[i] for i in range(n)]),
        "flat_branch_step_rms": np.array([flat_steps[i] for i in range(n)]),
        "folded_opening_over_L": builder.folded_dx / cell.L,
        "flat_opening_over_L": builder.flat_dx / cell.L,
        "folded_alpha": builder.folded_alpha,
        "flat_alpha": builder.flat_alpha,
    }


def _barrier_to_folded(scan: dict[str, Any], start_index: int, folded_index: int = 0) -> float:
    lo, hi = sorted((int(start_index), int(folded_index)))
    peak = float(np.max(scan["U"][lo : hi + 1]))
    return float(max(0.0, peak - float(scan["U"][start_index])))


def annotate_stable_wells(
    cell: LoopCell,
    scan: dict[str, Any],
    wells: list[dict[str, Any]],
    *,
    folded_dx: float,
    flat_dx: float,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    annotated = []
    physical = []
    spurious = []
    for well in wells:
        item = dict(well)
        X = scan["configs"][item["index"]]
        metrics = config_metrics(cell, X)
        role = stable_role(cell, X, folded_dx=folded_dx, flat_dx=flat_dx)
        item["branch_choice"] = scan["branch"][item["index"]]
        item["physical_role"] = role
        item["metrics"] = {k: v for k, v in metrics.items() if k not in {"rho_deg", "psi_deg"}}
        item["barrier_to_folded"] = _barrier_to_folded(scan, item["index"], folded_index=0)
        annotated.append(item)
        if role in {"physical_folded", "physical_open"}:
            physical.append(item)
        else:
            spurious.append(item)
    return annotated, physical, spurious


def analyze_angle(
    cell: LoopCell,
    kb_over_kc: float,
    *,
    n: int = 41,
    alpha_samples: int = 25,
    refine_count: int = 0,
    rel_prom: float = 0.04,
    abs_prom: float = 1.0e-2,
) -> dict[str, Any]:
    scan = fold_scan_angle(cell, kb_over_kc, n=n, alpha_samples=alpha_samples, refine_count=refine_count)
    numerical_stable_raw = count_stable(scan["dx_over_L"], scan["U"], rel_prom=rel_prom, abs_prom=abs_prom)
    numerical_stable = (
        numerical_stable_raw if len(numerical_stable_raw) <= 2 else [numerical_stable_raw[0], numerical_stable_raw[-1]]
    )
    builder = AngleC4Builder(cell)
    annotated_stable, physical_stable, spurious_stable = annotate_stable_wells(
        cell,
        scan,
        numerical_stable,
        folded_dx=builder.folded_dx,
        flat_dx=builder.flat_dx,
    )
    stable = physical_stable
    reverse_barrier = 0.0
    if len(stable) >= 2:
        i0, i1 = stable[0]["index"], stable[-1]["index"]
        lo, hi = min(i0, i1), max(i0, i1)
        peak = float(scan["U"][lo:hi + 1].max())
        higher_well = max(stable[0]["U"], stable[-1]["U"])
        reverse_barrier = peak - higher_well
    return {
        "phi_deg": cell.phi_deg,
        "kb_over_kc": kb_over_kc,
        "n_stable": len(stable),
        "bistable": len(stable) >= 2,
        "stable": stable,
        "stable_raw": physical_stable,
        "numerical_n_stable": len(annotated_stable),
        "numerical_bistable": len(annotated_stable) >= 2,
        "numerical_stable": annotated_stable,
        "numerical_stable_raw": numerical_stable_raw,
        "spurious_stable": spurious_stable,
        "physical_unfolded_present": any(w["physical_role"] == "physical_open" for w in stable),
        "normal_to_folded_barrier": _barrier_to_folded(scan, len(scan["U"]) - 1, folded_index=0),
        "spurious_to_folded_barriers": [
            {"index": w["index"], "dx_over_L": w["dx_over_L"], "barrier_to_folded": w["barrier_to_folded"]}
            for w in spurious_stable
        ],
        "reverse_barrier": float(reverse_barrier),
        "max_bar_residual": float(scan["max_bar"].max()),
        "max_psi_deg": float(np.max(np.abs(scan["psi"])) * RAD),
        "Ub_barrier": float(scan["Ub"].max()),
        "scan": scan,
    }


def find_phi_c_angle(kb_over_kc: float, phi_grid: Iterable[float], **kw: Any) -> float | None:
    """Return the first sampled phi that is bistable."""
    for phi in sorted(float(p) for p in phi_grid):
        res = analyze_angle(LoopCell(phi), kb_over_kc, **kw)
        if res["bistable"]:
            return phi
    return None


def make_phi_grid(phi_min: float, phi_max: float, step: float) -> list[float]:
    if step <= 0.0:
        raise ValueError("phi step must be positive")
    vals = []
    phi = phi_min
    while phi <= phi_max + 1.0e-9:
        vals.append(round(float(phi), 6))
        phi += step
    return vals


def phi_c_curve(
    kb_values: Iterable[float],
    phi_grid: Iterable[float],
    *,
    n: int = 13,
    alpha_samples: int = 17,
    refine_count: int = 0,
) -> dict[str, Any]:
    """Sweep phi for each kb/kc and return sampled Fig.3c-style boundary data."""
    phis = sorted(float(p) for p in phi_grid)
    rows: list[dict[str, Any]] = []
    for kb in [float(k) for k in kb_values]:
        samples = []
        phi_c = None
        for phi in phis:
            res = analyze_angle(LoopCell(phi), kb, n=n, alpha_samples=alpha_samples, refine_count=refine_count)
            sample = {
                "phi_deg": phi,
                "n_stable": res["n_stable"],
                "bistable": res["bistable"],
                "numerical_n_stable": res["numerical_n_stable"],
                "numerical_bistable": res["numerical_bistable"],
                "reverse_barrier": res["reverse_barrier"],
                "max_bar_residual": res["max_bar_residual"],
                "stable_dx_over_L": [w["dx_over_L"] for w in res["stable"]],
                "spurious_dx_over_L": [w["dx_over_L"] for w in res["spurious_stable"]],
            }
            samples.append(sample)
            if phi_c is None and res["bistable"]:
                phi_c = phi
        if phi_c is None:
            status = "above_grid"
            phi_c_plot = None
        elif samples[0]["bistable"]:
            status = "at_or_below_grid_min"
            phi_c_plot = phi_c
        else:
            status = "sampled_crossing"
            phi_c_plot = phi_c
        rows.append(
            {
                "kb_over_kc": kb,
                "phi_c_deg": phi_c,
                "phi_c_plot_deg": phi_c_plot,
                "status": status,
                "samples": samples,
            }
        )
    return {
        "kb_values": [float(k) for k in kb_values],
        "phi_grid": phis,
        "rows": rows,
    }


def phi_c_is_nonincreasing(curve: dict[str, Any]) -> bool:
    vals = []
    for row in curve["rows"]:
        phi_c = row["phi_c_plot_deg"]
        if phi_c is not None:
            vals.append(float(phi_c))
    return all(vals[i + 1] <= vals[i] + 1.0e-9 for i in range(len(vals) - 1))


def _nearest_curve_row(curve: dict[str, Any], kb_over_kc: float) -> dict[str, Any] | None:
    rows = curve.get("rows", [])
    if not rows:
        return None
    return min(rows, key=lambda row: abs(float(row["kb_over_kc"]) - kb_over_kc))


def plot_phi_c_curve(curve: dict[str, Any], out_path: Path) -> Path:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    rows = curve["rows"]
    kb = np.array([row["kb_over_kc"] for row in rows], dtype=float)
    phi_c = np.array(
        [np.nan if row["phi_c_plot_deg"] is None else row["phi_c_plot_deg"] for row in rows],
        dtype=float,
    )
    fig, ax = plt.subplots(figsize=(6.0, 4.2))
    ax.plot(kb, phi_c, "-o", color="#0969da")
    for x, y, row in zip(kb, phi_c, rows):
        label = row["status"]
        if math.isfinite(y):
            ax.annotate(label, (x, y), textcoords="offset points", xytext=(0, 8), ha="center", fontsize=7)
    ax.set_xscale("log")
    ax.set_xlabel("kb/kc")
    ax.set_ylabel("critical phi_c (deg)")
    ax.set_title("Angle-based reduced model: phi_c(kb/kc)")
    ax.grid(alpha=0.3, which="both")
    finite = phi_c[np.isfinite(phi_c)]
    if finite.size:
        pad = max(2.0, float(np.ptp(finite)) * 0.15)
        ax.set_ylim(max(0.0, float(finite.min()) - pad), float(finite.max()) + pad)
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=140)
    plt.close(fig)
    return out_path


def _strip_result(res: dict[str, Any]) -> dict[str, Any]:
    out = {k: v for k, v in res.items() if k != "scan"}
    out["stable"] = res["stable"]
    return out


def _json_default(obj: Any) -> Any:
    if isinstance(obj, np.ndarray):
        return obj.tolist()
    if isinstance(obj, np.generic):
        return obj.item()
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


def plot_energy_curves_angle(cell: LoopCell, kb_over_kc: float, out_path: Path, *, n: int = 31) -> Path:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    res = analyze_angle(cell, kb_over_kc, n=n)
    s = res["scan"]
    x = s["delta_x_over_L"]
    fig, axes = plt.subplots(1, 3, figsize=(13, 4))
    axes[0].plot(x, s["U"], "-o", ms=3, color="#0969da")
    for w in res["numerical_stable"]:
        idx = w["index"]
        if w["physical_role"] == "spurious_folded_branch":
            axes[0].plot(x[idx], w["U"], "x", ms=8, mec="#8c2d04", mew=2, zorder=5)
    for w in res["stable"]:
        idx = w["index"]
        axes[0].plot(x[idx], w["U"], "o", ms=9, mfc="#fb8500", mec="k", zorder=5)
    axes[0].set_title(
        f"Total U (phi={cell.phi_deg:.0f} deg, kb/kc={kb_over_kc:g})\n"
        f"stable equilibria = {res['n_stable']}"
    )
    axes[0].set_xlabel("opening from folded, Delta x / L")
    axes[0].set_ylabel("U (kc=1)")
    axes[1].plot(x, s["Ub"], "-o", ms=3, color="#cf222e")
    axes[1].set_title("bending energy U_bend")
    axes[1].set_xlabel("Delta x / L")
    axes[2].plot(x, s["Uc"], "-o", ms=3, color="#1a7f37")
    axes[2].set_title("crease energy U_crease")
    axes[2].set_xlabel("Delta x / L")
    for ax in axes:
        ax.grid(alpha=0.3)
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=120)
    plt.close(fig)
    return out_path


def pick_render_states_angle(cell: LoopCell, kb_over_kc: float, *, n: int = 31) -> dict[str, np.ndarray]:
    res = analyze_angle(cell, kb_over_kc, n=n)
    s = res["scan"]
    states: dict[str, np.ndarray] = {
        "normal": cell.X0.copy(),
        "folded": folded_flat_config(cell),
    }
    open_wells = [w for w in res["stable"] if w["physical_role"] == "physical_open"]
    if open_wells:
        unfolded = max(open_wells, key=lambda w: w["dx_over_L"])
        states["unfolded"] = s["configs"][unfolded["index"]]
    else:
        states["unfolded"] = cell.X0.copy()
    return states


def candidate_diagnostics_at(
    builder: AngleC4Builder,
    *,
    dx: float,
    alpha: float,
    kc: float,
    kb: float,
    reference_X: np.ndarray | None = None,
) -> list[dict[str, Any]]:
    rows = []
    for idx, X in enumerate(builder.candidates(dx, alpha)):
        U, Uc, Ub = builder.cell.energy(X, kc, kb)
        metrics = config_metrics(builder.cell, X)
        rows.append(
            {
                "candidate_index": idx,
                "U": U,
                "Uc": Uc,
                "Ub": Ub,
                "metrics": metrics,
                "dist_to_flat": config_rms_distance(X, builder.cell.X0),
                "dist_to_folded": config_rms_distance(X, builder.folded_regularized),
                "dist_to_reference": None if reference_X is None else config_rms_distance(X, reference_X),
            }
        )
    rows.sort(key=lambda row: row["U"])
    return rows


def unfolded_branch_diagnostics(
    *,
    phi_deg: float,
    kb_over_kc: float,
    n: int = 31,
    alpha_samples: int = 25,
    refine_count: int = 0,
) -> dict[str, Any]:
    cell = LoopCell(phi_deg)
    res = analyze_angle(cell, kb_over_kc, n=n, alpha_samples=alpha_samples, refine_count=refine_count)
    scan = res["scan"]
    builder = AngleC4Builder(LoopCell(phi_deg))
    target = None
    if res["spurious_stable"]:
        target = max(res["spurious_stable"], key=lambda w: w["dx_over_L"])
    elif res["stable"]:
        target = max(res["stable"], key=lambda w: w["dx_over_L"])
    if target is None:
        candidate_rows = []
        target_metrics = None
    else:
        idx = target["index"]
        X = scan["configs"][idx]
        target_metrics = config_metrics(cell, X)
        candidate_rows = candidate_diagnostics_at(
            builder,
            dx=float(scan["dx"][idx]),
            alpha=float(scan["alpha"][idx]),
            kc=1.0,
            kb=kb_over_kc,
            reference_X=scan["flat_branch_configs"][idx],
        )
    return {
        "schema": "silverberg_unfolded_branch_diagnostics_v1",
        "phi_deg": phi_deg,
        "kb_over_kc": kb_over_kc,
        "open_thresholds": {
            "max_rho_deg": OPEN_MAX_RHO_DEG,
            "z_range_over_L": OPEN_Z_RANGE_OVER_L,
        },
        "physical_unfolded_present": res["physical_unfolded_present"],
        "normal_metrics": config_metrics(cell, cell.X0),
        "folded_metrics": config_metrics(cell, folded_flat_config(cell)),
        "target_well": target,
        "target_metrics_full": target_metrics,
        "candidate_table_at_target_dx_alpha": candidate_rows,
        "barriers": {
            "normal_to_folded": res["normal_to_folded_barrier"],
            "physical_unfolded_to_folded": (
                None
                if not res["physical_unfolded_present"]
                else max(w["barrier_to_folded"] for w in res["stable"] if w["physical_role"] == "physical_open")
            ),
            "spurious_to_folded": res["spurious_to_folded_barriers"],
        },
        "branch_continuity": {
            "folded_max_step_rms": float(np.max(scan["folded_branch_step_rms"][1:])),
            "flat_interior_max_step_rms": float(np.max(scan["flat_branch_step_rms"][1:-1])),
            "flat_folded_endpoint_step_rms": float(scan["flat_branch_step_rms"][0]),
        },
    }


def run_sweep(
    *,
    phi_deg: float,
    kb_values: list[float],
    phi_c_at: float,
    phi_c_grid: list[float],
    n: int,
    alpha_samples: int,
    refine_count: int,
) -> tuple[list[dict[str, Any]], float | None]:
    rows = []
    for kb in kb_values:
        rows.append(
            _strip_result(
                analyze_angle(LoopCell(phi_deg), kb, n=n, alpha_samples=alpha_samples, refine_count=refine_count)
            )
        )
    phi_c = find_phi_c_angle(
        phi_c_at,
        phi_c_grid,
        n=max(13, n // 2),
        alpha_samples=max(17, alpha_samples // 2),
        refine_count=refine_count,
    )
    return rows, phi_c


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--phi", type=float, default=45.0)
    ap.add_argument("--kb-over-kc", type=float, nargs="+", default=DEFAULT_KB_VALUES)
    ap.add_argument("--phi-c-at", type=float, default=100.0)
    ap.add_argument("--phi-c-grid", type=float, nargs="+", default=DEFAULT_PHI_GRID)
    ap.add_argument("--phi-sweep-kb", type=float, nargs="+", default=DEFAULT_PHI_SWEEP_KB)
    ap.add_argument("--phi-sweep-min", type=float, default=15.0)
    ap.add_argument("--phi-sweep-max", type=float, default=50.0)
    ap.add_argument("--phi-sweep-step", type=float, default=2.5)
    ap.add_argument("--phi-sweep-n", type=int, default=13)
    ap.add_argument("--phi-sweep-alpha-samples", type=int, default=17)
    ap.add_argument("--n", type=int, default=25)
    ap.add_argument("--alpha-samples", type=int, default=25)
    ap.add_argument("--refine-count", type=int, default=0)
    ap.add_argument("--out-dir", type=Path, default=None)
    ap.add_argument("--attachments-dir", type=Path, default=None)
    ap.add_argument("--render-kb", type=float, default=36.0)
    args = ap.parse_args(argv)

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    run_name = f"{stamp}_silverberg_angle"
    out_dir = args.out_dir or (PROJECT_ROOT / "runs" / run_name)
    attachments_dir = args.attachments_dir or (PROJECT_ROOT / "attachments" / "silverberg_angle" / run_name)
    out_dir.mkdir(parents=True, exist_ok=True)
    attachments_dir.mkdir(parents=True, exist_ok=True)

    rows, phi_c = run_sweep(
        phi_deg=args.phi,
        kb_values=args.kb_over_kc,
        phi_c_at=args.phi_c_at,
        phi_c_grid=args.phi_c_grid,
        n=args.n,
        alpha_samples=args.alpha_samples,
        refine_count=args.refine_count,
    )
    for row in rows:
        wells = [round(w["dx_over_L"], 3) for w in row["stable"]]
        print(
            f"phi={args.phi:.0f} kb/kc={row['kb_over_kc']:>7g}: "
            f"stable={row['n_stable']} wells={wells} "
            f"rev_barrier={row['reverse_barrier']:.3f} "
            f"maxbar={row['max_bar_residual']:.1e}"
        )
    print(f"phi_c (kb/kc={args.phi_c_at:g}) = {phi_c}")

    sweep_phi_grid = make_phi_grid(args.phi_sweep_min, args.phi_sweep_max, args.phi_sweep_step)
    phi_curve = phi_c_curve(
        args.phi_sweep_kb,
        sweep_phi_grid,
        n=args.phi_sweep_n,
        alpha_samples=args.phi_sweep_alpha_samples,
        refine_count=args.refine_count,
    )
    phi_curve_json = out_dir / "phi_c_curve.json"
    phi_curve_json.write_text(json.dumps(phi_curve, indent=2, default=_json_default) + "\n")
    phi_curve_png = plot_phi_c_curve(phi_curve, out_dir / "phi_c_curve.png")
    print("phi_c(kb/kc): " + ", ".join(
        f"{row['kb_over_kc']:g}->{row['phi_c_deg']}" for row in phi_curve["rows"]
    ))
    print(f"wrote {phi_curve_json}")
    print(f"wrote {phi_curve_png}")

    energy_png = plot_energy_curves_angle(LoopCell(args.phi), 36.0, out_dir / "energy_kb36.png", n=max(args.n, 31))
    unfolded_diag = unfolded_branch_diagnostics(
        phi_deg=args.phi,
        kb_over_kc=args.render_kb,
        n=max(args.n, 31),
        alpha_samples=args.alpha_samples,
        refine_count=args.refine_count,
    )
    unfolded_diag_json = out_dir / "unfolded_branch_diagnostics.json"
    unfolded_diag_json.write_text(json.dumps(unfolded_diag, indent=2, default=_json_default) + "\n")
    states = pick_render_states_angle(LoopCell(args.phi), args.render_kb, n=max(args.n, 31))
    render_paths = render_states_3d(LoopCell(args.phi), states, attachments_dir)

    payload = {
        "schema": "silverberg_reduced_angle_loop_v1",
        "model": "C4 angle-coordinate minimal 4-vertex loop closure",
        "phi_deg": args.phi,
        "rest": "crease dihedrals from a nondegenerate folded-branch probe",
        "rigid_branch_openings": rigid_branch_openings(LoopCell(args.phi)),
        "kb_over_kc_sweep": rows,
        "phi_c": {"kb_over_kc": args.phi_c_at, "phi_c_deg": phi_c, "grid": args.phi_c_grid},
        "phi_c_curve": phi_curve,
        "unfolded_branch_diagnostics": unfolded_diag,
        "fig3c_qualitative_check": {
            "monotone_nonincreasing_phi_c_with_kb": phi_c_is_nonincreasing(phi_curve),
            "expected_direction": "phi_c decreases as kb/kc increases; kb=10 remains monostable over most of this grid; kb=1000 is bistable at the grid minimum",
            "kb36_phi_c_deg": (
                None if _nearest_curve_row(phi_curve, 36.0) is None else _nearest_curve_row(phi_curve, 36.0)["phi_c_deg"]
            ),
            "kb36_near_experimental_25deg": (
                False
                if _nearest_curve_row(phi_curve, 36.0) is None
                or _nearest_curve_row(phi_curve, 36.0)["phi_c_deg"] is None
                else abs(float(_nearest_curve_row(phi_curve, 36.0)["phi_c_deg"]) - 25.0) <= 5.0
            ),
            "sampled_boundary_caveat": "Phi samples near the boundary can show local nonmonotone stable-count flips; phi_c_deg is the first sampled bistable phi, with per-phi samples retained in phi_c_curve.",
            "urgent_physicality_caveat": (
                "Bistability now means a physical folded well plus an open-like unfolded well. "
                "Numerical local minima that remain deeply folded are retained under spurious_stable "
                "and are not rendered as unfolded."
            ),
            "model_limit_hypotheses": [
                "rest angle: nondegenerate folded-branch rest may over-stabilize the folded endpoint relative to paper crease set.",
                "bend placement: one virtual diagonal per facet may shift the hidden facet-bending bridge compared with the experimental square twist.",
                "C4 constraint: exact symmetry removes asymmetric escape paths and can delay the sampled transition.",
            ],
        },
        "params": {"n": args.n, "alpha_samples": args.alpha_samples, "refine_count": args.refine_count},
        "outputs": {
            "energy_png": str(energy_png),
            "phi_c_curve_json": str(phi_curve_json),
            "phi_c_curve_png": str(phi_curve_png),
            "unfolded_branch_diagnostics_json": str(unfolded_diag_json),
            "render_dir": str(attachments_dir),
            "render_pngs": render_paths,
        },
    }
    summary_path = out_dir / "summary.json"
    summary_path.write_text(json.dumps(payload, indent=2, default=_json_default) + "\n")
    print(f"wrote {summary_path}")
    print(f"wrote {energy_png}")
    print(f"wrote {unfolded_diag_json}")
    print(f"rendered {len(render_paths)} PNGs into {attachments_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
