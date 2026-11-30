#!/usr/bin/env python3
"""Author explicit, exact area-weld records on a FOLD document.

An area weld identifies *all* corresponding vertices of two complete polygon
faces.  It is deliberately a topology annotation: it never moves coordinates,
creates a spring/material law, or guesses pairs from proximity.  The mechanical
lowering is the existing ``x_origami_design_weld_pairs`` exact-node mechanism
consumed by :class:`scripts.bar_hinge_static.BarHingeModel`.

Declaration JSON is either a list of records or ``{"area_welds": [...]}``.
Each record requires ``id``, ``face_a``, ``face_b``, and ``vertex_pairs``.  Face
and vertex references are FOLD ``x_origami_design_*_ids`` when present; absent
IDs are deterministically materialized as ``f_<index>`` and ``v_<index>`` in
the authored output.  A minimal declaration looks like::

  {"area_welds": [{
    "id": "bond_N", "face_a": "f_29", "face_b": "f_66",
    "vertex_pairs": [["v_2", "v_46"], ["v_3", "v_47"],
                      ["v_9", "v_53"], ["v_8", "v_52"]]
  }]}

The first slice is intentionally append/idempotent only.  It has no delete or
undo command; use version control or a saved pre-authoring FOLD document to
remove a record.
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Sequence

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.bar_hinge_static import triangulate_faces_with_virtual_edges  # noqa: E402


AREA_WELD_TYPE = "area_weld"
EXACT_NODE_IDENTIFICATION = "exact_node_identification"
_VERTEX_IDS_KEY = "x_origami_design_vertex_ids"
_FACE_IDS_KEY = "x_origami_design_face_ids"
_WELD_PAIRS_KEY = "x_origami_design_weld_pairs"
_PLAYGROUND_KEY = "x_origami_design_playground"
_STIFFNESS_KEYS = frozenset({"stiffness", "material_stiffness", "laminate_stiffness"})


class AreaWeldError(ValueError):
    """A declaration is incomplete, inconsistent, or unsupported."""


@dataclass(frozen=True)
class ValidatedAreaWeld:
    """Validated authoring record plus its index-lowered FOLD pairs."""

    record: dict[str, Any]
    face_a_index: int
    face_b_index: int
    vertex_pairs_indices: tuple[tuple[int, int], ...]
    max_gap: float
    coincidence_tolerance: float


def _as_nonstring_sequence(value: Any, *, label: str) -> Sequence[Any]:
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)):
        raise AreaWeldError(f"{label} must be a list")
    return value


def _index(value: Any, *, label: str, limit: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise AreaWeldError(f"{label} must reference a stable id, not {value!r}")
    if not 0 <= value < limit:
        raise AreaWeldError(f"{label} index {value} is outside 0..{limit - 1}")
    return value


def _ensure_stable_ids(fold: dict[str, Any]) -> None:
    """Materialize stable FOLD ids when a legacy document has only indices."""
    vertices = _as_nonstring_sequence(fold.get("vertices_coords"), label="vertices_coords")
    faces = _as_nonstring_sequence(fold.get("faces_vertices"), label="faces_vertices")
    for key, prefix, count in (
        (_VERTEX_IDS_KEY, "v", len(vertices)),
        (_FACE_IDS_KEY, "f", len(faces)),
    ):
        ids = fold.get(key)
        if ids is None:
            fold[key] = [f"{prefix}_{index}" for index in range(count)]
            continue
        ids = _as_nonstring_sequence(ids, label=key)
        if len(ids) != count:
            raise AreaWeldError(f"{key} must have exactly {count} entries")
        try:
            unique = set(ids)
        except TypeError as exc:
            raise AreaWeldError(f"{key} entries must be hashable stable ids") from exc
        if len(unique) != count:
            raise AreaWeldError(f"{key} entries must be unique stable ids")


def _id_resolver(fold: dict[str, Any], *, ids_key: str, label: str) -> dict[Any, int]:
    ids = _as_nonstring_sequence(fold[ids_key], label=ids_key)
    try:
        resolved = {value: index for index, value in enumerate(ids)}
    except TypeError as exc:
        raise AreaWeldError(f"{ids_key} entries must be hashable stable ids") from exc
    if len(resolved) != len(ids):
        raise AreaWeldError(f"{ids_key} entries must be unique stable ids")
    return resolved


def _resolve_identity(value: Any, *, resolver: dict[Any, int], kind: str) -> int:
    try:
        return resolver[value]
    except (KeyError, TypeError) as exc:
        raise AreaWeldError(f"unknown {kind} id: {value!r}") from exc


def _face_ring(fold: dict[str, Any], face_index: int, *, label: str) -> tuple[int, ...]:
    faces = _as_nonstring_sequence(fold.get("faces_vertices"), label="faces_vertices")
    raw = _as_nonstring_sequence(faces[face_index], label=label)
    vertex_count = len(_as_nonstring_sequence(fold.get("vertices_coords"), label="vertices_coords"))
    if len(raw) < 3:
        raise AreaWeldError(f"{label} must be a polygon with at least three vertices")
    ring = tuple(_index(value, label=f"{label}[{index}]", limit=vertex_count) for index, value in enumerate(raw))
    if len(set(ring)) != len(ring):
        raise AreaWeldError(f"{label} must be a simple ring without repeated vertices")
    return ring


def _coord3(value: Any, *, label: str) -> tuple[float, float, float]:
    row = _as_nonstring_sequence(value, label=label)
    if len(row) not in {2, 3}:
        raise AreaWeldError(f"{label} must have two or three finite coordinates")
    try:
        xyz = tuple(float(row[index]) if index < len(row) else 0.0 for index in range(3))
    except (TypeError, ValueError) as exc:
        raise AreaWeldError(f"{label} must have numeric coordinates") from exc
    if not all(math.isfinite(component) for component in xyz):
        raise AreaWeldError(f"{label} has non-finite coordinates")
    return xyz


def _all_coords3(fold: dict[str, Any]) -> list[tuple[float, float, float]]:
    coords = _as_nonstring_sequence(fold.get("vertices_coords"), label="vertices_coords")
    return [_coord3(value, label=f"vertices_coords[{index}]") for index, value in enumerate(coords)]


def _cyclic_correspondence(
    ring_a: tuple[int, ...],
    ring_b: tuple[int, ...],
    pairs: tuple[tuple[int, int], ...],
) -> bool:
    mapping = dict(pairs)
    mapped_a = [mapping[value] for value in ring_a]
    start = ring_b.index(mapped_a[0])
    forward = [ring_b[(start + index) % len(ring_b)] for index in range(len(ring_b))]
    reverse = [ring_b[(start - index) % len(ring_b)] for index in range(len(ring_b))]
    return mapped_a == forward or mapped_a == reverse


def _triangulation_signature(
    ring: tuple[int, ...],
    coords: list[tuple[float, float, float]],
    *,
    label: str,
) -> set[tuple[int, int, int]]:
    # Fan triangulation can return n-2 nondegenerate triangles for a bow-tie
    # ring whose signed polygon area cancels to zero.  Such a ring represents
    # no weldable surface, so reject it before accepting the triangle count.
    normal = np.zeros(3, dtype=float)
    for left, right in zip(ring, ring[1:] + ring[:1], strict=True):
        normal += np.cross(np.asarray(coords[left]), np.asarray(coords[right]))
    if float(np.linalg.norm(normal)) <= 1.0e-12:
        raise AreaWeldError(f"unsupported triangulation for {label}: zero-area polygon face")
    triangles, _edge_to_faces, _virtual_edges = triangulate_faces_with_virtual_edges(
        [ring], np.asarray(coords, dtype=float)
    )
    expected = len(ring) - 2
    if len(triangles) != expected:
        raise AreaWeldError(
            f"unsupported triangulation for {label}: expected {expected} triangles, got {len(triangles)}"
        )
    return {tuple(sorted(int(vertex) for vertex in triangle)) for triangle in triangles}


def _validated_record(
    fold: dict[str, Any], declaration: Any, *, tolerance: float
) -> ValidatedAreaWeld:
    if tolerance < 0.0 or not math.isfinite(tolerance):
        raise AreaWeldError("tolerance must be finite and non-negative")
    if not isinstance(declaration, dict):
        raise AreaWeldError("each area-weld declaration must be an object")
    unsupported = _STIFFNESS_KEYS.intersection(declaration)
    if unsupported:
        raise AreaWeldError(
            f"area welds are exact node identification, not a material law; unsupported {sorted(unsupported)!r}"
        )
    weld_id = declaration.get("id")
    if not isinstance(weld_id, str) or not weld_id:
        raise AreaWeldError("area-weld id must be a non-empty string")
    law = declaration.get("law", EXACT_NODE_IDENTIFICATION)
    if law != EXACT_NODE_IDENTIFICATION:
        raise AreaWeldError(f"area-weld {weld_id!r} law must be {EXACT_NODE_IDENTIFICATION!r}")
    if "face_a" not in declaration or "face_b" not in declaration:
        raise AreaWeldError(f"area-weld {weld_id!r} requires face_a and face_b")
    try:
        coincidence_tolerance = float(declaration.get("coincidence_tolerance", tolerance))
    except (TypeError, ValueError) as exc:
        raise AreaWeldError(f"area-weld {weld_id!r} coincidence_tolerance must be numeric") from exc
    if coincidence_tolerance < 0.0 or not math.isfinite(coincidence_tolerance):
        raise AreaWeldError(f"area-weld {weld_id!r} coincidence_tolerance must be finite and non-negative")

    vertex_resolver = _id_resolver(fold, ids_key=_VERTEX_IDS_KEY, label="vertex")
    face_resolver = _id_resolver(fold, ids_key=_FACE_IDS_KEY, label="face")
    face_a_index = _resolve_identity(declaration["face_a"], resolver=face_resolver, kind="face")
    face_b_index = _resolve_identity(declaration["face_b"], resolver=face_resolver, kind="face")
    if face_a_index == face_b_index:
        raise AreaWeldError(f"area-weld {weld_id!r} must identify two distinct material faces")
    ring_a = _face_ring(fold, face_a_index, label=f"face_a {declaration['face_a']!r}")
    ring_b = _face_ring(fold, face_b_index, label=f"face_b {declaration['face_b']!r}")
    if set(ring_a).intersection(ring_b):
        raise AreaWeldError(f"area-weld {weld_id!r} faces share original vertices; they are not two sheets")
    if len(ring_a) != len(ring_b):
        raise AreaWeldError(f"area-weld {weld_id!r} faces have different ring lengths")

    raw_pairs = _as_nonstring_sequence(declaration.get("vertex_pairs"), label=f"area-weld {weld_id!r} vertex_pairs")
    if len(raw_pairs) != len(ring_a):
        raise AreaWeldError(
            f"area-weld {weld_id!r} must pair every vertex of both complete faces "
            f"({len(ring_a)} pairs required)"
        )
    pairs: list[tuple[int, int]] = []
    for index, raw_pair in enumerate(raw_pairs):
        raw_pair = _as_nonstring_sequence(raw_pair, label=f"area-weld {weld_id!r} vertex_pairs[{index}]")
        if len(raw_pair) != 2:
            raise AreaWeldError(f"area-weld {weld_id!r} vertex_pairs[{index}] must have two ids")
        a = _resolve_identity(raw_pair[0], resolver=vertex_resolver, kind="vertex")
        b = _resolve_identity(raw_pair[1], resolver=vertex_resolver, kind="vertex")
        if a == b:
            raise AreaWeldError(f"area-weld {weld_id!r} cannot identify a vertex with itself")
        pairs.append((a, b))
    index_pairs = tuple(pairs)
    if {a for a, _b in index_pairs} != set(ring_a) or {b for _a, b in index_pairs} != set(ring_b):
        raise AreaWeldError(
            f"area-weld {weld_id!r} vertex_pairs must be a bijection over both complete face rings"
        )
    if len({a for a, _b in index_pairs}) != len(index_pairs) or len({b for _a, b in index_pairs}) != len(index_pairs):
        raise AreaWeldError(f"area-weld {weld_id!r} vertex_pairs must be bijective")

    coords = _all_coords3(fold)
    gaps = [math.dist(coords[a], coords[b]) for a, b in index_pairs]
    max_gap = max(gaps, default=0.0)
    if max_gap > coincidence_tolerance:
        raise AreaWeldError(
            f"area-weld {weld_id!r} has coincident-pair gap {max_gap:.12g} above tolerance "
            f"{coincidence_tolerance:.12g}; "
            "coordinates are never moved"
        )
    if not _cyclic_correspondence(ring_a, ring_b, index_pairs):
        raise AreaWeldError(f"area-weld {weld_id!r} vertex pairing breaks cyclic face-ring adjacency")

    triangles_a = _triangulation_signature(ring_a, coords, label=f"face_a {declaration['face_a']!r}")
    triangles_b = _triangulation_signature(ring_b, coords, label=f"face_b {declaration['face_b']!r}")
    mapping = dict(index_pairs)
    mapped_triangles_a = {tuple(sorted(mapping[vertex] for vertex in triangle)) for triangle in triangles_a}
    if mapped_triangles_a != triangles_b:
        raise AreaWeldError(
            f"area-weld {weld_id!r} has incompatible polygon triangulations; all corners would not tie "
            "the represented surface"
        )

    record = {
        "type": AREA_WELD_TYPE,
        "id": weld_id,
        "face_a": copy.deepcopy(declaration["face_a"]),
        "face_b": copy.deepcopy(declaration["face_b"]),
        "vertex_pairs": [list(copy.deepcopy(pair)) for pair in raw_pairs],
        "law": EXACT_NODE_IDENTIFICATION,
        "coincidence_tolerance": coincidence_tolerance,
    }
    return ValidatedAreaWeld(
        record=record,
        face_a_index=face_a_index,
        face_b_index=face_b_index,
        vertex_pairs_indices=index_pairs,
        max_gap=max_gap,
        coincidence_tolerance=coincidence_tolerance,
    )


def _resolve_legacy_pair(value: Any, *, vertex_resolver: dict[Any, int], label: str) -> tuple[int, int]:
    pair = _as_nonstring_sequence(value, label=label)
    if len(pair) != 2:
        raise AreaWeldError(f"{label} must contain exactly two vertex ids")

    def legacy_vertex(value: Any) -> int:
        # x_origami_design_weld_pairs historically stores original numeric
        # indices.  Those remain valid after this authoring layer materializes
        # v_<index> identities, and must not be rewritten merely for metadata.
        try:
            return _resolve_identity(value, resolver=vertex_resolver, kind="vertex")
        except AreaWeldError:
            return _index(value, label=label, limit=len(vertex_resolver))

    return (
        legacy_vertex(pair[0]),
        legacy_vertex(pair[1]),
    )


def _pair_key(pair: Iterable[int]) -> tuple[int, int]:
    a, b = tuple(int(value) for value in pair)
    return (a, b) if a < b else (b, a)


def _record_pair_key(record: Any, *, vertex_resolver: dict[Any, int]) -> frozenset[tuple[int, int]] | None:
    if not isinstance(record, dict) or record.get("type") != AREA_WELD_TYPE:
        return None
    raw_pairs = record.get("vertex_pairs")
    try:
        return frozenset(
            _pair_key(_resolve_legacy_pair(pair, vertex_resolver=vertex_resolver, label="weld_records vertex_pairs"))
            for pair in _as_nonstring_sequence(raw_pairs, label="weld_records vertex_pairs")
        )
    except AreaWeldError:
        return None


def validate_area_welds(
    fold: dict[str, Any], declarations: Sequence[Any], *, tolerance: float = 1.0e-9
) -> list[ValidatedAreaWeld]:
    """Validate explicit declarations without modifying ``fold``.

    The input must already carry stable ids.  :func:`author_area_welds` is the
    usual public entry point; it materializes legacy ids before calling here.
    """
    _as_nonstring_sequence(declarations, label="area-weld declarations")
    if _VERTEX_IDS_KEY not in fold or _FACE_IDS_KEY not in fold:
        raise AreaWeldError("stable vertex and face ids are required before validation")
    return [_validated_record(fold, declaration, tolerance=tolerance) for declaration in declarations]


def author_area_welds(
    fold: dict[str, Any], declarations: Sequence[Any], *, tolerance: float = 1.0e-9
) -> dict[str, Any]:
    """Return a copied FOLD with validated area records and exact-node pairs.

    Only stable-id metadata, ``x_origami_design_weld_pairs``, and the
    playground ``weld_records`` metadata are changed.  Existing raw pairs and
    records retain their ordering; newly implied physical pairs are appended
    only when absent (including reversed duplicates).
    """
    out = copy.deepcopy(fold)
    _ensure_stable_ids(out)
    validated = validate_area_welds(out, declarations, tolerance=tolerance)
    vertex_resolver = _id_resolver(out, ids_key=_VERTEX_IDS_KEY, label="vertex")

    raw_existing = copy.deepcopy(out.get(_WELD_PAIRS_KEY, out.get("weld_pairs", [])))
    raw_existing = list(_as_nonstring_sequence(raw_existing, label=_WELD_PAIRS_KEY))
    existing_pairs = {
        _pair_key(_resolve_legacy_pair(pair, vertex_resolver=vertex_resolver, label=_WELD_PAIRS_KEY))
        for pair in raw_existing
    }

    playground = out.get(_PLAYGROUND_KEY, {})
    if playground is None:
        playground = {}
    if not isinstance(playground, dict):
        raise AreaWeldError(f"{_PLAYGROUND_KEY} must be an object when present")
    playground = copy.deepcopy(playground)
    records = list(_as_nonstring_sequence(playground.get("weld_records", []), label="weld_records"))
    existing_ids = {
        record.get("id"): record
        for record in records
        if isinstance(record, dict) and isinstance(record.get("id"), str)
    }
    # Area records are semantic declarations, distinct from generic legacy
    # seams that may happen to contain the same raw physical pairs.  Raw pair
    # de-duplication remains global, but a requested face_a/face_b record must
    # either survive or conflict explicitly -- never vanish silently.
    existing_area_records = [
        (record, _record_pair_key(record, vertex_resolver=vertex_resolver))
        for record in records
        if isinstance(record, dict) and record.get("type") == AREA_WELD_TYPE
    ]
    new_physical_pairs: set[tuple[int, int]] = set()

    for item in validated:
        physical_pairs = frozenset(_pair_key(pair) for pair in item.vertex_pairs_indices)
        same_id = existing_ids.get(item.record["id"])
        if same_id is not None and same_id != item.record:
            raise AreaWeldError(f"area-weld id {item.record['id']!r} already exists with different content")
        same_physical = [record for record, key in existing_area_records if key == physical_pairs]
        if same_physical and any(record != item.record for record in same_physical):
            raise AreaWeldError(
                f"area-weld {item.record['id']!r} duplicates physical pairs with a different area annotation"
            )
        if same_id is None and not same_physical:
            records.append(item.record)
            existing_ids[item.record["id"]] = item.record
            existing_area_records.append((item.record, physical_pairs))
        for pair in item.vertex_pairs_indices:
            key = _pair_key(pair)
            if key not in existing_pairs:
                existing_pairs.add(key)
                new_physical_pairs.add(key)

    # Keep supplied legacy raw ordering untouched.  Pairs newly lowered from
    # area records have no material ordering, so use stable index order: an
    # unwelded source and its already-welded equivalent serialize identically.
    raw_existing.extend([left, right] for left, right in sorted(new_physical_pairs))

    out[_WELD_PAIRS_KEY] = raw_existing
    playground["weld_records"] = records
    out[_PLAYGROUND_KEY] = playground
    return out


def _load_declarations(path: Path) -> list[Any]:
    raw = json.loads(path.read_text())
    if isinstance(raw, dict):
        raw = raw.get("area_welds")
    return list(_as_nonstring_sequence(raw, label="declaration JSON (or declaration JSON.area_welds)"))


def _report(
    fold: dict[str, Any],
    *,
    source_input: dict[str, Any],
    source: Path,
    output_fold: Path,
    output_playground: Path,
    payload: dict[str, Any],
    source_model_equal: bool,
    roundtrip: dict[str, bool] | None,
    tolerance: float,
) -> dict[str, Any]:
    records = ((fold.get(_PLAYGROUND_KEY) or {}).get("weld_records") or [])
    area_records = [record for record in records if isinstance(record, dict) and record.get("type") == AREA_WELD_TYPE]
    return {
        "schema": "origami_design_area_weld_report_v1",
        "source_fold": str(source.resolve()),
        "output_fold": str(output_fold.resolve()),
        "output_playground": str(output_playground.resolve()),
        "coincidence_tolerance": tolerance,
        "area_weld_record_ids": [record["id"] for record in area_records],
        "area_weld_count": len(area_records),
        "weld_pair_count": len(fold.get(_WELD_PAIRS_KEY) or []),
        "topology": payload["topology"],
        "serialized_model_equal_to_input": source_model_equal,
        "fold_playground_fold_playground": roundtrip,
        "preserved": {
            "vertices_coords": fold.get("vertices_coords") == source_input.get("vertices_coords"),
            "faces_vertices": fold.get("faces_vertices") == source_input.get("faces_vertices"),
            "edges_vertices": fold.get("edges_vertices") == source_input.get("edges_vertices"),
            "edges_assignment": fold.get("edges_assignment") == source_input.get("edges_assignment"),
            "edges_foldAngle": fold.get("edges_foldAngle") == source_input.get("edges_foldAngle"),
            "anchors": (fold.get(_PLAYGROUND_KEY) or {}).get("anchors")
            == (source_input.get(_PLAYGROUND_KEY) or {}).get("anchors"),
        },
        "limitation": "Authoring is append/idempotent only; undo/delete is not implemented in this slice.",
        "law": EXACT_NODE_IDENTIFICATION,
    }


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("input", type=Path, help="input FOLD file")
    parser.add_argument("declarations", type=Path, help="area-weld declaration JSON")
    parser.add_argument("output_fold", type=Path, help="annotated output FOLD path")
    parser.add_argument("output_playground", type=Path, help="loadable playground_v1 JSON path")
    parser.add_argument("--tolerance", type=float, default=1.0e-9, help="maximum existing pair gap (default: 1e-9)")
    parser.add_argument("--name", default=None, help="playground name (default: output FOLD stem)")
    parser.add_argument("--report", type=Path, default=None, help="optional compact JSON evidence report")
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    fold = json.loads(args.input.read_text())
    declarations = _load_declarations(args.declarations)
    authored = author_area_welds(fold, declarations, tolerance=args.tolerance)
    # Imported lazily so fold_to_playground can validate authored area records
    # without a module cycle.
    from scripts.fold_to_playground import fold_to_playground

    source_payload = fold_to_playground(fold, name=f"{args.output_fold.stem}_input")
    payload = fold_to_playground(authored, name=args.name or args.output_fold.stem, source_path=str(args.output_fold))
    args.output_fold.write_text(json.dumps(authored, indent=2) + "\n")
    args.output_playground.write_text(json.dumps(payload, indent=2) + "\n")
    if args.report is not None:
        from scripts.playground_to_fold import playground_to_fold

        reexported = playground_to_fold(payload, name=f"{args.output_fold.stem}_roundtrip")
        reimported = fold_to_playground(reexported, name=f"{args.output_fold.stem}_roundtrip")
        roundtrip = {
            "serialized_model_equal": reimported["model"] == payload["model"],
            "original_faces_equal": reimported.get("faces_vertices") == payload.get("faces_vertices"),
            "original_face_ids_equal": reimported.get("x_origami_design_face_ids")
            == payload.get("x_origami_design_face_ids"),
            "rich_records_equal": reimported.get("weld_records") == payload.get("weld_records"),
        }
        args.report.write_text(
            json.dumps(
                _report(
                    authored,
                    source_input=fold,
                    source=args.input,
                    output_fold=args.output_fold,
                    output_playground=args.output_playground,
                    payload=payload,
                    source_model_equal=source_payload["model"] == payload["model"],
                    roundtrip=roundtrip,
                    tolerance=args.tolerance,
                ),
                indent=2,
            )
            + "\n"
        )
    print(
        f"wrote {args.output_fold} and {args.output_playground} "
        f"({len((authored.get(_PLAYGROUND_KEY) or {}).get('weld_records') or [])} records, "
        f"{len(authored.get(_WELD_PAIRS_KEY) or [])} exact-node pairs)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
