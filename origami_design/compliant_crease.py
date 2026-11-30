from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Any, Literal, Sequence

import numpy as np
from scipy.optimize import minimize

from .model import Design

CreaseRepresentation = Literal["zero_width", "compliant"]

SUPPORT_NODES_ZF_EXAMPLE01 = [2, 5, 11, 16]
LOAD_NODES_ZF_EXAMPLE01 = [29, 30, 31, 32]


def _edge_key(a: int, b: int) -> tuple[int, int]:
    return (a, b) if a < b else (b, a)


def _norm(v: np.ndarray) -> float:
    return float(np.linalg.norm(v))


def _unit(v: np.ndarray) -> np.ndarray:
    n = _norm(v)
    if n <= 1.0e-14:
        return np.zeros_like(v, dtype=float)
    return np.asarray(v, dtype=float) / n


def _ensure_list_size(values: list[Any], index: int, fill: Any) -> None:
    while len(values) <= index:
        values.append(fill() if callable(fill) else fill)


@dataclass(frozen=True)
class CompliantCreasePreset:
    """Calibrated material/mesh constants for finite-width compliant creases."""

    name: str
    width: float
    crease_thickness: float
    panel_thickness: float
    crease_youngs_modulus: float
    panel_youngs_modulus: float
    crease_poisson: float = 0.4
    panel_poisson: float = 0.4
    panel_width: float = 6.0e-3
    diagonal_rate: float = 4.0
    zero_strain_distribution_factor: float = 0.5
    units: str = "m"

    def mechanics_params(self, panel_count: int) -> dict[str, Any]:
        return {
            "panelE": float(self.panel_youngs_modulus),
            "creaseE": float(self.crease_youngs_modulus),
            "panelPoisson": float(self.panel_poisson),
            "creasePoisson": float(self.crease_poisson),
            "panelThickVec": [float(self.panel_thickness)] * int(panel_count),
            "panelW": float(self.panel_width),
            "diagonalRate": float(self.diagonal_rate),
            "zeroStrianDistributionFactor": float(self.zero_strain_distribution_factor),
        }

    def to_json(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "width": self.width,
            "crease_thickness": self.crease_thickness,
            "panel_thickness": self.panel_thickness,
            "creaseE": self.crease_youngs_modulus,
            "panelE": self.panel_youngs_modulus,
            "creasePoisson": self.crease_poisson,
            "panelPoisson": self.panel_poisson,
            "panelW": self.panel_width,
            "diagonalRate": self.diagonal_rate,
            "zeroStrianDistributionFactor": self.zero_strain_distribution_factor,
            "units": self.units,
        }


ZF_EXAMPLE01_PRESET = CompliantCreasePreset(
    name="zhu_filipov_example01",
    width=6.0e-3,
    crease_thickness=1.0e-3,
    panel_thickness=2.2e-3,
    crease_youngs_modulus=25.0e6,
    panel_youngs_modulus=2852.0e6,
    crease_poisson=0.4,
    panel_poisson=0.4,
    panel_width=6.0e-3,
    diagonal_rate=4.0,
)


@dataclass(frozen=True)
class CompliantCreaseSpec:
    edge_id: str
    representation: CreaseRepresentation
    preset: CompliantCreasePreset = ZF_EXAMPLE01_PRESET

    def to_json(self) -> dict[str, Any]:
        return {
            "edge_id": self.edge_id,
            "representation": self.representation,
            "preset": self.preset.to_json(),
        }


@dataclass
class CompliantCreaseModel:
    """Finite-width strip model ported from Zhu-Filipov Example01.

    Node, bar, and spring connectivities are stored 1-based to mirror the
    source MATLAB algorithm.  JSON serialization converts them to 0-based
    indices for browser-side consumers.
    """

    source: dict[str, Any]
    node0: np.ndarray
    panel0: list[list[int]]
    old_node_ids: list[str]
    old_crease_ids: list[str]
    old_crease_connect: list[tuple[int, int]]
    old_crease_type: list[int]
    crease_width: dict[int, float]
    crease_thick: dict[int, float]
    new_node: np.ndarray
    new_panel: list[list[int]]
    new_node2old_node: list[int]
    new_panel2old_panel: list[int]
    bar_connect: list[tuple[int, int]]
    bar_type: list[int]
    spr_ijkl: list[tuple[int, int, int, int]]
    new_crease2old_crease: list[int]
    crease_ref: dict[int, list[int]]
    bar_length: np.ndarray
    bar_area: np.ndarray
    spr_k: np.ndarray
    spr_rest: np.ndarray
    panel_inner_bar_start: int
    center_node_start: int
    type1_bar_num: int
    params: dict[str, Any]
    preset: CompliantCreasePreset
    source_units: str = "m"
    compile_units: str = "m"

    @property
    def node_count(self) -> int:
        return int(self.new_node.shape[0])

    @property
    def bar_count(self) -> int:
        return len(self.bar_connect)

    @property
    def rot_spring_count(self) -> int:
        return sum(1 for row in self.spr_ijkl if row[0] != 0)

    def active_old_crease_indices(self) -> list[int]:
        return sorted(index for index, width in self.crease_width.items() if width > 0.0)

    def active_edge_ids(self) -> list[str]:
        return [
            self.old_crease_ids[index - 1]
            for index in self.active_old_crease_indices()
            if 0 < index <= len(self.old_crease_ids)
        ]

    def count_summary(self) -> dict[str, Any]:
        return {
            "old_node_count": int(self.node0.shape[0]),
            "old_panel_count": len(self.panel0),
            "old_crease_count": len(self.old_crease_connect),
            "new_node_count": self.node_count,
            "new_panel_count": len(self.new_panel),
            "bar_count": self.bar_count,
            "rot_spring_count": self.rot_spring_count,
            "bar_type_counts": {str(i): int(self.bar_type.count(i)) for i in sorted(set(self.bar_type))},
            "active_old_crease_indices": self.active_old_crease_indices(),
            "active_edge_ids": self.active_edge_ids(),
        }


def with_crease_representation(
    design: Design,
    *,
    representation: CreaseRepresentation,
    edge_ids: Sequence[str] | None = None,
    preset: CompliantCreasePreset = ZF_EXAMPLE01_PRESET,
) -> Design:
    """Return a typed design copy carrying selectable crease representation metadata."""

    out = design.copy()
    selected = set(edge_ids or [edge.id for edge in out.edges if edge.is_simulation_hinge])
    out.exports["crease_representation"] = {
        "default": representation,
        "allowed": ["zero_width", "compliant"],
        "preset": preset.to_json() if representation == "compliant" else None,
        "edge_ids": sorted(selected),
    }
    for edge in out.edges:
        if edge.id in selected:
            edge.meta["crease_representation"] = representation
            if representation == "compliant":
                edge.meta["compliant_crease"] = CompliantCreaseSpec(edge.id, representation, preset).to_json()
    return out


def analyze_original_pattern(node0: np.ndarray, panel0: list[list[int]]) -> tuple[list[tuple[int, int]], list[int]]:
    old: list[tuple[int, int]] = []
    counts: list[int] = []
    for panel in panel0:
        edges = [_edge_key(panel[0], panel[-1])]
        edges.extend(_edge_key(a, b) for a, b in zip(panel, panel[1:]))
        for edge in edges:
            if edge in old:
                counts[old.index(edge)] += 1
            else:
                old.append(edge)
                counts.append(1)
    return old, counts


def search_crease_num(connect: list[tuple[int, int]], a: int, b: int) -> int:
    key = _edge_key(a, b)
    for idx, edge in enumerate(connect, start=1):
        if edge == key:
            return idx
    return 0


def search_bar_num(bar_connect: list[tuple[int, int]], a: int, b: int) -> int:
    key = _edge_key(a, b)
    for idx, edge in enumerate(bar_connect):
        if idx == 0:
            continue
        if _edge_key(*edge) == key:
            return idx
    return 0


def spr_theta(points: np.ndarray, spr_ijkl: list[tuple[int, int, int, int]]) -> np.ndarray:
    theta = np.zeros(len(spr_ijkl) + 1, dtype=float)
    for idx, (i, j, k, l) in enumerate(spr_ijkl, start=1):
        if i == 0:
            continue
        ni, nj, nk, nl = points[i - 1], points[j - 1], points[k - 1], points[l - 1]
        rij = ni - nj
        rkj = nk - nj
        rkl = nk - nl
        m = np.cross(rij, rkj)
        n = np.cross(rkj, rkl)
        denom = _norm(m) * _norm(n)
        if denom <= 1.0e-14:
            continue
        sign = 1.0 if abs(float(np.dot(m, rkl))) <= 1.0e-14 else float(np.sign(float(np.dot(m, rkl))))
        val = np.clip(float(np.dot(m, n)) / denom, -1.0, 1.0)
        theta[idx] = float((sign * math.acos(val)) % (2.0 * math.pi))
    return theta


def _mechanical_properties(
    *,
    node_arr: np.ndarray,
    panel0: list[list[int]],
    bar_connect: list[tuple[int, int]],
    bar_type: list[int],
    bar_length: np.ndarray,
    crease_ref: dict[int, list[int]],
    old_crease_type: list[int],
    crease_width: dict[int, float],
    crease_thick: dict[int, float],
    new_panel_num: int,
    panel_inner_bar_start: int,
    center_node_start: int,
    params: dict[str, Any],
) -> tuple[np.ndarray, np.ndarray]:
    bar_num = len(bar_connect) - 1
    bar_area = np.zeros(bar_num + 1, dtype=float)
    spr_k = np.zeros(bar_num + 1, dtype=float)

    def calc_a1(length: float, thickness: float, poisson: float) -> float:
        return length * thickness / 2.0 / (1.0 - poisson**2)

    def calc_a2(length: float, width: float, thickness: float, poisson: float) -> float:
        return ((length * length + width * width) ** 1.5) / 4.0 / (1.0 + poisson) * thickness / length / width

    def calc_kspr1(youngs_modulus: float, thickness: float, width: float) -> float:
        return youngs_modulus * thickness**3 / 4.0 / width

    for crease_index, refs in crease_ref.items():
        if old_crease_type[crease_index - 1] <= 1 or refs[2] == 0:
            continue
        width = crease_width[crease_index]
        thickness = crease_thick[crease_index]
        length = bar_length[refs[0]]
        a1 = calc_a1(length, thickness, params["creasePoisson"])
        a2 = calc_a2(length, width, thickness, params["creasePoisson"])
        k1 = calc_kspr1(params["creaseE"], thickness, width)
        k2 = params["diagonalRate"] * k1
        for pos in (0, 1, 4, 5):
            spr_k[refs[pos]] = bar_length[refs[pos]] * k1
        for pos in (2, 3, 6, 7):
            spr_k[refs[pos]] = bar_length[refs[pos]] * k2
        for idx in (refs[2] - 1, refs[3] + 1, refs[6] - 1, refs[7] + 1):
            if 0 < idx <= bar_num:
                bar_area[idx] = a1
        for pos in (2, 3, 4, 5, 6, 7):
            bar_area[refs[pos]] = a2

    panel_side_node_count = 1
    for panel_index in range(1, new_panel_num + 1):
        panel_node_num = len(panel0[panel_index - 1])
        panel_thick = params["panelThickVec"][panel_index - 1]
        lsum = 0.0
        area = 0.0
        for j in range(1, panel_node_num + 1):
            bar_num1 = search_bar_num(bar_connect, center_node_start + panel_index, panel_side_node_count)
            node1 = node_arr[center_node_start + panel_index - 1]
            node2 = node_arr[panel_side_node_count - 1]
            if j == panel_node_num:
                bar_num2 = search_bar_num(bar_connect, panel_side_node_count, panel_side_node_count + 1 - panel_node_num)
                node3 = node_arr[panel_side_node_count + 1 - panel_node_num - 1]
            else:
                bar_num2 = search_bar_num(bar_connect, panel_side_node_count, panel_side_node_count + 1)
                node3 = node_arr[panel_side_node_count + 1 - 1]
            lsum += bar_length[bar_num1] + bar_length[bar_num2]
            area += 0.5 * _norm(np.cross(node1 - node2, node3 - node2))
            panel_side_node_count += 1
        a_panel = 2.0 * panel_thick * area / (1.0 - params["panelPoisson"]) / lsum
        k_panel = params["panelE"] / 12.0 * panel_thick**3 / params["panelW"]
        for j in range(1, panel_node_num + 1):
            idx1 = panel_side_node_count - panel_node_num + j - 1
            idx2 = panel_side_node_count + panel_inner_bar_start - panel_node_num + j - 1
            if 0 < idx1 <= bar_num:
                bar_area[idx1] += a_panel
            if 0 < idx2 <= bar_num:
                bar_area[idx2] += a_panel
                spr_k[idx2] = k_panel * bar_length[idx2]
    return bar_area, spr_k


def compile_compliant_panels(
    *,
    node0: np.ndarray,
    panel0: list[list[int]],
    compliant_old_crease_indices: Sequence[int],
    old_node_ids: Sequence[str] | None = None,
    old_crease_ids: Sequence[str] | None = None,
    preset: CompliantCreasePreset = ZF_EXAMPLE01_PRESET,
    source: dict[str, Any] | None = None,
    source_units: str = "m",
) -> CompliantCreaseModel:
    """Compile old panels into a finite-width compliant-crease strip mesh."""

    node0 = np.asarray(node0, dtype=float)
    old_crease_connect, old_crease_type = analyze_original_pattern(node0, panel0)
    active = set(int(v) for v in compliant_old_crease_indices)
    crease_width = {idx: 0.0 for idx in range(1, len(old_crease_connect) + 1)}
    crease_thick = {idx: 0.0 for idx in range(1, len(old_crease_connect) + 1)}
    for idx in active:
        if idx < 1 or idx > len(old_crease_connect):
            raise ValueError(f"compliant crease index out of range: {idx}")
        if old_crease_type[idx - 1] <= 1:
            raise ValueError(f"crease {idx} is a boundary edge and cannot be compliant")
        crease_width[idx] = preset.width
        crease_thick[idx] = preset.crease_thickness

    new_node: list[np.ndarray] = [np.zeros(3)]
    new_node2old_node: list[int] = [0]
    new_panel_num = len(panel0)
    new_panel: list[list[int]] = [[] for _ in range(new_panel_num + 1)]
    new_panel2old_panel: list[int] = [0 for _ in range(new_panel_num + 1)]
    bar_connect: list[tuple[int, int]] = [(0, 0)]
    bar_type: list[int] = [0]
    spr_ijkl: list[tuple[int, int, int, int]] = [(0, 0, 0, 0)]
    new_crease2old_crease: list[int] = [0]
    bar_info: list[tuple[int, int, int, int, int]] = [(0, 0, 0, 0, 0)]
    count = 1

    for panel_index, panel in enumerate(panel0, start=1):
        c = panel
        n = len(c)
        temp_crease = [_edge_key(c[0], c[-1])]
        temp_crease.extend(_edge_key(x, y) for x, y in zip(c, c[1:]))
        temp_crease_type = [old_crease_type[old_crease_connect.index(edge)] for edge in temp_crease]
        temp_crease_num = [old_crease_connect.index(edge) + 1 for edge in temp_crease]
        temp_node_type = [0] * n
        if temp_crease_type[0] > 1:
            temp_node_type[-1] += 1
        if temp_crease_type[-1] > 1:
            temp_node_type[-1] += 1
        for j in range(n - 1):
            if temp_crease_type[j] > 1:
                temp_node_type[j] += 1
            if temp_crease_type[j + 1] > 1:
                temp_node_type[j] += 1

        for j0, old_node in enumerate(c):
            j = j0 + 1
            old_pos = node0[old_node - 1]
            if temp_node_type[j0] == 0:
                pos = old_pos.copy()
            elif temp_node_type[j0] == 1:
                if j == 1:
                    v1 = node0[c[-1] - 1] - node0[c[0] - 1]
                    v2 = node0[c[1] - 1] - node0[c[0] - 1]
                    crease1_num = search_crease_num(old_crease_connect, c[0], c[-1])
                    crease2_num = search_crease_num(old_crease_connect, c[1], c[0])
                    v1 = _unit(v1)
                    v2 = _unit(v2)
                    if temp_crease_type[0] > 1:
                        vector = v2
                        crease_w = crease_width[crease1_num]
                    else:
                        vector = v1
                        crease_w = crease_width[crease2_num]
                elif j == n:
                    v1 = node0[c[0] - 1] - node0[c[-1] - 1]
                    v2 = node0[c[-2] - 1] - node0[c[-1] - 1]
                    crease1_num = search_crease_num(old_crease_connect, c[0], c[-1])
                    crease2_num = search_crease_num(old_crease_connect, c[-2], c[-1])
                    v1 = _unit(v1)
                    v2 = _unit(v2)
                    if temp_crease_type[0] > 1:
                        vector = v2
                        crease_w = crease_width[crease1_num]
                    else:
                        vector = v1
                        crease_w = crease_width[crease2_num]
                else:
                    v1 = node0[c[j] - 1] - node0[c[j0] - 1]
                    v2 = node0[c[j0 - 1] - 1] - node0[c[j0] - 1]
                    crease1_num = search_crease_num(old_crease_connect, c[j], c[j0])
                    crease2_num = search_crease_num(old_crease_connect, c[j0 - 1], c[j0])
                    v1 = _unit(v1)
                    v2 = _unit(v2)
                    if temp_crease_type[j0] > 1:
                        vector = v1
                        crease_w = crease_width[crease2_num]
                    else:
                        vector = v2
                        crease_w = crease_width[crease1_num]
                if _norm(np.cross(v1, v2)) != 0.0:
                    theta = math.acos(float(np.dot(v1, v2)) / max(_norm(v1) * _norm(v2), 1.0e-14))
                    length = abs(crease_w / 2.0 / math.sin(math.pi - theta))
                    pos = old_pos + length * vector
                else:
                    pos = old_pos.copy()
            else:
                if j == 1:
                    v1 = _unit(node0[c[-1] - 1] - node0[c[0] - 1])
                    v2 = _unit(node0[c[1] - 1] - node0[c[0] - 1])
                    crease1_num = search_crease_num(old_crease_connect, c[-1], c[0])
                    crease2_num = search_crease_num(old_crease_connect, c[1], c[0])
                elif j == n:
                    v1 = _unit(node0[c[0] - 1] - node0[c[-1] - 1])
                    v2 = _unit(node0[c[-2] - 1] - node0[c[-1] - 1])
                    crease1_num = search_crease_num(old_crease_connect, c[0], c[-1])
                    crease2_num = search_crease_num(old_crease_connect, c[-2], c[-1])
                else:
                    v1 = _unit(node0[c[j] - 1] - node0[c[j0] - 1])
                    v2 = _unit(node0[c[j0 - 1] - 1] - node0[c[j0] - 1])
                    crease1_num = search_crease_num(old_crease_connect, c[j], c[j0])
                    crease2_num = search_crease_num(old_crease_connect, c[j0 - 1], c[j0])
                if _norm(np.cross(v1, v2)) != 0.0:
                    pos = old_pos + crease_width[crease1_num] / 2.0 * v2 + crease_width[crease2_num] / 2.0 * v1
                else:
                    pos = old_pos.copy()
            _ensure_list_size(new_node, count, lambda: np.zeros(3))
            _ensure_list_size(new_node2old_node, count, 0)
            new_node[count] = pos
            new_node2old_node[count] = old_node
            count += 1

        panel_order = []
        for j in range(1, n + 1):
            idx = count - n - 1 + j
            panel_order.append(idx)
            _ensure_list_size(new_crease2old_crease, idx, 0)
            new_crease2old_crease[idx] = temp_crease_num[j - 1]
            if j == 1:
                info = (count - n, count - 1, count - n + 1, count - 2, panel_index)
                conn = (count - n, count - 1)
            elif j == 2:
                info = (count - n, count - n + 1, count - 1, count - n + 2, panel_index)
                conn = (count - n - 2 + j, count - n - 1 + j)
            elif j == n:
                info = (count - n - 2 + j, count - n - 1 + j, count - n - 3 + j, count - n, panel_index)
                conn = (count - n - 2 + j, count - n - 1 + j)
            else:
                info = (count - n - 2 + j, count - n - 1 + j, count - n - 3 + j, count - n + j, panel_index)
                conn = (count - n - 2 + j, count - n - 1 + j)
            _ensure_list_size(bar_info, idx, (0, 0, 0, 0, 0))
            _ensure_list_size(bar_connect, idx, (0, 0))
            bar_info[idx] = info
            bar_connect[idx] = conn
        new_panel[panel_index] = panel_order

    bar_type.extend([1] * (count - 1))
    _ensure_list_size(spr_ijkl, count - 1, (0, 0, 0, 0))
    type1_bar_num = count - 1
    panel_count = new_panel_num + 1
    bar_num = count

    for crease_index in range(1, len(old_crease_connect) + 1):
        crease_w = crease_width[crease_index]
        if old_crease_type[crease_index - 1] == 1:
            continue
        matching = [idx for idx, value in enumerate(new_crease2old_crease) if value == crease_index]
        if len(matching) < 2:
            continue
        edge1, edge2 = matching[:2]
        node_index11, node_index12 = bar_info[edge1][0], bar_info[edge1][1]
        node_index21, node_index22 = bar_info[edge2][0], bar_info[edge2][1]
        node11, node12 = new_node[node_index11], new_node[node_index12]
        node21, node22 = new_node[node_index21], new_node[node_index22]
        node11_ref1 = new_node[bar_info[edge1][2]] - new_node[bar_info[edge1][0]]
        node11_ref2 = new_node[bar_info[edge1][1]] - new_node[bar_info[edge1][0]]
        node21_ref1 = new_node[bar_info[edge1][3]] - new_node[bar_info[edge1][1]]
        node21_ref2 = new_node[bar_info[edge1][0]] - new_node[bar_info[edge1][1]]
        theta1 = math.acos(float(np.dot(node11_ref1, node11_ref2)) / max(_norm(node11_ref1) * _norm(node11_ref2), 1.0e-14))
        theta2 = math.acos(float(np.dot(node21_ref1, node21_ref2)) / max(_norm(node21_ref1) * _norm(node21_ref2), 1.0e-14))
        _ref_vector1 = _unit(node11_ref1) * crease_w / 2.0 / math.sin(theta1)
        _ref_vector2 = _unit(node21_ref1) * crease_w / 2.0 / math.sin(theta2)
        if _norm(node11 - node21) >= _norm(node11 - node22):
            node21, node22 = node22, node21
            node_index21, node_index22 = node_index22, node_index21
        new_node.extend([(node11 + node21) / 2.0, (node12 + node22) / 2.0, 0.25 * (node12 + node22 + node11 + node21)])
        new_node2old_node.extend([0, 0, 0])
        c1, c2, c3 = count, count + 1, count + 2
        count += 3
        strip_panels = [
            [c3, c1, node_index11],
            [node_index21, c1, c3],
            [node_index21, c3, node_index22],
            [node_index22, c2, c3],
            [node_index12, c3, c2],
            [node_index12, c3, node_index11],
        ]
        for panel in strip_panels:
            _ensure_list_size(new_panel, panel_count, list)
            _ensure_list_size(new_panel2old_panel, panel_count, 0)
            new_panel[panel_count] = panel
            new_panel2old_panel[panel_count] = 0
            panel_count += 1
        entries = [
            (2, (node_index11, c1), (0, 0, 0, 0)),
            (3, (node_index11, c3), (node_index12, c3, node_index11, c1)),
            (3, (node_index12, c3), (c2, c3, node_index12, node_index11)),
            (2, (node_index12, c2), (0, 0, 0, 0)),
            (4, (c1, c3), (node_index11, c3, c1, node_index21)),
            (4, (c2, c3), (node_index12, c2, c3, node_index22)),
            (2, (node_index21, c1), (0, 0, 0, 0)),
            (3, (node_index21, c3), (c1, c3, node_index21, node_index22)),
            (3, (node_index22, c3), (c2, node_index22, c3, node_index21)),
            (2, (node_index22, c2), (0, 0, 0, 0)),
        ]
        for typ, conn, ijkl in entries:
            _ensure_list_size(bar_type, bar_num, 0)
            _ensure_list_size(bar_connect, bar_num, (0, 0))
            _ensure_list_size(spr_ijkl, bar_num, (0, 0, 0, 0))
            _ensure_list_size(new_crease2old_crease, bar_num, 0)
            bar_type[bar_num] = typ
            bar_connect[bar_num] = conn
            spr_ijkl[bar_num] = ijkl
            if typ in {3, 4}:
                new_crease2old_crease[bar_num] = crease_index
            bar_num += 1

    center_node_start = count - 1
    panel_inner_bar_start = bar_num - 1
    for panel_index in range(1, new_panel_num + 1):
        c = new_panel[panel_index]
        center = sum((new_node[idx] for idx in c), start=np.zeros(3)) / len(c)
        _ensure_list_size(new_node, count, lambda: np.zeros(3))
        _ensure_list_size(new_node2old_node, count, 0)
        new_node[count] = center
        new_node2old_node[count] = -1
        center_idx = count
        count += 1
        n = len(c)
        for j0, vertex in enumerate(c):
            j = j0 + 1
            _ensure_list_size(bar_type, bar_num, 0)
            _ensure_list_size(bar_connect, bar_num, (0, 0))
            _ensure_list_size(spr_ijkl, bar_num, (0, 0, 0, 0))
            _ensure_list_size(new_crease2old_crease, bar_num, 0)
            bar_type[bar_num] = 5
            bar_connect[bar_num] = (vertex, center_idx)
            if j == 1:
                spr_ijkl[bar_num] = (c[-1], c[0], center_idx, c[1])
                tri = [center_idx, c[0], c[1]]
            elif j == n:
                spr_ijkl[bar_num] = (c[-2], c[-1], center_idx, c[0])
                tri = [center_idx, c[0], c[-1]]
            else:
                spr_ijkl[bar_num] = (c[j0 - 1], c[j0], center_idx, c[j0 + 1])
                tri = [center_idx, c[j0], c[j0 + 1]]
            _ensure_list_size(new_panel, panel_count, list)
            _ensure_list_size(new_panel2old_panel, panel_count, 0)
            new_panel[panel_count] = tri
            new_panel2old_panel[panel_count] = panel_index
            panel_count += 1
            bar_num += 1

    crease_counter = 1
    new_crease_num = len(new_crease2old_crease) - 1
    for crease_index in range(1, len(old_crease_connect) + 1):
        if old_crease_type[crease_index - 1] == 1:
            continue
        matching = [idx for idx, value in enumerate(new_crease2old_crease[: new_crease_num + 1]) if value == crease_index]
        if len(matching) < 2:
            continue
        edge1, edge2 = matching[:2]
        node11, node12 = bar_info[edge1][0], bar_info[edge1][1]
        node21, node22 = bar_info[edge2][0], bar_info[edge2][1]
        if _norm(new_node[node11] - new_node[node21]) >= _norm(new_node[node11] - new_node[node22]):
            node21, node22 = node22, node21
        panel1, panel2 = bar_info[edge1][4], bar_info[edge2][4]
        center_node = type1_bar_num + 3 * (crease_counter - 1) + 3
        spr_ijkl[edge1] = (center_node, node11, node12, center_node_start + panel1)
        spr_ijkl[edge2] = (center_node, node22, node21, center_node_start + panel2)
        crease_counter += 1

    final_new_panel = [panel for idx, panel in enumerate(new_panel) if idx > new_panel_num and panel]
    final_new_panel2old_panel = [
        value
        for idx, value in enumerate(new_panel2old_panel)
        if idx > new_panel_num and idx < len(new_panel) and new_panel[idx]
    ]

    for idx in range(1, len(spr_ijkl)):
        i, j, k, l = spr_ijkl[idx]
        if i == 0:
            continue
        ni, nj, nk = new_node[i], new_node[j], new_node[k]
        vec = np.cross(nj - ni, nk - nj)
        if vec[2] > 0:
            spr_ijkl[idx] = (l, j, k, i)

    for idx in range(panel_inner_bar_start, len(bar_connect)):
        _ensure_list_size(new_crease2old_crease, idx, 0)
        new_crease2old_crease[idx] = 0

    node_arr = np.asarray(new_node[1:], dtype=float)
    bar_conn = bar_connect[1:]
    bar_type_arr = bar_type[1:]
    bar_length = np.zeros(len(bar_conn) + 1, dtype=float)
    for idx, (a_idx, b_idx) in enumerate(bar_conn, start=1):
        bar_length[idx] = _norm(node_arr[b_idx - 1] - node_arr[a_idx - 1])

    crease_ref: dict[int, list[int]] = {}
    for crease_index in range(1, len(old_crease_connect) + 1):
        refs = [idx for idx, value in enumerate(new_crease2old_crease) if value == crease_index][:8]
        refs.extend([0] * (8 - len(refs)))
        crease_ref[crease_index] = refs

    params = preset.mechanics_params(new_panel_num)
    bar_area, spr_k = _mechanical_properties(
        node_arr=node_arr,
        panel0=panel0,
        bar_connect=bar_connect,
        bar_type=bar_type,
        bar_length=bar_length,
        crease_ref=crease_ref,
        old_crease_type=old_crease_type,
        crease_width=crease_width,
        crease_thick=crease_thick,
        new_panel_num=new_panel_num,
        panel_inner_bar_start=panel_inner_bar_start,
        center_node_start=center_node_start,
        params=params,
    )
    rest_theta = spr_theta(node_arr, spr_ijkl[1:])
    crease_ids = list(old_crease_ids or [f"old_crease_{idx}" for idx in range(1, len(old_crease_connect) + 1)])
    node_ids = list(old_node_ids or [f"old_node_{idx}" for idx in range(1, len(node0) + 1)])
    return CompliantCreaseModel(
        source=source or {},
        node0=node0,
        panel0=panel0,
        old_node_ids=node_ids,
        old_crease_ids=crease_ids,
        old_crease_connect=old_crease_connect,
        old_crease_type=old_crease_type,
        crease_width=crease_width,
        crease_thick=crease_thick,
        new_node=node_arr,
        new_panel=final_new_panel,
        new_node2old_node=new_node2old_node[1:],
        new_panel2old_panel=final_new_panel2old_panel,
        bar_connect=bar_conn,
        bar_type=bar_type_arr,
        spr_ijkl=spr_ijkl[1:],
        new_crease2old_crease=new_crease2old_crease[1:],
        crease_ref=crease_ref,
        bar_length=bar_length[1:],
        bar_area=bar_area[1:],
        spr_k=spr_k[1:],
        spr_rest=rest_theta[1:],
        panel_inner_bar_start=panel_inner_bar_start,
        center_node_start=center_node_start,
        type1_bar_num=type1_bar_num,
        params=params,
        preset=preset,
        source_units=source_units,
        compile_units="m",
    )


def _unit_scale_to_m(units: str) -> float:
    if units == "m":
        return 1.0
    if units == "mm":
        return 1.0e-3
    raise ValueError(f"unsupported compliant-crease unit conversion: {units!r}")


def compile_compliant_design(
    design: Design,
    *,
    representation: CreaseRepresentation = "compliant",
    active_edge_ids: Sequence[str] | None = None,
    embedding: dict[str, Sequence[float]] | None = None,
    preset: CompliantCreasePreset = ZF_EXAMPLE01_PRESET,
) -> CompliantCreaseModel:
    """Compile one typed Design into a compliant strip model.

    The same typed document may still be compiled through the existing
    zero-width route; this function is the additive finite-width alternative.
    """

    if representation != "compliant":
        raise ValueError("compile_compliant_design only compiles representation='compliant'")
    scale = _unit_scale_to_m(design.units or "mm")
    vertex_index = {vertex.id: index + 1 for index, vertex in enumerate(design.vertices)}
    if embedding is None:
        node0 = np.asarray([[vertex.coord[0] * scale, vertex.coord[1] * scale, 0.0] for vertex in design.vertices])
    else:
        node0 = np.asarray([[float(v) * scale for v in embedding[vertex.id]] for vertex in design.vertices])
    panel0 = [[vertex_index[vertex_id] for vertex_id in face.vertices] for face in design.faces]
    old_connect, old_types = analyze_original_pattern(node0, panel0)

    key_to_edge_id: dict[tuple[int, int], str] = {}
    for edge in design.edges:
        a, b = vertex_index[edge.vertices[0]], vertex_index[edge.vertices[1]]
        key_to_edge_id[_edge_key(a, b)] = edge.id
    old_crease_ids = [key_to_edge_id.get(edge, f"old_crease_{idx}") for idx, edge in enumerate(old_connect, start=1)]

    if active_edge_ids is None:
        active = {edge.id for edge in design.edges if edge.is_manufacturing_crease or edge.is_simulation_hinge}
    else:
        active = set(active_edge_ids)
    compliant_old_indices = [
        idx
        for idx, edge_id in enumerate(old_crease_ids, start=1)
        if edge_id in active and old_types[idx - 1] > 1
    ]
    if not compliant_old_indices:
        raise ValueError("no internal active creases selected for compliant compilation")
    return compile_compliant_panels(
        node0=node0,
        panel0=panel0,
        compliant_old_crease_indices=compliant_old_indices,
        old_node_ids=[vertex.id for vertex in design.vertices],
        old_crease_ids=old_crease_ids,
        preset=preset,
        source={
            "design_id": design.design_id,
            "title": design.title,
            "representation": representation,
            "source_units": design.units,
            "unit_scale_to_m": scale,
        },
        source_units=design.units or "mm",
    )


def build_zf_example01_compliant_model() -> CompliantCreaseModel:
    a = 50.0e-3
    b = 50.0e-3
    z = 7.4668e-3
    node0 = np.asarray(
        [
            [0, 0, z],
            [-b, 0, 0],
            [0, -b, 0],
            [b, 0, 0],
            [0, b, 0],
            [-a, -a, -z],
            [a, -a, -z],
            [a, a, -z],
            [-a, a, -z],
        ],
        dtype=float,
    )
    panel0 = [[2, 1, 5, 9], [1, 4, 8, 5], [6, 3, 1, 2], [3, 7, 4, 1]]
    return compile_compliant_panels(
        node0=node0,
        panel0=panel0,
        compliant_old_crease_indices=[2, 3, 5, 10],
        old_node_ids=[f"zf_node_{idx}" for idx in range(1, 10)],
        old_crease_ids=[f"zf_old_crease_{idx}" for idx in range(1, 13)],
        preset=ZF_EXAMPLE01_PRESET,
        source={
            "source_file": "ZhuFilipov_OrigamiSimulator/01_Example_Mechanical_Loading/Example01_Bistable4Vertex.m",
            "source_commit": "83b4b56",
            "calibration": "Z&F Example01 Bistable4Vertex",
        },
        source_units="m",
    )


def bar_strain(points: np.ndarray, model: CompliantCreaseModel) -> np.ndarray:
    strain = np.zeros(len(model.bar_connect), dtype=float)
    for idx, (a, b) in enumerate(model.bar_connect):
        length0 = model.bar_length[idx]
        if length0 <= 1.0e-14:
            continue
        length = _norm(points[b - 1] - points[a - 1])
        strain[idx] = (length * length - length0 * length0) / (2.0 * length0 * length0)
    return strain


def energy_components(points: np.ndarray, model: CompliantCreaseModel) -> dict[str, float]:
    strain = bar_strain(points, model)
    theta = spr_theta(points, model.spr_ijkl)[1:]
    panel_e = model.params["panelE"]
    crease_e = model.params["creaseE"]
    bar_panel = 0.0
    bar_crease = 0.0
    spr_panel = 0.0
    spr_crease = 0.0
    for idx, typ in enumerate(model.bar_type):
        youngs = panel_e if typ in {1, 5} else crease_e
        val = 0.5 * model.bar_area[idx] * youngs * strain[idx] ** 2 * model.bar_length[idx]
        if typ in {1, 5}:
            bar_panel += val
        else:
            bar_crease += val
        if model.spr_ijkl[idx][0] != 0:
            sval = 0.5 * model.spr_k[idx] * (theta[idx] - model.spr_rest[idx]) ** 2
            if typ == 5:
                spr_panel += sval
            else:
                spr_crease += sval
    return {
        "bar_panel": float(bar_panel),
        "bar_crease": float(bar_crease),
        "spring_panel": float(spr_panel),
        "spring_crease": float(spr_crease),
        "total": float(bar_panel + bar_crease + spr_panel + spr_crease),
        "max_bar_strain": float(np.max(np.abs(strain))) if len(strain) else 0.0,
        "rms_bar_strain": float(np.sqrt(np.mean(strain * strain))) if len(strain) else 0.0,
    }


def internal_force(points: np.ndarray, model: CompliantCreaseModel) -> np.ndarray:
    flat_force = np.zeros(points.size, dtype=float)
    strain = bar_strain(points, model)
    theta = spr_theta(points, model.spr_ijkl)[1:]
    moment = model.spr_k * (theta - model.spr_rest)

    for idx, (a, b) in enumerate(model.bar_connect):
        length0 = model.bar_length[idx]
        if length0 <= 1.0e-14 or model.bar_area[idx] == 0.0:
            continue
        youngs = model.params["panelE"] if model.bar_type[idx] in {1, 5} else model.params["creaseE"]
        factor = youngs * strain[idx] * model.bar_area[idx] / length0
        local = factor * (points[a - 1] - points[b - 1])
        flat_force[3 * (a - 1) : 3 * (a - 1) + 3] += local
        flat_force[3 * (b - 1) : 3 * (b - 1) + 3] -= local

    for idx, (i, j, k, l) in enumerate(model.spr_ijkl):
        if i == 0 or model.spr_k[idx] == 0.0:
            continue
        nodei, nodej, nodek, nodel = points[i - 1], points[j - 1], points[k - 1], points[l - 1]
        rij = nodei - nodej
        rkj = nodek - nodej
        rkl = nodek - nodel
        m = np.cross(rij, rkj)
        n = np.cross(rkj, rkl)
        m2 = float(np.dot(m, m))
        n2 = float(np.dot(n, n))
        rkj2 = float(np.dot(rkj, rkj))
        if m2 <= 1.0e-24 or n2 <= 1.0e-24 or rkj2 <= 1.0e-24:
            continue
        rkj_norm = math.sqrt(rkj2)
        parti = (rkj_norm / m2) * m
        partl = -(rkj_norm / n2) * n
        partj = ((float(np.dot(rij, rkj)) / rkj2) - 1.0) * parti - (float(np.dot(rkl, rkj)) / rkj2) * partl
        partk = ((float(np.dot(rkl, rkj)) / rkj2) - 1.0) * partl - (float(np.dot(rij, rkj)) / rkj2) * parti
        for node, local in ((i, parti), (j, partj), (k, partk), (l, partl)):
            flat_force[3 * (node - 1) : 3 * (node - 1) + 3] += moment[idx] * local
    return flat_force


def support_fixed_values(model: CompliantCreaseModel, support_nodes: Sequence[int]) -> dict[int, float]:
    flat0 = model.new_node.reshape(-1)
    return {
        3 * (node - 1) + axis: float(flat0[3 * (node - 1) + axis])
        for node in support_nodes
        for axis in range(3)
    }


def solve_equilibrium(
    model: CompliantCreaseModel,
    start_points: np.ndarray,
    fixed_values: dict[int, float],
    *,
    maxiter: int = 600,
    gtol: float = 1.0e-8,
) -> tuple[np.ndarray, Any, float]:
    n = model.new_node.shape[0]
    fixed_dofs = set(fixed_values)
    template = start_points.reshape(-1).copy()
    for dof, value in fixed_values.items():
        template[dof] = value
    free_dofs = [idx for idx in range(3 * n) if idx not in fixed_dofs]
    x0 = template[free_dofs].copy()

    def unpack(vec: np.ndarray) -> np.ndarray:
        flat = template.copy()
        flat[free_dofs] = vec
        return flat.reshape((n, 3))

    def objective(vec: np.ndarray) -> float:
        return energy_components(unpack(vec), model)["total"]

    def gradient(vec: np.ndarray) -> np.ndarray:
        return internal_force(unpack(vec), model)[free_dofs]

    res = minimize(
        objective,
        x0,
        jac=gradient,
        method="L-BFGS-B",
        options={"maxiter": maxiter, "ftol": 1.0e-12, "gtol": gtol, "maxls": 80},
    )
    grad_norm = float(np.linalg.norm(gradient(np.asarray(res.x, dtype=float)), ord=np.inf))
    return unpack(np.asarray(res.x, dtype=float)), res, grad_norm


def load_node_mean_delta_z(points: np.ndarray, model: CompliantCreaseModel, load_nodes: Sequence[int]) -> float:
    return float(np.mean([points[node - 1, 2] - model.new_node[node - 1, 2] for node in load_nodes]))


def solve_displacement_path(
    model: CompliantCreaseModel,
    *,
    support_nodes: Sequence[int],
    load_nodes: Sequence[int],
    targets: Sequence[float],
    maxiter: int = 300,
    gtol: float = 1.0e-8,
) -> list[dict[str, Any]]:
    n = model.new_node.shape[0]
    fixed_dofs = {3 * (node - 1) + axis for node in support_nodes for axis in range(3)}
    controlled_dofs = {3 * (node - 1) + 2 for node in load_nodes}
    free_dofs = [idx for idx in range(3 * n) if idx not in fixed_dofs and idx not in controlled_dofs]
    base = model.new_node.reshape(-1)

    def unpack(vec: np.ndarray, target: float) -> np.ndarray:
        flat = base.copy()
        flat[free_dofs] = vec
        for node in load_nodes:
            flat[3 * (node - 1) + 2] = base[3 * (node - 1) + 2] + target
        return flat.reshape((n, 3))

    x = base[free_dofs].copy()
    rows: list[dict[str, Any]] = []
    for step, target in enumerate(targets):
        def objective(vec: np.ndarray) -> float:
            return energy_components(unpack(vec, float(target)), model)["total"]

        def gradient(vec: np.ndarray) -> np.ndarray:
            return internal_force(unpack(vec, float(target)), model)[free_dofs]

        res = minimize(
            objective,
            x,
            jac=gradient,
            method="L-BFGS-B",
            options={"maxiter": maxiter, "ftol": 1.0e-12, "gtol": gtol, "maxls": 40},
        )
        x = np.asarray(res.x, dtype=float)
        points = unpack(x, float(target))
        comp = energy_components(points, model)
        full_grad = internal_force(points, model)
        free_grad = full_grad[free_dofs]
        controlled_reactions = [float(full_grad[3 * (node - 1) + 2]) for node in load_nodes]
        rows.append(
            {
                "step": step,
                "target_delta_z": float(target),
                "mean_load_node_delta_z": load_node_mean_delta_z(points, model, load_nodes),
                "reaction_z_sum": float(sum(controlled_reactions)),
                "reaction_z_mean_per_load_node": float(np.mean(controlled_reactions)),
                "reaction_z_per_load_node": controlled_reactions,
                "energy": comp,
                "success": bool(res.success),
                "message": str(res.message),
                "iterations": int(res.nit),
                "gradient_inf_norm": float(np.linalg.norm(free_grad, ord=np.inf)),
            }
        )
    return rows


def classify_displacement_snap(rows: Sequence[dict[str, Any]]) -> dict[str, Any]:
    extrema: list[dict[str, Any]] = []
    for i in range(1, len(rows) - 1):
        prev_e = float(rows[i - 1]["energy"]["total"])
        cur_e = float(rows[i]["energy"]["total"])
        next_e = float(rows[i + 1]["energy"]["total"])
        if cur_e >= prev_e and cur_e >= next_e:
            kind = "local_max"
        elif cur_e <= prev_e and cur_e <= next_e:
            kind = "local_min"
        else:
            continue
        extrema.append(
            {
                "kind": kind,
                "step": int(rows[i]["step"]),
                "target_delta_z": float(rows[i]["target_delta_z"]),
                "energy": cur_e,
                "reaction_z_mean_per_load_node": float(rows[i]["reaction_z_mean_per_load_node"]),
                "max_bar_strain": float(rows[i]["energy"]["max_bar_strain"]),
            }
        )
    reaction_drops = [
        float(rows[i]["reaction_z_mean_per_load_node"]) - float(rows[i - 1]["reaction_z_mean_per_load_node"])
        for i in range(1, len(rows))
    ]
    return {
        "controlled_push_energy_extrema": extrema,
        "max_reaction_drop": float(min(reaction_drops)) if reaction_drops else 0.0,
        "has_snap_signature": bool(
            any(row["kind"] == "local_max" for row in extrema)
            and any(row["kind"] == "local_min" for row in extrema)
            and reaction_drops
            and min(reaction_drops) < 0.0
        ),
    }


def solve_release_retention(
    model: CompliantCreaseModel,
    *,
    support_nodes: Sequence[int],
    load_nodes: Sequence[int],
    push_targets: Sequence[float],
    push_maxiter: int = 600,
    release_maxiter: int = 3000,
) -> dict[str, Any]:
    fixed_support = support_fixed_values(model, support_nodes)
    flat0 = model.new_node.reshape(-1)
    points = model.new_node.copy()
    push_rows: list[dict[str, Any]] = []
    for step, target in enumerate(push_targets):
        fixed = dict(fixed_support)
        for node in load_nodes:
            fixed[3 * (node - 1) + 2] = float(flat0[3 * (node - 1) + 2] + target)
        points, res, grad_norm = solve_equilibrium(model, points, fixed, maxiter=push_maxiter, gtol=1.0e-8)
        comp = energy_components(points, model)
        reactions = [float(internal_force(points, model)[3 * (node - 1) + 2]) for node in load_nodes]
        push_rows.append(
            {
                "step": step,
                "target_delta_z": float(target),
                "mean_load_node_delta_z": load_node_mean_delta_z(points, model, load_nodes),
                "reaction_z_mean_per_load_node": float(np.mean(reactions)),
                "energy": comp,
                "success": bool(res.success),
                "message": str(res.message),
                "iterations": int(res.nit),
                "gradient_inf_norm": grad_norm,
            }
        )

    pushed_points = points.copy()
    release_points, release_res, release_grad = solve_equilibrium(
        model,
        pushed_points,
        fixed_support,
        maxiter=release_maxiter,
        gtol=1.0e-7,
    )
    pushed_comp = energy_components(pushed_points, model)
    release_comp = energy_components(release_points, model)
    snap = classify_displacement_snap(push_rows)
    barrier_peak = next((row for row in snap["controlled_push_energy_extrema"] if row["kind"] == "local_max"), None)
    popped_min = next((row for row in snap["controlled_push_energy_extrema"] if row["kind"] == "local_min"), None)
    reverse_barrier_from_release = None
    controlled_profile_barrier = None
    if barrier_peak is not None:
        reverse_barrier_from_release = float(barrier_peak["energy"] - release_comp["total"])
        if popped_min is not None:
            controlled_profile_barrier = float(barrier_peak["energy"] - popped_min["energy"])

    final_push = float(push_rows[-1]["target_delta_z"])
    release_mean = load_node_mean_delta_z(release_points, model, load_nodes)
    retained_fraction = float(release_mean / final_push) if abs(final_push) > 1.0e-12 else 0.0
    release_retained = bool(
        abs(retained_fraction) > 0.5
        and abs(release_mean) > 0.01
        and (release_mean * final_push) > 0.0
    )
    return {
        "schema": "compliant_crease_release_retention_v1",
        "protocol": {
            "push_targets_delta_z_m": [float(v) for v in push_targets],
            "final_push_delta_z_m": final_push,
            "supports_fixed_nodes": [int(v) for v in support_nodes],
            "load_nodes_released_after_push": [int(v) for v in load_nodes],
            "release_optimizer": "L-BFGS-B with analytic Zhu-Filipov bar/spring internal-force gradient",
        },
        "push_rows": push_rows,
        "pushed_state": {
            "mean_load_node_delta_z": load_node_mean_delta_z(pushed_points, model, load_nodes),
            "energy": pushed_comp,
        },
        "released_state": {
            "mean_load_node_delta_z": release_mean,
            "retained_fraction_of_final_push": retained_fraction,
            "energy": release_comp,
            "success": bool(release_res.success),
            "message": str(release_res.message),
            "iterations": int(release_res.nit),
            "gradient_inf_norm": release_grad,
        },
        "barrier_diagnostics": {
            "controlled_push_energy_extrema": snap["controlled_push_energy_extrema"],
            "reverse_barrier_from_released_state": reverse_barrier_from_release,
            "controlled_profile_barrier": controlled_profile_barrier,
            "max_reaction_drop": snap["max_reaction_drop"],
        },
        "classification": {
            "displacement_snap_signature": bool(snap["has_snap_signature"]),
            "release_retained": release_retained,
            "released_strain_gate_pass": bool(release_comp["max_bar_strain"] < 1.0e-2),
            "reverse_barrier_positive": bool(reverse_barrier_from_release is not None and reverse_barrier_from_release > 1.0e-6),
            "bistable_positive": bool(
                release_retained
                and release_comp["max_bar_strain"] < 1.0e-2
                and reverse_barrier_from_release is not None
                and reverse_barrier_from_release > 1.0e-6
            ),
        },
    }


def one_step_relaxation_timing(
    model: CompliantCreaseModel,
    *,
    support_nodes: Sequence[int] = (),
    repeats: int = 3,
    nudge_z: float = 0.0,
) -> dict[str, Any]:
    fixed_values = support_fixed_values(model, support_nodes) if support_nodes else {}
    n = model.new_node.shape[0]
    fixed_dofs = set(fixed_values)
    template = model.new_node.reshape(-1).copy()
    free_dofs = [idx for idx in range(3 * n) if idx not in fixed_dofs]
    if nudge_z:
        for node in range(model.node_count):
            dof = 3 * node + 2
            if dof not in fixed_dofs:
                template[dof] += float(nudge_z)
    x0 = template[free_dofs].copy()

    def unpack(vec: np.ndarray) -> np.ndarray:
        flat = template.copy()
        flat[free_dofs] = vec
        return flat.reshape((n, 3))

    def objective(vec: np.ndarray) -> float:
        return energy_components(unpack(vec), model)["total"]

    def gradient(vec: np.ndarray) -> np.ndarray:
        return internal_force(unpack(vec), model)[free_dofs]

    samples: list[float] = []
    iterations: list[int] = []
    for _ in range(repeats):
        start = time.perf_counter()
        res = minimize(
            objective,
            x0,
            jac=gradient,
            method="L-BFGS-B",
            options={"maxiter": 1, "ftol": 1.0e-12, "gtol": 1.0e-8, "maxls": 20},
        )
        samples.append(time.perf_counter() - start)
        iterations.append(int(res.nit))
    return {
        "repeats": int(repeats),
        "seconds": samples,
        "mean_seconds": float(np.mean(samples)),
        "max_seconds": float(np.max(samples)),
        "iterations_reported": iterations,
        "free_dofs": len(free_dofs),
        "nudge_z": float(nudge_z),
    }


def _bar_material(bar_type: int) -> str:
    return "panel" if bar_type in {1, 5} else "compliant_crease"


def serialize_compliant_model(model: CompliantCreaseModel) -> dict[str, Any]:
    bars: list[dict[str, Any]] = []
    for idx, ((a, b), typ) in enumerate(zip(model.bar_connect, model.bar_type, strict=True)):
        youngs = model.params["panelE"] if typ in {1, 5} else model.params["creaseE"]
        bars.append(
            {
                "i": int(a - 1),
                "j": int(b - 1),
                "length0": float(model.bar_length[idx]),
                "area": float(model.bar_area[idx]),
                "youngs_modulus": float(youngs),
                "axial_stiffness": float(youngs * model.bar_area[idx] / model.bar_length[idx])
                if model.bar_length[idx] > 0.0
                else 0.0,
                "bar_type": int(typ),
                "material": _bar_material(int(typ)),
                "source": {
                    "old_crease_index": int(model.new_crease2old_crease[idx]) if idx < len(model.new_crease2old_crease) else 0,
                    "old_crease_id": (
                        model.old_crease_ids[model.new_crease2old_crease[idx] - 1]
                        if idx < len(model.new_crease2old_crease)
                        and 0 < model.new_crease2old_crease[idx] <= len(model.old_crease_ids)
                        else None
                    ),
                },
            }
        )

    springs: list[dict[str, Any]] = []
    for idx, ijkl in enumerate(model.spr_ijkl):
        if ijkl[0] == 0:
            continue
        old_idx = int(model.new_crease2old_crease[idx]) if idx < len(model.new_crease2old_crease) else 0
        springs.append(
            {
                "bar_index": int(idx),
                "edge": [int(ijkl[1] - 1), int(ijkl[2] - 1)],
                "ijkl": [int(v - 1) for v in ijkl],
                "rest_angle": float(model.spr_rest[idx]),
                "stiffness": float(model.spr_k[idx]),
                "spring_type": "panel_bend" if model.bar_type[idx] == 5 else "compliant_crease_bend",
                "material": _bar_material(int(model.bar_type[idx])),
                "old_crease_index": old_idx,
                "old_crease_id": model.old_crease_ids[old_idx - 1] if 0 < old_idx <= len(model.old_crease_ids) else None,
            }
        )

    def refs_to_zero_based(refs: Sequence[int]) -> list[int | None]:
        return [int(ref - 1) if ref > 0 else None for ref in refs]

    old_creases = []
    for idx, connect in enumerate(model.old_crease_connect, start=1):
        old_creases.append(
            {
                "index": idx,
                "id": model.old_crease_ids[idx - 1],
                "old_nodes": [connect[0] - 1, connect[1] - 1],
                "old_node_ids": [model.old_node_ids[connect[0] - 1], model.old_node_ids[connect[1] - 1]],
                "type_count": int(model.old_crease_type[idx - 1]),
                "representation": "compliant" if model.crease_width[idx] > 0.0 else "zero_width_or_boundary",
                "width": float(model.crease_width[idx]),
                "thickness": float(model.crease_thick[idx]),
                "refs": refs_to_zero_based(model.crease_ref[idx]),
            }
        )

    return {
        "schema": "origami_design_compliant_crease_v1",
        "representation": "compliant",
        "units": {
            "length": model.compile_units,
            "youngs_modulus": "Pa",
            "energy": "J",
            "angle": "radians",
        },
        "source": model.source,
        "preset": model.preset.to_json(),
        "parameters": model.params,
        "node_count": model.node_count,
        "positions0": model.new_node.tolist(),
        "old_to_new_nodes": [
            {
                "new_node": int(index),
                "old_node": int(old_node - 1) if old_node > 0 else old_node,
                "old_node_id": model.old_node_ids[old_node - 1] if old_node > 0 else None,
            }
            for index, old_node in enumerate(model.new_node2old_node)
        ],
        "bars": bars,
        "springs": springs,
        "triangles": [[int(v - 1) for v in panel] for panel in model.new_panel],
        "old_pattern": {
            "source_units": model.source_units,
            "compile_units": model.compile_units,
            "node_count": int(model.node0.shape[0]),
            "panel_count": len(model.panel0),
            "old_creases": old_creases,
        },
        "counts": model.count_summary(),
        "rest_energy": energy_components(model.new_node, model),
    }
