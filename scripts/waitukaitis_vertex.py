#!/usr/bin/env python3
"""Waitukaitis-style rigid degree-4 vertex multistability check.

This script is intentionally independent of Origami Simulator.  It treats a
single degree-4 vertex as a spherical 4R linkage, samples its rigid folding
branches, and evaluates the fold-spring energy used by Waitukaitis et al.
2015, PRL 114, 055503.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.optimize import least_squares

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_FOLD = PROJECT_ROOT / "runs" / "20260608-1445_miura_baseline" / "pattern.fold"
DEFAULT_OUT_DIR = PROJECT_ROOT / "attachments" / "waitukaitis_vertex"
DEFAULT_VERTEX_ID = "v_r1_c3"
RAD_TO_DEG = 180.0 / math.pi
DEG_TO_RAD = math.pi / 180.0


@dataclass
class Branch:
    label: str
    coordinate: list[float]
    rho: list[np.ndarray]


@dataclass
class StableMinimum:
    branch: str
    index: int
    coordinate: float
    rho: np.ndarray
    energy: float


def rotation_matrix(axis: np.ndarray, angle: float) -> np.ndarray:
    axis = np.asarray(axis, dtype=float)
    norm = float(np.linalg.norm(axis))
    if norm <= 0.0:
        raise ValueError("zero rotation axis")
    x, y, z = axis / norm
    c = math.cos(angle)
    s = math.sin(angle)
    one_c = 1.0 - c
    return np.array(
        [
            [c + x * x * one_c, x * y * one_c - z * s, x * z * one_c + y * s],
            [y * x * one_c + z * s, c + y * y * one_c, y * z * one_c - x * s],
            [z * x * one_c - y * s, z * y * one_c + x * s, c + z * z * one_c],
        ],
        dtype=float,
    )


def signed_angle(a: np.ndarray, b: np.ndarray, axis: np.ndarray) -> float:
    axis = np.asarray(axis, dtype=float)
    axis = axis / np.linalg.norm(axis)
    return math.atan2(float(np.dot(axis, np.cross(a, b))), float(np.dot(a, b)))


def wrapped_diff(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return (np.asarray(a) - np.asarray(b) + math.pi) % (2.0 * math.pi) - math.pi


def config_distance(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.linalg.norm(wrapped_diff(a, b)))


def direct_config_distance(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.linalg.norm(np.asarray(a) - np.asarray(b)))


def crease_dirs(sector_angles: Iterable[float]) -> list[np.ndarray]:
    angles = [0.0]
    for alpha in list(sector_angles)[:3]:
        angles.append(angles[-1] + float(alpha))
    return [np.array([math.cos(theta), math.sin(theta), 0.0], dtype=float) for theta in angles]


def closure_transform(sector_angles: list[float], rho1: float, rho2: float, rho3: float) -> tuple[np.ndarray, np.ndarray]:
    """Return closure residual for creases 1..3 and the panel-3 transform.

    Panel 0 is fixed.  A fold angle rho_i rotates panel i from panel i-1
    around crease i.  Closure requires the image of crease 0 on panel 3 to
    align with the fixed crease 0.
    """

    dirs = crease_dirs(sector_angles)
    transform = np.eye(3)
    for crease_index, rho in ((1, rho1), (2, rho2), (3, rho3)):
        axis = transform @ dirs[crease_index]
        transform = rotation_matrix(axis, rho) @ transform
    residual = transform @ dirs[0] - dirs[0]
    return residual, transform


def solve_configs_for_coordinate(
    sector_angles: list[float],
    rho1: float,
    seeds: list[np.ndarray],
    *,
    residual_tol: float = 1.0e-7,
) -> list[np.ndarray]:
    configs: list[np.ndarray] = []
    dirs = crease_dirs(sector_angles)
    z_axis = np.array([0.0, 0.0, 1.0])

    for seed in seeds:
        result = least_squares(
            lambda x: closure_transform(sector_angles, rho1, float(x[0]), float(x[1]))[0],
            np.asarray(seed, dtype=float),
            bounds=([-math.pi, -math.pi], [math.pi, math.pi]),
            xtol=1.0e-11,
            ftol=1.0e-11,
            gtol=1.0e-11,
            max_nfev=220,
        )
        if float(np.linalg.norm(result.fun)) > residual_tol:
            continue
        rho2, rho3 = float(result.x[0]), float(result.x[1])
        _, transform = closure_transform(sector_angles, rho1, rho2, rho3)
        rho0 = signed_angle(transform @ z_axis, z_axis, dirs[0])
        rho = np.array([rho0, rho1, rho2, rho3], dtype=float)
        if not all(config_distance(rho, existing) > 1.0e-4 for existing in configs):
            continue
        configs.append(rho)

    configs.sort(key=lambda item: tuple(round(float(x), 10) for x in item))
    return configs


def sample_branches(
    sector_angles: list[float],
    *,
    samples: int = 321,
    min_branch_points: int = 8,
) -> list[Branch]:
    if len(sector_angles) != 4:
        raise ValueError("degree-4 vertex needs exactly four sector angles")
    if not math.isclose(sum(sector_angles), 2.0 * math.pi, rel_tol=0.0, abs_tol=1.0e-6):
        raise ValueError(f"sector angles must sum to 2π; got {sum(sector_angles)!r}")

    grid = np.linspace(-math.pi, math.pi, 7)
    base_seeds = [np.array([a, b], dtype=float) for a in grid for b in grid]
    coordinate_values = np.linspace(-math.pi + 1.0e-3, math.pi - 1.0e-3, samples)
    coordinate_values = [float(value) for value in coordinate_values if abs(float(value)) > 1.0e-8]

    branches: list[Branch] = []
    last_step = abs(coordinate_values[1] - coordinate_values[0]) if len(coordinate_values) > 1 else 0.05

    for coordinate in coordinate_values:
        continuation_seeds = [branch.rho[-1][2:4] for branch in branches if branch.rho]
        configs = solve_configs_for_coordinate(sector_angles, coordinate, base_seeds + continuation_seeds)
        if not configs:
            continue

        candidate_pairs: list[tuple[float, int, int]] = []
        for branch_index, branch in enumerate(branches):
            if not branch.rho:
                continue
            if abs(coordinate - branch.coordinate[-1]) > max(0.12, 3.5 * last_step):
                continue
            for config_index, config in enumerate(configs):
                candidate_pairs.append((config_distance(branch.rho[-1], config), branch_index, config_index))
        candidate_pairs.sort(key=lambda item: item[0])

        assigned_branches: set[int] = set()
        assigned_configs: set[int] = set()
        for distance, branch_index, config_index in candidate_pairs:
            if distance > 0.85:
                continue
            if branch_index in assigned_branches or config_index in assigned_configs:
                continue
            branches[branch_index].coordinate.append(coordinate)
            branches[branch_index].rho.append(configs[config_index])
            assigned_branches.add(branch_index)
            assigned_configs.add(config_index)

        for config_index, config in enumerate(configs):
            if config_index in assigned_configs:
                continue
            branches.append(Branch(label=f"B{len(branches)}", coordinate=[coordinate], rho=[config]))

    clean: list[Branch] = []
    for branch in branches:
        if len(branch.rho) < min_branch_points:
            continue
        branch.label = f"B{len(clean)}"
        clean.append(branch)
    return clean


def energy(rho: np.ndarray, rest_angles: np.ndarray, kappa: np.ndarray) -> float:
    return 0.5 * float(np.sum(kappa * (np.asarray(rho) - rest_angles) ** 2))


def find_stable_minima(
    branches: list[Branch],
    rest_angles: np.ndarray,
    kappa: np.ndarray,
    *,
    flat_norm_tol: float = 5.0e-2,
    duplicate_tol: float = 2.0e-1,
    jump_tol: float = 0.55,
    window: int = 3,
) -> list[StableMinimum]:
    minima: list[StableMinimum] = []
    for branch in branches:
        values = [energy(rho, rest_angles, kappa) for rho in branch.rho]
        if len(values) < 2 * window + 1:
            continue
        scale = max(max(values) - min(values), 1.0)
        tol = max(1.0e-9, scale * 1.0e-7)

        segments: list[tuple[int, int]] = []
        start = 0
        for idx in range(1, len(branch.rho)):
            if direct_config_distance(branch.rho[idx - 1], branch.rho[idx]) > jump_tol:
                if idx - start >= 2 * window + 1:
                    segments.append((start, idx))
                start = idx
        if len(branch.rho) - start >= 2 * window + 1:
            segments.append((start, len(branch.rho)))

        for start, stop in segments:
            for idx in range(start + window, stop - window):
                value = values[idx]
                neighborhood = values[idx - window : idx + window + 1]
                if value > min(neighborhood) + tol:
                    continue
                left = min(values[idx - window : idx])
                right = min(values[idx + 1 : idx + window + 1])
                if not (value < left - tol or value < right - tol):
                    continue
                if float(np.linalg.norm(branch.rho[idx])) < flat_norm_tol:
                    continue
                candidate = StableMinimum(branch.label, idx, branch.coordinate[idx], branch.rho[idx], value)
                duplicate = False
                for existing in minima:
                    if direct_config_distance(candidate.rho, existing.rho) < duplicate_tol:
                        duplicate = True
                        if candidate.energy < existing.energy:
                            existing.branch = candidate.branch
                            existing.index = candidate.index
                            existing.coordinate = candidate.coordinate
                            existing.rho = candidate.rho
                            existing.energy = candidate.energy
                        break
                if not duplicate:
                    minima.append(candidate)
    minima.sort(key=lambda item: item.energy)
    return minima


def branch_energy_rows(branches: list[Branch], rest_angles: np.ndarray, kappa: np.ndarray) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for branch in branches:
        for coordinate, rho in zip(branch.coordinate, branch.rho, strict=True):
            rows.append(
                {
                    "branch": branch.label,
                    "coordinate_rad": coordinate,
                    "coordinate_deg": coordinate * RAD_TO_DEG,
                    "rho_deg": [float(x * RAD_TO_DEG) for x in rho],
                    "energy": energy(rho, rest_angles, kappa),
                }
            )
    return rows


def read_miura_vertex(fold_path: Path, vertex_id: str) -> dict[str, Any]:
    data = json.loads(fold_path.read_text())
    vertex_ids = data.get("x_origami_design_vertex_ids")
    if not vertex_ids:
        raise ValueError(f"{fold_path} has no x_origami_design_vertex_ids")
    try:
        vertex_index = vertex_ids.index(vertex_id)
    except ValueError as exc:
        raise ValueError(f"vertex id {vertex_id!r} not found in {fold_path}") from exc

    coords = data["vertices_coords"]
    edge_ids = data.get("x_origami_design_edge_ids", [f"edge_{i}" for i in range(len(data["edges_vertices"]))])
    fold_angles = data.get("edges_foldAngle", [0.0] * len(data["edges_vertices"]))
    incident: list[dict[str, Any]] = []
    for edge_index, (a, b) in enumerate(data["edges_vertices"]):
        if vertex_index not in (a, b):
            continue
        assignment = data["edges_assignment"][edge_index]
        if assignment not in {"M", "V"}:
            continue
        other = b if a == vertex_index else a
        dx = float(coords[other][0] - coords[vertex_index][0])
        dy = float(coords[other][1] - coords[vertex_index][1])
        angle = math.atan2(dy, dx) % (2.0 * math.pi)
        incident.append(
            {
                "edge_index": edge_index,
                "edge_id": edge_ids[edge_index],
                "assignment": assignment,
                "fold_angle_deg": float(fold_angles[edge_index]),
                "neighbor_index": other,
                "neighbor_id": vertex_ids[other],
                "angle_rad": angle,
                "angle_deg": angle * RAD_TO_DEG,
                "length": math.hypot(dx, dy),
            }
        )
    if len(incident) != 4:
        raise ValueError(f"expected four incident M/V creases at {vertex_id}, got {len(incident)}")

    incident.sort(key=lambda item: item["angle_rad"])
    sector_angles: list[float] = []
    for current, nxt in zip(incident, incident[1:] + incident[:1], strict=True):
        sector_angles.append((float(nxt["angle_rad"]) - float(current["angle_rad"])) % (2.0 * math.pi))

    return {
        "fold_path": str(fold_path),
        "vertex_id": vertex_id,
        "vertex_index": vertex_index,
        "vertex_coord": coords[vertex_index],
        "crease_order": incident,
        "sector_angles_rad": sector_angles,
        "sector_angles_deg": [angle * RAD_TO_DEG for angle in sector_angles],
        "target_fold_angles_rad": np.array([item["fold_angle_deg"] * DEG_TO_RAD for item in incident], dtype=float),
    }


def choose_rest_from_branch(branches: list[Branch], target_fold_angles: np.ndarray, rest_scale: float) -> tuple[np.ndarray, dict[str, Any]]:
    target = np.asarray(target_fold_angles, dtype=float) * rest_scale
    best: tuple[float, Branch, int] | None = None
    for branch in branches:
        for idx, rho in enumerate(branch.rho):
            if float(np.linalg.norm(rho)) < 0.15:
                continue
            direct = float(np.linalg.norm(rho - target))
            flipped = float(np.linalg.norm(rho + target))
            score = min(direct, flipped)
            if best is None or score < best[0]:
                best = (score, branch, idx)
    if best is None:
        raise ValueError("could not choose a non-flat rest state")
    score, branch, idx = best
    rho = branch.rho[idx].copy()
    return rho, {
        "branch": branch.label,
        "index": idx,
        "coordinate_deg": branch.coordinate[idx] * RAD_TO_DEG,
        "rho_deg": [float(x * RAD_TO_DEG) for x in rho],
        "target_scaled_deg": [float(x * RAD_TO_DEG) for x in target],
        "target_fit_rms_deg": score * RAD_TO_DEG / 2.0,
        "note": "rest state is projected to the nearest sampled rigid branch; FOLD and model signs can differ by convention",
    }


def deterministic_kappa_sweep(
    branches: list[Branch],
    rest_angles: np.ndarray,
    *,
    max_cases: int = 260,
) -> list[tuple[np.ndarray, list[StableMinimum]]]:
    cases: list[np.ndarray] = [
        np.array([1.0, 1.0, 1.0, 1.0]),
        np.array([1.0, 2.0, 1.0, 2.0]),
        np.array([2.0, 1.0, 2.0, 1.0]),
        np.array([1.0, 0.5, 2.0, 1.5]),
        np.array([0.55, 1.8, 1.25, 0.8]),
        np.array([1.9, 0.7, 0.45, 1.35]),
    ]
    rng = np.random.default_rng(20260608)
    while len(cases) < max_cases:
        cases.append(np.exp(rng.uniform(math.log(0.25), math.log(4.0), size=4)))

    results: list[tuple[np.ndarray, list[StableMinimum]]] = []
    for kappa in cases:
        minima = find_stable_minima(branches, rest_angles, kappa)
        results.append((kappa, minima))
    return results


def find_positive_control(samples: int) -> tuple[list[float], np.ndarray, np.ndarray, list[Branch], list[StableMinimum], str]:
    sectors = [1.4, 1.6, 1.9, 2.0 * math.pi - 4.9]
    branches = sample_branches(sectors, samples=samples)
    candidates: list[tuple[str, np.ndarray]] = [
        ("Waitukaitis Fig.2a parameters in this implementation convention", np.array([-1.2, 1.8, 2.3, 0.5])),
        ("Waitukaitis Fig.2b parameters in this implementation convention", np.array([-0.1, -1.5, 2.2, 2.8])),
        ("Waitukaitis Fig.2c parameters in this implementation convention", np.array([-2.6, -2.9, 3.1, 2.4])),
    ]
    rng = np.random.default_rng(114055503)
    for idx in range(400):
        candidates.append((f"deterministic generic rest search #{idx}", rng.uniform(-2.65, 2.65, size=4)))

    kappa = np.ones(4)
    for label, rest in candidates:
        minima = find_stable_minima(branches, rest, kappa)
        if len(minima) >= 2:
            return sectors, rest, kappa, branches, minima, label
    raise RuntimeError("positive control failed to find a bistable generic vertex")


def run_case(
    label: str,
    branches: list[Branch],
    rest_angles: np.ndarray,
    kappa: np.ndarray,
    *,
    source: str,
) -> dict[str, Any]:
    minima = find_stable_minima(branches, rest_angles, kappa)
    return {
        "label": label,
        "source": source,
        "kappa": [float(x) for x in kappa],
        "rest_angles_deg": [float(x * RAD_TO_DEG) for x in rest_angles],
        "minima_count": len(minima),
        "verdict": "bistable_or_multistable" if len(minima) >= 2 else "monostable",
        "minima": [
            {
                "branch": item.branch,
                "coordinate_deg": item.coordinate * RAD_TO_DEG,
                "energy": item.energy,
                "rho_deg": [float(x * RAD_TO_DEG) for x in item.rho],
            }
            for item in minima
        ],
        "energy_rows": branch_energy_rows(branches, rest_angles, kappa),
    }


def draw_energy_plot(cases: list[dict[str, Any]], out_path: Path) -> Path:
    font = ImageFont.load_default()
    panel_w = 980
    panel_h = 260
    margin_l = 72
    margin_r = 24
    margin_t = 40
    margin_b = 42
    width = panel_w
    height = 34 + len(cases) * panel_h
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    draw.text((18, 12), "Waitukaitis degree-4 vertex energy along rigid branches", fill="#24292f", font=font)

    palette = ["#0969da", "#cf222e", "#1a7f37", "#8250df", "#bf8700", "#57606a"]
    for panel_index, case in enumerate(cases):
        top = 34 + panel_index * panel_h
        rows = case["energy_rows"]
        if not rows:
            continue
        xs = [float(row["coordinate_deg"]) for row in rows]
        ys = [float(row["energy"]) for row in rows]
        x_min, x_max = min(xs), max(xs)
        y_min, y_max = min(ys), max(ys)
        if math.isclose(y_min, y_max):
            y_max = y_min + 1.0
        plot_l = margin_l
        plot_t = top + margin_t
        plot_r = panel_w - margin_r
        plot_b = top + panel_h - margin_b

        draw.rectangle((plot_l, plot_t, plot_r, plot_b), outline="#8c959f", fill="#f6f8fa")
        draw.text((plot_l, top + 10), f"{case['label']}  |  {case['verdict']}  |  minima={case['minima_count']}", fill="#24292f", font=font)
        draw.text((plot_l, plot_b + 16), "fold coordinate rho1 (deg)", fill="#57606a", font=font)
        draw.text((12, plot_t + 6), "E", fill="#57606a", font=font)

        def map_x(value: float) -> float:
            return plot_l + (value - x_min) / max(x_max - x_min, 1.0e-12) * (plot_r - plot_l)

        def map_y(value: float) -> float:
            return plot_b - (value - y_min) / max(y_max - y_min, 1.0e-12) * (plot_b - plot_t)

        branches = sorted({row["branch"] for row in rows})
        for branch_index, branch in enumerate(branches):
            color = palette[branch_index % len(palette)]
            branch_rows = [row for row in rows if row["branch"] == branch]
            segments: list[list[dict[str, Any]]] = []
            current: list[dict[str, Any]] = []
            previous_rho: np.ndarray | None = None
            for row in branch_rows:
                rho = np.array(row["rho_deg"], dtype=float) * DEG_TO_RAD
                if previous_rho is not None and direct_config_distance(previous_rho, rho) > 0.55:
                    if len(current) >= 2:
                        segments.append(current)
                    current = []
                current.append(row)
                previous_rho = rho
            if len(current) >= 2:
                segments.append(current)
            label_drawn = False
            for segment in segments:
                points = [(map_x(float(row["coordinate_deg"])), map_y(float(row["energy"]))) for row in segment]
                draw.line(points, fill=color, width=2)
                if not label_drawn:
                    x0, y0 = points[min(len(points) - 1, max(0, len(points) // 2))]
                    draw.text((x0 + 4, y0 - 10), branch, fill=color, font=font)
                    label_drawn = True

        for item in case["minima"]:
            x = map_x(float(item["coordinate_deg"]))
            y = map_y(float(item["energy"]))
            draw.ellipse((x - 5, y - 5, x + 5, y + 5), fill="#fb8500", outline="#24292f")
            draw.text((x + 7, y - 8), f"{item['energy']:.3g}", fill="#24292f", font=font)

        for tick in (-180, -90, 0, 90, 180):
            if x_min <= tick <= x_max:
                x = map_x(float(tick))
                draw.line((x, plot_b, x, plot_b + 4), fill="#57606a")
                draw.text((x - 12, plot_b + 5), str(tick), fill="#57606a", font=font)
        for frac in (0.0, 0.5, 1.0):
            y_value = y_min + frac * (y_max - y_min)
            y = map_y(y_value)
            draw.line((plot_l - 4, y, plot_l, y), fill="#57606a")
            draw.text((plot_l - 66, y - 6), f"{y_value:.2g}", fill="#57606a", font=font)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    image.save(out_path)
    return out_path


def write_summary(out_dir: Path, payload: dict[str, Any]) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "summary.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    with (out_dir / "summary.csv").open("w", newline="") as f:
        fieldnames = ["label", "source", "kappa", "minima_count", "verdict", "minima_energies", "minima_coordinates_deg"]
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for case in payload["cases"]:
            writer.writerow(
                {
                    "label": case["label"],
                    "source": case["source"],
                    "kappa": json.dumps(case["kappa"]),
                    "minima_count": case["minima_count"],
                    "verdict": case["verdict"],
                    "minima_energies": json.dumps([row["energy"] for row in case["minima"]]),
                    "minima_coordinates_deg": json.dumps([row["coordinate_deg"] for row in case["minima"]]),
                }
            )


def strip_energy_rows(case: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in case.items() if key != "energy_rows"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fold", type=Path, default=DEFAULT_FOLD)
    parser.add_argument("--vertex-id", default=DEFAULT_VERTEX_ID)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--samples", type=int, default=321)
    parser.add_argument("--rest-scale", type=float, default=0.6)
    args = parser.parse_args(argv)

    miura = read_miura_vertex(args.fold, args.vertex_id)
    sector_angles = [float(x) for x in miura["sector_angles_rad"]]
    branches = sample_branches(sector_angles, samples=args.samples)
    rest_angles, rest_info = choose_rest_from_branch(branches, miura["target_fold_angles_rad"], args.rest_scale)

    kappa_results = deterministic_kappa_sweep(branches, rest_angles)
    symmetric_cases = [
        (kappa, minima)
        for kappa, minima in kappa_results[:3]
        if math.isclose(float(kappa[0]), float(kappa[2]), rel_tol=1.0e-9)
        and math.isclose(float(kappa[1]), float(kappa[3]), rel_tol=1.0e-9)
    ]
    asymmetric_bistable = next(((kappa, minima) for kappa, minima in kappa_results if len(minima) >= 2 and not np.allclose(kappa, kappa[[2, 3, 0, 1]])), None)
    asymmetric_first = next(((kappa, minima) for kappa, minima in kappa_results[3:] if not math.isclose(float(kappa[0]), float(kappa[2])) or not math.isclose(float(kappa[1]), float(kappa[3]))), None)

    cases: list[dict[str, Any]] = []
    for idx, (kappa, _) in enumerate(symmetric_cases[:2]):
        cases.append(run_case(f"miura_symmetric_kappa_{idx}", branches, rest_angles, kappa, source="Miura v_r1_c3"))
    if asymmetric_bistable is not None:
        cases.append(run_case("miura_asymmetric_kappa_bistable", branches, rest_angles, asymmetric_bistable[0], source="Miura v_r1_c3 deterministic sweep"))
    elif asymmetric_first is not None:
        cases.append(run_case("miura_asymmetric_kappa_no_bistable_found", branches, rest_angles, asymmetric_first[0], source="Miura v_r1_c3 deterministic sweep"))

    pos_sectors, pos_rest, pos_kappa, pos_branches, pos_minima, pos_label = find_positive_control(args.samples)
    positive_case = run_case("positive_control_generic_vertex", pos_branches, pos_rest, pos_kappa, source=pos_label)

    plot_cases = cases + [positive_case]
    plot_path = draw_energy_plot(plot_cases, args.out_dir / "energy_profiles.png")

    compact_cases = [strip_energy_rows(case) for case in plot_cases]
    payload = {
        "schema": "waitukaitis_vertex_analysis_v1",
        "paper": {
            "title": "Origami Multistability: From Single Vertices to Metasheets",
            "doi": "10.1103/PhysRevLett.114.055503",
            "energy": "E_V = 1/2 sum_i kappa_i (rho_i - rho_tilde_i)^2",
        },
        "fold": str(args.fold),
        "vertex_id": args.vertex_id,
        "miura_vertex": {
            **{key: value for key, value in miura.items() if key != "target_fold_angles_rad"},
            "target_fold_angles_deg": [float(x * RAD_TO_DEG) for x in miura["target_fold_angles_rad"]],
            "rest_info": rest_info,
            "branch_count": len(branches),
            "branch_lengths": {branch.label: len(branch.rho) for branch in branches},
        },
        "positive_control": {
            "sector_angles_deg": [float(x * RAD_TO_DEG) for x in pos_sectors],
            "source": pos_label,
            "minima_count": len(pos_minima),
        },
        "cases": compact_cases,
        "artifacts": {
            "summary_json": str(args.out_dir / "summary.json"),
            "summary_csv": str(args.out_dir / "summary.csv"),
            "energy_profiles_png": str(plot_path),
        },
        "cross_check": {
            "os_free_neighbor_monostable_result": "consistent if OS used symmetric/rest-angle assumptions and allowed the neighborhood to relax with the target vertex",
            "caveat": "this script is a single-vertex fold-spring model; it does not include sheet-neighbor frustration or facet bending PTD energy",
        },
    }
    write_summary(args.out_dir, payload)

    print(json.dumps({key: payload[key] for key in ["vertex_id", "miura_vertex", "positive_control", "cases", "artifacts", "cross_check"]}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
