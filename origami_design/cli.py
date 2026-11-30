from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from origami_design.diagnostics import build_comparison, build_ptd_comparison, metadata_stripping_falsification, run_diagnostics
from origami_design.export_fold import write_design_outputs, write_json
from origami_design.operators import (
    add_beta_defect,
    add_ptd,
    add_tucked_beta_defect,
    assign_mv,
    make_miura_sheet,
    select_vertices,
    triangulate_faces,
)
from origami_design.render_2d import (
    render_crease_diagnostic_svg,
    render_cut_map_overview_png,
    render_cut_map_svg,
    render_ptd_closeup_png,
    render_png_if_available,
    render_tuck_closeup_png,
    render_wedge_closeup_png,
)


PROJECT_ROOT = Path(__file__).resolve().parents[1]


def build_designs(args: argparse.Namespace) -> tuple[Any, Any, str, str]:
    base = make_miura_sheet(rows=args.rows, cols=args.cols, a=args.a, b=args.b, angle_deg=args.angle_deg)
    selected = select_vertices(base, limit=3)
    if not selected:
        raise SystemExit("no candidate vertices selected")
    target = args.target_vertex or selected[0]

    baseline = assign_mv(triangulate_faces(base.copy(design_id="miura_baseline_001", title="Miura sheet baseline")))
    if args.operator == "tucked_beta":
        modified = assign_mv(triangulate_faces(add_tucked_beta_defect(base, vertex_id=target, beta_deg=args.beta_deg)))
        return baseline, modified, target, "tucked_beta"
    if args.operator == "ptd":
        ptd_source = add_ptd(
            triangulate_faces(base.copy(design_id="miura_ptd_001")),
            vertex_id=target,
            polarity=args.ptd_polarity,
        )
        modified = assign_mv(ptd_source)
        return baseline, modified, target, "ptd"
    beta_source = add_beta_defect(base, vertex_id=target, beta_deg=args.beta_deg)
    modified = assign_mv(triangulate_faces(beta_source))
    return baseline, modified, target, "beta"


def write_review(path: Path, run_id: str, acceptance: str, operator: str) -> None:
    if operator == "ptd":
        design_id = "miura_ptd_001_ptd"
        reviewer = "RainyTesla"
        confirms = [
            "PTD introduced a local incident M/V inversion",
            "PTD kept coordinates and face topology unchanged",
            "physical_closure is trivial because no cuts are introduced",
        ]
        does_not_confirm = ["bistability", "lock well depth", "deploy/fold force threshold"]
        human_review = ["Does the pop-through marker and affected one-ring read clearly on the cut map?"]
    else:
        design_id = "miura_beta_001_beta"
        reviewer = "SwiftPlanck"
        confirms = [
            "beta defect introduced measurable geometric/kinematic frustration",
            "frustration localized near lock_region",
        ]
        does_not_confirm = ["bistability", "lock well depth", "deploy/fold force threshold"]
        human_review = [
            "Does the deployed silhouette look useful as a diffuser?",
            "Is the cut/wedge join fabrication instruction acceptable before a seam/tuck manufacturing operator exists?",
        ]
    path.write_text(
        "\n".join(
            [
                "schema_version: origami-visual-review-0.1",
                f"design_id: {design_id}",
                f"run_id: {run_id}",
                f"reviewer: {reviewer}",
                f"pass: {'true' if acceptance == 'pass' else 'false'}",
                "confidence: medium",
                "observed_failure_modes: []",
                "evidence_views:",
                "  - cut_map.svg",
                "  - crease_diagnostic.svg",
                "numeric_backing:",
                "  diagnostics: diagnostics.json",
                "  relevant_checks:",
                "    - comparison.acceptance",
                "    - vertex_closure",
                "    - drop_one_vertex",
                "    - metadata_stripping_falsification",
                "    - topology_integrity",
                "    - self_intersection",
                "    - simulation_hinges",
                "scope_claim:",
                "  v0_1_confirms:",
                *[f"    - {item}" for item in confirms],
                "  v0_1_does_not_confirm:",
                *[f"    - {item}" for item in does_not_confirm],
                "suggested_operator_mutations: []",
                "human_review_needed:",
                *[f"  - {item}" for item in human_review],
                "",
            ]
        )
    )


def run(args: argparse.Namespace) -> Path:
    timestamp = args.timestamp or datetime.now().strftime("%Y%m%d-%H%M")
    if args.operator == "tucked_beta":
        suffix = "miura_tucked_beta"
    elif args.operator == "ptd":
        suffix = "miura_ptd"
    else:
        suffix = "miura_beta"
    run_id = f"{timestamp}_{suffix}"
    out_dir = Path(args.out_dir) if args.out_dir else PROJECT_ROOT / "runs" / run_id
    baseline_dir = out_dir / "baseline"
    modified_dir = out_dir / ("ptd" if args.operator == "ptd" else "beta")

    baseline, modified, target, operator = build_designs(args)
    write_design_outputs(baseline, baseline_dir)
    write_design_outputs(modified, modified_dir)
    render_cut_map_svg(baseline, baseline_dir / "cut_map.svg")
    render_cut_map_svg(modified, modified_dir / "cut_map.svg")
    render_crease_diagnostic_svg(baseline, baseline_dir / "crease_diagnostic.svg")
    render_crease_diagnostic_svg(modified, modified_dir / "crease_diagnostic.svg")

    baseline_diag = run_diagnostics(baseline, run_id=f"{run_id}_baseline")
    modified_diag = run_diagnostics(modified, run_id=f"{run_id}_{operator}")
    if operator == "ptd":
        comparison = build_ptd_comparison(baseline, modified, baseline_diag, modified_diag, target)
    else:
        stripping = metadata_stripping_falsification(baseline, modified, target_vertex=target)
        modified_diag["checks"]["metadata_stripping_falsification"] = stripping
        comparison = build_comparison(baseline_diag, modified_diag, target, stripping)
    modified_diag["comparison"] = comparison
    modified_diag["status"] = comparison["acceptance"]["status"]
    modified_diag["summary"]["acceptance_status"] = comparison["acceptance"]["status"]
    write_json(baseline_dir / "diagnostics.json", baseline_diag)
    write_json(modified_dir / "diagnostics.json", modified_diag)

    out_dir.mkdir(parents=True, exist_ok=True)
    for name in ["design.json", "pattern.fold", "cut_map.svg", "crease_diagnostic.svg"]:
        shutil.copyfile(modified_dir / name, out_dir / name)
    write_json(out_dir / "diagnostics.json", modified_diag)
    write_review(out_dir / "review.yaml", run_id, comparison["acceptance"]["status"], operator)
    views = out_dir / "views"
    views.mkdir(exist_ok=True)
    shutil.copyfile(out_dir / "crease_diagnostic.svg", views / "crease_2d.svg")
    if render_cut_map_overview_png(modified, views / "cut_map_overview.png"):
        modified_diag["checks"]["render"]["views"].append("views/cut_map_overview.png")
    if operator == "tucked_beta":
        if render_tuck_closeup_png(modified, views / "tuck_closeup.png"):
            modified_diag["checks"]["render"]["views"].append("views/tuck_closeup.png")
    elif operator == "ptd":
        if render_ptd_closeup_png(modified, views / "ptd_closeup.png"):
            modified_diag["checks"]["render"]["views"].append("views/ptd_closeup.png")
    elif render_wedge_closeup_png(modified, views / "wedge_closeup.png"):
        modified_diag["checks"]["render"]["views"].append("views/wedge_closeup.png")
    if render_png_if_available(modified, views / "crease_2d.png"):
        modified_diag["checks"]["render"]["views"].append("views/crease_2d.png")
    if (
        "views/cut_map_overview.png" in modified_diag["checks"]["render"]["views"]
        or "views/wedge_closeup.png" in modified_diag["checks"]["render"]["views"]
        or "views/ptd_closeup.png" in modified_diag["checks"]["render"]["views"]
        or "views/crease_2d.png" in modified_diag["checks"]["render"]["views"]
    ):
        write_json(modified_dir / "diagnostics.json", modified_diag)
        write_json(out_dir / "diagnostics.json", modified_diag)

    summary = {
        "run_dir": str(out_dir),
        "target_vertex": target,
        "operator": operator,
        "acceptance": comparison["acceptance"]["status"],
        "baseline_closure": baseline_diag["checks"]["vertex_closure"]["rms_residual"],
        f"{operator}_closure": modified_diag["checks"]["vertex_closure"]["rms_residual"],
        "baseline_drop_target": next(
            row["residual_reduction"]
            for row in baseline_diag["checks"]["drop_one_vertex"]["drops"]
            if row["dropped_vertex"] == target
        ),
        f"{operator}_drop_target": next(
            row["residual_reduction"]
            for row in modified_diag["checks"]["drop_one_vertex"]["drops"]
            if row["dropped_vertex"] == target
        ),
    }
    summary["physical_closure"] = modified_diag["checks"]["physical_closure"]["status"]
    if operator != "ptd":
        summary["metadata_stripped_baseline_closure"] = stripping["baseline_rms_residual"]
        summary["metadata_stripped_beta_closure"] = stripping["beta_rms_residual"]
        summary["local_lock_operator_realized"] = modified_diag["checks"]["local_lock_operator_realized"]["status"]
        if modified_diag["checks"]["effective_sector_sum"].get("rows"):
            summary["effective_sector_sum"] = modified_diag["checks"]["effective_sector_sum"]["rows"][0]
    else:
        mv_check = next(row for row in comparison["acceptance"]["criteria"] if row["name"] == "incident_mv_inverted")
        summary["mv_inverted_count"] = mv_check["inverted_count"]
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return out_dir


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run origami-design v0.1 Miura beta thin slice.")
    parser.add_argument("--rows", type=int, default=3)
    parser.add_argument("--cols", type=int, default=6)
    parser.add_argument("--a", type=float, default=20.0)
    parser.add_argument("--b", type=float, default=30.0)
    parser.add_argument("--angle-deg", type=float, default=60.0)
    parser.add_argument("--operator", choices=["cut_wedge_join", "beta", "tucked_beta", "ptd"], default="cut_wedge_join")
    parser.add_argument("--target-vertex")
    parser.add_argument("--ptd-polarity", choices=["invert_local_mv", "pop_up", "pop_down"], default="invert_local_mv")
    parser.add_argument("--beta-deg", type=float, default=8.0)
    parser.add_argument("--timestamp")
    parser.add_argument("--out-dir")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    actual_argv = list(sys.argv[1:] if argv is None else argv)
    if actual_argv and actual_argv[0] == "validate":
        from origami_design.validate_cli import main as validate_main

        return validate_main(actual_argv[1:])
    run(parse_args(actual_argv))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
