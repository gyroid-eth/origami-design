#!/usr/bin/env python3
"""Convert a playground_v1 JSON payload into a FOLD crease pattern.

This is the reverse bridge for the existing ``fold_to_playground.py`` importer.
It preserves the authored CP layer (nodes/edges), manufacturing assignments,
target fold angles, planar faces, and weld pairs so a curated playground model
can be exercised through the same FOLD import path as external assets.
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

from scripts.svg_to_playground import _extract_faces  # noqa: E402


def _finite_pair(value: Any, *, label: str) -> list[float]:
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)) or len(value) < 2:
        raise ValueError(f"{label} must be a coordinate pair")
    x = float(value[0])
    y = float(value[1])
    if not (math.isfinite(x) and math.isfinite(y)):
        raise ValueError(f"{label} has non-finite coordinates: {value!r}")
    return [x, y]


def _finite_triplet(value: Any, *, label: str) -> list[float]:
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)) or len(value) < 3:
        raise ValueError(f"{label} must be a coordinate triplet")
    xyz = [float(value[0]), float(value[1]), float(value[2])]
    if not all(math.isfinite(v) for v in xyz):
        raise ValueError(f"{label} has non-finite coordinates: {value!r}")
    return xyz


def _node_coords(node: dict[str, Any], coord_source: str, index: int) -> list[float]:
    if coord_source == "dev":
        return _finite_pair(node.get("dev"), label=f"nodes[{index}].dev")
    if coord_source == "rest3d":
        return _finite_triplet(node.get("rest3d"), label=f"nodes[{index}].rest3d")
    raise ValueError(f"unsupported coord_source={coord_source!r}")


def _assignment_for_edge(edge: dict[str, Any]) -> str:
    raw = edge.get("assignment")
    if raw in {"M", "V", "B", "F", "C", "U"}:
        return str(raw)
    role = str(edge.get("role") or "").lower()
    if role in {"boundary", "seam"}:
        return "B" if role == "boundary" else "M"
    if role == "facet":
        return "F"
    angle = edge.get("target_fold_angle_deg")
    if isinstance(angle, (int, float)):
        if angle < 0:
            return "M"
        if angle > 0:
            return "V"
    return "U"


def _fold_angle_for_edge(edge: dict[str, Any], assignment: str) -> float | None:
    angle = edge.get("target_fold_angle_deg")
    if isinstance(angle, (int, float)) and math.isfinite(float(angle)):
        if assignment in {"M", "V", "F"}:
            return float(angle)
        return None
    if assignment == "M":
        return -180.0
    if assignment == "V":
        return 180.0
    if assignment == "F":
        return 0.0
    return None


def _weld_pairs_from_payload(payload: dict[str, Any], node_index: dict[str, int]) -> list[list[int]]:
    pairs: list[list[int]] = []
    seen: set[tuple[int, int]] = set()

    def add_pair(a_id: Any, b_id: Any) -> None:
        a_key, b_key = str(a_id), str(b_id)
        if a_key not in node_index or b_key not in node_index:
            raise ValueError(f"weld pair references unknown vertex id: {(a_id, b_id)!r}")
        a = node_index[a_key]
        b = node_index[b_key]
        key = (a, b) if a < b else (b, a)
        if a != b and key not in seen:
            pairs.append([a, b])
            seen.add(key)

    for record in payload.get("weld_records") or []:
        for pair in record.get("vertex_pairs") or []:
            if len(pair) != 2:
                raise ValueError(f"invalid weld vertex pair: {pair!r}")
            add_pair(pair[0], pair[1])

    if pairs:
        return pairs

    nodes = payload.get("nodes") or []
    by_original = {int(n.get("original_index")): n["id"] for n in nodes if "original_index" in n}
    for pair in (payload.get("model") or {}).get("weld_pairs") or []:
        if len(pair) != 2:
            continue
        a_id = by_original.get(int(pair[0]))
        b_id = by_original.get(int(pair[1]))
        if a_id is not None and b_id is not None:
            add_pair(a_id, b_id)
    return pairs


def _area_weld_records(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Rich records require source-topology preservation on playground export."""
    records = payload.get("weld_records") or []
    if not isinstance(records, list):
        raise ValueError("weld_records must be a list")
    return [record for record in records if isinstance(record, dict) and record.get("type") == "area_weld"]


def _zero_active_area_source(payload: dict[str, Any]) -> dict[str, Any] | None:
    """Return a minimally shaped durable source marker for an unwelded area doc.

    An empty ``weld_records`` list is otherwise indistinguishable from an
    ordinary playground document.  The durable store writes this snapshot when
    it first changes area topology, so it can prove that a fully unwelded
    document still owns material-face topology.  The caller must additionally
    compare its stable material ids, faces, and face ids against the *current*
    document before using it; a truthy cache alone is never authority.
    """
    source = payload.get("x_area_weld_source")
    if not isinstance(source, dict) or source.get("version") != 1:
        return None
    if not all(isinstance(source.get(key), list) for key in ("vertexIds", "faces", "faceIds")):
        return None
    return source


def _area_weld_roundtrip_data(
    payload: dict[str, Any],
    nodes: list[dict[str, Any]],
    node_index: dict[str, int],
) -> dict[str, Any] | None:
    """Preserve original material topology for a payload with exact area welds.

    ``x_flat_development`` may lay two material sheets apart for editing.  It
    must not replace ``model.original_positions`` while re-exporting an area
    weld, because that would manufacture a gap and make the next FOLD import
    reject a perfectly valid physical weld.  Generic playground payloads keep
    the legacy face-extraction and ``coord_source`` route unchanged.
    """
    area_records = _area_weld_records(payload)
    zero_active_source = _zero_active_area_source(payload) if not area_records else None
    if not area_records and zero_active_source is None:
        return None
    count = len(nodes)
    original_to_node: dict[int, int] = {}
    for node_position, node in enumerate(nodes):
        raw_original = node.get("original_index")
        if isinstance(raw_original, bool) or not isinstance(raw_original, int):
            raise ValueError("area-weld roundtrip requires integer nodes[].original_index for every node")
        if raw_original in original_to_node:
            raise ValueError("area-weld roundtrip requires unique nodes[].original_index values")
        original_to_node[raw_original] = node_position
    if set(original_to_node) != set(range(count)):
        raise ValueError("area-weld roundtrip requires nodes[].original_index to cover 0..N-1")
    if zero_active_source is not None:
        current_vertex_ids = [
            str(nodes[original_to_node[original_index]].get("id") or f"v_{original_to_node[original_index]}")
            for original_index in range(count)
        ]
        if [str(value) for value in zero_active_source["vertexIds"]] != current_vertex_ids:
            return None

    model = payload.get("model")
    if not isinstance(model, dict):
        raise ValueError("area-weld roundtrip requires payload.model")
    original_positions = _point_rows(model.get("original_positions"), label="model.original_positions")
    if len(original_positions) != count:
        raise ValueError("area-weld roundtrip requires one model.original_positions row per original node")
    vertices_coords = [original_positions[int(node["original_index"])] for node in nodes]

    raw_dev = _point_rows(payload.get("x_flat_development"), label="x_flat_development")
    if len(raw_dev) != count:
        raise ValueError("area-weld roundtrip requires one x_flat_development row per original node")
    vertices_dev = [raw_dev[int(node["original_index"])][:2] for node in nodes]

    raw_faces = payload.get("faces_vertices")
    if not isinstance(raw_faces, list) or not raw_faces:
        raise ValueError("area-weld roundtrip requires original payload.faces_vertices")
    faces_vertices: list[list[int]] = []
    original_faces: list[list[int]] = []
    for face_index, face in enumerate(raw_faces):
        values = face.get("vertices") if isinstance(face, dict) else face
        if not isinstance(values, list) or len(values) < 3:
            raise ValueError(f"area-weld roundtrip faces_vertices[{face_index}] must be a polygon")
        converted: list[int] = []
        original_ring: list[int] = []
        for value in values:
            if isinstance(value, str):
                if value not in node_index:
                    raise ValueError(f"area-weld roundtrip face {face_index} references unknown vertex {value!r}")
                node_position = node_index[value]
                converted.append(node_position)
                original_ring.append(int(nodes[node_position]["original_index"]))
            elif isinstance(value, int) and not isinstance(value, bool) and value in original_to_node:
                converted.append(original_to_node[value])
                original_ring.append(value)
            else:
                raise ValueError(f"area-weld roundtrip face {face_index} has invalid original vertex {value!r}")
        if len(set(converted)) != len(converted):
            raise ValueError(f"area-weld roundtrip face {face_index} repeats a vertex")
        faces_vertices.append(converted)
        original_faces.append(original_ring)

    raw_face_ids = payload.get("x_origami_design_face_ids")
    if not isinstance(raw_face_ids, list) or len(raw_face_ids) != len(faces_vertices):
        raise ValueError("area-weld roundtrip requires one x_origami_design_face_ids entry per original face")
    face_ids = [str(value) for value in raw_face_ids]
    if len(set(face_ids)) != len(face_ids):
        raise ValueError("area-weld roundtrip requires unique x_origami_design_face_ids")
    if zero_active_source is not None:
        if zero_active_source["faces"] != original_faces or [str(value) for value in zero_active_source["faceIds"]] != face_ids:
            return None

    raw_model_pairs = model.get("weld_pairs")
    if not isinstance(raw_model_pairs, list):
        raise ValueError("area-weld roundtrip requires model.weld_pairs")
    weld_pairs: list[list[int]] = []
    seen: set[tuple[int, int]] = set()
    for pair_index, pair in enumerate(raw_model_pairs):
        if not isinstance(pair, list) or len(pair) != 2:
            raise ValueError(f"area-weld roundtrip model.weld_pairs[{pair_index}] must be an index pair")
        try:
            left_original, right_original = int(pair[0]), int(pair[1])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"area-weld roundtrip model.weld_pairs[{pair_index}] must be numeric") from exc
        if left_original not in original_to_node or right_original not in original_to_node:
            raise ValueError(f"area-weld roundtrip model.weld_pairs[{pair_index}] is outside original nodes")
        left, right = original_to_node[left_original], original_to_node[right_original]
        key = (left, right) if left < right else (right, left)
        if left == right or key in seen:
            continue
        weld_pairs.append([left, right])
        seen.add(key)

    # Rich records must describe active model identifications.  The converter
    # will revalidate face/ring geometry on the next FOLD -> playground pass.
    declared_pairs = _weld_pairs_from_payload({"weld_records": area_records}, node_index)
    missing = {
        (left, right) if left < right else (right, left)
        for left, right in declared_pairs
    } - seen
    if missing:
        raise ValueError(
            "area-weld roundtrip records disagree with payload.model.weld_pairs; missing pairs "
            f"{sorted(missing)!r}"
        )
    return {
        "vertices_coords": vertices_coords,
        "vertices_dev": vertices_dev,
        "faces_vertices": faces_vertices,
        "face_ids": face_ids,
        "weld_pairs": weld_pairs,
    }


def _faces_from_cp(nodes: list[dict[str, Any]], edges_vertices: list[list[int]]) -> list[list[int]]:
    coords = [_finite_pair(n.get("dev"), label=f"nodes[{i}].dev") for i, n in enumerate(nodes)]
    undirected = [(min(int(a), int(b)), max(int(a), int(b))) for a, b in edges_vertices if int(a) != int(b)]
    faces = _extract_faces(coords, undirected)
    if not faces:
        raise ValueError("could not extract planar faces from playground CP layer")
    return faces


def _point_rows(values: Any, *, label: str) -> list[list[float]]:
    if not isinstance(values, Sequence) or isinstance(values, (str, bytes)):
        raise ValueError(f"{label} must be a list of xyz rows")
    return [_finite_triplet(row, label=f"{label}[{index}]") for index, row in enumerate(values)]


def _metadata_from_payload(payload: dict[str, Any], nodes: list[dict[str, Any]], edges: list[dict[str, Any]]) -> dict[str, Any]:
    """Project-specific metadata for lossless playground -> FOLD/SVG -> playground round-trip."""
    model = payload.get("model") or {}
    folded = payload.get("x_folded_embedding")
    if folded is None and isinstance(model.get("original_positions"), list):
        folded = model.get("original_positions")
    flat = payload.get("x_flat_development")
    if flat is None:
        flat = [[float(n["dev"][0]), float(n["dev"][1]), 0.0] for n in nodes]

    edge_meta = []
    for index, edge in enumerate(edges):
        edge_meta.append({
            "id": str(edge.get("id") or f"e_{index}"),
            "role": edge.get("role"),
            "is_manufacturing_crease": bool(edge.get("is_manufacturing_crease", False)),
            "is_simulation_hinge": bool(edge.get("is_simulation_hinge", False)),
        })

    return {
        "schema": "origami_design_playground_fold_metadata_v1",
        "stiffness": payload.get("stiffness") or {},
        "units": payload.get("units") or {},
        "default_progress": float(payload.get("default_progress", 0.0)),
        "provenance": payload.get("provenance") or {},
        "topology": payload.get("topology") or {},
        "weld_records": payload.get("weld_records") or [],
        "anchors": payload.get("anchors") or [],
        "push_candidates": payload.get("push_candidates") or [],
        "interaction_hints": payload.get("interaction_hints") or {},
        "edge_meta": edge_meta,
        "faces_vertices": payload.get("faces_vertices") or [],
        "x_flat_development": _point_rows(flat, label="x_flat_development"),
        "x_folded_embedding": _point_rows(folded, label="x_folded_embedding") if folded is not None else [],
    }


def playground_to_fold(
    payload: dict[str, Any],
    *,
    name: str | None = None,
    coord_source: str = "dev",
) -> dict[str, Any]:
    """Return a FOLD dict generated from a playground_v1 payload."""
    nodes = payload.get("nodes") or []
    edges = payload.get("edges") or []
    if not nodes:
        raise ValueError("playground payload has no nodes")
    if not edges:
        raise ValueError("playground payload has no edges")

    node_ids = [str(n.get("id") or f"v_{i}") for i, n in enumerate(nodes)]
    if len(set(node_ids)) != len(node_ids):
        raise ValueError("playground node ids are not unique")
    node_index = {vid: i for i, vid in enumerate(node_ids)}
    area_weld_data = _area_weld_roundtrip_data(payload, nodes, node_index)

    vertices_coords = (
        area_weld_data["vertices_coords"]
        if area_weld_data is not None
        else [_node_coords(n, coord_source, i) for i, n in enumerate(nodes)]
    )
    edges_vertices: list[list[int]] = []
    edges_assignment: list[str] = []
    edges_fold_angle: list[float | None] = []
    edge_ids: list[str] = []

    for edge_index, edge in enumerate(edges):
        refs = edge.get("vertices")
        if not isinstance(refs, Sequence) or isinstance(refs, (str, bytes)) or len(refs) != 2:
            raise ValueError(f"edges[{edge_index}].vertices must be a pair")
        a_id, b_id = str(refs[0]), str(refs[1])
        if a_id not in node_index or b_id not in node_index:
            raise ValueError(f"edge references unknown node id: {(a_id, b_id)!r}")
        a = node_index[a_id]
        b = node_index[b_id]
        assignment = _assignment_for_edge(edge)
        edges_vertices.append([a, b])
        edges_assignment.append(assignment)
        edges_fold_angle.append(_fold_angle_for_edge(edge, assignment))
        edge_ids.append(str(edge.get("id") or f"e_{edge_index}"))

    faces_vertices = (
        area_weld_data["faces_vertices"]
        if area_weld_data is not None
        else _faces_from_cp(nodes, edges_vertices)
    )
    metadata = _metadata_from_payload(payload, nodes, edges)
    weld_pairs = (
        area_weld_data["weld_pairs"]
        if area_weld_data is not None
        else _weld_pairs_from_payload(payload, node_index)
    )
    # Pre-welding a flat library import changes the canonical numbering before the user runs the
    # fold-weld operation. For open fold-weld payloads, keep the weld declaration in metadata but
    # do not feed it to fold_to_playground's BarHingeModel builder.
    preweld_pairs = (
        weld_pairs
        if area_weld_data is not None
        else ([] if metadata.get("interaction_hints", {}).get("fold_weld_close") else weld_pairs)
    )

    fold: dict[str, Any] = {
        "file_spec": 1.1,
        "file_creator": "scripts/playground_to_fold.py",
        "file_title": name or payload.get("name") or "playground_export",
        "file_classes": ["singleModel"],
        "frame_classes": ["creasePattern"],
        "vertices_coords": vertices_coords,
        "edges_vertices": edges_vertices,
        "edges_assignment": edges_assignment,
        "edges_foldAngle": edges_fold_angle,
        "faces_vertices": faces_vertices,
        "x_origami_design_vertex_ids": node_ids,
        "x_origami_design_edge_ids": edge_ids,
        **({
            "x_origami_design_face_ids": area_weld_data["face_ids"],
            "x_origami_design_vertices_dev": area_weld_data["vertices_dev"],
        } if area_weld_data is not None else {}),
        "x_origami_design_weld_pairs": preweld_pairs,
        "x_origami_design_declared_weld_pairs": weld_pairs,
        "x_origami_design_playground": metadata,
        "x_origami_design_source": {
            "schema": payload.get("schema"),
            "schema_version": payload.get("schema_version"),
            "name": payload.get("name"),
            "coord_source": coord_source,
        },
    }
    return fold


def convert_file(
    in_path: str | Path,
    out_path: str | Path,
    *,
    name: str | None = None,
    coord_source: str = "dev",
) -> dict[str, Any]:
    in_path = Path(in_path)
    payload = json.loads(in_path.read_text())
    fold = playground_to_fold(payload, name=name or in_path.stem, coord_source=coord_source)
    Path(out_path).write_text(json.dumps(fold, indent=2) + "\n")
    return fold


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("input", type=Path, help="input playground_v1 JSON")
    p.add_argument("output", type=Path, help="output .fold file")
    p.add_argument("--name", default=None, help="FOLD file_title (default: input stem)")
    p.add_argument(
        "--coord-source",
        choices=("dev", "rest3d"),
        default="dev",
        help="node coordinate field to export as vertices_coords (default: dev)",
    )
    return p.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    fold = convert_file(args.input, args.output, name=args.name, coord_source=args.coord_source)
    assignments = fold["edges_assignment"]
    mv = sum(1 for a in assignments if a in {"M", "V"})
    print(
        f"wrote {args.output}  "
        f"({len(fold['vertices_coords'])}v, {len(fold['edges_vertices'])}e, "
        f"{len(fold['faces_vertices'])} faces, {mv} M/V creases, "
        f"{len(fold['x_origami_design_weld_pairs'])} weld pairs)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
