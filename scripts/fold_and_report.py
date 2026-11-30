#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Sequence

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from origami_design.authoring import (  # noqa: E402
    BarHingeFixture,
    canonical_design_hash,
    design_from_dict,
    list_components,
    validation_report,
)
from origami_design.model import Design  # noqa: E402
from scripts.export_playground_json import export_playground_payload  # noqa: E402

SCHEMA = "fold_report_v1"
FOLD_UNITS = {
    "fold.maxFaceStrain": "fraction",
    "fold.maxFaceStrainRaw": "headless_legacy",
    "fold.maxResidualDeg": "degrees",
    "fold.barStrain": "fraction",
    "fold.maxFacetBend": "degrees",
    "fold.target_dihedral": "degrees",
}


def fold_and_report(
    design: Design | BarHingeFixture,
    *,
    protocol: dict[str, Any] | None = None,
    bistable_probe: str | None = None,
    out_dir: Path | str | None = None,
    write_ledger: bool = True,
) -> dict[str, Any]:
    """Validate, compile, headless-fold, render, and optionally bistability-probe one design."""

    started = time.perf_counter()
    protocol = {
        "final_fp": 0.95,
        "step": 0.05,
        "iterations_per_step": 30,
        "settle_passes": 80,
        "bar_strain_limit": 0.02,
        "facet_bend_limit_deg": 30.0,
        **(protocol or {}),
    }
    out_path = _default_out_dir(design) if out_dir is None and write_ledger else (Path(out_dir) if out_dir is not None else None)
    if out_path is not None:
        out_path.mkdir(parents=True, exist_ok=True)

    design_hash = canonical_design_hash(design)
    base_verdict: dict[str, Any] = {
        "schema": SCHEMA,
        "design_hash": design_hash,
        "provenance": _provenance(design),
        "validators": {},
        "foldable": False,
        "fold": None,
        "clean": False,
        "bistable": None,
        "images": [],
        "warnings": [],
        "timings": {},
        "units": FOLD_UNITS,
    }

    if isinstance(design, BarHingeFixture):
        base_verdict["validators"] = {"fixture": {"status": "pass", "name": design.name}}
        base_verdict["foldable"] = True
        if bistable_probe:
            base_verdict["bistable"] = _run_bistable_probe(design, bistable_probe)
        base_verdict["fold"] = {
            "final_fp": None,
            "maxFaceStrain": None,
            "barStrain": None,
            "maxFacetBend": None,
            "branchId": None,
            "converged": True,
            "fixture_only": True,
        }
        base_verdict["clean"] = bool(base_verdict["bistable"] and base_verdict["bistable"].get("bistable"))
        _write_ledger(design, base_verdict, out_path)
        base_verdict["timings"]["total_s"] = time.perf_counter() - started
        return base_verdict

    validation = validation_report(design)
    base_verdict["validators"] = _validator_block(validation)
    if validation["status"] != "pass":
        base_verdict["warnings"].append("validation_failed_before_fold")
        base_verdict["foldable"] = False
        base_verdict["timings"]["total_s"] = time.perf_counter() - started
        _write_ledger(design, base_verdict, out_path)
        return base_verdict
    base_verdict["foldable"] = True

    compile_started = time.perf_counter()
    runner_config, payload = _runner_config_for_design(design, out_path, protocol)
    base_verdict["timings"]["compile_s"] = time.perf_counter() - compile_started

    fold_started = time.perf_counter()
    fold_result = _run_headless_fold(runner_config)
    base_verdict["timings"]["fold_s"] = time.perf_counter() - fold_started
    fold = _fold_block(fold_result, protocol, design)
    base_verdict["fold"] = fold
    base_verdict["clean"] = bool(
        fold["converged"]
        and (fold["barStrain"] is None or fold["barStrain"] <= protocol["bar_strain_limit"])
        and (fold["maxFacetBend"] is None or fold["maxFacetBend"] <= protocol["facet_bend_limit_deg"])
    )

    if out_path is not None:
        state_path = Path(runner_config["state_out"])
        image_path = out_path / "fold_report_views.png"
        _render_fold_png(design, fold_result, image_path)
        base_verdict["images"].append(str(image_path))
        if payload is not None:
            (out_path / "playground_payload.json").write_text(json.dumps(payload, indent=2) + "\n")
        if state_path.exists():
            base_verdict["fold"]["state_json"] = str(state_path)

    if bistable_probe:
        base_verdict["bistable"] = _run_bistable_probe(design, bistable_probe)

    base_verdict["timings"]["total_s"] = time.perf_counter() - started
    _write_ledger(design, base_verdict, out_path)
    return base_verdict


def _default_out_dir(design: Design | BarHingeFixture) -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    name = design.name if isinstance(design, BarHingeFixture) else design.design_id
    safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in name)
    return PROJECT_ROOT / "runs" / f"{stamp}_design_loop_{safe}" / "iter_000"


def _provenance(design: Design | BarHingeFixture) -> dict[str, Any]:
    if isinstance(design, BarHingeFixture):
        return {"generator": design.name, "params": design.metadata, "parent_hash": None, "ops": []}
    base = design.source.get("base_pattern", {})
    ops = list(design.operators)
    parent = None
    for op in reversed(ops):
        if op.get("parent_hash"):
            parent = op["parent_hash"]
            break
    return {"generator": base.get("type", design.source.get("component", "unknown")), "params": base.get("params", {}), "parent_hash": parent, "ops": ops}


def _validator_block(validation: dict[str, Any]) -> dict[str, Any]:
    checks = validation["diagnostics"]["checks"]
    names = ("kawasaki", "maekawa", "mesh_quality", "topology_integrity", "self_intersection", "layer_overlap")
    return {name: checks.get(name, {"status": "not_run"}) for name in names} | {"blocking": validation["blocking"]}


def _runner_config_for_design(design: Design, out_path: Path | None, protocol: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any] | None]:
    base = design.source.get("base_pattern", {})
    params = base.get("params", {})
    if base.get("type") == "MiuraSheet" and not protocol.get("force_document_route") and not _has_explicit_triangulation(design):
        return {
            "mode": "sheet",
            "project_root": str(PROJECT_ROOT),
            "iterations_per_step": int(protocol["iterations_per_step"]),
            "settle_passes": int(protocol["settle_passes"]),
            "final_fp": float(protocol["final_fp"]),
            "step": float(protocol["step"]),
            "sheet": {
                "rows": int(params.get("rows", 3)),
                "cols": int(params.get("cols", 3)),
                "angleDeg": float(params.get("angle_deg", 60.0)),
                "iterationsPerStep": int(protocol["iterations_per_step"]),
            },
            "state_out": str((out_path or PROJECT_ROOT / "runs") / "headless_state.json"),
        }, None

    defaults = design.materials.get("defaults", {})
    payload = export_playground_payload(
        design,
        name=design.design_id,
        description=design.title,
        axial_stiffness=float(defaults.get("axial_stiffness", 20.0)),
        crease_stiffness=float(defaults.get("crease_stiffness", 0.7)),
        facet_stiffness=float(defaults.get("face_stiffness", defaults.get("panel_stiffness", 0.7))),
        default_progress=1.0,
        provenance={"source": "scripts.fold_and_report", "design_hash": canonical_design_hash(design)},
    )
    if out_path is None:
        out_path = PROJECT_ROOT / "runs"
    payload_path = out_path / "playground_payload.json"
    payload_path.parent.mkdir(parents=True, exist_ok=True)
    payload_path.write_text(json.dumps(payload, indent=2) + "\n")
    return {
        "mode": "document",
        "project_root": str(PROJECT_ROOT),
        "payload_path": str(payload_path),
        "iterations_per_step": int(protocol["iterations_per_step"]),
        "settle_passes": int(protocol["settle_passes"]),
        "final_fp": float(protocol["final_fp"]),
        "step": float(protocol["step"]),
        "state_out": str(out_path / "headless_state.json"),
    }, payload


def _has_explicit_triangulation(design: Design) -> bool:
    return any(face.meta.get("triangulation") in {"ne", "nw"} for face in design.faces)


def _run_headless_fold(config: dict[str, Any]) -> dict[str, Any]:
    work_dir = Path(config["state_out"]).parent
    work_dir.mkdir(parents=True, exist_ok=True)
    config_path = work_dir / "fold_runner_config.json"
    runner_path = work_dir / "_fold_runner.mjs"
    config_path.write_text(json.dumps(config, indent=2) + "\n")
    runner_path.write_text(_NODE_RUNNER)
    result = subprocess.run(
        ["node", str(runner_path), str(config_path)],
        cwd=PROJECT_ROOT,
        text=True,
        capture_output=True,
        check=False,
        timeout=90,
    )
    if result.returncode != 0:
        raise RuntimeError(f"headless fold failed ({result.returncode}):\nSTDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}")
    stdout = result.stdout.strip().splitlines()
    if not stdout:
        raise RuntimeError("headless fold produced no JSON summary")
    summary = json.loads(stdout[-1])
    state_path = Path(config["state_out"])
    if state_path.exists():
        summary["state"] = json.loads(state_path.read_text())
    return summary


def _fold_block(result: dict[str, Any], protocol: dict[str, Any], design: Design) -> dict[str, Any]:
    metrics = result.get("metrics", {})
    state = result.get("state", {})
    target = _target_dihedral_report(design, state)
    raw_face_strain = _finite_or_none(metrics.get("maxFaceStrain", result.get("maxFaceStrain")))
    return {
        "final_fp": float(protocol["final_fp"]),
        "maxFaceStrain": _normalized_face_strain_fraction(raw_face_strain, metrics),
        "maxFaceStrainRaw": raw_face_strain,
        "maxResidualDeg": _finite_or_none(metrics.get("maxResidualDeg", result.get("maxFaceStrain"))),
        "barStrain": _finite_or_none(metrics.get("maxEdgeStrain", result.get("maxEdgeStrain"))),
        "branchId": result.get("branchId") or state.get("branchId"),
        "converged": bool(metrics.get("converged", result.get("converged", False))),
        "maxFacetBend": _finite_or_none(metrics.get("maxFacetBend", result.get("maxFacetBend"))),
        "target_dihedral": target,
    }


def _normalized_face_strain_fraction(raw_value: float | None, metrics: dict[str, Any]) -> float | None:
    if raw_value is None:
        return None
    # webdemo/headless_session.mjs keeps state.maxFaceStrain as a legacy
    # crease/facet residual proxy. Imported developable payloads report that
    # proxy in a percent-like scale, while the Miura sheet route is already in
    # the fold_report fraction scale; normalize only the imported route.
    if raw_value > 1.0 and metrics.get("importedDevelopableFold") is True:
        return raw_value / 100.0
    return raw_value


def _finite_or_none(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if np.isfinite(number) else None


def _target_dihedral_report(design: Design, state: dict[str, Any]) -> dict[str, Any] | None:
    crease_edges = [edge for edge in design.edges if edge.is_manufacturing_crease and edge.target_fold_angle_deg is not None]
    if not crease_edges:
        return None
    address_edges = state.get("addressEdges") or []
    rows = []
    for edge in crease_edges:
        found = next((row for row in address_edges if row.get("id") == edge.id), None)
        if found is None:
            continue
        realised = _finite_or_none(found.get("thetaDeg"))
        target = float(edge.target_fold_angle_deg or 0.0)
        residual = None if realised is None else _wrap_deg(realised - target)
        rows.append({"edge_id": edge.id, "target_deg": target, "realised_deg": realised, "residual_deg": residual})
    if not rows:
        return {"status": "not_observed", "edges": []}
    max_abs = max(abs(row["residual_deg"]) for row in rows if row["residual_deg"] is not None)
    return {"status": "pass" if max_abs <= 35.0 else "warn", "max_abs_residual_deg": max_abs, "edges": rows}


def _wrap_deg(value: float) -> float:
    return ((float(value) + 180.0) % 360.0) - 180.0


def _render_fold_png(design: Design, fold_result: dict[str, Any], out_path: Path) -> None:
    try:
        import matplotlib
    except ModuleNotFoundError:
        _render_fold_png_basic(design, fold_result, out_path)
        return

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    coords2 = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}
    state = fold_result.get("state", {})
    raw_positions = np.asarray(state.get("positions", []), dtype=float)
    positions = raw_positions.reshape((-1, 3)) if raw_positions.size % 3 == 0 and raw_positions.size else None
    if positions is None or len(positions) < len(design.vertices):
        positions = np.asarray([[coord[0], coord[1], 0.0] for coord in coords2.values()], dtype=float)

    z = positions[: len(design.vertices), 2]
    fig = plt.figure(figsize=(12.0, 4.2), dpi=160)
    ax_cp = fig.add_subplot(1, 3, 1)
    ax_3d = fig.add_subplot(1, 3, 2, projection="3d")
    ax_side = fig.add_subplot(1, 3, 3)

    _plot_edges_2d(ax_cp, design, coords2)
    ax_cp.set_title("CP")
    ax_cp.set_aspect("equal", adjustable="box")
    ax_cp.text(
        0.02,
        0.02,
        "BC: fold ramp 0->0.95; no pinned nodes",
        transform=ax_cp.transAxes,
        fontsize=7,
        color="#111111",
        bbox={"facecolor": "white", "edgecolor": "#111111", "alpha": 0.85, "linewidth": 0.6},
    )

    points = positions[: len(design.vertices)]
    scatter = ax_3d.scatter(points[:, 0], points[:, 1], points[:, 2], c=z, cmap="viridis", s=24)
    for edge in design.edges:
        ia = _vertex_index(design, edge.vertices[0])
        ib = _vertex_index(design, edge.vertices[1])
        color, style, width = _edge_style(edge.assignment)
        ax_3d.plot([points[ia, 0], points[ib, 0]], [points[ia, 1], points[ib, 1]], [points[ia, 2], points[ib, 2]], color=color, linestyle=style, linewidth=width)
    ax_3d.view_init(elev=28, azim=-55)
    ax_3d.set_title("folded z")
    fig.colorbar(scatter, ax=ax_3d, fraction=0.046, pad=0.04, label="z")

    for edge in design.edges:
        ia = _vertex_index(design, edge.vertices[0])
        ib = _vertex_index(design, edge.vertices[1])
        color, style, width = _edge_style(edge.assignment)
        ax_side.plot([points[ia, 0], points[ib, 0]], [points[ia, 2], points[ib, 2]], color=color, linestyle=style, linewidth=width)
    ax_side.set_title("side")
    ax_side.set_aspect("equal", adjustable="box")
    ax_side.set_xlabel("x")
    ax_side.set_ylabel("z")

    for ax in (ax_cp, ax_side):
        ax.grid(True, color="#dddddd", linewidth=0.4)
    fig.tight_layout()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path)
    plt.close(fig)


def _render_fold_png_basic(design: Design, fold_result: dict[str, Any], out_path: Path) -> None:
    import struct
    import zlib

    width, height = 1200, 420
    image = bytearray([255, 255, 255] * width * height)
    coords2 = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}
    state = fold_result.get("state", {})
    raw_positions = np.asarray(state.get("positions", []), dtype=float)
    points = raw_positions.reshape((-1, 3)) if raw_positions.size % 3 == 0 and raw_positions.size else np.asarray([[coord[0], coord[1], 0.0] for coord in coords2.values()], dtype=float)
    points = points[: len(design.vertices)]

    def panel_project_2d(point: np.ndarray, panel: int) -> tuple[int, int]:
        margin = 35
        panel_w = width // 3
        xs = [float(v[0]) for v in coords2.values()]
        ys = [float(v[1]) for v in coords2.values()]
        span = max(max(xs) - min(xs), max(ys) - min(ys), 1.0)
        scale = (panel_w - 2 * margin) / span
        return (
            int(panel * panel_w + margin + (float(point[0]) - min(xs)) * scale),
            int(height - margin - (float(point[1]) - min(ys)) * scale),
        )

    def panel_project_iso(point: np.ndarray, panel: int) -> tuple[int, int]:
        margin = 35
        panel_w = width // 3
        projected = np.array([float(point[0]) + 0.45 * float(point[1]), float(point[2]) - 0.25 * float(point[1])])
        all_proj = np.array([[p[0] + 0.45 * p[1], p[2] - 0.25 * p[1]] for p in points], dtype=float)
        lo = all_proj.min(axis=0)
        hi = all_proj.max(axis=0)
        span = max(float(hi[0] - lo[0]), float(hi[1] - lo[1]), 1.0)
        scale = (panel_w - 2 * margin) / span
        return (
            int(panel * panel_w + margin + (projected[0] - lo[0]) * scale),
            int(height - margin - (projected[1] - lo[1]) * scale),
        )

    def panel_project_side(point: np.ndarray, panel: int) -> tuple[int, int]:
        margin = 35
        panel_w = width // 3
        all_proj = points[:, [0, 2]]
        lo = all_proj.min(axis=0)
        hi = all_proj.max(axis=0)
        span = max(float(hi[0] - lo[0]), float(hi[1] - lo[1]), 1.0)
        scale = (panel_w - 2 * margin) / span
        return (
            int(panel * panel_w + margin + (float(point[0]) - lo[0]) * scale),
            int(height - margin - (float(point[2]) - lo[1]) * scale),
        )

    for edge in design.edges:
        ia = _vertex_index(design, edge.vertices[0])
        ib = _vertex_index(design, edge.vertices[1])
        color = _rgb_for_assignment(edge.assignment)
        _draw_line(image, width, height, *panel_project_2d(coords2[edge.vertices[0]], 0), *panel_project_2d(coords2[edge.vertices[1]], 0), color)
        _draw_line(image, width, height, *panel_project_iso(points[ia], 1), *panel_project_iso(points[ib], 1), color)
        _draw_line(image, width, height, *panel_project_side(points[ia], 2), *panel_project_side(points[ib], 2), color)

    raw = b"".join(b"\x00" + bytes(image[y * width * 3 : (y + 1) * width * 3]) for y in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def _rgb_for_assignment(assignment: str) -> tuple[int, int, int]:
    if assignment == "M":
        return (214, 39, 40)
    if assignment == "V":
        return (31, 119, 180)
    if assignment == "F":
        return (120, 120, 120)
    return (17, 17, 17)


def _draw_line(
    image: bytearray,
    width: int,
    height: int,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    color: tuple[int, int, int],
) -> None:
    dx = abs(x1 - x0)
    sx = 1 if x0 < x1 else -1
    dy = -abs(y1 - y0)
    sy = 1 if y0 < y1 else -1
    err = dx + dy
    x, y = x0, y0
    while True:
        for ox in (-1, 0, 1):
            for oy in (-1, 0, 1):
                xx, yy = x + ox, y + oy
                if 0 <= xx < width and 0 <= yy < height:
                    idx = 3 * (yy * width + xx)
                    image[idx : idx + 3] = bytes(color)
        if x == x1 and y == y1:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            x += sx
        if e2 <= dx:
            err += dx
            y += sy


def _plot_edges_2d(ax: Any, design: Design, coords: dict[str, np.ndarray]) -> None:
    for edge in design.edges:
        a = coords[edge.vertices[0]]
        b = coords[edge.vertices[1]]
        color, style, width = _edge_style(edge.assignment)
        ax.plot([a[0], b[0]], [a[1], b[1]], color=color, linestyle=style, linewidth=width)


def _edge_style(assignment: str) -> tuple[str, str, float]:
    if assignment == "M":
        return "#d62728", "-", 1.6
    if assignment == "V":
        return "#1f77b4", "--", 1.6
    if assignment == "F":
        return "#777777", ":", 0.9
    return "#111111", "-", 1.2


def _vertex_index(design: Design, vertex_id: str) -> int:
    for index, vertex in enumerate(design.vertices):
        if vertex.id == vertex_id:
            return index
    raise KeyError(vertex_id)


def _run_bistable_probe(design: Design | BarHingeFixture, probe: str) -> dict[str, Any]:
    from scripts.analyze_ab import run_ptd_cartesian_physical_control

    if isinstance(design, BarHingeFixture) and design.name == "single_vertex_ptd":
        return run_ptd_cartesian_physical_control()
    if probe in {"ptd_cartesian", "node:v_center:z"}:
        return run_ptd_cartesian_physical_control()
    return {"status": "not_run", "reason": f"unsupported bistable_probe {probe!r}"}


def _write_ledger(design: Design | BarHingeFixture, verdict: dict[str, Any], out_path: Path | None) -> None:
    if out_path is None:
        return
    out_path.mkdir(parents=True, exist_ok=True)
    if isinstance(design, Design):
        (out_path / "design.json").write_text(json.dumps(design.to_dict(), indent=2) + "\n")
    else:
        (out_path / "design.json").write_text(json.dumps(design.to_dict(), indent=2) + "\n")
    (out_path / "verdict.json").write_text(json.dumps(verdict, indent=2) + "\n")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run the authoring-loop fold_and_report experiment.")
    parser.add_argument("--design-json", type=Path, help="Path to a Design.to_dict JSON file")
    parser.add_argument("--component", choices=[row["name"] for row in list_components()], help="Component name to instantiate")
    parser.add_argument("--params-json", default="{}", help="JSON object passed to the component")
    parser.add_argument("--bistable-probe", default=None)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)

    if args.design_json:
        design = design_from_dict(json.loads(args.design_json.read_text()))
    elif args.component:
        from origami_design import authoring

        params = json.loads(args.params_json)
        design = getattr(authoring, args.component)(**params)
    else:
        parser.error("one of --design-json or --component is required")
    verdict = fold_and_report(design, bistable_probe=args.bistable_probe, out_dir=args.out)
    print(json.dumps({"schema": verdict["schema"], "foldable": verdict["foldable"], "clean": verdict["clean"], "out": str(args.out)}))
    return 0


_NODE_RUNNER = r'''
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const config = JSON.parse(await readFile(process.argv[2], "utf8"));
const headless = await import(pathToFileURL(`${config.project_root}/webdemo/headless_session.mjs`).href);
const { createSession, foldNumericMetrics } = headless;
const iterations = Number(config.iterations_per_step || 30);
const settlePasses = Number(config.settle_passes || 80);
const finalFp = Number(config.final_fp || 0.95);
const step = Number(config.step || 0.05);
const session = await createSession();

async function settle(maxPasses = settlePasses) {
  let prev = null;
  let stable = 0;
  let last = null;
  for (let i = 0; i < maxPasses; i += 1) {
    await session.step(iterations);
    const state = session.getState();
    last = state;
    const strain = Number(state.maxFaceStrain ?? 0);
    if (state.converged !== false && prev !== null && Math.abs(strain - prev) < 5e-5) {
      stable += 1;
      if (stable >= 3) return state;
    } else {
      stable = 0;
    }
    prev = strain;
  }
  return last || session.getState();
}

function progressParams(fp) {
  return {
    foldProgress: fp,
    foldPercent: fp,
    restDepth: fp,
    foldDepth: fp,
    restAngleScale: fp,
    iterationsPerStep: iterations,
  };
}

let payload = null;
if (config.mode === "sheet") {
  await session.loadSheet(0, { ...(config.sheet || {}), iterationsPerStep: iterations });
  await settle();
  for (let p = step; p <= finalFp + 1e-9; p += step) {
    const fp = Math.round(p * 1000) / 1000;
    await session.rebuild(fp, { ...(config.sheet || {}), iterationsPerStep: iterations });
    await settle();
  }
} else if (config.mode === "document") {
  payload = JSON.parse(await readFile(config.payload_path, "utf8"));
  await session.loadDocument(payload, progressParams(0));
  await settle();
  for (let p = step; p <= finalFp + 1e-9; p += step) {
    const fp = Math.round(p * 1000) / 1000;
    await session.send({ type: "rebuild", params: progressParams(fp), preservePositions: true, iterations });
    await settle();
  }
} else {
  throw new Error(`unknown fold mode ${config.mode}`);
}

const finalState = session.getState();
const metrics = foldNumericMetrics(finalState, payload);
const positions = ArrayBuffer.isView(finalState.positions)
  ? Array.from(finalState.positions)
  : (Array.isArray(finalState.positions) ? finalState.positions : []);
const compact = {
  positions,
  energy: Number(finalState.energy),
  maxFaceStrain: Number(finalState.maxFaceStrain),
  branchId: finalState.branchId,
  converged: Boolean(finalState.converged),
  pending: Boolean(finalState.pending),
  addressEdges: finalState.address?.edges || [],
  metrics,
};
await writeFile(config.state_out, JSON.stringify(compact, null, 2));
await session.close();
console.log(JSON.stringify({
  ok: true,
  branchId: compact.branchId,
  converged: compact.converged,
  maxFaceStrain: compact.maxFaceStrain,
  metrics,
}));
'''.lstrip()


if __name__ == "__main__":
    raise SystemExit(main())
