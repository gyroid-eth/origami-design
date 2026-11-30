#!/usr/bin/env python3
"""Convert a FOLD crease pattern (.fold) into a playground_v1 JSON payload.

FOLD (https://github.com/edemaine/fold) is the interchange format origami tools
emit (Origami Simulator, Oripa, ...). playground_v1 is what this app's worker
``loadPlaygroundPayload`` and solver.js ``modelFromCanonical`` consume. This
converter is the import bridge: it lets externally-authored / OS crease patterns
be loaded into our pipeline.

REUSE (no new geometry code): the model is built by
``BarHingeModel.from_fold`` (welds, triangulation, hinge M/V/facet assignment,
spring-loaded rest angles from edges_foldAngle) and serialized by
``export_playground_json.serialize_model`` (the exact block modelFromCanonical
reads, parity-asserted in tests/test_export_playground_json.py). This file is
glue + a faithful playground_v1 wrapper; it does NOT touch the solver.

CLI:  python3 scripts/fold_to_playground.py <in.fold> <out.json> [--name N]
                [--axial 20] [--crease 0.7] [--facet 0.7] [--fold-angle-scale 1.0]

Future: this is the seed of an app-side "Import FOLD" feature (playground.html
``importModelFile`` is playground_v1-only today; FOLD acceptance routes through here).
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any, Sequence

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.bar_hinge_static import BarHingeModel  # noqa: E402
from scripts.split_cut_lips import split_cut_lips  # noqa: E402
from scripts.export_playground_json import (  # noqa: E402
    SCHEMA,
    SCHEMA_VERSION,
    serialize_model,
)

# FOLD x_ keys we carry through to provenance for traceability / future round-trip.
_CARRY_X_KEYS = (
    "x_origami_design_vertex_ids",
    "x_origami_design_edge_ids",
    "x_origami_design_face_ids",
    "x_origami_design_weld_pairs",
    "x_origami_design_tuck_constraints",
    "x_origami_design_layer_order",
    "x_origami_design_semantics",
    "x_origami_design_declared_weld_pairs",
    "x_origami_design_playground",
    "x_origami_design_vertices_dev",
)


def _playground_metadata(fold: dict[str, Any]) -> dict[str, Any]:
    meta = fold.get("x_origami_design_playground")
    return meta if isinstance(meta, dict) else {}


def _stable_face_ids(fold: dict[str, Any]) -> list[str]:
    """Return source face identities, materializing only a payload-facing fallback.

    Legacy FOLD documents often have polygon faces but no explicit stable face
    ids.  The importer must not discard that source topology: ``f_<index>`` is
    deterministic, matches the area-weld authoring fallback, and is carried in
    the payload without mutating the input FOLD dictionary.
    """
    faces = fold.get("faces_vertices", [])
    raw = fold.get("x_origami_design_face_ids")
    if raw is None:
        return [f"f_{index}" for index in range(len(faces))]
    if not isinstance(raw, list) or len(raw) != len(faces):
        raise ValueError("x_origami_design_face_ids must have one entry per faces_vertices face")
    ids = [str(value) for value in raw]
    if len(set(ids)) != len(ids):
        raise ValueError("x_origami_design_face_ids must be unique")
    return ids


def _source_faces(fold: dict[str, Any]) -> list[list[int]]:
    """Original polygon faces, never the solver's post-weld triangulation."""
    faces = fold.get("faces_vertices", [])
    if not isinstance(faces, list):
        raise ValueError("faces_vertices must be a list")
    vertex_count = len(fold.get("vertices_coords", []))
    out: list[list[int]] = []
    for face_index, face in enumerate(faces):
        if not isinstance(face, (list, tuple)) or len(face) < 3:
            raise ValueError(f"faces_vertices[{face_index}] must be a polygon with at least three vertices")
        values = [int(value) for value in face]
        if len(set(values)) != len(values) or any(value < 0 or value >= vertex_count for value in values):
            raise ValueError(f"faces_vertices[{face_index}] is not a valid original face ring")
        out.append(values)
    return out


def _normalize_weld_pairs(fold: dict[str, Any]) -> list[list[int]]:
    """Return weld pairs as INDEX pairs (BarHingeModel.from_fold wants indices).

    Accepts either index pairs (already numeric) or vertex-id-string pairs
    (resolved against x_origami_design_vertex_ids). Empty -> no welds.
    """
    raw = fold.get("x_origami_design_weld_pairs", []) or fold.get("weld_pairs", [])
    if not raw:
        return []
    if all(isinstance(v, (int, float)) for pair in raw for v in pair):
        return [[int(a), int(b)] for a, b in raw]
    # vertex-id strings -> indices
    ids = fold.get("x_origami_design_vertex_ids")
    if not ids:
        raise ValueError(
            "weld pairs are vertex-id strings but x_origami_design_vertex_ids is absent; "
            "cannot resolve to indices"
        )
    index_of = {vid: i for i, vid in enumerate(ids)}
    out = []
    for a, b in raw:
        if a not in index_of or b not in index_of:
            raise ValueError(f"weld pair references unknown vertex id: {(a, b)!r}")
        out.append([index_of[a], index_of[b]])
    return out


def _validate_area_weld_lowering(fold: dict[str, Any], weld_pairs: list[list[int]]) -> None:
    """Reject rich area records that are not represented by the active raw welds.

    ``weld_records`` is editable authoring metadata while
    ``x_origami_design_weld_pairs`` is the single mechanical lowering consumed
    by ``BarHingeModel.from_fold``.  When an area record is present, validate
    both its face/ring contract and that every declared identification is
    actually active.  The lazy import avoids a cycle with area_weld's CLI.
    """
    meta = _playground_metadata(fold)
    records = meta.get("weld_records") if isinstance(meta.get("weld_records"), list) else []
    area_records = [record for record in records if isinstance(record, dict) and record.get("type") == "area_weld"]
    if not area_records:
        return
    from scripts.area_weld import AreaWeldError, validate_area_welds

    try:
        validated = validate_area_welds(fold, area_records)
    except AreaWeldError as exc:
        raise ValueError(f"invalid x_origami_design_playground area_weld record: {exc}") from exc
    active = {tuple(sorted((int(left), int(right)))) for left, right in weld_pairs}
    declared = {
        tuple(sorted((int(left), int(right))))
        for record in validated
        for left, right in record.vertex_pairs_indices
    }
    missing = sorted(declared - active)
    if missing:
        raise ValueError(
            "area_weld records disagree with x_origami_design_weld_pairs; missing active exact-node pairs: "
            f"{missing!r}"
        )


def _edge_role(assignment: str) -> str:
    # matches export_playground_json._edge_role (seam handled separately when welds present)
    if assignment in {"B", "C"}:
        return "boundary"
    if assignment == "F":
        return "facet"
    return "crease"


def _dev_plane_axes(coords: list) -> tuple[int, int]:
    """The two axes spanning the flat development (drop the ~constant out-of-plane axis).

    FOLD crease patterns lie in different planes by tool: our od_* sheets use X-Y (z const),
    OS box-pleat tessellations use X-Z (y const). Hardcoding [x,y] collapses the X-Z ones to a
    line. Pick the 2 widest-spread axes; 2D coords trivially give (0,1).
    """
    if not coords or all(len(c) < 3 for c in coords):
        return (0, 1)
    ranges = []
    for k in range(3):
        vals = [float(c[k]) for c in coords if len(c) > k]
        ranges.append((max(vals) - min(vals)) if vals else 0.0)
    normal = min(range(3), key=lambda k: ranges[k])  # smallest spread = out-of-plane normal
    spanning = [k for k in range(3) if k != normal]
    return (spanning[0], spanning[1])


def _build_cp_nodes(fold: dict[str, Any], model: BarHingeModel) -> list[dict[str, Any]]:
    """playground_v1 `nodes`: flat-development 2D coords + canonical index (CP display + picking)."""
    coords = fold["vertices_coords"]
    vids = fold.get("x_origami_design_vertex_ids") or [f"v_{i}" for i in range(len(coords))]
    o2c = model.original_to_canonical
    pos0 = model.positions0
    explicit_dev = fold.get("x_origami_design_vertices_dev")
    if explicit_dev is not None:
        if not isinstance(explicit_dev, list) or len(explicit_dev) != len(coords):
            raise ValueError("x_origami_design_vertices_dev must have one [x,y] row per vertex")
        normalized_dev = []
        for index, point in enumerate(explicit_dev):
            if not isinstance(point, (list, tuple)) or len(point) < 2:
                raise ValueError(f"x_origami_design_vertices_dev[{index}] must be [x,y]")
            x, y = float(point[0]), float(point[1])
            if not math.isfinite(x) or not math.isfinite(y):
                raise ValueError(f"x_origami_design_vertices_dev[{index}] must be finite")
            normalized_dev.append((x, y))
    else:
        ax0, ax1 = _dev_plane_axes(coords)
        normalized_dev = [(float(coord[ax0]), float(coord[ax1])) for coord in coords]
    nodes = []
    for i, coord in enumerate(coords):
        x, y = normalized_dev[i]
        canon = int(o2c[i])
        rest = pos0[canon]
        nodes.append({
            "id": str(vids[i]),
            "original_index": i,
            "canonical_index": canon,
            "dev": [x, y],
            "rest3d": [float(rest[0]), float(rest[1]), float(rest[2])],
        })
    return nodes


def _build_cp_edges(fold: dict[str, Any], model: BarHingeModel) -> list[dict[str, Any]]:
    """playground_v1 `edges`: id/vertices/assignment/role/fold-angle (CP display + picking)."""
    ev = fold["edges_vertices"]
    ea = fold.get("edges_assignment", [])
    efa = fold.get("edges_foldAngle", [])
    eids = fold.get("x_origami_design_edge_ids") or [f"e_{i}" for i in range(len(ev))]
    pg_meta = _playground_metadata(fold)
    edge_meta = pg_meta.get("edge_meta") if isinstance(pg_meta.get("edge_meta"), list) else []
    edge_meta_by_id = {
        str(row.get("id")): row
        for row in edge_meta
        if isinstance(row, dict) and row.get("id") is not None
    }
    vids = fold.get("x_origami_design_vertex_ids") or [
        f"v_{i}" for i in range(len(fold["vertices_coords"]))
    ]
    o2c = model.original_to_canonical
    edges = []
    for i, pair in enumerate(ev):
        a, b = int(pair[0]), int(pair[1])
        # Real FOLD data (e.g. OS tessellations) leaves edges_foldAngle null on boundary /
        # unassigned / flat edges, and edges_assignment may be null/missing — guard both.
        assignment = str(ea[i]) if (i < len(ea) and ea[i] is not None) else "U"
        fa = float(efa[i]) if (i < len(efa) and efa[i] is not None) else 0.0
        edge_id = str(eids[i])
        meta = edge_meta_by_id.get(edge_id, {})
        role = str(meta.get("role") or _edge_role(assignment))
        is_mfg = bool(meta.get("is_manufacturing_crease", assignment in {"M", "V"}))
        is_sim = bool(meta.get("is_simulation_hinge", assignment in {"M", "V", "F"}))
        edges.append({
            "id": edge_id,
            "vertices": [str(vids[a]), str(vids[b])],
            "canonical": [int(o2c[a]), int(o2c[b])],
            "assignment": assignment,
            "role": role,
            "target_fold_angle_deg": fa,
            "is_manufacturing_crease": is_mfg,
            "is_simulation_hinge": is_sim,
        })
    return edges


def fold_to_playground(
    fold: dict[str, Any],
    *,
    name: str = "imported_fold",
    description: str = "",
    source_path: str | None = None,
    axial_stiffness: float = 20.0,
    crease_stiffness: float = 0.7,
    facet_stiffness: float = 0.7,
    fold_angle_scale: float = 1.0,
) -> dict[str, Any]:
    """FOLD dict -> playground_v1 payload (pure; no I/O)."""
    pg_meta = _playground_metadata(fold)
    stiffness = pg_meta.get("stiffness") if isinstance(pg_meta.get("stiffness"), dict) else {}
    axial_stiffness = float(stiffness.get("axial", stiffness.get("axialStiffness", axial_stiffness)))
    crease_stiffness = float(stiffness.get("crease", stiffness.get("creaseStiffness", crease_stiffness)))
    facet_stiffness = float(stiffness.get("facet", stiffness.get("facetStiffness", facet_stiffness)))
    fold_angle_scale = float(stiffness.get("fold_angle_scale", stiffness.get("foldAngleScale", fold_angle_scale)))
    weld_pairs = _normalize_weld_pairs(fold)
    _validate_area_weld_lowering(fold, weld_pairs)
    model = BarHingeModel.from_fold(
        fold,
        weld_pairs=weld_pairs,
        axial_stiffness=axial_stiffness,
        crease_stiffness=crease_stiffness,
        facet_stiffness=facet_stiffness,
        fold_angle_scale=fold_angle_scale,
    )
    model_block = serialize_model(model)
    cp_nodes = _build_cp_nodes(fold, model)
    cp_edges = _build_cp_edges(fold, model)
    source_faces = _source_faces(fold)
    source_face_ids = _stable_face_ids(fold)
    # Keep all original development positions alongside original polygon faces.
    # The solver model is canonical and triangulated, so it is not an adequate
    # replacement for these authoring identities after an exact area weld.
    source_flat_development = [[float(node["dev"][0]), float(node["dev"][1]), 0.0] for node in cp_nodes]
    hinge_roles = ["facet" if h.kind == "facet_bend" else "crease" for h in model.hinges]
    max_gap = max((float(g) for g in model.preweld_gaps), default=0.0)

    provenance: dict[str, Any] = {
        "converter": "scripts/fold_to_playground.py",
        "source_format": "FOLD",
        "source_path": source_path,
        "file_title": fold.get("file_title"),
        "file_author": fold.get("file_author"),
        "frame_classes": fold.get("frame_classes"),
        # carry FOLD ids so the playground_v1 keeps a back-pointer to the FOLD entities
        "fold_ids": {k: fold[k] for k in _CARRY_X_KEYS if k in fold},
        "source_face_ids": source_face_ids,
    }

    payload = {
        "schema": SCHEMA,
        "schema_version": SCHEMA_VERSION,
        "name": name,
        "description": description or (fold.get("file_title") or "imported FOLD crease pattern"),
        "generator": "scripts/fold_to_playground.py",
        "default_progress": float(pg_meta.get("default_progress", 1.0)),
        "provenance": provenance,
        "units": pg_meta.get("units") if isinstance(pg_meta.get("units"), dict) else {
            "length": "mm",
            "model_hinge_rest_angle": "radians",
            "edges_target_fold_angle": "degrees",
        },
        "stiffness": {
            "axial": float(axial_stiffness),
            "crease": float(crease_stiffness),
            "facet": float(facet_stiffness),
            "fold_angle_scale": float(fold_angle_scale),
            "hinge_rest": str(stiffness.get("hinge_rest", "fold_angle")),
        },
        "topology": {
            "original_nodes": int(model.original_node_count),
            "canonical_nodes": int(model.node_count),
            "weld_pair_count": len(weld_pairs),
            "max_preweld_gap": max_gap,
            "nonmanifold_edge_count": int(model.metadata.get("nonmanifold_edge_count", 0)),
            "preserved_nonmanifold_hinge_count": int(
                model.metadata.get("preserved_nonmanifold_hinge_count", 0)
            ),
        },
        "model": model_block,
        # CP layer: lets the imported FOLD render its crease pattern and be picked in-app
        # (without these the app loads a solver model with an empty 0v/0e CP overlay).
        "nodes": cp_nodes,
        "edges": cp_edges,
        # Original FOLD polygons and stable source face ids are deliberately
        # separate from model.triangles (canonical / post-weld solver mesh).
        "faces_vertices": source_faces,
        "x_origami_design_face_ids": source_face_ids,
        "x_flat_development": source_flat_development,
        "hinge_roles": hinge_roles,
        "weld_records": pg_meta.get("weld_records", [list(p) for p in weld_pairs]),
        "anchors": pg_meta.get("anchors", []),
    }
    for key in ("push_candidates", "interaction_hints", "x_folded_embedding"):
        value = pg_meta.get(key)
        if value:
            payload[key] = value
    if isinstance(pg_meta.get("provenance"), dict):
        payload["provenance"]["playground_metadata"] = pg_meta["provenance"]
    # Open cut ("C") edges into two boundary lips (as OS splitCuts does); otherwise a cut stays a
    # shared segment that can only hinge, and OS live fold rejects the node-count mismatch.
    cut_split = split_cut_lips(payload)
    if cut_split is not None:
        payload["provenance"]["cut_split"] = cut_split
    return payload


def convert_file(
    in_path: str | Path,
    out_path: str | Path,
    *,
    name: str | None = None,
    **kwargs: Any,
) -> dict[str, Any]:
    """Read a .fold, convert, write playground_v1 JSON. Returns the payload."""
    in_path = Path(in_path)
    fold = json.loads(in_path.read_text())
    payload = fold_to_playground(
        fold,
        name=name or in_path.stem,
        source_path=str(in_path),
        **kwargs,
    )
    Path(out_path).write_text(json.dumps(payload, indent=2) + "\n")
    return payload


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("input", type=Path, help="input .fold file")
    p.add_argument("output", type=Path, help="output playground_v1 .json file")
    p.add_argument("--name", default=None, help="payload name (default: input stem)")
    p.add_argument("--axial", type=float, default=20.0, dest="axial_stiffness")
    p.add_argument("--crease", type=float, default=0.7, dest="crease_stiffness")
    p.add_argument("--facet", type=float, default=0.7, dest="facet_stiffness")
    p.add_argument("--fold-angle-scale", type=float, default=1.0, dest="fold_angle_scale")
    return p.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    payload = convert_file(
        args.input,
        args.output,
        name=args.name,
        axial_stiffness=args.axial_stiffness,
        crease_stiffness=args.crease_stiffness,
        facet_stiffness=args.facet_stiffness,
        fold_angle_scale=args.fold_angle_scale,
    )
    m = payload["model"]
    crease = sum(1 for h in m["hinges"] if h["kind"] != "facet_bend")
    print(
        f"wrote {args.output}  "
        f"(nodes {m['node_count']}, bars {len(m['bars'])}, hinges {len(m['hinges'])} "
        f"[crease {crease}], triangles {len(m['triangles'])}, "
        f"welds {payload['topology']['weld_pair_count']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
