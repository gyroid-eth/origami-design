#!/usr/bin/env python3
"""A<->B bistable barrier analyzer for playground_v1 bar-hinge models.

The hinge angle derivatives below are a direct NumPy translation of the
geometric core in MERLIN's FoldKe.m (Liu & Paulino, PRSA 2017).  The constitutive
law is this project's quadratic bar/hinge energy, so MERLIN's Jhe/Hp are used
only as geometry derivatives.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable, Protocol, Sequence

import numpy as np
from scipy.optimize import least_squares, minimize

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.bar_hinge_static import (  # noqa: E402
    Bar,
    BarHingeModel,
    Hinge,
    signed_dihedral,
    wrapped_angle_diff,
)
from scripts.geometry_contact import contact_penalty, count_self_intersections  # noqa: E402

DEG = math.pi / 180.0
EPS = 1.0e-12
MERLIN_SIGN_TO_PROJECT_SIGN = -1.0
CERTIFY_MAXITER = 5000
DEFAULT_MINMODE_ALPHAS = (0.075, 0.1, 0.125, 0.15)
WIDE_MINMODE_FALLBACK_ALPHAS = (0.2, 0.35, 0.5, 0.65, 0.8)
DEFAULT_ARCLENGTH_INITIAL_LOAD = 0.1
DEFAULT_ARCLENGTH_MAXICR = 60
AUTO_ARCLENGTH_MIN_EIG_THRESHOLD = 5.0e-2
AUTO_ARCLENGTH_COND_THRESHOLD = 1.0e4
RIGID_SHIFT_REL_FLOOR = 1.0e-8
RFO_NONTRACK_FREEZE_REL = 1.0e-8
RFO_NONTRACK_FREEZE_ABS = 1.0e-8
NEGATIVE_EIG_REL_TOL = 1.0e-8
NEGATIVE_EIG_ABS_TOL = 1.0e-5


@dataclass(frozen=True)
class ContactSettings:
    mode: str = "off"
    d0: float | None = None
    d0_scale: float = 0.05
    stiffness: float | None = None
    stiffness_scale: float = 100.0
    initial_states_dir: Path | None = None
    refine_midpoint_rounds: int = 1

    @property
    def enabled(self) -> bool:
        return self.mode == "penalty"


@dataclass(frozen=True)
class ReactionCoordinate:
    name: str
    nodes: tuple[int, ...]
    axis: int
    axis_name: str
    kind: str = "axis"
    direction: tuple[float, ...] | None = None
    origin: tuple[float, ...] | None = None


@dataclass(frozen=True)
class ConstrainedSolve:
    positions: np.ndarray
    success: bool
    message: str
    iterations: int
    energy: float
    max_free_grad: float


@dataclass(frozen=True)
class CertifiedState:
    label: str
    input_positions: np.ndarray
    positions: np.ndarray
    energy: float
    drift: float
    drift_warn: bool
    branch_id_in: str
    branch_id_out: str
    branch_ok: bool
    basin_ok: bool
    residual: float
    nearest_before: str
    nearest_after: str


@dataclass(frozen=True)
class SaddleResult:
    positions: np.ndarray
    energy: float
    index: int
    eigvals: np.ndarray
    max_grad: float
    label: str
    iterations: int
    history: list[dict[str, float]]


@dataclass(frozen=True)
class GaugeSpec:
    """Boundary/gauge constraints used by the static analyzer."""

    mode: str
    fixed_nodes: tuple[int, ...]
    fixed_components: tuple[tuple[int, int, float], ...]
    rigid_shift: bool
    note: str


@dataclass
class MgdcmController:
    """State for MERLIN's nlsmgd modified generalized displacement control."""

    sinal: float = 1.0
    dupp1: np.ndarray | None = None
    dupc1: np.ndarray | None = None
    numgsp: float | None = None


class DegenerateGeometryError(ValueError):
    """Raised when a hinge derivative hits zero-area local geometry."""

    def __init__(self, message: str, *, iteration: int | None = None, stage: str = "unknown") -> None:
        super().__init__(message)
        self.iteration = iteration
        self.stage = stage


class EnergyOracle(Protocol):
    def run(self) -> dict[str, Any]:
        """Return externally computed rows/barriers for bookkeeping tests."""


class ProgressReporter:
    """Atomic progress.json writer used by the web analyzer job runner."""

    def __init__(self, out_dir: Path | None) -> None:
        self.out_dir = out_dir

    def emit(self, phase: str, step: int, total: int, frac: float, message: str) -> None:
        if self.out_dir is None:
            return
        self.out_dir.mkdir(parents=True, exist_ok=True)
        total_clean = max(1, int(total))
        payload = {
            "phase": phase,
            "step": int(step),
            "total": total_clean,
            "frac": float(max(0.0, min(1.0, frac))),
            "message": str(message),
            "ts": int(time.time() * 1000),
        }
        tmp_path = self.out_dir / "progress.json.tmp"
        tmp_path.write_text(json.dumps(payload, separators=(",", ":")) + "\n")
        tmp_path.replace(self.out_dir / "progress.json")


ProgressCallback = Callable[[str, int, int, float, str], None]


def _emit_progress(
    progress: ProgressCallback | None,
    phase: str,
    step: int,
    total: int,
    frac: float,
    message: str,
) -> None:
    if progress is not None:
        progress(phase, step, total, frac, message)


def _scalar(value: Any) -> float:
    return float(np.asarray(value).reshape(()))


def _as_positions(raw: Any, *, model: BarHingeModel) -> np.ndarray:
    arr = np.asarray(raw, dtype=float)
    if arr.ndim == 1:
        if arr.size != model.node_count * 3 and arr.size != model.original_node_count * 3:
            raise ValueError(f"flat positions length {arr.size} does not match model")
        arr = arr.reshape((-1, 3))
    if arr.shape == model.positions0.shape:
        return arr.copy()
    if arr.shape == model.original_positions.shape:
        out = np.zeros_like(model.positions0)
        counts = np.zeros(model.node_count, dtype=float)
        for original, canonical in enumerate(model.original_to_canonical):
            out[int(canonical)] += arr[int(original)]
            counts[int(canonical)] += 1.0
        counts[counts == 0.0] = 1.0
        return out / counts[:, None]
    raise ValueError(f"positions shape {arr.shape} does not match canonical or original model")


def load_state(path: Path | None, *, model: BarHingeModel) -> np.ndarray:
    if path is None:
        return model.positions0.copy()
    payload = json.loads(path.read_text())
    if isinstance(payload, dict):
        _assert_matching_rest_schedule(payload, model=model, label=str(path))
        for key in ("positions", "canonical_positions", "points"):
            if key in payload:
                return _as_positions(payload[key], model=model)
    return _as_positions(payload, model=model)


def load_state_candidates(path: Path, *, model: BarHingeModel) -> list[tuple[str, np.ndarray]]:
    """Load named states from JSONL, a state_*.json directory, or one JSON file.

    JSONL is the preferred interchange because dynamic exploration records keep
    the positions together with the drive coordinate, energy, branch id, and
    self-intersection diagnostics.  The returned sequence preserves file order;
    callers decide whether it is an unordered saddle-seed set or an ordered path.
    """

    source = Path(path)
    payloads: list[tuple[str, Any]] = []
    if source.is_dir():
        files = sorted(source.glob("state_*.json"))
        if not files:
            raise ValueError(f"state directory has no state_*.json files: {source}")
        payloads = [(file.name, json.loads(file.read_text())) for file in files]
    elif source.suffix.lower() == ".jsonl":
        for line_number, raw_line in enumerate(source.read_text().splitlines(), start=1):
            line = raw_line.strip()
            if not line:
                continue
            payloads.append((f"{source.name}:line_{line_number}", json.loads(line)))
        if not payloads:
            raise ValueError(f"JSONL state source is empty: {source}")
    else:
        payload = json.loads(source.read_text())
        if isinstance(payload, dict) and isinstance(payload.get("states"), list):
            payloads = [(f"{source.name}:state_{index}", row) for index, row in enumerate(payload["states"])]
        else:
            payloads = [(source.name, payload)]

    candidates: list[tuple[str, np.ndarray]] = []
    for fallback_label, payload in payloads:
        label = fallback_label
        raw_positions: Any = payload
        if isinstance(payload, dict):
            _assert_matching_rest_schedule(payload, model=model, label=f"{source}:{fallback_label}")
            for key in ("positions", "canonical_positions", "points"):
                if key in payload:
                    raw_positions = payload[key]
                    break
            else:
                raise ValueError(f"state record has no positions field: {source}:{fallback_label}")
            stage = payload.get("stage")
            dz = payload.get("dz_mm")
            if stage is not None:
                label = f"{fallback_label}:{stage}"
            if dz is not None:
                label = f"{label}:dz={float(dz):g}"
        positions = _as_positions(raw_positions, model=model)
        if not np.all(np.isfinite(positions)):
            raise ValueError(f"state record contains non-finite positions: {source}:{fallback_label}")
        candidates.append((label, positions))
    return candidates


def rest_angle_scale_from_payload(payload: dict[str, Any]) -> float:
    keys = ("rest_angle_scale", "restAngleScale", "fold_progress", "foldProgress")
    containers = [
        payload,
        payload.get("params"),
        payload.get("current_state"),
        payload.get("current_state", {}).get("params") if isinstance(payload.get("current_state"), dict) else None,
        payload.get("state"),
        payload.get("state", {}).get("params") if isinstance(payload.get("state"), dict) else None,
    ]
    for container in containers:
        if not isinstance(container, dict):
            continue
        for key in keys:
            if key not in container or container[key] is None:
                continue
            scale = float(container[key])
            if not math.isfinite(scale):
                raise ValueError(f"{key} must be finite")
            return scale
    return 1.0


def _canonical_edge_key(edge: Any) -> str | None:
    if not isinstance(edge, Sequence) or isinstance(edge, (str, bytes)) or len(edge) < 2:
        return None
    a = int(edge[0])
    b = int(edge[1])
    return f"{min(a, b)},{max(a, b)}"


def _current_state_rest_angle_overrides(payload: dict[str, Any]) -> dict[str, float]:
    state = payload.get("current_state") or payload.get("currentState") or {}
    if not isinstance(state, dict):
        return {}
    out: dict[str, float] = {}
    for row in state.get("hinges", []) or []:
        if not isinstance(row, dict):
            continue
        key = row.get("canonical_edge") or row.get("canonicalEdge")
        if key is None and "edge" in row:
            key = _canonical_edge_key(row.get("edge"))
        if key is None:
            continue
        raw = (
            row.get("rest_angle")
            if row.get("rest_angle") is not None
            else row.get("restAngle")
        )
        if raw is not None:
            value = float(raw)
        else:
            deg = (
                row.get("rest_angle_deg")
                if row.get("rest_angle_deg") is not None
                else row.get("restDeg")
            )
            if deg is None:
                continue
            value = float(deg) * DEG
        if not math.isfinite(value):
            raise ValueError(f"current_state hinge rest angle for {key} must be finite")
        out[str(key)] = value
    return out


def _rest_schedule_signature(
    payload: dict[str, Any],
    source_hinges: Sequence[dict[str, Any]],
) -> list[tuple[str, float]] | None:
    overrides = _current_state_rest_angle_overrides(payload)
    if not overrides:
        return None
    signature: list[tuple[str, float]] = []
    for hinge in source_hinges:
        key = _canonical_edge_key(hinge.get("edge"))
        if key is not None and key in overrides:
            signature.append((key, float(overrides[key])))
    return signature


def _assert_matching_rest_schedule(state_payload: dict[str, Any], *, model: BarHingeModel, label: str) -> None:
    expected = model.metadata.get("rest_schedule_signature")
    source_hinges = model.metadata.get("source_hinges", [])
    if not expected or not source_hinges:
        return
    actual = _rest_schedule_signature(state_payload, source_hinges)
    if actual is None:
        return
    if len(actual) != len(expected):
        raise ValueError(f"{label} rest schedule length {len(actual)} does not match model schedule {len(expected)}")
    for (edge_a, value_a), (edge_b, value_b) in zip(actual, expected, strict=True):
        if edge_a != edge_b or not math.isclose(float(value_a), float(value_b), rel_tol=0.0, abs_tol=1.0e-10):
            raise ValueError(
                f"{label} rest schedule mismatch at {edge_a}/{edge_b}: "
                f"{float(value_a):.12g} != {float(value_b):.12g}"
            )

def _classify_sheet_hinges(source: dict[str, Any]) -> list[str]:
    positions = np.asarray(source["positions0"], dtype=float)
    max_dy = 0.0
    for hinge in source.get("hinges", []):
        if hinge.get("kind") == "facet_bend":
            continue
        edge = hinge.get("edge", [])
        max_dy = max(max_dy, abs(float(positions[int(edge[0]), 1] - positions[int(edge[1]), 1])))
    threshold = max(1.0e-6, max_dy * 0.5)
    families: list[str] = []
    for hinge in source.get("hinges", []):
        if hinge.get("kind") == "facet_bend":
            families.append("facet")
            continue
        edge = hinge.get("edge", [])
        dy = abs(float(positions[int(edge[0]), 1] - positions[int(edge[1]), 1]))
        families.append("axial" if dy < threshold else "zigzag")
    return families


def _miura_zigzag_rest_mag_rad(rho_axial_deg: float, alpha_deg: float) -> float:
    rho = abs(float(rho_axial_deg)) * DEG
    alpha = float(alpha_deg) * DEG
    return 2.0 * math.atan(math.tan(rho / 2.0) / math.cos(alpha))


def _generated_sheet_runtime_rest_angles(
    payload: dict[str, Any],
    source: dict[str, Any],
    rest_angle_scale: float,
) -> list[float] | None:
    if (payload.get("model_source") or payload.get("modelSource")) != "sheet":
        return None
    hints = payload.get("interaction_hints") or {}
    if not isinstance(hints, dict):
        return None
    params = hints.get("generated_sheet_params") or {}
    if not isinstance(params, dict):
        return None
    node_count = int(source.get("node_count") or len(source.get("positions0", [])))
    # Browser worker uses the analytic parametric target below 36 canonical nodes.
    # Larger sheets use a generated fixed-point target; future exports should carry
    # current_state.hinges[].rest_angle_deg for those instead of relying on this fallback.
    if node_count >= 36:
        return None
    progress = float(
        params.get("foldProgress")
        if params.get("foldProgress") is not None
        else params.get("fold_progress", rest_angle_scale)
    )
    alpha_deg = float(params.get("angleDeg") or params.get("angle_deg") or 60.0)
    rho_axial_deg = float(
        params.get("restAngleDeg")
        if params.get("restAngleDeg") is not None
        else params.get("rest_angle_deg", 178.0 * progress)
    )
    zigzag_mag = _miura_zigzag_rest_mag_rad(rho_axial_deg, alpha_deg)
    families = _classify_sheet_hinges(source)
    rests: list[float] = []
    for hinge, family in zip(source.get("hinges", []), families, strict=False):
        base = float(hinge.get("rest_angle", 0.0))
        if family == "zigzag":
            sign = 1.0 if base >= 0.0 else -1.0
            rests.append(-sign * zigzag_mag)
        elif family == "axial":
            rests.append(base * progress)
        else:
            rests.append(0.0)
    return rests


def load_playground_model(path: Path) -> tuple[dict[str, Any], BarHingeModel, str]:
    payload = json.loads(path.read_text())
    if payload.get("schema") != "origami_design_playground_v1" or "model" not in payload:
        raise ValueError("expected origami_design_playground_v1 JSON with a canonical model section")
    source = payload["model"]
    rest_angle_scale = rest_angle_scale_from_payload(payload)
    rest_overrides = _current_state_rest_angle_overrides(payload)
    rest_schedule = _rest_schedule_signature(payload, source.get("hinges", []))
    generated_sheet_rests = _generated_sheet_runtime_rest_angles(payload, source, rest_angle_scale)
    hash_source = (
        source
        if rest_angle_scale == 1.0 and not rest_overrides and generated_sheet_rests is None
        else {
            **source,
            "__analyze_ab_rest_angle_scale": float(rest_angle_scale),
            "__analyze_ab_current_state_rest_overrides": rest_overrides,
            "__analyze_ab_generated_sheet_rests": generated_sheet_rests,
        }
    )
    model_hash = hashlib.sha256(json.dumps(hash_source, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    model = BarHingeModel(
        positions0=np.asarray(source["positions0"], dtype=float),
        original_positions=np.asarray(source["original_positions"], dtype=float),
        original_to_canonical=source["original_to_canonical"],
        bars=[Bar(**bar) for bar in source["bars"]],
        hinges=[
            Hinge(
                edge=tuple(hinge["edge"]),
                face_a=tuple(hinge["face_a"]),
                face_b=tuple(hinge["face_b"]),
                rest_angle=(
                    rest_overrides.get(_canonical_edge_key(hinge["edge"]) or "")
                    if _canonical_edge_key(hinge["edge"]) in rest_overrides
                    else (
                        float(generated_sheet_rests[index])
                        if generated_sheet_rests is not None and index < len(generated_sheet_rests)
                        else float(hinge["rest_angle"]) * rest_angle_scale
                    )
                ),
                stiffness=float(hinge["stiffness"]),
                kind=str(hinge["kind"]),
                assignment=str(hinge["assignment"]),
                source=str(hinge["source"]),
            )
            for index, hinge in enumerate(source["hinges"])
        ],
        triangles=source["triangles"],
        weld_pairs=source.get("weld_pairs", []),
        preweld_gaps=source.get("preweld_gaps", []),
        metadata={
            **source.get("metadata", {}),
            "rest_angle_scale": float(rest_angle_scale),
            "rest_schedule_signature": rest_schedule,
            "source_hinges": source.get("hinges", []),
            "rest_angle_source": (
                "current_state_hinges"
                if rest_overrides
                else "generated_sheet_params"
                if generated_sheet_rests is not None
                else "scaled_model_rest"
            ),
        },
    )
    return payload, model, model_hash


def with_axial_stiffness(model: BarHingeModel, axial: float) -> BarHingeModel:
    bars = [replace(bar, stiffness=float(axial) / max(float(bar.length0), EPS)) for bar in model.bars]
    return BarHingeModel(
        positions0=model.positions0.copy(),
        original_positions=model.original_positions.copy(),
        original_to_canonical=model.original_to_canonical.copy(),
        bars=bars,
        hinges=model.hinges,
        triangles=model.triangles,
        weld_pairs=model.weld_pairs,
        preweld_gaps=model.preweld_gaps,
        metadata={**model.metadata, "axial_stiffness": float(axial)},
    )


def _anchor_axes(anchor: dict[str, Any]) -> list[int]:
    raw = anchor.get("axes", [1, 1, 1])
    if not isinstance(raw, Sequence) or isinstance(raw, (str, bytes)) or len(raw) == 0:
        return [1, 1, 1]
    axes: list[int] = []
    for index in range(3):
        value = raw[index] if index < len(raw) else 0
        axes.append(1 if float(value) else 0)
    return axes


def default_anchor_nodes(payload: dict[str, Any], model: BarHingeModel) -> list[int]:
    nodes: list[int] = []
    for anchor in payload.get("anchors", []):
        if not isinstance(anchor, dict):
            continue
        clean_axes = _anchor_axes(anchor)
        if any(clean_axes) and clean_axes != [1, 1, 1]:
            raise ValueError(
                "partial anchor axes are not supported by analyze_ab yet; "
                f"node={anchor.get('node', anchor.get('nodes'))!r} axes={clean_axes!r}"
            )
        if not any(clean_axes):
            continue
        anchor_nodes: list[Any]
        if "nodes" in anchor and isinstance(anchor.get("nodes"), Sequence) and not isinstance(anchor.get("nodes"), (str, bytes)):
            anchor_nodes = list(anchor.get("nodes", []))
        elif "node" in anchor:
            anchor_nodes = [anchor.get("node")]
        else:
            anchor_nodes = []
        for node in anchor_nodes:
            index = int(node)
            if 0 <= index < model.node_count:
                nodes.append(index)
    return sorted(set(nodes))


def _select_corner_nodes(model: BarHingeModel, reference: np.ndarray, *, count: int = 4) -> tuple[int, ...]:
    points = np.asarray(reference, dtype=float)
    if model.node_count <= 0:
        return ()
    if model.node_count <= count:
        return tuple(range(model.node_count))
    xy = points[:, :2]
    mins = np.min(xy, axis=0)
    maxs = np.max(xy, axis=0)
    targets = np.array(
        [
            [mins[0], mins[1]],
            [mins[0], maxs[1]],
            [maxs[0], mins[1]],
            [maxs[0], maxs[1]],
        ],
        dtype=float,
    )
    selected: list[int] = []
    for target in targets:
        order = np.argsort(np.linalg.norm(xy - target, axis=1))
        for index in order:
            clean = int(index)
            if clean not in selected:
                selected.append(clean)
                break
        if len(selected) >= count:
            break
    if len(selected) < count:
        for index in np.argsort(np.linalg.norm(xy - xy.mean(axis=0), axis=1))[::-1]:
            clean = int(index)
            if clean not in selected:
                selected.append(clean)
            if len(selected) >= count:
                break
    return tuple(sorted(selected[:count]))


def _select_321_nodes(model: BarHingeModel, reference: np.ndarray) -> tuple[int, int, int]:
    points = np.asarray(reference, dtype=float)
    if model.node_count < 3:
        raise ValueError("3-2-1 gauge requires at least three nodes")
    best_pair = (0, 1)
    best_dist = -1.0
    for i in range(model.node_count):
        delta = points[i + 1 :] - points[i]
        if delta.size == 0:
            continue
        norms = np.linalg.norm(delta, axis=1)
        local = int(np.argmax(norms))
        if float(norms[local]) > best_dist:
            best_dist = float(norms[local])
            best_pair = (i, i + 1 + local)
    a, b = best_pair
    axis = points[b] - points[a]
    axis_norm = float(np.linalg.norm(axis))
    if axis_norm <= EPS:
        raise ValueError("3-2-1 gauge could not find separated nodes")
    best_third = -1
    best_area = -1.0
    for i in range(model.node_count):
        if i in best_pair:
            continue
        area = float(np.linalg.norm(np.cross(axis, points[i] - points[a])) / axis_norm)
        if area > best_area:
            best_area = area
            best_third = i
    if best_third < 0 or best_area <= EPS:
        raise ValueError("3-2-1 gauge requires non-collinear nodes")
    return int(a), int(b), int(best_third)


def _gauge_321_components(model: BarHingeModel, reference: np.ndarray) -> tuple[tuple[int, int, float], ...]:
    alpha, beta, gamma = _select_321_nodes(model, reference)
    points = np.asarray(reference, dtype=float)
    components: list[tuple[int, int, float]] = []
    for axis in (0, 1, 2):
        components.append((alpha, axis, float(points[alpha, axis])))
    for axis in (1, 2):
        components.append((beta, axis, float(points[beta, axis])))
    components.append((gamma, 2, float(points[gamma, 2])))
    return tuple(components)


def _apply_rigid_params(points: np.ndarray, params: np.ndarray) -> np.ndarray:
    omega = np.asarray(params[:3], dtype=float)
    translation = np.asarray(params[3:6], dtype=float)
    angle = float(np.linalg.norm(omega))
    if angle <= 1.0e-14:
        rotation = np.eye(3, dtype=float)
    else:
        rotation = _rotation_matrix(omega / angle, angle)
    return np.asarray(points, dtype=float) @ rotation.T + translation


def _rigid_align_to_components(
    points: np.ndarray,
    components: Sequence[tuple[int, int, float]],
) -> np.ndarray:
    if not components:
        return np.asarray(points, dtype=float).copy()
    source = np.asarray(points, dtype=float)
    alpha_node = int(components[0][0])
    target_alpha = source[alpha_node].copy()
    for node, axis, value in components:
        if int(node) == alpha_node:
            target_alpha[int(axis)] = float(value)
    initial = np.zeros(6, dtype=float)
    initial[3:6] = target_alpha - source[alpha_node]

    def residual(params: np.ndarray) -> np.ndarray:
        transformed = _apply_rigid_params(source, params)
        return np.asarray(
            [transformed[int(node), int(axis)] - float(value) for node, axis, value in components],
            dtype=float,
        )

    result = least_squares(
        residual,
        initial,
        max_nfev=60,
        xtol=1.0e-12,
        ftol=1.0e-12,
        gtol=1.0e-12,
    )
    return _apply_rigid_params(source, np.asarray(result.x, dtype=float))


def make_gauge_spec(
    payload: dict[str, Any],
    model: BarHingeModel,
    *,
    reference: np.ndarray,
    mode: str = "auto",
) -> GaugeSpec:
    requested = str(mode)
    anchor_nodes = tuple(default_anchor_nodes(payload, model))
    if requested == "auto":
        if anchor_nodes:
            return GaugeSpec(
                mode="payload_anchors",
                fixed_nodes=anchor_nodes,
                fixed_components=(),
                rigid_shift=False,
                note="payload anchors provide the physical boundary conditions",
            )
        return GaugeSpec(
            mode="rigid_projection_shift",
            fixed_nodes=(),
            fixed_components=(),
            rigid_shift=True,
            note="anchor-free model: rigid-body modes are shifted in Hessian space, not physically pinned",
        )
    if requested == "projection":
        return GaugeSpec(
            mode="rigid_projection_shift",
            fixed_nodes=(),
            fixed_components=(),
            rigid_shift=True,
            note="explicit rigid-body Hessian shift with no physical pins",
        )
    if requested == "anchors":
        return GaugeSpec(
            mode="payload_anchors",
            fixed_nodes=anchor_nodes,
            fixed_components=(),
            rigid_shift=False,
            note="explicit payload anchors; empty if the model has none",
        )
    if requested == "pin_321":
        components = _gauge_321_components(model, reference)
        return GaugeSpec(
            mode="pin_321",
            fixed_nodes=(),
            fixed_components=components,
            rigid_shift=False,
            note="validation gauge: one node XYZ, one node YZ, one non-collinear node Z",
        )
    if requested == "pin_4corner":
        corners = _select_corner_nodes(model, reference, count=4)
        return GaugeSpec(
            mode="pin_4corner",
            fixed_nodes=corners,
            fixed_components=(),
            rigid_shift=False,
            note="validation over-constraint: four corner nodes fully pinned",
        )
    raise ValueError(f"unsupported gauge mode: {mode}")


def _node_index(payload: dict[str, Any]) -> dict[str, int]:
    index: dict[str, int] = {}
    for row in payload.get("nodes", []):
        if "id" in row and "canonical_index" in row:
            index[str(row["id"])] = int(row["canonical_index"])
    return index


def _top_ring_z_reaction(payload: dict[str, Any], model: BarHingeModel, *, name: str = "top_ring_z") -> ReactionCoordinate:
    top_from_ids = sorted({int(row["canonical_index"]) for row in payload.get("nodes", []) if str(row.get("id", "")).startswith("v_t_")})
    if top_from_ids:
        return ReactionCoordinate(name=name, nodes=tuple(top_from_ids), axis=2, axis_name="z")
    anchors = set(default_anchor_nodes(payload, model))
    nodes = tuple(index for index in range(model.node_count) if index not in anchors)
    if not nodes:
        raise ValueError("could not resolve top_ring_z reaction nodes")
    return ReactionCoordinate(name=name, nodes=nodes, axis=2, axis_name="z")


def resolve_reaction(payload: dict[str, Any], model: BarHingeModel, raw: str | None) -> ReactionCoordinate:
    name = "auto" if raw is None else str(raw)
    axis_names = {"x": 0, "y": 1, "z": 2}
    ids = _node_index(payload)
    if name in {"auto", "chord"}:
        if name == "auto" and isinstance(payload.get("interaction_hints"), dict):
            hints = payload.get("interaction_hints", {})
            if hints.get("reference_push_path"):
                return _top_ring_z_reaction(payload, model)
        return ReactionCoordinate(
            name="chord",
            nodes=tuple(range(model.node_count)),
            axis=-1,
            axis_name="chord",
            kind="chord",
        )
    if name.startswith("node:"):
        _, node_raw, axis_raw = name.split(":", 2)
        node = ids.get(node_raw, int(node_raw) if node_raw.isdigit() else -1)
        if node < 0:
            raise ValueError(f"unknown node id for reaction coordinate: {node_raw}")
        axis = axis_names[axis_raw]
        return ReactionCoordinate(name=name, nodes=(int(node),), axis=axis, axis_name=axis_raw)
    if name.startswith("nodes:"):
        _, node_raw, axis_raw = name.split(":", 2)
        nodes = []
        for part in node_raw.split(","):
            part = part.strip()
            nodes.append(ids.get(part, int(part) if part.isdigit() else -1))
        if any(node < 0 for node in nodes):
            raise ValueError(f"unknown node in reaction coordinate: {node_raw}")
        axis = axis_names[axis_raw]
        return ReactionCoordinate(name=name, nodes=tuple(sorted(set(nodes))), axis=axis, axis_name=axis_raw)
    if name == "top_ring_z":
        return _top_ring_z_reaction(payload, model)
    raise ValueError(f"unsupported reaction coordinate: {name}")


def _bind_reaction_coordinate(reaction: ReactionCoordinate, state_a: np.ndarray, state_b: np.ndarray) -> ReactionCoordinate:
    if reaction.kind != "chord":
        return reaction
    origin = np.asarray(state_a, dtype=float).reshape(-1)
    delta = np.asarray(state_b, dtype=float).reshape(-1) - origin
    norm = float(np.linalg.norm(delta))
    if norm <= EPS:
        raise ValueError("chord reaction requires distinct A/B states")
    return replace(
        reaction,
        direction=tuple((delta / norm).tolist()),
        origin=tuple(origin.tolist()),
    )


def reaction_value(positions: np.ndarray, reaction: ReactionCoordinate) -> float:
    if reaction.kind == "chord":
        if reaction.direction is None or reaction.origin is None:
            raise ValueError("chord reaction must be bound to A/B before evaluation")
        flat = np.asarray(positions, dtype=float).reshape(-1)
        direction = np.asarray(reaction.direction, dtype=float)
        origin = np.asarray(reaction.origin, dtype=float)
        return float(np.dot(flat - origin, direction))
    return float(np.mean(positions[list(reaction.nodes), reaction.axis]))


def _optional_reaction_value(positions: np.ndarray, reaction: ReactionCoordinate) -> float | None:
    try:
        return reaction_value(positions, reaction)
    except ValueError:
        if reaction.kind == "chord" and (reaction.direction is None or reaction.origin is None):
            return None
        raise


def branch_id(model: BarHingeModel, positions: np.ndarray, *, tol_deg: float = 5.0) -> str:
    tol = float(tol_deg) * DEG
    chars = []
    for hinge in model.hinges:
        theta = signed_dihedral(positions, hinge.face_a, hinge.face_b, hinge.edge)
        if abs(theta) < tol:
            chars.append("0")
        elif theta > 0.0:
            chars.append("+")
        else:
            chars.append("-")
    return "".join(chars)


def shortest_bar_length(model: BarHingeModel) -> float:
    return float(min((bar.length0 for bar in model.bars), default=1.0))


def _resolved_contact_settings(model: BarHingeModel, contact: ContactSettings | None) -> ContactSettings | None:
    if contact is None or not contact.enabled:
        return None
    d0 = float(contact.d0) if contact.d0 is not None else float(contact.d0_scale) * shortest_bar_length(model)
    crease_stiffnesses = [
        float(hinge.stiffness)
        for hinge in model.hinges
        if str(hinge.kind) == "crease"
    ]
    if not crease_stiffnesses:
        crease_stiffnesses = [float(hinge.stiffness) for hinge in model.hinges]
    base_stiffness = float(np.median(crease_stiffnesses)) if crease_stiffnesses else 1.0
    stiffness = (
        float(contact.stiffness)
        if contact.stiffness is not None
        else float(contact.stiffness_scale) * base_stiffness
    )
    if not math.isfinite(d0) or d0 <= 0.0:
        raise ValueError("contact d0 must be positive and finite")
    if not math.isfinite(stiffness) or stiffness <= 0.0:
        raise ValueError("contact stiffness must be positive and finite")
    return replace(contact, d0=d0, stiffness=stiffness)


def _contact_result_json(model: BarHingeModel, positions: np.ndarray, contact: ContactSettings | None) -> dict[str, Any] | None:
    if contact is None or not contact.enabled:
        return None
    assert contact.d0 is not None and contact.stiffness is not None
    result = contact_penalty(
        positions,
        model.triangles,
        d0=float(contact.d0),
        stiffness=float(contact.stiffness),
    )
    return {
        "energy": float(result.energy),
        "active_pairs": int(result.active_element_count),
        "active_triangle_pairs": int(result.active_triangle_pair_count),
        "min_distance": result.min_distance,
    }


def _base_plus_contact_energy_gradient(
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    contact: ContactSettings | None,
) -> tuple[float, np.ndarray, float, dict[str, Any] | None]:
    base_energy, base_grad, _hessian = energy_gradient_hessian(model, positions, include_hessian=False)
    if contact is None or not contact.enabled:
        return float(base_energy), base_grad, float(base_energy), None
    assert contact.d0 is not None and contact.stiffness is not None
    result = contact_penalty(
        positions,
        model.triangles,
        d0=float(contact.d0),
        stiffness=float(contact.stiffness),
    )
    contact_json = {
        "energy": float(result.energy),
        "active_pairs": int(result.active_element_count),
        "active_triangle_pairs": int(result.active_triangle_pair_count),
        "min_distance": result.min_distance,
    }
    return float(base_energy + result.energy), base_grad + result.gradient, float(base_energy), contact_json


def _third_vertex(face: Sequence[int], edge: tuple[int, int]) -> int:
    other = [int(node) for node in face if int(node) not in edge]
    if len(other) != 1:
        raise ValueError(f"face {face!r} does not contain exactly one vertex outside edge {edge!r}")
    return other[0]


def fold_angle_derivatives(
    positions: np.ndarray,
    hinge: Hinge,
    *,
    include_hessian: bool,
) -> tuple[list[int], np.ndarray, np.ndarray | None]:
    """Return d theta and optionally d2 theta for the project signed dihedral.

    Node order follows MERLIN FoldKe.m: [j, k, i, l], where j-k is the hinge
    edge, i is the opposite vertex in face_a, and l is the opposite vertex in
    face_b.  MERLIN's he uses the opposite sign convention from this project;
    MERLIN_SIGN_TO_PROJECT_SIGN applies that one global mapping.
    """
    edge = (int(hinge.edge[0]), int(hinge.edge[1]))
    j, k = edge
    i = _third_vertex(hinge.face_a, edge)
    l = _third_vertex(hinge.face_b, edge)
    coords = np.asarray(positions, dtype=float)
    rkj = (coords[k] - coords[j]).reshape(3, 1)
    rij = (coords[i] - coords[j]).reshape(3, 1)
    rkl = (coords[k] - coords[l]).reshape(3, 1)

    def col(vec: np.ndarray) -> np.ndarray:
        return vec.reshape(3, 1)

    def cross_col(a: np.ndarray, b: np.ndarray) -> np.ndarray:
        return col(np.cross(a[:, 0], b[:, 0]))

    def outer(a: np.ndarray, b: np.ndarray) -> np.ndarray:
        return a @ b.T

    rmj = col(np.cross(rij[:, 0], rkj[:, 0]))
    rnk = col(np.cross(rkj[:, 0], rkl[:, 0]))
    nrkj = float(np.linalg.norm(rkj))
    rmj2 = _scalar(rmj.T @ rmj)
    rnk2 = _scalar(rnk.T @ rnk)
    rkj2 = _scalar(rkj.T @ rkj)
    if nrkj <= EPS or rmj2 <= EPS or rnk2 <= EPS:
        raise DegenerateGeometryError("degenerate hinge geometry in FoldKe derivative")

    di = nrkj / rmj2 * rmj
    dl = -nrkj / rnk2 * rnk
    a = _scalar(rij.T @ rkj) / rkj2
    b = _scalar(rkl.T @ rkj) / rkj2
    dj = (a - 1.0) * di - b * dl
    dk = -a * di + (b - 1.0) * dl
    jhe = np.vstack([dj, dk, di, dl])[:, 0]
    j_project = MERLIN_SIGN_TO_PROJECT_SIGN * jhe
    if not include_hessian:
        return [j, k, i, l], j_project, None

    zero = np.zeros((3, 3), dtype=float)
    dii = -nrkj / (rmj2**2) * (outer(rmj, cross_col(rkj, rmj)) + outer(rmj, cross_col(rkj, rmj)).T)
    dtempij = -nrkj / (rmj2**2) * (
        outer(rmj, cross_col(rij - rkj, rmj)) + outer(cross_col(rij - rkj, rmj), rmj)
    )
    dij = -outer(rmj, rkj) / (rmj2 * nrkj) + dtempij
    dtempik = nrkj / (rmj2**2) * (
        outer(rmj, cross_col(rij, rmj)) + outer(cross_col(rij, rmj), rmj)
    )
    dik = outer(rmj, rkj) / (rmj2 * nrkj) + dtempik
    dll = nrkj / (rnk2**2) * (outer(rnk, cross_col(rkj, rnk)) + outer(rnk, cross_col(rkj, rnk)).T)
    dtemplk = nrkj / (rnk2**2) * (
        outer(rnk, cross_col(rkl - rkj, rnk)) + outer(cross_col(rkl - rkj, rnk), rnk)
    )
    dlk = -outer(rnk, rkj) / (rnk2 * nrkj) + dtemplk
    dtemplj = nrkj / (rnk2**2) * (
        outer(rnk, cross_col(rnk, rkl)) + outer(rnk, cross_col(rnk, rkl)).T
    )
    dlj = outer(rnk, rkj) / (rnk2 * nrkj) + dtemplj

    d_t1_jj = ((-1.0 + 2.0 * a) * rkj - rij) / rkj2
    d_t2_jj = (2.0 * b * rkj - rkl) / rkj2
    djj = outer(di, d_t1_jj) + (a - 1.0) * dij - (outer(dl, d_t2_jj) + b * dlj)
    d_t1_jk = (-2.0 * a * rkj + rij) / rkj2
    d_t2_jk = ((1.0 - 2.0 * b) * rkj + rkl) / rkj2
    djk = outer(di, d_t1_jk) + (a - 1.0) * dik - (outer(dl, d_t2_jk) + b * dlk)
    dkk = outer(dl, d_t2_jk) + (b - 1.0) * dlk - (outer(di, d_t1_jk) + a * dik)
    hp_merlin = np.block(
        [
            [djj, djk, dij.T, dlj.T],
            [djk.T, dkk, dik.T, dlk.T],
            [dij, dik, dii, zero],
            [dlj, dlk, zero.T, dll],
        ]
    )
    return [j, k, i, l], j_project, MERLIN_SIGN_TO_PROJECT_SIGN * hp_merlin


def energy_gradient_hessian(
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    include_hessian: bool = False,
) -> tuple[float, np.ndarray, np.ndarray | None]:
    points = np.asarray(positions, dtype=float)
    energy = 0.0
    grad = np.zeros_like(points)
    hessian = np.zeros((3 * model.node_count, 3 * model.node_count), dtype=float) if include_hessian else None

    for bar in model.bars:
        diff = points[bar.j] - points[bar.i]
        length = float(np.linalg.norm(diff))
        energy += 0.5 * bar.stiffness * (length - bar.length0) ** 2
        if length <= EPS:
            continue
        force_j = bar.stiffness * (length - bar.length0) / length * diff
        grad[bar.i] -= force_j
        grad[bar.j] += force_j
        if hessian is not None:
            block = bar.stiffness * (
                (1.0 - bar.length0 / length) * np.eye(3)
                + (bar.length0 / length**3) * np.outer(diff, diff)
            )
            si = slice(3 * bar.i, 3 * bar.i + 3)
            sj = slice(3 * bar.j, 3 * bar.j + 3)
            hessian[si, si] += block
            hessian[sj, sj] += block
            hessian[si, sj] -= block
            hessian[sj, si] -= block

    for hinge in model.hinges:
        theta = signed_dihedral(points, hinge.face_a, hinge.face_b, hinge.edge)
        delta = wrapped_angle_diff(theta, hinge.rest_angle)
        energy += 0.5 * hinge.stiffness * delta**2
        nodes, jtheta, htheta = fold_angle_derivatives(points, hinge, include_hessian=include_hessian)
        local_grad = hinge.stiffness * delta * jtheta
        for offset, node in enumerate(nodes):
            grad[node] += local_grad[3 * offset : 3 * offset + 3]
        if hessian is not None:
            assert htheta is not None
            local_h = hinge.stiffness * (np.outer(jtheta, jtheta) + delta * htheta)
            for a, node_a in enumerate(nodes):
                sa = slice(3 * node_a, 3 * node_a + 3)
                for b, node_b in enumerate(nodes):
                    sb = slice(3 * node_b, 3 * node_b + 3)
                    hessian[sa, sb] += local_h[3 * a : 3 * a + 3, 3 * b : 3 * b + 3]

    return float(energy), grad, hessian


def _free_mask(model: BarHingeModel, fixed_nodes: Sequence[int], fixed_components: Sequence[tuple[int, int, float]]) -> np.ndarray:
    mask = np.ones(model.positions0.shape, dtype=bool)
    for node in fixed_nodes:
        mask[int(node), :] = False
    for node, axis, _value in fixed_components:
        mask[int(node), int(axis)] = False
    return mask


def solve_constrained(
    model: BarHingeModel,
    initial: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    maxiter: int = 500,
    gtol: float = 1.0e-10,
) -> ConstrainedSolve:
    start = np.asarray(initial, dtype=float).copy()
    for node, axis, value in fixed_components:
        start[int(node), int(axis)] = float(value)
    mask = _free_mask(model, fixed_nodes, fixed_components)
    template = start.copy()
    if maxiter <= 0:
        energy, grad, _ = energy_gradient_hessian(model, template, include_hessian=False)
        max_free_grad = float(np.max(np.abs(grad[mask]))) if np.any(mask) else 0.0
        success = max_free_grad <= max(1.0e-7, float(gtol) * 100.0)
        return ConstrainedSolve(
            positions=template,
            success=success,
            message=f"skipped constrained solve because maxiter={int(maxiter)}",
            iterations=0,
            energy=float(energy),
            max_free_grad=max_free_grad,
        )
    x0 = template[mask]
    cached_x: np.ndarray | None = None
    cached_value: tuple[float, np.ndarray] | None = None

    def unpack(vec: np.ndarray) -> np.ndarray:
        points = template.copy()
        points[mask] = vec
        return points

    def fg(vec: np.ndarray) -> tuple[float, np.ndarray]:
        nonlocal cached_x, cached_value
        if cached_x is not None and np.array_equal(vec, cached_x):
            assert cached_value is not None
            return cached_value
        energy, grad, _ = energy_gradient_hessian(model, unpack(vec), include_hessian=False)
        value = (energy, grad[mask])
        cached_x = np.asarray(vec, dtype=float).copy()
        cached_value = value
        return value

    iteration_count = 0

    def on_iteration(_vec: np.ndarray) -> None:
        nonlocal iteration_count
        iteration_count += 1

    try:
        result = minimize(
            lambda vec: fg(vec)[0],
            x0,
            jac=lambda vec: fg(vec)[1],
            method="L-BFGS-B",
            callback=on_iteration,
            options={"maxiter": int(maxiter), "ftol": 1.0e-16, "gtol": float(gtol), "maxls": 60},
        )
    except DegenerateGeometryError as exc:
        if exc.iteration is None:
            raise DegenerateGeometryError(str(exc), iteration=iteration_count, stage="solve_constrained") from exc
        raise
    positions = unpack(np.asarray(result.x, dtype=float))
    energy, grad, _ = energy_gradient_hessian(model, positions, include_hessian=False)
    max_free_grad = float(np.max(np.abs(grad[mask]))) if np.any(mask) else 0.0
    effective_success = bool(result.success) or max_free_grad <= max(1.0e-7, gtol * 100.0)
    message = str(result.message)
    if effective_success and not result.success:
        message = f"{message} (accepted: free gradient {max_free_grad:.3g})"
    return ConstrainedSolve(
        positions=positions,
        success=effective_success,
        message=message,
        iterations=int(result.nit),
        energy=float(energy),
        max_free_grad=max_free_grad,
    )


def solve_at_reaction(
    model: BarHingeModel,
    initial: np.ndarray,
    *,
    anchor_nodes: Sequence[int],
    reaction: ReactionCoordinate,
    h_value: float,
    fixed_components: Sequence[tuple[int, int, float]] = (),
    maxiter: int = 500,
) -> ConstrainedSolve:
    if reaction.kind != "axis":
        raise ValueError(f"{reaction.name!r} is not a scalar node-axis reaction sweep coordinate")
    fixed = [(node, reaction.axis, float(h_value)) for node in reaction.nodes]
    return solve_constrained(
        model,
        initial,
        fixed_nodes=anchor_nodes,
        fixed_components=tuple(fixed_components) + tuple(fixed),
        maxiter=maxiter,
    )


def _rms(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.sqrt(np.mean((np.asarray(a, dtype=float) - np.asarray(b, dtype=float)) ** 2)))


def _rigid_alignment_cert_mode(
    *,
    anchor_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
) -> bool:
    return bool(fixed_components and not anchor_nodes)


def _distance_to_reference(a: np.ndarray, b: np.ndarray, *, rigid_align: bool) -> float:
    if rigid_align:
        return _umeyama_aligned_rms(a, b)
    return _rms(a, b)


def _max_drift(a: np.ndarray, b: np.ndarray, *, rigid_align: bool) -> float:
    left = np.asarray(a, dtype=float)
    right = np.asarray(b, dtype=float)
    if rigid_align:
        left = _umeyama_align(left, right)
    return float(np.max(np.linalg.norm(left - right, axis=1))) if left.size else 0.0


def _umeyama_aligned_rms(a: np.ndarray, b: np.ndarray) -> float:
    aligned = _umeyama_align(a, b)
    return _rms(aligned, b)


def _umeyama_align(source_points: np.ndarray, target_points: np.ndarray) -> np.ndarray:
    source = np.asarray(source_points, dtype=float)
    target = np.asarray(target_points, dtype=float)
    if source.shape != target.shape or source.size == 0:
        return source.copy()
    src_mean = np.mean(source, axis=0)
    dst_mean = np.mean(target, axis=0)
    src = source - src_mean
    dst = target - dst_mean
    covariance = src.T @ dst / max(1, source.shape[0])
    try:
        u, _s, vh = np.linalg.svd(covariance)
    except np.linalg.LinAlgError:
        return source.copy()
    correction = np.eye(3)
    if np.linalg.det(u @ vh) < 0.0:
        correction[-1, -1] = -1.0
    rotation = u @ correction @ vh
    return src @ rotation + dst_mean


def _self_intersection_json(model: BarHingeModel, positions: np.ndarray) -> dict[str, Any]:
    """Non-adjacent tri-tri self-intersection diagnostic (PLAN_self_intersection_contact P1).

    Purely additive: this reports whether a state's mesh passes through
    itself, it never rejects or mutates the state.
    """
    pairs = count_self_intersections(positions, model.triangles)
    return {
        "pairs": [[int(i), int(j)] for i, j in pairs],
        "pair_count": int(len(pairs)),
        "clean": bool(not pairs),
    }


def certify_state(
    label: str,
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    anchor_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    state_a_ref: np.ndarray,
    state_b_ref: np.ndarray,
    reaction: ReactionCoordinate,
) -> CertifiedState:
    branch_in = branch_id(model, positions)
    solved = solve_constrained(
        model,
        positions,
        fixed_nodes=anchor_nodes,
        fixed_components=fixed_components,
        maxiter=CERTIFY_MAXITER,
    )
    branch_out = branch_id(model, solved.positions)
    rigid_align = _rigid_alignment_cert_mode(anchor_nodes=anchor_nodes, fixed_components=fixed_components)
    drift = _max_drift(solved.positions, positions, rigid_align=rigid_align)
    threshold = 0.01 * shortest_bar_length(model)
    before_dist = {
        "A": _distance_to_reference(positions, state_a_ref, rigid_align=rigid_align),
        "B": _distance_to_reference(positions, state_b_ref, rigid_align=rigid_align),
    }
    after_dist = {
        "A": _distance_to_reference(solved.positions, state_a_ref, rigid_align=rigid_align),
        "B": _distance_to_reference(solved.positions, state_b_ref, rigid_align=rigid_align),
    }
    nearest_before = min(before_dist, key=before_dist.get)
    nearest_after = min(after_dist, key=after_dist.get)
    if rigid_align:
        solved_for_reaction = _umeyama_align(solved.positions, positions)
    else:
        solved_for_reaction = solved.positions
    reaction_move = abs(reaction_value(solved_for_reaction, reaction) - reaction_value(positions, reaction))
    reaction_ok = True if rigid_align else reaction_move <= max(threshold, drift + 1.0e-7)
    basin_ok = bool(nearest_before == nearest_after and reaction_ok)
    return CertifiedState(
        label=label,
        input_positions=positions,
        positions=solved.positions,
        energy=solved.energy,
        drift=drift,
        drift_warn=bool(drift > threshold),
        branch_id_in=branch_in,
        branch_id_out=branch_out,
        branch_ok=bool(branch_in == branch_out),
        basin_ok=basin_ok,
        residual=solved.max_free_grad,
        nearest_before=nearest_before,
        nearest_after=nearest_after,
    )


def _cert_json(cert: CertifiedState, baseline: float, *, model: BarHingeModel | None = None) -> dict[str, Any]:
    out = {
        "E": float(cert.energy - baseline),
        "E_abs": float(cert.energy),
        "drift": float(cert.drift),
        "drift_warn": bool(cert.drift_warn),
        "branchId_in": cert.branch_id_in,
        "branchId": cert.branch_id_out,
        "branch_ok": bool(cert.branch_ok),
        "basin_ok": bool(cert.basin_ok),
        "ok": bool(cert.branch_ok and cert.basin_ok),
        "residual": float(cert.residual),
        "nearest_before": cert.nearest_before,
        "nearest_after": cert.nearest_after,
    }
    if model is not None:
        self_intersections = _self_intersection_json(model, cert.positions)
        out["self_intersections"] = self_intersections
        # A/B endpoints passing through themselves is a fail-loud warning:
        # the certified state is geometrically non-physical even though the
        # bar-hinge energy/gradient certify passed.
        if not self_intersections["clean"]:
            out["ok"] = False
    return out


def _orthonormal_columns(columns: np.ndarray) -> np.ndarray:
    if columns.size == 0:
        return np.zeros((columns.shape[0], 0), dtype=float)
    basis: list[np.ndarray] = []
    for index in range(columns.shape[1]):
        vec = np.asarray(columns[:, index], dtype=float).copy()
        for prev in basis:
            vec -= float(np.dot(prev, vec)) * prev
        norm = float(np.linalg.norm(vec))
        if norm > 1.0e-10:
            basis.append(vec / norm)
    if not basis:
        return np.zeros((columns.shape[0], 0), dtype=float)
    return np.column_stack(basis)


def rigid_body_basis(positions: np.ndarray, mask: np.ndarray) -> np.ndarray:
    points = np.asarray(positions, dtype=float)
    free = np.asarray(mask, dtype=bool).ravel()
    centroid = np.mean(points, axis=0)
    rel = points - centroid
    columns: list[np.ndarray] = []
    for axis in range(3):
        vec = np.zeros_like(points)
        vec[:, axis] = 1.0
        columns.append(vec.ravel()[free])
    for omega in np.eye(3):
        vec = np.cross(np.broadcast_to(omega, points.shape), rel)
        columns.append(vec.ravel()[free])
    raw = np.column_stack(columns) if columns else np.zeros((int(np.sum(free)), 0), dtype=float)
    return _orthonormal_columns(raw)


def _rigid_shift_enabled(
    model: BarHingeModel,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None,
) -> bool:
    if rigid_shift is not None:
        return bool(rigid_shift)
    return (
        not fixed_nodes
        and not fixed_components
        and model.node_count >= 3
        and (bool(model.bars) or bool(model.hinges))
    )


def _free_hessian_system(
    model: BarHingeModel,
    positions: np.ndarray,
    grad: np.ndarray,
    hessian: np.ndarray,
    mask: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None = None,
) -> tuple[np.ndarray, np.ndarray, dict[str, Any]]:
    free = mask.ravel()
    free_h = hessian[np.ix_(free, free)]
    free_grad = grad[mask].reshape(-1)
    enabled = _rigid_shift_enabled(
        model,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    )
    meta: dict[str, Any] = {
        "rigid_shift": bool(enabled),
        "rigid_rank": 0,
        "sigma": None,
    }
    if not enabled or free_h.size == 0:
        return free_h, free_grad, meta
    basis = rigid_body_basis(positions, mask)
    if basis.shape[1] == 0:
        return free_h, free_grad, meta
    eig_scale = float(np.max(np.abs(np.linalg.eigvalsh(free_h)))) if free_h.size else 1.0
    sigma = max(eig_scale, 1.0)
    projector = np.eye(free_h.shape[0], dtype=float) - basis @ basis.T
    # Keep physical/rigid coupling in non-equilibrium path following; dropping it
    # with P@H@P made MGDCM follow a different low-energy branch on the anchor-free
    # mini-Miura hard fixture.  At stationary endpoints the coupling vanishes, so
    # this is equivalent to moving rigid modes to the spectrum top for index tests.
    shifted = free_h + sigma * (basis @ basis.T)
    shifted = 0.5 * (shifted + shifted.T)
    free_grad = projector @ free_grad
    meta.update(
        {
            "rigid_rank": int(basis.shape[1]),
            "sigma": float(sigma),
        }
    )
    return shifted, free_grad, meta


def _negative_eig_tol(eigvals: np.ndarray) -> float:
    if eigvals.size == 0:
        return NEGATIVE_EIG_ABS_TOL
    scale = max(float(np.max(np.abs(eigvals))), 1.0)
    return max(NEGATIVE_EIG_ABS_TOL, NEGATIVE_EIG_REL_TOL * scale)


def _effective_grad_tol(model: BarHingeModel, eigvals: np.ndarray, requested: float) -> float:
    if eigvals.size == 0:
        return float(requested)
    eig_scale = max(float(np.max(np.abs(eigvals))), 1.0)
    force_scale = eig_scale * max(shortest_bar_length(model), 1.0)
    return max(float(requested), 5.0e-5 * force_scale)


def hessian_eigs(
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
) -> tuple[np.ndarray, float]:
    _energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
    assert hessian is not None
    mask = _free_mask(model, fixed_nodes, fixed_components)
    free_h, free_grad, _meta = _free_hessian_system(
        model,
        positions,
        grad,
        hessian,
        mask,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    )
    eigvals = np.linalg.eigvalsh(free_h)
    max_grad = float(np.max(np.abs(free_grad))) if free_grad.size else 0.0
    return eigvals, max_grad


def _stability_summary(
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
) -> dict[str, Any]:
    eigvals, max_grad = hessian_eigs(
        model,
        positions,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    )
    neg_tol = _negative_eig_tol(eigvals)
    index = int(np.sum(eigvals < -neg_tol))
    min_eig = float(np.min(eigvals)) if eigvals.size else None
    return {
        "index": index,
        "min_eig": min_eig,
        "neg_tol": neg_tol,
        "max_grad": float(max_grad),
        "stable_index0": bool(index == 0 and (min_eig is None or min_eig > -neg_tol)),
    }


def _components_from_json(rows: Sequence[dict[str, Any]]) -> tuple[tuple[int, int, float], ...]:
    out: list[tuple[int, int, float]] = []
    for row in rows:
        out.append((int(row["node"]), int(row["axis"]), float(row["value"])))
    return tuple(out)


def _saddle_negative_mode(
    model: BarHingeModel,
    saddle: SaddleResult,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None,
) -> tuple[np.ndarray | None, np.ndarray, int]:
    _energy, grad, hessian = energy_gradient_hessian(model, saddle.positions, include_hessian=True)
    assert hessian is not None
    mask = _free_mask(model, fixed_nodes, fixed_components)
    free_h, _free_grad, _meta = _free_hessian_system(
        model,
        saddle.positions,
        grad,
        hessian,
        mask,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    )
    eigvals, eigvecs = np.linalg.eigh(free_h)
    neg_tol = _negative_eig_tol(eigvals)
    negative = np.flatnonzero(eigvals < -neg_tol)
    if negative.size == 0:
        return None, eigvals, 0
    mode = np.zeros_like(saddle.positions)
    mode[mask] = eigvecs[:, int(negative[0])]
    return mode, eigvals, int(negative.size)


def irc_descent_paths(
    model: BarHingeModel,
    saddle: SaddleResult | None,
    *,
    state_a: np.ndarray,
    state_b: np.ndarray,
    state_a_label: str = "A",
    state_b_label: str = "B",
    known_minima: Sequence[dict[str, Any]] | None = None,
    reaction: ReactionCoordinate | None = None,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
    baseline: float,
    max_steps: int = 160,
    endpoint_relax_maxiter: int = 120,
    landed_rms_threshold: float | None = None,
    new_minimum_prefix: str = "C",
) -> tuple[dict[str, Any], list[np.ndarray]]:
    if saddle is None or saddle.index != 1:
        return {"available": False, "confirmed_connected": False, "reason": "no index-1 saddle"}, []

    mode, eigvals, neg_count = _saddle_negative_mode(
        model,
        saddle,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    )
    if mode is None:
        return {"available": False, "confirmed_connected": False, "reason": "saddle has no negative mode"}, []

    mask = _free_mask(model, fixed_nodes, fixed_components)
    label_a = str(state_a_label)
    label_b = str(state_b_label)
    branch_a = branch_id(model, state_a)
    branch_b = branch_id(model, state_b)
    shortest = shortest_bar_length(model)
    kick = max(1.0e-4, 0.01 * shortest)
    max_step = max(1.0e-4, 0.05 * shortest)
    grad_tol = _effective_grad_tol(model, eigvals, 1.0e-4)
    if fixed_nodes:
        default_threshold = max(0.01 * shortest, 0.005 * _umeyama_aligned_rms(state_a, state_b), 1.0e-7)
    else:
        default_threshold = max(0.05 * shortest, 0.02 * _umeyama_aligned_rms(state_a, state_b), 1.0e-7)
    endpoint_threshold = float(landed_rms_threshold) if landed_rms_threshold is not None else default_threshold
    known_by_label: dict[str, dict[str, Any]] = {}
    for item in known_minima or ():
        label = str(item.get("label", ""))
        if not label:
            continue
        positions = np.asarray(item.get("positions"), dtype=float)
        if positions.shape != state_a.shape:
            continue
        known_by_label[label] = {
            "label": label,
            "positions": positions.copy(),
            "energy": float(item.get("energy", energy_gradient_hessian(model, positions, include_hessian=False)[0])),
            "branchId": str(item.get("branchId", branch_id(model, positions))),
            "source": str(item.get("source", "known")),
        }
    for label, positions in ((label_a, state_a), (label_b, state_b)):
        if label not in known_by_label:
            known_by_label[label] = {
                "label": label,
                "positions": np.asarray(positions, dtype=float).copy(),
                "energy": float(energy_gradient_hessian(model, positions, include_hessian=False)[0]),
                "branchId": branch_id(model, positions),
                "source": "segment_endpoint",
            }
    new_minima_internal: list[dict[str, Any]] = []

    def known_distances(positions: np.ndarray) -> dict[str, float]:
        return {
            label: _umeyama_aligned_rms(positions, row["positions"])
            for label, row in known_by_label.items()
        }

    def nearest_known(positions: np.ndarray) -> tuple[str, float, dict[str, float]]:
        distances = known_distances(positions)
        if not distances:
            return "", math.inf, {}
        label = min(distances, key=distances.get)
        return label, float(distances[label]), distances

    def classify_endpoint(positions: np.ndarray, final_branch: str) -> tuple[str, bool, float, dict[str, float]]:
        label, distance, distances = nearest_known(positions)
        if label and distance <= endpoint_threshold:
            return label, True, distance, distances
        for row in new_minima_internal:
            dist = _umeyama_aligned_rms(positions, row["positions"])
            if dist <= endpoint_threshold:
                distances[row["label"]] = dist
                return str(row["label"]), False, float(dist), distances
        used_labels = set(known_by_label) | {str(row["label"]) for row in new_minima_internal}
        next_index = 1
        while f"{new_minimum_prefix}{next_index}" in used_labels:
            next_index += 1
        new_label = f"{new_minimum_prefix}{next_index}"
        energy = float(energy_gradient_hessian(model, positions, include_hessian=False)[0])
        new_minima_internal.append(
            {
                "label": new_label,
                "positions": np.asarray(positions, dtype=float).copy(),
                "energy": energy,
                "branchId": final_branch,
            }
        )
        distances[new_label] = 0.0
        return new_label, False, math.inf, distances

    def descend(sign: float) -> tuple[dict[str, Any], list[np.ndarray]]:
        positions = saddle.positions + float(sign) * kick * mode
        rows: list[dict[str, Any]] = []
        states: list[np.ndarray] = [positions.copy()]
        last_energy = float(energy_gradient_hessian(model, positions, include_hessian=False)[0])
        landed: str | None = None
        final_branch: str | None = None
        final_energy: float | None = None
        final_max_grad: float | None = None
        final = positions.copy()
        for step in range(int(max_steps)):
            energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
            assert hessian is not None
            free_h, free_grad, _meta = _free_hessian_system(
                model,
                positions,
                grad,
                hessian,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            max_grad = float(np.max(np.abs(free_grad))) if free_grad.size else 0.0
            bid = branch_id(model, positions)
            rows.append(
                {
                    "step": int(step),
                    "E": float(energy),
                    "E_rel": float(energy - baseline),
                    "max_grad": max_grad,
                    "branchId": bid,
                    "rms_to_A": _umeyama_aligned_rms(positions, state_a),
                    "rms_to_B": _umeyama_aligned_rms(positions, state_b),
                }
            )
            nearest_label, nearest_distance, _nearest_distances = nearest_known(positions)
            early_threshold = min(0.2 * endpoint_threshold, 0.01 * shortest)
            if step > 0 and nearest_label and nearest_distance <= early_threshold:
                landed = nearest_label
                final_branch = bid
                final_energy = float(energy)
                final_max_grad = max_grad
                final = positions.copy()
                break
            if max_grad <= grad_tol and step > 0:
                break
            direction = -free_grad
            norm = float(np.linalg.norm(direction))
            if norm <= EPS:
                break
            eig_scale = max(float(np.max(np.abs(np.linalg.eigvalsh(free_h)))) if free_h.size else 1.0, 1.0)
            alpha = min(max_step / norm, 0.25 / eig_scale)
            accepted = False
            for _ in range(16):
                candidate = positions.copy()
                candidate[mask] = positions[mask].ravel() + alpha * direction
                e2 = float(energy_gradient_hessian(model, candidate, include_hessian=False)[0])
                if math.isfinite(e2) and e2 <= last_energy + 1.0e-10:
                    positions = candidate
                    last_energy = e2
                    states.append(positions.copy())
                    accepted = True
                    break
                alpha *= 0.5
            if not accepted:
                break

        used_relax = landed is None
        if used_relax:
            relaxed = solve_constrained(
                model,
                positions,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                maxiter=int(endpoint_relax_maxiter),
            )
            final = relaxed.positions
            states.append(final.copy())
            final_branch = branch_id(model, final)
            final_energy = float(relaxed.energy)
            final_max_grad = float(relaxed.max_free_grad)
        assert final_branch is not None and final_energy is not None and final_max_grad is not None
        dist_a = _umeyama_aligned_rms(final, state_a)
        dist_b = _umeyama_aligned_rms(final, state_b)
        classified_landed, landed_known, landed_rms, final_distances = classify_endpoint(final, final_branch)
        landed = classified_landed
        rows.append(
            {
                "step": len(rows),
                "E": final_energy,
                "E_rel": float(final_energy - baseline),
                "max_grad": float(final_max_grad),
                "branchId": final_branch,
                "rms_to_A": _umeyama_aligned_rms(final, state_a),
                "rms_to_B": _umeyama_aligned_rms(final, state_b),
                "relaxed_endpoint": used_relax,
            }
        )
        return (
            {
                "sign": float(sign),
                "landed": landed,
                "landed_known": bool(landed_known),
                "landed_rms": landed_rms if math.isfinite(landed_rms) else None,
                "landed_threshold": endpoint_threshold,
                "final_distances": {key: float(value) for key, value in final_distances.items()},
                "final_branchId": final_branch,
                "final_E_rel": float(final_energy - baseline),
                "final_max_grad": float(final_max_grad),
                "final_rms_to_A": dist_a,
                "final_rms_to_B": dist_b,
                "steps": len(rows),
                "rows": rows,
            },
            states,
        )

    minus, minus_states = descend(-1.0)
    plus, plus_states = descend(1.0)
    landed = {minus["landed"], plus["landed"]}
    connected = bool(landed == {label_a, label_b})
    transition_records: list[tuple[np.ndarray, str | None, str | None]] = []

    def append_transition_state(
        positions: np.ndarray,
        *,
        point: str | None = None,
        segment: str | None = None,
    ) -> None:
        current = np.asarray(positions, dtype=float).copy()
        if transition_records and float(np.linalg.norm(current - transition_records[-1][0])) <= 1.0e-10:
            prior_positions, prior_point, prior_segment = transition_records[-1]
            transition_records[-1] = (
                prior_positions,
                point or prior_point,
                segment or prior_segment,
            )
            return
        transition_records.append((current, point, segment))

    def append_side_states(side_states: Sequence[np.ndarray], side_summary: dict[str, Any], *, segment: str) -> None:
        for side_index, positions in enumerate(side_states):
            point = str(side_summary["landed"]) if side_index == len(side_states) - 1 else None
            append_transition_state(positions, point=point, segment=segment)

    if minus["landed"] == label_a and plus["landed"] == label_b:
        append_transition_state(state_a, point=label_a, segment="endpoint")
        for positions in reversed(minus_states):
            append_transition_state(positions, segment=f"{label_a}_to_saddle")
        append_transition_state(saddle.positions, point="saddle", segment="saddle")
        for positions in plus_states:
            append_transition_state(positions, segment=f"saddle_to_{label_b}")
        append_transition_state(state_b, point=label_b, segment="endpoint")
    elif minus["landed"] == label_b and plus["landed"] == label_a:
        append_transition_state(state_a, point=label_a, segment="endpoint")
        for positions in reversed(plus_states):
            append_transition_state(positions, segment=f"{label_a}_to_saddle")
        append_transition_state(saddle.positions, point="saddle", segment="saddle")
        for positions in minus_states:
            append_transition_state(positions, segment=f"saddle_to_{label_b}")
        append_transition_state(state_b, point=label_b, segment="endpoint")
    else:
        append_transition_state(saddle.positions, point="saddle", segment="saddle")
        append_side_states(minus_states, minus, segment="minus")
        append_side_states(plus_states, plus, segment="plus")
    transition_states = [positions for positions, _point, _segment in transition_records]
    path_rows: list[dict[str, Any]] = []
    arc_length = 0.0
    previous: np.ndarray | None = None
    for idx, (positions, point, segment) in enumerate(transition_records):
        if previous is not None:
            arc_length += float(np.linalg.norm(positions - previous))
        energy = float(energy_gradient_hessian(model, positions, include_hessian=False)[0])
        row = {
            "index": int(idx),
            "state_index": int(idx),
            "arc_length": float(arc_length),
            "s": float(arc_length),
            "E": energy,
            "E_rel": float(energy - baseline),
            "point": point,
            "point_type": "saddle" if point == "saddle" else "minimum" if point in known_by_label or any(point == row["label"] for row in new_minima_internal) else None,
            "segment": segment,
            "source": "irc_descent",
            "self_intersections": _self_intersection_json(model, positions),
        }
        if reaction is not None:
            row["reaction_h"] = reaction_value(positions, reaction)
        path_rows.append(row)
        previous = positions
    new_minima_rows: list[dict[str, Any]] = []
    for row in new_minima_internal:
        best_index = None
        best_distance = math.inf
        for idx, positions in enumerate(transition_states):
            dist = _umeyama_aligned_rms(positions, row["positions"])
            if dist < best_distance:
                best_distance = dist
                best_index = idx
        new_minima_rows.append(
            {
                "label": str(row["label"]),
                "E": float(row["energy"]),
                "E_rel": float(row["energy"] - baseline),
                "branchId": str(row["branchId"]),
                "state_index": best_index,
                "arc_length": (
                    float(path_rows[int(best_index)]["arc_length"])
                    if best_index is not None and 0 <= int(best_index) < len(path_rows)
                    else None
                ),
                "rms_to_nearest_path_state": float(best_distance),
            }
        )
    return (
        {
            "available": True,
            "confirmed_connected": connected,
            "state_a_label": label_a,
            "state_b_label": label_b,
            "landed_pair": sorted(str(item) for item in landed),
            "landed_rms_threshold": endpoint_threshold,
            "negative_mode_count": int(neg_count),
            "branch_A": branch_a,
            "branch_B": branch_b,
            "minus": minus,
            "plus": plus,
            "new_minima": new_minima_rows,
            "path_rows": path_rows,
            "state_count": len(transition_states),
        },
        transition_states,
    )


def _eig_conditioning(eigvals: np.ndarray, max_grad: float) -> dict[str, float | None]:
    if eigvals.size == 0:
        return {"min_eig": None, "cond": None, "max_grad": float(max_grad)}
    min_abs = max(float(np.min(np.abs(eigvals))), EPS)
    cond = float(np.max(np.abs(eigvals)) / min_abs)
    return {
        "min_eig": float(np.min(eigvals)),
        "cond": cond,
        "max_grad": float(max_grad),
    }


def _auto_conditioning_route(eig_a: np.ndarray, grad_a: float, eig_b: np.ndarray, grad_b: float) -> dict[str, Any]:
    a = _eig_conditioning(eig_a, grad_a)
    b = _eig_conditioning(eig_b, grad_b)
    min_values = [value for value in (a["min_eig"], b["min_eig"]) if value is not None]
    cond_values = [value for value in (a["cond"], b["cond"]) if value is not None]
    min_endpoint_eig = min(min_values) if min_values else math.inf
    max_endpoint_cond = max(cond_values) if cond_values else 0.0
    # Known controls differ by a wide margin: Kresling min_eig is O(1), cond O(1e2),
    # while the mini-Miura hidden-DOF fixture is min_eig O(1e-3), cond O(1e5).
    if float(min_endpoint_eig) < AUTO_ARCLENGTH_MIN_EIG_THRESHOLD:
        primary = "arclength"
        reason = (
            f"min endpoint eigenvalue {float(min_endpoint_eig):.6g} "
            f"< {AUTO_ARCLENGTH_MIN_EIG_THRESHOLD:g}"
        )
    elif float(max_endpoint_cond) > AUTO_ARCLENGTH_COND_THRESHOLD:
        primary = "arclength"
        reason = (
            f"max endpoint condition {float(max_endpoint_cond):.6g} "
            f"> {AUTO_ARCLENGTH_COND_THRESHOLD:g}"
        )
    else:
        primary = "sweep"
        reason = (
            f"well-conditioned endpoints: min_eig={float(min_endpoint_eig):.6g}, "
            f"max_cond={float(max_endpoint_cond):.6g}"
        )
    return {
        "primary_method": primary,
        "reason": reason,
        "thresholds": {
            "min_eig_lt_arclength": AUTO_ARCLENGTH_MIN_EIG_THRESHOLD,
            "cond_gt_arclength": AUTO_ARCLENGTH_COND_THRESHOLD,
        },
        "A": a,
        "B": b,
        "min_endpoint_eig": float(min_endpoint_eig),
        "max_endpoint_cond": float(max_endpoint_cond),
    }


def reaction_directional_stiffness(
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    reaction: ReactionCoordinate,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
) -> dict[str, Any]:
    _energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
    assert hessian is not None
    mask = _free_mask(model, fixed_nodes, fixed_components)
    free_h, free_grad, _meta = _free_hessian_system(
        model,
        positions,
        grad,
        hessian,
        mask,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    )
    direction = np.zeros_like(model.positions0, dtype=float)
    active_nodes: list[int] = []
    if reaction.kind == "chord":
        if reaction.direction is None:
            return {
                "k_dir": None,
                "method": "hessian_unit_chord_direction",
                "axis": reaction.axis_name,
                "nodes": [],
                "active_node_count": 0,
                "gradient_dir": None,
                "reason": "chord reaction is not bound to A/B",
            }
        direction = np.asarray(reaction.direction, dtype=float).reshape(model.positions0.shape)
        active_nodes = [int(node) for node in range(model.node_count) if any(mask[node]) and np.linalg.norm(direction[node]) > EPS]
        method = "hessian_unit_chord_direction"
    else:
        for raw_node in reaction.nodes:
            node = int(raw_node)
            if node < 0 or node >= model.node_count:
                continue
            if not any(mask[node]):
                continue
            direction[node, reaction.axis] = 1.0
            active_nodes.append(node)
        method = "hessian_unit_reaction_direction"
    q_free = direction[mask].reshape(-1)
    norm = float(np.linalg.norm(q_free))
    if norm <= EPS:
        return {
            "k_dir": None,
            "method": method,
            "axis": reaction.axis_name,
            "nodes": active_nodes,
            "active_node_count": 0,
            "gradient_dir": None,
            "reason": "reaction direction has no free degrees of freedom",
        }
    q = q_free / norm
    return {
        "k_dir": float(q @ free_h @ q),
        "method": method,
        "axis": reaction.axis_name,
        "nodes": active_nodes,
        "active_node_count": len(active_nodes),
        "gradient_dir": float(q @ free_grad),
    }


def newton_polish_saddle(
    model: BarHingeModel,
    start: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
    grad_tol: float = 5.0e-4,
    maxiter: int = 30,
    trust_radius: float = 2.0,
    iteration_callback: Callable[[int, int, float, float], None] | None = None,
    _depth: int = 0,
    max_recursion: int = 2,
) -> SaddleResult:
    mask = _free_mask(model, fixed_nodes, fixed_components)
    positions = np.asarray(start, dtype=float).copy()
    history: list[dict[str, float]] = []
    previous_mode: np.ndarray | None = None
    for iteration in range(maxiter):
        energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
        assert hessian is not None
        free_h, free_grad, shift_meta = _free_hessian_system(
            model,
            positions,
            grad,
            hessian,
            mask,
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
        )
        max_grad = float(np.max(np.abs(free_grad))) if free_grad.size else 0.0
        history.append(
            {
                "iteration": float(iteration),
                "E": float(energy),
                "max_grad": max_grad,
                "rigid_rank": float(shift_meta["rigid_rank"]),
            }
        )
        if iteration_callback is not None:
            iteration_callback(iteration + 1, int(maxiter), float(energy), max_grad)
        if max_grad <= grad_tol:
            break
        eigvals, eigvecs = np.linalg.eigh(free_h)
        if eigvals.size == 0:
            break
        eig_scale = max(float(np.max(np.abs(eigvals))), 1.0)
        freeze_tol = max(RFO_NONTRACK_FREEZE_ABS, min(1.0e-6, RFO_NONTRACK_FREEZE_REL * eig_scale))
        neg_tol = _negative_eig_tol(eigvals)
        negative = np.flatnonzero(eigvals < -neg_tol)
        if previous_mode is None:
            follow_idx = int(negative[0]) if negative.size else int(np.argmin(eigvals))
        else:
            overlaps = eigvecs.T @ previous_mode
            follow_idx = int(np.argmax(np.abs(overlaps)))
            if overlaps[follow_idx] < 0.0:
                eigvecs[:, follow_idx] *= -1.0
            if eigvals[follow_idx] >= 0.0 and negative.size:
                follow_idx = int(negative[0])
        previous_mode = eigvecs[:, follow_idx].copy()
        modal_grad = eigvecs.T @ free_grad
        step_modal = np.zeros_like(modal_grad)
        for mode_index, (lam, g_i) in enumerate(zip(eigvals, modal_grad, strict=True)):
            if mode_index != follow_idx and abs(float(lam)) < freeze_tol:
                continue
            root = math.sqrt(float(lam) * float(lam) + 4.0 * float(g_i) * float(g_i))
            if mode_index == follow_idx:
                denom = float(lam) - root
                if abs(denom) < freeze_tol:
                    denom = -math.copysign(freeze_tol, float(g_i) if abs(float(g_i)) > EPS else 1.0)
                step_modal[mode_index] = -2.0 * float(g_i) / denom
            elif lam < -freeze_tol:
                step_modal[mode_index] = -float(g_i) / max(abs(float(lam)), freeze_tol)
            else:
                denom = float(lam) + root
                if abs(denom) < freeze_tol:
                    continue
                step_modal[mode_index] = -2.0 * float(g_i) / denom
        step = eigvecs @ step_modal
        norm = float(np.linalg.norm(step))
        if norm > trust_radius:
            step = step * (trust_radius / norm)
        best: tuple[float, float, np.ndarray] | None = None
        for alpha in (1.0, 0.5, 0.25, 0.125, 0.0625, 0.03125, 0.015625, -0.25, -0.125):
            candidate = positions.copy()
            candidate[mask] = positions[mask].ravel() + alpha * step
            e2, g2, h2 = energy_gradient_hessian(model, candidate, include_hessian=True)
            assert h2 is not None
            _h_free2, g_free2, _meta2 = _free_hessian_system(
                model,
                candidate,
                g2,
                h2,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            n2 = float(np.max(np.abs(g_free2))) if g_free2.size else 0.0
            score = n2 + 1.0e-12 * abs(float(e2))
            if best is None or score < best[0]:
                best = (score, n2, candidate)
            if n2 < max_grad:
                break
        assert best is not None
        positions = best[2]

    energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
    assert hessian is not None
    free_h, free_grad, _shift_meta = _free_hessian_system(
        model,
        positions,
        grad,
        hessian,
        mask,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    )
    eigvals, eigvecs = np.linalg.eigh(free_h)
    neg_tol = _negative_eig_tol(eigvals)
    index = int(np.sum(eigvals < -neg_tol))
    max_grad = float(np.max(np.abs(free_grad))) if free_grad.size else 0.0
    effective_tol = _effective_grad_tol(model, eigvals, grad_tol)

    if index == 1 and max_grad > grad_tol and free_grad.size:
        template = positions.copy()
        x0 = template[mask]
        free = mask.ravel()

        def unpack(vec: np.ndarray) -> np.ndarray:
            out = template.copy()
            out[mask] = vec
            return out

        def residual(vec: np.ndarray) -> np.ndarray:
            candidate = unpack(vec)
            _e, g, h = energy_gradient_hessian(model, candidate, include_hessian=True)
            assert h is not None
            _hf, gf, _meta = _free_hessian_system(
                model,
                candidate,
                g,
                h,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            return gf

        def jacobian(vec: np.ndarray) -> np.ndarray:
            candidate = unpack(vec)
            _e, g, h = energy_gradient_hessian(model, candidate, include_hessian=True)
            assert h is not None
            hf, _gf, _meta = _free_hessian_system(
                model,
                candidate,
                g,
                h,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            return hf

        try:
            polished = least_squares(
                residual,
                x0,
                jac=jacobian,
                method="lm",
                max_nfev=max(40, min(200, int(maxiter) * 3)),
                xtol=1.0e-12,
                ftol=1.0e-12,
                gtol=1.0e-12,
                x_scale="jac",
            )
            candidate = unpack(polished.x)
            e2, g2, h2 = energy_gradient_hessian(model, candidate, include_hessian=True)
            assert h2 is not None
            hf2, gf2, _meta2 = _free_hessian_system(
                model,
                candidate,
                g2,
                h2,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            vals2 = np.linalg.eigvalsh(hf2)
            idx2 = int(np.sum(vals2 < -_negative_eig_tol(vals2)))
            maxg2 = float(np.max(np.abs(gf2))) if gf2.size else 0.0
            if idx2 == 1 and maxg2 <= max(max_grad, effective_tol):
                positions = candidate
                energy = float(e2)
                eigvals = vals2
                index = idx2
                max_grad = maxg2
                effective_tol = _effective_grad_tol(model, eigvals, grad_tol)
                history.append(
                    {
                        "iteration": float(len(history)),
                        "E": float(energy),
                        "max_grad": max_grad,
                        "least_squares_nfev": float(polished.nfev),
                    }
                )
        except Exception:
            pass

    label = "confirmed" if max_grad <= effective_tol and index == 1 else "upper_bound_only"

    return SaddleResult(
        positions=positions,
        energy=float(energy),
        index=index,
        eigvals=eigvals,
        max_grad=max_grad,
        label=label,
        iterations=len(history),
        history=history,
    )


def _legacy_newton_polish_saddle(
    model: BarHingeModel,
    start: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
    grad_tol: float = 5.0e-4,
    maxiter: int = 30,
    trust_radius: float = 2.0,
    iteration_callback: Callable[[int, int, float, float], None] | None = None,
    _depth: int = 0,
    max_recursion: int = 2,
) -> SaddleResult:
    mask = _free_mask(model, fixed_nodes, fixed_components)
    positions = np.asarray(start, dtype=float).copy()
    history: list[dict[str, float]] = []
    for iteration in range(maxiter):
        energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
        assert hessian is not None
        free_h, free_grad, _meta = _free_hessian_system(
            model,
            positions,
            grad,
            hessian,
            mask,
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
        )
        max_grad = float(np.max(np.abs(free_grad))) if free_grad.size else 0.0
        history.append({"iteration": float(iteration), "E": float(energy), "max_grad": max_grad})
        if iteration_callback is not None:
            iteration_callback(iteration + 1, int(maxiter), float(energy), max_grad)
        if max_grad <= grad_tol:
            break
        try:
            step = np.linalg.solve(free_h, -free_grad)
        except np.linalg.LinAlgError:
            step = np.linalg.lstsq(free_h, -free_grad, rcond=None)[0]
        norm = float(np.linalg.norm(step))
        if norm > trust_radius:
            step = step * (trust_radius / norm)
        best: tuple[float, np.ndarray] | None = None
        for alpha in (1.0, 0.5, 0.25, 0.125, 0.0625, 0.03125, 0.015625):
            candidate = positions.copy()
            candidate[mask] = positions[mask].ravel() + alpha * step
            _e2, g2, h2 = energy_gradient_hessian(model, candidate, include_hessian=True)
            assert h2 is not None
            _hf2, gf2, _meta2 = _free_hessian_system(
                model,
                candidate,
                g2,
                h2,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            n2 = float(np.max(np.abs(gf2))) if gf2.size else 0.0
            if best is None or n2 < best[0]:
                best = (n2, candidate)
            if n2 < max_grad:
                break
        assert best is not None
        positions = best[1]

    energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
    assert hessian is not None
    free_h, free_grad, _meta = _free_hessian_system(
        model,
        positions,
        grad,
        hessian,
        mask,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    )
    eigvals, eigvecs = np.linalg.eigh(free_h)
    index = int(np.sum(eigvals < -_negative_eig_tol(eigvals)))
    max_grad = float(np.max(np.abs(free_grad))) if free_grad.size else 0.0
    label = "confirmed" if max_grad <= _effective_grad_tol(model, eigvals, grad_tol) and index == 1 else "upper_bound_only"
    if max_grad <= _effective_grad_tol(model, eigvals, grad_tol) and index >= 2 and int(_depth) < int(max_recursion):
        best_result: SaddleResult | None = None
        mode = eigvecs[:, 1]
        for amplitude in (0.3, -0.3, 0.8, -0.8):
            kicked = positions.copy()
            kicked[mask] = positions[mask].ravel() + amplitude * mode
            candidate = _legacy_newton_polish_saddle(
                model,
                kicked,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
                grad_tol=grad_tol,
                maxiter=maxiter,
                trust_radius=trust_radius,
                _depth=int(_depth) + 1,
                max_recursion=max_recursion,
            )
            if candidate.index == 1 and candidate.max_grad <= _effective_grad_tol(model, candidate.eigvals, grad_tol):
                if best_result is None or candidate.energy < best_result.energy:
                    best_result = candidate
        if best_result is not None:
            return best_result
    return SaddleResult(
        positions=positions,
        energy=float(energy),
        index=index,
        eigvals=eigvals,
        max_grad=max_grad,
        label=label,
        iterations=len(history),
        history=history,
    )


def sweep_reaction(
    model: BarHingeModel,
    start: np.ndarray,
    *,
    anchor_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    reaction: ReactionCoordinate,
    h_values: Sequence[float],
    dump_positions: bool = False,
) -> tuple[list[dict[str, Any]], list[np.ndarray]]:
    seed = np.asarray(start, dtype=float).copy()
    rows: list[dict[str, Any]] = []
    states: list[np.ndarray] = []
    previous: np.ndarray | None = None
    previous_energy: float | None = None
    previous_branch: str | None = None
    arc_length = 0.0
    shortest = shortest_bar_length(model)
    for idx, h_value in enumerate(h_values):
        solved = solve_at_reaction(
            model,
            seed,
            anchor_nodes=anchor_nodes,
            fixed_components=fixed_components,
            reaction=reaction,
            h_value=float(h_value),
        )
        seed = solved.positions
        bid = branch_id(model, seed)
        step_norm = 0.0 if previous is None else float(np.linalg.norm(seed - previous))
        step_rms = 0.0 if previous is None else _rms(seed, previous)
        arc_length += step_norm
        energy_drop = 0.0 if previous_energy is None else max(0.0, previous_energy - solved.energy)
        branch_changed = bool(previous_branch is not None and bid != previous_branch)
        _energy_check, full_grad, _unused_hessian = energy_gradient_hessian(
            model,
            seed,
            include_hessian=False,
        )
        reaction_force = float(sum(full_grad[int(node), reaction.axis] for node in reaction.nodes))
        rows.append(
            {
                "index": int(idx),
                "h": float(h_value),
                "E": float(solved.energy),
                "F": reaction_force,
                "F_constraint": reaction_force,
                "nit": int(solved.iterations),
                "success": bool(solved.success),
                "max_free_grad": float(solved.max_free_grad),
                "branchId": bid,
                "arc_length": float(arc_length),
                "step_norm": float(step_norm),
                "step_rms": float(step_rms),
                "energy_drop_from_prev": float(energy_drop),
                "branch_changed": branch_changed,
                "multivalue_jump": bool(branch_changed and step_rms > 0.25 * shortest and energy_drop > 1.0e-8),
            }
        )
        states.append(seed.copy())
        if dump_positions:
            # Self-intersection is a per-state geometry check; only pay for
            # it when positions are actually being dumped (PLAN_self_intersection_contact P1).
            rows[-1]["self_intersections"] = _self_intersection_json(model, seed)
        previous = seed.copy()
        previous_energy = solved.energy
        previous_branch = bid
    h = np.asarray([row["h"] for row in rows], dtype=float)
    e = np.asarray([row["E"] for row in rows], dtype=float)
    if len(rows) >= 2:
        forces = np.gradient(e, h)
        for row, force in zip(rows, forces, strict=True):
            row["F_fd"] = float(force)
        step_values = [float(row["step_rms"]) for row in rows[1:] if float(row["step_rms"]) > EPS]
        median_step = float(np.median(step_values)) if step_values else 0.0
        force_deltas = [
            abs(float(rows[index]["F_constraint"]) - float(rows[index - 1]["F_constraint"]))
            for index in range(1, len(rows))
        ]
        median_force_delta = float(np.median(force_deltas)) if force_deltas else 0.0
        for index in range(1, len(rows)):
            row = rows[index]
            geometry_spike = bool(
                float(row["step_rms"]) > max(8.0 * max(median_step, EPS), 0.05 * shortest)
            )
            force_jump = abs(float(row["F_constraint"]) - float(rows[index - 1]["F_constraint"]))
            force_spike = bool(force_jump > max(10.0 * max(median_force_delta, EPS), 1.0e-5))
            row["geometry_jump"] = geometry_spike
            row["force_jump"] = float(force_jump)
            row["force_jump_spike"] = force_spike
            row["multivalue_jump"] = bool(
                row["multivalue_jump"]
                or (
                    (geometry_spike or force_spike)
                    and (bool(row["branch_changed"]) or float(row["energy_drop_from_prev"]) > 1.0e-8)
                )
            )
    return rows, states


def _sweep_path_diagnostics(
    model: BarHingeModel,
    rows: Sequence[dict[str, Any]],
    states: Sequence[np.ndarray],
    *,
    state_a: np.ndarray,
    state_b: np.ndarray,
    energy_a: float,
    energy_b: float,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    additional_rows: Sequence[dict[str, Any]] = (),
) -> dict[str, Any]:
    """Reject a scalar sweep that did not continuously connect the declared wells."""

    events = [
        {
            "index": int(row["index"]),
            "h": float(row["h"]),
            "branch_changed": bool(row.get("branch_changed")),
            "geometry_jump": bool(row.get("geometry_jump")),
            "force_jump_spike": bool(row.get("force_jump_spike")),
            "step_rms": float(row.get("step_rms", 0.0)),
            "force_jump": float(row.get("force_jump", 0.0)),
            "energy_drop_from_prev": float(row.get("energy_drop_from_prev", 0.0)),
        }
        for row in [*rows, *additional_rows]
        if bool(row.get("multivalue_jump"))
    ]
    rigid_align = _rigid_alignment_cert_mode(
        anchor_nodes=fixed_nodes,
        fixed_components=fixed_components,
    )
    endpoint_rms_to_b = None
    endpoint_branch_matches_b = False
    endpoint_near_b = False
    if states:
        endpoint_rms_to_b = _distance_to_reference(states[-1], state_b, rigid_align=rigid_align)
        endpoint_branch_matches_b = branch_id(model, states[-1]) == branch_id(model, state_b)
        endpoint_near_b = endpoint_rms_to_b <= max(
            0.01 * shortest_bar_length(model),
            0.02 * _distance_to_reference(state_a, state_b, rigid_align=rigid_align),
        )
    peak_energy = max((float(row["E"]) for row in rows), default=-math.inf)
    higher_well = max(float(energy_a), float(energy_b))
    energy_tol = max(1.0e-8, 1.0e-8 * max(abs(energy_a), abs(energy_b), 1.0))
    collapsed_barrier = bool(peak_energy <= higher_well + energy_tol)
    endpoint_connected = bool(endpoint_branch_matches_b or endpoint_near_b)
    reasons: list[str] = []
    if events:
        reasons.append("discontinuous constrained branch (geometry/force/branch jump)")
    if not endpoint_connected:
        reasons.append("sweep endpoint did not reach declared B basin")
    if collapsed_barrier:
        reasons.append("path maximum does not rise above the higher well")
    return {
        "valid": bool(not reasons),
        "branch_jump_detected": bool(events),
        "events": events,
        "endpoint_connected_to_B": endpoint_connected,
        "endpoint_branch_matches_B": endpoint_branch_matches_b,
        "endpoint_near_B": endpoint_near_b,
        "endpoint_rms_to_B": endpoint_rms_to_b,
        "peak_E_abs": None if not math.isfinite(peak_energy) else peak_energy,
        "higher_well_E_abs": higher_well,
        "collapsed_barrier_signature": collapsed_barrier,
        "reasons": reasons,
    }


def _sweep_force_root_candidates(
    rows: Sequence[dict[str, Any]],
    states: Sequence[np.ndarray],
) -> tuple[list[tuple[str, np.ndarray]], list[dict[str, Any]]]:
    """Interpolate constrained states where the exact reaction force crosses zero."""

    if len(rows) != len(states):
        raise ValueError("force-root candidate rows/states length mismatch")
    candidates: list[tuple[str, np.ndarray]] = []
    diagnostics: list[dict[str, Any]] = []
    for index in range(len(rows) - 1):
        left_force = float(rows[index].get("F_constraint", rows[index].get("F", math.nan)))
        right_force = float(rows[index + 1].get("F_constraint", rows[index + 1].get("F", math.nan)))
        if not math.isfinite(left_force) or not math.isfinite(right_force):
            continue
        if left_force == 0.0:
            alpha = 0.0
        elif right_force == 0.0:
            alpha = 1.0
        elif left_force * right_force < 0.0:
            alpha = abs(left_force) / (abs(left_force) + abs(right_force))
        else:
            continue
        seed = (1.0 - alpha) * np.asarray(states[index], dtype=float) + alpha * np.asarray(states[index + 1], dtype=float)
        label = f"force_root_{index}_{index + 1}"
        candidates.append((label, seed))
        diagnostics.append(
            {
                "label": label,
                "left_index": int(index),
                "right_index": int(index + 1),
                "left_F_constraint": left_force,
                "right_F_constraint": right_force,
                "alpha": float(alpha),
                "h": float((1.0 - alpha) * float(rows[index]["h"]) + alpha * float(rows[index + 1]["h"])),
                "seed_role": "constrained_force_root",
            }
        )
    return candidates, diagnostics


def _peak_row(rows: Sequence[dict[str, Any]], baseline: float) -> dict[str, Any]:
    idx = int(max(range(len(rows)), key=lambda i: float(rows[i]["E"])))
    row = rows[idx]
    peak = {"index": idx, "h": float(row["h"]), "E_rel": float(row["E"] - baseline)}
    if "arc_length" in row:
        peak["arc_length"] = float(row["arc_length"])
    if "reaction_h" in row:
        peak["reaction_h"] = float(row["reaction_h"])
    return peak


def _release_hold(
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    anchor_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    state_a: np.ndarray,
    state_b: np.ndarray,
    reaction: ReactionCoordinate,
) -> dict[str, Any]:
    solved = solve_constrained(
        model,
        positions,
        fixed_nodes=anchor_nodes,
        fixed_components=fixed_components,
        maxiter=CERTIFY_MAXITER,
    )
    rigid_align = _rigid_alignment_cert_mode(anchor_nodes=anchor_nodes, fixed_components=fixed_components)
    drift = _max_drift(solved.positions, positions, rigid_align=rigid_align)
    threshold = 0.01 * shortest_bar_length(model)
    nearest = (
        "A"
        if _distance_to_reference(solved.positions, state_a, rigid_align=rigid_align)
        <= _distance_to_reference(solved.positions, state_b, rigid_align=rigid_align)
        else "B"
    )
    return {
        "drift": drift,
        "threshold": threshold,
        "nearest": nearest,
        "ok": bool(drift <= threshold and nearest == "B"),
        "reaction_h": reaction_value(solved.positions, reaction),
        "E": solved.energy,
        "max_free_grad": solved.max_free_grad,
    }


def _confirmed_saddle(saddle: SaddleResult | None) -> bool:
    return bool(
        saddle is not None
        and saddle.index == 1
        and saddle.label
        in {"confirmed", "confirmed_index1_minmode", "confirmed_index1_arclength", "confirmed_index1_chain"}
    )


def _saddle_json(saddle: SaddleResult | None, baseline: float) -> dict[str, Any]:
    if saddle is None:
        return {
            "E_rel": None,
            "index": None,
            "neg_eigs": [],
            "max_grad": None,
            "label": "upper_bound_only",
        }
    return {
        "E_rel": float(saddle.energy - baseline),
        "index": int(saddle.index),
        "neg_eigs": [float(v) for v in saddle.eigvals if v < -1.0e-5],
        "max_grad": float(saddle.max_grad),
        "label": saddle.label,
        "iterations": int(saddle.iterations),
    }


def _select_saddle_method(requested: str, reaction: ReactionCoordinate) -> str:
    if requested not in {"auto", "sweep", "minmode", "arclength", "chain"}:
        raise ValueError(f"unknown saddle method: {requested}")
    return requested


def minmode_saddle_search(
    model: BarHingeModel,
    state_a: np.ndarray,
    state_b: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
    baseline: float,
    alphas: Sequence[float] = DEFAULT_MINMODE_ALPHAS,
    grad_tol: float = 1.0e-4,
    maxiter: int = 80,
    trust_radius: float = 2.0,
    external_seeds: Sequence[tuple[str, np.ndarray]] = (),
    progress: ProgressCallback | None = None,
) -> tuple[SaddleResult | None, list[dict[str, Any]], list[dict[str, Any]], list[np.ndarray]]:
    """Find an index-1 stationary point from full-coordinate A->B seeds.

    This is a productionized version of the Phase1 hidden-DOF probe: it is a
    local min-mode/index-1 search connected to A, not a minimum-energy-path
    guarantee.
    """

    a = np.asarray(state_a, dtype=float)
    b = np.asarray(state_b, dtype=float)
    linear_rows: list[dict[str, Any]] = []
    attempts: list[dict[str, Any]] = []
    states: list[np.ndarray] = []
    best_confirmed: SaddleResult | None = None
    best_fallback: SaddleResult | None = None
    candidates: list[tuple[str, float | None, np.ndarray]] = [
        (str(source), None, np.asarray(seed, dtype=float).copy())
        for source, seed in external_seeds
    ]
    candidates.extend(
        (
            f"chord_alpha_{float(alpha):.6g}",
            float(alpha),
            (1.0 - float(alpha)) * a + float(alpha) * b,
        )
        for alpha in alphas
    )
    total_iterations = max(1, len(candidates) * int(maxiter))

    for alpha in alphas:
        start = (1.0 - float(alpha)) * a + float(alpha) * b
        start_energy = float(energy_gradient_hessian(model, start, include_hessian=False)[0])
        linear_rows.append(
            {
                "alpha": float(alpha),
                "E_abs": start_energy,
                "E_rel": float(start_energy - baseline),
            }
        )

    global_iteration = 0
    for attempt_index, (seed_source, alpha, start) in enumerate(candidates):
        start_energy = float(energy_gradient_hessian(model, start, include_hessian=False)[0])

        def on_iteration(local_step: int, _local_total: int, energy: float, max_grad: float) -> None:
            nonlocal global_iteration
            global_iteration = (attempt_index * int(maxiter)) + int(local_step)
            _emit_progress(
                progress,
                "saddle_search",
                global_iteration,
                total_iterations,
                global_iteration / total_iterations,
                (
                    f"min-mode {seed_source} iter {int(local_step)}/{int(maxiter)}"
                    if alpha is None
                    else f"min-mode alpha {float(alpha):.3f} iter {int(local_step)}/{int(maxiter)}"
                ),
            )

        saddle = newton_polish_saddle(
            model,
            start,
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
            grad_tol=grad_tol,
            maxiter=maxiter,
            trust_radius=trust_radius,
            iteration_callback=on_iteration,
        )
        if saddle.label == "confirmed" and saddle.index == 1:
            saddle = replace(saddle, label="confirmed_index1_minmode")
        elif saddle.label == "upper_bound_only":
            saddle = replace(saddle, label="upper_bound_only_minmode")

        row = {
            "alpha": None if alpha is None else float(alpha),
            "seed_source": seed_source,
            "seed_role": "external_saddle_seed" if alpha is None else "chord_seed",
            "start_E_rel": float(start_energy - baseline),
            "saddle_E_rel": float(saddle.energy - baseline),
            "index": int(saddle.index),
            "max_grad": float(saddle.max_grad),
            "label": saddle.label,
            "iterations": int(saddle.iterations),
            "neg_eigs": [float(v) for v in saddle.eigvals if v < -1.0e-5],
        }
        attempts.append(row)
        states.append(saddle.positions.copy())

        if _confirmed_saddle(saddle):
            if best_confirmed is None or saddle.energy < best_confirmed.energy:
                best_confirmed = saddle
            if alpha is None:
                # Dynamic/path-derived candidates are ranked by the caller.  Once
                # one has certified index 1, avoid spending minutes polishing the
                # remaining snapshots from the same trajectory.
                break
        if best_fallback is None or (saddle.max_grad, saddle.energy) < (best_fallback.max_grad, best_fallback.energy):
            best_fallback = saddle

    if global_iteration < total_iterations:
        _emit_progress(
            progress,
            "saddle_search",
            global_iteration,
            total_iterations,
            global_iteration / total_iterations,
            "min-mode search complete",
        )
    return best_confirmed or best_fallback, linear_rows, attempts, states


def nlsmgd(step: int, iteration: int, dup: np.ndarray, dur: np.ndarray, cmp: float, state: MgdcmController) -> float:
    """Direct NumPy port of MERLIN's nlsmgd.m load-factor update."""

    dup = np.asarray(dup, dtype=float)
    dur = np.asarray(dur, dtype=float)
    if iteration == 1:
        dup_norm2 = float(np.dot(dup, dup))
        if dup_norm2 <= EPS:
            raise np.linalg.LinAlgError("MGDCM predictor direction is singular")
        if step == 1 or state.dupp1 is None or state.numgsp is None:
            state.sinal = 1.0 if dup_norm2 >= 0.0 else -1.0
            dlambda = float(cmp)
            state.numgsp = dup_norm2
        else:
            sign = float(np.sign(np.dot(state.dupp1, dup)))
            if sign == 0.0:
                sign = 1.0
            state.sinal *= sign
            gsp = float(state.numgsp) / dup_norm2
            dlambda = float(state.sinal) * float(cmp) * math.sqrt(max(gsp, 0.0))
        state.dupp1 = dup.copy()
        state.dupc1 = dup.copy()
        return float(dlambda)

    if state.dupc1 is None:
        raise np.linalg.LinAlgError("MGDCM corrector called before predictor")
    denom = float(np.dot(state.dupc1, dup))
    if abs(denom) <= EPS:
        raise np.linalg.LinAlgError("MGDCM corrector denominator is singular")
    return float(-np.dot(state.dupc1, dur) / denom)


def _solve_linear_system(matrix: np.ndarray, rhs: np.ndarray) -> np.ndarray:
    try:
        return np.linalg.solve(matrix, rhs)
    except np.linalg.LinAlgError:
        return np.linalg.lstsq(matrix, rhs, rcond=None)[0]


def mgdcm_path(
    model: BarHingeModel,
    start_a: np.ndarray,
    target_b: np.ndarray,
    fixed_nodes: Sequence[int],
    *,
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
    baseline: float,
    reaction: ReactionCoordinate,
    initial_load_factor: float = DEFAULT_ARCLENGTH_INITIAL_LOAD,
    max_icr: int = DEFAULT_ARCLENGTH_MAXICR,
    tol: float = 1.0e-6,
    maxiter: int = 50,
    progress: ProgressCallback | None = None,
    dump_positions: bool = False,
) -> tuple[list[dict[str, Any]], list[np.ndarray], list[dict[str, Any]], dict[str, Any]]:
    """MERLIN PathAnalysis force-control loop using this model's K and IF.

    The external load vector is the normalized A->B displacement direction on
    free DOFs, as requested for hidden-DOF A/B jobs.  Rows use `h` as the
    dimensionless projection along that direction so existing graph code can
    consume them without a second x-axis contract.
    """

    mask = _free_mask(model, fixed_nodes, fixed_components)
    free = mask.ravel()
    start = np.asarray(start_a, dtype=float).copy()
    target = np.asarray(target_b, dtype=float)
    start_flat = start.ravel()
    target_delta = target.ravel() - start_flat
    target_norm = float(np.linalg.norm(target_delta[free]))
    if target_norm <= EPS:
        raise ValueError("arclength target_B does not move any free DOF from start_A")
    target_energy = float(energy_gradient_hessian(model, target, include_hessian=False)[0])
    target_energy_rel = float(target_energy - baseline)
    start_branch = branch_id(model, start)
    target_branch = branch_id(model, target)
    use_branch_basin = bool(target_branch != start_branch)
    b_near_threshold = max(0.02 * target_norm / math.sqrt(max(1, model.node_count)), 0.01 * shortest_bar_length(model))

    load = np.zeros(start_flat.shape, dtype=float)
    load[free] = target_delta[free] / target_norm
    rows: list[dict[str, Any]] = []
    seed_rows: list[dict[str, Any]] = []
    states: list[np.ndarray] = []
    positions = start.copy()
    lmd = 0.0
    b_lambda = float(initial_load_factor)
    controller = MgdcmController()
    base_max_icr = max(1, int(max_icr))
    descent_hard_cap = min(120, max(base_max_icr + 30, int(math.ceil(base_max_icr * 1.5))))
    accepted = 0
    attempts = 0
    max_attempts = max(4, descent_hard_cap * 4)
    arc_length = 0.0
    previous = positions.copy()
    previous_energy = float(energy_gradient_hessian(model, positions, include_hessian=False)[0])
    previous_branch = branch_id(model, positions)
    stop_reason = "max_icr"
    energy_decreased_after_peak = False
    lambda_limit_detected = False
    b_branch_reached = False
    b_near_reached = False
    target_energy_crossed = False
    descent_phase = False
    descent_phase_entered_index: int | None = None
    descent_phase_entered_energy_rel: float | None = None
    descent_phase_entered_lambda: float | None = None
    descent_steps = 0
    second_barrier_hint = False
    target_energy_descended_crossed = False
    release_probe_count = 0
    release_probe_hit_index: int | None = None
    release_probe_hit_E_rel: float | None = None
    release_probe_hit_branch: str | None = None
    turning_point_index: int | None = None
    turning_point_energy_rel: float | None = None
    turning_point_lambda: float | None = None
    peak_energy_rel_seen = float(previous_energy - baseline)
    peak_index_seen = -1

    while attempts < max_attempts:
        if accepted >= base_max_icr:
            if descent_phase and not (b_branch_reached or b_near_reached or target_energy_descended_crossed):
                if accepted >= descent_hard_cap:
                    stop_reason = "descent_hard_cap"
                    break
            else:
                stop_reason = "max_icr"
                break
        attempts += 1
        saved_positions = positions.copy()
        saved_lmd = float(lmd)
        saved_controller = MgdcmController(
            sinal=controller.sinal,
            dupp1=None if controller.dupp1 is None else controller.dupp1.copy(),
            dupc1=None if controller.dupc1 is None else controller.dupc1.copy(),
            numgsp=controller.numgsp,
        )
        iteration = 0
        err = 1.0
        diverged = False
        residual_norm = math.inf
        _emit_progress(
            progress,
            "arclength",
            accepted,
            descent_hard_cap if descent_phase else base_max_icr,
            0.10
            + 0.60
            * min(
                1.0,
                accepted / max(1, descent_hard_cap if descent_phase else base_max_icr),
            ),
            f"MGDCM increment {accepted + 1}/{descent_hard_cap if descent_phase else base_max_icr}",
        )

        while err > float(tol) and iteration < int(maxiter):
            iteration += 1
            energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
            assert hessian is not None
            free_h, free_grad, _shift_meta = _free_hessian_system(
                model,
                positions,
                grad,
                hessian,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            residual = lmd * load - grad.ravel()
            residual_free = residual[free]
            if _shift_meta["rigid_shift"] and free_grad.size == residual_free.size:
                residual_free = lmd * load[free] - free_grad
            mrs = np.column_stack([load[free], residual_free])
            solved = _solve_linear_system(free_h, mrs)
            d_up = solved[:, 0]
            d_ur = solved[:, 1]
            if iteration == 1:
                d_ur = np.zeros_like(d_ur)
            try:
                dlmd = nlsmgd(accepted + 1, iteration, d_up, d_ur, b_lambda, controller)
            except np.linalg.LinAlgError:
                diverged = True
                break
            d_ut = dlmd * d_up + d_ur
            flat = positions.ravel().copy()
            flat[free] += d_ut
            positions = flat.reshape(positions.shape)
            lmd += dlmd
            err = float(np.linalg.norm(d_ut))
            residual_norm = float(np.max(np.abs(residual[free]))) if np.any(free) else 0.0
            if not math.isfinite(err) or err > 1.0e8:
                diverged = True
                break

        if diverged or iteration > 15:
            b_lambda *= 0.5
            positions = saved_positions
            lmd = saved_lmd
            controller = saved_controller
            if b_lambda <= 1.0e-6:
                break
            continue

        if iteration < 3:
            b_lambda *= 1.5

        accepted += 1
        energy, grad, hessian = energy_gradient_hessian(model, positions, include_hessian=True)
        assert hessian is not None
        free_h, free_grad, _shift_meta = _free_hessian_system(
            model,
            positions,
            grad,
            hessian,
            mask,
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
        )
        eigvals = np.linalg.eigvalsh(free_h)
        path_alpha = float(np.dot(positions.ravel()[free] - start_flat[free], load[free]) / target_norm)
        step_norm = float(np.linalg.norm(positions - previous))
        arc_length += step_norm
        bid = branch_id(model, positions)
        current_energy_rel = float(energy - baseline)
        previous_energy_rel = float(previous_energy - baseline)
        energy_drop = max(0.0, previous_energy - float(energy))
        energy_decreased = bool(float(energy) < previous_energy - 1.0e-8)
        peak_drop_tol = max(1.0e-8, 1.0e-6 * max(1.0, abs(peak_energy_rel_seen)))
        dropped_from_seen_peak = bool(
            peak_index_seen >= 0
            and current_energy_rel < peak_energy_rel_seen - peak_drop_tol
            and int(accepted - 1) > peak_index_seen
        )
        lambda_decreased = bool(rows and float(lmd) < float(rows[-1]["lambda"]) - 1.0e-10)
        rms_to_b = _rms(positions, target)
        aligned_rms_to_b = _umeyama_aligned_rms(positions, target)
        branch_matches_b = bool(use_branch_basin and bid == target_branch)
        near_b = bool(aligned_rms_to_b <= b_near_threshold)
        will_enter_descent = bool((energy_decreased or dropped_from_seen_peak) and not descent_phase)
        will_be_descent = bool(descent_phase or will_enter_descent)
        climbs_to_target_energy = bool(target_energy_rel >= 0.0 and current_energy_rel >= target_energy_rel)
        descends_to_target_energy = bool(
            will_be_descent
            and (
                previous_energy_rel >= target_energy_rel >= current_energy_rel
                or (target_energy_rel <= 0.0 and current_energy_rel <= target_energy_rel)
            )
        )
        crosses_target_energy = bool(climbs_to_target_energy or descends_to_target_energy)
        if will_enter_descent:
            descent_phase = True
            energy_decreased_after_peak = True
            descent_phase_entered_index = int(accepted - 1)
            descent_phase_entered_energy_rel = current_energy_rel
            descent_phase_entered_lambda = float(lmd)
        elif descent_phase and not energy_decreased and float(energy) > previous_energy + 1.0e-8:
            second_barrier_hint = True
        if descent_phase:
            descent_steps += 1
        lambda_limit_detected = bool(lambda_limit_detected or lambda_decreased)
        if lambda_decreased and turning_point_index is None:
            turning_point_index = int(accepted - 1)
            turning_point_energy_rel = current_energy_rel
            turning_point_lambda = float(lmd)
        b_branch_reached = bool(b_branch_reached or branch_matches_b)
        b_near_reached = bool(b_near_reached or near_b)
        target_energy_crossed = bool(target_energy_crossed or crosses_target_energy)
        target_energy_descended_crossed = bool(target_energy_descended_crossed or descends_to_target_energy)
        branch_changed = bool(bid != previous_branch)
        shortest = shortest_bar_length(model)
        row = {
            "index": int(accepted - 1),
            "h": path_alpha,
            "path_alpha": path_alpha,
            "reaction_h": reaction_value(positions, reaction),
            "E": float(energy),
            "E_rel": current_energy_rel,
            "F": 0.0,
            "lambda": float(lmd),
            "lambda_delta": float(lmd - saved_lmd),
            "lambda_decreased_from_prev": lambda_decreased,
            "arc_length": float(arc_length),
            "nit": int(iteration),
            "success": bool(not diverged),
            "max_free_grad": float(np.max(np.abs(grad[mask]))) if np.any(mask) else 0.0,
            "max_shifted_grad": float(np.max(np.abs(free_grad))) if free_grad.size else 0.0,
            "max_residual": residual_norm,
            "min_eig": float(np.min(eigvals)) if eigvals.size else None,
            "branchId": bid,
            "branch_matches_B": branch_matches_b,
            "rms_to_B": rms_to_b,
            "aligned_rms_to_B": aligned_rms_to_b,
            "near_B": near_b,
            "target_E_rel": target_energy_rel,
            "target_energy_crossed": crosses_target_energy,
            "target_energy_descended_crossing": descends_to_target_energy,
            "descent_phase": bool(descent_phase),
            "descent_phase_entered": bool(will_enter_descent),
            "second_barrier_hint": bool(second_barrier_hint),
            "step_rms": _rms(positions, previous),
            "energy_drop_from_prev": float(energy_drop),
            "energy_decreased_from_prev": energy_decreased,
            "branch_changed": branch_changed,
            "multivalue_jump": bool(branch_changed and step_norm > 0.25 * shortest and energy_drop > 1.0e-8),
        }
        rows.append(row)
        states.append(positions.copy())

        # The corrected equilibrium path is recorded for the graph; the saddle
        # polish seed is the A->B chord point indicated by the arc-length
        # projection.  This keeps the seed tied to MGDCM progress while avoiding
        # the stable-branch Newton basin that raw corrected points fall into.
        seed_alpha = min(0.3, max(0.075, abs(path_alpha)))
        seed = (1.0 - seed_alpha) * start + seed_alpha * target
        seed_energy = float(energy_gradient_hessian(model, seed, include_hessian=False)[0])
        seed_rows.append(
            {
                "index": int(accepted - 1),
                "source": "mgdcm_projection_chord",
                "path_alpha": path_alpha,
                "alpha": float(seed_alpha),
                "E_abs": seed_energy,
                "E_rel": float(seed_energy - baseline),
            }
        )
        previous = positions.copy()
        previous_energy = float(energy)
        previous_branch = bid
        if current_energy_rel > peak_energy_rel_seen + peak_drop_tol:
            peak_energy_rel_seen = current_energy_rel
            peak_index_seen = int(accepted - 1)
        if branch_matches_b or near_b:
            stop_reason = "B_basin_reached"
            break
        if descends_to_target_energy:
            stop_reason = "target_energy_descended_crossing"
            break
        should_release_probe = False
        if should_release_probe:
            release_probe_count += 1
            released = solve_constrained(
                model,
                positions,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                maxiter=300,
            )
            release_branch = branch_id(model, released.positions)
            release_rms_to_b = _rms(released.positions, target)
            release_aligned_rms_to_b = _umeyama_aligned_rms(released.positions, target)
            release_branch_matches_b = bool(use_branch_basin and release_branch == target_branch)
            release_near_b = bool(release_aligned_rms_to_b <= b_near_threshold)
            if release_branch_matches_b or release_near_b:
                release_energy, release_grad, release_hessian = energy_gradient_hessian(
                    model,
                    released.positions,
                    include_hessian=True,
                )
                assert release_hessian is not None
                release_free_h, release_free_grad, _release_meta = _free_hessian_system(
                    model,
                    released.positions,
                    release_grad,
                    release_hessian,
                    mask,
                    fixed_nodes=fixed_nodes,
                    fixed_components=fixed_components,
                    rigid_shift=rigid_shift,
                )
                release_eigvals = np.linalg.eigvalsh(release_free_h)
                release_row = {
                    "index": int(len(rows)),
                    "h": float(
                        np.dot(released.positions.ravel()[free] - start_flat[free], load[free])
                        / target_norm
                    ),
                    "path_alpha": float(
                        np.dot(released.positions.ravel()[free] - start_flat[free], load[free])
                        / target_norm
                    ),
                    "reaction_h": reaction_value(released.positions, reaction),
                    "E": float(release_energy),
                    "E_rel": float(release_energy - baseline),
                    "F": 0.0,
                    "lambda": 0.0,
                    "lambda_delta": float(-lmd),
                    "lambda_decreased_from_prev": bool(lmd > 0.0),
                    "arc_length": float(arc_length + np.linalg.norm(released.positions - positions)),
                    "nit": int(released.iterations),
                    "success": bool(released.success),
                    "max_free_grad": float(np.max(np.abs(release_grad[mask]))) if np.any(mask) else 0.0,
                    "max_shifted_grad": float(np.max(np.abs(release_free_grad))) if release_free_grad.size else 0.0,
                    "max_residual": 0.0,
                    "min_eig": float(np.min(release_eigvals)) if release_eigvals.size else None,
                    "branchId": release_branch,
                    "branch_matches_B": release_branch_matches_b,
                    "rms_to_B": release_rms_to_b,
                    "aligned_rms_to_B": release_aligned_rms_to_b,
                    "near_B": release_near_b,
                    "target_E_rel": target_energy_rel,
                    "target_energy_crossed": bool(float(release_energy - baseline) <= target_energy_rel + 1.0e-8),
                    "target_energy_descended_crossing": bool(
                        float(release_energy - baseline) <= target_energy_rel + 1.0e-8
                    ),
                    "descent_phase": True,
                    "descent_phase_entered": False,
                    "second_barrier_hint": bool(second_barrier_hint),
                    "step_rms": _rms(released.positions, positions),
                    "energy_drop_from_prev": max(0.0, float(energy) - float(release_energy)),
                    "energy_decreased_from_prev": bool(float(release_energy) < float(energy) - 1.0e-8),
                    "branch_changed": bool(release_branch != bid),
                    "multivalue_jump": False,
                    "release_probe": True,
                    "release_probe_source_index": int(accepted - 1),
                }
                rows.append(release_row)
                states.append(released.positions.copy())
                b_branch_reached = bool(b_branch_reached or release_branch_matches_b)
                b_near_reached = bool(b_near_reached or release_near_b)
                target_energy_crossed = bool(
                    target_energy_crossed or release_row["target_energy_crossed"]
                )
                target_energy_descended_crossed = bool(
                    target_energy_descended_crossed
                    or release_row["target_energy_descended_crossing"]
                )
                release_probe_hit_index = int(accepted - 1)
                release_probe_hit_E_rel = current_energy_rel
                release_probe_hit_branch = release_branch
                stop_reason = "B_basin_release_probe"
                break

    append_target_endpoint = bool(
        target_energy_descended_crossed
        or (target_energy_rel >= 0.0 and target_energy_crossed)
    )
    if rows and append_target_endpoint and not b_branch_reached:
        energy, grad, hessian = energy_gradient_hessian(model, target, include_hessian=True)
        assert hessian is not None
        free_h, free_grad, _shift_meta = _free_hessian_system(
            model,
            target,
            grad,
            hessian,
            mask,
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
        )
        eigvals = np.linalg.eigvalsh(free_h)
        row = {
            "index": int(len(rows)),
            "h": 1.0,
            "path_alpha": 1.0,
            "reaction_h": reaction_value(target, reaction),
            "E": float(energy),
            "E_rel": float(energy - baseline),
            "F": 0.0,
            "lambda": float(rows[-1]["lambda"]),
            "lambda_delta": 0.0,
            "lambda_decreased_from_prev": False,
            "arc_length": float(arc_length + np.linalg.norm(target - positions)),
            "nit": 0,
            "success": True,
            "max_free_grad": float(np.max(np.abs(grad[mask]))) if np.any(mask) else 0.0,
            "max_shifted_grad": float(np.max(np.abs(free_grad))) if free_grad.size else 0.0,
            "max_residual": 0.0,
            "min_eig": float(np.min(eigvals)) if eigvals.size else None,
            "branchId": target_branch,
            "branch_matches_B": True,
            "rms_to_B": 0.0,
            "aligned_rms_to_B": 0.0,
            "near_B": True,
            "target_E_rel": target_energy_rel,
            "target_energy_crossed": True,
            "target_energy_descended_crossing": True,
            "descent_phase": True,
            "descent_phase_entered": False,
            "second_barrier_hint": bool(second_barrier_hint),
            "step_rms": _rms(target, positions),
            "energy_drop_from_prev": max(0.0, float(rows[-1]["E"]) - float(energy)),
            "energy_decreased_from_prev": bool(float(energy) < float(rows[-1]["E"]) - 1.0e-8),
            "branch_changed": False,
            "multivalue_jump": False,
            "endpoint_append": True,
        }
        rows.append(row)
        states.append(target.copy())
        b_branch_reached = True
        b_near_reached = True
        stop_reason = "B_basin_reached"

    if rows:
        h = np.asarray([row["h"] for row in rows], dtype=float)
        e = np.asarray([row["E"] for row in rows], dtype=float)
        if len(rows) >= 2 and len(set(float(v) for v in h)) > 1:
            forces = np.gradient(e, h)
        else:
            forces = np.zeros(len(rows), dtype=float)
        for row, force in zip(rows, forces, strict=True):
            row["F"] = float(force)
    if attempts >= max_attempts and stop_reason == "max_icr":
        stop_reason = "max_attempts"
    if rows:
        peak_index = int(max(range(len(rows)), key=lambda i: float(rows[i]["E_rel"])))
        peak_row = rows[peak_index]
        final_row = rows[-1]
        path_status = {
            "stop_reason": stop_reason,
            "accepted_steps": int(len(rows)),
            "max_icr": base_max_icr,
            "descent_hard_cap": int(descent_hard_cap),
            "descent_steps": int(descent_steps),
            "release_probe_count": int(release_probe_count),
            "release_probe_hit_index": release_probe_hit_index,
            "release_probe_hit_E_rel": release_probe_hit_E_rel,
            "release_probe_hit_branchId": release_probe_hit_branch,
            "target_E_rel": target_energy_rel,
            "start_branchId": start_branch,
            "target_branchId": target_branch,
            "branch_basin_enabled": use_branch_basin,
            "target_energy_crossed": bool(target_energy_crossed),
            "target_energy_descended_crossing": bool(any(row.get("target_energy_descended_crossing") for row in rows)),
            "descent_phase_entered": bool(descent_phase_entered_index is not None),
            "descent_phase_entered_index": descent_phase_entered_index,
            "descent_phase_entered_E_rel": descent_phase_entered_energy_rel,
            "descent_phase_entered_lambda": descent_phase_entered_lambda,
            "energy_decreased_after_peak": bool(energy_decreased_after_peak),
            "second_barrier_hint": bool(second_barrier_hint),
            "lambda_limit_detected": bool(lambda_limit_detected),
            "turning_point_index": turning_point_index,
            "turning_point_E_rel": turning_point_energy_rel,
            "turning_point_lambda": turning_point_lambda,
            "B_branch_reached": bool(b_branch_reached),
            "B_near_reached": bool(b_near_reached),
            "peak_index": peak_index,
            "peak_E_rel": float(peak_row["E_rel"]),
            "peak_lambda": float(peak_row["lambda"]),
            "peak_h": float(peak_row["h"]),
            "final_E_rel": float(final_row["E_rel"]),
            "final_lambda": float(final_row["lambda"]),
            "final_h": float(final_row["h"]),
        }
    else:
        path_status = {
            "stop_reason": "no_rows",
            "accepted_steps": 0,
            "max_icr": base_max_icr,
            "descent_hard_cap": int(descent_hard_cap),
            "descent_steps": 0,
            "release_probe_count": 0,
            "release_probe_hit_index": None,
            "release_probe_hit_E_rel": None,
            "release_probe_hit_branchId": None,
            "target_E_rel": target_energy_rel,
            "start_branchId": start_branch,
            "target_branchId": target_branch,
            "branch_basin_enabled": use_branch_basin,
            "target_energy_crossed": False,
            "target_energy_descended_crossing": False,
            "descent_phase_entered": False,
            "descent_phase_entered_index": None,
            "descent_phase_entered_E_rel": None,
            "descent_phase_entered_lambda": None,
            "energy_decreased_after_peak": False,
            "second_barrier_hint": False,
            "lambda_limit_detected": False,
            "turning_point_index": None,
            "turning_point_E_rel": None,
            "turning_point_lambda": None,
            "B_branch_reached": False,
            "B_near_reached": False,
            "peak_index": None,
            "peak_E_rel": None,
            "peak_lambda": None,
            "peak_h": None,
            "final_E_rel": None,
            "final_lambda": None,
            "final_h": None,
        }
    return rows, states, seed_rows, path_status


def arclength_saddle_search(
    model: BarHingeModel,
    state_a: np.ndarray,
    state_b: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
    baseline: float,
    reaction: ReactionCoordinate,
    initial_load_factor: float = DEFAULT_ARCLENGTH_INITIAL_LOAD,
    max_icr: int = DEFAULT_ARCLENGTH_MAXICR,
    progress: ProgressCallback | None = None,
    dump_positions: bool = False,
) -> tuple[SaddleResult | None, list[dict[str, Any]], list[dict[str, Any]], list[np.ndarray], dict[str, Any]]:
    path_fixed_nodes = tuple(fixed_nodes)
    path_fixed_components = tuple(fixed_components)
    path_rigid_shift = rigid_shift
    path_gauge_mode = "analysis_gauge"
    path_state_a = np.asarray(state_a, dtype=float).copy()
    path_state_b = np.asarray(state_b, dtype=float).copy()
    if (
        bool(rigid_shift)
        and not tuple(fixed_nodes)
        and not tuple(fixed_components)
        and model.node_count >= 3
    ):
        path_fixed_components = _gauge_321_components(model, state_a)
        path_rigid_shift = False
        path_gauge_mode = "pin_321_path_for_anchor_free_projection"
        path_state_b = _rigid_align_to_components(path_state_b, path_fixed_components)
    rows, states, seed_rows, path_status = mgdcm_path(
        model,
        path_state_a,
        path_state_b,
        path_fixed_nodes,
        fixed_components=path_fixed_components,
        rigid_shift=path_rigid_shift,
        baseline=baseline,
        reaction=reaction,
        initial_load_factor=initial_load_factor,
        max_icr=max_icr,
        progress=progress,
        dump_positions=dump_positions,
    )
    path_status["path_gauge_mode"] = path_gauge_mode
    path_status["path_fixed_nodes"] = list(path_fixed_nodes)
    path_status["path_fixed_components"] = [
        {"node": int(node), "axis": int(axis), "value": float(value)}
        for node, axis, value in path_fixed_components
    ]
    attempts: list[dict[str, Any]] = []
    best_confirmed: SaddleResult | None = None
    best_confirmed_above_target: SaddleResult | None = None
    if not rows:
        return None, rows, attempts, states, path_status

    peak_index = int(path_status["peak_index"])
    state_list = states if states else []
    peak_state = state_list[peak_index] if peak_index < len(state_list) else None
    if peak_state is None:
        # dump_positions=False keeps states empty; reconstruct by running once
        # with positions only when needed is not worth the complexity, so keep
        # mgdcm_path states populated for arclength_saddle_search.
        raise ValueError("arclength path did not retain peak state")

    def path_upper_bound() -> SaddleResult:
        energy, grad, hessian = energy_gradient_hessian(model, peak_state, include_hessian=True)
        assert hessian is not None
        mask = _free_mask(model, path_fixed_nodes, path_fixed_components)
        free_h, free_grad, _shift_meta = _free_hessian_system(
            model,
            peak_state,
            grad,
            hessian,
            mask,
            fixed_nodes=path_fixed_nodes,
            fixed_components=path_fixed_components,
            rigid_shift=path_rigid_shift,
        )
        eigvals = np.linalg.eigvalsh(free_h)
        neg_tol = _negative_eig_tol(eigvals)
        max_grad = float(np.max(np.abs(free_grad))) if free_grad.size else 0.0
        return SaddleResult(
            positions=peak_state.copy(),
            energy=float(energy),
            index=int(np.sum(eigvals < -neg_tol)),
            eigvals=eigvals,
            max_grad=max_grad,
            label="upper_bound_only_arclength_pathmax",
            iterations=0,
            history=[
                {
                    "iteration": 0.0,
                    "E": float(energy),
                    "max_grad": max_grad,
                    "path_peak_index": float(peak_index),
                }
            ],
        )

    path_peak_row = rows[peak_index]
    raw_seed_index = path_status.get("turning_point_index")
    seed_index = peak_index if raw_seed_index is None else int(raw_seed_index)
    if seed_index < 0 or seed_index >= len(rows):
        seed_index = peak_index
    candidate_indices: list[tuple[int, str]] = []
    target_rel = path_status.get("target_E_rel")
    if target_rel is not None:
        crossed = [
            index
            for index, row in enumerate(rows)
            if bool(row.get("target_energy_crossed")) and bool(row.get("descent_phase"))
        ]
        if crossed:
            target_index = min(crossed, key=lambda idx: abs(float(rows[idx]["E_rel"]) - float(target_rel)))
            candidate_indices.append((target_index, "mgdcm_target_descent"))
    if all(seed_index != existing for existing, _source in candidate_indices):
        candidate_indices.append((seed_index, "mgdcm_limit_point" if seed_index != peak_index else "mgdcm_path_max"))
    if peak_index != seed_index and all(peak_index != existing for existing, _source in candidate_indices):
        candidate_indices.append((peak_index, "mgdcm_path_max"))
    candidates: list[tuple[dict[str, Any], np.ndarray]] = []
    for candidate_index, source in candidate_indices:
        row = rows[candidate_index]
        candidates.append(
            (
                {
                    "index": int(candidate_index),
                    "source": source,
                    "path_alpha": float(row["path_alpha"]),
                    "alpha": None,
                    "E_abs": float(row["E"]),
                    "E_rel": float(row["E_rel"]),
                },
                state_list[candidate_index].copy(),
            )
        )

    # Chord projection caused the hard rest=0.55 case to jump to E_rel~11000.
    # Keep it only as a final fallback when its energy is commensurate with the
    # actual MGDCM path peak.
    safe_chord_ceiling = max(float(path_peak_row["E_rel"]) * 2.0, float(path_peak_row["E_rel"]) + 100.0)

    chord_alpha_keys: set[float] = set()

    def append_chord_candidate(row: dict[str, Any]) -> bool:
        alpha = float(row["alpha"])
        key = round(alpha, 12)
        if key in chord_alpha_keys:
            return False
        chord_alpha_keys.add(key)
        if float(row["E_rel"]) > safe_chord_ceiling:
            attempts.append(
                {
                    "alpha": alpha,
                    "path_alpha": float(row["path_alpha"]),
                    "seed_source": row["source"],
                    "start_E_rel": float(row["E_rel"]),
                    "label": "skipped_unsafe_chord_seed",
                    "safe_chord_ceiling": safe_chord_ceiling,
                }
            )
            return False
        seed = (1.0 - alpha) * path_state_a + alpha * path_state_b
        candidates.append((row, seed))
        return True

    uphill_chord_rows: list[dict[str, Any]] = []
    if target_rel is not None and float(target_rel) > 0.0:
        # When the continuation starts from the lower-energy endpoint, the
        # physical saddle can sit on the target side of the A/B chord.  The
        # path projection seed below clamps to alpha<=0.3, which is correct for
        # the high-to-low Miura run but misses the reverse low-to-high run.
        # Keep these as a fallback so existing cases that already have a
        # confirmed above-target saddle do not pay for extra polishing.
        for alpha in (0.75, 0.8):
            seed = (1.0 - alpha) * path_state_a + alpha * path_state_b
            seed_energy = float(energy_gradient_hessian(model, seed, include_hessian=False)[0])
            uphill_chord_rows.append(
                {
                    "index": None,
                    "source": "mgdcm_uphill_chord",
                    "path_alpha": float(alpha),
                    "alpha": float(alpha),
                    "E_abs": seed_energy,
                    "E_rel": float(seed_energy - baseline),
                }
            )

    for row in sorted(seed_rows, key=lambda item: float(item["E_rel"]), reverse=True):
        if append_chord_candidate(row):
            break

    fallback_appended = False
    index = 0
    while index < len(candidates):
        row, seed = candidates[index]
        total = max(1, len(candidates))
        alpha_value = row.get("alpha")
        _emit_progress(
            progress,
            "refine",
            index,
            total,
            0.72 + 0.16 * index / total,
            f"polishing arclength seed {index + 1}/{total}",
        )
        try:
            seed_energy, seed_grad, seed_hessian = energy_gradient_hessian(model, seed, include_hessian=True)
            assert seed_hessian is not None
            seed_mask = _free_mask(model, path_fixed_nodes, path_fixed_components)
            seed_free_h, seed_free_grad, _seed_meta = _free_hessian_system(
                model,
                seed,
                seed_grad,
                seed_hessian,
                seed_mask,
                fixed_nodes=path_fixed_nodes,
                fixed_components=path_fixed_components,
                rigid_shift=path_rigid_shift,
            )
            seed_eigvals = np.linalg.eigvalsh(seed_free_h)
            seed_index_count = int(np.sum(seed_eigvals < -_negative_eig_tol(seed_eigvals)))
            seed_max_grad = float(np.max(np.abs(seed_free_grad))) if seed_free_grad.size else 0.0
            if seed_index_count == 1 and seed_max_grad <= _effective_grad_tol(model, seed_eigvals, 1.0e-4):
                saddle = SaddleResult(
                    positions=seed.copy(),
                    energy=float(seed_energy),
                    index=seed_index_count,
                    eigvals=seed_eigvals,
                    max_grad=seed_max_grad,
                    label="confirmed",
                    iterations=0,
                    history=[
                        {
                            "iteration": 0.0,
                            "E": float(seed_energy),
                            "max_grad": seed_max_grad,
                            "accepted_mgdcm_seed": 1.0,
                        }
                    ],
                )
            else:
                saddle = newton_polish_saddle(
                    model,
                    seed,
                    fixed_nodes=path_fixed_nodes,
                    fixed_components=path_fixed_components,
                    rigid_shift=path_rigid_shift,
                    grad_tol=1.0e-4,
                    maxiter=12,
                    trust_radius=2.0,
                )
        except Exception as exc:
            attempts.append(
                {
                    "alpha": None if alpha_value is None else float(alpha_value),
                    "seed_source": row["source"],
                    "start_E_rel": float(row["E_rel"]),
                    "label": "error",
                    "error_type": type(exc).__name__,
                    "error_message": str(exc),
                }
            )
            index += 1
            if (
                index >= len(candidates)
                and not fallback_appended
                and uphill_chord_rows
                and best_confirmed_above_target is None
            ):
                fallback_appended = True
                for fallback_row in uphill_chord_rows:
                    append_chord_candidate(fallback_row)
            continue
        if saddle.label == "confirmed" and saddle.index == 1:
            saddle = replace(saddle, label="confirmed_index1_arclength")
        elif saddle.label == "upper_bound_only":
            saddle = replace(
                saddle,
                label=(
                    "upper_bound_only_arclength_pathmax_polish"
                    if row["source"] in {"mgdcm_path_max", "mgdcm_limit_point"}
                    else "upper_bound_only_arclength"
                ),
            )
        attempt = {
            "alpha": None if alpha_value is None else float(alpha_value),
            "path_alpha": float(row["path_alpha"]),
            "seed_source": row["source"],
            "start_E_rel": float(row["E_rel"]),
            "saddle_E_rel": float(saddle.energy - baseline),
            "index": int(saddle.index),
            "max_grad": float(saddle.max_grad),
            "label": saddle.label,
            "iterations": int(saddle.iterations),
            "neg_eigs": [float(v) for v in saddle.eigvals if v < -1.0e-5],
        }
        attempts.append(attempt)
        if _confirmed_saddle(saddle):
            saddle_rel = float(saddle.energy - baseline)
            target_rel_value = path_status.get("target_E_rel")
            if target_rel_value is not None and saddle_rel >= float(target_rel_value):
                if best_confirmed_above_target is None or saddle.energy < best_confirmed_above_target.energy:
                    best_confirmed_above_target = saddle
            if best_confirmed is None or saddle.energy < best_confirmed.energy:
                best_confirmed = saddle
        index += 1
        if (
            index >= len(candidates)
            and not fallback_appended
            and uphill_chord_rows
            and best_confirmed_above_target is None
        ):
            fallback_appended = True
            for fallback_row in uphill_chord_rows:
                append_chord_candidate(fallback_row)

    _emit_progress(progress, "refine", total, total, 0.88, "arclength candidates polished")
    return best_confirmed_above_target or best_confirmed or path_upper_bound(), rows, attempts, states, path_status


CHAIN_RANDOM_SEED = 20260709
DEFAULT_CHAIN_IMAGES = 17
DEFAULT_CHAIN_STRING_ITERATIONS = 48
DEFAULT_CHAIN_MAX_MINIMA = 10
CHAIN_ENERGY_WEIGHT_FLOOR = 0.2
CHAIN_CLIMBING_FORCE_TOL = 1.0e-4


def _minimum_record(
    model: BarHingeModel,
    label: str,
    positions: np.ndarray,
    *,
    baseline: float,
    source: str,
) -> dict[str, Any]:
    points = np.asarray(positions, dtype=float).copy()
    energy = float(energy_gradient_hessian(model, points, include_hessian=False)[0])
    return {
        "label": str(label),
        "positions": points,
        "energy": energy,
        "E_rel": float(energy - baseline),
        "branchId": branch_id(model, points),
        "source": source,
    }


def _stationary_json(
    row: dict[str, Any],
    *,
    state_index: int | None = None,
    model: BarHingeModel | None = None,
) -> dict[str, Any]:
    out = {
        "label": str(row["label"]),
        "type": str(row.get("type", "minimum")),
        "E": float(row["energy"]),
        "E_abs": float(row["energy"]),
        "E_rel": float(row["E_rel"]),
        "branchId": str(row.get("branchId", "")),
        "source": str(row.get("source", "")),
    }
    if state_index is not None:
        out["state_index"] = int(state_index)
    if model is not None and "positions" in row:
        out["self_intersections"] = _self_intersection_json(model, row["positions"])
    if "index" in row:
        out["index"] = int(row["index"])
    if "max_grad" in row:
        out["max_grad"] = float(row["max_grad"])
    if "status_label" in row:
        out["status_label"] = str(row["status_label"])
    if "connects" in row:
        out["connects"] = [str(item) for item in row["connects"]]
    if "saddle_label" in row:
        out["saddle_label"] = str(row["saddle_label"])
    if "barrier_fwd" in row:
        out["barrier_fwd"] = float(row["barrier_fwd"])
    if "barrier_rev" in row:
        out["barrier_rev"] = float(row["barrier_rev"])
    if "irc_landed" in row:
        out["irc_landed"] = [str(item) for item in row["irc_landed"]]
    if "alternative_reason" in row:
        out["alternative_reason"] = str(row["alternative_reason"])
    return out


def _free_node_indices(mask: np.ndarray) -> list[int]:
    return [int(index) for index in range(mask.shape[0]) if bool(np.any(mask[index]))]


def _enforce_fixed_seed(seed: np.ndarray, reference: np.ndarray, mask: np.ndarray) -> np.ndarray:
    out = np.asarray(seed, dtype=float).copy()
    out[~mask] = np.asarray(reference, dtype=float)[~mask]
    return out


def _free_gradient_vector(
    model: BarHingeModel,
    positions: np.ndarray,
    grad: np.ndarray,
    mask: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None,
) -> np.ndarray:
    free_grad = np.asarray(grad, dtype=float)[mask].reshape(-1)
    if not _rigid_shift_enabled(
        model,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
    ):
        return free_grad
    basis = rigid_body_basis(positions, mask)
    if basis.shape[1] == 0:
        return free_grad
    projector = np.eye(free_grad.shape[0], dtype=float) - basis @ basis.T
    return projector @ free_grad


def _resample_polyline_images(images: Sequence[np.ndarray], image_count: int) -> list[np.ndarray]:
    source_images = [np.asarray(image, dtype=float).copy() for image in images]
    if len(source_images) <= 2:
        if len(source_images) == int(image_count):
            return [image.copy() for image in source_images]
        if len(source_images) < 2:
            return [image.copy() for image in source_images]
        left, right = source_images[0], source_images[-1]
        return [
            (1.0 - float(alpha)) * left + float(alpha) * right
            for alpha in np.linspace(0.0, 1.0, int(image_count))
        ]
    distances = [0.0]
    for idx in range(1, len(source_images)):
        distances.append(distances[-1] + float(np.linalg.norm(source_images[idx] - source_images[idx - 1])))
    total = distances[-1]
    if total <= EPS:
        return [source_images[0].copy() for _ in range(int(image_count))]
    targets = np.linspace(0.0, total, int(image_count))
    out: list[np.ndarray] = []
    source_index = 0
    for target_s in targets:
        while source_index + 1 < len(distances) and distances[source_index + 1] < target_s:
            source_index += 1
        if source_index + 1 >= len(distances):
            out.append(source_images[-1].copy())
            continue
        left_s = distances[source_index]
        right_s = distances[source_index + 1]
        alpha = 0.0 if right_s <= left_s + EPS else (float(target_s) - left_s) / (right_s - left_s)
        out.append((1.0 - alpha) * source_images[source_index] + alpha * source_images[source_index + 1])
    out[0] = source_images[0].copy()
    out[-1] = source_images[-1].copy()
    return out


def _prepare_initial_path_images(
    model: BarHingeModel,
    candidates: Sequence[tuple[str, np.ndarray]],
    *,
    state_a: np.ndarray,
    state_b: np.ndarray,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    image_count: int,
) -> tuple[list[np.ndarray] | None, dict[str, Any]]:
    """Orient and validate an ordered external A->B path.

    Unlike ``--saddle-seeds``, order is semantic here.  We allow the producer
    to have written B->A, but otherwise preserve the polyline before resampling.
    Endpoints are replaced by the certified wells so the chain cannot silently
    inherit stale or differently relaxed endpoint snapshots.
    """

    if not candidates:
        return None, {
            "provided": False,
            "seed_role": "ordered_initial_path",
            "source_count": 0,
        }
    images = [np.asarray(image, dtype=float).copy() for _label, image in candidates]
    if len(images) < 2:
        raise ValueError("--initial-path must contain at least two ordered states")
    a = np.asarray(state_a, dtype=float)
    b = np.asarray(state_b, dtype=float)
    forward_score = _umeyama_aligned_rms(images[0], a) + _umeyama_aligned_rms(images[-1], b)
    reverse_score = _umeyama_aligned_rms(images[0], b) + _umeyama_aligned_rms(images[-1], a)
    reversed_input = bool(reverse_score < forward_score)
    if reversed_input:
        images.reverse()
    images[0] = a.copy()
    images[-1] = b.copy()
    mask = _free_mask(model, fixed_nodes, fixed_components)
    images = [_enforce_fixed_seed(image, a, mask) for image in images]
    images = _resample_polyline_images(images, max(3, int(image_count)))
    images[0] = a.copy()
    images[-1] = b.copy()
    feasibility = _band_feasibility_check(model, images)
    if not feasibility["clean"]:
        raise ValueError(
            "--initial-path contains self-intersection(s) at sampled images or midpoints; "
            f"worst={feasibility.get('worst')}"
        )
    return images, {
        "provided": True,
        "seed_role": "ordered_initial_path",
        "source_count": len(candidates),
        "resampled_count": len(images),
        "reversed_to_A_to_B": reversed_input,
        "labels": [str(label) for label, _image in candidates],
        "feasibility": feasibility,
    }


def _polyline_reparameterize(images: list[np.ndarray]) -> list[np.ndarray]:
    return _resample_polyline_images(images, len(images))


def _chain_upwind_tangent(
    images: Sequence[np.ndarray],
    energies: Sequence[float],
    index: int,
    free: np.ndarray,
) -> np.ndarray:
    """Henkelman improved tangent for one internal chain image."""

    forward = (np.asarray(images[index + 1]) - np.asarray(images[index])).ravel()[free]
    backward = (np.asarray(images[index]) - np.asarray(images[index - 1])).ravel()[free]
    energy_prev = float(energies[index - 1])
    energy_here = float(energies[index])
    energy_next = float(energies[index + 1])
    if energy_next > energy_here > energy_prev:
        tangent = forward
    elif energy_next < energy_here < energy_prev:
        tangent = backward
    else:
        delta_next = abs(energy_next - energy_here)
        delta_prev = abs(energy_prev - energy_here)
        delta_max = max(delta_next, delta_prev)
        delta_min = min(delta_next, delta_prev)
        if energy_next > energy_prev:
            tangent = delta_max * forward + delta_min * backward
        else:
            tangent = delta_min * forward + delta_max * backward
    tangent_norm = float(np.linalg.norm(tangent))
    if tangent_norm <= EPS:
        tangent = forward + backward
        tangent_norm = float(np.linalg.norm(tangent))
    return tangent / tangent_norm if tangent_norm > EPS else np.zeros_like(tangent)


def _energy_weighted_resample_span(
    images: Sequence[np.ndarray],
    energies: Sequence[float],
    *,
    energy_min: float,
    energy_span: float,
    weight_floor: float,
) -> list[np.ndarray]:
    source = [np.asarray(image, dtype=float).copy() for image in images]
    if len(source) <= 2:
        return source
    weighted_distances = [0.0]
    for index in range(len(source) - 1):
        segment_length = float(np.linalg.norm(source[index + 1] - source[index]))
        left_energy = float(energies[index])
        right_energy = float(energies[index + 1])
        if not math.isfinite(left_energy):
            left_energy = float(energy_min + energy_span)
        if not math.isfinite(right_energy):
            right_energy = float(energy_min + energy_span)
        normalized_energy = (
            max(left_energy, right_energy) - float(energy_min)
        ) / max(float(energy_span), EPS)
        weight = float(weight_floor) + max(0.0, normalized_energy)
        weighted_distances.append(weighted_distances[-1] + weight * segment_length)
    total = weighted_distances[-1]
    if total <= EPS:
        return source
    targets = np.linspace(0.0, total, len(source))
    out: list[np.ndarray] = []
    source_index = 0
    for target in targets:
        while source_index + 1 < len(weighted_distances) and weighted_distances[source_index + 1] < target:
            source_index += 1
        if source_index + 1 >= len(weighted_distances):
            out.append(source[-1].copy())
            continue
        left_w = weighted_distances[source_index]
        right_w = weighted_distances[source_index + 1]
        alpha = 0.0 if right_w <= left_w + EPS else (float(target) - left_w) / (right_w - left_w)
        out.append((1.0 - alpha) * source[source_index] + alpha * source[source_index + 1])
    out[0] = source[0].copy()
    out[-1] = source[-1].copy()
    return out


def _chain_energy_weighted_reparameterize(
    images: Sequence[np.ndarray],
    energies: Sequence[float],
    *,
    fixed_indices: Sequence[int] = (),
    weight_floor: float = CHAIN_ENERGY_WEIGHT_FLOOR,
) -> list[np.ndarray]:
    """Redistribute images densely near high energy while preserving CI anchors."""

    source = [np.asarray(image, dtype=float).copy() for image in images]
    finite_energies = [float(value) for value in energies if math.isfinite(float(value))]
    if len(source) <= 2 or not finite_energies:
        return source
    energy_min = min(finite_energies)
    energy_span = max(finite_energies) - energy_min
    anchors = sorted({0, len(source) - 1, *(int(index) for index in fixed_indices if 0 <= int(index) < len(source))})
    out = [image.copy() for image in source]
    for left, right in zip(anchors[:-1], anchors[1:], strict=True):
        resampled = _energy_weighted_resample_span(
            source[left:right + 1],
            energies[left:right + 1],
            energy_min=energy_min,
            energy_span=energy_span,
            weight_floor=weight_floor,
        )
        for offset, image in enumerate(resampled):
            out[left + offset] = image
    for index in anchors:
        out[index] = source[index].copy()
    return out


def _chain_string_band(
    model: BarHingeModel,
    state_a: np.ndarray,
    state_b: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None,
    baseline: float,
    image_count: int = DEFAULT_CHAIN_IMAGES,
    iterations: int = DEFAULT_CHAIN_STRING_ITERATIONS,
    noise_seed: int = CHAIN_RANDOM_SEED,
    initial_images: Sequence[np.ndarray] | None = None,
    contact: ContactSettings | None = None,
) -> tuple[list[np.ndarray], list[dict[str, Any]]]:
    a = np.asarray(state_a, dtype=float)
    b = np.asarray(state_b, dtype=float)
    mask = _free_mask(model, fixed_nodes, fixed_components)
    free = mask.ravel()
    image_count = max(5, int(image_count) | 1)
    rng = np.random.default_rng(int(noise_seed))
    shortest = shortest_bar_length(model)
    chord = b - a
    noise_scale = (0.003 if initial_images is not None and contact is not None and contact.enabled else 0.01) * shortest

    if initial_images is None:
        images = [
            (1.0 - float(alpha)) * a + float(alpha) * b
            for alpha in np.linspace(0.0, 1.0, image_count)
        ]
    else:
        images = _resample_polyline_images(initial_images, image_count)
        images[0] = a.copy()
        images[-1] = b.copy()

    noised: list[np.ndarray] = []
    for index, image in enumerate(images):
        image = np.asarray(image, dtype=float).copy()
        if 0 < index < len(images) - 1 and noise_scale > 0.0:
            noise = rng.normal(size=image.shape)
            noise[~mask] = 0.0
            chord_free = chord.ravel()[free]
            noise_free = noise.ravel()[free]
            chord_norm = float(np.linalg.norm(chord_free))
            if chord_norm > EPS:
                noise_free = noise_free - float(np.dot(noise_free, chord_free)) / (chord_norm * chord_norm) * chord_free
            norm = float(np.linalg.norm(noise_free))
            if norm > EPS:
                flat = noise.ravel()
                flat[free] = noise_free * (noise_scale / norm)
                noise = flat.reshape(image.shape)
                image = image + noise
        noised.append(_enforce_fixed_seed(image, a, mask))
    images = noised

    for _iteration in range(max(0, int(iterations))):
        moved = [images[0].copy()]
        for index in range(1, len(images) - 1):
            total_energy, grad, _base_energy, _contact_json = _base_plus_contact_energy_gradient(
                model,
                images[index],
                contact=contact,
            )
            free_grad = _free_gradient_vector(
                model,
                images[index],
                grad,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            tangent = (images[index + 1] - images[index - 1]).ravel()[free]
            tangent_norm = float(np.linalg.norm(tangent))
            grad_perp = free_grad.copy()
            if tangent_norm > EPS and grad_perp.size:
                tangent = tangent / tangent_norm
                grad_perp = grad_perp - float(np.dot(grad_perp, tangent)) * tangent
            grad_norm = float(np.linalg.norm(grad_perp))
            if grad_norm <= EPS:
                moved.append(images[index].copy())
                continue
            segment_rms = max(_umeyama_aligned_rms(a, b), EPS)
            step_cap = min(0.04 * shortest, 0.08 * segment_rms)
            step = min(step_cap / grad_norm, 0.5 / max(1.0, abs(float(total_energy - baseline))))
            candidate = images[index].copy().ravel()
            candidate[free] -= step * grad_perp
            moved.append(_enforce_fixed_seed(candidate.reshape(images[index].shape), a, mask))
        moved.append(images[-1].copy())
        images = _polyline_reparameterize(moved)
        images = [_enforce_fixed_seed(image, a, mask) for image in images]

    rows: list[dict[str, Any]] = []
    arc_length = 0.0
    previous: np.ndarray | None = None
    for index, image in enumerate(images):
        if previous is not None:
            arc_length += float(np.linalg.norm(image - previous))
        total_energy, _grad, base_energy, contact_json = _base_plus_contact_energy_gradient(
            model,
            image,
            contact=contact,
        )
        row = {
            "index": int(index),
            "arc_length": float(arc_length),
            "s": float(arc_length),
            "E": float(base_energy),
            "E_rel": float(base_energy - baseline),
            "source": "deterministic_noisy_string",
        }
        if contact_json is not None:
            row["contact"] = contact_json
            row["E_total"] = float(total_energy)
        rows.append(row)
        previous = image
    return images, rows


def _chain_climbing_string_candidates(
    model: BarHingeModel,
    state_a: np.ndarray,
    state_b: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None,
    baseline: float,
    image_count: int = DEFAULT_CHAIN_IMAGES,
    iterations: int = DEFAULT_CHAIN_STRING_ITERATIONS,
    noise_seed: int = CHAIN_RANDOM_SEED,
    initial_images: Sequence[np.ndarray] | None = None,
) -> tuple[list[tuple[str, np.ndarray]], list[dict[str, Any]], dict[str, Any]]:
    a = np.asarray(state_a, dtype=float)
    b = np.asarray(state_b, dtype=float)
    mask = _free_mask(model, fixed_nodes, fixed_components)
    free = mask.ravel()
    image_count = max(7, int(image_count) | 1)
    shortest = shortest_bar_length(model)
    segment_rms = max(_umeyama_aligned_rms(a, b), EPS)
    max_step = max(1.0e-5, min(0.05 * shortest, 0.08 * segment_rms))
    chord = b - a
    chord_free = chord.ravel()[free]
    chord_norm = float(np.linalg.norm(chord_free))
    rng = np.random.default_rng(int(noise_seed))
    noise_scale = min(0.005 * shortest, 0.03 * segment_rms)
    base_images = (
        [
            (1.0 - float(alpha)) * a + float(alpha) * b
            for alpha in np.linspace(0.0, 1.0, image_count)
        ]
        if initial_images is None
        else _resample_polyline_images(initial_images, image_count)
    )
    base_images[0] = a.copy()
    base_images[-1] = b.copy()
    images: list[np.ndarray] = []
    for index, base_image in enumerate(base_images):
        image = np.asarray(base_image, dtype=float).copy()
        if 0 < index < image_count - 1 and noise_scale > 0.0:
            noise = rng.normal(size=image.shape)
            noise[~mask] = 0.0
            noise_free = noise.ravel()[free]
            if chord_norm > EPS and noise_free.size:
                noise_free = noise_free - float(np.dot(noise_free, chord_free)) / (chord_norm * chord_norm) * chord_free
            norm = float(np.linalg.norm(noise_free))
            if norm > EPS:
                flat_noise = noise.ravel()
                flat_noise[free] = noise_free * (noise_scale / norm)
                image = image + flat_noise.reshape(image.shape)
        images.append(_enforce_fixed_seed(image, a, mask))

    rows: list[dict[str, Any]] = []
    best_climbing: tuple[float, float, int, np.ndarray] | None = None
    warmup = max(3, int(iterations) // 4)
    climbing_history: list[int] = []
    high_energy_counts: list[int] = []
    climbing_force_history: list[float] = []
    iterations_run = 0
    for iteration in range(max(1, int(iterations))):
        iterations_run = iteration + 1
        energies: list[float] = []
        gradients: list[np.ndarray | None] = []
        for image in images:
            try:
                energy, grad, _hessian = energy_gradient_hessian(model, image, include_hessian=False)
                energies.append(float(energy))
                gradients.append(grad)
            except DegenerateGeometryError:
                energies.append(math.inf)
                gradients.append(None)
        if len(images) > 2:
            peak_index = int(max(range(1, len(images) - 1), key=lambda idx: energies[idx]))
        else:
            peak_index = 0
        peak_energy = energies[peak_index] if 0 <= peak_index < len(energies) else math.inf
        finite_energies = [float(value) for value in energies if math.isfinite(float(value))]
        if finite_energies:
            energy_min = min(finite_energies)
            energy_span = max(finite_energies) - energy_min
            near_peak_threshold = energy_min + 0.8 * energy_span
            high_energy_counts.append(sum(float(value) >= near_peak_threshold for value in finite_energies))

        moved = [images[0].copy()]
        for index in range(1, len(images) - 1):
            grad = gradients[index]
            if grad is None or not math.isfinite(energies[index]):
                moved.append(images[index].copy())
                continue
            free_grad = _free_gradient_vector(
                model,
                images[index],
                grad,
                mask,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            tangent = _chain_upwind_tangent(images, energies, index, free)
            tangent_norm = float(np.linalg.norm(tangent))
            if tangent_norm <= EPS and chord_norm > EPS:
                tangent = chord_free.copy()
                tangent_norm = chord_norm
            if tangent_norm > EPS:
                tangent = tangent / tangent_norm
                parallel = float(np.dot(free_grad, tangent)) * tangent
                grad_perp = free_grad - parallel
            else:
                parallel = np.zeros_like(free_grad)
                grad_perp = free_grad.copy()
            climbing_active = index == peak_index and iteration >= warmup
            if climbing_active:
                # F_CI = F - 2(F.tau)tau = -grad + 2(grad.tau)tau.
                direction = -free_grad + 2.0 * parallel
                phase = "climbing"
            else:
                direction = -grad_perp
                phase = "relax"
            direction_norm = float(np.linalg.norm(direction))
            if climbing_active:
                climbing_history.append(int(index))
                climbing_force_history.append(direction_norm)
                candidate_key = (direction_norm, -float(energies[index]))
                if best_climbing is None or candidate_key < (best_climbing[0], -best_climbing[1]):
                    best_climbing = (direction_norm, float(energies[index]), int(index), images[index].copy())
            if direction_norm <= EPS:
                moved.append(images[index].copy())
                continue
            accepted = images[index].copy()
            flat = images[index].copy().ravel()
            unit_step = direction / direction_norm
            step_magnitude = min(max_step, max(1.0e-7, 0.25 * direction_norm))
            for scale in (1.0, 0.5, 0.25, 0.125, 0.0625):
                candidate_flat = flat.copy()
                candidate_flat[free] = flat[free] + float(scale) * step_magnitude * unit_step
                candidate = _enforce_fixed_seed(candidate_flat.reshape(images[index].shape), a, mask)
                try:
                    candidate_energy = float(energy_gradient_hessian(model, candidate, include_hessian=False)[0])
                except DegenerateGeometryError:
                    continue
                if math.isfinite(candidate_energy):
                    accepted = candidate
                    break
            moved.append(accepted)
            if index == peak_index or iteration in {0, max(0, int(iterations) - 1)}:
                rows.append(
                    {
                        "iteration": int(iteration),
                        "image_index": int(index),
                        "E": float(energies[index]),
                        "E_rel": float(energies[index] - baseline) if math.isfinite(energies[index]) else None,
                        "phase": phase,
                        "source": "climbing_string",
                        "step_cap": float(max_step),
                        "step_magnitude": float(step_magnitude),
                        "force_max": float(direction_norm),
                        "segment_rms": float(segment_rms),
                    }
                )
        moved.append(images[-1].copy())
        fixed_indices = [peak_index] if iteration >= warmup and 0 < peak_index < len(moved) - 1 else []
        images = _chain_energy_weighted_reparameterize(
            moved,
            energies,
            fixed_indices=fixed_indices,
        )
        images = [_enforce_fixed_seed(image, a, mask) for image in images]
        if climbing_force_history and climbing_force_history[-1] <= CHAIN_CLIMBING_FORCE_TOL:
            break

    final_rows: list[dict[str, Any]] = []
    arc_length = 0.0
    previous: np.ndarray | None = None
    final_energies: list[float] = []
    for index, image in enumerate(images):
        if previous is not None:
            arc_length += float(np.linalg.norm(image - previous))
        energy = float(energy_gradient_hessian(model, image, include_hessian=False)[0])
        final_energies.append(energy)
        final_rows.append(
            {
                "index": int(index),
                "arc_length": float(arc_length),
                "s": float(arc_length),
                "E": energy,
                "E_rel": float(energy - baseline),
                "source": "climbing_string_final",
                "segment_rms": float(segment_rms),
            }
        )
        previous = image
    rows.extend(final_rows)

    seeds: list[tuple[str, np.ndarray]] = []
    final_peak_index = None
    if len(images) > 2:
        final_peak_index = int(max(range(1, len(images) - 1), key=lambda idx: final_energies[idx]))
        for idx in (final_peak_index, final_peak_index - 1, final_peak_index + 1):
            if 0 < idx < len(images) - 1:
                seeds.append((f"climbing_string_image_{idx}", images[idx].copy()))
    if best_climbing is not None:
        seeds.append((f"climbing_string_best_force_image_{best_climbing[2]}", best_climbing[3].copy()))

    deduped: list[tuple[str, np.ndarray]] = []
    for source, seed in seeds:
        if any(_umeyama_aligned_rms(seed, existing) <= max(1.0e-7, 1.0e-4 * shortest) for _name, existing in deduped):
            continue
        deduped.append((source, seed))
    final_energy_min = min(final_energies) if final_energies else baseline
    final_energy_span = max(final_energies) - final_energy_min if final_energies else 0.0
    final_threshold = final_energy_min + 0.8 * final_energy_span
    initial_high_energy_count = None if not high_energy_counts else int(high_energy_counts[0])
    final_high_energy_count = int(sum(value >= final_threshold for value in final_energies))
    diagnostics = {
        "chain_climbing_used": bool(climbing_history),
        "warmup_iterations": int(warmup),
        "iterations_run": int(iterations_run),
        "weighted_reparameterizations": int(iterations_run),
        "energy_weight_floor": float(CHAIN_ENERGY_WEIGHT_FLOOR),
        "climbing_image_history": list(climbing_history),
        "climbing_force_max_final": None if not climbing_force_history else float(climbing_force_history[-1]),
        "climbing_force_max_best": None if best_climbing is None else float(best_climbing[0]),
        "climbing_force_converged": bool(
            climbing_force_history and climbing_force_history[-1] <= CHAIN_CLIMBING_FORCE_TOL
        ),
        "high_energy_image_count_initial": initial_high_energy_count,
        "high_energy_image_count_final": final_high_energy_count,
        "saddle_neighborhood_image_count_initial": initial_high_energy_count,
        "saddle_neighborhood_image_count_final": final_high_energy_count,
        "high_energy_fraction": 0.8,
        "final_peak_image": final_peak_index,
    }
    return deduped, rows, diagnostics


def _chain_candidate_seeds(
    model: BarHingeModel,
    state_a: np.ndarray,
    state_b: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None,
    baseline: float,
    noise_seed: int,
    image_count: int = DEFAULT_CHAIN_IMAGES,
    iterations: int = DEFAULT_CHAIN_STRING_ITERATIONS,
    initial_images: Sequence[np.ndarray] | None = None,
) -> tuple[list[tuple[str, np.ndarray]], list[dict[str, Any]]]:
    a = np.asarray(state_a, dtype=float)
    b = np.asarray(state_b, dtype=float)
    mask = _free_mask(model, fixed_nodes, fixed_components)
    free_nodes = _free_node_indices(mask)
    shortest = shortest_bar_length(model)
    rng = np.random.default_rng(int(noise_seed))
    seeds: list[tuple[str, np.ndarray]] = []

    delta = b - a
    for alpha in (0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875):
        seed = (1.0 - alpha) * a + alpha * b
        noise = rng.normal(size=seed.shape)
        noise[~mask] = 0.0
        norm = float(np.linalg.norm(noise[mask]))
        if norm > EPS:
            seed = seed + noise * (0.01 * shortest / norm)
        seeds.append((f"linear_noise_alpha_{alpha:.3f}", _enforce_fixed_seed(seed, a, mask)))

    disp_norms = np.linalg.norm(delta, axis=1)
    if free_nodes:
        max_disp = max(float(np.max(disp_norms[free_nodes])), EPS)
        active = [node for node in free_nodes if float(disp_norms[node]) >= max(0.05 * max_disp, 1.0e-9)]
    else:
        active = []
    active = sorted(active, key=lambda node: (-float(disp_norms[node]), node))[:12]
    mid = 0.5 * (a + b)

    def radial_weights(center_nodes: Sequence[int]) -> np.ndarray:
        weights = np.zeros(model.node_count, dtype=float)
        if not center_nodes or not active:
            return weights
        active_points = mid[active]
        nearest: list[float] = []
        for node in active:
            dists = [
                float(np.linalg.norm(mid[node] - mid[other]))
                for other in active
                if other != node
            ]
            if dists:
                nearest.append(min(dists))
        sigma = max(shortest, float(np.median(nearest)) if nearest else shortest)
        sigma = max(sigma, EPS)
        for center in center_nodes:
            distances = np.linalg.norm(active_points - mid[int(center)], axis=1)
            local = np.exp(-0.5 * (distances / sigma) ** 2)
            for node, value in zip(active, local, strict=True):
                weights[node] = max(float(weights[node]), float(value))
        if np.max(weights) > EPS:
            weights = weights / float(np.max(weights))
        return weights

    for node in active:
        weights = radial_weights([node])
        alphas = 0.10 + 0.75 * weights
        seed = a + alphas[:, None] * delta
        seeds.append((f"localized_rbf_node_{node}", _enforce_fixed_seed(seed, a, mask)))
        sparse_alphas = 0.90 * (weights**2)
        sparse_seed = a + sparse_alphas[:, None] * delta
        seeds.append((f"sparse_localized_rbf_node_{node}", _enforce_fixed_seed(sparse_seed, a, mask)))
        point_alphas = np.zeros(model.node_count, dtype=float)
        point_alphas[node] = 0.90
        point_seed = a + point_alphas[:, None] * delta
        seeds.append((f"single_node_advance_{node}", _enforce_fixed_seed(point_seed, a, mask)))

    pair_count = 0
    for node in active:
        if pair_count >= 6:
            break
        neighbors = [
            other
            for other in active
            if other != node
        ]
        if not neighbors:
            continue
        neighbor = min(neighbors, key=lambda other: float(np.linalg.norm(mid[node] - mid[other])))
        if node > neighbor:
            continue
        weights = radial_weights([node, neighbor])
        alphas = 0.12 + 0.68 * weights
        seed = a + alphas[:, None] * delta
        seeds.append((f"localized_front_nodes_{node}_{neighbor}", _enforce_fixed_seed(seed, a, mask)))
        pair_count += 1

    band, band_rows = _chain_string_band(
        model,
        a,
        b,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
        baseline=baseline,
        image_count=image_count,
        iterations=iterations,
        noise_seed=noise_seed,
        initial_images=initial_images,
    )
    band_seeds: list[tuple[str, np.ndarray]] = []
    if len(band) > 2:
        peak_index = int(max(range(1, len(band) - 1), key=lambda idx: float(band_rows[idx]["E"])))
        band_seeds.append((f"string_peak_image_{peak_index}", band[peak_index].copy()))
        for offset in (-1, 1):
            neighbor_index = peak_index + offset
            if 0 < neighbor_index < len(band) - 1:
                band_seeds.append((f"string_neighbor_image_{neighbor_index}", band[neighbor_index].copy()))

    # An explicit ordered path is stronger provenance than synthetic chord/RBF
    # guesses.  Its relaxed crest neighborhood replaces those generic guesses
    # so the supplied path cannot be silently discarded or diluted.
    seeds = band_seeds if initial_images is not None else [*seeds, *band_seeds]

    deduped: list[tuple[str, np.ndarray]] = []
    for source, seed in seeds:
        if any(_umeyama_aligned_rms(seed, existing) <= max(1.0e-7, 1.0e-4 * shortest) for _name, existing in deduped):
            continue
        deduped.append((source, seed))
    return deduped[:36], band_rows


def _chain_polish_candidates(
    model: BarHingeModel,
    candidates: Sequence[tuple[str, np.ndarray]],
    *,
    state_left: np.ndarray,
    state_right: np.ndarray,
    known_saddles: Sequence[dict[str, Any]] = (),
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None,
    baseline: float,
    progress: ProgressCallback | None,
    progress_base: float,
    progress_span: float,
    min_mode_overlap: float = 0.3,
) -> tuple[list[tuple[dict[str, Any], SaddleResult]], list[dict[str, Any]]]:
    attempts: list[dict[str, Any]] = []
    confirmed: list[tuple[dict[str, Any], SaddleResult]] = []
    total = max(1, len(candidates))
    segment_rms = _umeyama_aligned_rms(state_left, state_right)
    trust_radius = max(1.0e-4, 0.2 * segment_rms)
    blacklist_tol = max(1.0e-5, 0.1 * segment_rms)
    chord = np.asarray(state_right, dtype=float) - np.asarray(state_left, dtype=float)
    mask = _free_mask(model, fixed_nodes, fixed_components)
    chord_free = chord[mask].reshape(-1)
    chord_norm = float(np.linalg.norm(chord_free))
    for index, (source, seed) in enumerate(candidates):
        _emit_progress(
            progress,
            "chain",
            index,
            total,
            progress_base + progress_span * index / total,
            f"polishing chain seed {index + 1}/{total}",
        )
        start_energy = float(energy_gradient_hessian(model, seed, include_hessian=False)[0])
        try:
            saddle = newton_polish_saddle(
                model,
                seed,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
                grad_tol=1.0e-4,
                maxiter=60,
                trust_radius=trust_radius,
            )
        except Exception as exc:
            attempts.append(
                {
                    "seed_source": source,
                    "start_E_rel": float(start_energy - baseline),
                    "label": "error",
                    "error_type": type(exc).__name__,
                    "error_message": str(exc),
                }
            )
            continue
        if saddle.label == "confirmed" and saddle.index == 1:
            saddle = replace(saddle, label="confirmed_index1_chain")
        nearest_known_saddle = None
        nearest_known_saddle_rms = math.inf
        for known in known_saddles:
            dist = _umeyama_aligned_rms(saddle.positions, known["positions"])
            if dist < nearest_known_saddle_rms:
                nearest_known_saddle_rms = dist
                nearest_known_saddle = str(known.get("label", "known_saddle"))
        mode_overlap = None
        if saddle.index == 1:
            mode, _eigvals, neg_count = _saddle_negative_mode(
                model,
                saddle,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
            )
            if mode is not None and neg_count == 1 and chord_norm > EPS:
                mode_free = mode[mask].reshape(-1)
                mode_norm = float(np.linalg.norm(mode_free))
                if mode_norm > EPS:
                    mode_overlap = abs(float(np.dot(mode_free, chord_free)) / (mode_norm * chord_norm))
        row = {
            "seed_source": source,
            "start_E_rel": float(start_energy - baseline),
            "trust_radius": float(trust_radius),
            "segment_rms": float(segment_rms),
            "saddle_E_rel": float(saddle.energy - baseline),
            "saddle_E_abs": float(saddle.energy),
            "index": int(saddle.index),
            "max_grad": float(saddle.max_grad),
            "label": saddle.label,
            "iterations": int(saddle.iterations),
            "neg_eigs": [float(v) for v in saddle.eigvals if v < -1.0e-5],
            "nearest_known_saddle": nearest_known_saddle,
            "nearest_known_saddle_rms": None if not math.isfinite(nearest_known_saddle_rms) else float(nearest_known_saddle_rms),
            "mode_overlap_with_segment": mode_overlap,
        }
        if _confirmed_saddle(saddle):
            if nearest_known_saddle is not None and nearest_known_saddle_rms <= blacklist_tol:
                row["label"] = "rejected_duplicate_known_saddle"
                row["duplicate_threshold"] = float(blacklist_tol)
                attempts.append(row)
                continue
            if mode_overlap is not None and mode_overlap < float(min_mode_overlap):
                row["label"] = "rejected_mode_misaligned"
                row["mode_overlap_threshold"] = float(min_mode_overlap)
                attempts.append(row)
                continue
            if not any(_umeyama_aligned_rms(saddle.positions, other.positions) <= 1.0e-5 for _row, other in confirmed):
                attempts.append(row)
                confirmed.append((row, saddle))
                continue
        attempts.append(row)
    confirmed.sort(key=lambda item: (float(item[1].energy), float(item[1].max_grad)))
    _emit_progress(progress, "chain", total, total, progress_base + progress_span, "chain seeds polished")
    return confirmed, attempts


def _chain_discover_relaxed_minima(
    model: BarHingeModel,
    candidates: Sequence[tuple[str, np.ndarray]],
    minima: dict[str, dict[str, Any]],
    *,
    left: str,
    right: str,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]],
    rigid_shift: bool | None,
    baseline: float,
) -> list[dict[str, Any]]:
    shortest = shortest_bar_length(model)
    left_pos = minima[left]["positions"]
    right_pos = minima[right]["positions"]
    segment_rms = _umeyama_aligned_rms(left_pos, right_pos)
    threshold = max(0.01 * shortest, 0.005 * segment_rms, 1.0e-7)
    discovered: list[dict[str, Any]] = []
    current_known = {label: row["positions"] for label, row in minima.items()}
    for source, seed in candidates:
        if not source.startswith(("single_node_advance", "sparse_localized", "localized_rbf")):
            continue
        try:
            solved = solve_constrained(
                model,
                seed,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                maxiter=1200,
            )
        except Exception:
            continue
        positions = solved.positions
        distances = {label: _umeyama_aligned_rms(positions, ref) for label, ref in current_known.items()}
        nearest_label = min(distances, key=distances.get)
        if float(distances[nearest_label]) <= threshold:
            continue
        d_left = float(distances[left])
        d_right = float(distances[right])
        if not (d_right < segment_rms - threshold and d_left > threshold):
            continue
        duplicate = False
        for row in discovered:
            if _umeyama_aligned_rms(positions, row["positions"]) <= threshold:
                duplicate = True
                break
        if duplicate:
            continue
        stability = _stability_summary(
            model,
            positions,
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
        )
        if not stability["stable_index0"]:
            continue
        record = _minimum_record(
            model,
            "unassigned",
            positions,
            baseline=baseline,
            source=f"relaxed_chain_seed:{source}",
        )
        record.update(
            {
                "seed_source": source,
                "dist_to_left": d_left,
                "dist_to_right": d_right,
                "nearest_known": nearest_label,
                "nearest_known_distance": float(distances[nearest_label]),
                "relax_success": bool(solved.success),
                "relax_max_grad": float(solved.max_free_grad),
            }
        )
        discovered.append(record)
        current_known[f"candidate_{len(discovered)}"] = positions.copy()
    discovered.sort(key=lambda row: (float(row["dist_to_left"]), float(row["energy"])))
    return discovered


def _load_contact_initial_images(
    model: BarHingeModel,
    *,
    state_a: np.ndarray,
    state_b: np.ndarray,
    initial_states_dir: Path | None,
    image_count: int,
) -> list[np.ndarray] | None:
    if initial_states_dir is None:
        return None
    state_files = sorted(Path(initial_states_dir).glob("state_*.json"))
    if len(state_files) < 2:
        raise ValueError(f"contact initial states dir has fewer than two state_*.json files: {initial_states_dir}")
    images = [load_state(path, model=model) for path in state_files]
    images[0] = np.asarray(state_a, dtype=float).copy()
    images[-1] = np.asarray(state_b, dtype=float).copy()
    return _resample_polyline_images(images, int(image_count))


def _band_feasibility_check(model: BarHingeModel, images: Sequence[np.ndarray]) -> dict[str, Any]:
    violations: list[dict[str, Any]] = []
    checked_states = 0

    def check(positions: np.ndarray, *, kind: str, index: int, interval: tuple[int, int] | None = None) -> None:
        nonlocal checked_states
        checked_states += 1
        result = _self_intersection_json(model, positions)
        if result["clean"]:
            return
        row: dict[str, Any] = {
            "kind": kind,
            "index": int(index),
            "label": f"{kind}_{index}",
            "pair_count": int(result["pair_count"]),
            "pairs": result["pairs"],
        }
        if interval is not None:
            row["interval"] = [int(interval[0]), int(interval[1])]
            row["label"] = f"{kind}_{interval[0]}_{interval[1]}"
        violations.append(row)

    for index, image in enumerate(images):
        check(np.asarray(image, dtype=float), kind="image", index=index)
    for index in range(len(images) - 1):
        midpoint = 0.5 * (np.asarray(images[index], dtype=float) + np.asarray(images[index + 1], dtype=float))
        check(midpoint, kind="midpoint", index=index, interval=(index, index + 1))

    worst = max(violations, key=lambda row: int(row["pair_count"])) if violations else None
    return {
        "clean": bool(not violations),
        "checked_states": int(checked_states),
        "violations": violations,
        "worst": worst,
    }


def contact_chain_path_search(
    model: BarHingeModel,
    state_a: np.ndarray,
    state_b: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
    baseline: float,
    reaction: ReactionCoordinate | None = None,
    progress: ProgressCallback | None = None,
    noise_seed: int = CHAIN_RANDOM_SEED,
    image_count: int = DEFAULT_CHAIN_IMAGES,
    string_iterations: int = DEFAULT_CHAIN_STRING_ITERATIONS,
    climbing: bool = True,
    contact: ContactSettings,
    initial_images: Sequence[np.ndarray] | None = None,
) -> tuple[dict[str, Any], list[np.ndarray], SaddleResult | None]:
    contact = _resolved_contact_settings(model, contact)
    assert contact is not None
    if initial_images is None:
        initial_images = _load_contact_initial_images(
            model,
            state_a=state_a,
            state_b=state_b,
            initial_states_dir=contact.initial_states_dir,
            image_count=image_count,
        )
    _emit_progress(progress, "chain", 0, 1, 0.14, "contact-penalty string relaxation")
    images, rows = _chain_string_band(
        model,
        state_a,
        state_b,
        fixed_nodes=fixed_nodes,
        fixed_components=fixed_components,
        rigid_shift=rigid_shift,
        baseline=baseline,
        image_count=image_count,
        iterations=max(string_iterations, 24),
        noise_seed=noise_seed,
        initial_images=initial_images,
        contact=contact,
    )
    feasibility_check = _band_feasibility_check(model, images)
    for round_index in range(max(0, int(contact.refine_midpoint_rounds))):
        midpoint_violations = [row for row in feasibility_check["violations"] if row.get("kind") == "midpoint"]
        if not midpoint_violations:
            break
        refined_images: list[np.ndarray] = []
        for index in range(len(images) - 1):
            refined_images.append(np.asarray(images[index], dtype=float).copy())
            refined_images.append(0.5 * (np.asarray(images[index], dtype=float) + np.asarray(images[index + 1], dtype=float)))
        refined_images.append(np.asarray(images[-1], dtype=float).copy())
        _emit_progress(progress, "chain", round_index + 1, contact.refine_midpoint_rounds, 0.45, "refining contact band midpoint gaps")
        images, rows = _chain_string_band(
            model,
            state_a,
            state_b,
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
            baseline=baseline,
            image_count=len(refined_images),
            iterations=max(string_iterations, 18),
            noise_seed=int(noise_seed) + 7919 * (round_index + 1),
            initial_images=refined_images,
            contact=contact,
        )
        feasibility_check = _band_feasibility_check(model, images)

    if not rows:
        raise ValueError("contact chain produced no rows")
    crest_index = int(max(range(len(rows)), key=lambda index: float(rows[index]["E"])))
    crest_positions = np.asarray(images[crest_index], dtype=float)
    crest_contact = _contact_result_json(model, crest_positions, contact) or {}
    barrier_kind = "contact_limited" if int(crest_contact.get("active_pairs", 0)) > 0 else "free_saddle"
    crest_label = "S_contact"
    combined_rows: list[dict[str, Any]] = []
    for index, (row, image) in enumerate(zip(rows, images, strict=True)):
        current = np.asarray(image, dtype=float).copy()
        out = {
            **row,
            "index": int(index),
            "state_index": int(index),
            "point": None,
            "point_type": None,
            "segment": "A->B",
            "source": "contact_penalty_string_band",
            "self_intersections": _self_intersection_json(model, current),
        }
        if reaction is not None:
            out["reaction_h"] = reaction_value(current, reaction)
        if index == 0:
            out["point"] = "A"
            out["point_type"] = "minimum"
        elif index == len(rows) - 1:
            out["point"] = "B"
            out["point_type"] = "minimum"
        elif index == crest_index:
            out["point"] = crest_label
            out["point_type"] = "saddle"
            out["barrier_kind"] = barrier_kind
        combined_rows.append(out)

    crest_row = combined_rows[crest_index]
    e_a = float(rows[0]["E"])
    e_b = float(rows[-1]["E"])
    e_crest = float(crest_row["E"])
    forward_barrier = e_crest - e_a
    reverse_barrier = e_crest - e_b
    path_chain = [
        {
            "label": "A",
            "type": "minimum",
            "E": float(rows[0]["E"] - baseline),
            "E_abs": e_a,
            "branchId": branch_id(model, images[0]),
            "state_index": 0,
            "self_intersections": combined_rows[0]["self_intersections"],
        },
        {
            "label": crest_label,
            "type": "saddle",
            "E": float(e_crest - baseline),
            "E_abs": e_crest,
            "branchId": branch_id(model, crest_positions),
            "state_index": crest_index,
            "barrier_fwd": float(forward_barrier),
            "barrier_rev": float(reverse_barrier),
            "barrier_kind": barrier_kind,
            "self_intersections": crest_row["self_intersections"],
        },
        {
            "label": "B",
            "type": "minimum",
            "E": float(rows[-1]["E"] - baseline),
            "E_abs": e_b,
            "branchId": branch_id(model, images[-1]),
            "state_index": len(rows) - 1,
            "self_intersections": combined_rows[-1]["self_intersections"],
        },
    ]
    segment = {
        "from": "A",
        "to": "B",
        "saddle": crest_label,
        "saddle_E": e_crest,
        "E_abs": e_crest,
        "saddle_E_rel": float(e_crest - baseline),
        "forward_barrier": float(forward_barrier),
        "reverse_barrier": float(reverse_barrier),
        "saddle_label": crest_label,
        "barrier_fwd": float(forward_barrier),
        "barrier_rev": float(reverse_barrier),
        "confirmed_index1": False,
        "irc_connected": bool(feasibility_check["clean"]),
        "connection_source": "contact_penalty_string_band",
        "barrier_kind": barrier_kind,
    }
    summary = {
        "available": True,
        "method": "contact_penalty_string_band",
        "success": bool(feasibility_check["clean"]),
        "noise_seed": int(noise_seed),
        "image_count": len(images),
        "string_iterations": max(int(string_iterations), 24),
        "chain_climbing_enabled": bool(climbing),
        "chain_climbing_used": False,
        "climbing_diagnostics": [],
        "order": ["A", "B"],
        "minima": [path_chain[0], path_chain[-1]],
        "saddles": [path_chain[1]],
        "alternatives": [],
        "segments": [segment],
        "segment_searches": [
            {
                "from": "A",
                "to": "B",
                "status": "resolved" if feasibility_check["clean"] else "infeasible_self_intersection",
                "saddle": crest_label,
                "checked_states": int(feasibility_check["checked_states"]),
                "barrier_kind": barrier_kind,
            }
        ],
        "attempts": [],
        "band_rows": combined_rows,
        "path_chain": path_chain,
        "path_rows": combined_rows,
        "state_count": len(images),
        "all_saddles_confirmed_index1": False,
        "all_segments_irc_connected": bool(feasibility_check["clean"]),
        "feasible": bool(feasibility_check["clean"]),
        "feasibility_check": feasibility_check,
        "self_intersecting_stations": [
            {"label": row["label"], "pair_count": row["pair_count"], "kind": row["kind"]}
            for row in feasibility_check["violations"]
        ],
        "contact": {
            "enabled": True,
            "mode": "penalty",
            "d0": float(contact.d0),
            "k_c": float(contact.stiffness),
            "active_pairs_at_crest": int(crest_contact.get("active_pairs", 0)),
            "active_triangle_pairs_at_crest": int(crest_contact.get("active_triangle_pairs", 0)),
            "min_distance_at_crest": crest_contact.get("min_distance"),
            "barrier_kind": barrier_kind,
            "initial_states_dir": None if contact.initial_states_dir is None else str(contact.initial_states_dir),
        },
        "crest": {
            "E_rel": float(e_crest - baseline),
            "index": None,
            "neg_eigs": [],
            "max_grad": None,
            "label": crest_label,
            "state_index": int(crest_index),
            "arc_length": float(crest_row["arc_length"]),
            "barrier_kind": barrier_kind,
        },
        "rate_limiting_barrier": {
            "forward_A_to_B": {
                "barrier": float(forward_barrier),
                "segment": segment,
            },
            "reverse_B_to_A": {
                "barrier": float(reverse_barrier),
                "segment": segment,
            },
        },
    }
    return summary, [np.asarray(image, dtype=float).copy() for image in images], None


def chain_of_states_path_search(
    model: BarHingeModel,
    state_a: np.ndarray,
    state_b: np.ndarray,
    *,
    fixed_nodes: Sequence[int],
    fixed_components: Sequence[tuple[int, int, float]] = (),
    rigid_shift: bool | None = None,
    baseline: float,
    reaction: ReactionCoordinate | None = None,
    progress: ProgressCallback | None = None,
    max_minima: int = DEFAULT_CHAIN_MAX_MINIMA,
    noise_seed: int = CHAIN_RANDOM_SEED,
    image_count: int = DEFAULT_CHAIN_IMAGES,
    string_iterations: int = DEFAULT_CHAIN_STRING_ITERATIONS,
    climbing: bool = True,
    initial_images: Sequence[np.ndarray] | None = None,
) -> tuple[dict[str, Any], list[np.ndarray], SaddleResult | None]:
    minima: dict[str, dict[str, Any]] = {
        "A": _minimum_record(model, "A", state_a, baseline=baseline, source="endpoint"),
        "B": _minimum_record(model, "B", state_b, baseline=baseline, source="endpoint"),
    }
    order = ["A", "B"]
    saddles_by_edge: dict[tuple[str, str], dict[str, Any]] = {}
    queue: list[tuple[str, str, int]] = [("A", "B", 0)]
    attempts: list[dict[str, Any]] = []
    band_rows_by_segment: list[dict[str, Any]] = []
    climbing_diagnostics_by_segment: list[dict[str, Any]] = []
    segment_summaries: list[dict[str, Any]] = []
    alternatives: list[dict[str, Any]] = []
    saddle_counter = 0
    alternative_counter = 0

    def insert_between(left: str, middle: str, right: str) -> None:
        if middle in order:
            return
        try:
            left_index = order.index(left)
            right_index = order.index(right)
        except ValueError:
            order.append(middle)
            return
        if left_index < right_index:
            order.insert(right_index, middle)
        else:
            order.insert(left_index, middle)

    def known_minima_payload() -> list[dict[str, Any]]:
        return [
            {
                "label": label,
                "positions": row["positions"],
                "energy": row["energy"],
                "branchId": row["branchId"],
                "source": row["source"],
            }
            for label, row in minima.items()
        ]

    def annotate_saddle_edge(row: dict[str, Any], edge: tuple[str, str]) -> dict[str, Any]:
        left_label, right_label = edge
        row["saddle_label"] = str(row["label"])
        row["barrier_fwd"] = float(row["energy"] - minima[left_label]["energy"])
        row["barrier_rev"] = float(row["energy"] - minima[right_label]["energy"])
        row["irc_landed"] = [str(item) for item in row.get("connects", [])]
        return row

    def known_barrier_scale() -> float | None:
        barriers: list[float] = []
        for edge, row in saddles_by_edge.items():
            if edge[0] not in minima or edge[1] not in minima:
                continue
            barriers.append(float(row["energy"] - minima[edge[0]]["energy"]))
            barriers.append(float(row["energy"] - minima[edge[1]]["energy"]))
        if not barriers:
            return None
        return max(1.0, max(abs(value) for value in barriers))

    while queue and len(minima) <= int(max_minima):
        left, right, depth = queue.pop(0)
        if (left, right) in saddles_by_edge:
            continue
        left_min = minima[left]
        right_min = minima[right]
        _emit_progress(progress, "chain", 0, 1, min(0.90, 0.14 + 0.08 * depth), f"chain segment {left}->{right}")
        candidates, band_rows = _chain_candidate_seeds(
            model,
            left_min["positions"],
            right_min["positions"],
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
            baseline=baseline,
            noise_seed=int(noise_seed) + 101 * depth + 17 * len(segment_summaries),
            image_count=image_count,
            iterations=string_iterations,
            initial_images=(
                initial_images
                if depth == 0 and left == "A" and right == "B"
                else None
            ),
        )
        for row in band_rows:
            band_rows_by_segment.append({**row, "segment": f"{left}->{right}"})
        confirmed, segment_attempts = _chain_polish_candidates(
            model,
            candidates,
            state_left=left_min["positions"],
            state_right=right_min["positions"],
            known_saddles=list(saddles_by_edge.values()) + alternatives,
            fixed_nodes=fixed_nodes,
            fixed_components=fixed_components,
            rigid_shift=rigid_shift,
            baseline=baseline,
            progress=progress,
            progress_base=min(0.90, 0.18 + 0.08 * depth),
            progress_span=0.06,
        )
        for row in segment_attempts:
            attempts.append({**row, "segment": f"{left}->{right}", "depth": int(depth)})
        segment_record: dict[str, Any] = {
            "from": left,
            "to": right,
            "depth": int(depth),
            "candidate_count": len(candidates),
            "confirmed_candidate_count": len(confirmed),
            "status": "unresolved",
        }
        selected: tuple[dict[str, Any], SaddleResult, dict[str, Any], list[np.ndarray]] | None = None
        split_plan: tuple[str, str, str, dict[str, Any]] | None = None

        def evaluate_confirmed_items(
            confirmed_items: Sequence[tuple[dict[str, Any], SaddleResult]],
            *,
            certificate_fixed_components: Sequence[tuple[int, int, float]] = fixed_components,
            certificate_rigid_shift: bool | None = rigid_shift,
        ) -> tuple[tuple[dict[str, Any], SaddleResult, dict[str, Any], list[np.ndarray]] | None, tuple[str, str, str, dict[str, Any]] | None]:
            for attempt_row, saddle in confirmed_items:
                if saddle.energy <= max(float(left_min["energy"]), float(right_min["energy"])) + 1.0e-8:
                    continue
                irc_summary, irc_states = irc_descent_paths(
                    model,
                    saddle,
                    state_a=left_min["positions"],
                    state_b=right_min["positions"],
                    state_a_label=left,
                    state_b_label=right,
                    known_minima=known_minima_payload(),
                    reaction=reaction,
                    fixed_nodes=fixed_nodes,
                    fixed_components=certificate_fixed_components,
                    rigid_shift=certificate_rigid_shift,
                    baseline=baseline,
                    new_minimum_prefix="C",
                )
                landed_pair = set(str(item) for item in irc_summary.get("landed_pair", []))
                if landed_pair == {left, right}:
                    return (attempt_row, saddle, irc_summary, irc_states), None
                new_labels = [str(row["label"]) for row in irc_summary.get("new_minima", [])]
                added_new_labels: set[str] = set()
                for new_label in new_labels:
                    if new_label in minima:
                        continue
                    new_row = next(row for row in irc_summary.get("new_minima", []) if str(row["label"]) == new_label)
                    state_index = new_row.get("state_index")
                    if state_index is None or int(state_index) < 0 or int(state_index) >= len(irc_states):
                        continue
                    minima[new_label] = _minimum_record(
                        model,
                        new_label,
                        irc_states[int(state_index)],
                        baseline=baseline,
                        source="irc_discovered",
                    )
                    added_new_labels.add(new_label)
                if left in landed_pair and len(landed_pair) == 2:
                    other = next(label for label in landed_pair if label != left)
                    if other != right and other in added_new_labels:
                        return (attempt_row, saddle, irc_summary, irc_states), (left, other, right, minima[other])
                if right in landed_pair and len(landed_pair) == 2:
                    other = next(label for label in landed_pair if label != right)
                    if other != left and other in added_new_labels:
                        return (attempt_row, saddle, irc_summary, irc_states), (left, other, right, minima[other])
            return None, None

        selected, split_plan = evaluate_confirmed_items(confirmed)
        if selected is None and climbing:
            projection_certificate = bool(not fixed_nodes and fixed_components)
            climbing_certificate_components = () if projection_certificate else fixed_components
            climbing_certificate_rigid_shift = True if projection_certificate else rigid_shift
            climbing_candidates, climbing_rows, climbing_diagnostics = _chain_climbing_string_candidates(
                model,
                left_min["positions"],
                right_min["positions"],
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
                baseline=baseline,
                image_count=image_count,
                iterations=string_iterations,
                noise_seed=int(noise_seed) + 1009 * depth + 31 * len(segment_summaries),
                initial_images=(
                    initial_images
                    if depth == 0 and left == "A" and right == "B"
                    else None
                ),
            )
            climbing_diagnostics_by_segment.append({
                **climbing_diagnostics,
                "segment": f"{left}->{right}",
                "depth": int(depth),
                "certificate_gauge": "rigid_projection" if projection_certificate else "analysis_gauge",
            })
            for row in climbing_rows:
                band_rows_by_segment.append({**row, "segment": f"{left}->{right}"})
            climbing_confirmed, climbing_attempts = _chain_polish_candidates(
                model,
                climbing_candidates,
                state_left=left_min["positions"],
                state_right=right_min["positions"],
                known_saddles=list(saddles_by_edge.values()) + alternatives,
                fixed_nodes=fixed_nodes,
                fixed_components=climbing_certificate_components,
                rigid_shift=climbing_certificate_rigid_shift,
                baseline=baseline,
                progress=progress,
                progress_base=min(0.92, 0.24 + 0.08 * depth),
                progress_span=0.04,
                # The climbing string supplies the path provenance; a straight A-B
                # chord overlap is not an authority on a curved transition channel.
                # IRC landing below remains the decisive A/B connection test.
                min_mode_overlap=0.0,
            )
            for row in climbing_attempts:
                attempts.append({**row, "segment": f"{left}->{right}", "depth": int(depth), "stage": "climbing_string"})
            segment_record["climbing_candidate_count"] = len(climbing_candidates)
            segment_record["climbing_confirmed_candidate_count"] = len(climbing_confirmed)
            segment_record["climbing_diagnostics"] = climbing_diagnostics
            segment_record["climbing_certificate_gauge"] = (
                "rigid_projection" if projection_certificate else "analysis_gauge"
            )
            selected, split_plan = evaluate_confirmed_items(
                climbing_confirmed,
                certificate_fixed_components=climbing_certificate_components,
                certificate_rigid_shift=climbing_certificate_rigid_shift,
            )
        if selected is None:
            relaxed_minima = _chain_discover_relaxed_minima(
                model,
                candidates,
                minima,
                left=left,
                right=right,
                fixed_nodes=fixed_nodes,
                fixed_components=fixed_components,
                rigid_shift=rigid_shift,
                baseline=baseline,
            )
            if relaxed_minima and len(minima) < int(max_minima):
                used_labels = set(minima)
                next_index = 1
                while f"C{next_index}" in used_labels:
                    next_index += 1
                new_label = f"C{next_index}"
                new_minimum = relaxed_minima[0]
                new_minimum["label"] = new_label
                minima[new_label] = new_minimum
                insert_between(left, new_label, right)
                queue.insert(0, (new_label, right, depth + 1))
                queue.insert(0, (left, new_label, depth + 1))
                segment_record.update(
                    {
                        "status": "split_relaxed_minimum",
                        "inserted_minimum": new_label,
                        "queued_edges": [[left, new_label], [new_label, right]],
                        "relaxed_minimum": {
                            "label": new_label,
                            "E": float(new_minimum["energy"]),
                            "E_rel": float(new_minimum["E_rel"]),
                            "seed_source": str(new_minimum["seed_source"]),
                            "dist_to_left": float(new_minimum["dist_to_left"]),
                            "dist_to_right": float(new_minimum["dist_to_right"]),
                            "relax_max_grad": float(new_minimum["relax_max_grad"]),
                        },
                    }
                )
                segment_summaries.append(segment_record)
                continue
            segment_summaries.append(segment_record)
            continue

        attempt_row, saddle, irc_summary, irc_states = selected
        saddle_counter += 1
        saddle_label = f"S{saddle_counter}"
        landed_pair = [str(item) for item in irc_summary.get("landed_pair", [])]
        saddle_row = {
            "label": saddle_label,
            "type": "saddle",
            "positions": saddle.positions.copy(),
            "energy": float(saddle.energy),
            "E_rel": float(saddle.energy - baseline),
            "branchId": branch_id(model, saddle.positions),
            "index": int(saddle.index),
            "max_grad": float(saddle.max_grad),
            "status_label": saddle.label,
            "source": str(attempt_row.get("seed_source", "chain_seed")),
            "connects": landed_pair,
            "saddle": saddle,
            "irc_summary": irc_summary,
            "irc_states": irc_states,
        }

        if split_plan is None:
            annotate_saddle_edge(saddle_row, (left, right))
            saddles_by_edge[(left, right)] = saddle_row
            segment_record.update(
                {
                    "status": "resolved",
                    "saddle": saddle_label,
                    "landed_pair": landed_pair,
                    "irc_connected": bool(irc_summary.get("confirmed_connected")),
                }
            )
        else:
            seg_left, middle, seg_right, _middle_row = split_plan
            insert_between(seg_left, middle, seg_right)
            if {seg_left, middle} == set(landed_pair):
                edge = (seg_left, middle)
                remaining = (middle, seg_right, depth + 1)
            else:
                edge = (middle, seg_right)
                remaining = (seg_left, middle, depth + 1)
            annotate_saddle_edge(saddle_row, edge)
            barrier_scale = known_barrier_scale()
            candidate_barrier = max(abs(float(saddle_row["barrier_fwd"])), abs(float(saddle_row["barrier_rev"])))
            high_alternative = bool(barrier_scale is not None and candidate_barrier > 8.0 * barrier_scale)
            if high_alternative:
                alternative_counter += 1
                alt_label = f"ALT{alternative_counter}"
                saddle_row["label"] = alt_label
                saddle_row["saddle_label"] = alt_label
                saddle_row["alternative_reason"] = "split saddle barrier greatly exceeds existing sequential steps"
                alternatives.append(saddle_row)
                queued_edges = [(seg_left, middle, depth + 1), (middle, seg_right, depth + 1)]
                for queued in reversed(queued_edges):
                    if (queued[0], queued[1]) not in saddles_by_edge:
                        queue.insert(0, queued)
                segment_record.update(
                    {
                        "status": "split_alternative_high_saddle",
                        "alternative": alt_label,
                        "alternative_reason": saddle_row["alternative_reason"],
                        "landed_pair": landed_pair,
                        "inserted_minimum": middle,
                        "candidate_edge": list(edge),
                        "candidate_barrier": float(candidate_barrier),
                        "barrier_scale": float(barrier_scale),
                        "queued_edges": [[seg_left, middle], [middle, seg_right]],
                        "irc_connected": False,
                    }
                )
            else:
                saddles_by_edge[edge] = saddle_row
                queue.insert(0, remaining)
                segment_record.update(
                    {
                        "status": "split",
                        "saddle": saddle_label,
                        "landed_pair": landed_pair,
                        "inserted_minimum": middle,
                        "resolved_edge": list(edge),
                        "queued_edge": [remaining[0], remaining[1]],
                        "irc_connected": False,
                    }
                )
        segment_summaries.append(segment_record)

    resolved_edges = [(order[index], order[index + 1]) for index in range(len(order) - 1)]
    success = bool(resolved_edges and all(edge in saddles_by_edge for edge in resolved_edges))
    combined_rows: list[dict[str, Any]] = []
    combined_states: list[np.ndarray] = []
    path_chain: list[dict[str, Any]] = []
    arc_length = 0.0
    previous_positions: np.ndarray | None = None

    def append_combined_row(source_row: dict[str, Any], positions: np.ndarray, *, point: str | None, point_type: str | None, segment: str) -> None:
        nonlocal arc_length, previous_positions
        current = np.asarray(positions, dtype=float).copy()
        if previous_positions is not None:
            arc_length += float(np.linalg.norm(current - previous_positions))
        energy = float(energy_gradient_hessian(model, current, include_hessian=False)[0])
        row = {
            **{key: value for key, value in source_row.items() if key not in {"arc_length", "s", "state_index", "index"}},
            "index": len(combined_rows),
            "state_index": len(combined_states),
            "arc_length": float(arc_length),
            "s": float(arc_length),
            "E": energy,
            "E_rel": float(energy - baseline),
            "point": point,
            "point_type": point_type,
            "segment": segment,
            "source": "chain_irc_descent",
            # Always recompute from `current` rather than trust source_row: the
            # unresolved-gap fallback path calls this with source_row={} (no
            # inherited local_row), so self_intersections must not depend on
            # which branch populated this row.
            "self_intersections": _self_intersection_json(model, current),
        }
        if reaction is not None:
            row["reaction_h"] = reaction_value(current, reaction)
        combined_rows.append(row)
        combined_states.append(current)
        previous_positions = current

    if success:
        for index, label in enumerate(order):
            minimum = minima[label]
            state_index = len(combined_states)
            if index == 0:
                append_combined_row({}, minimum["positions"], point=label, point_type="minimum", segment="endpoint")
            path_chain.append(_stationary_json({**minimum, "type": "minimum"}, state_index=state_index, model=model))
            if index >= len(order) - 1:
                continue
            edge = (label, order[index + 1])
            saddle_row = saddles_by_edge[edge]
            local_summary = saddle_row["irc_summary"]
            local_states = saddle_row["irc_states"]
            local_rows = local_summary.get("path_rows", [])
            for local_index, local_row in enumerate(local_rows):
                if index > 0 and local_index == 0:
                    continue
                local_state_index = int(local_row.get("state_index", local_row.get("index", 0)))
                if local_state_index < 0 or local_state_index >= len(local_states):
                    continue
                point = local_row.get("point")
                point_type = local_row.get("point_type")
                if point == "saddle":
                    point = saddle_row["label"]
                    point_type = "saddle"
                append_combined_row(
                    local_row,
                    local_states[local_state_index],
                    point=None if point is None else str(point),
                    point_type=None if point_type is None else str(point_type),
                    segment=f"{edge[0]}->{edge[1]}",
                )
            saddle_state_index = next(
                (
                    int(row["state_index"])
                    for row in combined_rows
                    if row.get("point") == saddle_row["label"]
                ),
                None,
            )
            path_chain.append(_stationary_json(saddle_row, state_index=saddle_state_index, model=model))
    else:
        path_chain = []
        for index, label in enumerate(order):
            minimum = minima[label]
            if previous_positions is None or float(np.linalg.norm(minimum["positions"] - previous_positions)) > 1.0e-10:
                append_combined_row(
                    {},
                    minimum["positions"],
                    point=label,
                    point_type="minimum",
                    segment="endpoint" if index == 0 else "unresolved_gap_endpoint",
                )
            state_index = len(combined_states) - 1 if combined_states else None
            path_chain.append(_stationary_json({**minimum, "type": "minimum"}, state_index=state_index, model=model))
            if index >= len(order) - 1:
                continue
            edge = (label, order[index + 1])
            if edge in saddles_by_edge:
                saddle_row = saddles_by_edge[edge]
                append_combined_row(
                    {},
                    saddle_row["positions"],
                    point=str(saddle_row["label"]),
                    point_type="saddle",
                    segment=f"{edge[0]}->{edge[1]}",
                )
                saddle_state_index = next(
                    (
                        int(row["state_index"])
                        for row in combined_rows
                        if row.get("point") == saddle_row["label"]
                    ),
                    None,
                )
                path_chain.append(_stationary_json(saddle_row, state_index=saddle_state_index, model=model))

    segment_barriers: list[dict[str, Any]] = []
    forward_barrier = None
    forward_segment = None
    reverse_barrier = None
    reverse_segment = None
    for edge in resolved_edges:
        if edge not in saddles_by_edge:
            continue
        left, right = edge
        saddle_row = saddles_by_edge[edge]
        fwd = float(saddle_row["energy"] - minima[left]["energy"])
        rev = float(saddle_row["energy"] - minima[right]["energy"])
        row = {
            "from": left,
            "to": right,
            "saddle": str(saddle_row["label"]),
            "saddle_E": float(saddle_row["energy"]),
            "E_abs": float(saddle_row["energy"]),
            "saddle_E_rel": float(saddle_row["E_rel"]),
            "forward_barrier": fwd,
            "reverse_barrier": rev,
            "saddle_label": str(saddle_row["label"]),
            "barrier_fwd": fwd,
            "barrier_rev": rev,
            "irc_landed": [str(item) for item in saddle_row["connects"]],
            "confirmed_index1": bool(saddle_row["index"] == 1 and saddle_row["status_label"] == "confirmed_index1_chain"),
            "irc_connected": bool(set(saddle_row["connects"]) == {left, right}),
        }
        segment_barriers.append(row)
        if forward_barrier is None or fwd > forward_barrier:
            forward_barrier = fwd
            forward_segment = row
        if reverse_barrier is None or rev > reverse_barrier:
            reverse_barrier = rev
            reverse_segment = row

    all_saddles = [saddles_by_edge[edge] for edge in resolved_edges if edge in saddles_by_edge]
    all_confirmed = bool(all_saddles and all(row["index"] == 1 and row["status_label"] == "confirmed_index1_chain" for row in all_saddles))
    all_connected = bool(success and all(set(row["connects"]) == {edge[0], edge[1]} for edge, row in saddles_by_edge.items() if edge in resolved_edges))
    best_saddle = None
    if forward_segment is not None:
        best_saddle = saddles_by_edge[(str(forward_segment["from"]), str(forward_segment["to"]))]["saddle"]
    path_chain_self_intersecting = [
        entry for entry in path_chain if not entry.get("self_intersections", {}).get("clean", True)
    ]
    chain_feasible = bool(not path_chain_self_intersecting)
    summary = {
        "available": True,
        "method": "deterministic_energy_weighted_climbing_string_plus_localized_rfo_irc",
        "success": success,
        "noise_seed": int(noise_seed),
        "image_count": int(image_count),
        "string_iterations": int(string_iterations),
        "chain_climbing_enabled": bool(climbing),
        "chain_climbing_used": bool(
            any(row.get("chain_climbing_used") for row in climbing_diagnostics_by_segment)
        ),
        "climbing_diagnostics": climbing_diagnostics_by_segment,
        "order": list(order),
        "minima": [
            _stationary_json({**minima[label], "type": "minimum"}, model=model)
            for label in order
        ],
        "saddles": [
            _stationary_json(row, model=model)
            for row in all_saddles
        ],
        "alternatives": [
            _stationary_json(row, model=model)
            for row in alternatives
        ],
        "segments": segment_barriers,
        "segment_searches": segment_summaries,
        "attempts": attempts,
        "band_rows": band_rows_by_segment,
        "path_chain": path_chain,
        "path_rows": combined_rows,
        "state_count": len(combined_states),
        "all_saddles_confirmed_index1": all_confirmed,
        "all_segments_irc_connected": all_connected,
        "feasible": chain_feasible,
        "self_intersecting_stations": [
            {"label": entry["label"], "pair_count": entry["self_intersections"]["pair_count"]}
            for entry in path_chain_self_intersecting
        ],
        "rate_limiting_barrier": {
            "forward_A_to_B": {
                "barrier": None if forward_barrier is None else float(forward_barrier),
                "segment": forward_segment,
            },
            "reverse_B_to_A": {
                "barrier": None if reverse_barrier is None else float(reverse_barrier),
                "segment": reverse_segment,
            },
        },
    }
    return summary, combined_states, best_saddle


def _is_degenerate_geometry_error(exc: BaseException) -> bool:
    return isinstance(exc, DegenerateGeometryError) or "degenerate hinge geometry" in str(exc)


def _degenerate_certify_summary(
    payload: dict[str, Any],
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    model_path: Path | None,
    model_hash: str | None,
    reaction: ReactionCoordinate,
    out_dir: Path | None,
    exc: BaseException,
) -> dict[str, Any]:
    iteration = getattr(exc, "iteration", None)
    stage = getattr(exc, "stage", "unknown")
    iteration_label = str(iteration) if isinstance(iteration, int) else "unknown"
    threshold = 0.01 * shortest_bar_length(model)
    try:
        branch_in = branch_id(model, positions)
    except Exception:
        branch_in = None
    summary = {
        "schema": "analyze_ab_certify_v1",
        "inputs": {
            "model": str(model_path) if model_path is not None else None,
            "model_hash": model_hash,
            "reaction": reaction.name,
            "reaction_nodes": list(reaction.nodes),
            "reaction_axis": reaction.axis_name,
            "rest_angle_scale": float(model.metadata.get("rest_angle_scale", 1.0)),
        },
        "certify": {
            "ok": False,
            "success": False,
            "message": (
                "certify failed: degenerate geometry at iteration "
                f"{iteration_label} during {stage}; possible rest-angle/fold-progress mismatch. {exc}"
            ),
            "error_code": "degenerate_geometry",
            "error_stage": stage,
            "iteration": iteration,
            "iterations": iteration,
            "E_abs": None,
            "drift": None,
            "drift_warn": True,
            "drift_threshold": threshold,
            "branchId_in": branch_in,
            "branchId": None,
            "branch_ok": False,
            "residual": None,
        },
        "stability_local": {
            "min_eig": None,
            "cond": None,
            "max_grad": None,
        },
        "state": {
            "positions": np.asarray(positions, dtype=float).tolist(),
            "reaction_h": _optional_reaction_value(np.asarray(positions, dtype=float), reaction),
        },
        "artifacts": {},
    }
    if out_dir is not None:
        out_dir.mkdir(parents=True, exist_ok=True)
        summary["artifacts"]["certify_json"] = str(out_dir / "certify.json")
        summary["artifacts"]["certified_state_json"] = str(out_dir / "certified_state.json")
    return summary


def certify_single_snapshot(
    payload: dict[str, Any],
    model: BarHingeModel,
    positions: np.ndarray,
    *,
    model_path: Path | None = None,
    model_hash: str | None = None,
    reaction: ReactionCoordinate,
    out_dir: Path | None = None,
    maxiter: int = CERTIFY_MAXITER,
    include_stability: bool = True,
) -> dict[str, Any]:
    """Certify one UI-marked state before it is used as an A/B endpoint.

    Full A/B basin certification still happens inside analyze_barrier(), where both
    wells are known. This endpoint-level certificate is the fail-loud Mark A/B gate:
    it statically relaxes the snapshot with anchors fixed, checks branch continuity,
    and returns the polished coordinates that the UI stores.
    """

    anchor_nodes = default_anchor_nodes(payload, model)
    branch_in = branch_id(model, positions)
    try:
        solved = solve_constrained(model, positions, fixed_nodes=anchor_nodes, maxiter=maxiter)
        branch_out = branch_id(model, solved.positions)
        drift = float(np.max(np.linalg.norm(solved.positions - positions, axis=1)))
        threshold = 0.01 * shortest_bar_length(model)
        if include_stability:
            eigvals, grad = hessian_eigs(model, solved.positions, fixed_nodes=anchor_nodes)
        else:
            eigvals = np.asarray([], dtype=float)
            grad = solved.max_free_grad
    except ValueError as exc:
        if _is_degenerate_geometry_error(exc):
            return _degenerate_certify_summary(
                payload,
                model,
                positions,
                model_path=model_path,
                model_hash=model_hash,
                reaction=reaction,
                out_dir=out_dir,
                exc=exc,
            )
        raise
    branch_ok = bool(branch_in == branch_out)
    threshold = 0.01 * shortest_bar_length(model)
    drift_warn = bool(drift > threshold)
    ok = bool(solved.success and branch_ok and not drift_warn)
    message = solved.message
    if solved.success and (drift_warn or not branch_ok):
        reasons = []
        if drift_warn:
            reasons.append(f"drift {drift:.6g} exceeds threshold {threshold:.6g}")
        if not branch_ok:
            reasons.append("branch changed during certify")
        message = f"certify failed: {'; '.join(reasons)} (solver: {solved.message})"
    summary = {
        "schema": "analyze_ab_certify_v1",
        "inputs": {
            "model": str(model_path) if model_path is not None else None,
            "model_hash": model_hash,
            "reaction": reaction.name,
            "reaction_nodes": list(reaction.nodes),
            "reaction_axis": reaction.axis_name,
            "rest_angle_scale": float(model.metadata.get("rest_angle_scale", 1.0)),
        },
        "certify": {
            "ok": ok,
            "success": bool(solved.success),
            "message": message,
            "iterations": int(solved.iterations),
            "E_abs": float(solved.energy),
            "drift": drift,
            "drift_warn": drift_warn,
            "drift_threshold": threshold,
            "branchId_in": branch_in,
            "branchId": branch_out,
            "branch_ok": branch_ok,
            "residual": float(solved.max_free_grad),
            "self_intersections": _self_intersection_json(model, solved.positions),
        },
        "stability_local": {
            "min_eig": float(np.min(eigvals)) if eigvals.size else None,
            "cond": float(np.max(np.abs(eigvals)) / max(np.min(np.abs(eigvals)), EPS)) if eigvals.size else None,
            "max_grad": grad,
        },
        "state": {
            "positions": solved.positions.tolist(),
            "reaction_h": _optional_reaction_value(solved.positions, reaction),
        },
        "artifacts": {},
    }
    if out_dir is not None:
        out_dir.mkdir(parents=True, exist_ok=True)
        summary["artifacts"]["certify_json"] = str(out_dir / "certify.json")
        summary["artifacts"]["certified_state_json"] = str(out_dir / "certified_state.json")
    return summary


def analyze_barrier(
    payload: dict[str, Any],
    model: BarHingeModel,
    *,
    model_path: Path | None = None,
    model_hash: str | None = None,
    state_a: np.ndarray | None = None,
    state_b: np.ndarray,
    reaction: ReactionCoordinate,
    steps: int = 21,
    refine: int = 25,
    dump_states: bool = False,
    out_dir: Path | None = None,
    saddle_method: str = "auto",
    minmode_alphas: Sequence[float] = DEFAULT_MINMODE_ALPHAS,
    minmode_maxiter: int = 80,
    saddle_seeds: Sequence[tuple[str, np.ndarray]] = (),
    initial_path: Sequence[tuple[str, np.ndarray]] = (),
    arclength_initial_load: float = DEFAULT_ARCLENGTH_INITIAL_LOAD,
    arclength_max_icr: int = DEFAULT_ARCLENGTH_MAXICR,
    chain_images: int = DEFAULT_CHAIN_IMAGES,
    chain_iterations: int = DEFAULT_CHAIN_STRING_ITERATIONS,
    chain_climbing: bool = True,
    gauge_mode: str = "auto",
    progress: ProgressCallback | None = None,
    contact: ContactSettings | None = None,
) -> tuple[dict[str, Any], list[np.ndarray]]:
    contact_settings = _resolved_contact_settings(model, contact)
    if contact_settings is not None and contact_settings.initial_states_dir is None and model_path is not None:
        auto_initial_dir = Path(model_path).parent / "out" / "states"
        if auto_initial_dir.exists():
            contact_settings = replace(contact_settings, initial_states_dir=auto_initial_dir)
    method = _select_saddle_method(saddle_method, reaction)
    selected_method = method if method in {"minmode", "arclength"} else "sweep"
    auto_minmode_fallback = False
    minmode_wide_fallback = False
    minmode_wide_alphas: tuple[float, ...] = ()
    auto_arclength_fallback = False
    auto_arclength_primary = False
    chain_arclength_fallback = False
    auto_conditioning: dict[str, Any] | None = None
    a_input = model.positions0.copy() if state_a is None else np.asarray(state_a, dtype=float).copy()
    b_input = np.asarray(state_b, dtype=float).copy()
    reaction = _bind_reaction_coordinate(reaction, a_input, b_input)
    gauge = make_gauge_spec(payload, model, reference=a_input, mode=gauge_mode)
    anchor_nodes = gauge.fixed_nodes
    gauge_components = gauge.fixed_components
    rigid_shift = gauge.rigid_shift
    if method == "sweep" and rigid_shift and not anchor_nodes and not gauge_components:
        raise ValueError(
            "scalar reaction sweep is gauge-underdetermined for an anchor-free model: "
            "a world-coordinate displacement can be satisfied by rigid motion; "
            "use --gauge-mode pin_321 or add payload anchors"
        )
    cert_a = certify_state(
        "A",
        model,
        a_input,
        anchor_nodes=anchor_nodes,
        fixed_components=gauge_components,
        state_a_ref=a_input,
        state_b_ref=b_input,
        reaction=reaction,
    )
    cert_b = certify_state(
        "B",
        model,
        b_input,
        anchor_nodes=anchor_nodes,
        fixed_components=gauge_components,
        state_a_ref=a_input,
        state_b_ref=b_input,
        reaction=reaction,
    )
    baseline = cert_a.energy
    _emit_progress(progress, "certify", 1, 1, 0.08, "certified A/B endpoints")
    eig_a, grad_a = hessian_eigs(
        model,
        cert_a.positions,
        fixed_nodes=anchor_nodes,
        fixed_components=gauge_components,
        rigid_shift=rigid_shift,
    )
    eig_b, grad_b = hessian_eigs(
        model,
        cert_b.positions,
        fixed_nodes=anchor_nodes,
        fixed_components=gauge_components,
        rigid_shift=rigid_shift,
    )
    if method == "auto":
        route_eig_a = eig_a
        route_grad_a = grad_a
        route_eig_b = eig_b
        route_grad_b = grad_b
        route_gauge = gauge.mode
        if reaction.kind == "chord":
            auto_conditioning = {
                "primary_method": "arclength",
                "reason": "chord reaction is a full-coordinate projection and is only valid for arclength",
                "thresholds": {
                    "min_eig_lt_arclength": AUTO_ARCLENGTH_MIN_EIG_THRESHOLD,
                    "cond_gt_arclength": AUTO_ARCLENGTH_COND_THRESHOLD,
                },
                "A": _eig_conditioning(eig_a, grad_a),
                "B": _eig_conditioning(eig_b, grad_b),
                "min_endpoint_eig": float(np.min(eig_a)) if eig_a.size and eig_b.size else math.inf,
                "max_endpoint_cond": None,
                "route_gauge": route_gauge,
            }
            selected_method = "arclength"
            auto_arclength_primary = True
        else:
            if rigid_shift and not anchor_nodes and not gauge_components and model.node_count >= 3:
                route_components = _gauge_321_components(model, cert_a.positions)
                route_eig_a, route_grad_a = hessian_eigs(
                    model,
                    cert_a.positions,
                    fixed_nodes=(),
                    fixed_components=route_components,
                    rigid_shift=False,
                )
                route_eig_b, route_grad_b = hessian_eigs(
                    model,
                    cert_b.positions,
                    fixed_nodes=(),
                    fixed_components=route_components,
                    rigid_shift=False,
                )
                route_gauge = "pin_321_route_for_anchor_free_projection"
            auto_conditioning = _auto_conditioning_route(route_eig_a, route_grad_a, route_eig_b, route_grad_b)
            auto_conditioning["analysis_gauge"] = gauge.mode
            auto_conditioning["route_gauge"] = route_gauge
            selected_method = str(auto_conditioning["primary_method"])
            auto_arclength_primary = selected_method == "arclength"
    _emit_progress(progress, "certify", 1, 1, 0.12, "certified endpoint conditioning")
    release_b = _release_hold(
        model,
        cert_b.positions,
        anchor_nodes=anchor_nodes,
        fixed_components=gauge_components,
        state_a=cert_a.positions,
        state_b=b_input,
        reaction=reaction,
    )
    release_hold_b_ok = bool(release_b["ok"] and cert_b.basin_ok)
    endpoint_ok = bool(cert_a.branch_ok and cert_b.branch_ok and cert_a.basin_ok and cert_b.basin_ok)
    saddle: SaddleResult | None = None
    all_states: list[np.ndarray] = []
    coarse_rows: list[dict[str, Any]] = []
    refined_rows: list[dict[str, Any]] = []
    coarse_peak: dict[str, Any] | None = None
    refined_peak: dict[str, Any] | None = None
    interior_peak = False
    path_multivalued = False
    minmode_attempts: list[dict[str, Any]] = []
    minmode_linear_rows: list[dict[str, Any]] = []
    arclength_rows: list[dict[str, Any]] = []
    arclength_attempts: list[dict[str, Any]] = []
    arclength_path_status: dict[str, Any] | None = None
    scalar_reaction_rows: list[dict[str, Any]] = []
    scalar_reaction_refined_rows: list[dict[str, Any]] = []
    sweep_force_root_rows: list[dict[str, Any]] = []
    chain_summary: dict[str, Any] | None = None
    chain_states: list[np.ndarray] = []
    saddle_error: dict[str, Any] | None = None
    sweep_path_diagnostics: dict[str, Any] = {
        "valid": None,
        "branch_jump_detected": False,
        "events": [],
        "reasons": [],
    }

    if saddle_seeds and method != "minmode":
        raise ValueError("--saddle-seeds is an unordered min-mode input; use --saddle-method minmode")
    if initial_path and method != "chain":
        raise ValueError("--initial-path is an ordered band input; use --saddle-method chain")
    seed_mask = _free_mask(model, anchor_nodes, gauge_components)
    prepared_saddle_seeds = [
        (str(label), _enforce_fixed_seed(np.asarray(seed, dtype=float), cert_a.positions, seed_mask))
        for label, seed in saddle_seeds
    ]
    prepared_saddle_seeds.sort(
        key=lambda item: float(energy_gradient_hessian(model, item[1], include_hessian=False)[0]),
        reverse=True,
    )
    prepared_initial_path, initial_path_diagnostics = _prepare_initial_path_images(
        model,
        initial_path,
        state_a=cert_a.positions,
        state_b=cert_b.positions,
        fixed_nodes=anchor_nodes,
        fixed_components=gauge_components,
        image_count=chain_images,
    )

    if method == "chain" and rigid_shift:
        # A chain band needs a fixed coordinate frame: otherwise its image-to-image
        # distance and tangent forces contain arbitrary rigid drift. A 3-2-1 gauge removes
        # exactly those six rigid modes without adding elastic support. Never silently
        # change the requested algorithm; require the caller to choose that gauge.
        raise ValueError(
            "chain requires a non-rigid gauge for an anchor-free model; "
            "use --gauge-mode pin_321 (coordinate-only rigid-mode removal) or add payload anchors"
        )
    if method == "chain" and not anchor_nodes and not gauge_components:
        raise ValueError(
            "chain requires an effective gauge; --gauge-mode anchors found no payload anchors, "
            "so use --gauge-mode pin_321 or add payload anchors"
        )

    if method == "chain":
        selected_method = "chain"
        _emit_progress(progress, "chain", 0, 1, 0.10, "starting reaction-coordinate-free chain search")
        try:
            if contact_settings is not None:
                chain_summary, chain_states, chain_rate_saddle = contact_chain_path_search(
                    model,
                    cert_a.positions,
                    cert_b.positions,
                    fixed_nodes=anchor_nodes,
                    fixed_components=gauge_components,
                    rigid_shift=rigid_shift,
                    baseline=baseline,
                    reaction=reaction,
                    progress=progress,
                    image_count=chain_images,
                    string_iterations=chain_iterations,
                    climbing=chain_climbing,
                    contact=contact_settings,
                    initial_images=prepared_initial_path,
                )
            else:
                chain_summary, chain_states, chain_rate_saddle = chain_of_states_path_search(
                    model,
                    cert_a.positions,
                    cert_b.positions,
                    fixed_nodes=anchor_nodes,
                    fixed_components=gauge_components,
                    rigid_shift=rigid_shift,
                    baseline=baseline,
                    reaction=reaction,
                    progress=progress,
                    image_count=chain_images,
                    string_iterations=chain_iterations,
                    climbing=chain_climbing,
                    initial_images=prepared_initial_path,
                )
            saddle = chain_rate_saddle
            if dump_states:
                all_states = list(chain_states)
        except Exception as exc:
            saddle_error = {
                "stage": "chain_search",
                "type": type(exc).__name__,
                "message": str(exc),
            }

    run_sweep = method == "sweep" or (method == "auto" and selected_method == "sweep")
    if run_sweep:
        if rigid_shift and not anchor_nodes and not gauge_components:
            raise ValueError(
                "scalar reaction sweep is gauge-underdetermined for an anchor-free model: "
                "a world-coordinate displacement can be satisfied by rigid motion; "
                "use --gauge-mode pin_321 or add payload anchors"
            )
        h_a = reaction_value(cert_a.positions, reaction)
        h_b = reaction_value(cert_b.positions, reaction)
        h_values = np.linspace(h_a, h_b, max(2, int(steps)))
        _emit_progress(progress, "saddle_search", 0, int(steps), 0.10, "reaction sweep")
        coarse_rows, coarse_states = sweep_reaction(
            model,
            cert_a.positions,
            anchor_nodes=anchor_nodes,
            fixed_components=gauge_components,
            reaction=reaction,
            h_values=h_values,
            dump_positions=dump_states,
        )
        coarse_peak = _peak_row(coarse_rows, baseline)
        peak_idx = int(coarse_peak["index"])
        interior_peak = 0 < peak_idx < len(coarse_rows) - 1
        if interior_peak and refine > 1:
            h0 = coarse_rows[peak_idx - 1]["h"]
            h1 = coarse_rows[peak_idx + 1]["h"]
            seed_index = peak_idx - 1
            seed = coarse_states[seed_index] if dump_states and coarse_states else cert_a.positions
            if not dump_states:
                seed = cert_a.positions
                for row in coarse_rows[:seed_index + 1]:
                    solved = solve_at_reaction(
                        model,
                        seed,
                        anchor_nodes=anchor_nodes,
                        fixed_components=gauge_components,
                        reaction=reaction,
                        h_value=float(row["h"]),
                    )
                    seed = solved.positions
            _emit_progress(progress, "refine", 0, int(refine), 0.55, "refining reaction peak")
            refined_rows, refined_states = sweep_reaction(
                model,
                seed,
                anchor_nodes=anchor_nodes,
                fixed_components=gauge_components,
                reaction=reaction,
                h_values=np.linspace(float(h0), float(h1), int(refine)),
                dump_positions=True,
            )
        else:
            refined_rows = coarse_rows
            refined_states = coarse_states if coarse_states else []
        refined_peak = _peak_row(refined_rows, baseline)
        refined_state = refined_states[int(refined_peak["index"])] if refined_states else cert_a.positions
        force_root_candidates, sweep_force_root_rows = _sweep_force_root_candidates(
            refined_rows,
            refined_states,
        )
        if force_root_candidates:
            refined_state = max(
                force_root_candidates,
                key=lambda item: float(energy_gradient_hessian(model, item[1], include_hessian=False)[0]),
            )[1]
        sweep_path_diagnostics = _sweep_path_diagnostics(
            model,
            coarse_rows,
            coarse_states,
            state_a=cert_a.positions,
            state_b=cert_b.positions,
            energy_a=cert_a.energy,
            energy_b=cert_b.energy,
            fixed_nodes=anchor_nodes,
            fixed_components=gauge_components,
            additional_rows=() if refined_rows is coarse_rows else refined_rows,
        )
        path_multivalued = bool(
            sweep_path_diagnostics["branch_jump_detected"]
            or not sweep_path_diagnostics["valid"]
        )
        scalar_reaction_rows = list(coarse_rows)
        scalar_reaction_refined_rows = list(refined_rows)
        sweep_bistable = bool(
            interior_peak
            and release_hold_b_ok
            and endpoint_ok
            and sweep_path_diagnostics["valid"]
        )
        if sweep_bistable and not path_multivalued:
            try:
                saddle = _legacy_newton_polish_saddle(
                    model,
                    refined_state,
                    fixed_nodes=anchor_nodes,
                    fixed_components=gauge_components,
                    rigid_shift=rigid_shift,
                )
            except Exception as exc:
                saddle_error = {
                    "stage": "sweep_polish",
                    "type": type(exc).__name__,
                    "message": str(exc),
                }
        all_states = coarse_states + refined_states if dump_states and refined_states else coarse_states

    if method == "minmode":
        selected_method = "minmode"
        requested_minmode_alphas = tuple(float(alpha) for alpha in minmode_alphas)
        _emit_progress(
            progress,
            "saddle_search",
            0,
            max(1, len(requested_minmode_alphas) * int(minmode_maxiter)),
            0.10,
            "starting min-mode saddle search",
        )
        minmode_states: list[np.ndarray] = []
        try:
            saddle, default_rows, default_attempts, default_states = minmode_saddle_search(
                model,
                cert_a.positions,
                cert_b.positions,
                fixed_nodes=anchor_nodes,
                fixed_components=gauge_components,
                rigid_shift=rigid_shift,
                baseline=baseline,
                alphas=requested_minmode_alphas,
                maxiter=minmode_maxiter,
                external_seeds=prepared_saddle_seeds,
                progress=progress,
            )
            minmode_linear_rows.extend({**row, "seed_scope": "requested"} for row in default_rows)
            minmode_attempts.extend({**row, "seed_scope": "requested"} for row in default_attempts)
            minmode_states.extend(default_states)
        except Exception as exc:
            saddle_error = {
                "stage": "minmode_search",
                "type": type(exc).__name__,
                "message": str(exc),
            }

        # Default seeds intentionally stay close to A and are fast on the common path.
        # Only expand the chord search after that path fails to certify an index-1
        # saddle. Explicit caller-provided alpha schedules remain authoritative.
        if (
            not _confirmed_saddle(saddle)
            and requested_minmode_alphas == tuple(DEFAULT_MINMODE_ALPHAS)
        ):
            minmode_wide_fallback = True
            minmode_wide_alphas = tuple(WIDE_MINMODE_FALLBACK_ALPHAS)
            _emit_progress(
                progress,
                "saddle_search",
                0,
                max(1, len(minmode_wide_alphas) * int(minmode_maxiter)),
                0.10,
                "no confirmed default min-mode seed; expanding to wide A->B seeds",
            )
            try:
                wide_saddle, wide_rows, wide_attempts, wide_states = minmode_saddle_search(
                    model,
                    cert_a.positions,
                    cert_b.positions,
                    fixed_nodes=anchor_nodes,
                    fixed_components=gauge_components,
                    rigid_shift=rigid_shift,
                    baseline=baseline,
                    alphas=minmode_wide_alphas,
                    maxiter=minmode_maxiter,
                    progress=progress,
                )
                minmode_linear_rows.extend({**row, "seed_scope": "wide_fallback"} for row in wide_rows)
                minmode_attempts.extend({**row, "seed_scope": "wide_fallback"} for row in wide_attempts)
                minmode_states.extend(wide_states)
                if _confirmed_saddle(wide_saddle) or (
                    wide_saddle is not None
                    and not _confirmed_saddle(saddle)
                    and (
                        saddle is None
                        or (wide_saddle.max_grad, wide_saddle.energy) < (saddle.max_grad, saddle.energy)
                    )
                ):
                    saddle = wide_saddle
                if _confirmed_saddle(saddle):
                    saddle_error = None
            except Exception as exc:
                saddle_error = {
                    "stage": "minmode_wide_fallback",
                    "type": type(exc).__name__,
                    "message": str(exc),
                }

        if dump_states:
            if all_states:
                all_states = [*all_states, *minmode_states]
            else:
                all_states = [cert_a.positions, *minmode_states, cert_b.positions]
        _emit_progress(progress, "refine", 1, 1, 0.82, "min-mode candidates polished")

    run_arclength = (
        method == "arclength"
        or (method == "auto" and selected_method == "arclength")
        or (method == "auto" and run_sweep and not interior_peak)
    )
    if run_arclength:
        selected_method = "arclength"
        auto_arclength_fallback = bool(method == "auto" and run_sweep and not interior_peak)
        _emit_progress(
            progress,
            "saddle_search",
            0,
            max(1, int(arclength_max_icr)),
            0.10,
            "starting MGDCM arclength path",
        )
        try:
            saddle, arclength_rows, arclength_attempts, arclength_states, arclength_path_status = arclength_saddle_search(
                model,
                cert_a.positions,
                cert_b.positions,
                fixed_nodes=anchor_nodes,
                fixed_components=gauge_components,
                rigid_shift=rigid_shift,
                baseline=baseline,
                reaction=reaction,
                initial_load_factor=arclength_initial_load,
                max_icr=arclength_max_icr,
                progress=progress,
                dump_positions=dump_states,
            )
            path_multivalued = bool(any(row.get("multivalue_jump") for row in arclength_rows))
            if dump_states:
                if all_states:
                    all_states = [*all_states, *arclength_states]
                else:
                    all_states = [cert_a.positions, *arclength_states, cert_b.positions]
        except Exception as exc:
            saddle_error = {
                "stage": "arclength_search",
                "type": type(exc).__name__,
                "message": str(exc),
            }

    _emit_progress(progress, "certify", 1, 1, 0.92, "certified local Hessians")
    forward = None
    reverse = None
    polished_json = _saddle_json(saddle, baseline)
    if selected_method == "chain" and chain_summary is not None and chain_summary.get("crest") is not None:
        polished_json = dict(chain_summary["crest"])
    if saddle is not None:
        polished_json["reaction_h"] = reaction_value(saddle.positions, reaction)
    confirmed_index1 = (
        bool(chain_summary.get("all_saddles_confirmed_index1"))
        if selected_method == "chain" and chain_summary is not None
        else _confirmed_saddle(saddle)
    )
    endpoint_stability_a = _stability_summary(
        model,
        cert_a.positions,
        fixed_nodes=anchor_nodes,
        fixed_components=gauge_components,
        rigid_shift=rigid_shift,
    )
    endpoint_stability_b = _stability_summary(
        model,
        cert_b.positions,
        fixed_nodes=anchor_nodes,
        fixed_components=gauge_components,
        rigid_shift=rigid_shift,
    )
    endpoints_stable = bool(endpoint_stability_a["stable_index0"] and endpoint_stability_b["stable_index0"])
    if selected_method == "chain" and chain_summary is not None:
        rate = chain_summary.get("rate_limiting_barrier", {})
        forward = (rate.get("forward_A_to_B") or {}).get("barrier")
        reverse = (rate.get("reverse_B_to_A") or {}).get("barrier")
    elif confirmed_index1:
        assert saddle is not None
        forward = float(saddle.energy - cert_a.energy)
        reverse = float(saddle.energy - cert_b.energy)
    barrier_positive = bool(
        forward is not None
        and reverse is not None
        and float(forward) > max(1.0e-8, 1.0e-8 * max(abs(cert_a.energy), abs(cert_b.energy), 1.0))
        and float(reverse) > max(1.0e-8, 1.0e-8 * max(abs(cert_a.energy), abs(cert_b.energy), 1.0))
    )
    irc_fixed_nodes = tuple(anchor_nodes)
    irc_fixed_components = tuple(gauge_components)
    irc_rigid_shift = rigid_shift
    irc_state_a = cert_a.positions
    irc_state_b = cert_b.positions
    if selected_method == "arclength" and arclength_path_status is not None:
        path_components = arclength_path_status.get("path_fixed_components") or []
        if path_components:
            irc_fixed_nodes = tuple(int(node) for node in arclength_path_status.get("path_fixed_nodes") or [])
            irc_fixed_components = _components_from_json(path_components)
            irc_rigid_shift = False
    if selected_method == "chain" and chain_summary is not None:
        irc_summary = {
            "available": True,
            "confirmed_connected": bool(chain_summary.get("all_segments_irc_connected")),
            "negative_mode_count": 1 if chain_summary.get("all_saddles_confirmed_index1") else None,
            "path_rows": chain_summary.get("path_rows", []),
            "state_count": int(chain_summary.get("state_count", 0)),
            "segments": chain_summary.get("segments", []),
            "source": "chain_of_states",
        }
        irc_states = chain_states
    else:
        irc_summary, irc_states = irc_descent_paths(
            model,
            saddle,
            state_a=irc_state_a,
            state_b=irc_state_b,
            reaction=reaction,
            fixed_nodes=irc_fixed_nodes,
            fixed_components=irc_fixed_components,
            rigid_shift=irc_rigid_shift,
            baseline=baseline,
        )
    for row in irc_summary.get("path_rows", []):
        if row.get("point") == "saddle" or row.get("point_type") == "saddle":
            polished_json["arc_length"] = float(row["arc_length"])
            break
    confirmed_connected = bool(irc_summary.get("confirmed_connected"))
    sweep_bistable = bool(
        selected_method == "sweep"
        and interior_peak
        and release_hold_b_ok
        and endpoint_ok
        and sweep_path_diagnostics.get("valid") is True
    )
    minmode_bistable = bool(selected_method == "minmode" and confirmed_index1 and release_hold_b_ok and endpoint_ok)
    arclength_bistable = bool(selected_method == "arclength" and confirmed_index1 and release_hold_b_ok and endpoint_ok)
    chain_bistable = bool(selected_method == "chain" and chain_summary and chain_summary.get("success") and endpoint_ok)
    bistable = bool(sweep_bistable or minmode_bistable or arclength_bistable or chain_bistable)
    bistable = bool(bistable and barrier_positive and endpoints_stable and confirmed_connected)
    if forward is None and sweep_bistable and refined_peak is not None:
        forward = float(refined_peak["E_rel"])
        reverse = float(refined_peak["E_rel"] - (cert_b.energy - cert_a.energy))
    stiff_a = reaction_directional_stiffness(
        model,
        cert_a.positions,
        reaction=reaction,
        fixed_nodes=anchor_nodes,
        fixed_components=gauge_components,
        rigid_shift=rigid_shift,
    )
    stiff_b = reaction_directional_stiffness(
        model,
        cert_b.positions,
        reaction=reaction,
        fixed_nodes=anchor_nodes,
        fixed_components=gauge_components,
        rigid_shift=rigid_shift,
    )
    k_a = stiff_a.get("k_dir")
    k_b = stiff_b.get("k_dir")
    stiffness_ratio = (
        float(k_b) / float(k_a)
        if k_a is not None and k_b is not None and abs(float(k_a)) > EPS
        else None
    )
    if selected_method == "chain" and chain_summary is not None:
        summary_rows = list(chain_summary.get("band_rows", []))
        summary_refined_rows = []
    else:
        summary_rows = arclength_rows if selected_method == "arclength" and arclength_rows else coarse_rows
        summary_refined_rows = [] if selected_method == "arclength" and arclength_rows else refined_rows
    coordinate = "scalar_reaction"
    if selected_method == "minmode":
        coordinate = "full_cartesian_minmode"
    elif selected_method == "arclength":
        coordinate = (
            "scalar_reaction_with_arclength_fallback"
            if auto_arclength_fallback
            else "mgdcm_arclength"
        )
    elif selected_method == "chain":
        coordinate = "full_cartesian_chain_of_states"
    endpoints_self_intersections = {
        "A": _self_intersection_json(model, cert_a.positions),
        "B": _self_intersection_json(model, cert_b.positions),
    }
    endpoints_clean = bool(
        endpoints_self_intersections["A"]["clean"] and endpoints_self_intersections["B"]["clean"]
    )
    band_feasibility = chain_summary.get("feasibility_check") if chain_summary is not None else None
    self_intersecting_stations = list(chain_summary.get("self_intersecting_stations", [])) if chain_summary is not None else []
    irc_path_rows = list(irc_summary.get("path_rows", []))
    irc_violations = [
        {
            "label": str(row.get("point") or f"irc_state_{row.get('state_index', row.get('index', 0))}"),
            "pair_count": int(row["self_intersections"]["pair_count"]),
            "kind": "irc_state",
        }
        for row in irc_path_rows
        if isinstance(row.get("self_intersections"), dict)
        and not bool(row["self_intersections"].get("clean"))
    ]
    self_intersecting_stations.extend(irc_violations)
    band_clean = bool(band_feasibility.get("clean")) if isinstance(band_feasibility, dict) else True
    path_clean = bool(band_clean and not self_intersecting_stations)
    worst_station = (
        max(self_intersecting_stations, key=lambda entry: entry["pair_count"])
        if self_intersecting_stations
        else None
    )
    checked_states = (
        int(band_feasibility.get("checked_states", 0))
        if isinstance(band_feasibility, dict)
        else int(2 + len(irc_path_rows))
    )
    if not endpoints_clean:
        feasibility_note = "A/B endpoint(s) self-intersect -- see certify.A/B.self_intersections (non-physical embedding)."
    elif not path_clean:
        feasibility_note = (
            f"path self-intersects at {len(self_intersecting_stations)} station(s) "
            f"(worst: {worst_station['label']} x{worst_station['pair_count']} pairs); "
            "rate_limiting_barrier is an upper bound over a non-physical (panel-crossing) "
            "path -- see PLAN_self_intersection_contact.md P2."
        )
    else:
        feasibility_note = "endpoints and path (if computed) are free of non-adjacent panel self-intersections."
    feasibility = {
        "endpoints_clean": endpoints_clean,
        "path_clean": path_clean,
        "checked_states": checked_states,
        "violations": (
            list(band_feasibility.get("violations", [])) if isinstance(band_feasibility, dict) else []
        ) + irc_violations,
        "worst_station": worst_station,
        "note": feasibility_note,
    }
    contact_summary: dict[str, Any] = {"enabled": False, "mode": "off"}
    if contact_settings is not None:
        if chain_summary is not None and isinstance(chain_summary.get("contact"), dict):
            contact_summary = dict(chain_summary["contact"])
            contact_summary["applied_to_path"] = bool(chain_summary.get("method") == "contact_penalty_string_band")
        else:
            active_at_crest = None
            active_triangles_at_crest = None
            min_distance_at_crest = None
            barrier_kind = None
            if saddle is not None:
                crest_contact = _contact_result_json(model, saddle.positions, contact_settings) or {}
                active_at_crest = int(crest_contact.get("active_pairs", 0))
                active_triangles_at_crest = int(crest_contact.get("active_triangle_pairs", 0))
                min_distance_at_crest = crest_contact.get("min_distance")
                barrier_kind = "contact_limited" if active_at_crest > 0 else "free_saddle"
            contact_summary = {
                "enabled": True,
                "mode": "penalty",
                "d0": float(contact_settings.d0),
                "k_c": float(contact_settings.stiffness),
                "active_pairs_at_crest": active_at_crest,
                "active_triangle_pairs_at_crest": active_triangles_at_crest,
                "min_distance_at_crest": min_distance_at_crest,
                "barrier_kind": barrier_kind,
                "initial_states_dir": None if contact_settings.initial_states_dir is None else str(contact_settings.initial_states_dir),
                "applied_to_path": False,
            }
    summary = {
        "schema": "analyze_ab_v1",
        "note": (
            "single-saddle result is an upper bound; localized lower path may exist"
            if selected_method in {"sweep", "minmode", "arclength"}
            else None
        ),
        "feasibility": feasibility,
        "inputs": {
            "model": str(model_path) if model_path is not None else None,
            "model_hash": model_hash,
            "reaction": reaction.name,
            "reaction_nodes": list(reaction.nodes),
            "reaction_axis": reaction.axis_name,
            "steps": int(steps),
            "refine": int(refine),
            "rest_angle_scale": float(model.metadata.get("rest_angle_scale", 1.0)),
            "gauge_mode_requested": gauge_mode,
            "gauge_mode": gauge.mode,
            "gauge_fixed_nodes": list(gauge.fixed_nodes),
            "gauge_fixed_components": [
                {"node": int(node), "axis": int(axis), "value": float(value)}
                for node, axis, value in gauge.fixed_components
            ],
            "rigid_shift": bool(gauge.rigid_shift),
            "gauge_note": gauge.note,
            "saddle_method_requested": saddle_method,
            "saddle_method": selected_method,
            "auto_minmode_fallback": auto_minmode_fallback,
            "minmode_wide_fallback": minmode_wide_fallback,
            "minmode_wide_alphas": list(minmode_wide_alphas),
            "auto_arclength_fallback": auto_arclength_fallback,
            "auto_arclength_primary": auto_arclength_primary,
            "chain_arclength_fallback": chain_arclength_fallback,
            "auto_primary_method": auto_conditioning["primary_method"] if auto_conditioning is not None else None,
            "auto_route_reason": auto_conditioning["reason"] if auto_conditioning is not None else None,
            "auto_endpoint_conditioning": auto_conditioning,
            "minmode_alphas": [float(a) for a in minmode_alphas] if selected_method == "minmode" else [],
            "saddle_seed_role": "unordered_saddle_candidates" if prepared_saddle_seeds else None,
            "saddle_seed_count": len(prepared_saddle_seeds),
            "saddle_seed_sources_ranked_by_energy": [label for label, _seed in prepared_saddle_seeds],
            "initial_path": initial_path_diagnostics,
            "arclength_initial_load": float(arclength_initial_load) if selected_method == "arclength" else None,
            "arclength_max_icr": int(arclength_max_icr) if selected_method == "arclength" else None,
            "chain_noise_seed": CHAIN_RANDOM_SEED if selected_method == "chain" else None,
            "chain_image_count": int(chain_images) if selected_method == "chain" else None,
            "chain_iterations": int(chain_iterations) if selected_method == "chain" else None,
            "chain_climbing": bool(chain_climbing) if selected_method == "chain" else None,
            "contact": contact_summary,
        },
        "contact": contact_summary,
        "certify": {
            "A": _cert_json(cert_a, baseline, model=model),
            "B": _cert_json(cert_b, baseline, model=model),
        },
        "sweep": {
            "reaction": reaction.name,
            "rows": [
                {**row, "E_rel": float(row["E"] - baseline)}
                for row in summary_rows
            ],
            "refined_rows": [
                {**row, "E_rel": float(row["E"] - baseline)}
                for row in summary_refined_rows
            ],
            "path_multivalued": path_multivalued,
            "path_diagnostics": sweep_path_diagnostics,
            "monotone_E": bool(
                all(summary_rows[i + 1]["E"] >= summary_rows[i]["E"] for i in range(len(summary_rows) - 1))
            ),
            "coordinate": coordinate,
            "scalar_reaction_rows": [
                {**row, "E_rel": float(row["E"] - baseline)}
                for row in scalar_reaction_rows
            ],
            "scalar_reaction_refined_rows": [
                {**row, "E_rel": float(row["E"] - baseline)}
                for row in scalar_reaction_refined_rows
            ],
            "force_root_candidates": sweep_force_root_rows,
            "linear_seed_rows": minmode_linear_rows,
            "minmode_attempts": minmode_attempts,
            "arclength_attempts": arclength_attempts,
            "arclength_path_status": arclength_path_status,
            "debug_coordinate": coordinate,
            "mep_guarantee": True if selected_method == "chain" else False if selected_method in {"minmode", "arclength"} else None,
        },
        "chain": chain_summary if chain_summary is not None else {"available": False},
        "path_chain": chain_summary.get("path_chain", []) if chain_summary is not None else [],
        "rate_limiting_barrier": (
            chain_summary.get("rate_limiting_barrier", {})
            if chain_summary is not None
            else {
                "forward_A_to_B": {"barrier": forward, "segment": None},
                "reverse_B_to_A": {"barrier": reverse, "segment": None},
            }
        ),
        "irc": {
            **irc_summary,
            "gauge_fixed_nodes": list(irc_fixed_nodes),
            "gauge_fixed_components": [
                {"node": int(node), "axis": int(axis), "value": float(value)}
                for node, axis, value in irc_fixed_components
            ],
            "rigid_shift": bool(irc_rigid_shift),
        },
        "barrier": {
            "coarse_peak": coarse_peak if sweep_bistable else None,
            "refined_peak": refined_peak if sweep_bistable else None,
            "polished_saddle": polished_json,
            "forward_A_to_B": forward,
            "reverse_B_to_A": reverse,
            "note": (
                "chain-of-states path; barriers are the maximum single-step saddle above the preceding/following minimum"
                if selected_method == "chain"
                else
                "min-mode confirms a local index-1 saddle connected to A; it is not a MEP guarantee"
                if selected_method == "minmode"
                else "MGDCM arclength fallback confirms a local index-1 saddle; it is not a MEP guarantee"
                if selected_method == "arclength"
                else None
            ),
            "saddle_error": saddle_error,
        },
        "stiffness": {
            "A": stiff_a,
            "B": stiff_b,
            "ratio": stiffness_ratio,
            "ratio_definition": "B.k_dir / A.k_dir",
            "units": "model energy per model length squared",
            "note": (
                "k_dir is the local Hessian stiffness along the chosen reaction coordinate; "
                "stability_local.min_eig is the global softest free mode. Their ordering can differ "
                "when the softest mode is not aligned with the pushed reaction direction."
            ),
        },
        "stability_local": {
            "A": {
                "min_eig": float(np.min(eig_a)) if eig_a.size else None,
                "cond": float(np.max(np.abs(eig_a)) / max(np.min(np.abs(eig_a)), EPS)) if eig_a.size else None,
                "max_grad": grad_a,
                "endpoint": endpoint_stability_a,
            },
            "B": {
                "min_eig": float(np.min(eig_b)) if eig_b.size else None,
                "cond": float(np.max(np.abs(eig_b)) / max(np.min(np.abs(eig_b)), EPS)) if eig_b.size else None,
                "max_grad": grad_b,
                "endpoint": endpoint_stability_b,
            },
        },
        "asserts": {
            "branch_continuity": bool(not path_multivalued),
            "sweep_path_valid": sweep_path_diagnostics.get("valid"),
            "branch_jump_detected": bool(sweep_path_diagnostics.get("branch_jump_detected")),
            "interior_peak": bool(interior_peak),
            "release_hold_B": release_hold_b_ok,
            "bistable": bool(bistable),
            "confirmed_index1": confirmed_index1,
            "barrier_positive": barrier_positive,
            "endpoints_stable": endpoints_stable,
            "confirmed_connected": confirmed_connected,
            "chain_success": bool(chain_summary.get("success")) if chain_summary is not None else None,
            "chain_all_saddles_confirmed_index1": (
                bool(chain_summary.get("all_saddles_confirmed_index1")) if chain_summary is not None else None
            ),
            "chain_all_segments_irc_connected": (
                bool(chain_summary.get("all_segments_irc_connected")) if chain_summary is not None else None
            ),
            "feasible": bool(endpoints_clean and path_clean),
            "release_hold": release_b,
        },
        "artifacts": {},
    }
    if out_dir is not None:
        out_dir.mkdir(parents=True, exist_ok=True)
        summary["artifacts"]["summary_json"] = str(out_dir / "summary.json")
        summary["artifacts"]["curve_png"] = str(out_dir / "energy_force_curve.png")
    if dump_states and irc_states:
        all_states = irc_states
    return summary, all_states


class PtdPushOracle:
    """Bookkeeping oracle for the reduced ptd-push positive control."""

    def run(self) -> dict[str, Any]:
        from scripts.run_single_vertex_snap import analyze_ptd_push_snap, sector_angles_from_deg

        result = analyze_ptd_push_snap(sector_angles_from_deg([60.0, 120.0, 60.0, 120.0]), boundary="both", push_steps=41)
        barriers = result["barriers"]
        return {
            "schema": "analyze_ab_energy_oracle_v1",
            "source": "scripts.run_single_vertex_snap.analyze_ptd_push_snap",
            "snap_barrier_A_to_B": float(barriers["snap_barrier_A_to_B"]),
            "reverse_barrier_B_to_A": float(barriers["reverse_barrier_B_to_A"]),
            "rows": barriers["path"],
            "bistable": bool(result["bistable"]),
            "hysteresis": barriers["hysteresis"],
        }


def run_ptd_push_oracle() -> dict[str, Any]:
    return PtdPushOracle().run()


def run_von_mises_truss_control(
    *,
    half_span: float = 1.0,
    rest_length: float = 1.1,
    stiffness: float = 10.0,
) -> dict[str, Any]:
    """Closed-form two-bar von Mises truss barrier with a numeric stationary check."""

    a = float(half_span)
    l0 = float(rest_length)
    k = float(stiffness)
    if not l0 > a > 0.0:
        raise ValueError("von Mises bistable truss requires rest_length > half_span > 0")

    def energy_y(y: float) -> float:
        length = math.sqrt(a * a + float(y) * float(y))
        return k * (length - l0) ** 2

    def grad_y(y: float) -> float:
        length = math.sqrt(a * a + float(y) * float(y))
        return 2.0 * k * (length - l0) * float(y) / length

    def hess_y(y: float) -> float:
        yv = float(y)
        length = math.sqrt(a * a + yv * yv)
        return 2.0 * k * (yv * yv / (length * length) + (length - l0) * (1.0 / length - yv * yv / (length**3)))

    well_y = math.sqrt(l0 * l0 - a * a)
    exact_barrier = energy_y(0.0) - energy_y(well_y)

    def minimize_from(seed: float) -> tuple[float, float]:
        result = minimize(
            lambda vec: energy_y(float(vec[0])),
            np.array([seed], dtype=float),
            jac=lambda vec: np.array([grad_y(float(vec[0]))], dtype=float),
            method="BFGS",
            options={"gtol": 1.0e-13, "maxiter": 100},
        )
        y_value = float(result.x[0])
        return y_value, energy_y(y_value)

    y_plus, e_plus = minimize_from(+well_y * 0.8)
    y_minus, e_minus = minimize_from(-well_y * 0.8)
    saddle = minimize(
        lambda vec: -energy_y(float(vec[0])),
        np.array([0.05 * well_y], dtype=float),
        jac=lambda vec: np.array([-grad_y(float(vec[0]))], dtype=float),
        method="BFGS",
        options={"gtol": 1.0e-13, "maxiter": 100},
    )
    saddle_y = float(saddle.x[0])
    saddle_e = energy_y(saddle_y)
    numeric_barrier = saddle_e - min(e_plus, e_minus)
    return {
        "schema": "analyze_ab_von_mises_truss_control_v1",
        "parameters": {
            "half_span": a,
            "rest_length": l0,
            "stiffness": k,
        },
        "analytic": {
            "well_y": well_y,
            "saddle_y": 0.0,
            "well_energy": 0.0,
            "saddle_energy": energy_y(0.0),
            "barrier": exact_barrier,
            "saddle_hessian": hess_y(0.0),
            "well_hessian": hess_y(well_y),
        },
        "numeric": {
            "well_y_plus": y_plus,
            "well_y_minus": y_minus,
            "well_energy_plus": e_plus,
            "well_energy_minus": e_minus,
            "saddle_y": saddle_y,
            "saddle_energy": saddle_e,
            "barrier": numeric_barrier,
            "saddle_index": 1 if hess_y(saddle_y) < 0.0 else 0,
            "well_index_plus": 0 if hess_y(y_plus) > 0.0 else 1,
            "well_index_minus": 0 if hess_y(y_minus) > 0.0 else 1,
        },
    }


def _unit_vector(vec: np.ndarray) -> np.ndarray:
    arr = np.asarray(vec, dtype=float)
    norm = float(np.linalg.norm(arr))
    if norm <= EPS:
        return np.zeros_like(arr)
    return arr / norm


def _rotation_matrix(axis: np.ndarray, angle: float) -> np.ndarray:
    x, y, z = _unit_vector(axis)
    c = math.cos(float(angle))
    s = math.sin(float(angle))
    one_c = 1.0 - c
    return np.array(
        [
            [c + x * x * one_c, x * y * one_c - z * s, x * z * one_c + y * s],
            [y * x * one_c + z * s, c + y * y * one_c, y * z * one_c - x * s],
            [z * x * one_c - y * s, z * y * one_c + x * s, c + z * z * one_c],
        ],
        dtype=float,
    )


def _ptd_sector_angles() -> np.ndarray:
    return np.deg2rad(np.array([60.0, 120.0, 60.0, 120.0], dtype=float))


def _ptd_crease_dirs(sectors: np.ndarray) -> list[np.ndarray]:
    dirs: list[np.ndarray] = []
    angle = 0.0
    for sector in sectors:
        dirs.append(np.array([math.cos(angle), math.sin(angle), 0.0], dtype=float))
        angle += float(sector)
    return dirs


def _ptd_miura_normal_rho(*, major_fold_deg: float = 60.0) -> np.ndarray:
    sectors = _ptd_sector_angles()
    major = float(major_fold_deg) * DEG
    acute = float(np.min(sectors))
    minor = 2.0 * math.atan(math.cos(acute) * math.tan(major / 2.0))
    return np.array([minor, major, -minor, major], dtype=float)


def _ptd_flat_vertices(*, edge_length: float = 70.0, outer_radius_ratio: float = 1.22) -> np.ndarray:
    sectors = _ptd_sector_angles()
    dirs = _ptd_crease_dirs(sectors)
    points = np.zeros((9, 3), dtype=float)
    for index, direction in enumerate(dirs):
        points[1 + index] = float(edge_length) * direction

    theta = [0.0]
    for sector in sectors[:3]:
        theta.append(theta[-1] + float(sector))
    for index, sector in enumerate(sectors):
        mid = theta[index] + 0.5 * float(sector)
        radius = float(edge_length) * float(outer_radius_ratio) / max(math.cos(0.5 * float(sector)), 0.35)
        points[5 + index] = radius * np.array([math.cos(mid), math.sin(mid), 0.0], dtype=float)
    return points


def _ptd_rigid_state_from_rho(rho: np.ndarray, *, edge_length: float = 70.0) -> np.ndarray:
    sectors = _ptd_sector_angles()
    dirs = _ptd_crease_dirs(sectors)
    flat = _ptd_flat_vertices(edge_length=edge_length)
    transforms = [np.eye(3)]
    current = np.eye(3)
    for crease_index in (1, 2, 3):
        axis = current @ dirs[crease_index]
        current = _rotation_matrix(axis, float(rho[crease_index])) @ current
        transforms.append(current.copy())
    points = np.zeros_like(flat)
    for panel_index in range(4):
        points[1 + panel_index] = transforms[panel_index] @ flat[1 + panel_index]
        points[5 + panel_index] = transforms[panel_index] @ flat[5 + panel_index]
    return points


def _outer_plane_gauge(points: np.ndarray) -> np.ndarray:
    outer = np.asarray(points, dtype=float)[5:9]
    centroid = outer.mean(axis=0)
    centered = outer - centroid
    _u, _s, vh = np.linalg.svd(centered, full_matrices=False)
    normal = vh[-1]
    if normal[2] < 0.0:
        normal = -normal
    normal = _unit_vector(normal)
    u_hint = outer[1] - outer[0]
    u_axis = _unit_vector(u_hint - float(np.dot(u_hint, normal)) * normal)
    if float(np.linalg.norm(u_axis)) <= EPS:
        u_axis = _unit_vector(vh[0] - float(np.dot(vh[0], normal)) * normal)
    v_axis = _unit_vector(np.cross(normal, u_axis))
    u_axis = _unit_vector(np.cross(v_axis, normal))
    basis = np.vstack([u_axis, v_axis, normal])
    return (np.asarray(points, dtype=float) - centroid) @ basis.T


def build_ptd_cartesian_single_vertex_control(
    *,
    edge_length: float = 70.0,
    axial_stiffness: float = 100_000.0,
    crease_stiffness: float = 1.0,
    facet_stiffness: float = 1.0,
) -> tuple[dict[str, Any], BarHingeModel, ReactionCoordinate]:
    """Build the independent Cartesian 9-node PTD single-vertex control.

    This is the DESIGN_ab_analyzer §3.3 ②b model itself: sector angles
    60/120/60/120, analytic Miura normal rest fold angles, triangle-edge bars,
    four real crease hinges, and four panel diagonal hinges.  It does not reuse
    the reduced ptd-push relaxation rows; that path remains isolated in
    PtdPushOracle for the ②a exact-match plumbing test.
    """

    flat = _ptd_flat_vertices(edge_length=edge_length)
    triangles: list[tuple[int, int, int]] = []
    for panel_index in range(4):
        e0 = 1 + panel_index
        e1 = 1 + ((panel_index + 1) % 4)
        outer = 5 + panel_index
        triangles.append((0, e0, outer))
        triangles.append((0, outer, e1))

    edge_lengths: dict[tuple[int, int], float] = {}
    edge_faces: dict[tuple[int, int], list[int]] = {}
    for face_index, tri in enumerate(triangles):
        for a, b in zip(tri, tri[1:] + tri[:1]):
            key = tuple(sorted((int(a), int(b))))
            edge_lengths[key] = float(np.linalg.norm(flat[key[1]] - flat[key[0]]))
            edge_faces.setdefault(key, []).append(face_index)

    rest_rho = _ptd_miura_normal_rho()
    rest_state = _outer_plane_gauge(_ptd_rigid_state_from_rho(rest_rho, edge_length=edge_length))
    bars = [
        Bar(
            i=int(a),
            j=int(b),
            length0=float(length),
            stiffness=float(axial_stiffness) / max(float(length), EPS),
            source="ptd_cartesian_triangle_edge",
        )
        for (a, b), length in sorted(edge_lengths.items())
    ]
    hinges: list[Hinge] = []
    for crease_index in range(4):
        edge = tuple(sorted((0, 1 + crease_index)))
        faces = edge_faces[edge]
        rest_angle = signed_dihedral(rest_state, triangles[faces[0]], triangles[faces[1]], edge)
        hinges.append(
            Hinge(
                edge=edge,
                face_a=triangles[faces[0]],
                face_b=triangles[faces[1]],
                rest_angle=float(rest_angle),
                stiffness=float(crease_stiffness) * float(edge_length),
                kind="crease",
                assignment="M" if rest_rho[crease_index] > 0.0 else "V",
                source=f"ptd_cartesian_crease:{crease_index}",
            )
        )
    for panel_index in range(4):
        edge = tuple(sorted((0, 5 + panel_index)))
        faces = edge_faces[edge]
        hinges.append(
            Hinge(
                edge=edge,
                face_a=triangles[faces[0]],
                face_b=triangles[faces[1]],
                rest_angle=0.0,
                stiffness=float(facet_stiffness) * edge_lengths[edge],
                kind="facet_bend",
                assignment="F",
                source=f"ptd_cartesian_facet:{panel_index}",
            )
        )

    metadata = {
        "source": "analyze_ab_independent_cartesian_ptd_single_vertex",
        "sector_angles_deg": [60.0, 120.0, 60.0, 120.0],
        "rest_rho_deg": [float(value / DEG) for value in rest_rho],
        "edge_length": float(edge_length),
        "axial_stiffness": float(axial_stiffness),
        "crease_stiffness": float(crease_stiffness),
        "facet_stiffness": float(facet_stiffness),
    }
    model = BarHingeModel(
        positions0=rest_state.copy(),
        original_positions=flat.copy(),
        original_to_canonical=np.arange(len(flat), dtype=int),
        bars=bars,
        hinges=hinges,
        triangles=triangles,
        weld_pairs=[],
        preweld_gaps=[],
        metadata=metadata,
    )
    nodes = [{"id": "v_center", "canonical_index": 0}]
    nodes.extend({"id": f"v_rim_{index}", "canonical_index": 1 + index} for index in range(4))
    nodes.extend({"id": f"v_outer_{index}", "canonical_index": 5 + index} for index in range(4))
    payload = {
        "schema": "analyze_ab_ptd_cartesian_single_vertex_fixture_v1",
        "anchors": [
            {
                "id": "cartesian_vertex_gauge",
                "label": "pin three rim vertices shared by the Cartesian branch states",
                "nodes": [1, 2, 3],
            }
        ],
        "nodes": nodes,
        "model": {"metadata": metadata},
    }
    reaction = ReactionCoordinate(name="node:v_center:z", nodes=(0,), axis=2, axis_name="z")
    return payload, model, reaction


def _ptd_cartesian_state_b(
    model: BarHingeModel,
    *,
    anchor_nodes: Sequence[int],
    reaction: ReactionCoordinate,
    push_factor: float = 1.2,
    drive_steps: int = 41,
) -> tuple[np.ndarray, np.ndarray, list[dict[str, Any]]]:
    state_a = solve_constrained(model, model.positions0, fixed_nodes=anchor_nodes, maxiter=1500).positions
    h_a = reaction_value(state_a, reaction)
    h_target = -math.copysign(abs(h_a) * float(push_factor), h_a if abs(h_a) > EPS else -1.0)
    drive_rows, drive_states = sweep_reaction(
        model,
        state_a,
        anchor_nodes=anchor_nodes,
        reaction=reaction,
        h_values=np.linspace(h_a, h_target, int(drive_steps)),
        dump_positions=True,
    )
    released = solve_constrained(model, drive_states[-1], fixed_nodes=anchor_nodes, maxiter=2500)
    return state_a, released.positions, drive_rows


def _ptd_crease_dihedrals_deg(model: BarHingeModel, positions: np.ndarray) -> list[float]:
    return [
        float(signed_dihedral(positions, hinge.face_a, hinge.face_b, hinge.edge) / DEG)
        for hinge in model.hinges
        if hinge.kind == "crease"
    ]


def _ptd_hysteresis_diagnostics(
    model: BarHingeModel,
    *,
    state_a: np.ndarray,
    state_b: np.ndarray,
    anchor_nodes: Sequence[int],
    reaction: ReactionCoordinate,
    steps: int = 41,
) -> dict[str, Any]:
    h_a = reaction_value(state_a, reaction)
    h_b = reaction_value(state_b, reaction)
    grid = np.linspace(h_a, h_b, int(steps))
    forward_rows, forward_states = sweep_reaction(
        model,
        state_a,
        anchor_nodes=anchor_nodes,
        reaction=reaction,
        h_values=grid,
        dump_positions=True,
    )
    reverse_rows_raw, reverse_states_raw = sweep_reaction(
        model,
        state_b,
        anchor_nodes=anchor_nodes,
        reaction=reaction,
        h_values=grid[::-1],
        dump_positions=True,
    )
    reverse_rows = list(reversed(reverse_rows_raw))
    reverse_states = list(reversed(reverse_states_raw))
    rms_by_h = [
        float(_rms(forward_state, reverse_state))
        for forward_state, reverse_state in zip(forward_states, reverse_states, strict=True)
    ]
    branch_diff = [
        bool(forward_row["branchId"] != reverse_row["branchId"])
        for forward_row, reverse_row in zip(forward_rows, reverse_rows, strict=True)
    ]
    edge_length = float(model.metadata.get("edge_length", shortest_bar_length(model)))
    threshold = 0.05 * edge_length
    active = [index for index, value in enumerate(rms_by_h) if value > threshold or branch_diff[index]]
    if active:
        if len(active) == 1 and len(grid) > 1:
            loop_width_h = float(abs(grid[1] - grid[0]))
        else:
            loop_width_h = float(abs(grid[max(active)] - grid[min(active)]))
    else:
        loop_width_h = 0.0
    max_index = int(np.argmax(rms_by_h)) if rms_by_h else 0
    return {
        "detected": bool((max(rms_by_h, default=0.0) > 0.25 * edge_length or any(branch_diff)) and loop_width_h > 0.0),
        "loop_width_h": loop_width_h,
        "max_forward_reverse_rms": float(max(rms_by_h, default=0.0)),
        "max_rms_h": float(grid[max_index]) if len(grid) else None,
        "rms_threshold": threshold,
        "branch_diff_count": int(sum(branch_diff)),
        "forward_peak_E_rel": float(max(row["E"] for row in forward_rows) - model.energy(state_a)),
        "reverse_peak_E_rel_from_B": float(max(row["E"] for row in reverse_rows) - model.energy(state_b)),
    }


def run_ptd_cartesian_physical_control() -> dict[str, Any]:
    """Run the independent Cartesian PTD single-vertex physical gate."""

    payload, model, reaction = build_ptd_cartesian_single_vertex_control()
    anchor_nodes = default_anchor_nodes(payload, model)
    state_a, state_b, drive_rows = _ptd_cartesian_state_b(
        model,
        anchor_nodes=anchor_nodes,
        reaction=reaction,
        drive_steps=21,
    )
    summary, _states = analyze_barrier(
        payload,
        model,
        state_a=state_a,
        state_b=state_b,
        reaction=reaction,
        steps=17,
        refine=7,
        dump_states=True,
        saddle_method="sweep",
    )
    h_a = reaction_value(state_a, reaction)
    h_b = reaction_value(state_b, reaction)
    edge_length = float(model.metadata["edge_length"])
    theta_a = _ptd_crease_dihedrals_deg(model, state_a)
    theta_b = _ptd_crease_dihedrals_deg(model, state_b)
    suppressed = int(min(range(len(theta_b)), key=lambda index: abs(theta_b[index])))
    hysteresis = _ptd_hysteresis_diagnostics(
        model,
        state_a=state_a,
        state_b=state_b,
        anchor_nodes=anchor_nodes,
        reaction=reaction,
        steps=17,
    )
    forward = summary["barrier"]["forward_A_to_B"]
    reverse = summary["barrier"]["reverse_B_to_A"]
    barrier_positive = bool(forward is not None and reverse is not None and float(forward) > 0.0 and float(reverse) > 0.0)
    physical_bistable = bool(barrier_positive and summary["asserts"]["release_hold_B"] and hysteresis["detected"])
    return {
        "schema": "analyze_ab_ptd_cartesian_physical_control_v1",
        "model": {
            "type": "independent_cartesian_bar_hinge_single_vertex",
            "sector_angles_deg": model.metadata["sector_angles_deg"],
            "rest_rho_deg": model.metadata["rest_rho_deg"],
            "anchor_nodes": list(anchor_nodes),
            "reaction": reaction.name,
        },
        "bistable": physical_bistable,
        "analyzer_confirmed_bistable": bool(summary["asserts"]["bistable"]),
        "barrier_positive": barrier_positive,
        "barrier": {
            "forward_A_to_B": None if forward is None else float(forward),
            "reverse_B_to_A": None if reverse is None else float(reverse),
            "coarse_peak": summary["barrier"]["coarse_peak"],
            "path_multivalued": bool(summary["sweep"]["path_multivalued"]),
        },
        "well_h": {"A": float(h_a), "B": float(h_b)},
        "delta_h": float(abs(h_b - h_a)),
        "delta_h_over_edge": float(abs(h_b - h_a) / edge_length),
        "emergent_suppressed_crease": suppressed,
        "crease_dihedral_deg": {"A": theta_a, "B": theta_b},
        "suppressed_within_tol": bool(abs(theta_b[suppressed]) <= 8.0),
        "hysteresis": hysteresis,
        "hysteresis_detected": bool(hysteresis["detected"]),
        "drive": {
            "target_h": float(drive_rows[-1]["h"]),
            "peak_E_rel_from_A": float(max(row["E"] for row in drive_rows) - model.energy(state_a)),
            "steps": len(drive_rows),
        },
        "note": (
            "Cartesian barrier magnitudes are recorded only; reduced 9.30/8.10 matching is intentionally "
            "not required because the reduced ptd-push barrier is dominated by the hand-inserted arch surrogate."
        ),
    }


def plot_energy_force(summary: dict[str, Any], out_path: Path) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    def finite_derivative(y_values: np.ndarray, x_values: np.ndarray) -> np.ndarray:
        if y_values.size < 2:
            return np.zeros_like(y_values)
        derivative = np.zeros_like(y_values)
        for idx in range(y_values.size):
            left = idx - 1
            while left >= 0 and abs(float(x_values[idx] - x_values[left])) <= EPS:
                left -= 1
            right = idx + 1
            while right < y_values.size and abs(float(x_values[right] - x_values[idx])) <= EPS:
                right += 1
            if left >= 0 and right < y_values.size:
                dx = float(x_values[right] - x_values[left])
                dy = float(y_values[right] - y_values[left])
            elif right < y_values.size:
                dx = float(x_values[right] - x_values[idx])
                dy = float(y_values[right] - y_values[idx])
            elif left >= 0:
                dx = float(x_values[idx] - x_values[left])
                dy = float(y_values[idx] - y_values[left])
            else:
                dx = 0.0
                dy = 0.0
            derivative[idx] = dy / dx if abs(dx) > EPS else 0.0
        return derivative

    def fmt(value: Any) -> str:
        if value is None:
            return "n/a"
        try:
            number = float(value)
        except (TypeError, ValueError):
            return "n/a"
        if not math.isfinite(number):
            return "n/a"
        return f"{number:.4g}"

    path_rows = [
        row
        for row in summary.get("irc", {}).get("path_rows", [])
        if row.get("arc_length") is not None and row.get("E_rel") is not None
    ]
    if len(path_rows) >= 2:
        s = np.asarray([float(row["arc_length"]) for row in path_rows], dtype=float)
        e = np.asarray([float(row["E_rel"]) for row in path_rows], dtype=float)
        h_values = np.asarray([float(row.get("reaction_h", math.nan)) for row in path_rows], dtype=float)
        use_h_color = bool(np.all(np.isfinite(h_values)))
        colors = h_values if use_h_color else s
        color_label = f"reaction h: {summary['sweep']['reaction']}" if use_h_color else "arc length s"
        deds = finite_derivative(e, s)

        fig, (ax_e, ax_f) = plt.subplots(2, 1, figsize=(7.2, 7.0), dpi=160, sharex=True)
        scatter = ax_e.scatter(s, e, c=colors, cmap="viridis", s=34, zorder=3)
        ax_e.plot(s, e, color="#1f2937", linewidth=1.6, zorder=2)
        ax_f.plot(s, deds, color="#b42318", linewidth=1.5, marker="o", markersize=3.2)
        ax_e.set_ylabel("E(s) - E(A)")
        ax_f.set_ylabel("dE/ds")
        ax_f.set_xlabel("configuration-space arc length s")
        for ax in (ax_e, ax_f):
            ax.grid(True, color="#d8dee9", linewidth=0.7)
            ax.axhline(0.0, color="#6b7280", linewidth=0.8)

        station_rows: list[dict[str, Any]] = []
        seen_points: set[str] = set()
        for row in path_rows:
            point = row.get("point")
            if point is None:
                continue
            point_label = str(point)
            if point_label in seen_points and point_label != "B":
                continue
            point_type = row.get("point_type")
            if point_type not in {"minimum", "saddle"} and point_label not in {"A", "B", "saddle"}:
                continue
            if point_label == "B":
                station_rows = [existing for existing in station_rows if existing.get("point") != "B"]
            seen_points.add(point_label)
            station_rows.append(row)
        x_span = max(float(np.max(s) - np.min(s)), EPS)
        placed_label_x: list[float] = []
        for station_index, row in enumerate(station_rows):
            point = str(row.get("point"))
            point_type = str(row.get("point_type") or ("saddle" if point == "saddle" else "minimum"))
            marker = "D" if point_type == "saddle" else "^" if point == "B" else "s"
            x = float(row["arc_length"])
            y = float(row["E_rel"])
            close_rank = sum(1 for prior_x in placed_label_x if abs(x - prior_x) <= 0.08 * x_span)
            placed_label_x.append(x)
            if point_type == "saddle":
                offset = (8, -44 - 8 * close_rank)
            elif point == "B":
                offset = (-64, 10 + 14 * close_rank)
            elif close_rank:
                offset = (8, -52 - 16 * (close_rank - 1))
            else:
                offset = (8, 10 + 22 * close_rank + 8 * (station_index % 2))
            ax_e.scatter(
                [x],
                [y],
                color="#111827",
                s=48,
                marker=marker,
                edgecolor="white",
                linewidth=0.7,
                zorder=5,
            )
            self_int = row.get("self_intersections")
            infeasible = bool(self_int is not None and not self_int.get("clean", True))
            label_text = f"{point}\nE={fmt(row.get('E_rel'))}\nh={fmt(row.get('reaction_h'))}"
            if infeasible:
                label_text += f"\nself-intersecting x{self_int.get('pair_count')}"
                ax_e.scatter(
                    [x],
                    [y],
                    color="#dc2626",
                    s=150,
                    marker="x",
                    linewidth=2.4,
                    zorder=6,
                )
            ax_e.annotate(
                label_text,
                (x, y),
                xytext=offset,
                textcoords="offset points",
                fontsize=8.5,
                color="#dc2626" if infeasible else "#111827",
                bbox={
                    "boxstyle": "round,pad=0.2",
                    "facecolor": "#fee2e2" if infeasible else "white",
                    "edgecolor": "#dc2626" if infeasible else "#cbd5e1",
                    "alpha": 0.9 if infeasible else 0.85,
                },
            )

        cbar = fig.colorbar(scatter, ax=[ax_e, ax_f], fraction=0.035, pad=0.02)
        cbar.set_label(color_label)
        glyph = "BC glyph: ▲ fixed anchor nodes; short z-lines = driven translational DOF; no rotational DOF"
        fig.text(0.02, 0.015, glyph, fontsize=8.5, color="#374151")
        title = (
            "A -> ... -> B chain-of-states energy path"
            if summary.get("inputs", {}).get("saddle_method") == "chain"
            else "A -> saddle -> B IRC energy path"
        )
        feasibility = summary.get("feasibility")
        path_infeasible = bool(feasibility is not None and not feasibility.get("path_clean", True))
        fig.suptitle(title, fontsize=13, y=0.985)
        if path_infeasible:
            fig.text(
                0.5,
                0.935,
                "⚠ self-intersecting: path is a non-physical (panel-crossing) upper bound",
                fontsize=9,
                color="#dc2626",
                fontweight="bold",
                ha="center",
            )
        fig.subplots_adjust(left=0.10, right=0.86, top=0.86 if path_infeasible else 0.90, bottom=0.10, hspace=0.10)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        fig.savefig(out_path)
        plt.close(fig)
        return

    rows = summary["sweep"]["rows"]
    if not rows or "h" not in rows[0]:
        linear_rows = summary["sweep"].get("linear_seed_rows", [])
        attempts = summary["sweep"].get("minmode_attempts", [])
        fig, ax = plt.subplots(figsize=(7.2, 4.5), dpi=160)
        if linear_rows:
            ax.plot(
                [row["alpha"] for row in linear_rows],
                [row["E_rel"] for row in linear_rows],
                color="#1f2937",
                linewidth=1.6,
                marker="o",
                markersize=3.5,
                label="linear seed",
            )
        confirmed = [row for row in attempts if row.get("label") == "confirmed_index1_minmode"]
        if attempts:
            ax.scatter(
                [row["alpha"] for row in attempts],
                [row["saddle_E_rel"] for row in attempts],
                color="#7c2d12",
                s=30,
                label="polished stationary point",
                zorder=3,
            )
        if confirmed:
            best = min(confirmed, key=lambda row: float(row["saddle_E_rel"]))
            ax.scatter([best["alpha"]], [best["saddle_E_rel"]], color="#047857", s=52, label="confirmed index-1", zorder=4)
        ax.set_xlabel("A->B full-coordinate interpolation alpha")
        ax.set_ylabel("E - E(A)")
        ax.grid(True, color="#d8dee9", linewidth=0.7)
        ax.axhline(0.0, color="#6b7280", linewidth=0.8)
        ax.set_title("A<->B min-mode saddle search")
        if linear_rows or attempts:
            ax.legend(loc="best")
        fig.tight_layout()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        fig.savefig(out_path)
        plt.close(fig)
        return
    use_arc_length = bool(all("arc_length" in row for row in rows))
    x = np.asarray([row["arc_length"] if use_arc_length else row["h"] for row in rows], dtype=float)
    h = np.asarray([row.get("reaction_h", row["h"]) for row in rows], dtype=float)
    e = np.asarray([row["E_rel"] for row in rows], dtype=float)
    f = finite_derivative(e, x) if use_arc_length else np.asarray([row["F"] for row in rows], dtype=float)
    fig, (ax_e, ax_f) = plt.subplots(2, 1, figsize=(7.2, 7.0), dpi=160, sharex=True)
    colors = h
    scatter = ax_e.scatter(x, e, c=colors, cmap="viridis", s=36, zorder=3)
    ax_e.plot(x, e, color="#1f2937", linewidth=1.6)
    ax_f.plot(x, f, color="#b42318", linewidth=1.6, marker="o", markersize=3.5)
    ax_e.set_ylabel("E(s) - E(A)" if use_arc_length else "E(h) - E(A)")
    ax_f.set_ylabel("dE/ds" if use_arc_length else "F(h) = dE/dh")
    coordinate = summary["sweep"].get("coordinate")
    if use_arc_length:
        ax_f.set_xlabel("configuration-space arc length s")
    elif coordinate in {"mgdcm_arclength", "scalar_reaction_with_arclength_fallback"}:
        ax_f.set_xlabel("MGDCM path projection alpha")
    else:
        ax_f.set_xlabel(f"reaction coordinate: {summary['sweep']['reaction']}")
    for ax in (ax_e, ax_f):
        ax.grid(True, color="#d8dee9", linewidth=0.7)
        ax.axhline(0.0, color="#6b7280", linewidth=0.8)
    peak = summary["barrier"].get("coarse_peak")
    if peak:
        peak_x = float(peak["arc_length"]) if use_arc_length and "arc_length" in peak else float(peak["h"])
        ax_e.axvline(peak_x, color="#7c2d12", linestyle="--", linewidth=1.0)
        ax_e.annotate("coarse peak", (peak_x, float(peak["E_rel"])), xytext=(8, 8), textcoords="offset points")
    cbar = fig.colorbar(scatter, ax=[ax_e, ax_f], fraction=0.035, pad=0.02)
    cbar.set_label(f"reaction h: {summary['sweep']['reaction']}" if use_arc_length else "h")
    glyph = "BC glyph: ▲ fixed anchor nodes; short z-lines = driven translational DOF; no rotational DOF"
    fig.text(0.02, 0.015, glyph, fontsize=8.5, color="#374151")
    if use_arc_length:
        title = "A<->B arc-length energy path"
    else:
        title = (
            "A<->B MGDCM arclength path"
            if coordinate in {"mgdcm_arclength", "scalar_reaction_with_arclength_fallback"}
            else "A<->B displacement sweep"
        )
    fig.suptitle(title, fontsize=13)
    fig.tight_layout(rect=(0, 0.03, 0.94, 0.96))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path)
    plt.close(fig)


def write_outputs(summary: dict[str, Any], states: Sequence[np.ndarray], out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    if states:
        states_dir = out_dir / "states"
        states_dir.mkdir(parents=True, exist_ok=True)
        for idx, positions in enumerate(states):
            (states_dir / f"state_{idx:04d}.json").write_text(json.dumps({"positions": positions.tolist()}, indent=2) + "\n")
        summary["artifacts"]["states_dir"] = str(states_dir)
    plot_energy_force(summary, out_dir / "energy_force_curve.png")
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")


def write_certify_outputs(summary: dict[str, Any], out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "certify.json").write_text(json.dumps(summary, indent=2) + "\n")
    (out_dir / "certified_state.json").write_text(
        json.dumps({"positions": summary["state"]["positions"]}, indent=2) + "\n"
    )


def make_kresling_state_b(
    payload: dict[str, Any],
    model: BarHingeModel,
    *,
    reaction: ReactionCoordinate | None = None,
) -> np.ndarray:
    reaction = reaction or resolve_reaction(payload, model, "top_ring_z")
    anchor_nodes = default_anchor_nodes(payload, model)
    hints = payload.get("interaction_hints", {})
    path = hints.get("reference_push_path", {})
    target = float(path.get("target_heights_forward", [reaction_value(model.positions0, reaction)])[-1])
    solved = solve_at_reaction(
        model,
        model.positions0,
        anchor_nodes=anchor_nodes,
        reaction=reaction,
        h_value=target,
    )
    released = solve_constrained(model, solved.positions, fixed_nodes=anchor_nodes, maxiter=CERTIFY_MAXITER)
    return released.positions


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--certify-state", type=Path, default=None)
    parser.add_argument("--state-a", type=Path, default=None)
    parser.add_argument("--state-b", type=Path, default=None)
    parser.add_argument("--reaction", default=None, help="Optional display reaction coordinate; omitted A/B runs use reaction-free chain search")
    parser.add_argument("--steps", type=int, default=21)
    parser.add_argument("--refine", type=int, default=25)
    parser.add_argument("--dump-states", action="store_true")
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--saddle-method", choices=("auto", "sweep", "minmode", "arclength", "chain"), default="auto")
    parser.add_argument(
        "--minmode-alphas",
        default=",".join(f"{alpha:g}" for alpha in DEFAULT_MINMODE_ALPHAS),
        help="Comma-separated A->B interpolation alphas for --saddle-method minmode",
    )
    parser.add_argument("--minmode-maxiter", type=int, default=80)
    parser.add_argument(
        "--saddle-seeds",
        type=Path,
        default=None,
        help="Unordered saddle candidates from JSONL, JSON, or a state_*.json directory; ranked by energy",
    )
    parser.add_argument(
        "--initial-path",
        type=Path,
        default=None,
        help="Ordered A->B band from JSONL, JSON, or a state_*.json directory; reverse order is detected",
    )
    parser.add_argument("--arclength-initial-load", type=float, default=DEFAULT_ARCLENGTH_INITIAL_LOAD)
    parser.add_argument("--arclength-max-icr", type=int, default=DEFAULT_ARCLENGTH_MAXICR)
    parser.add_argument("--chain-images", type=int, default=DEFAULT_CHAIN_IMAGES)
    parser.add_argument("--chain-iterations", type=int, default=DEFAULT_CHAIN_STRING_ITERATIONS)
    parser.add_argument(
        "--chain-climbing",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Enable the delayed climbing image and energy-weighted chain redistribution",
    )
    parser.add_argument("--contact", choices=("off", "penalty"), default="off")
    parser.add_argument("--contact-d0", type=float, default=None, help="Absolute contact activation distance; overrides --contact-d0-scale")
    parser.add_argument("--contact-d0-scale", type=float, default=0.05, help="Contact d0 as a multiple of the shortest bar length")
    parser.add_argument("--contact-kc", type=float, default=None, help="Absolute contact penalty stiffness; overrides --contact-kc-scale")
    parser.add_argument("--contact-kc-scale", type=float, default=100.0, help="Contact penalty stiffness as a multiple of median crease stiffness")
    parser.add_argument("--contact-initial-states-dir", type=Path, default=None, help="Clean initial band states directory for --contact penalty")
    parser.add_argument("--contact-refine-midpoints", type=int, default=1, help="Midpoint refinement rounds for contact feasible certification")
    parser.add_argument(
        "--gauge-mode",
        choices=("auto", "projection", "anchors", "pin_321", "pin_4corner"),
        default="auto",
        help="Boundary/gauge handling for anchor-free models",
    )
    return parser.parse_args()


def _parse_minmode_alphas(raw: str) -> tuple[float, ...]:
    values = tuple(float(part.strip()) for part in raw.split(",") if part.strip())
    if not values:
        raise ValueError("--minmode-alphas must contain at least one value")
    for value in values:
        if not math.isfinite(value) or value <= 0.0 or value >= 1.0:
            raise ValueError("--minmode-alphas values must be finite and inside (0, 1)")
    return values


def main() -> None:
    args = parse_args()
    out_dir = args.out or PROJECT_ROOT / "runs" / (
        f"{time.strftime('%Y%m%d-%H%M%S')}_analyze_certify"
        if args.certify_state is not None
        else f"{time.strftime('%Y%m%d-%H%M%S')}_analyze_ab"
    )
    reporter = ProgressReporter(out_dir)
    try:
        reporter.emit("init", 0, 1, 0.0, "loading model")
        payload, model, model_hash = load_playground_model(args.model)
        reaction = resolve_reaction(payload, model, args.reaction)
        if args.certify_state is not None:
            if reaction.kind == "chord":
                reaction = _top_ring_z_reaction(payload, model)
            state = load_state(args.certify_state, model=model)
            reporter.emit("certify", 0, 1, 0.25, "certifying state")
            summary = certify_single_snapshot(
                payload,
                model,
                state,
                model_path=args.model,
                model_hash=model_hash,
                reaction=reaction,
                out_dir=out_dir,
            )
            write_certify_outputs(summary, out_dir)
            reporter.emit("done", 1, 1, 1.0, "done")
            print(json.dumps(summary, indent=2))
            return
        if args.state_b is None:
            raise SystemExit("--state-b is required unless --certify-state is used")
        state_a = load_state(args.state_a, model=model)
        state_b = load_state(args.state_b, model=model)
        saddle_seeds = (
            load_state_candidates(args.saddle_seeds, model=model)
            if args.saddle_seeds is not None
            else []
        )
        initial_path = (
            load_state_candidates(args.initial_path, model=model)
            if args.initial_path is not None
            else []
        )
        # Keep the user's declared method in the summary. Reactionless auto is routed
        # inside analyze_barrier (currently to arclength for the chord projection);
        # coercing it to chain here caused a second, silent chain->arclength rewrite.
        saddle_method = args.saddle_method
        summary, states = analyze_barrier(
            payload,
            model,
            model_path=args.model,
            model_hash=model_hash,
            state_a=state_a,
            state_b=state_b,
            reaction=reaction,
            steps=args.steps,
            refine=args.refine,
            dump_states=args.dump_states,
            out_dir=out_dir,
            saddle_method=saddle_method,
            minmode_alphas=_parse_minmode_alphas(args.minmode_alphas),
            minmode_maxiter=args.minmode_maxiter,
            saddle_seeds=saddle_seeds,
            initial_path=initial_path,
            arclength_initial_load=args.arclength_initial_load,
            arclength_max_icr=args.arclength_max_icr,
            chain_images=args.chain_images,
            chain_iterations=args.chain_iterations,
            chain_climbing=args.chain_climbing,
            gauge_mode=args.gauge_mode,
            progress=reporter.emit,
            contact=ContactSettings(
                mode=args.contact,
                d0=args.contact_d0,
                d0_scale=args.contact_d0_scale,
                stiffness=args.contact_kc,
                stiffness_scale=args.contact_kc_scale,
                initial_states_dir=args.contact_initial_states_dir,
                refine_midpoint_rounds=args.contact_refine_midpoints,
            ),
        )
        write_outputs(summary, states, out_dir)
        reporter.emit("done", 1, 1, 1.0, "done")
        print(json.dumps(summary, indent=2))
    except Exception as exc:
        reporter.emit("error", 1, 1, 1.0, str(exc))
        raise


if __name__ == "__main__":
    main()
