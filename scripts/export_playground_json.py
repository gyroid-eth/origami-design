#!/usr/bin/env python3
"""Export typed OrigamiDesign structures as browser-playground JSON.

One JSON file carries everything the playground needs for one structure:

- ``model``    — the compiled canonical bar-and-hinge model, field-for-field in
  the same format as ``webdemo/data/solver_parity_fixtures.json`` so that
  ``solver.js modelFromCanonical(payload.model)`` consumes it directly (no
  JS-side rebuild, no drift against the Python compile).
- ``nodes`` / ``edges`` — typed-design vertices and edges with 2D development
  coordinates: the data source for the 2D fold-diagram panel.
- ``weld_records`` / ``topology`` — seam/wedge identification records and the
  Euler characteristic (closed surfaces are first-class).
- ``anchors`` / ``push_candidates`` / ``interaction_hints`` — suggested fixed
  node sets and pinch targets for interactive use.

Schema authority: md/SCHEMA_playground_json.md (version field below).
Compile authority: scripts/compile_to_bar_hinge.py (typed canonical route).
``webdemo/*.js`` is read-only for this script — it only writes ``webdemo/data/``.

Running as a script writes the reference examples:
  (a) M1 single degree-4 vertex (kawasaki-defect snap vertex, deep branch rest)
  (a') M1 bistable variant (verified snap habit, loads at well A)
  (a'') true Miura vertex baseline (flat-foldable, monostable contrast)
  (b) 3x3 Miura sheet with a beta=15 deg boundary-dart wedge defect (wedge_join weld)
  (c) seam-closed corrugated Miura cylinder (2x6, anchor demo parameters)
  (d) seam-closed Kresling cylinder (validated n=6 bistable snap)
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from dataclasses import replace as dataclass_replace
from pathlib import Path
from typing import Any, Callable, Sequence

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from origami_design.model import Design, Edge, Face, Vertex, default_materials
from origami_design.compliant_crease import (
    LOAD_NODES_ZF_EXAMPLE01,
    SUPPORT_NODES_ZF_EXAMPLE01,
    ZF_EXAMPLE01_PRESET,
    build_zf_example01_compliant_model,
    compile_compliant_design,
    serialize_compliant_model,
    with_crease_representation,
)
from origami_design.operators import (
    add_beta_defect,
    assign_mv,
    make_miura_sheet,
    select_vertices,
    triangulate_faces,
)
from origami_design.seam import (
    add_seam,
    cylinder_seam_chains,
    euler_characteristic,
    make_corrugated_cylinder_sheet,
)
from scripts.bar_hinge_static import Bar, BarHingeModel, Hinge, signed_dihedral

# compile_to_bar_hinge, make_square_twist_print_kit, run_silverberg_reduced_angle and
# waitukaitis_vertex are imported lazily inside the generators that use them so lightweight
# converters (which only need serialize_model) work without optional research modules.

SCHEMA = "origami_design_playground_v1"
SCHEMA_VERSION = 1
DATA_DIR = PROJECT_ROOT / "webdemo" / "data"
FIXTURE_DIR = DATA_DIR / "fixtures"

# --- M1 single-vertex constants -------------------------------------------
# Crease directions and length are the M1 print-kit geometry
# (scripts/make_m1_single_vertex_print_kit.py: sectors 60/120/60/120, 70 mm).
# NOTE (2026-06-12): the alternating sector order [60,120,60,120] violates
# Kawasaki (opposite sums 120/240, not 180/180), so this is NOT a Miura
# vertex: it is a developable, NON-flat-foldable "kawasaki-defect" snap
# vertex.  That is by design, not by accident - the true flat-foldable Miura
# vertex has no usable bistable cell (probe 2026-06-12: barriers <= 0.16 =
# 1/40 of the kawasaki-defect cell), so robust snap REQUIRES the Kawasaki
# violation.  See playground_miura_vertex for the flat-foldable baseline.
# Rest angles are the Waitukaitis branch rest actually used by the M1
# simulation (runs/20260611-165118_m1_domain_map summary.json "inputs").
# Sign convention is FOLD edges_foldAngle: positive = V, negative = M, so the
# M/V labels below are sign-consistent with the rest angles by construction
# (gauge-mirror rule: assignment sign must match the fold-angle sign).
M1_CREASE_ANGLES_DEG = [0.0, 60.0, 180.0, 240.0]
M1_CREASE_LENGTH_MM = 70.0
M1_PANEL_OUTER_RADIUS_FACTOR = 1.22
M1_REST_ANGLES_DEG = [
    140.08620794740722,
    71.97708168819474,
    -140.0862079474072,
    -71.97708168819477,
]
M1_SINGLE_VERTEX_REAL_DIHEDRAL_RELABELS = {
    0: {
        "assignment": "M",
        "previous_assignment": "V",
        "theta_deg": -140.08620794740722,
        "source": "runs/tmp_qm_preset_cp_audit_20260613-0804/audit.md",
        "reason": "real-coordinate signed dihedral mid-fold audit",
    }
}

# --- M1 bistable rest habit (verified domain-map cell) ----------------------
# runs/20260611-165118_m1_domain_map domain map cell ix=0/iy=1: the symmetric
# M1 sectors with the positive-control rest template at fold progress 0.25.
# This cell keeps two branch wells under BOTH well-detection windows (1 and 3;
# the asym=0.25 cell does not, which is the cause of the representative
# re-run mismatch in that run).  Branch+bridge barriers: snap A->B 3.2905,
# reverse B->A 3.2730 (kc=1 units).  Values are in the Waitukaitis rho
# convention (positive = mountain); the FOLD targets on the typed edges are
# the negation (FOLD positive = valley).
M1_BISTABLE_REST_RHO_DEG = [-16.75, 28.500000000000004, 28.0, -16.0]
M1_BISTABLE_DEFAULT_PROGRESS = 0.25
# axial 800 keeps the one-ring near-isometric; at the M1 default (20) bar
# stretching bypasses the rigid-branch frustration and the two wells merge.
M1_BISTABLE_AXIAL_STIFFNESS = 800.0
M1_BISTABLE_FLAT_NORM_TOL = 0.12

# --- Silverberg square-twist playground reference --------------------------
SQUARE_TWIST_PHI_DEG = 45.0
SQUARE_TWIST_CENTRAL_SQUARE_MM = 50.0
SQUARE_TWIST_KB_OVER_KC = 1000.0
SQUARE_TWIST_AXIAL_STIFFNESS = 5000.0
SQUARE_TWIST_REST_OPENING_FRACTION = 0.001

# --- Kresling bistable cylinder reference ---------------------------------
KRESLING_N = 6
KRESLING_RADIUS_MM = 20.0
KRESLING_PHI0_DEG = 80.0
KRESLING_H0_MM = 35.0
KRESLING_PHI1_DEG = 240.0 - KRESLING_PHI0_DEG
KRESLING_ALPHA_DEG = 360.0 / KRESLING_N
KRESLING_SIDE_A2 = KRESLING_H0_MM**2 + 2.0 * KRESLING_RADIUS_MM**2 * (
    1.0 - math.cos(math.radians(KRESLING_PHI0_DEG))
)
KRESLING_H1_MM = math.sqrt(
    KRESLING_SIDE_A2
    - 2.0 * KRESLING_RADIUS_MM**2 * (1.0 - math.cos(math.radians(KRESLING_PHI1_DEG)))
)
KRESLING_VALIDATED_LOW_HEIGHT_MM = 18.290067428638203
KRESLING_REFERENCE_STEPS = 21
KRESLING_AXIAL_STIFFNESS = 1.0e6
KRESLING_CREASE_STIFFNESS = 1.0
KRESLING_FACET_STIFFNESS = 1.0
ZF_EXAMPLE01_SOURCE_COMMIT = "83b4b56"
ZF_EXAMPLE01_RUN_DIR = "runs/tmp_bl_zf_step2_20260612-1933"


def serialize_model(model: BarHingeModel) -> dict[str, Any]:
    """Canonical model block.

    Field-for-field identical to ``_serialize_model`` in
    scripts/export_solver_parity_fixtures.py (the format solver.js
    ``modelFromCanonical`` already consumes); the parity is asserted in
    tests/test_export_playground_json.py.
    """
    return {
        "node_count": model.node_count,
        "positions0": model.positions0.tolist(),
        "original_positions": model.original_positions.tolist(),
        "original_to_canonical": [int(v) for v in model.original_to_canonical.tolist()],
        "bars": [
            {
                "i": int(bar.i),
                "j": int(bar.j),
                "length0": float(bar.length0),
                "stiffness": float(bar.stiffness),
                "source": bar.source,
            }
            for bar in model.bars
        ],
        "hinges": [
            {
                "edge": [int(hinge.edge[0]), int(hinge.edge[1])],
                "face_a": [int(v) for v in hinge.face_a],
                "face_b": [int(v) for v in hinge.face_b],
                "rest_angle": float(hinge.rest_angle),
                "stiffness": float(hinge.stiffness),
                "kind": hinge.kind,
                "assignment": hinge.assignment,
                "source": hinge.source,
            }
            for hinge in model.hinges
        ],
        "triangles": [[int(v) for v in tri] for tri in model.triangles],
        "weld_pairs": [[int(a), int(b)] for a, b in model.weld_pairs],
        "preweld_gaps": [float(v) for v in model.preweld_gaps],
        "metadata": model.metadata,
    }


def model_from_payload(payload: dict[str, Any]) -> BarHingeModel:
    """Rebuild a Python BarHingeModel from a payload's model block.

    This is the loader's view of the data: everything the solver needs must
    round-trip through this function (tests assert it does).
    """
    raw = payload["model"]
    return BarHingeModel(
        positions0=np.asarray(raw["positions0"], dtype=float),
        original_positions=np.asarray(raw["original_positions"], dtype=float),
        original_to_canonical=np.asarray(raw["original_to_canonical"], dtype=int),
        bars=[Bar(**bar) for bar in raw["bars"]],
        hinges=[
            Hinge(
                edge=tuple(h["edge"]),
                face_a=tuple(h["face_a"]),
                face_b=tuple(h["face_b"]),
                rest_angle=h["rest_angle"],
                stiffness=h["stiffness"],
                kind=h["kind"],
                assignment=h["assignment"],
                source=h["source"],
            )
            for h in raw["hinges"]
        ],
        triangles=[tuple(tri) for tri in raw["triangles"]],
        weld_pairs=[tuple(pair) for pair in raw["weld_pairs"]],
        preweld_gaps=list(raw["preweld_gaps"]),
        metadata=raw["metadata"],
    )


def m1_sector_angles_rad() -> list[float]:
    return [
        math.radians((M1_CREASE_ANGLES_DEG[(i + 1) % 4] - M1_CREASE_ANGLES_DEG[i]) % 360.0)
        for i in range(4)
    ]


def m1_one_ring_positions_from_rho(rho: Sequence[float]) -> np.ndarray:
    """3D one-ring node positions for a closure-consistent fold-angle vector.

    Mirrors SingleVertexRenderCell.state_from_rho (run_single_vertex_snap):
    panel 0 stays put and panels 1..3 rotate about creases 1..3; crease 0's
    dihedral is implied by closure, so ``rho`` must come from rigid-branch
    sampling (an off-branch vector is not realizable as positions).
    """
    from scripts.waitukaitis_vertex import crease_dirs, rotation_matrix

    dirs = crease_dirs(m1_sector_angles_rad())
    transforms = [np.eye(3)]
    current = np.eye(3)
    for crease_index in (1, 2, 3):
        axis = current @ dirs[crease_index]
        current = rotation_matrix(axis, float(rho[crease_index])) @ current
        transforms.append(current.copy())
    positions = np.zeros((5, 3), dtype=float)
    for index in range(4):
        positions[1 + index] = transforms[index] @ (M1_CREASE_LENGTH_MM * dirs[index])
    return positions


def m1_complete_panel_embedding_from_rho(design: Design, rho: Sequence[float]) -> dict[str, list[float]]:
    """Folded 3D embedding for the complete-panel M1 one-ring.

    Rim nodes come from the single-vertex kinematic branch.  Each outer panel
    vertex is then placed in the plane of its sector using the same affine
    coordinates it has in the flat development.
    """
    ring = m1_one_ring_positions_from_rho(rho)
    embedding: dict[str, list[float]] = {"v_center": [float(v) for v in ring[0]]}
    for index in range(4):
        embedding[f"v_rim_{index}"] = [float(v) for v in ring[1 + index]]

    dev = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}
    center2 = dev["v_center"]
    center3 = ring[0]
    for index in range(4):
        a_id = f"v_rim_{index}"
        b_id = f"v_rim_{(index + 1) % 4}"
        outer_id = f"v_outer_{index}"
        basis = np.column_stack((dev[a_id] - center2, dev[b_id] - center2))
        coeff = np.linalg.lstsq(basis, dev[outer_id] - center2, rcond=None)[0]
        outer = center3 + coeff[0] * (ring[1 + index] - center3) + coeff[1] * (ring[1 + ((index + 1) % 4)] - center3)
        embedding[outer_id] = [float(v) for v in outer]
    return embedding


def m1_branch_well_context(rest_rho_rad: np.ndarray, *, samples: int = 81) -> tuple[list[Any], list[Any]]:
    """(non-flat branch wells sorted by energy, sampled branches) for the M1
    vertex under a fold-spring rest habit (strict window=3, the single-run
    pipeline standard)."""
    from scripts.waitukaitis_vertex import find_stable_minima, sample_branches

    branches = sample_branches(m1_sector_angles_rad(), samples=samples)
    minima = find_stable_minima(branches, np.asarray(rest_rho_rad, dtype=float), np.ones(4))
    nonflat = [m for m in minima if float(np.linalg.norm(m.rho)) > M1_BISTABLE_FLAT_NORM_TOL]
    nonflat.sort(key=lambda m: float(m.energy))
    return nonflat, branches


def m1_branch_wells(rest_rho_rad: np.ndarray, *, samples: int = 81) -> list[Any]:
    return m1_branch_well_context(rest_rho_rad, samples=samples)[0]


def m1_snap_pin_path(wells: list[Any], branches: list[Any], *, node_index: int = 3) -> list[list[float]]:
    """Reference single-finger snap path: pin positions of one rim node along
    the rigid branch between the two wells.

    A straight-line drag between the wells' rim positions does NOT snap (the
    free rim cannot follow the coordinated branch motion and the release falls
    into the near-flat global well); dragging along the branch path does.
    """
    well_a, well_b = wells
    if well_a.branch != well_b.branch:
        raise RuntimeError("expected both wells on one rigid branch")
    branch = next(b for b in branches if b.label == well_a.branch)
    lo, hi = sorted((int(well_a.index), int(well_b.index)))
    return [
        [float(v) for v in m1_one_ring_positions_from_rho(branch.rho[idx])[node_index]]
        for idx in range(lo, hi + 1)
    ]


def _seam_canonical_edge_keys(
    design: Design, model: BarHingeModel, vertex_index: dict[str, int]
) -> set[tuple[int, int]]:
    keys: set[tuple[int, int]] = set()
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") != "seam":
            continue
        for ea_id, eb_id in weld.get("edge_pairs", []):
            for edge_id in (ea_id, eb_id):
                edge = design.edge(edge_id)
                a = int(model.original_to_canonical[vertex_index[edge.vertices[0]]])
                b = int(model.original_to_canonical[vertex_index[edge.vertices[1]]])
                if a != b:
                    keys.add((a, b) if a < b else (b, a))
    return keys


def _hinge_roles(
    design: Design, model: BarHingeModel, vertex_index: dict[str, int]
) -> list[str]:
    """One role per model.hinges entry: seam / crease / facet."""
    seam_keys = _seam_canonical_edge_keys(design, model, vertex_index)
    roles = []
    for hinge in model.hinges:
        key = tuple(sorted(int(v) for v in hinge.edge))
        if key in seam_keys:
            roles.append("seam")
        elif hinge.kind == "facet_bend":
            roles.append("facet")
        else:
            roles.append("crease")
    return roles


def _edge_role(edge: Edge, seam_edge_ids: set[str]) -> str:
    if edge.id in seam_edge_ids:
        return "seam"
    if edge.assignment in {"B", "C"}:
        return "boundary"
    if edge.assignment == "F":
        return "facet"
    return "crease"


def _seam_edge_ids(design: Design) -> set[str]:
    ids: set[str] = set()
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") != "seam":
            continue
        for ea_id, eb_id in weld.get("edge_pairs", []):
            ids.add(ea_id)
            ids.add(eb_id)
    return ids


def boundary_vertex_ids(design: Design) -> list[str]:
    out: set[str] = set()
    for edge in design.edges:
        if edge.assignment in {"B", "C"}:
            out.update(edge.vertices)
    return sorted(out)


def resolve_anchor(
    design: Design,
    model: BarHingeModel,
    vertex_index: dict[str, int],
    *,
    anchor_id: str,
    label: str,
    vertex_ids: Sequence[str],
) -> dict[str, Any]:
    nodes = sorted({int(model.original_to_canonical[vertex_index[vid]]) for vid in vertex_ids})
    return {"id": anchor_id, "label": label, "vertex_ids": list(vertex_ids), "nodes": nodes}


def export_playground_payload(
    design: Design,
    *,
    name: str,
    description: str,
    axial_stiffness: float,
    crease_stiffness: float,
    facet_stiffness: float,
    fold_angle_scale: float = 1.0,
    embedding: dict[str, Sequence[float]] | None = None,
    hinge_rest: str = "fold_angle",
    max_preweld_gap: float | None = None,
    anchors: Sequence[dict[str, Any]] = (),
    push_candidate_vertex_ids: Sequence[str] = (),
    provenance: dict[str, Any] | None = None,
    default_progress: float = 1.0,
    post_compile: Callable[[BarHingeModel], BarHingeModel] | None = None,
    hinge_rest_label: str | None = None,
    extra_interaction_hints: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Typed Design -> playground payload (see md/SCHEMA_playground_json.md).

    ``hinge_rest``:
      - "fold_angle": hinge rest angles come from edges_foldAngle x
        fold_angle_scale (spring-loaded development; rest state may carry
        elastic energy at positions0)
      - "embedding": hinge rest angles re-measured from the embedded rest
        positions (stress-free rest, e.g. the welded cylinder)

    ``post_compile`` transforms the compiled model before serialization (the
    M1 bistable example uses it to transport an off-branch rest habit into
    the compiled sign convention and to load positions0 with a relaxed well).
    ``hinge_rest_label`` overrides the recorded stiffness.hinge_rest value in
    that case.
    """
    if hinge_rest not in {"fold_angle", "embedding"}:
        raise ValueError(f"unknown hinge_rest={hinge_rest!r}")
    from scripts.compile_to_bar_hinge import canonical_average, compile_design

    compiled = compile_design(
        design,
        embedding=embedding,
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
        fold_angle_scale=fold_angle_scale,
        max_preweld_gap=max_preweld_gap,
    )
    model = compiled.model
    if hinge_rest == "embedding":
        if embedding is None:
            raise ValueError("hinge_rest='embedding' requires an embedding")
        original = np.asarray([embedding[v.id] for v in design.vertices], dtype=float)
        model = model.copy_with_hinge_rest_from_positions(canonical_average(model, original))
    if post_compile is not None:
        model = post_compile(model)
    vertex_index = compiled.vertex_index

    seam_ids = _seam_edge_ids(design)
    nodes = [
        {
            "id": vertex.id,
            "original_index": index,
            "canonical_index": int(model.original_to_canonical[index]),
            "dev": [float(vertex.coord[0]), float(vertex.coord[1])],
            "rest3d": [float(v) for v in model.positions0[int(model.original_to_canonical[index])]],
        }
        for index, vertex in enumerate(design.vertices)
    ]
    edges = [
        {
            "id": edge.id,
            "vertices": [edge.vertices[0], edge.vertices[1]],
            "canonical": sorted(
                int(model.original_to_canonical[vertex_index[vid]]) for vid in edge.vertices
            ),
            "assignment": edge.assignment,
            "role": _edge_role(edge, seam_ids),
            "target_fold_angle_deg": (
                None if edge.target_fold_angle_deg is None else float(edge.target_fold_angle_deg)
            ),
            "is_manufacturing_crease": bool(edge.is_manufacturing_crease),
            "is_simulation_hinge": bool(edge.is_simulation_hinge),
        }
        for edge in design.edges
    ]
    push_candidates = [
        {
            "vertex_id": vid,
            "node": int(model.original_to_canonical[vertex_index[vid]]),
        }
        for vid in push_candidate_vertex_ids
    ]
    rest_energy = float(model.energy(model.positions0))
    flat_singular_rest = bool(
        embedding is None
        and float(np.max(np.abs(model.positions0[:, 2]))) < 1.0e-12
        and any(abs(float(h.rest_angle)) > 1.0e-12 for h in model.hinges)
    )
    dev_span = float(
        np.max(np.ptp(np.asarray([n["dev"] for n in nodes], dtype=float), axis=0))
    )
    payload = {
        "schema": SCHEMA,
        "schema_version": SCHEMA_VERSION,
        "name": name,
        "description": description,
        "generator": "scripts/export_playground_json.py",
        "default_progress": float(default_progress),
        "provenance": provenance or {},
        "units": {
            "length": design.units or "mm",
            "model_hinge_rest_angle": "radians",
            "edges_target_fold_angle": "degrees",
        },
        "stiffness": {
            "axial": float(axial_stiffness),
            "crease": float(crease_stiffness),
            "facet": float(facet_stiffness),
            "fold_angle_scale": float(fold_angle_scale),
            "hinge_rest": hinge_rest_label or hinge_rest,
        },
        "topology": {
            "euler_characteristic": int(euler_characteristic(design)),
            "original_nodes": int(model.original_node_count),
            "canonical_nodes": int(model.node_count),
            "weld_pair_count": len(model.weld_pairs),
            "max_preweld_gap": float(max(model.preweld_gaps, default=0.0)),
        },
        "model": serialize_model(model),
        "hinge_roles": _hinge_roles(design, model, vertex_index),
        "nodes": nodes,
        "edges": edges,
        "weld_records": [dict(weld) for weld in design.topology.get("weld_pairs", [])],
        "anchors": [
            resolve_anchor(design, model, vertex_index, **anchor) for anchor in anchors
        ],
        "push_candidates": push_candidates,
        "interaction_hints": {
            "flat_singular_rest": flat_singular_rest,
            "rest_energy": rest_energy,
            "suggested_nudge_amplitude": 0.01 * dev_span if flat_singular_rest else 0.0,
            "note": (
                "flat_singular_rest=true means positions0 is a perfectly flat sheet "
                "with non-zero hinge rest angles: the dihedral gradient is singular "
                "at z=0, so seed interactive solves with a small out-of-plane nudge"
            ),
            **(extra_interaction_hints or {}),
        },
    }
    return payload


def attach_compliant_crease_contract(
    payload: dict[str, Any],
    *,
    compliant_model: Any,
    selected: str = "compliant",
    fallback_reason: str,
    validation: dict[str, Any] | None = None,
    performance_budget: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Attach additive compliant-crease data while leaving payload["model"] intact."""

    out = dict(payload)
    out["crease_representation"] = {
        "selected": selected,
        "default": selected,
        "allowed": ["compliant", "zero_width"],
        "compiler_arg": "crease_representation",
        "scope": "model",
        "compliant": {
            "model_ref": "compliant_model",
            "preset": compliant_model.preset.to_json(),
            "active_edge_ids": compliant_model.active_edge_ids(),
        },
        "zero_width": {
            "model_ref": "model",
            "compile_route": "scripts.compile_to_bar_hinge.compile_design",
            "source": "same typed Design; no duplicate model definition",
        },
    }
    out["compliant_model"] = serialize_compliant_model(compliant_model)
    out["fallback_representation"] = {
        "representation": "zero_width",
        "model_ref": "model",
        "generation": {
            "route": "export_playground_payload(..., crease_representation='zero_width')",
            "same_typed_design": True,
            "params": {
                "axial": out["stiffness"]["axial"],
                "crease": out["stiffness"]["crease"],
                "facet": out["stiffness"]["facet"],
                "fold_angle_scale": out["stiffness"]["fold_angle_scale"],
                "hinge_rest": out["stiffness"]["hinge_rest"],
            },
        },
        "reason": fallback_reason,
        "phase2_ui_contract": "QM may expose Crease: compliant/simple and switch to model when compliant step time exceeds budget.",
    }
    out["interaction_hints"] = {
        **out["interaction_hints"],
        "crease_representation": out["crease_representation"],
    }
    if validation is not None:
        out["interaction_hints"]["compliant_validation"] = validation
    if performance_budget is not None:
        out["interaction_hints"]["performance_budget"] = performance_budget
    return out


# ------------------------------------------------------------------ examples


def make_zf_example01_design() -> tuple[Design, dict[str, Sequence[float]], dict[str, Any]]:
    """Typed wrapper around Zhu-Filipov Example01 Bistable4Vertex.

    The source example is already a folded 3D rest shape.  The 2D development
    stored in Design.vertices uses the xy projection for app diagrams; the
    physical zero-width fallback and compliant compiler both receive the 3D
    embedding.
    """
    reference = build_zf_example01_compliant_model()
    vertex_ids = [f"v_zf_{index:02d}" for index in range(1, reference.node0.shape[0] + 1)]
    vertices = [
        Vertex(vertex_ids[index], (float(point[0]), float(point[1])), {"source_old_node": index + 1})
        for index, point in enumerate(reference.node0)
    ]
    active_old_indices = set(reference.active_old_crease_indices())
    edges = []
    for index, (a_idx, b_idx) in enumerate(reference.old_crease_connect, start=1):
        internal = reference.old_crease_type[index - 1] > 1
        active = index in active_old_indices
        edges.append(
            Edge(
                id=f"e_zf_{index:02d}",
                vertices=(vertex_ids[a_idx - 1], vertex_ids[b_idx - 1]),
                assignment="V" if internal else "B",
                target_fold_angle_deg=0.0,
                role="soft_hinge" if internal else "boundary_or_cut",
                is_manufacturing_crease=active,
                is_simulation_hinge=active,
                k_crease=1.0 if active else None,
                k_panel=None,
                meta={
                    "source_old_crease": index,
                    "source_old_crease_type_count": reference.old_crease_type[index - 1],
                    "compliant_active": active,
                },
            )
        )
    faces = [
        Face(
            f"f_zf_{index:02d}",
            [vertex_ids[node_index - 1] for node_index in panel],
            meta={"source_old_panel": index, "source_old_panel_nodes": list(panel)},
        )
        for index, panel in enumerate(reference.panel0, start=1)
    ]
    center = reference.node0[0]
    spoke_indices = [edge[1] if edge[0] == 1 else edge[0] for edge in reference.old_crease_connect if 1 in edge]
    spoke_rows = []
    for old_index in spoke_indices:
        vec = reference.node0[old_index - 1] - center
        spoke_rows.append(
            {
                "old_node": int(old_index),
                "angle_xy_deg": float(math.degrees(math.atan2(vec[1], vec[0])) % 360.0),
            }
        )
    spoke_rows.sort(key=lambda row: row["angle_xy_deg"])
    sectors = [
        float((spoke_rows[(index + 1) % len(spoke_rows)]["angle_xy_deg"] - spoke_rows[index]["angle_xy_deg"]) % 360.0)
        for index in range(len(spoke_rows))
    ]
    factcheck = {
        "central_vertex_old_node": 1,
        "crease_angles_xy_deg": [row["angle_xy_deg"] for row in spoke_rows],
        "sector_angles_xy_deg": sectors,
        "kawasaki_opposite_sums_deg": [sectors[0] + sectors[2], sectors[1] + sectors[3]],
        "geometric_flat_foldability": "Kawasaki satisfied in the xy development (90/90/90/90)",
        "miura_classification": (
            "flat-foldable square degree-4 vertex; not the usual acute/obtuse "
            "Miura-ori vertex such as 60/120/120/60"
        ),
        "mv_assignment_note": "Z&F compliant strips do not encode a manufacturing M/V assignment in the source mesh.",
    }
    design = Design(
        design_id="zf_example01_compliant_vertex_001",
        title="Zhu-Filipov Example01 Bistable4Vertex compliant crease preset",
        units="m",
        source={
            "created_by": "agent",
            "base_pattern": {
                "type": "ZhuFilipovExample01Bistable4Vertex",
                "source_file": "ZhuFilipov_OrigamiSimulator/01_Example_Mechanical_Loading/Example01_Bistable4Vertex.m",
                "source_commit": ZF_EXAMPLE01_SOURCE_COMMIT,
            },
        },
        vertices=vertices,
        edges=edges,
        faces=faces,
        semantics={"regions": [], "defects": [], "selections": [], "vertex_factcheck": factcheck},
        topology={"weld_pairs": []},
        materials=default_materials(),
        operators=[
            {
                "op": "ZhuFilipovExample01Bistable4Vertex",
                "params": {
                    "preset": ZF_EXAMPLE01_PRESET.to_json(),
                    "active_old_creases": sorted(active_old_indices),
                },
            }
        ],
    )
    embedding = {
        vertex_ids[index]: [float(value) for value in reference.node0[index]]
        for index in range(reference.node0.shape[0])
    }
    return design, embedding, factcheck


def zf_example01_validation_block() -> dict[str, Any]:
    return {
        "verdict": "positive",
        "source_run": ZF_EXAMPLE01_RUN_DIR,
        "source_commit": ZF_EXAMPLE01_SOURCE_COMMIT,
        "counts": {
            "old_nodes": 9,
            "old_panels": 4,
            "new_nodes": 32,
            "bars": 72,
            "rot_springs": 48,
        },
        "release_retention": {
            "retained_fraction": 0.781494195005439,
            "released_mean_delta_z_m": 0.014066895510097902,
            "released_max_bar_strain": 0.003036351788942778,
            "reverse_barrier_from_released_state_J": 0.2494880717969157,
        },
        "displacement_snap_signature": {
            "local_max": {"target_delta_z_m": 0.006, "energy_J": 0.25941055904704996},
            "local_min": {"target_delta_z_m": 0.015, "energy_J": 0.01203716882332371},
            "max_reaction_drop_N_per_load_node": -16.696069280859057,
        },
        "compliant_protocol": {
            "index_base": 0,
            "support_nodes": [node - 1 for node in SUPPORT_NODES_ZF_EXAMPLE01],
            "load_nodes": [node - 1 for node in LOAD_NODES_ZF_EXAMPLE01],
            "push_targets_delta_z_m": [0.0, 0.003, 0.006, 0.009, 0.012, 0.015, 0.018],
        },
    }


def build_zf_vertex_compliant() -> dict[str, Any]:
    design0, embedding, factcheck = make_zf_example01_design()
    design = with_crease_representation(
        design0,
        representation="compliant",
        edge_ids=[f"e_zf_{index:02d}" for index in (2, 3, 5, 10)],
        preset=ZF_EXAMPLE01_PRESET,
    )
    compliant_model = compile_compliant_design(
        design,
        embedding=embedding,
        active_edge_ids=[f"e_zf_{index:02d}" for index in (2, 3, 5, 10)],
        preset=ZF_EXAMPLE01_PRESET,
    )
    payload = export_playground_payload(
        design,
        name="zf_vertex_compliant",
        description=(
            "Zhu-Filipov OrigamiSimulator Example01 Bistable4Vertex: finite-width "
            "compliant crease positive control with release retention. The canonical "
            "model block is a zero-width fallback; compliant_model carries the "
            "material-aware strip bars and rotational springs for Phase 2."
        ),
        axial_stiffness=1.0e6,
        crease_stiffness=1.0,
        facet_stiffness=1.0,
        embedding=embedding,
        hinge_rest="embedding",
        anchors=[
            {
                "anchor_id": "zf_source_support_hint",
                "label": "source support vertices nearest the compliant protocol",
                "vertex_ids": ["v_zf_02", "v_zf_05"],
            }
        ],
        push_candidate_vertex_ids=["v_zf_01"],
        provenance={
            "source": "github.com/zzhuyii/OrigamiSimulator",
            "source_file": "01_Example_Mechanical_Loading/Example01_Bistable4Vertex.m",
            "source_commit": ZF_EXAMPLE01_SOURCE_COMMIT,
            "ported_run": ZF_EXAMPLE01_RUN_DIR,
            "vertex_factcheck": factcheck,
            "positive_control": zf_example01_validation_block(),
        },
        extra_interaction_hints={
            "flat_singular_rest": False,
            "stable_states": {"count": 2, "note": "release retention positive in the compliant strip model"},
            "compliant_protocol": zf_example01_validation_block()["compliant_protocol"],
        },
    )
    return attach_compliant_crease_contract(
        payload,
        compliant_model=compliant_model,
        fallback_reason=(
            "The compliant positive-control model expands to 32 nodes, 72 bars, "
            "and 48 rotational springs; zero-width model is bundled as the simple "
            "fallback for Phase 2 worker/UI."
        ),
        validation=zf_example01_validation_block(),
    )


def make_m1_single_vertex_design(
    rest_angles_deg: Sequence[float] | None = None,
    *,
    design_id: str = "m1_single_vertex_playground_001",
    title: str = "M1 kawasaki-defect snap vertex one-ring (Waitukaitis-branch rest)",
    crease_angles_deg: Sequence[float] | None = None,
    complete_panels: bool = True,
    real_dihedral_relabels: dict[int, dict[str, Any]] | None = None,
) -> Design:
    """Typed one-ring of a degree-4 vertex (M1 print-kit geometry by default).

    ``rest_angles_deg`` are FOLD-convention fold targets (positive = V);
    defaults to the deep Waitukaitis-branch rest of the original M1 export.
    ``crease_angles_deg`` overrides the crease directions (e.g. the true
    flat-foldable Miura vertex baseline).
    """
    rest_targets = list(M1_REST_ANGLES_DEG if rest_angles_deg is None else rest_angles_deg)
    crease_angles = list(M1_CREASE_ANGLES_DEG if crease_angles_deg is None else crease_angles_deg)
    if len(rest_targets) != 4 or len(crease_angles) != 4:
        raise ValueError("degree-4 one-ring needs exactly four rest and crease angles")
    vertices = [Vertex("v_center", (0.0, 0.0), {"role": "center"})]
    for index, angle_deg in enumerate(crease_angles):
        angle = math.radians(angle_deg)
        vertices.append(
            Vertex(
                f"v_rim_{index}",
                (
                    round(M1_CREASE_LENGTH_MM * math.cos(angle), 12),
                    round(M1_CREASE_LENGTH_MM * math.sin(angle), 12),
                ),
                {"role": "rim", "crease_index": index},
            )
        )
    if complete_panels:
        for index in range(4):
            a0 = math.radians(crease_angles[index])
            a1 = math.radians(crease_angles[(index + 1) % 4])
            sector = (a1 - a0) % (2.0 * math.pi)
            mid = a0 + 0.5 * sector
            radius = M1_CREASE_LENGTH_MM * M1_PANEL_OUTER_RADIUS_FACTOR / max(math.cos(0.5 * sector), 0.35)
            vertices.append(
                Vertex(
                    f"v_outer_{index}",
                    (
                        round(radius * math.cos(mid), 12),
                        round(radius * math.sin(mid), 12),
                    ),
                    {
                        "role": "panel_outer",
                        "sector_index": index,
                        "between_creases": [index, (index + 1) % 4],
                    },
                )
            )
    edges: list[Edge] = []
    relabels = real_dihedral_relabels or {}
    for index, rest_deg in enumerate(rest_targets):
        assignment = "V" if rest_deg > 0.0 else "M"
        relabel = relabels.get(index)
        edge_meta = {}
        if relabel is not None:
            edge_meta["relabeled_from_real_dihedral"] = {
                "previous_assignment": assignment,
                "assignment": str(relabel["assignment"]),
                "theta_deg": float(relabel["theta_deg"]),
                "source": str(relabel["source"]),
                "reason": str(relabel["reason"]),
            }
            assignment = str(relabel["assignment"])
        edges.append(
            Edge(
                id=f"e_spoke_{index}",
                vertices=("v_center", f"v_rim_{index}"),
                assignment=assignment,
                target_fold_angle_deg=float(rest_deg),
                role="soft_hinge",
                is_manufacturing_crease=True,
                is_simulation_hinge=True,
                k_crease=1.0,
                k_panel=None,
                meta=edge_meta,
            )
        )
    if complete_panels:
        for index in range(4):
            for suffix, a_id, b_id in (
                ("a", f"v_rim_{index}", f"v_outer_{index}"),
                ("b", f"v_outer_{index}", f"v_rim_{(index + 1) % 4}"),
            ):
                edges.append(
                    Edge(
                        id=f"e_outer_{index}_{suffix}",
                        vertices=(a_id, b_id),
                        assignment="B",
                        target_fold_angle_deg=0.0,
                        role="boundary_or_cut",
                        is_manufacturing_crease=False,
                        is_simulation_hinge=False,
                        k_crease=None,
                        k_panel=None,
                    )
                )
        faces = [
            # Face order intentionally anchors the generic fan triangulation at
            # v_rim_i, so the virtual facet hinge is the short diagonal
            # v_rim_i--v_rim_{i+1}.  This matches the 2026-06-12 paper
            # pop-through evidence photo.
            Face(
                f"f_{index}",
                [f"v_rim_{index}", f"v_outer_{index}", f"v_rim_{(index + 1) % 4}", "v_center"],
                meta={
                    "panel_diagonal": [f"v_rim_{index}", f"v_rim_{(index + 1) % 4}"],
                    "panel_diagonal_rule": "short_diagonal_paper_popthrough_evidence",
                },
            )
            for index in range(4)
        ]
    else:
        for index in range(4):
            edges.append(
                Edge(
                    id=f"e_rim_{index}",
                    vertices=(f"v_rim_{index}", f"v_rim_{(index + 1) % 4}"),
                    assignment="B",
                    target_fold_angle_deg=0.0,
                    role="boundary_or_cut",
                    is_manufacturing_crease=False,
                    is_simulation_hinge=False,
                    k_crease=None,
                    k_panel=None,
                )
            )
        faces = [
            Face(f"f_{index}", ["v_center", f"v_rim_{index}", f"v_rim_{(index + 1) % 4}"])
            for index in range(4)
        ]
    params = {
        "crease_angles_deg": crease_angles,
        "crease_length_mm": M1_CREASE_LENGTH_MM,
        "complete_panels": bool(complete_panels),
        "panel_diagonal_rule": (
            "short_diagonal_paper_popthrough_evidence" if complete_panels else "legacy_diagonal_cut_patch"
        ),
        "rest_angles_deg": rest_targets,
        "real_dihedral_relabels": {
            f"e_spoke_{index}": dict(row)
            for index, row in sorted(relabels.items())
        },
    }
    return Design(
        design_id=design_id,
        title=title,
        units="mm",
        source={"created_by": "agent", "base_pattern": {"type": "M1SingleVertex", "params": params}},
        vertices=vertices,
        edges=edges,
        faces=faces,
        semantics={"regions": [], "defects": [], "selections": []},
        topology={"weld_pairs": []},
        materials=default_materials(),
        operators=[{"op": "M1SingleVertex", "params": params}],
    )


def build_m1_single_vertex() -> dict[str, Any]:
    design = make_m1_single_vertex_design(real_dihedral_relabels=M1_SINGLE_VERTEX_REAL_DIHEDRAL_RELABELS)
    rim = [f"v_rim_{index}" for index in range(4)]
    outer = [f"v_outer_{index}" for index in range(4)]
    return export_playground_payload(
        design,
        name="m1_single_vertex",
        description=(
            "M1 kawasaki-defect snap vertex one-ring (sectors 60/120/60/120 = "
            "developable but NOT flat-foldable, creases at 0/60/180/240 deg, "
            "70 mm): complete four-panel one-ring with short facet diagonals; "
            "deep Waitukaitis-branch rest (monostable in the branch analysis), "
            "exported as a spring-loaded flat development; kept as the "
            "historical geometry reference"
        ),
        axial_stiffness=20.0,
        crease_stiffness=1.0,
        facet_stiffness=3.0,
        anchors=[
            {"anchor_id": "rim_all", "label": "pin all four rim vertices", "vertex_ids": rim},
            {"anchor_id": "outer_all", "label": "pin all four panel outer vertices", "vertex_ids": outer},
            {
                "anchor_id": "rim_tripod",
                "label": "pin three rim vertices (one rim flap free)",
                "vertex_ids": rim[:3],
            },
        ],
        push_candidate_vertex_ids=["v_center"],
        provenance={
            "vertex_class": (
                "developable, NOT flat-foldable (Kawasaki violation: opposite "
                "sector sums 120/240) - the M1 kawasaki-defect snap vertex"
            ),
            "geometry": "scripts/make_m1_single_vertex_print_kit.py (crease dirs and 70 mm length)",
            "finite_panel_patch": {
                "complete_panels": True,
                "panel_outer_radius_factor": M1_PANEL_OUTER_RADIUS_FACTOR,
                "facet_diagonal_rule": "short diagonal, matching 2026-06-12 paper pop-through evidence",
                "evidence_photo": "attachments/2026-06-12_paper_popthrough_short_diagonal_evidence.jpg",
            },
            "rest_angles": "runs/20260611-165118_m1_domain_map summary.json inputs (Waitukaitis branch rest)",
            "relabeled_from_real_dihedral": {
                "audit": "runs/tmp_qm_preset_cp_audit_20260613-0804/audit.md",
                "edges": {
                    "e_spoke_0": {
                        **M1_SINGLE_VERTEX_REAL_DIHEDRAL_RELABELS[0],
                    }
                },
                "policy": "CP M/V follows real-coordinate signed dihedral when metadata sign is a clear bug.",
            },
            "kb_over_kc": 3.0,
        },
    )


def build_m1_compliant_candidate(
    *,
    validation: dict[str, Any] | None = None,
    performance_budget: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """M1 kawasaki-defect one-ring compiled with finite-width compliant creases.

    This builder is intentionally not part of EXAMPLES until the push-release
    validation is positive; Phase 1 scripts can still call it to write
    playground_m1_compliant.json once the gate passes.
    """
    design = with_crease_representation(
        make_m1_single_vertex_design(
            design_id="m1_compliant_candidate_001",
            title="M1 kawasaki-defect snap vertex with compliant crease strips",
        ),
        representation="compliant",
        preset=ZF_EXAMPLE01_PRESET,
    )
    wells, _branches = m1_branch_well_context(np.deg2rad(M1_BISTABLE_REST_RHO_DEG))
    if not wells:
        raise RuntimeError("M1 branch well context did not provide a folded embedding")
    embedding = m1_complete_panel_embedding_from_rho(design, wells[0].rho)
    compliant_model = compile_compliant_design(design, embedding=embedding, preset=ZF_EXAMPLE01_PRESET)
    rim = [f"v_rim_{index}" for index in range(4)]
    outer = [f"v_outer_{index}" for index in range(4)]
    payload = export_playground_payload(
        design,
        name="m1_compliant",
        description=(
            "M1 kawasaki-defect one-ring with finite-width Zhu-Filipov compliant "
            "crease strips. The canonical model block remains the zero-width "
            "fallback; compliant_model is additive for Phase 2 worker/UI support."
        ),
        axial_stiffness=20.0,
        crease_stiffness=1.0,
        facet_stiffness=3.0,
        anchors=[
            {"anchor_id": "rim_all", "label": "pin all four rim vertices", "vertex_ids": rim},
            {"anchor_id": "outer_all", "label": "pin all four panel outer vertices", "vertex_ids": outer},
            {
                "anchor_id": "rim_tripod",
                "label": "pin three rim vertices (one rim flap free)",
                "vertex_ids": rim[:3],
            },
        ],
        push_candidate_vertex_ids=["v_center"],
        provenance={
            "vertex_class": (
                "developable, NOT flat-foldable kawasaki-defect M1 snap candidate; "
                "finite-width compliant strips test whether the defect snap survives "
                "under Zhu-Filipov elastic crease physics"
            ),
            "compliant_crease": {
                "preset": ZF_EXAMPLE01_PRESET.to_json(),
                "embedding": "branch-well A affine complete-panel lift from M1_BISTABLE_REST_RHO_DEG",
                "active_edges": compliant_model.active_edge_ids(),
            },
        },
    )
    return attach_compliant_crease_contract(
        payload,
        compliant_model=compliant_model,
        fallback_reason=(
            "compliant strips expand this one-ring from 9 typed nodes to 32 solver "
            "nodes and require a material-aware spring solver; the zero-width model "
            "remains the realtime/simple fallback."
        ),
        validation=validation,
        performance_budget=performance_budget,
    )


# True flat-foldable Miura vertex baseline: a literal one-ring cutout from the
# canonical 3x3 Miura sheet.  v_r2_c1 keeps the previous preset's sector order
# [60,120,120,60] while deriving M/V labels directly from the sheet generator.
MIURA_VERTEX_SOURCE_ROWS = 3
MIURA_VERTEX_SOURCE_COLS = 3
MIURA_VERTEX_TARGET_ID = "v_r2_c1"


def _cyclic_edge_keys(vertices: Sequence[str]) -> set[tuple[str, str]]:
    return {
        tuple(sorted((str(a), str(b))))
        for a, b in zip(vertices, [*vertices[1:], vertices[0]])
    }


def make_miura_vertex_sheet_cutout_design(
    *,
    target_vertex_id: str = MIURA_VERTEX_TARGET_ID,
    rows: int = MIURA_VERTEX_SOURCE_ROWS,
    cols: int = MIURA_VERTEX_SOURCE_COLS,
) -> Design:
    """One-ring around an internal vertex, cut directly from a canonical sheet."""
    source = make_miura_sheet(rows=rows, cols=cols, design_id="miura_vertex_source_sheet_3x3")
    adjacent_faces = [face for face in source.faces if target_vertex_id in face.vertices]
    if len(adjacent_faces) != 4:
        raise ValueError(f"{target_vertex_id} should have exactly 4 adjacent Miura faces, got {len(adjacent_faces)}")

    selected_vertex_ids = {
        vertex_id
        for face in adjacent_faces
        for vertex_id in face.vertices
    }
    selected_vertices = [
        Vertex(
            vertex.id,
            vertex.coord,
            {
                **vertex.meta,
                "source_sheet_vertex_id": vertex.id,
                "cutout_role": "center" if vertex.id == target_vertex_id else "one_ring",
            },
        )
        for vertex in source.vertices
        if vertex.id in selected_vertex_ids
    ]
    face_edge_keys = set().union(*(_cyclic_edge_keys(face.vertices) for face in adjacent_faces))
    selected_edges: list[Edge] = []
    source_crease_rows: list[dict[str, Any]] = []
    for edge in source.edges:
        if edge.key() not in face_edge_keys:
            continue
        central_crease = target_vertex_id in edge.vertices and edge.assignment in {"M", "V"}
        assignment = edge.assignment if central_crease else "B"
        selected_edges.append(
            Edge(
                id=edge.id,
                vertices=edge.vertices,
                assignment=assignment,
                target_fold_angle_deg=edge.target_fold_angle_deg if central_crease else 0.0,
                role="soft_hinge" if central_crease else "boundary_or_cut",
                is_manufacturing_crease=central_crease,
                is_simulation_hinge=central_crease,
                k_crease=edge.k_crease if central_crease else None,
                k_panel=edge.k_panel,
                meta={
                    **edge.meta,
                    "source_sheet_edge_id": edge.id,
                    "source_sheet_assignment": edge.assignment,
                    "cutout_role": "central_crease" if central_crease else "cut_boundary",
                    "assignment_matches_source_sheet": bool(central_crease and assignment == edge.assignment),
                },
            )
        )
        if central_crease:
            family = edge.meta.get("miura_edge_family")
            source_crease_rows.append(
                {
                    "source_edge_id": edge.id,
                    "vertices": list(edge.vertices),
                    "family": family,
                    "assignment": edge.assignment,
                    "target_fold_angle_deg": edge.target_fold_angle_deg,
                }
            )

    selected_faces = [
        Face(
            face.id,
            list(face.vertices),
            face.role,
            {
                **face.meta,
                "source_sheet_face_id": face.id,
                "cutout_role": "adjacent_quad_face",
            },
        )
        for face in adjacent_faces
    ]
    params = {
        "source_rows": rows,
        "source_cols": cols,
        "target_vertex_id": target_vertex_id,
        "selected_face_ids": [face.id for face in adjacent_faces],
        "central_creases": source_crease_rows,
        "perimeter_edges_are_cut_boundaries": True,
    }
    return Design(
        design_id="miura_vertex_playground_001",
        title="true Miura degree-4 vertex one-ring cut from canonical 3x3 sheet",
        units=source.units,
        source={
            "created_by": "agent",
            "base_pattern": {"type": "MiuraSheetOneRingCutout", "params": params},
        },
        vertices=selected_vertices,
        edges=selected_edges,
        faces=selected_faces,
        semantics={
            "regions": [],
            "defects": [],
            "selections": [],
            "source_sheet_cutout": params,
        },
        topology={"weld_pairs": []},
        materials=default_materials(),
        operators=[
            {
                "op": "MiuraSheetOneRingCutout",
                "params": params,
                "source_operator": "origami_design.operators.make_miura_sheet",
            }
        ],
    )


def build_miura_vertex() -> dict[str, Any]:
    """True flat-foldable Miura degree-4 vertex: the monostable contrast
    baseline to the kawasaki-defect snap vertex.

    Probe 2026-06-12: this vertex has NO usable bistable cell (best barriers
    0.045-0.157 = ~1/40 of the kawasaki-defect cell's 3.29; miura-normal
    habit degenerate at snap 0) - flat-foldability and robust snap are
    mutually exclusive on a degree-4 vertex, which is exactly why the snap
    element pays with its local flat-foldability.
    """
    design = make_miura_vertex_sheet_cutout_design()
    center = MIURA_VERTEX_TARGET_ID
    ring = [vertex.id for vertex in design.vertices if vertex.id != center]
    crease_neighbors = sorted(
        edge.vertices[0] if edge.vertices[1] == center else edge.vertices[1]
        for edge in design.edges
        if edge.is_manufacturing_crease and center in edge.vertices
    )
    return export_playground_payload(
        design,
        name="miura_vertex",
        description=(
            "true Miura degree-4 vertex one-ring cut directly from the canonical "
            "3x3 Miura sheet (target v_r2_c1 + its four adjacent quad faces; "
            "sectors 60/120/120/60, Kawasaki 180/180, Maekawa 3-1).  M/V labels "
            "are the source sheet's Origami Simulator canonical assignments."
        ),
        axial_stiffness=20.0,
        crease_stiffness=1.0,
        facet_stiffness=3.0,
        anchors=[
            {"anchor_id": "ring_all", "label": "pin all eight one-ring vertices", "vertex_ids": ring},
            {"anchor_id": "crease_neighbors", "label": "pin the four crease-neighbour vertices", "vertex_ids": crease_neighbors},
            {
                "anchor_id": "crease_tripod",
                "label": "pin three crease-neighbour vertices",
                "vertex_ids": crease_neighbors[:3],
            },
        ],
        push_candidate_vertex_ids=[center],
        provenance={
            "vertex_class": "developable AND flat-foldable (Kawasaki 180/180, Maekawa 3-1)",
            "source_sheet_cutout": design.semantics["source_sheet_cutout"],
            "finite_panel_patch": {
                "complete_panels": True,
                "construction": "canonical 3x3 sheet target vertex plus four adjacent quad faces",
                "facet_diagonal_rule": "short diagonal, matching 2026-06-12 paper pop-through evidence",
                "evidence_photo": "attachments/2026-06-12_paper_popthrough_short_diagonal_evidence.jpg",
            },
            "rest_angles": (
                "source sheet canonical fold targets: M=-180 deg, V=+180 deg; "
                "browser vertex FK derives non-singular intermediate dihedral rests from a helper sheet"
            ),
            "bistability_probe": (
                "2026-06-12: no usable bistable cell on this vertex "
                "(positive-control habit depth 0.25 -> 1 well; depths 0.5-1.0 -> "
                "barriers 0.045-0.157 = ~1/40 of the kawasaki-defect cell's 3.29; "
                "miura-normal habit degenerate, snap barrier 0)"
            ),
            "role": "monostable contrast baseline for the kawasaki-defect snap vertex",
        },
    )


def build_m1_bistable() -> dict[str, Any]:
    """M1 one-ring with the verified bistable rest habit (domain-map cell
    ix=0/iy=1), loaded at the full-DOF relaxed branch well A.

    The rest habit is off-branch (not realizable as a 3D configuration), so
    its values are transported per spoke into the compiled signed-dihedral
    convention by measuring each hinge's sign on the on-branch well A
    configuration (the hinge sign depends on face adjacency order; spoke 0 is
    wrap-around flipped relative to spokes 1-3).  The squared-residual crease
    energy is invariant under this per-spoke transport, so the branch-well
    energies carry over exactly.
    """
    rest_rho = np.deg2rad(M1_BISTABLE_REST_RHO_DEG)
    target_rho = rest_rho / M1_BISTABLE_DEFAULT_PROGRESS
    # FOLD targets (positive = V) are the negation of the Waitukaitis rho
    # convention (positive = M); the typed M/V labels stay physically truthful.
    fold_targets = [-float(value) / M1_BISTABLE_DEFAULT_PROGRESS for value in M1_BISTABLE_REST_RHO_DEG]
    design = make_m1_single_vertex_design(
        fold_targets,
        design_id="m1_bistable_playground_001",
        title="M1 one-ring, bistable rest habit (positive-control template x 0.25)",
        complete_panels=False,
    )
    wells, branches = m1_branch_well_context(rest_rho)
    if len(wells) != 2:
        raise RuntimeError(f"expected exactly 2 non-flat branch wells, got {len(wells)}")
    well_a, well_b = wells
    seed_a = m1_one_ring_positions_from_rho(well_a.rho)
    snap_pins = m1_snap_pin_path(wells, branches)

    def habit_rest_and_well_a_load(model: BarHingeModel) -> BarHingeModel:
        if len(model.hinges) != 4:
            raise RuntimeError("M1 one-ring should compile to exactly 4 crease hinges")
        default_hinges = []
        target_hinges = []
        for hinge, rho_value, rest_value, target_value in zip(model.hinges, well_a.rho, rest_rho, target_rho, strict=True):
            theta = signed_dihedral(seed_a, hinge.face_a, hinge.face_b, hinge.edge)
            sign = 1.0 if theta * float(rho_value) >= 0.0 else -1.0
            default_hinges.append(dataclass_replace(hinge, rest_angle=float(sign * rest_value)))
            target_hinges.append(dataclass_replace(hinge, rest_angle=float(sign * target_value)))
        staged = BarHingeModel(
            positions0=model.positions0.copy(),
            original_positions=model.original_positions.copy(),
            original_to_canonical=model.original_to_canonical.copy(),
            bars=model.bars,
            hinges=default_hinges,
            triangles=model.triangles,
            weld_pairs=model.weld_pairs,
            preweld_gaps=model.preweld_gaps,
            metadata={**model.metadata, "hinge_rest_source": "branch_well_habit_default_progress"},
        )
        relaxed = staged.solve(
            initial_positions=seed_a, fixed_nodes=[0, 1, 2], maxiter=4000, tolerance=1.0e-12
        )
        if not relaxed.success:
            raise RuntimeError("full-DOF relaxation of branch well A did not converge")
        return BarHingeModel(
            positions0=relaxed.positions.copy(),
            original_positions=relaxed.positions.copy(),
            original_to_canonical=staged.original_to_canonical,
            bars=staged.bars,
            hinges=target_hinges,
            triangles=staged.triangles,
            weld_pairs=staged.weld_pairs,
            preweld_gaps=staged.preweld_gaps,
            metadata={**staged.metadata, "default_progress": M1_BISTABLE_DEFAULT_PROGRESS},
        )

    rim = [f"v_rim_{index}" for index in range(4)]
    return export_playground_payload(
        design,
        name="m1_bistable",
        description=(
            "M1 kawasaki-defect snap vertex one-ring (developable, NOT "
            "flat-foldable - the Kawasaki violation is what makes robust snap "
            "possible) with the verified bistable rest habit (positive-control "
            "full target with default_progress 0.25): tristable in full DOF (near-flat global "
            "well + branch wells A/B with a snap barrier); loads at the relaxed "
            "branch well A so dragging v_rim_2 along the reference path snaps A <-> B"
        ),
        axial_stiffness=M1_BISTABLE_AXIAL_STIFFNESS,
        crease_stiffness=1.0,
        facet_stiffness=3.0,
        post_compile=habit_rest_and_well_a_load,
        hinge_rest_label="branch_well_habit",
        default_progress=M1_BISTABLE_DEFAULT_PROGRESS,
        anchors=[
            {
                "anchor_id": "spine",
                "label": "pin center + rim 0 + rim 1 (shared by all stable states; snap default)",
                "vertex_ids": ["v_center", "v_rim_0", "v_rim_1"],
            },
            {"anchor_id": "rim_all", "label": "pin all four rim vertices", "vertex_ids": rim},
        ],
        push_candidate_vertex_ids=["v_rim_2", "v_rim_3"],
        extra_interaction_hints={
            "stable_states": {
                "count": 3,
                "note": (
                    "tristable in full DOF: a near-flat GLOBAL well (the habit is "
                    "shallow) plus the two elevated branch wells A (= positions0) "
                    "and B; the browser snap is A <-> B along the branch path"
                ),
            },
            "reference_snap_path": {
                "fold_progress": M1_BISTABLE_DEFAULT_PROGRESS,
                "vertex_id": "v_rim_2",
                "node": 3,
                "pins": snap_pins,
                "note": (
                    "hard-pin v_rim_2 at these positions in order (warm-started "
                    "relaxation between steps, anchors=spine) and release: the "
                    "structure snaps from well A into well B.  A straight-line "
                    "drag between the well positions does NOT snap - the free rim "
                    "cannot follow the coordinated branch motion and the release "
                    "falls into the near-flat global well."
                ),
            },
        },
        provenance={
            "geometry": "scripts/make_m1_single_vertex_print_kit.py (crease dirs and 70 mm length)",
            "vertex_class": (
                "developable, NOT flat-foldable (Kawasaki violation: opposite "
                "sector sums 120/240).  By design: the flat-foldable Miura vertex "
                "has no usable bistable cell (see playground_miura_vertex), so "
                "robust snap requires the Kawasaki defect"
            ),
            "bistability": {
                "source_run": "runs/20260611-165118_m1_domain_map (domain map cell ix=0, iy=1)",
                "rest_template": "positive-control full target; browser default_progress 0.25 reproduces the domain-map cell",
                "default_progress": M1_BISTABLE_DEFAULT_PROGRESS,
                "reference_snap_path_progress": M1_BISTABLE_DEFAULT_PROGRESS,
                "rest_rho_deg": [float(value) / M1_BISTABLE_DEFAULT_PROGRESS for value in M1_BISTABLE_REST_RHO_DEG],
                "default_progress_rho_deg": list(M1_BISTABLE_REST_RHO_DEG),
                "branch_wells_rho_deg": {
                    "A": [float(np.degrees(v)) for v in well_a.rho],
                    "B": [float(np.degrees(v)) for v in well_b.rho],
                },
                "branch_well_energies_kc1": {
                    "A": float(well_a.energy),
                    "B": float(well_b.energy),
                },
                "branch_barriers_kc1": {
                    "snap_A_to_B": 3.2905280954120224,
                    "reverse_B_to_A": 3.27302901652481,
                },
                "well_window_note": (
                    "domain-map cells classify wells with find_wells(window=1) while "
                    "the single-run pipeline uses window=3; this cell keeps 2 wells "
                    "under both windows (the asym=0.25 cell does not, which is why "
                    "that run's representative re-run lost a well)"
                ),
            },
            "load_state": (
                "full-DOF relaxed branch well A (fixed v_center+v_rim_0+v_rim_1, all "
                "shared by every stable state): the browser starts inside a well "
                "instead of on the flat singular saddle"
            ),
            "axial_note": (
                "axial 800 keeps the one-ring near-isometric; at axial 20 bar "
                "stretching bypasses the rigid-branch frustration and the wells merge"
            ),
        },
    )


def _square_twist_face_quad_for_export(facet: dict[str, Any]) -> list[int]:
    quad = [int(v) for v in facet["quad"]]
    diag = {int(v) for v in facet["diag"]}
    if diag == {quad[0], quad[2]}:
        return quad
    if diag == {quad[1], quad[3]}:
        return [quad[1], quad[2], quad[3], quad[0]]
    raise ValueError(f"facet diagonal {facet['diag']!r} is not a quad diagonal")


def make_square_twist_design() -> tuple[Design, dict[str, Sequence[float]], dict[tuple[int, int], float]]:
    """Silverberg 2015 square twist design, aligned to the reduced LoopCell.

    The typed faces are ordered so BarHingeModel's fan triangulation chooses
    the same virtual facet diagonals as ``AngleC4Builder``.
    """
    from scripts.make_square_twist_print_kit import oriented_midfold_rho_deg
    from scripts.run_silverberg_reduced_angle import AngleC4Builder, LoopCell

    cell = LoopCell(SQUARE_TWIST_PHI_DEG, L=SQUARE_TWIST_CENTRAL_SQUARE_MM)
    builder = AngleC4Builder(cell)
    rest_dx = builder.folded_dx + SQUARE_TWIST_REST_OPENING_FRACTION * (
        builder.flat_dx - builder.folded_dx
    )
    rest_state = builder.best_at_opening(
        float(rest_dx),
        kc=1.0,
        kb=SQUARE_TWIST_KB_OVER_KC,
        alpha_samples=17,
        refine_count=0,
        reference_X=builder.folded_regularized,
    ).X
    rho_deg = oriented_midfold_rho_deg(
        phi_deg=SQUARE_TWIST_PHI_DEG,
        central_square_mm=SQUARE_TWIST_CENTRAL_SQUARE_MM,
    )
    crease_keys = {tuple(edge): index for index, edge in enumerate(cell.topo.creases)}
    vertices = [
        Vertex(
            f"v_{index:02d}",
            (float(cell.P[index, 0]), float(cell.P[index, 1])),
            {"role": "square_twist_node", "loopcell_index": index},
        )
        for index in range(len(cell.P))
    ]
    edge_keys: set[tuple[int, int]] = set()
    for facet in cell.topo.facets:
        quad = _square_twist_face_quad_for_export(facet)
        for a, b in zip(quad, quad[1:] + quad[:1], strict=True):
            edge_keys.add(tuple(sorted((int(a), int(b)))))
    edges: list[Edge] = []
    for edge_index, key in enumerate(sorted(edge_keys)):
        crease_index = crease_keys.get(key)
        if crease_index is None:
            assignment = "B"
            target_fold_angle_deg = 0.0
            role = "boundary_or_cut"
            is_crease = False
        else:
            rho = float(rho_deg[crease_index])
            assignment = "M" if rho > 0.0 else "V"
            target_fold_angle_deg = -abs(rho) if assignment == "M" else abs(rho)
            role = "soft_hinge"
            is_crease = True
        edges.append(
            Edge(
                id=f"e_{edge_index:02d}",
                vertices=(f"v_{key[0]:02d}", f"v_{key[1]:02d}"),
                assignment=assignment,
                target_fold_angle_deg=float(target_fold_angle_deg),
                role=role,
                is_manufacturing_crease=is_crease,
                is_simulation_hinge=is_crease,
                k_crease=1.0 if is_crease else None,
                k_panel=None,
            )
        )
    faces = [
        Face(
            f"f_{facet['name']}",
            [f"v_{index:02d}" for index in _square_twist_face_quad_for_export(facet)],
            meta={"kind": facet["kind"], "loopcell_quad": [int(v) for v in facet["quad"]]},
        )
        for facet in cell.topo.facets
    ]
    embedding = {
        f"v_{index:02d}": [float(v) for v in rest_state[index]]
        for index in range(len(rest_state))
    }
    diag_lam = {tuple(edge): float(lam) for edge, lam in zip(cell.topo.diags, cell.lam, strict=True)}
    return (
        Design(
            design_id="silverberg_square_twist_playground_001",
            title="Silverberg 2015 square twist loop cell",
            units="mm",
            source={
                "created_by": "agent",
                "base_pattern": {
                    "type": "SilverbergSquareTwist",
                    "params": {
                        "phi_deg": SQUARE_TWIST_PHI_DEG,
                        "central_square_mm": SQUARE_TWIST_CENTRAL_SQUARE_MM,
                    },
                },
            },
            vertices=vertices,
            edges=edges,
            faces=faces,
            semantics={"regions": [], "defects": [], "selections": []},
            topology={"weld_pairs": []},
            materials=default_materials(),
            operators=[
                {
                    "op": "SilverbergSquareTwistLoopCell",
                    "params": {
                        "phi_deg": SQUARE_TWIST_PHI_DEG,
                        "central_square_mm": SQUARE_TWIST_CENTRAL_SQUARE_MM,
                    },
                }
            ],
        ),
        embedding,
        diag_lam,
    )


def build_square_twist() -> dict[str, Any]:
    design, folded_embedding, diag_lam = make_square_twist_design()

    def scale_facet_hinges(model: BarHingeModel) -> BarHingeModel:
        hinges = []
        for hinge in model.hinges:
            if hinge.kind != "facet_bend":
                hinges.append(hinge)
                continue
            key = tuple(sorted(hinge.edge))
            lam = diag_lam.get(key, 1.0)
            length = float(np.linalg.norm(model.positions0[key[1]] - model.positions0[key[0]]))
            hinges.append(
                dataclass_replace(
                    hinge,
                    stiffness=float(SQUARE_TWIST_KB_OVER_KC * lam * length),
                )
            )
        return BarHingeModel(
            positions0=model.positions0.copy(),
            original_positions=model.original_positions.copy(),
            original_to_canonical=model.original_to_canonical.copy(),
            bars=model.bars,
            hinges=hinges,
            triangles=model.triangles,
            weld_pairs=model.weld_pairs,
            preweld_gaps=model.preweld_gaps,
            metadata={
                **model.metadata,
                "square_twist_kb_over_kc": SQUARE_TWIST_KB_OVER_KC,
                "facet_lambda_scaled": True,
            },
        )

    center_square = [f"v_{index:02d}" for index in range(4)]
    outer = [f"v_{index:02d}" for index in range(12, 16)]
    return export_playground_payload(
        design,
        name="square_twist",
        description=(
            "Silverberg 2015 square twist loop cell (phi=45 deg, central square "
            "50 mm): near-folded nondegenerate stress-free preset with "
            "reduced-angle kb/kc=1000 positive-control provenance.  Full-node "
            "bar-hinge validation retained an embeddable open-like basin from "
            "the flat seed, but a driven snap/hysteresis path is not yet "
            "validated, so this is exported as a fold-diagram and reduced-model "
            "teaching preset rather than a proven browser snap."
        ),
        axial_stiffness=SQUARE_TWIST_AXIAL_STIFFNESS,
        crease_stiffness=1.0,
        facet_stiffness=SQUARE_TWIST_KB_OVER_KC,
        embedding=folded_embedding,
        hinge_rest="embedding",
        post_compile=scale_facet_hinges,
        hinge_rest_label="folded_embedding_with_lambda_scaled_facets",
        default_progress=1.0,
        anchors=[
            {
                "anchor_id": "center_square",
                "label": "pin the square-twist center square",
                "vertex_ids": center_square,
            }
        ],
        push_candidate_vertex_ids=outer,
        extra_interaction_hints={
            "flat_singular_rest": False,
            "reference_reduced_model": {
                "kb_over_kc": SQUARE_TWIST_KB_OVER_KC,
                "reaction_coordinate": "opening distance between v_12 and v_14",
                "source": "scripts/run_silverberg_reduced_angle.py",
            },
        },
        provenance={
            "source": "scripts/run_silverberg_reduced_angle.py + scripts/make_square_twist_print_kit.py",
            "literature": "Silverberg 2015 square twist hidden-DOF bistability",
            "geometry": {
                "phi_deg": SQUARE_TWIST_PHI_DEG,
                "central_square_mm": SQUARE_TWIST_CENTRAL_SQUARE_MM,
                "nodes": 16,
                "facets": 9,
                "real_creases": 12,
                "rest_opening_fraction_from_folded_to_flat": SQUARE_TWIST_REST_OPENING_FRACTION,
            },
            "reduced_positive_control": {
                "kb_over_kc": SQUARE_TWIST_KB_OVER_KC,
                "note": (
                    "Reduced angle/C4 model has a physical folded/open bistable "
                    "pair at kb/kc about 1000; lower kb values are monostable or "
                    "spurious per ROADMAP."
                ),
            },
            "full_node_probe": {
                "run": "runs/tmp_blemb_square_twist_20260612-0458/json_facing_summary.json",
                "verdict": "open_basin_present_snap_path_not_validated",
                "note": (
                    "With center-square anchors, the JSON model relaxes the "
                    "flat/open seed to an embeddable open-like local basin, "
                    "but no warm-start push path or hysteresis loop has been "
                    "validated yet."
                ),
            },
        },
    )


def kresling_positions(
    *,
    n: int = KRESLING_N,
    radius: float = KRESLING_RADIUS_MM,
    height: float = KRESLING_H0_MM,
    twist_deg: float = KRESLING_PHI0_DEG,
) -> np.ndarray:
    points = []
    twist = math.radians(twist_deg)
    for index in range(n):
        angle = 2.0 * math.pi * index / n
        points.append([radius * math.cos(angle), radius * math.sin(angle), 0.0])
    for index in range(n):
        angle = 2.0 * math.pi * index / n + twist
        points.append([radius * math.cos(angle), radius * math.sin(angle), height])
    return np.asarray(points, dtype=float)


def kresling_triangles(n: int = KRESLING_N) -> list[tuple[int, int, int]]:
    triangles = []
    for index in range(n):
        nxt = (index + 1) % n
        triangles.append((index, nxt, n + index))
        triangles.append((n + index, nxt, n + nxt))
    return triangles


def _kresling_development_coords() -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    """Isometric strip coordinates for the Kresling triangular lattice."""
    segment = 2.0 * KRESLING_RADIUS_MM * math.sin(math.pi / KRESLING_N)
    phi = math.radians(KRESLING_PHI0_DEG)
    alpha = 2.0 * math.pi / KRESLING_N
    side_a = math.sqrt(KRESLING_H0_MM**2 + 2.0 * KRESLING_RADIUS_MM**2 * (1.0 - math.cos(phi)))
    side_b = math.sqrt(
        KRESLING_H0_MM**2 + 2.0 * KRESLING_RADIUS_MM**2 * (1.0 - math.cos(alpha - phi))
    )
    top_dx = (side_a**2 - side_b**2 + segment**2) / (2.0 * segment)
    top_y2 = max(side_a**2 - top_dx**2, 0.0)
    top_y = math.sqrt(top_y2)
    bottom = [(index * segment, 0.0) for index in range(KRESLING_N + 1)]
    top = [(index * segment + top_dx, top_y) for index in range(KRESLING_N + 1)]
    return bottom, top


def _kresling_canonical_key(vertex_id: str) -> int:
    prefix, index_text = vertex_id.rsplit("_", 1)
    index = int(index_text) % KRESLING_N
    if prefix == "v_b":
        return index
    if prefix == "v_t":
        return KRESLING_N + index
    raise ValueError(f"unexpected Kresling vertex id {vertex_id!r}")


def _kresling_rest_angle_by_canonical_edge() -> dict[tuple[int, int], float]:
    rest = kresling_positions()
    triangles = kresling_triangles()
    edge_faces: dict[tuple[int, int], list[int]] = {}
    for face_index, triangle in enumerate(triangles):
        for a, b in zip(triangle, triangle[1:] + triangle[:1], strict=True):
            key = tuple(sorted((int(a), int(b))))
            edge_faces.setdefault(key, []).append(face_index)
    out = {}
    for edge, face_indices in edge_faces.items():
        if len(face_indices) != 2:
            continue
        out[edge] = signed_dihedral(rest, triangles[face_indices[0]], triangles[face_indices[1]], edge)
    return out


def make_kresling_design() -> tuple[Design, dict[str, Sequence[float]]]:
    """Seam-welded triangular Kresling strip using the validated FF geometry."""
    bottom_dev, top_dev = _kresling_development_coords()
    rest = kresling_positions()
    vertices: list[Vertex] = [
        Vertex(f"v_b_{index}", bottom_dev[index], {"role": "bottom_ring", "ring_index": index % KRESLING_N})
        for index in range(KRESLING_N + 1)
    ] + [
        Vertex(f"v_t_{index}", top_dev[index], {"role": "top_ring", "ring_index": index % KRESLING_N})
        for index in range(KRESLING_N + 1)
    ]

    rest_angles = _kresling_rest_angle_by_canonical_edge()
    edges: list[Edge] = []

    def add_edge(edge_id: str, a: str, b: str, *, boundary: bool) -> None:
        if boundary:
            assignment = "B"
            target = 0.0
            role = "boundary_or_cut"
            is_crease = False
        else:
            key = tuple(sorted((_kresling_canonical_key(a), _kresling_canonical_key(b))))
            angle = float(rest_angles[key])
            assignment = "M" if angle < 0.0 else "V"
            target = math.degrees(angle)
            role = "soft_hinge"
            is_crease = True
        edges.append(
            Edge(
                id=edge_id,
                vertices=(a, b),
                assignment=assignment,
                target_fold_angle_deg=float(target),
                role=role,
                is_manufacturing_crease=is_crease,
                is_simulation_hinge=is_crease,
                k_crease=1.0 if is_crease else None,
                k_panel=None,
            )
        )

    for index in range(KRESLING_N):
        add_edge(f"e_bottom_{index}", f"v_b_{index}", f"v_b_{index + 1}", boundary=True)
        add_edge(f"e_top_{index}", f"v_t_{index}", f"v_t_{index + 1}", boundary=True)
        add_edge(f"e_diag_{index}", f"v_b_{index + 1}", f"v_t_{index}", boundary=False)
    for index in range(KRESLING_N + 1):
        add_edge(
            f"e_column_{index}",
            f"v_b_{index}",
            f"v_t_{index}",
            boundary=index in {0, KRESLING_N},
        )

    faces: list[Face] = []
    for index in range(KRESLING_N):
        faces.append(Face(f"f_{index}_a", [f"v_b_{index}", f"v_b_{index + 1}", f"v_t_{index}"]))
        faces.append(Face(f"f_{index}_b", [f"v_t_{index}", f"v_b_{index + 1}", f"v_t_{index + 1}"]))

    design = Design(
        design_id="kresling_playground_001",
        title="Validated bistable Kresling cylinder, n=6",
        units="mm",
        source={
            "created_by": "agent",
            "base_pattern": {
                "type": "KreslingCylinder",
                "params": {
                    "n": KRESLING_N,
                    "radius_mm": KRESLING_RADIUS_MM,
                    "phi0_deg": KRESLING_PHI0_DEG,
                    "h0_mm": KRESLING_H0_MM,
                },
            },
        },
        vertices=vertices,
        edges=edges,
        faces=faces,
        semantics={"regions": [], "defects": [], "selections": []},
        topology={"weld_pairs": []},
        materials=default_materials(),
        operators=[
            {
                "op": "KreslingCylinderStrip",
                "params": {
                    "n": KRESLING_N,
                    "radius_mm": KRESLING_RADIUS_MM,
                    "phi0_deg": KRESLING_PHI0_DEG,
                    "h0_mm": KRESLING_H0_MM,
                    "phi1_deg": KRESLING_PHI1_DEG,
                    "h1_mm": KRESLING_H1_MM,
                },
            }
        ],
    )
    seamed = add_seam(
        design,
        chain_a=["v_b_0", "v_t_0"],
        chain_b=[f"v_b_{KRESLING_N}", f"v_t_{KRESLING_N}"],
        seam_id="kresling_seam_001",
        join_label="K1",
        joined_assignment="V",
        joined_fold_angle_deg=0.0,
    )
    for edge in seamed.edges:
        if edge.role != "seam_joint":
            continue
        key = tuple(sorted((_kresling_canonical_key(edge.vertices[0]), _kresling_canonical_key(edge.vertices[1]))))
        angle = float(rest_angles[key])
        edge.assignment = "M" if angle < 0.0 else "V"
        edge.target_fold_angle_deg = math.degrees(angle)

    embedding: dict[str, Sequence[float]] = {}
    for index in range(KRESLING_N + 1):
        embedding[f"v_b_{index}"] = [float(v) for v in rest[index % KRESLING_N]]
        embedding[f"v_t_{index}"] = [float(v) for v in rest[KRESLING_N + (index % KRESLING_N)]]
    return seamed, embedding


def build_kresling() -> dict[str, Any]:
    design, embedding = make_kresling_design()
    bottom = [f"v_b_{index}" for index in range(KRESLING_N)]
    top = [f"v_t_{index}" for index in range(KRESLING_N)]
    forward_heights = [
        float(v)
        for v in np.linspace(KRESLING_H0_MM, KRESLING_VALIDATED_LOW_HEIGHT_MM, KRESLING_REFERENCE_STEPS)
    ]
    reverse_heights = list(reversed(forward_heights))
    return export_playground_payload(
        design,
        name="kresling",
        description=(
            "Validated bistable Kresling cylinder (n=6, R=20 mm, deployed "
            "phi0=80 deg / h=35 mm, folded phi1=160 deg / h=18.28 mm): "
            "stress-free deployed rest with bottom-ring anchor and top-ring "
            "height drive.  Pure-truss and full bar-hinge positive controls "
            "both passed in runs/tmp_ff_kresling_20260612-1507."
        ),
        axial_stiffness=KRESLING_AXIAL_STIFFNESS,
        crease_stiffness=KRESLING_CREASE_STIFFNESS,
        facet_stiffness=KRESLING_FACET_STIFFNESS,
        embedding=embedding,
        hinge_rest="embedding",
        max_preweld_gap=1.0e-9,
        anchors=[
            {"anchor_id": "bottom_ring", "label": "pin the bottom hexagon", "vertex_ids": bottom},
        ],
        push_candidate_vertex_ids=top,
        extra_interaction_hints={
            "flat_singular_rest": False,
            "stable_states": {
                "count": 2,
                "deployed": {"phi_deg": KRESLING_PHI0_DEG, "height_mm": KRESLING_H0_MM},
                "folded": {
                    "phi_deg": KRESLING_PHI1_DEG,
                    "height_mm": KRESLING_VALIDATED_LOW_HEIGHT_MM,
                },
            },
            "reference_push_path": {
                "anchors": "bottom_ring",
                "push_nodes": "top_ring",
                "reaction_coordinate": "mean top-ring z height (mm)",
                "target_heights_forward": forward_heights,
                "target_heights_reverse": reverse_heights,
                "forward_switch_height": 28.31602697145528,
                "reverse_switch_height": 29.15152360002337,
                "hysteresis_width": 0.8354966285680909,
                "note": (
                    "Warm-start a displacement solve at each target height, then "
                    "release the top z pins while keeping bottom_ring fixed. "
                    "Validated forward high->low and reverse low->high switching."
                ),
            },
            "validation_gates": {
                "verdict": "BISTABLE_CONFIRMED",
                "pure_truss_verdict": "SOLVER_VINDICATED_BISTABLE",
                "released_all_embeddable": True,
                "released_max_bar_strain": 2.616472781531154e-05,
                "released_strain_limit": 1.0e-2,
                "barrier_energy": 191789.5004815685,
                "barrier_target_height": 28.31602697145528,
            },
        },
        provenance={
            "source_run": "runs/tmp_ff_kresling_20260612-1507",
            "positive_control": "runs/tmp_ff_kresling_20260612-1507/positive_control.json",
            "full_verification": "runs/tmp_ff_kresling_20260612-1507/full_verification.json",
            "geometry": {
                "n": KRESLING_N,
                "radius_mm": KRESLING_RADIUS_MM,
                "alpha_deg": KRESLING_ALPHA_DEG,
                "phi0_deg": KRESLING_PHI0_DEG,
                "h0_mm": KRESLING_H0_MM,
                "phi1_deg": KRESLING_PHI1_DEG,
                "h1_analytic_mm": KRESLING_H1_MM,
                "h1_relaxed_mm": KRESLING_VALIDATED_LOW_HEIGHT_MM,
                "phi1_rule": "phi1 = 240 - phi0 for this n=6 parameterization",
            },
            "literature": {
                "basis": (
                    "Hexagonal Kresling modules are a standard multistable/"
                    "bistable design family; this export uses the n=6, alpha=60 deg "
                    "family and then pins the actual R/h/phi values to the FF solver "
                    "positive-control scan."
                ),
                "references": [
                    {
                        "title": "Dynamics of Kresling Origami Deployment",
                        "authors": "Kidambi and Wang",
                        "year": 2020,
                        "doi": "10.1103/PhysRevE.101.063003",
                        "url": "https://arxiv.org/abs/2003.10411",
                    },
                    {
                        "title": "Harnessing The Multi-Stability Of Kresling Origami For Reconfigurable Articulation In Soft Robotic Arms",
                        "authors": "Kaufmann and Li",
                        "year": 2020,
                        "url": "https://arxiv.org/abs/2008.07421",
                    },
                ],
            },
            "gate_summary": {
                "pure_truss": {
                    "verdict": "SOLVER_VINDICATED_BISTABLE",
                    "barrier_energy": 191035.02917735672,
                    "bidirectional": True,
                },
                "full_bar_hinge": {
                    "verdict": "BISTABLE_CONFIRMED",
                    "bidirectional": True,
                    "hysteresis_width": 0.8354966285680909,
                    "released_max_bar_strain": 2.616472781531154e-05,
                },
            },
        },
    )


def build_miura_beta() -> dict[str, Any]:
    base = make_miura_sheet(rows=3, cols=3)
    # select_vertices' daily-fold-path filter excludes every interior vertex of
    # a 3x3 sheet, so fall back to a fixed central interior vertex there
    selected = select_vertices(base, limit=3)
    target = selected[0] if selected else "v_r1_c1"
    beta_deg = 15.0
    default_progress = 0.25
    design = assign_mv(triangulate_faces(add_beta_defect(base, vertex_id=target, beta_deg=beta_deg)))
    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") == "wedge_join":
            weld["fabrication_note"] = f"β={beta_deg:g}°: 境界まで楔ダーツを切除し橙縁同士を接着→円錐欠損"
    corner_ids = ["v_r0_c0", "v_r0_c3", "v_r3_c0"]
    interior = [
        vertex.id
        for vertex in design.vertices
        if isinstance(vertex.meta.get("row"), int)
        and isinstance(vertex.meta.get("col"), int)
        and 0 < vertex.meta["row"] < 3
        and 0 < vertex.meta["col"] < 3
    ]
    return export_playground_payload(
        design,
        name="miura3x3_beta",
        description=(
            f"3x3 Miura sheet with a beta={beta_deg:g} deg wedge defect at "
            f"{target} (boundary-dart cut_wedge_join: wedge_join weld identifies the cut lips); "
            f"exported as a spring-loaded flat development with default_progress={default_progress:g}"
        ),
        axial_stiffness=20.0,
        crease_stiffness=0.7,
        facet_stiffness=0.7,
        fold_angle_scale=0.5,
        default_progress=default_progress,
        anchors=[
            {
                "anchor_id": "perimeter",
                "label": "clamp the full sheet perimeter",
                "vertex_ids": boundary_vertex_ids(design),
            },
            {
                "anchor_id": "corner_tripod",
                "label": "pin three corners (rigid-body removal only)",
                "vertex_ids": corner_ids,
            },
        ],
        push_candidate_vertex_ids=sorted(interior),
        provenance={
            "construction": f"assign_mv(triangulate_faces(add_beta_defect(make_miura_sheet(3,3), beta_deg={beta_deg:g})))",
            "target_vertex": target,
            "operator_authority": "origami_design/operators.py (v0.1 thin slice)",
            "fabrication": {"beta_deg": beta_deg, "default_progress": default_progress},
        },
    )


def build_seam_cylinder() -> dict[str, Any]:
    design, folded, _unfolded = make_corrugated_cylinder_sheet(rows=2, cols=6)
    chain_a, chain_b = cylinder_seam_chains(design)
    seamed = add_seam(
        design,
        chain_a=chain_a,
        chain_b=chain_b,
        seam_id="seam_cylinder_001",
        join_label="S1",
        joined_assignment=design.semantics["seam_assignment_hint"],
    )
    bottom = [v.id for v in seamed.vertices if v.meta.get("row") == 0]
    top = [v.id for v in seamed.vertices if v.meta.get("row") == 2]
    middle = [f"v_r1_c{col}" for col in range(6)]  # c6 is the welded duplicate of c0
    return export_playground_payload(
        seamed,
        name="seam_cylinder_2x6",
        description=(
            "seam-closed corrugated Miura cylinder (2x6): the typed seam operator "
            "welds the duplicated development columns into shared solver DOFs; "
            "rest state is the stress-free corrugated cylinder embedding"
        ),
        axial_stiffness=40.0,
        crease_stiffness=0.9,
        facet_stiffness=3.0,
        embedding=folded,
        hinge_rest="embedding",
        max_preweld_gap=1.0e-9,
        anchors=[
            {"anchor_id": "bottom_ring", "label": "fix the bottom ring (xyz)", "vertex_ids": bottom},
            {"anchor_id": "top_ring", "label": "fix the top ring (xyz)", "vertex_ids": top},
        ],
        push_candidate_vertex_ids=middle,
        provenance={
            "anchor_run": "runs/20260611-115207_bar_hinge_static (hand-written seam demo)",
            "typed_positive_control": "runs/20260611-165138_seam_operator (bit-identical stiffness ratio)",
            "ptd_comparison": "runs/20260611-190312_open_vs_closed_ptd (open vs closed PTD push)",
        },
    )


def build_miura_sheet_parity_fixture() -> dict[str, Any]:
    rows = 3
    cols = 3
    a = 1.0
    b = 1.2
    angle_deg = 60.0
    design = make_miura_sheet(rows=rows, cols=cols, a=a, b=b, angle_deg=angle_deg)
    return {
        "generator": "scripts/export_playground_json.py",
        "authority": "origami_design.operators.make_miura_sheet",
        "params": {
            "rows": rows,
            "cols": cols,
            "a": a,
            "b": b,
            "angle_deg": angle_deg,
        },
        "design": {
            "vertices": [
                {"id": vertex.id, "dev": [float(v) for v in vertex.coord]}
                for vertex in design.vertices
            ],
            "edges": [
                {
                    "id": edge.id,
                    "vertices": list(edge.vertices),
                    "assignment": edge.assignment,
                    "target_fold_angle_deg": edge.target_fold_angle_deg,
                    "family": edge.meta.get("miura_edge_family"),
                }
                for edge in design.edges
            ],
            "faces": [
                {"id": face.id, "vertices": list(face.vertices)}
                for face in design.faces
            ],
        },
    }


EXAMPLES: dict[str, Callable[[], dict[str, Any]]] = {
    "playground_zf_vertex_compliant": build_zf_vertex_compliant,
    "playground_m1_single_vertex": build_m1_single_vertex,
    "playground_m1_bistable": build_m1_bistable,
    "playground_miura_vertex": build_miura_vertex,
    "playground_square_twist": build_square_twist,
    "playground_kresling": build_kresling,
    "playground_miura3x3_beta": build_miura_beta,
    "playground_seam_cylinder": build_seam_cylinder,
}


FIXTURES: dict[str, Callable[[], dict[str, Any]]] = {
    "miura_sheet_parity": build_miura_sheet_parity_fixture,
}


def write_examples(data_dir: Path = DATA_DIR) -> dict[str, Path]:
    data_dir.mkdir(parents=True, exist_ok=True)
    written = {}
    for stem, builder in EXAMPLES.items():
        payload = builder()
        path = data_dir / f"{stem}.json"
        path.write_text(json.dumps(payload, indent=2) + "\n")
        written[stem] = path
    return written


def write_fixtures(data_dir: Path = DATA_DIR) -> dict[str, Path]:
    fixture_dir = data_dir / "fixtures"
    fixture_dir.mkdir(parents=True, exist_ok=True)
    written = {}
    for stem, builder in FIXTURES.items():
        payload = builder()
        path = fixture_dir / f"{stem}.json"
        path.write_text(json.dumps(payload, indent=2) + "\n")
        written[stem] = path
    return written


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=DATA_DIR)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    written = write_examples(args.data_dir)
    written_fixtures = write_fixtures(args.data_dir)
    report = {}
    for stem, path in written.items():
        payload = json.loads(path.read_text())
        report[stem] = {
            "path": str(path),
            "canonical_nodes": payload["topology"]["canonical_nodes"],
            "weld_pair_count": payload["topology"]["weld_pair_count"],
            "euler_characteristic": payload["topology"]["euler_characteristic"],
            "bars": len(payload["model"]["bars"]),
            "hinges": len(payload["model"]["hinges"]),
            "rest_energy": payload["interaction_hints"]["rest_energy"],
        }
    for stem, path in written_fixtures.items():
        payload = json.loads(path.read_text())
        report[f"fixture:{stem}"] = {
            "path": str(path),
            "rows": payload["params"]["rows"],
            "cols": payload["params"]["cols"],
            "edges": len(payload["design"]["edges"]),
            "faces": len(payload["design"]["faces"]),
        }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
