#!/usr/bin/env python3
"""Midpoint-refine playground_v1 triangle bar-hinge models.

The primary target is the welded Kresling A/B analysis model exported by
playground/analyze_ab.  Each triangular facet is subdivided 1 -> 4.  Crease
hinges on original mesh edges are split into two children that preserve the
parent's per-unit-length stiffness; newly introduced intra-facet edges become
flat-rest facet-bend hinges with a configurable kb/kc ratio.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import shutil
import sys
from pathlib import Path
from typing import Any, Sequence

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.bar_hinge_static import signed_dihedral, wrapped_angle_diff  # noqa: E402

EPS = 1.0e-12


def edge_key(a: int, b: int) -> tuple[int, int]:
    if int(a) == int(b):
        raise ValueError("degenerate edge")
    a_i, b_i = int(a), int(b)
    return (a_i, b_i) if a_i < b_i else (b_i, a_i)


def edge_label(edge: Sequence[int]) -> str:
    a, b = edge_key(int(edge[0]), int(edge[1]))
    return f"{a},{b}"


def _norm(vec: np.ndarray) -> float:
    return float(np.linalg.norm(vec))


def _json_default(value: Any) -> Any:
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.floating):
        return float(value)
    if isinstance(value, np.ndarray):
        return value.tolist()
    raise TypeError(f"cannot serialize {type(value)!r}")


def _as_positions(raw: Any) -> np.ndarray:
    arr = np.asarray(raw, dtype=float)
    if arr.ndim == 1:
        if arr.size % 3:
            raise ValueError(f"flat position length is not divisible by 3: {arr.size}")
        arr = arr.reshape((-1, 3))
    if arr.ndim != 2 or arr.shape[1] != 3:
        raise ValueError(f"positions must be Nx3; got {arr.shape}")
    return arr


def _canonical_state_positions(raw: Any, source_model: dict[str, Any]) -> np.ndarray:
    positions = _as_positions(raw)
    node_count = int(source_model["node_count"])
    if positions.shape[0] == node_count:
        return positions.copy()
    original_to_canonical = [int(v) for v in source_model.get("original_to_canonical", [])]
    if positions.shape[0] != len(original_to_canonical):
        raise ValueError(
            f"state has {positions.shape[0]} nodes; expected {node_count} canonical "
            f"or {len(original_to_canonical)} original"
        )
    out = np.zeros((node_count, 3), dtype=float)
    counts = np.zeros(node_count, dtype=float)
    for original, canonical in enumerate(original_to_canonical):
        out[canonical] += positions[original]
        counts[canonical] += 1.0
    counts[counts == 0.0] = 1.0
    return out / counts[:, None]


def _edge_to_faces(triangles: Sequence[Sequence[int]]) -> dict[tuple[int, int], list[int]]:
    out: dict[tuple[int, int], list[int]] = {}
    for face_index, tri in enumerate(triangles):
        a, b, c = [int(v) for v in tri]
        for u, v in ((a, b), (b, c), (c, a)):
            out.setdefault(edge_key(u, v), []).append(face_index)
    return out


def _bar_map(source_model: dict[str, Any]) -> dict[tuple[int, int], dict[str, Any]]:
    return {edge_key(bar["i"], bar["j"]): dict(bar) for bar in source_model.get("bars", [])}


def _hinge_map(source_model: dict[str, Any]) -> dict[tuple[int, int], dict[str, Any]]:
    return {edge_key(*hinge["edge"]): dict(hinge) for hinge in source_model.get("hinges", [])}


def _median_positive(values: Sequence[float], fallback: float) -> float:
    clean = [float(v) for v in values if math.isfinite(float(v)) and float(v) > EPS]
    if not clean:
        return float(fallback)
    return float(np.median(np.asarray(clean, dtype=float)))


def _child_face_for_parent(
    child_face_indices: Sequence[int],
    refined_triangles: Sequence[Sequence[int]],
    parent_face_index_by_child: Sequence[int],
    parent_face: Sequence[int],
) -> tuple[int, int, int] | None:
    wanted = {int(v) for v in parent_face}
    for child_index in child_face_indices:
        child_parent = int(parent_face_index_by_child[int(child_index)])
        # parent_face_index_by_child is faster for the common path, but the set
        # fallback keeps this robust when input faces have identical node sets.
        if child_parent >= 0:
            tri = tuple(int(v) for v in refined_triangles[int(child_index)])
            # A child face's vertices are not a subset of the parent original
            # vertices because it includes midpoints, so return the match by
            # parent index only after the caller has selected candidates.
            return tri
        if {int(v) for v in refined_triangles[int(child_index)]}.issubset(wanted):
            return tuple(int(v) for v in refined_triangles[int(child_index)])
    return None


def map_positions(source_positions: np.ndarray, midpoint_of_edge: dict[tuple[int, int], int]) -> np.ndarray:
    out = np.zeros((len(source_positions) + len(midpoint_of_edge), 3), dtype=float)
    out[: len(source_positions)] = source_positions
    for (a, b), mid in midpoint_of_edge.items():
        out[int(mid)] = 0.5 * (source_positions[int(a)] + source_positions[int(b)])
    return out


def staggered_sector_alphas(t: float, sector_count: int, *, lag: float = 0.4, lead: int = 0) -> list[float]:
    if sector_count <= 0:
        raise ValueError("sector_count must be positive")
    if not math.isfinite(float(lag)) or not 0.0 <= float(lag) < 1.0:
        raise ValueError("lag must satisfy 0 <= lag < 1")
    t = min(1.0, max(0.0, float(t)))
    if t <= 0.0:
        return [0.0] * sector_count
    if t >= 1.0:
        return [1.0] * sector_count
    if sector_count == 1:
        return [t]

    width = max(1.0e-12, 1.0 - float(lag))
    step = float(lag) / float(sector_count - 1)
    alphas: list[float] = []
    for sector in range(sector_count):
        order = (sector - int(lead)) % sector_count
        start = float(order) * step
        alphas.append(float(min(1.0, max(0.0, (t - start) / width))))
    return alphas


def _anchor_nodes(payload: dict[str, Any]) -> set[int]:
    anchors: set[int] = set()
    for anchor in payload.get("anchors", []):
        if not isinstance(anchor, dict):
            continue
        if "node" in anchor:
            anchors.add(int(anchor["node"]))
        for node in anchor.get("nodes", []):
            anchors.add(int(node))
    return anchors


def _load_positions_direct(path: Path) -> np.ndarray:
    payload = json.loads(path.read_text())
    raw = payload.get("positions", payload.get("canonical_positions", payload)) if isinstance(payload, dict) else payload
    return _as_positions(raw)


def make_staggered_band(
    *,
    payload: dict[str, Any],
    refined: dict[str, Any],
    state_a: np.ndarray,
    state_b: np.ndarray,
    image_count: int = 17,
    lag: float = 0.4,
    lead: int = 0,
) -> list[dict[str, Any]]:
    if image_count < 2:
        raise ValueError("image_count must be at least 2")
    refined_node_count = int(refined["model"]["node_count"])
    if state_a.shape != (refined_node_count, 3) or state_b.shape != (refined_node_count, 3):
        raise ValueError(
            f"state shapes must both be ({refined_node_count}, 3); got {state_a.shape} and {state_b.shape}"
        )

    source_node_count = int(refined["topology"].get("source_canonical_nodes", payload["model"]["node_count"]))
    anchors = _anchor_nodes(payload)
    sector_nodes = [node for node in range(source_node_count) if node not in anchors]
    if not sector_nodes:
        raise ValueError("could not infer sector nodes from source model anchors")
    sector_of = {node: index for index, node in enumerate(sector_nodes)}
    midpoint_edges_by_node = {
        int(value): tuple(int(part) for part in label.split(","))
        for label, value in refined["model"]["metadata"]["midpoint_of_edges"].items()
    }

    def node_alpha(node: int, t: float, alphas: Sequence[float]) -> float:
        if node in sector_of:
            return float(alphas[sector_of[node]])
        endpoints = midpoint_edges_by_node.get(node)
        if endpoints is not None:
            values = [float(alphas[sector_of[endpoint]]) for endpoint in endpoints if endpoint in sector_of]
            if values:
                return float(sum(values) / len(values))
        return float(t)

    rows: list[dict[str, Any]] = []
    for index in range(image_count):
        t = float(index) / float(image_count - 1)
        alphas = staggered_sector_alphas(t, len(sector_nodes), lag=lag, lead=lead)
        if index == 0:
            positions = state_a.copy()
        elif index == image_count - 1:
            positions = state_b.copy()
        else:
            positions = state_a.copy()
            for node in range(refined_node_count):
                alpha = node_alpha(node, t, alphas)
                positions[node] = (1.0 - alpha) * state_a[node] + alpha * state_b[node]
        rows.append(
            {
                "schema": "refined_staggered_sector_band_state_v1",
                "state_index": int(index),
                "image_count": int(image_count),
                "t": float(t),
                "lag": float(lag),
                "lead_sector": int(lead) % len(sector_nodes),
                "sector_nodes": [int(node) for node in sector_nodes],
                "sector_alphas": [float(v) for v in alphas],
                "positions": positions.tolist(),
            }
        )
    return rows


def refine_payload(
    payload: dict[str, Any],
    *,
    facet_kb_kc: float = 10.0,
    internal_bar_ea_scale: float = 0.1,
) -> tuple[dict[str, Any], dict[str, Any]]:
    if payload.get("schema") != "origami_design_playground_v1" or "model" not in payload:
        raise ValueError("expected origami_design_playground_v1 JSON with model block")
    if not math.isfinite(float(facet_kb_kc)) or float(facet_kb_kc) <= 0.0:
        raise ValueError("--facet-kb-kc must be positive")
    if not math.isfinite(float(internal_bar_ea_scale)) or float(internal_bar_ea_scale) < 0.0:
        raise ValueError("--internal-bar-ea-scale must be non-negative")

    source = payload["model"]
    positions0 = _as_positions(source["positions0"])
    source_triangles = [tuple(int(v) for v in tri) for tri in source["triangles"]]
    bars_by_parent = _bar_map(source)
    hinges_by_parent = _hinge_map(source)

    midpoint_of_edge: dict[tuple[int, int], int] = {}
    refined_positions = [positions0[i].copy() for i in range(len(positions0))]

    def midpoint(a: int, b: int) -> int:
        key = edge_key(a, b)
        if key not in midpoint_of_edge:
            midpoint_of_edge[key] = len(refined_positions)
            refined_positions.append(0.5 * (positions0[key[0]] + positions0[key[1]]))
        return midpoint_of_edge[key]

    refined_triangles: list[tuple[int, int, int]] = []
    parent_face_index_by_child: list[int] = []
    child_edge_parent: dict[tuple[int, int], tuple[int, int]] = {}
    parent_faces_by_index: dict[int, tuple[int, int, int]] = {}

    for parent_index, (a, b, c) in enumerate(source_triangles):
        parent_faces_by_index[parent_index] = (a, b, c)
        ab = midpoint(a, b)
        bc = midpoint(b, c)
        ca = midpoint(c, a)
        for u, v, mid in ((a, b, ab), (b, c, bc), (c, a, ca)):
            parent = edge_key(u, v)
            child_edge_parent[edge_key(u, mid)] = parent
            child_edge_parent[edge_key(mid, v)] = parent
        children = (
            (a, ab, ca),
            (ab, b, bc),
            (ca, bc, c),
            (ab, bc, ca),
        )
        for child in children:
            refined_triangles.append(tuple(int(v) for v in child))
            parent_face_index_by_child.append(parent_index)

    refined_points = np.asarray(refined_positions, dtype=float)
    refined_edge_faces = _edge_to_faces(refined_triangles)
    source_edge_faces = _edge_to_faces(source_triangles)
    source_hash = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

    axial_ea = _median_positive(
        [float(bar["stiffness"]) * float(bar["length0"]) for bar in source.get("bars", [])],
        fallback=float(payload.get("stiffness", {}).get("axial", 1.0) or 1.0),
    )
    crease_unit = _median_positive(
        [
            float(hinge["stiffness"]) / max(_norm(positions0[int(edge_key(*hinge["edge"])[1])] - positions0[int(edge_key(*hinge["edge"])[0])]), EPS)
            for hinge in source.get("hinges", [])
            if str(hinge.get("kind")) == "crease"
        ],
        fallback=float(payload.get("stiffness", {}).get("crease", 1.0) or 1.0),
    )
    facet_unit = float(facet_kb_kc) * crease_unit

    bars: list[dict[str, Any]] = []
    for key in sorted(refined_edge_faces):
        a, b = key
        length0 = _norm(refined_points[b] - refined_points[a])
        if length0 <= EPS:
            continue
        parent_key = child_edge_parent.get(key)
        if parent_key is not None and parent_key in bars_by_parent:
            parent_bar = bars_by_parent[parent_key]
            ea = float(parent_bar["stiffness"]) * float(parent_bar["length0"])
            source_label = f"refined_child:{parent_bar.get('source', edge_label(parent_key))}"
        else:
            # Intra-facet midpoint bars regularize in-plane panel modes. They
            # must be weaker than original boundary/crease children; full EA
            # double-counts affine panel stretching and fails the coarse-mesh
            # positive control.
            if float(internal_bar_ea_scale) <= 0.0:
                continue
            ea = axial_ea * float(internal_bar_ea_scale)
            source_label = "refined_internal_panel_bar"
        bars.append(
            {
                "i": int(a),
                "j": int(b),
                "length0": float(length0),
                "stiffness": float(ea / length0),
                "source": source_label,
            }
        )

    def child_face_on_parent(edge_faces: Sequence[int], parent_face: Sequence[int]) -> tuple[int, int, int] | None:
        parent_set = {int(v) for v in parent_face}
        matching_parent_indices = [
            index for index, face in parent_faces_by_index.items() if {int(v) for v in face} == parent_set
        ]
        for face_index in edge_faces:
            if int(parent_face_index_by_child[int(face_index)]) in matching_parent_indices:
                return tuple(int(v) for v in refined_triangles[int(face_index)])
        return _child_face_for_parent(edge_faces, refined_triangles, parent_face_index_by_child, parent_face)

    hinges: list[dict[str, Any]] = []
    parent_hinge_children: list[dict[str, Any]] = []
    children_by_parent_hinge: dict[tuple[int, int], list[dict[str, Any]]] = {key: [] for key in hinges_by_parent}

    for key in sorted(refined_edge_faces):
        adjacent = refined_edge_faces[key]
        if len(adjacent) != 2:
            continue
        length = _norm(refined_points[key[1]] - refined_points[key[0]])
        if length <= EPS:
            continue
        parent_key = child_edge_parent.get(key)
        if parent_key is not None and parent_key in hinges_by_parent:
            parent_hinge = hinges_by_parent[parent_key]
            face_a = child_face_on_parent(adjacent, parent_hinge["face_a"])
            face_b = child_face_on_parent(adjacent, parent_hinge["face_b"])
            if face_a is None or face_b is None or face_a == face_b:
                face_a = tuple(int(v) for v in refined_triangles[adjacent[0]])
                face_b = tuple(int(v) for v in refined_triangles[adjacent[1]])
            parent_theta = signed_dihedral(
                positions0,
                tuple(int(v) for v in parent_hinge["face_a"]),
                tuple(int(v) for v in parent_hinge["face_b"]),
                tuple(int(v) for v in parent_hinge["edge"]),
            )
            theta = signed_dihedral(refined_points, face_a, face_b, key)
            swapped_theta = signed_dihedral(refined_points, face_b, face_a, key)
            if abs(wrapped_angle_diff(theta, parent_theta)) > abs(wrapped_angle_diff(swapped_theta, parent_theta)):
                face_a, face_b = face_b, face_a
                theta = swapped_theta
            parent_length = _norm(positions0[parent_key[1]] - positions0[parent_key[0]])
            parent_unit = float(parent_hinge["stiffness"]) / max(parent_length, EPS)
            hinge = {
                "edge": [int(key[0]), int(key[1])],
                "face_a": [int(v) for v in face_a],
                "face_b": [int(v) for v in face_b],
                "rest_angle": float(parent_hinge["rest_angle"]),
                "stiffness": float(parent_unit * length),
                "kind": str(parent_hinge["kind"]),
                "assignment": str(parent_hinge["assignment"]),
                "source": f"refined_child:{parent_hinge.get('source', edge_label(parent_key))}",
            }
            if abs(wrapped_angle_diff(theta, float(parent_hinge["rest_angle"]))) > 1.0e-8:
                raise ValueError(
                    f"child crease {key} did not inherit parent rest angle {parent_key}: "
                    f"theta={theta} rest={parent_hinge['rest_angle']}"
                )
            hinges.append(hinge)
            children_by_parent_hinge[parent_key].append(hinge)
        elif parent_key is None:
            face_a = tuple(int(v) for v in refined_triangles[adjacent[0]])
            face_b = tuple(int(v) for v in refined_triangles[adjacent[1]])
            hinges.append(
                {
                    "edge": [int(key[0]), int(key[1])],
                    "face_a": [int(v) for v in face_a],
                    "face_b": [int(v) for v in face_b],
                    "rest_angle": 0.0,
                    "stiffness": float(facet_unit * length),
                    "kind": "facet_bend",
                    "assignment": "F",
                    "source": "refined_facet_hinge",
                }
            )

    for parent_key, children in sorted(children_by_parent_hinge.items()):
        if not children:
            continue
        parent_hinge = hinges_by_parent[parent_key]
        parent_hinge_children.append(
            {
                "parent_edge": [int(parent_key[0]), int(parent_key[1])],
                "parent_stiffness": float(parent_hinge["stiffness"]),
                "children": [child["edge"] for child in children],
                "child_stiffness_sum": float(sum(float(child["stiffness"]) for child in children)),
            }
        )

    stiffness = copy.deepcopy(payload.get("stiffness", {}))
    stiffness["axial"] = float(axial_ea)
    stiffness["crease"] = float(crease_unit)
    stiffness["facet"] = float(facet_unit)
    stiffness["refined_facet_kb_kc"] = float(facet_kb_kc)

    anchors = copy.deepcopy(payload.get("anchors", []))
    current_state = copy.deepcopy(payload.get("current_state", {}))
    current_state.update(
        {
            "schema": "playground_current_state_v1",
            "positions": refined_points.tolist(),
            "rest_angle_scale": float(payload.get("rest_angle_scale", 1.0) or 1.0),
            "fold_progress": float(payload.get("fold_progress", payload.get("default_progress", 1.0)) or 1.0),
            "stiffness": {"axial": float(axial_ea), "crease": float(crease_unit), "facet": float(facet_unit)},
            "anchors": anchors,
            "userAnchors": [
                {"node": int(anchor.get("node", anchor.get("nodes", [0])[0])), "axes": anchor.get("axes", [1, 1, 1])}
                for anchor in anchors
                if isinstance(anchor, dict)
            ],
        }
    )
    for stale_key in ("per_edge", "hinges", "energy", "max_face_strain_deg"):
        current_state.pop(stale_key, None)

    edge_hinge_kind = {edge_label(hinge["edge"]): hinge for hinge in hinges}
    nodes = [
        {
            "id": f"v_ref_{index}",
            "original_index": int(index),
            "canonical_index": int(index),
            "rest3d": [float(v) for v in refined_points[index]],
        }
        for index in range(len(refined_points))
    ]
    edges = []
    for index, bar in enumerate(bars):
        key_label = edge_label([bar["i"], bar["j"]])
        hinge = edge_hinge_kind.get(key_label)
        role = "facet" if hinge and hinge["kind"] == "facet_bend" else "crease" if hinge else "boundary"
        assignment = hinge["assignment"] if hinge else "B"
        edges.append(
            {
                "id": f"e_ref_{index}",
                "vertices": [nodes[int(bar["i"])]["id"], nodes[int(bar["j"])]["id"]],
                "canonical": [int(bar["i"]), int(bar["j"])],
                "assignment": assignment,
                "role": role,
                "is_manufacturing_crease": bool(role == "crease"),
                "is_simulation_hinge": bool(hinge),
                "canonical_id": f"canonical-edge:{key_label}",
            }
        )

    refined_model = {
        "node_count": int(len(refined_points)),
        "positions0": refined_points.tolist(),
        "original_positions": refined_points.tolist(),
        "original_to_canonical": list(range(len(refined_points))),
        "bars": bars,
        "hinges": hinges,
        "triangles": [[int(v) for v in tri] for tri in refined_triangles],
        "weld_pairs": [],
        "preweld_gaps": [],
        "metadata": {
            **copy.deepcopy(source.get("metadata", {})),
            "source": "refine_model.py:L1_midpoint",
            "source_model_hash": source_hash,
            "refinement_level": 1,
            "facet_kb_kc": float(facet_kb_kc),
            "axial_EA": float(axial_ea),
            "crease_unit_stiffness": float(crease_unit),
            "facet_unit_stiffness": float(facet_unit),
            "internal_bar_ea_scale": float(internal_bar_ea_scale),
            "midpoint_of_edges": {edge_label(key): int(value) for key, value in midpoint_of_edge.items()},
            "parent_hinge_children": parent_hinge_children,
        },
    }

    out = copy.deepcopy(payload)
    out["name"] = f"{payload.get('name', 'model')}_refined_L1_kbkc{facet_kb_kc:g}"
    out["description"] = (
        f"L1 midpoint subdivision of {payload.get('name', 'model')} with facet kb/kc={facet_kb_kc:g}."
    )
    out["generator"] = "scripts/refine_model.py"
    out["stiffness"] = stiffness
    out["topology"] = {
        **copy.deepcopy(payload.get("topology", {})),
        "canonical_nodes": int(len(refined_points)),
        "original_nodes": int(len(refined_points)),
        "refinement_level": 1,
        "source_canonical_nodes": int(source["node_count"]),
        "source_triangles": int(len(source_triangles)),
        "facet_kb_kc": float(facet_kb_kc),
    }
    out["x_folded_embedding"] = refined_points.tolist()
    out["faces_vertices"] = [[int(v) for v in tri] for tri in refined_triangles]
    out["model"] = refined_model
    out["hinge_roles"] = [str(hinge["kind"]) for hinge in hinges]
    out["hingeResiduals"] = []
    out["totalEnergy"] = 0.0
    out["nodes"] = nodes
    out["edges"] = edges
    out["anchors"] = anchors
    out["current_state"] = current_state
    out["rest_angle_scale"] = 1.0
    out["fold_progress"] = float(payload.get("fold_progress", payload.get("default_progress", 1.0)) or 1.0)
    out["provenance"] = {
        **copy.deepcopy(payload.get("provenance", {})),
        "refined_from": payload.get("name", "model"),
        "refinement": "L1 midpoint 1-to-4 triangles",
        "source_model_hash": source_hash,
    }

    info = {
        "source_counts": {
            "nodes": int(source["node_count"]),
            "edges": int(len(source_edge_faces)),
            "triangles": int(len(source_triangles)),
            "bars": int(len(source.get("bars", []))),
            "hinges": int(len(source.get("hinges", []))),
        },
        "refined_counts": {
            "nodes": int(len(refined_points)),
            "edges": int(len(refined_edge_faces)),
            "triangles": int(len(refined_triangles)),
            "bars": int(len(bars)),
            "hinges": int(len(hinges)),
            "crease_hinges": int(sum(1 for h in hinges if h["kind"] == "crease")),
            "facet_hinges": int(sum(1 for h in hinges if h["kind"] == "facet_bend")),
        },
        "midpoint_of_edge": {edge_label(key): int(value) for key, value in midpoint_of_edge.items()},
        "source_model_hash": source_hash,
        "facet_kb_kc": float(facet_kb_kc),
        "internal_bar_ea_scale": float(internal_bar_ea_scale),
    }
    return out, info


def load_state_positions(path: Path, source_model: dict[str, Any]) -> np.ndarray:
    payload = json.loads(path.read_text())
    raw = payload.get("positions", payload.get("canonical_positions", payload)) if isinstance(payload, dict) else payload
    return _canonical_state_positions(raw, source_model)


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, default=_json_default) + "\n")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True, help="Source playground_v1 model.json")
    parser.add_argument("--out-model", type=Path, default=None, help="Output refined model.json")
    parser.add_argument("--facet-kb-kc", type=float, default=10.0, help="Facet hinge per-unit stiffness ratio to crease kc")
    parser.add_argument(
        "--internal-bar-ea-scale",
        type=float,
        default=0.1,
        help="EA multiplier for new intra-facet midpoint bars (original-edge children keep parent EA)",
    )
    parser.add_argument("--map-state", type=Path, default=None, help="Source state JSON to midpoint-map")
    parser.add_argument("--out-state", type=Path, default=None, help="Output mapped state JSON")
    parser.add_argument("--state-a", type=Path, default=None, help="Refined state A for staggered band generation")
    parser.add_argument("--state-b", type=Path, default=None, help="Refined state B for staggered band generation")
    parser.add_argument("--make-staggered-band", type=Path, default=None, help="Output directory for a sector-staggered band")
    parser.add_argument("--band-count", type=int, default=17, help="Number of state_*.json images for --make-staggered-band")
    parser.add_argument("--stagger-lag", type=float, default=0.4, help="Fraction of the path over which sector starts are staggered")
    parser.add_argument("--stagger-lead", type=int, default=0, help="Sector index that starts the staggered wave")
    parser.add_argument("--copy-source-to", type=Path, default=None, help="Copy source model to this path before writing outputs")
    parser.add_argument("--manifest", type=Path, default=None, help="Optional manifest JSON output")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    payload = json.loads(args.model.read_text())
    refined, info = refine_payload(
        payload,
        facet_kb_kc=args.facet_kb_kc,
        internal_bar_ea_scale=args.internal_bar_ea_scale,
    )

    if args.copy_source_to is not None:
        args.copy_source_to.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(args.model, args.copy_source_to)

    if args.out_model is not None:
        write_json(args.out_model, refined)

    if args.map_state is not None:
        if args.out_state is None:
            raise SystemExit("--out-state is required with --map-state")
        source_positions = load_state_positions(args.map_state, payload["model"])
        midpoint_lookup = {
            tuple(int(part) for part in key.split(",")): int(value)
            for key, value in refined["model"]["metadata"]["midpoint_of_edges"].items()
        }
        mapped = map_positions(source_positions, midpoint_lookup)
        state_payload = {
            "schema": "refined_state_v1",
            "source_state": str(args.map_state),
            "source_model": str(args.model),
            "refinement_level": 1,
            "facet_kb_kc": float(args.facet_kb_kc),
            "internal_bar_ea_scale": float(args.internal_bar_ea_scale),
            "positions": mapped.tolist(),
        }
        write_json(args.out_state, state_payload)

    if args.make_staggered_band is not None:
        if args.state_a is None or args.state_b is None:
            raise SystemExit("--state-a and --state-b are required with --make-staggered-band")
        band = make_staggered_band(
            payload=payload,
            refined=refined,
            state_a=_load_positions_direct(args.state_a),
            state_b=_load_positions_direct(args.state_b),
            image_count=args.band_count,
            lag=args.stagger_lag,
            lead=args.stagger_lead,
        )
        args.make_staggered_band.mkdir(parents=True, exist_ok=True)
        for row in band:
            write_json(args.make_staggered_band / f"state_{int(row['state_index']):04d}.json", row)
        write_json(
            args.make_staggered_band / "manifest.json",
            {
                "schema": "refined_staggered_sector_band_manifest_v1",
                "source_model": str(args.model),
                "state_a": str(args.state_a),
                "state_b": str(args.state_b),
                "facet_kb_kc": float(args.facet_kb_kc),
                "internal_bar_ea_scale": float(args.internal_bar_ea_scale),
                "band_count": int(args.band_count),
                "stagger_lag": float(args.stagger_lag),
                "stagger_lead": int(args.stagger_lead),
                "sector_nodes": band[0]["sector_nodes"],
                "schedule": "alpha_i(t)=clamp((t - order_i*lag/(N-1))/(1-lag), 0, 1)",
            },
        )

    if args.manifest is not None:
        write_json(args.manifest, info)

    if args.out_model is None and args.map_state is None and args.make_staggered_band is None and args.manifest is None:
        print(json.dumps(info, indent=2, default=_json_default))


if __name__ == "__main__":
    main()
