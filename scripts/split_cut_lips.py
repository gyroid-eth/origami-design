#!/usr/bin/env python3
"""Split cut ("C") edges of a playground_v1 payload into two boundary lips, like OS splitCuts.

Around each vertex, incident triangles are grouped by connectivity through NON-cut edges at that
vertex. Each extra group gets a coincident copy of the vertex. Every vertex reference (triangles,
bars, hinges, CP edges, nodes) is remapped; each cut edge becomes one boundary edge per side,
the zero-width lip form native kirigami models use and the CP validator accepts.

fold_to_playground applies this to every converted pattern, so FOLD/SVG/DXF/image imports with
cuts open them. Without it a cut is a shared segment that can only hinge, never open.

Contributed via feature/svg-crease-opacity-angle (@chisaki0522).

usage: python scripts/split_cut_lips.py <in.json> <out.json> [check]   (in place is fine)
"""
from __future__ import annotations

import json
import sys
from collections import defaultdict
from typing import Any


def split_cut_lips(doc: dict[str, Any]) -> dict[str, Any] | None:
    """Split cut edges of ``doc`` in place. Returns stats, or None when there is nothing to do.

    Only unwelded payloads whose model nodes are the original nodes (identity
    original_to_canonical) are handled; others are returned untouched (None).
    """
    model = doc["model"]
    tris = model["triangles"]
    n0 = int(model["node_count"])
    ek = lambda a, b: (a, b) if a < b else (b, a)  # noqa: E731
    cut = {ek(*e["canonical"]) for e in doc.get("edges", []) if e.get("assignment") == "C"}
    if not cut:
        return None
    if (len(model["positions0"]) != n0 or model.get("weld_pairs")
            or list(model.get("original_to_canonical") or range(n0)) != list(range(n0))):
        return None

    # --- group triangles around each vertex ------------------------------------------------
    vert_tris: dict[int, list[int]] = defaultdict(list)
    for t, tri in enumerate(tris):
        for v in tri:
            vert_tris[v].append(t)
    new_tris = [list(tri) for tri in tris]
    copies = {v: [v] for v in range(n0)}          # v -> [v, copy1, ...]
    positions0 = [list(p) for p in model["positions0"]]
    next_id = n0
    for v in range(n0):
        ts = vert_tris[v]
        parent = {t: t for t in ts}

        def find(x: int) -> int:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        by_other: dict[int, list[int]] = defaultdict(list)  # neighbour w -> triangles with edge v-w
        for t in ts:
            for w in tris[t]:
                if w != v:
                    by_other[w].append(t)
        for w, group in by_other.items():
            if ek(v, w) in cut:
                continue
            for t in group[1:]:
                parent[find(t)] = find(group[0])
        roots: list[int] = []
        for t in ts:
            r = find(t)
            if r not in roots:
                roots.append(r)
        for r in roots[1:]:
            nv = next_id
            next_id += 1
            copies[v].append(nv)
            positions0.append(list(model["positions0"][v]))
            for t in ts:
                if find(t) == r:
                    new_tris[t][tris[t].index(v)] = nv
    if next_id == n0:
        return None

    # --- remapping helpers -----------------------------------------------------------------
    tri_index = {tuple(sorted(tri)): t for t, tri in enumerate(tris)}

    def remap_face(face: list[int]) -> list[int]:
        t = tri_index[tuple(sorted(face))]
        return [new_tris[t][tris[t].index(x)] for x in face]

    pair_tris: dict[tuple[int, int], list[int]] = defaultdict(list)
    for t, tri in enumerate(tris):
        for i in range(3):
            pair_tris[ek(tri[i], tri[(i + 1) % 3])].append(t)

    def new_pairs(a: int, b: int) -> list[tuple[int, int]]:
        """New (a', b') realisations of original segment a-b, one per side, first-seen order."""
        out: list[tuple[int, int]] = []
        for t in pair_tris[ek(a, b)]:
            p = (new_tris[t][tris[t].index(a)], new_tris[t][tris[t].index(b)])
            if p not in out:
                out.append(p)
        return out

    # --- nodes (ids follow the source node's id) --------------------------------------------
    nodes = doc.get("nodes", [])
    node_ids = {int(n.get("original_index", k)): str(n.get("id", f"v_{k}")) for k, n in enumerate(nodes)}
    used_ids = set(node_ids.values())
    nodes_out = list(nodes)
    by_index = {int(n.get("original_index", k)): n for k, n in enumerate(nodes)}
    for v in range(n0):
        for k, c in enumerate(copies[v][1:], start=1):
            new_id = f"v_{c}" if f"v_{c}" not in used_ids else f"{node_ids.get(v, f'v_{v}')}~{k}"
            used_ids.add(new_id)
            node_ids[c] = new_id
            if v in by_index:
                node = dict(by_index[v], id=new_id, original_index=c, canonical_index=c)
                if "selectionId" in node:
                    node["selectionId"] = new_id
                nodes_out.append(node)
    nodes_out.sort(key=lambda n: n.get("original_index", 0))

    # --- CP edges ------------------------------------------------------------------------------
    edges_out: list[dict[str, Any]] = []
    edge_index_map: dict[int, list[int]] = {}
    next_edge_id = len(doc["edges"])
    existing_edge_ids = {str(e.get("id")) for e in doc["edges"]}
    for k, e in enumerate(doc["edges"]):
        a, b = e["canonical"]
        pairs = new_pairs(a, b) or [(a, b)]
        is_cut = ek(a, b) in cut
        edge_index_map[k] = []
        for s, (pa, pb) in enumerate(pairs):
            ne = dict(e)
            if s > 0:
                while f"e_{next_edge_id}" in existing_edge_ids:
                    next_edge_id += 1
                ne["id"] = f"e_{next_edge_id}"
                existing_edge_ids.add(ne["id"])
                if "selectionId" in ne:
                    ne["selectionId"] = ne["id"]
            ne["canonical"] = [pa, pb]
            ne["vertices"] = [node_ids.get(pa, f"v_{pa}"), node_ids.get(pb, f"v_{pb}")]
            if is_cut:
                ne["assignment"], ne["role"] = "B", "boundary"
                ne["is_simulation_hinge"] = False
                ne["is_manufacturing_crease"] = False
                ne["cut_lip"] = True
            edge_index_map[k].append(len(edges_out))
            edges_out.append(ne)

    # --- bars ------------------------------------------------------------------------------
    bars_out: list[dict[str, Any]] = []
    for bar in model["bars"]:
        pairs = new_pairs(bar["i"], bar["j"]) or [(bar["i"], bar["j"])]
        src = str(bar.get("source", ""))
        src_k = int(src.split(":")[1]) if src.startswith("fold_edge:") else None
        for s, (pa, pb) in enumerate(pairs):
            nb = dict(bar, i=pa, j=pb)
            if src_k is not None and src_k in edge_index_map:
                mapped = edge_index_map[src_k]
                nb["source"] = f"fold_edge:{mapped[min(s, len(mapped) - 1)]}"
            bars_out.append(nb)

    # --- hinges ----------------------------------------------------------------------------
    hinges_out: list[dict[str, Any]] = []
    for h in model["hinges"]:
        fa, fb = remap_face(h["face_a"]), remap_face(h["face_b"])
        shared = set(fa) & set(fb)
        edge = [next(c for c in copies[x] if c in shared) for x in h["edge"]]
        nh = dict(h, edge=edge, face_a=fa, face_b=fb)
        src = str(h.get("source", ""))
        if src.startswith("fold_edge:") and int(src.split(":")[1]) in edge_index_map:
            nh["source"] = f"fold_edge:{edge_index_map[int(src.split(':')[1])][0]}"
        hinges_out.append(nh)

    n1 = next_id
    model["node_count"] = n1
    model["positions0"] = positions0
    model["original_positions"] = [list(p) for p in positions0]
    model["original_to_canonical"] = list(range(n1))
    model["triangles"] = new_tris
    model["bars"] = bars_out
    model["hinges"] = hinges_out
    doc["nodes"], doc["edges"] = nodes_out, edges_out
    if isinstance(doc.get("topology"), dict):
        doc["topology"]["original_nodes"] = n1
        doc["topology"]["canonical_nodes"] = n1
    stats = {"split_vertices": n1 - n0, "cut_edges": len(cut),
             "method": "per-vertex triangle groups across non-cut edges (OS splitCuts)"}
    model.setdefault("metadata", {})["cut_split"] = stats
    return {**stats, "nodes_before": n0, "nodes_after": n1}


def main(argv: list[str]) -> int:
    in_path, dst = argv[1], argv[2]
    check_only = len(argv) > 3
    raw = open(in_path, encoding="utf8").read()
    fmt = next(((ea, nl) for ea in (True, False) for nl in ("", "\n")
                if json.dumps(json.loads(raw), ensure_ascii=ea) + nl == raw), (True, ""))
    doc = json.loads(raw)
    stats = split_cut_lips(doc)
    if stats is None:
        print(f"{in_path}: nothing to split")
        return 0
    print(f"{in_path}: nodes {stats['nodes_before']}->{stats['nodes_after']}, cut edges {stats['cut_edges']}")
    if not check_only:
        open(dst, "wb").write((json.dumps(doc, ensure_ascii=fmt[0]) + fmt[1]).encode("utf8"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
