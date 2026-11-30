#!/usr/bin/env python3
"""Silverberg (2015) reduced phi/epsilon model on the MINIMAL 4-vertex loop unit.

This is option **B** from the RainyRamanujan / BiomatterBot design discussion:
the *minimal loop-closure* unit of the square twist -- the central square plus the
four facets that surround it, i.e. the four degree-4 vertices whose cyclic
constraints make the structure isostatic.  This is the "heart" of Silverberg's
square twist, NOT a single Miura vertex.

Why not a single vertex
-----------------------
A single developable degree-4 vertex folds along a 1-DOF rigid path and is
mono-stable; adding facet bending makes the *second* (folded) well require bending,
so larger kb/kc *removes* bistability -- the WRONG direction (verified
numerically).  Silverberg's kb/kc-controlled bistability needs the loop closure
around the central square: the rigid-facet (psi=0) kinematics then admit only two
*isolated* states (folded / unfolded) separated by a geometrically forbidden
region; the hidden facet-bending DOF (psi) bridge that region at an energy cost
~ kb * sin(phi/2) * psi^2.  This file reproduces that mechanism on the minimal
loop and recovers the correct trend (kb/kc large -> bistable, small -> mono) and
the critical plane angle phi_c ~= 20-25 deg.

Model (Silverberg eq. 1)
------------------------
    U = (L/2) [ kc * sum_creases (theta_i - theta0)^2
              + kb * sum_diagonals  lambda_j * psi_j^2 ]
with theta0 = 10 deg (creases plastically set), psi rest = 0 (facets flat when
stress-free), lambda = sqrt(2) for square facets and 2 sin(phi/2) for rhombi.
Facets are kept rigid (all triangle bars fixed length = analytic constraint
preserved, NOT free-node relaxation); each facet bends only along its one
prescribed diagonal "virtual crease".  The reaction coordinate is the opening
Delta x / L (distance between two opposite outer corners).  For each Delta x we
minimise U over the remaining DOF (so psi(Delta x) emerges from geometry, the
double well is NOT baked in).

Parametric by design (for the later "design exploration playground"):
sector/plane angle phi, kb/kc, fold depth, resolution and the *mechanism* are all
arguments.  mechanism="loop_closure" is implemented here; mechanism="pop_through"
is a documented hook for the single-vertex Waitukaitis model (option 1) so the
two can later share the same render / analysis plumbing.

Run:
    ~/miniconda3/bin/python3 scripts/run_silverberg_reduced_phi_epsilon.py
Tests:
    ~/miniconda3/bin/python3 -m pytest tests/test_silverberg_reduced.py
"""

from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import least_squares

DEG = math.pi / 180.0
RAD = 180.0 / math.pi
SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
EPS = 1.0e-12


# --------------------------------------------------------------------------- #
# Geometry: square-twist unit cell (central square + 4 rhombi + 4 corner sq).  #
# 16 corners, 9 facets (each split by one diagonal = virtual crease),          #
# 12 real creases.  C4-symmetric flat crease pattern.                          #
# --------------------------------------------------------------------------- #
def _rot90(p: np.ndarray) -> np.ndarray:
    return np.array([-p[1], p[0]])


def flat_pattern(phi_deg: float, L: float = 1.0) -> np.ndarray:
    """Return the 16 flat (2D) node coordinates.

    Node index layout: 0-3 central-square corners V_k, 4-7 outer A_k,
    8-11 outer B_k, 12-15 corner-square outer S_k, where the k-th node of each
    group is the 90 deg * k rotation of the 0-th (C4 symmetry).
    """
    phi = phi_deg * DEG
    v0 = np.array([L / 2, L / 2])
    e1 = 270 * DEG + phi
    e2 = e1 + 90 * DEG
    a0 = v0 + L * np.array([math.cos(e1), math.sin(e1)])
    b0 = v0 + L * np.array([math.cos(e2), math.sin(e2)])
    s0 = a0 + b0 - v0
    V = [v0]
    A = [a0]
    B = [b0]
    S = [s0]
    for _ in range(1, 4):
        V.append(_rot90(V[-1]))
        A.append(_rot90(A[-1]))
        B.append(_rot90(B[-1]))
        S.append(_rot90(S[-1]))
    P = np.zeros((16, 2))
    for k in range(4):
        P[k] = V[k]
        P[4 + k] = A[k]
        P[8 + k] = B[k]
        P[12 + k] = S[k]
    return P


def _vi(k): return k
def _ai(k): return 4 + k
def _bi(k): return 8 + k
def _si(k): return 12 + k


@dataclass
class Topology:
    facets: list[dict]
    tris: list[tuple[int, int, int]]
    bars: list[tuple[tuple[int, int], float]]
    creases: list[tuple[int, int]]
    diags: list[tuple[int, int]]
    diag_kind: list[str]
    edge_faces: dict[tuple[int, int], list[int]]


def build_topology(P: np.ndarray) -> Topology:
    facets: list[dict] = []
    facets.append(dict(name="center", quad=[_vi(0), _vi(1), _vi(2), _vi(3)], kind="sq"))
    for k in range(4):
        facets.append(dict(name=f"corner{k}", quad=[_vi(k), _ai(k), _si(k), _bi(k)], kind="sq"))
    for k in range(4):
        q = [_vi((k + 1) % 4), _vi(k), _bi(k), _ai((k + 1) % 4)]
        facets.append(dict(name=f"rhomb{k}", quad=q, kind="rh"))
    # pick diagonal per facet (rhombus -> SHORT diagonal)
    for f in facets:
        q = f["quad"]
        d1 = np.linalg.norm(P[q[0]] - P[q[2]])
        d2 = np.linalg.norm(P[q[1]] - P[q[3]])
        f["diag"] = (q[0], q[2]) if d1 <= d2 else (q[1], q[3])
    tris: list[tuple[int, int, int]] = []
    for f in facets:
        q, d = f["quad"], f["diag"]
        if set(d) == {q[0], q[2]}:
            tris += [(q[0], q[1], q[2]), (q[0], q[2], q[3])]
        else:
            tris += [(q[1], q[2], q[3]), (q[1], q[3], q[0])]
    bars: dict[tuple[int, int], float] = {}
    for t in tris:
        for e in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            key = tuple(sorted(e))
            bars[key] = float(np.linalg.norm(P[e[0]] - P[e[1]]))
    creases = [tuple(sorted((_vi(k), _vi((k + 1) % 4)))) for k in range(4)]
    creases += [tuple(sorted((_vi(k), _ai(k)))) for k in range(4)]
    creases += [tuple(sorted((_vi(k), _bi(k)))) for k in range(4)]
    diags = [tuple(sorted(f["diag"])) for f in facets]
    diag_kind = [f["kind"] for f in facets]
    edge_faces: dict[tuple[int, int], list[int]] = {}
    for ti, t in enumerate(tris):
        for e in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            edge_faces.setdefault(tuple(sorted(e)), []).append(ti)
    return Topology(facets, tris, list(bars.items()), creases, diags, diag_kind, edge_faces)


def _tri_normal(X: np.ndarray, t: tuple[int, int, int]) -> np.ndarray:
    n = np.cross(X[t[1]] - X[t[0]], X[t[2]] - X[t[0]])
    nn = np.linalg.norm(n)
    return n / nn if nn > EPS else n


def _signed_dihedral(X, tris, edge, faces) -> float:
    if len(faces) != 2:
        return 0.0
    n0 = _tri_normal(X, tris[faces[0]])
    n1 = _tri_normal(X, tris[faces[1]])
    axis = X[edge[1]] - X[edge[0]]
    axis = axis / (np.linalg.norm(axis) + EPS)
    return math.atan2(float(np.dot(np.cross(n0, n1), axis)), float(np.dot(n0, n1)))


# --------------------------------------------------------------------------- #
# Cell model                                                                   #
# --------------------------------------------------------------------------- #
@dataclass
class LoopCell:
    phi_deg: float
    L: float = 1.0
    theta0_deg: float = 10.0
    P: np.ndarray = field(init=False)
    topo: Topology = field(init=False)

    def __post_init__(self):
        self.P = flat_pattern(self.phi_deg, self.L)
        self.topo = build_topology(self.P)
        self.crease_faces = [self.topo.edge_faces[e] for e in self.topo.creases]
        self.diag_faces = [self.topo.edge_faces[e] for e in self.topo.diags]
        bar_map = dict(self.topo.bars)
        self.crease_len = np.array([bar_map[e] for e in self.topo.creases])
        self.diag_len = np.array([bar_map[e] for e in self.topo.diags])
        # lambda factor per facet diagonal (Silverberg): sqrt2 square, 2 sin(phi/2) rhombus
        phi = self.phi_deg * DEG
        self.lam = np.array([math.sqrt(2.0) if k == "sq" else 2.0 * math.sin(phi / 2.0)
                             for k in self.topo.diag_kind])
        self.X0 = np.column_stack([self.P, np.zeros(16)])  # flat 3D
        self.flat_dx = self.opening(self.X0)
        self._rest = None  # lazy: crease rest angles need a fold solve (see .rest)

    @property
    def rest(self) -> np.ndarray:
        """Crease rest angles (theta0 with M/V signs), computed lazily.

        Geometry-only callers (topology, developability, the rigid folded branch)
        never touch this, so they pay no solver cost.
        """
        if self._rest is None:
            self._rest = self._crease_rest_signs()
        return self._rest

    @rest.setter
    def rest(self, value):
        self._rest = value

    # --- measurements --------------------------------------------------- #
    def bar_residual(self, X: np.ndarray) -> np.ndarray:
        return np.array([np.linalg.norm(X[i] - X[j]) - L0 for (i, j), L0 in self.topo.bars])

    def opening(self, X: np.ndarray) -> float:
        """Reaction coordinate x = distance between two opposite outer corners."""
        return float(np.linalg.norm(X[_si(0)] - X[_si(2)]))

    def dihedrals(self, X: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        cr = np.array([_signed_dihedral(X, self.topo.tris, e, f)
                       for e, f in zip(self.topo.creases, self.crease_faces)])
        dg = np.array([_signed_dihedral(X, self.topo.tris, e, f)
                       for e, f in zip(self.topo.diags, self.diag_faces)])
        return cr, dg

    def energy(self, X: np.ndarray, kc: float, kb: float) -> tuple[float, float, float]:
        cr, dg = self.dihedrals(X)
        rest = self.rest
        Uc = 0.5 * kc * float(np.sum(self.crease_len * (cr - rest) ** 2))
        Ub = 0.5 * kb * float(np.sum(self.lam * self.diag_len * dg ** 2))
        return Uc + Ub, Uc, Ub

    # --- solver --------------------------------------------------------- #
    @staticmethod
    def _gauge_idx() -> list[int]:
        # remove 6 rigid-body DOF: pin node0(x,y,z), node1(y,z), node2(z)
        return [0, 1, 2, 1 * 3 + 1, 1 * 3 + 2, 2 * 3 + 2]

    def energy_min_at(self, X_seed: np.ndarray, dx: float, kc: float, kb: float,
                      *, wbar_base: float = 120.0, wdx: float = 60.0,
                      max_nfev: int = 80) -> tuple[np.ndarray, dict]:
        """Minimise U subject to rigid bars and prescribed opening = dx.

        Implemented as a single least_squares whose residual vector's squared sum
        equals  Wbar^2*||bar||^2 + Wdx^2*(dx-x)^2 + U(kc,kb).  Wbar scales with
        sqrt(kb) so facets stay rigid even when kb is large.
        """
        wbar = wbar_base * math.sqrt(max(kb, 1.0))
        gauge = self._gauge_idx()
        free = [i for i in range(48) if i not in gauge]
        base = X_seed.flatten().copy()

        def unpack(v):
            x = base.copy()
            x[free] = v
            return x.reshape(16, 3)

        def resid(v):
            X = unpack(v)
            cr, dg = self.dihedrals(X)
            return np.concatenate([
                wbar * self.bar_residual(X),
                [wdx * (self.opening(X) - dx)],
                np.sqrt(0.5 * kc * self.crease_len) * (cr - self.rest),
                np.sqrt(0.5 * kb * self.lam * self.diag_len) * dg,
            ])

        r = least_squares(resid, base[free], xtol=1e-12, ftol=1e-12, gtol=1e-12,
                          max_nfev=max_nfev)
        X = unpack(r.x)
        U, Uc, Ub = self.energy(X, kc, kb)
        info = dict(U=U, Uc=Uc, Ub=Ub, opening=self.opening(X),
                    max_bar=float(np.max(np.abs(self.bar_residual(X)))),
                    max_psi=float(np.max(np.abs(self.dihedrals(X)[1]))))
        return X, info

    def _seed(self) -> np.ndarray:
        X = self.X0.copy()
        for k in range(4):
            X[_ai(k), 2] += 0.05
            X[_bi(k), 2] -= 0.05
            X[_si(k), 2] += 0.02
        return X

    def _crease_rest_signs(self) -> np.ndarray:
        """theta0 with M/V signs read from a gentle rigid fold off flat."""
        # bootstrap: temporarily zero rest, fold a little, read crease signs
        self.rest = np.zeros(len(self.topo.creases))
        prev = self._seed()
        for dx in np.linspace(self.flat_dx * 0.999, self.flat_dx * 0.72, 7):
            prev, _ = self.energy_min_at(prev, dx, kc=1.0, kb=1.0e3)
        cr, _ = self.dihedrals(prev)
        return np.sign(cr) * self.theta0_deg * DEG


# --------------------------------------------------------------------------- #
# Folding scan + stable-equilibrium counting                                   #
# --------------------------------------------------------------------------- #
def folded_flat_config(cell: LoopCell) -> np.ndarray:
    """Construct the FOLDED rigid (psi=0) branch by flat-folding (reflections).

    The square twist is isostatic: with rigid flat facets it admits exactly two
    isolated states.  The unfolded one is the flat sheet (cell.X0); the folded one
    is the *flat-folded* configuration, obtained by reflecting each facet across
    its creases (a developable flat-fold).  Returned config has all bars exactly
    preserved (bar residual = 0) and lies in z=0 (degenerate -- perturb z before
    using as an energy-minimisation seed).  For phi=45 this gives opening
    x/L = 2.08, matching Silverberg Fig. 1c's folded branch (x/L ~ 2.0).
    """
    from collections import deque
    P = cell.P
    facets = cell.topo.facets
    creases = set(cell.topo.creases)

    def face_edges(q):
        return [tuple(sorted((q[i], q[(i + 1) % 4]))) for i in range(4)]

    adj: dict[int, list] = {i: [] for i in range(len(facets))}
    for i, fi in enumerate(facets):
        for j in range(i + 1, len(facets)):
            for e in set(face_edges(fi["quad"])) & set(face_edges(facets[j]["quad"])):
                if e in creases:
                    adj[i].append((j, e))
                    adj[j].append((i, e))

    def reflect(p, a, b):
        a = np.asarray(a); b = np.asarray(b)
        d = (b - a) / np.linalg.norm(b - a)
        v = p - a
        return a + 2 * np.dot(v, d) * d - v

    def apply(p, lines):
        for (a, b) in lines:
            p = reflect(p, a, b)
        return p

    iso = {0: []}
    placed = {0}
    dq = deque([0])
    while dq:
        fi = dq.popleft()
        for (fj, e) in adj[fi]:
            if fj in placed:
                continue
            iso[fj] = iso[fi] + [(apply(P[e[0]], iso[fi]), apply(P[e[1]], iso[fi]))]
            placed.add(fj)
            dq.append(fj)
    X2 = np.zeros((16, 2))
    for i, f in enumerate(facets):
        for nd in f["quad"]:
            X2[nd] = apply(P[nd], iso[i])
    return np.column_stack([X2, np.zeros(16)])


def rigid_branch_openings(cell: LoopCell) -> dict[str, float]:
    """The two isolated rigid (psi=0) states' openings: unfolded (flat) & folded."""
    folded = folded_flat_config(cell)
    return {
        "unfolded_x_over_L": cell.flat_dx / cell.L,
        "folded_x_over_L": cell.opening(folded) / cell.L,
        "folded_bar_residual": float(np.max(np.abs(cell.bar_residual(folded)))),
    }


def _dx_grid(cell: LoopCell, n: int, fold_depth: float) -> np.ndarray:
    return np.linspace(cell.flat_dx * 0.999, cell.flat_dx * fold_depth, n)


def _folding_path(cell: LoopCell, dxs: np.ndarray, *, kb_soft: float = 0.3,
                  max_nfev: int = 80) -> list[np.ndarray]:
    """Low-kb continuation flat -> deep fold.

    At small kb the facets bend freely, so the structure can fold smoothly through
    the geometrically forbidden region; this yields a *folded* configuration at
    every opening, used to seed the folded branch at the (stiff) target kb.
    Cached per (n, fold_depth) on the cell.
    """
    key = (len(dxs), round(float(dxs[-1]), 6))
    cache = getattr(cell, "_fold_path_cache", {})
    if key in cache:
        return cache[key]
    prev = cell._seed()
    path = []
    for dx in dxs:
        prev, _ = cell.energy_min_at(prev, dx, kc=1.0, kb=kb_soft, max_nfev=max_nfev)
        path.append(prev.copy())
    cache[key] = path
    cell._fold_path_cache = cache
    return path


def fold_scan(cell: LoopCell, kb_over_kc: float, *, kc: float = 1.0,
              n: int = 31, fold_depth: float = 0.45,
              max_nfev: int = 80) -> dict[str, Any]:
    """Two-branch energy-minimising scan over the opening; min-envelope.

    With rigid (stiff-bar) facets a continuation from flat cannot snap through the
    forbidden region into the folded state, so the two rigid branches are scanned
    separately and combined point-wise (lower energy):

    * unfolded branch -- continuation from the flat state at the target kb;
    * folded branch   -- each opening seeded from the low-kb folding path
                          (`_folding_path`) then relaxed at the target kb.

    When both branches are stable at a given opening, the min-envelope keeps both
    wells; the double well is therefore emergent (folded branch carries the
    bending the geometry demands), not hardcoded.
    """
    kb = kb_over_kc * kc
    dxs = _dx_grid(cell, n, fold_depth)
    path = _folding_path(cell, dxs, max_nfev=max_nfev)

    # unfolded branch: continuation from flat
    unf, unf_X = [], []
    prev = cell._seed()
    for i in range(n):
        prev, info = cell.energy_min_at(prev, dxs[i], kc, kb, max_nfev=max_nfev)
        unf.append(info)
        unf_X.append(prev.copy())

    # folded branch: reach the rigid folded state at the deepest opening by
    # annealing kb (soft -> target) at fixed opening so the facets can flatten
    # into the isolated folded branch, then continue UP in opening.
    ref = path[-1]
    for kb_step in np.geomspace(0.3, max(kb, 0.3), 5):
        ref, _ = cell.energy_min_at(ref, dxs[-1], kc, kb_step, max_nfev=max_nfev)
    fol = [None] * n
    fol_X = [None] * n
    prev = ref
    for i in range(n - 1, -1, -1):
        prev, info = cell.energy_min_at(prev, dxs[i], kc, kb, max_nfev=max_nfev)
        fol[i] = info
        fol_X[i] = prev.copy()

    U = np.zeros(n); Uc = np.zeros(n); Ub = np.zeros(n)
    psi = np.zeros(n); bar = np.zeros(n); configs = []
    branch = []
    for i in range(n):
        if unf[i]["U"] <= fol[i]["U"]:
            ch, X, b = unf[i], unf_X[i], "unfolded"
        else:
            ch, X, b = fol[i], fol_X[i], "folded"
        U[i], Uc[i], Ub[i] = ch["U"], ch["Uc"], ch["Ub"]
        psi[i] = ch["max_psi"]; bar[i] = ch["max_bar"]
        configs.append(X); branch.append(b)
    return dict(dx=dxs, dx_over_L=dxs / cell.L, U=U, Uc=Uc, Ub=Ub, psi=psi,
                max_bar=bar, configs=configs, branch=branch,
                U_unfolded=np.array([d["U"] for d in unf]),
                U_folded=np.array([d["U"] for d in fol]))


def _local_minima(U: np.ndarray) -> list[int]:
    idx = []
    n = len(U)
    for i in range(n):
        left = U[i - 1] if i > 0 else math.inf
        right = U[i + 1] if i < n - 1 else math.inf
        if U[i] <= left and U[i] <= right:
            idx.append(i)
    # collapse plateaus
    out = []
    for i in idx:
        if not out or i - out[-1] > 1:
            out.append(i)
    return out


def _prominence(i: int, U: np.ndarray) -> float:
    """Topographic prominence of local minimum i (how deep its basin is)."""
    n = len(U)
    # walk left until U goes below U[i]; track max (barrier) on the way
    left_barrier = math.inf
    peak = U[i]
    for j in range(i - 1, -1, -1):
        peak = max(peak, U[j])
        if U[j] < U[i]:
            left_barrier = peak - U[i]
            break
    right_barrier = math.inf
    peak = U[i]
    for j in range(i + 1, n):
        peak = max(peak, U[j])
        if U[j] < U[i]:
            right_barrier = peak - U[i]
            break
    return min(left_barrier, right_barrier)


def count_stable(dxs: np.ndarray, U: np.ndarray, *, rel_prom: float = 0.04,
                 abs_prom: float = 1.0e-2) -> list[dict[str, Any]]:
    """Return stable equilibria = local minima with sufficient prominence.

    The global minimum is always kept; secondary wells must be separated by a
    barrier exceeding max(abs_prom, rel_prom * energy_range) to count (this
    rejects shallow numerical wiggles, e.g. the near-flat ripples at small kb)."""
    mins = _local_minima(U)
    if not mins:
        return []
    scale = max(float(U.max() - U.min()), EPS)
    thr = max(abs_prom, rel_prom * scale)
    gmin = int(min(mins, key=lambda i: U[i]))
    keep = []
    for i in mins:
        prom = _prominence(i, U)
        if i == gmin or prom >= thr:
            keep.append(dict(index=int(i), dx_over_L=float(dxs[i]), U=float(U[i]),
                             prominence=float(prom if math.isfinite(prom) else scale)))
    keep.sort(key=lambda d: d["dx_over_L"])
    return keep


def analyze(cell: LoopCell, kb_over_kc: float, *, n: int = 31,
            fold_depth: float = 0.45, max_nfev: int = 80) -> dict[str, Any]:
    scan = fold_scan(cell, kb_over_kc, n=n, fold_depth=fold_depth, max_nfev=max_nfev)
    stable = count_stable(scan["dx_over_L"], scan["U"])
    # reverse barrier: peak between the two outermost wells minus the higher well
    reverse_barrier = 0.0
    if len(stable) >= 2:
        i0, i1 = stable[0]["index"], stable[-1]["index"]
        lo, hi = min(i0, i1), max(i0, i1)
        peak = float(scan["U"][lo:hi + 1].max())
        higher_well = max(stable[0]["U"], stable[-1]["U"])
        reverse_barrier = peak - higher_well
    return dict(phi_deg=cell.phi_deg, kb_over_kc=kb_over_kc,
                n_stable=len(stable), bistable=len(stable) >= 2,
                stable=stable, reverse_barrier=reverse_barrier,
                max_bar_residual=float(scan["max_bar"].max()),
                Ub_barrier=float(scan["Ub"].max()),
                scan=scan)


def find_phi_c(kb_over_kc: float, phi_grid: list[float], **kw) -> float | None:
    """Smallest phi above which the cell is bistable (mono->bi boundary)."""
    prev_bi = None
    boundary = None
    for phi in phi_grid:
        cell = LoopCell(phi)
        res = analyze(cell, kb_over_kc, **kw)
        bi = res["bistable"]
        if prev_bi is False and bi:
            boundary = phi
        prev_bi = bi
    # if bistable across the whole grid, phi_c is at or below the grid minimum
    return boundary


# --------------------------------------------------------------------------- #
# Plotting: energy curves (Fig. 2c / 3d style)                                 #
# --------------------------------------------------------------------------- #
def plot_energy_curves(cell: LoopCell, kb_over_kc: float, out_path: Path,
                       *, n: int = 41) -> Path:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    res = analyze(cell, kb_over_kc, n=n)
    s = res["scan"]
    fig, axes = plt.subplots(1, 3, figsize=(13, 4))
    ax = axes[0]
    ax.plot(s["dx_over_L"], s["U"], "-o", ms=3, color="#0969da")
    for w in res["stable"]:
        ax.plot(w["dx_over_L"], w["U"], "o", ms=10, mfc="#fb8500", mec="k", zorder=5)
    ax.set_title(f"Total U  (phi={cell.phi_deg:.0f} deg, kb/kc={kb_over_kc:g})\n"
                 f"stable equilibria = {res['n_stable']} "
                 f"({'BISTABLE' if res['bistable'] else 'monostable'})")
    ax.set_xlabel("opening  Delta x / L")
    ax.set_ylabel("U  (kc=1)")
    axes[1].plot(s["dx_over_L"], s["Ub"], "-o", ms=3, color="#cf222e")
    axes[1].set_title("bending energy U_bend (barrier)")
    axes[1].set_xlabel("Delta x / L")
    axes[2].plot(s["dx_over_L"], s["Uc"], "-o", ms=3, color="#1a7f37")
    axes[2].set_title("crease energy U_crease (monotonic)")
    axes[2].set_xlabel("Delta x / L")
    for a in axes:
        a.grid(alpha=0.3)
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, dpi=110)
    plt.close(fig)
    return out_path


# --------------------------------------------------------------------------- #
# 3D multi-angle render (parametric: node coords -> PNGs).  Reusable for the    #
# pop-through mechanism later.                                                  #
# --------------------------------------------------------------------------- #
def render_states_3d(cell: LoopCell, states: dict[str, np.ndarray], out_dir: Path,
                     *, azimuths=(0, 60, 120, 180, 240, 300), elev: float = 25.0,
                     dpi: int = 90) -> list[str]:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection
    import matplotlib.cm as cm

    out_dir.mkdir(parents=True, exist_ok=True)
    paths: list[str] = []
    for name, X in states.items():
        _, dg = cell.dihedrals(X)
        psi_abs = np.abs(dg) * RAD  # per-facet bend in deg
        psi_max = max(float(psi_abs.max()), 1e-6)
        for az in azimuths:
            fig = plt.figure(figsize=(4.2, 4.2))
            ax = fig.add_subplot(111, projection="3d")
            # facets coloured by |psi| (flat=blue, popped=red)
            for fi, f in enumerate(cell.topo.facets):
                quad = [X[idx] for idx in f["quad"]]
                col = cm.coolwarm(psi_abs[fi] / psi_max)
                poly = Poly3DCollection([quad], alpha=0.82)
                poly.set_facecolor(col)
                poly.set_edgecolor("#333333")
                ax.add_collection3d(poly)
            # real creases as thick black lines
            for (i, j) in cell.topo.creases:
                ax.plot(*zip(X[i], X[j]), color="k", lw=1.6)
            rng = float(np.ptp(X)) or 1.0
            c = X.mean(axis=0)
            for setlim, lo, hi in ((ax.set_xlim, c[0]-rng*0.6, c[0]+rng*0.6),
                                   (ax.set_ylim, c[1]-rng*0.6, c[1]+rng*0.6),
                                   (ax.set_zlim, c[2]-rng*0.6, c[2]+rng*0.6)):
                setlim(lo, hi)
            try:
                ax.set_box_aspect((1, 1, 1))
            except Exception:
                pass
            ax.view_init(elev=elev, azim=az)
            ax.set_title(f"{name}  (max psi={psi_max:.0f} deg)", fontsize=9)
            ax.set_axis_off()
            p = out_dir / f"state_{name}_az{az:03d}.png"
            fig.savefig(p, dpi=dpi, bbox_inches="tight")
            plt.close(fig)
            paths.append(str(p))
    return paths


def pick_render_states(cell: LoopCell, kb_over_kc: float, *, n: int = 41) -> dict[str, np.ndarray]:
    """normal (flat reference), folded well, unfolded well configs."""
    res = analyze(cell, kb_over_kc, n=n)
    s = res["scan"]
    states: dict[str, np.ndarray] = {"normal": cell.X0.copy()}
    if res["stable"]:
        unfolded = max(res["stable"], key=lambda w: w["dx_over_L"])
        folded = min(res["stable"], key=lambda w: w["dx_over_L"])
        states["unfolded"] = s["configs"][unfolded["index"]]
        states["folded"] = s["configs"][folded["index"]]
        # barrier-top config (most facet bending) if bistable
        if res["bistable"]:
            lo = min(folded["index"], unfolded["index"])
            hi = max(folded["index"], unfolded["index"])
            bi = lo + int(np.argmax(s["U"][lo:hi + 1]))
            states["barrier"] = s["configs"][bi]
    return states


# --------------------------------------------------------------------------- #
# Sweep + CLI                                                                   #
# --------------------------------------------------------------------------- #
def kb_sweep(phi_deg: float, kb_values: list[float], *, n: int = 31,
             fold_depth: float = 0.45) -> list[dict[str, Any]]:
    cell = LoopCell(phi_deg)
    rows = []
    for kb in kb_values:
        res = analyze(cell, kb, n=n, fold_depth=fold_depth)
        rows.append({k: v for k, v in res.items() if k != "scan"})
    return rows


def _strip(res: dict[str, Any]) -> dict[str, Any]:
    out = {k: v for k, v in res.items() if k != "scan"}
    out["stable"] = res["stable"]
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mechanism", choices=["loop_closure", "pop_through"],
                    default="loop_closure",
                    help="loop_closure = Silverberg minimal 4-vertex loop (B, implemented). "
                         "pop_through = single-vertex Waitukaitis (hook, not implemented).")
    ap.add_argument("--phi", type=float, default=45.0, help="plane angle phi (deg)")
    ap.add_argument("--kb-over-kc", type=float, nargs="+",
                    default=[1.0, 10.0, 36.0, 100.0, 1000.0])
    ap.add_argument("--phi-c-grid", type=float, nargs="+",
                    default=[10, 15, 20, 22, 25, 28, 30, 35, 40, 45])
    ap.add_argument("--phi-c-at", type=float, default=36.0,
                    help="kb/kc at which to locate phi_c")
    ap.add_argument("--n", type=int, default=31, help="reaction-coordinate samples")
    ap.add_argument("--fold-depth", type=float, default=0.45,
                    help="minimum opening as fraction of the flat opening")
    ap.add_argument("--render", action="store_true", help="also emit 3D PNGs")
    ap.add_argument("--render-kb", type=float, default=1000.0)
    ap.add_argument("--render-phi", type=float, default=45.0)
    ap.add_argument("--out-dir", type=Path, default=None)
    args = ap.parse_args(argv)

    if args.mechanism == "pop_through":
        raise NotImplementedError(
            "pop_through (single-vertex Waitukaitis) is a documented hook; see "
            "scripts/waitukaitis_vertex.py for the kb/kc-independent fold-spring "
            "bistability.  Implement here to share render/analysis plumbing.")

    out_dir = args.out_dir or (PROJECT_ROOT / "runs" /
                               f"silverberg_reduced_phi{args.phi:.0f}")
    out_dir.mkdir(parents=True, exist_ok=True)

    cell = LoopCell(args.phi)
    sweep_rows = []
    for kb in args.kb_over_kc:
        res = analyze(cell, kb, n=args.n, fold_depth=args.fold_depth)
        sweep_rows.append(_strip(res))
        print(f"phi={args.phi:.0f} kb/kc={kb:>7g}: stable={res['n_stable']} "
              f"({'bistable' if res['bistable'] else 'mono'}) "
              f"wells Dx/L={[round(w['dx_over_L'],2) for w in res['stable']]} "
              f"rev_barrier={res['reverse_barrier']:.3f} maxbar={res['max_bar_residual']:.1e}")

    phi_c = find_phi_c(args.phi_c_at, args.phi_c_grid, n=args.n, fold_depth=args.fold_depth)
    print(f"phi_c (kb/kc={args.phi_c_at:g}) = {phi_c}")

    payload = {
        "schema": "silverberg_reduced_phi_epsilon_loop_v1",
        "mechanism": args.mechanism,
        "model": "minimal 4-vertex central-square loop closure (option B)",
        "phi_deg": args.phi,
        "theta0_deg": cell.theta0_deg,
        "flat_opening_over_L": cell.flat_dx / cell.L,
        "energy": "U=(L/2)[kc sum(theta-theta0)^2 + kb sum lambda psi^2]",
        "kb_over_kc_sweep": sweep_rows,
        "phi_c": {"kb_over_kc": args.phi_c_at, "phi_c_deg": phi_c,
                  "grid": args.phi_c_grid},
        "params": {"n": args.n, "fold_depth": args.fold_depth},
    }
    (out_dir / "summary.json").write_text(json.dumps(payload, indent=2) + "\n")
    print(f"wrote {out_dir/'summary.json'}")

    # close-up energy PNG at kb/kc=36 (and the render kb if asked)
    png = plot_energy_curves(LoopCell(args.phi), 36.0, out_dir / "energy_kb36.png",
                             n=max(args.n, 41))
    print(f"wrote {png}")

    if args.render:
        rc = LoopCell(args.render_phi)
        states = pick_render_states(rc, args.render_kb, n=max(args.n, 41))
        paths = render_states_3d(rc, states, out_dir / "render3d")
        print(f"rendered {len(paths)} PNGs into {out_dir/'render3d'}")
        for p in paths:
            print("  ", p)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
