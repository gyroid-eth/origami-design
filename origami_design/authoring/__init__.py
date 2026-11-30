from __future__ import annotations

import hashlib
import inspect
import json
import math
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Sequence

import numpy as np

from origami_design.diagnostics import run_diagnostics, topology_integrity
from origami_design.model import Design, Edge, Face, Vertex, default_materials
from origami_design.operators import add_beta_defect, make_miura_sheet
from origami_design.authoring.geometry import (
    affine_3x3,
    apply_affine,
    as_point,
    mirror,
    point_in_polygon,
    project_to_segment,
    rotation,
    scaling,
    segment_intersection,
    translate,
)

ASSIGNMENTS = {"M", "V", "B", "F"}
EPS = 1.0e-9


class AuthoringError(ValueError):
    """Raised when an authoring operator would return an invalid design."""


class InvariantError(AssertionError):
    """Raised when a design violates the authoring-loop invariants."""


@dataclass(frozen=True)
class BarHingeFixture:
    """Thin wrapper for non-typed bar-hinge fixtures used by authoring components."""

    name: str
    payload: dict[str, Any]
    metadata: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {"kind": "bar_hinge_fixture", "name": self.name, "payload": self.payload, "metadata": self.metadata}


def canonical_design_hash(design: Design | BarHingeFixture | dict[str, Any]) -> str:
    """Return a stable hash of a design-like object for ledger provenance."""

    if isinstance(design, Design):
        payload = design.to_dict()
    elif isinstance(design, BarHingeFixture):
        payload = design.to_dict()
    else:
        payload = design
    blob = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def rectangular_sheet(*, width: float = 1.0, height: float = 1.0, design_id: str = "rect_sheet") -> Design:
    """Create a single-face rectangular sheet for direct authoring tests and examples."""

    vertices = [
        Vertex("v_000", (0.0, 0.0)),
        Vertex("v_001", (float(width), 0.0)),
        Vertex("v_002", (float(width), float(height))),
        Vertex("v_003", (0.0, float(height))),
    ]
    edges = [
        Edge("e_000", ("v_000", "v_001"), "B", 0.0, "boundary_or_cut", False, False, None, None),
        Edge("e_001", ("v_001", "v_002"), "B", 0.0, "boundary_or_cut", False, False, None, None),
        Edge("e_002", ("v_002", "v_003"), "B", 0.0, "boundary_or_cut", False, False, None, None),
        Edge("e_003", ("v_003", "v_000"), "B", 0.0, "boundary_or_cut", False, False, None, None),
    ]
    faces = [Face("f_000", ["v_000", "v_001", "v_002", "v_003"])]
    area = float(width) * float(height)
    return Design(
        design_id=design_id,
        title="Rectangular authoring sheet",
        units="mm",
        source={"created_by": "authoring", "base_pattern": {"type": "RectangularSheet", "params": {"width": width, "height": height}}},
        vertices=vertices,
        edges=edges,
        faces=faces,
        semantics={"regions": [], "defects": [], "selections": []},
        topology={"weld_pairs": [], "sheet_area": area},
        materials=default_materials(),
        operators=[{"op": "rectangular_sheet", "params": {"width": width, "height": height}}],
    )


def add_vertex(design: Design, xy: Sequence[float]) -> Design:
    """Place one development vertex with deterministic id allocation."""

    out = design.copy()
    parent_hash = canonical_design_hash(design)
    point = _point(xy)
    if _find_vertex_at(out, point, tol=EPS) is not None:
        raise AuthoringError(f"vertex already exists at {point.tolist()}")

    split_edge_id: str | None = None
    coords = _coords(out)
    for edge in out.edges:
        a = coords[edge.vertices[0]]
        b = coords[edge.vertices[1]]
        t, distance = project_to_segment(point, a, b, tol=EPS)
        if distance <= EPS and EPS < t < 1.0 - EPS:
            split_edge_id = edge.id
            break

    vertex_id = _next_id((vertex.id for vertex in out.vertices), "v")
    out.vertices.append(Vertex(vertex_id, (float(point[0]), float(point[1]))))
    touched_edges: set[str] = set()
    touched_faces: set[str] = set()
    if split_edge_id is not None:
        touched_edges.add(split_edge_id)
        _split_edge_at_vertex(out, split_edge_id, vertex_id)
    else:
        # An interior point is made part of the planar subdivision immediately,
        # so later connect() calls stay topology-valid rather than carrying
        # dangling construction state.
        containing = _containing_face(out, point)
        if containing is not None:
            face = out.faces[out.faces.index(containing)]
            old_vertices = list(face.vertices)
            face.vertices = [old_vertices[0], old_vertices[1], vertex_id]
            touched_faces.add(face.id)
            for index in range(1, len(old_vertices)):
                a_id = old_vertices[index]
                b_id = old_vertices[(index + 1) % len(old_vertices)]
                new_face_id = _next_id((row.id for row in out.faces), "f")
                out.faces.append(Face(new_face_id, [a_id, b_id, vertex_id], role=face.role, meta=deepcopy(face.meta)))
                touched_faces.add(new_face_id)
            for existing_id in old_vertices:
                if _edge_by_key(out, existing_id, vertex_id) is None:
                    touched_edges.add(_append_edge(out, existing_id, vertex_id, "F"))

    out.operators.append(
        {
            "op": "add_vertex",
            "params": {"xy": [float(point[0]), float(point[1])], "vertex_id": vertex_id},
            "parent_hash": parent_hash,
        }
    )
    assert_authoring_invariants(out, previous=design, touched_vertices={vertex_id}, touched_edges=touched_edges, touched_faces=touched_faces)
    return out


def connect(design: Design, v1_id: str, v2_id: str, assignment: str) -> Design:
    """Connect two existing vertices without crossing repair; crossings raise AuthoringError."""

    if assignment not in ASSIGNMENTS:
        raise AuthoringError(f"assignment must be one of {sorted(ASSIGNMENTS)}, got {assignment!r}")
    if v1_id == v2_id:
        raise AuthoringError("connect needs two distinct vertices")
    out = design.copy()
    out.vertex(v1_id)
    out.vertex(v2_id)
    parent_hash = canonical_design_hash(design)
    coords = _coords(out)
    p1 = coords[v1_id]
    p2 = coords[v2_id]
    for edge in out.edges:
        if set(edge.vertices) & {v1_id, v2_id}:
            continue
        a = coords[edge.vertices[0]]
        b = coords[edge.vertices[1]]
        hit = segment_intersection(p1, p2, a, b, tol=EPS)
        if hit is not None:
            raise AuthoringError(f"connect({v1_id}, {v2_id}) crosses existing edge {edge.id}")

    touched_edges: set[str] = set()
    touched_faces: set[str] = set()
    existing = _edge_by_key(out, v1_id, v2_id)
    if existing is None:
        edge_id = _append_edge(out, v1_id, v2_id, assignment)
        touched_edges.add(edge_id)
        touched_faces.update(_split_faces_by_chord(out, v1_id, v2_id))
    else:
        existing.assignment = assignment
        existing.target_fold_angle_deg = _default_target(assignment)
        existing.role = _role_for_assignment(assignment)
        existing.is_manufacturing_crease = assignment in {"M", "V"}
        existing.is_simulation_hinge = assignment in {"M", "V", "F"}
        touched_edges.add(existing.id)
    out.operators.append(
        {
            "op": "connect",
            "params": {"v1_id": v1_id, "v2_id": v2_id, "assignment": assignment},
            "parent_hash": parent_hash,
        }
    )
    assert_authoring_invariants(out, previous=design, touched_edges=touched_edges, touched_faces=touched_faces)
    return out


def add_crease(
    design: Design,
    p1_xy: Sequence[float],
    p2_xy: Sequence[float],
    assignment: str,
    *,
    snap_tol: float = 1.0e-6,
) -> Design:
    """Add one crease segment in development coordinates, splitting crossings.

    Existing edge crossings are converted into vertices before the new crease
    pieces are inserted.  Endpoints must snap to an existing vertex or edge.
    """

    if assignment not in ASSIGNMENTS:
        raise AuthoringError(f"assignment must be one of {sorted(ASSIGNMENTS)}, got {assignment!r}")
    out = design.copy()
    parent_hash = canonical_design_hash(design)
    p1 = _point(p1_xy)
    p2 = _point(p2_xy)
    if float(np.linalg.norm(p2 - p1)) <= snap_tol:
        raise AuthoringError("add_crease needs two distinct endpoints")

    endpoint_ids = [_ensure_point_on_graph(out, p, snap_tol=snap_tol) for p in (p1, p2)]
    intersections = _segment_graph_intersections(out, p1, p2, snap_tol=snap_tol)
    point_ids: list[tuple[float, str]] = [
        (0.0, endpoint_ids[0]),
        (1.0, endpoint_ids[1]),
    ]
    for row in sorted(intersections, key=lambda item: item["t_segment"]):
        vid = _ensure_point_on_edge(out, row["edge_id"], row["point"], row["t_edge"], snap_tol=snap_tol)
        point_ids.append((float(row["t_segment"]), vid))

    point_ids = _dedupe_sorted_points(point_ids)
    touched_edges: set[str] = set()
    touched_faces: set[str] = set()
    new_edge_ids: list[str] = []
    for (_ta, a_id), (_tb, b_id) in zip(point_ids, point_ids[1:]):
        if a_id == b_id:
            continue
        existing = _edge_by_key(out, a_id, b_id)
        if existing is not None:
            touched_edges.add(existing.id)
            if existing.assignment in {"B", "F"}:
                existing.assignment = assignment
                existing.target_fold_angle_deg = _default_target(assignment)
                existing.role = _role_for_assignment(assignment)
                existing.is_manufacturing_crease = assignment in {"M", "V"}
                existing.is_simulation_hinge = assignment in {"M", "V", "F"}
            continue
        edge_id = _append_edge(out, a_id, b_id, assignment)
        new_edge_ids.append(edge_id)
        touched_edges.add(edge_id)
        split = _split_faces_by_chord(out, a_id, b_id)
        touched_faces.update(split)

    out.operators.append(
        {
            "op": "add_crease",
            "params": {
                "p1_xy": [float(p1[0]), float(p1[1])],
                "p2_xy": [float(p2[0]), float(p2[1])],
                "assignment": assignment,
                "snap_tol": float(snap_tol),
            },
            "parent_hash": parent_hash,
            "new_edges": new_edge_ids,
        }
    )
    assert_authoring_invariants(out, previous=design, touched_edges=touched_edges, touched_faces=touched_faces)
    return out


def delete_crease(design: Design, edge_id: str) -> Design:
    """Delete a non-boundary crease, merge its two adjacent faces, and clean isolated vertices."""

    out = design.copy()
    edge = out.edge(edge_id)
    if edge.assignment == "B" or edge.role == "boundary_or_cut":
        raise AuthoringError(f"cannot delete boundary edge {edge_id}")
    adjacent = [face for face in out.faces if _face_has_edge(face, edge.vertices[0], edge.vertices[1])]
    if len(adjacent) != 2:
        raise AuthoringError(f"delete_crease expects exactly two adjacent faces for {edge_id}, got {len(adjacent)}")
    merged = _merge_faces(adjacent[0].vertices, adjacent[1].vertices, edge.vertices)
    adjacent[0].vertices = merged
    out.faces = [face for face in out.faces if face.id != adjacent[1].id]
    out.edges = [row for row in out.edges if row.id != edge_id]
    _remove_isolated_vertices(out)
    out.operators.append({"op": "delete_crease", "params": {"edge_id": edge_id}, "parent_hash": canonical_design_hash(design)})
    assert_authoring_invariants(out, previous=design, touched_edges={edge_id}, touched_faces={adjacent[0].id, adjacent[1].id})
    return out


def set_assignment(design: Design, edge_id: str, mv: str) -> Design:
    """Return a copy with one edge assignment changed to M/V/B/F."""

    if mv not in ASSIGNMENTS:
        raise AuthoringError(f"assignment must be one of {sorted(ASSIGNMENTS)}, got {mv!r}")
    out = design.copy()
    edge = out.edge(edge_id)
    edge.assignment = mv
    edge.target_fold_angle_deg = _default_target(mv)
    edge.role = _role_for_assignment(mv)
    edge.is_manufacturing_crease = mv in {"M", "V"}
    edge.is_simulation_hinge = mv in {"M", "V", "F"}
    out.operators.append({"op": "set_assignment", "params": {"edge_id": edge_id, "assignment": mv}, "parent_hash": canonical_design_hash(design)})
    assert_authoring_invariants(out, previous=design, touched_edges={edge_id})
    return out


def move_vertex(design: Design, vertex_id: str, new_xy: Sequence[float]) -> Design:
    """Move one development vertex and fail if the mesh degenerates or crosses."""

    out = design.copy()
    out.vertex(vertex_id).coord = (float(new_xy[0]), float(new_xy[1]))
    out.operators.append({"op": "move_vertex", "params": {"vertex_id": vertex_id, "new_xy": list(map(float, new_xy))}, "parent_hash": canonical_design_hash(design)})
    assert_authoring_invariants(out, previous=design, touched_vertices={vertex_id})
    return out


def subdivide_edge(design: Design, edge_id: str, t: float) -> Design:
    """Subdivide one edge at parametric coordinate t in (0, 1)."""

    if not (0.0 < float(t) < 1.0):
        raise AuthoringError(f"t must be in (0, 1), got {t!r}")
    out = design.copy()
    edge = out.edge(edge_id)
    coords = _coords(out)
    point = (1.0 - float(t)) * coords[edge.vertices[0]] + float(t) * coords[edge.vertices[1]]
    new_id = _ensure_point_on_edge(out, edge_id, point, float(t), snap_tol=0.0)
    out.operators.append({"op": "subdivide_edge", "params": {"edge_id": edge_id, "t": float(t), "new_vertex": new_id}, "parent_hash": canonical_design_hash(design)})
    assert_authoring_invariants(out, previous=design, touched_edges={edge_id})
    return out


def set_target_angle(design: Design, edge_id: str, deg: float) -> Design:
    """Return a copy with one edge target fold angle changed."""

    out = design.copy()
    out.edge(edge_id).target_fold_angle_deg = float(deg)
    out.operators.append({"op": "set_target_angle", "params": {"edge_id": edge_id, "deg": float(deg)}, "parent_hash": canonical_design_hash(design)})
    assert_authoring_invariants(out, previous=design, touched_edges={edge_id})
    return out


def set_triangulation(design: Design, face_id: str, diagonal: str) -> Design:
    """Set one quad face's facet-bend diagonal to ``"ne"`` or ``"nw"``."""

    if diagonal not in {"ne", "nw"}:
        raise AuthoringError(f"triangulation diagonal must be 'ne' or 'nw', got {diagonal!r}")
    out = design.copy()
    face = _face_by_id(out, face_id)
    if len(face.vertices) != 4:
        raise AuthoringError(f"set_triangulation expects a quad face, got {face_id} with {len(face.vertices)} vertices")
    face.meta["triangulation"] = diagonal
    face.meta["triangulation_diagonal_vertices"] = list(_quad_diagonal_vertices(out, face, diagonal))
    out.operators.append(
        {
            "op": "set_triangulation",
            "params": {"face_id": face_id, "diagonal": diagonal},
            "parent_hash": canonical_design_hash(design),
        }
    )
    assert_authoring_invariants(out, previous=design, touched_faces={face_id})
    return out


def flip_diagonal(design: Design, face_id: str) -> Design:
    """Flip a quad face's stored triangulation while preserving all element ids."""

    out = design.copy()
    face = _face_by_id(out, face_id)
    if len(face.vertices) != 4:
        raise AuthoringError(f"flip_diagonal expects a quad face, got {face_id} with {len(face.vertices)} vertices")
    current = face.meta.get("triangulation")
    if current not in {None, "ne", "nw"}:
        raise AuthoringError(f"face {face_id} has invalid triangulation {current!r}")
    diagonal = "nw" if current == "ne" else "ne"
    face.meta["triangulation"] = diagonal
    face.meta["triangulation_diagonal_vertices"] = list(_quad_diagonal_vertices(out, face, diagonal))
    out.operators.append(
        {
            "op": "flip_diagonal",
            "params": {"face_id": face_id, "from": current, "to": diagonal},
            "parent_hash": canonical_design_hash(design),
        }
    )
    assert_authoring_invariants(out, previous=design, touched_faces={face_id})
    return out


def assert_authoring_invariants(
    design: Design,
    *,
    previous: Design | None = None,
    touched_vertices: Iterable[str] = (),
    touched_edges: Iterable[str] = (),
    touched_faces: Iterable[str] = (),
    area_tol: float = 1.0e-7,
) -> None:
    """Assert the authoring-loop structural invariants for a typed design."""

    topology = topology_integrity(design)
    if topology["status"] != "pass":
        raise InvariantError(f"topology_integrity failed: {topology}")
    mesh = _mesh_quality_strict(design)
    if mesh["status"] != "pass":
        raise InvariantError(f"mesh quality failed: {mesh}")
    intersections = _unprocessed_intersections(design)
    if intersections:
        raise InvariantError(f"unprocessed edge crossings: {intersections[:4]}")
    coverage = _coverage_report(design, previous=previous)
    if coverage["status"] != "pass" and coverage["relative_error"] > area_tol:
        raise InvariantError(f"face coverage failed: {coverage}")
    if previous is not None:
        _assert_id_stability(
            previous,
            design,
            touched_vertices=set(touched_vertices),
            touched_edges=set(touched_edges),
            touched_faces=set(touched_faces),
        )


def design_from_dict(raw: dict[str, Any]) -> Design:
    """Load the JSON shape emitted by Design.to_dict()."""

    geometry = raw["geometry"]
    return Design(
        design_id=raw["design_id"],
        title=raw.get("title", raw["design_id"]),
        units=raw.get("units", "mm"),
        source=deepcopy(raw.get("source", {})),
        vertices=[
            Vertex(
                str(vertex["id"]),
                (float(vertex["coord"][0]), float(vertex["coord"][1])),
                {key: deepcopy(value) for key, value in vertex.items() if key not in {"id", "coord"}},
            )
            for vertex in geometry["vertices"]
        ],
        edges=[
            Edge(
                id=str(edge["id"]),
                vertices=(str(edge["vertices"][0]), str(edge["vertices"][1])),
                assignment=str(edge.get("assignment", "F")),
                target_fold_angle_deg=edge.get("target_fold_angle_deg"),
                role=str(edge.get("role", "soft_hinge")),
                is_manufacturing_crease=bool(edge.get("is_manufacturing_crease", True)),
                is_simulation_hinge=bool(edge.get("is_simulation_hinge", True)),
                k_crease=edge.get("k_crease"),
                k_panel=edge.get("k_panel"),
                meta={key: deepcopy(value) for key, value in edge.items() if key not in {"id", "vertices", "assignment", "target_fold_angle_deg", "role", "is_manufacturing_crease", "is_simulation_hinge", "k_crease", "k_panel"}},
            )
            for edge in geometry["edges"]
        ],
        faces=[
            Face(
                str(face["id"]),
                [str(vertex_id) for vertex_id in face["vertices"]],
                str(face.get("role", "rigid_panel")),
                {key: deepcopy(value) for key, value in face.items() if key not in {"id", "vertices", "role"}},
            )
            for face in geometry["faces"]
        ],
        semantics=deepcopy(raw.get("semantics", {})),
        topology=deepcopy(raw.get("topology", {})),
        materials=deepcopy(raw.get("materials", default_materials())),
        operators=deepcopy(raw.get("operators", [])),
        exports=deepcopy(raw.get("exports", {})),
    )


def list_components(*, validate: bool = False) -> list[dict[str, Any]]:
    """Return a machine-readable registry of authoring components."""

    rows = []
    for fn, tags in _COMPONENTS:
        doc = inspect.getdoc(fn) or ""
        description = doc.split("\n\n", 1)[0] if doc else ""
        row = {
            "name": fn.__name__,
            "signature": str(inspect.signature(fn)),
            "description": description,
            "tags": list(tags),
            "module": fn.__module__,
            "doc_hash": hashlib.sha1(doc.encode("utf-8")).hexdigest(),
        }
        if validate:
            if not description:
                raise InvariantError(f"component {fn.__name__} has no docstring description")
            if row["signature"] != str(inspect.signature(fn)):
                raise InvariantError(f"component {fn.__name__} signature drift")
        rows.append(row)
    return rows


def points_on_circle(
    design: Design,
    n: int,
    r: float,
    phase: float = 0.0,
    center: Sequence[float] = (0.0, 0.0),
) -> tuple[Design, list[str]]:
    """Place n construction vertices on a circle and return (design, ids).

    Arguments are a typed Design, point count, radius, phase in radians, and
    center.  The result preserves topology invariants and ids; typical inputs
    are n>=3 and r>0.  Known breakage: duplicate coordinates against existing
    vertices raise instead of silently aliasing unrelated construction points.
    """

    if int(n) <= 0:
        raise AuthoringError(f"n must be positive, got {n!r}")
    if float(r) <= 0.0:
        raise AuthoringError(f"r must be positive, got {r!r}")
    out = design.copy()
    c = _point(center)
    ids: list[str] = []
    touched: set[str] = set()
    for index in range(int(n)):
        theta = float(phase) + 2.0 * math.pi * index / int(n)
        point = c + float(r) * np.asarray([math.cos(theta), math.sin(theta)], dtype=float)
        vertex_id = _append_construction_vertex(out, point, {"component": "points_on_circle", "index": index})
        ids.append(vertex_id)
        if vertex_id not in {vertex.id for vertex in design.vertices}:
            touched.add(vertex_id)
    out.operators.append(
        {
            "op": "points_on_circle",
            "params": {"n": int(n), "r": float(r), "phase": float(phase), "center": [float(c[0]), float(c[1])], "ids": ids},
            "parent_hash": canonical_design_hash(design),
        }
    )
    assert_authoring_invariants(out, previous=design, touched_vertices=touched)
    return out, ids


def points_on_line(
    design: Design,
    p1: Sequence[float],
    p2: Sequence[float],
    n: int,
) -> tuple[Design, list[str]]:
    """Place n vertices on a segment and return (design, ids).

    Points on existing graph edges are absorbed into that edge; other points are
    construction vertices.  Invariants and untouched ids are preserved; typical
    inputs use n>=2 for boundary rows.  Known breakage: zero-length lines and
    duplicate off-graph points fail loudly.
    """

    if int(n) <= 0:
        raise AuthoringError(f"n must be positive, got {n!r}")
    a = _point(p1)
    b = _point(p2)
    if float(np.linalg.norm(b - a)) <= EPS:
        raise AuthoringError("points_on_line needs two distinct endpoints")
    out = design.copy()
    ids: list[str] = []
    touched_vertices: set[str] = set()
    touched_edges: set[str] = set()
    for index in range(int(n)):
        t = 0.0 if int(n) == 1 else index / (int(n) - 1)
        point = (1.0 - t) * a + t * b
        before_edges = {edge.id for edge in out.edges}
        vertex_id = _append_or_absorb_vertex(out, point, {"component": "points_on_line", "index": index})
        ids.append(vertex_id)
        if vertex_id not in {vertex.id for vertex in design.vertices}:
            touched_vertices.add(vertex_id)
        touched_edges.update(before_edges ^ {edge.id for edge in out.edges})
    out.operators.append(
        {
            "op": "points_on_line",
            "params": {"p1": [float(a[0]), float(a[1])], "p2": [float(b[0]), float(b[1])], "n": int(n), "ids": ids},
            "parent_hash": canonical_design_hash(design),
        }
    )
    assert_authoring_invariants(out, previous=design, touched_vertices=touched_vertices, touched_edges=touched_edges)
    return out, ids


def vertex_grid(design: Design, rows: int, cols: int, spacing: float | Sequence[float]) -> tuple[Design, list[list[str]]]:
    """Place a rectangular grid of construction vertices and return (design, ids_2d).

    ``spacing`` may be a scalar or ``(dx, dy)``.  Invariants and untouched ids
    are preserved; typical rows/cols are positive small CP layout grids.  Known
    breakage: moving absorbed boundary ids later can degenerate the host sheet.
    """

    if int(rows) <= 0 or int(cols) <= 0:
        raise AuthoringError(f"rows and cols must be positive, got {(rows, cols)!r}")
    if isinstance(spacing, (int, float)):
        dx = dy = float(spacing)
    else:
        if len(spacing) != 2:
            raise AuthoringError("spacing must be a scalar or (dx, dy)")
        dx, dy = float(spacing[0]), float(spacing[1])
    if dx <= 0.0 or dy <= 0.0:
        raise AuthoringError(f"spacing must be positive, got {(dx, dy)!r}")
    out = design.copy()
    grid: list[list[str]] = []
    touched: set[str] = set()
    touched_edges: set[str] = set()
    for row in range(int(rows)):
        row_ids: list[str] = []
        for col in range(int(cols)):
            before_edges = {edge.id for edge in out.edges}
            vertex_id = _append_or_absorb_vertex(
                out,
                np.asarray([col * dx, row * dy], dtype=float),
                {"component": "vertex_grid", "row": row, "col": col},
            )
            row_ids.append(vertex_id)
            if vertex_id not in {vertex.id for vertex in design.vertices}:
                touched.add(vertex_id)
            touched_edges.update(before_edges ^ {edge.id for edge in out.edges})
        grid.append(row_ids)
    out.operators.append(
        {
            "op": "vertex_grid",
            "params": {"rows": int(rows), "cols": int(cols), "spacing": [dx, dy], "ids_2d": grid},
            "parent_hash": canonical_design_hash(design),
        }
    )
    assert_authoring_invariants(out, previous=design, touched_vertices=touched, touched_edges=touched_edges)
    return out, grid


def zigzag_connect(
    design: Design,
    row_a: Sequence[str],
    row_b: Sequence[str],
    assignments: Sequence[str] = ("M", "V"),
) -> Design:
    """Connect two vertex rows as an alternating zigzag polyline.

    The path is ``b0-a1-b1-a2-...-aN`` so boundary columns remain boundary edges
    while interior columns and diagonals alternate through ``connect``.
    Invariants and untouched ids are preserved; typical rows have equal length
    and assignments=("M","V").  Known breakage: off-face construction vertices
    produce fail-loud topology errors from connect rather than hidden dangling
    edges.
    """

    if len(row_a) != len(row_b):
        raise AuthoringError("zigzag_connect expects rows of equal length")
    if not row_a:
        raise AuthoringError("zigzag_connect needs at least one vertex per row")
    if not assignments:
        raise AuthoringError("assignments must not be empty")
    if len(row_a) < 2:
        raise AuthoringError("zigzag_connect needs at least two vertices per row")
    path: list[str] = [str(row_b[0])]
    for index in range(1, len(row_a)):
        path.append(str(row_a[index]))
        if index < len(row_a) - 1:
            path.append(str(row_b[index]))
    out = design
    for index, (a_id, b_id) in enumerate(zip(path, path[1:])):
        out = connect(out, a_id, b_id, str(assignments[index % len(assignments)]))
    out = out.copy()
    out.operators.append(
        {
            "op": "zigzag_connect",
            "params": {"row_a": list(row_a), "row_b": list(row_b), "assignments": list(assignments)},
            "parent_hash": canonical_design_hash(design),
        }
    )
    return out


def move_vertices(design: Design, ids: Sequence[str], transform: Sequence[Sequence[float]] | np.ndarray) -> Design:
    """Move selected vertices through a 2D affine matrix and validate once.

    ``transform`` is 2x3 or 3x3 homogeneous affine.  Invariants and untouched
    ids are preserved; typical transforms come from translate/rotation/mirror/
    scaling.  Known breakage: transforms that degenerate faces or create edge
    crossings raise InvariantError.
    """

    matrix = affine_3x3(transform)
    out = design.copy()
    touched: set[str] = set()
    for vertex_id in ids:
        vertex = out.vertex(str(vertex_id))
        vertex.coord = tuple(float(v) for v in apply_affine(np.asarray(vertex.coord, dtype=float), matrix))
        touched.add(vertex.id)
    out.operators.append(
        {
            "op": "move_vertices",
            "params": {"ids": [str(v) for v in ids], "transform": matrix.tolist()},
            "parent_hash": canonical_design_hash(design),
        }
    )
    assert_authoring_invariants(out, previous=design, touched_vertices=touched)
    return out


def polar_array(design: Design, ids: Sequence[str], n: int) -> tuple[Design, list[list[str]]]:
    """Rotate-copy a closed selected subgraph n times around the origin.

    The selected vertices, induced edges, and faces whose vertices are all
    selected are copied for rotations 1..n-1.  Invariants are rechecked and
    sheet_area is updated to the new face area; typical input is one CP sector.
    Known breakage: a rotated copy that overlaps or crosses existing geometry
    raises fail-loud.
    """

    if int(n) < 2:
        raise AuthoringError(f"polar_array needs n>=2, got {n!r}")
    selected = {str(vertex_id) for vertex_id in ids}
    missing = selected - {vertex.id for vertex in design.vertices}
    if missing:
        raise AuthoringError(f"polar_array ids include unknown vertices: {sorted(missing)}")
    induced_edges = [edge for edge in design.edges if set(edge.vertices) <= selected]
    induced_faces = [face for face in design.faces if set(face.vertices) <= selected]
    if not induced_edges or not induced_faces:
        raise AuthoringError("polar_array expects a selected subgraph closed over at least one edge and face")
    out = design.copy()
    source_coords = _coords(design)
    copies: list[list[str]] = [list(ids)]
    touched_vertices: set[str] = set()
    touched_edges: set[str] = set()
    touched_faces: set[str] = set()
    for copy_index in range(1, int(n)):
        matrix = rotation(2.0 * math.pi * copy_index / int(n))
        id_map: dict[str, str] = {}
        copy_ids: list[str] = []
        for vertex_id in ids:
            new_id = f"{vertex_id}_pa{copy_index:03d}"
            if any(vertex.id == new_id for vertex in out.vertices):
                raise AuthoringError(f"polar_array generated duplicate id {new_id}")
            point = apply_affine(source_coords[str(vertex_id)], matrix)
            if _find_vertex_at(out, point, tol=EPS) is not None:
                raise AuthoringError(f"polar_array copy overlaps existing vertex at {point.tolist()}")
            meta = deepcopy(design.vertex(str(vertex_id)).meta)
            meta.update({"polar_array_source": str(vertex_id), "polar_array_copy": copy_index})
            out.vertices.append(Vertex(new_id, (float(point[0]), float(point[1])), meta))
            id_map[str(vertex_id)] = new_id
            copy_ids.append(new_id)
            touched_vertices.add(new_id)
        for edge in induced_edges:
            new_id = f"{edge.id}_pa{copy_index:03d}"
            new_edge = deepcopy(edge)
            new_edge.id = new_id
            new_edge.vertices = (id_map[edge.vertices[0]], id_map[edge.vertices[1]])
            new_edge.meta = deepcopy(edge.meta)
            new_edge.meta.update({"polar_array_source": edge.id, "polar_array_copy": copy_index})
            out.edges.append(new_edge)
            touched_edges.add(new_id)
        for face in induced_faces:
            new_id = f"{face.id}_pa{copy_index:03d}"
            new_face = deepcopy(face)
            new_face.id = new_id
            new_face.vertices = [id_map[vertex_id] for vertex_id in face.vertices]
            new_face.meta = deepcopy(face.meta)
            new_face.meta.update({"polar_array_source": face.id, "polar_array_copy": copy_index})
            out.faces.append(new_face)
            touched_faces.add(new_id)
        copies.append(copy_ids)
        intersections = _unprocessed_intersections(out)
        if intersections:
            raise AuthoringError(f"polar_array generated edge crossings: {intersections[:4]}")
    out.topology["sheet_area"] = _face_area_sum(out)
    out.operators.append(
        {
            "op": "polar_array",
            "params": {"ids": [str(v) for v in ids], "n": int(n), "copies": copies},
            "parent_hash": canonical_design_hash(design),
        }
    )
    assert_authoring_invariants(
        out,
        previous=design,
        touched_vertices=touched_vertices,
        touched_edges=touched_edges,
        touched_faces=touched_faces,
    )
    return out, copies


def tile_unit_cell(
    cell: Design | dict[str, Any],
    *,
    rows: int,
    cols: int,
    pitch: float | Sequence[float],
    design: Design | None = None,
    row_mirror: bool = False,
    brick_offset: bool | Sequence[float] = False,
    row_offset: Sequence[float] | None = None,
    origin: Sequence[float] = (0.0, 0.0),
    snap_tol: float = 1.0e-7,
    design_id: str | None = None,
) -> Design:
    """Tile one unit-cell Design with boundary vertex/edge absorption.

    ``cell`` is a typed Design or Design-like dict.  Rows and columns are
    translated by ``pitch``; odd rows may be mirrored and/or offset.  Coincident
    vertices are merged by ``snap_tol`` and coincident edges must carry the same
    assignment.  Known breakage: overlapping cells with different M/V assignment
    on the same edge raise AuthoringError instead of silently overwriting.
    """

    if int(rows) <= 0 or int(cols) <= 0:
        raise AuthoringError(f"rows and cols must be positive, got {(rows, cols)!r}")
    if float(snap_tol) <= 0.0:
        raise AuthoringError(f"snap_tol must be positive, got {snap_tol!r}")
    dx, dy = _tile_pitch(pitch)
    per_row_offset = _tile_row_offset(brick_offset, row_offset, dx)
    base = _coerce_cell_design(cell)
    out = design.copy(design_id=design_id) if design is not None else _empty_design(design_id or f"tiled_{base.design_id}")
    parent_hash = None if design is None else canonical_design_hash(design)
    original_vertices = {vertex.id for vertex in out.vertices}

    cell_coords = _coords(base)
    xs = [float(point[0]) for point in cell_coords.values()]
    mirror_axis_x = 0.5 * (min(xs) + max(xs))
    origin_point = _point(origin)
    touched_vertices: set[str] = set()
    touched_edges: set[str] = set()
    touched_faces: set[str] = set()
    tile_maps: list[dict[str, str]] = []

    for row in range(int(rows)):
        for col in range(int(cols)):
            id_map: dict[str, str] = {}
            tile_maps.append(id_map)
            for vertex in base.vertices:
                point = _tile_point(
                    cell_coords[vertex.id],
                    row=row,
                    col=col,
                    dx=dx,
                    dy=dy,
                    mirror_axis_x=mirror_axis_x,
                    row_mirror=bool(row_mirror),
                    row_offset=per_row_offset,
                    origin=origin_point,
                )
                vertex_id, split_edges = _append_or_absorb_vertex_tol(
                    out,
                    point,
                    snap_tol=float(snap_tol),
                    meta={"tile_source_vertex": vertex.id, "tile_row": row, "tile_col": col},
                )
                id_map[vertex.id] = vertex_id
                if vertex_id not in original_vertices:
                    touched_vertices.add(vertex_id)
                touched_edges.update(split_edges)
            for edge in base.edges:
                edge_id = _append_tiled_edge(out, edge, id_map, row=row, col=col)
                if edge_id is not None:
                    touched_edges.add(edge_id)
            for face in base.faces:
                face_id = _append_tiled_face(out, face, id_map, row=row, col=col)
                if face_id is not None:
                    touched_faces.add(face_id)

    out.topology["sheet_area"] = _face_area_sum(out)
    out.source.setdefault("component", "tile_unit_cell")
    out.source.setdefault("base_pattern", {"type": "UnitCellTiling", "params": {}})
    out.source.setdefault("base_pattern", {}).setdefault("params", {}).update(
        {"rows": int(rows), "cols": int(cols), "pitch": [dx, dy], "row_mirror": bool(row_mirror)}
    )
    out.operators.append(
        {
            "op": "tile_unit_cell",
            "params": {
                "cell": base.design_id,
                "rows": int(rows),
                "cols": int(cols),
                "pitch": [dx, dy],
                "row_mirror": bool(row_mirror),
                "brick_offset": brick_offset if isinstance(brick_offset, bool) else list(brick_offset),
                "row_offset": list(per_row_offset),
                "origin": [float(origin_point[0]), float(origin_point[1])],
                "snap_tol": float(snap_tol),
                "tile_maps": tile_maps,
            },
            "parent_hash": parent_hash,
        }
    )
    assert_authoring_invariants(
        out,
        previous=design,
        touched_vertices=touched_vertices,
        touched_edges=touched_edges,
        touched_faces=touched_faces,
    )
    return out


def yoshimura(
    *,
    rows: int = 1,
    cols: int = 6,
    width: float = 120.0,
    diag_assignment: str = "V",
    ridge_assignment: str = "M",
) -> Design:
    """Generate a Yoshimura diamond mesh with degree-6 interior mid vertices.

    ``rows`` is the number of diamond bands and ``cols`` is the number of
    aligned vertices on each horizontal base row.  The geometry follows the
    build7 reference: aligned bottom/top rows plus half-offset mid rows with
    left/right ridge extensions.  Known breakage: non-square bands are rejected
    because Kawasaki flat-foldability relies on ``2 * band_height == segment``.
    """

    if int(rows) <= 0:
        raise AuthoringError(f"rows must be positive, got {rows!r}")
    if int(cols) < 2:
        raise AuthoringError(f"cols must be >=2, got {cols!r}")
    if diag_assignment not in {"M", "V"} or ridge_assignment not in {"M", "V"}:
        raise AuthoringError("yoshimura assignments must be M or V")
    width = float(width)
    if width <= 0.0:
        raise AuthoringError(f"width must be positive, got {width!r}")
    seg = width / (int(cols) - 1)
    band_height = seg / 2.0

    vertices: list[Vertex] = []
    for row in range(int(rows) + 1):
        y = 2.0 * band_height * row
        for col in range(int(cols)):
            vertices.append(Vertex(f"b_{row}_{col}", (col * seg, y)))
    for row in range(int(rows)):
        y = 2.0 * band_height * row + band_height
        for col in range(int(cols) - 1):
            vertices.append(Vertex(f"m_{row}_{col}", (seg * (col + 0.5), y)))
        vertices.append(Vertex(f"m_{row}_L", (0.0, y)))
        vertices.append(Vertex(f"m_{row}_R", (width, y)))

    edges: list[Edge] = []

    def add_edge(a_id: str, b_id: str, assignment: str) -> None:
        is_crease = assignment in {"M", "V"}
        edges.append(
            Edge(
                id=f"e_{len(edges):03d}",
                vertices=(a_id, b_id),
                assignment=assignment,
                target_fold_angle_deg=_default_target(assignment),
                role=_role_for_assignment(assignment),
                is_manufacturing_crease=is_crease,
                is_simulation_hinge=is_crease or assignment == "F",
                k_crease=0.7 if is_crease else None,
                k_panel=None,
            )
        )

    for base_row in range(int(rows) + 1):
        assignment = "B" if base_row in {0, int(rows)} else ridge_assignment
        for col in range(int(cols) - 1):
            add_edge(f"b_{base_row}_{col}", f"b_{base_row}_{col + 1}", assignment)

    for row in range(int(rows)):
        lower = lambda col: f"b_{row}_{col}"
        upper = lambda col: f"b_{row + 1}_{col}"
        mid = lambda col: f"m_{row}_{col}"
        left = f"m_{row}_L"
        right = f"m_{row}_R"
        add_edge(lower(0), left, "B")
        add_edge(left, upper(0), "B")
        add_edge(lower(int(cols) - 1), right, "B")
        add_edge(right, upper(int(cols) - 1), "B")
        for col in range(int(cols) - 1):
            add_edge(mid(col), lower(col), diag_assignment)
            add_edge(mid(col), lower(col + 1), diag_assignment)
            add_edge(mid(col), upper(col), diag_assignment)
            add_edge(mid(col), upper(col + 1), diag_assignment)
        add_edge(left, mid(0), ridge_assignment)
        for col in range(int(cols) - 2):
            add_edge(mid(col), mid(col + 1), ridge_assignment)
        add_edge(mid(int(cols) - 2), right, ridge_assignment)

    coords = {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in vertices}
    faces: list[Face] = []

    def add_face(face_id: str, vertex_ids: Sequence[str]) -> None:
        ids = list(vertex_ids)
        if _signed_area(coords, ids) < 0.0:
            ids.reverse()
        faces.append(Face(face_id, ids))

    for row in range(int(rows)):
        lower = lambda col: f"b_{row}_{col}"
        upper = lambda col: f"b_{row + 1}_{col}"
        mid = lambda col: f"m_{row}_{col}"
        left = f"m_{row}_L"
        right = f"m_{row}_R"
        add_face(f"f_{row}_capL_lo", [lower(0), mid(0), left])
        add_face(f"f_{row}_capL_hi", [left, mid(0), upper(0)])
        add_face(f"f_{row}_capR_lo", [lower(int(cols) - 1), right, mid(int(cols) - 2)])
        add_face(f"f_{row}_capR_hi", [right, upper(int(cols) - 1), mid(int(cols) - 2)])
        for col in range(int(cols) - 1):
            add_face(f"f_{row}_peak_lo_{col}", [lower(col), lower(col + 1), mid(col)])
            add_face(f"f_{row}_peak_hi_{col}", [upper(col), upper(col + 1), mid(col)])
        for col in range(int(cols) - 2):
            add_face(f"f_{row}_valley_lo_{col}", [mid(col), mid(col + 1), lower(col + 1)])
            add_face(f"f_{row}_valley_hi_{col}", [mid(col), mid(col + 1), upper(col + 1)])

    design = Design(
        design_id=f"authoring_yoshimura_{int(rows)}x{int(cols)}",
        title=f"Yoshimura diamond mesh {int(rows)}x{int(cols)}",
        units="mm",
        source={
            "created_by": "authoring",
            "component": "yoshimura",
            "base_pattern": {
                "type": "Yoshimura",
                "params": {
                    "rows": int(rows),
                    "cols": int(cols),
                    "width": width,
                    "segment": seg,
                    "band_height": band_height,
                    "diag_assignment": diag_assignment,
                    "ridge_assignment": ridge_assignment,
                },
            },
        },
        vertices=vertices,
        edges=edges,
        faces=faces,
        semantics={"regions": [], "defects": [], "selections": []},
        topology={"weld_pairs": []},
        materials=default_materials(),
        operators=[{"op": "yoshimura", "params": {"rows": int(rows), "cols": int(cols), "width": width}}],
    )
    design.topology["sheet_area"] = _face_area_sum(design)
    assert_authoring_invariants(design)
    return design


def miura_sheet(
    *,
    rows: int = 3,
    cols: int = 3,
    angle: float | None = None,
    angle_deg: float = 60.0,
    triangulation: str | None = None,
) -> Design:
    """Generate a canonical Miura sheet; invariant breakage: rows/cols below 1 or invalid triangulation."""

    actual_angle = float(angle_deg if angle is None else angle)
    design = make_miura_sheet(rows=int(rows), cols=int(cols), angle_deg=actual_angle, design_id=f"authoring_miura_{rows}x{cols}")
    design.topology.setdefault("sheet_area", _face_area_sum(design))
    design.source.setdefault("component", "miura_sheet")
    if triangulation is not None:
        _apply_miura_triangulation_pattern(design, triangulation)
        design.source.setdefault("base_pattern", {}).setdefault("params", {})["triangulation"] = triangulation
        design.operators.append({"op": "miura_triangulation_pattern", "params": {"triangulation": triangulation}})
    return design


def kresling_sheet(*, n: int = 6, h: float = 35.0, twist: float = 80.0) -> Design:
    """Return the validated Kresling cylinder component; non-default inputs are not generalized yet."""

    if int(n) != 6 or abs(float(h) - 35.0) > 1.0e-9 or abs(float(twist) - 80.0) > 1.0e-9:
        raise AuthoringError("kresling_sheet MVP-D0 wraps the validated n=6, h=35, twist=80 asset only")
    from scripts.export_playground_json import make_kresling_design

    design, _embedding = make_kresling_design()
    design.source.setdefault("component", "kresling_sheet")
    return design


def single_vertex_ptd(
    *,
    sectors: Sequence[float] = (60.0, 120.0, 60.0, 120.0),
    rest: Sequence[float] | None = None,
) -> BarHingeFixture:
    """Expose the independent Cartesian PTD single-vertex positive-control fixture."""

    if [float(v) for v in sectors] != [60.0, 120.0, 60.0, 120.0]:
        raise AuthoringError("single_vertex_ptd MVP-D0 wraps only the validated 60/120/60/120 fixture")
    from scripts.analyze_ab import build_ptd_cartesian_single_vertex_control

    payload, model, reaction = build_ptd_cartesian_single_vertex_control()
    metadata = {
        "source": "scripts.analyze_ab.build_ptd_cartesian_single_vertex_control",
        "reaction": reaction.name,
        "model": model.metadata,
        "requested_rest": None if rest is None else [float(v) for v in rest],
    }
    return BarHingeFixture(name="single_vertex_ptd", payload=payload, metadata=metadata)


def weld_close_tube(design: Design, pairs: Sequence[Sequence[str]]) -> Design:
    """Close a tube by delegating to the existing seam operator; breaks if chains are not weld-compatible."""

    if len(pairs) != 2:
        raise AuthoringError("pairs must be [chain_a, chain_b]")
    from origami_design.seam import add_seam

    return add_seam(
        design,
        chain_a=[str(v) for v in pairs[0]],
        chain_b=[str(v) for v in pairs[1]],
        seam_id=f"authoring_seam_{len(design.topology.get('weld_pairs', [])):03d}",
        join_label="authoring",
        joined_assignment="V",
    )


def add_local_defect(
    design: Design,
    *,
    vertex_id: str | None = None,
    beta_deg: float | None = None,
    p1_xy: Sequence[float] | None = None,
    p2_xy: Sequence[float] | None = None,
    assignment: str = "M",
) -> Design:
    """Add a local defect using existing beta-defect logic or one direct crease."""

    if vertex_id is not None and beta_deg is not None:
        return add_beta_defect(design, vertex_id=vertex_id, beta_deg=float(beta_deg))
    if p1_xy is None or p2_xy is None:
        raise AuthoringError("add_local_defect needs either vertex_id+beta_deg or p1_xy+p2_xy")
    return add_crease(design, p1_xy, p2_xy, assignment)


_COMPONENTS: list[tuple[Callable[..., Any], tuple[str, ...]]] = [
    (points_on_circle, ("placement", "gh-p1", "circle")),
    (points_on_line, ("placement", "gh-p1", "line")),
    (vertex_grid, ("placement", "gh-p1", "grid")),
    (zigzag_connect, ("connection", "gh-p1", "zigzag")),
    (move_vertices, ("transform", "gh-p1", "affine")),
    (polar_array, ("transform", "gh-p1", "polar")),
    (tile_unit_cell, ("tiling", "unit-cell", "gh-p2")),
    (miura_sheet, ("base", "sheet", "miura")),
    (yoshimura, ("base", "sheet", "yoshimura", "tiling")),
    (kresling_sheet, ("base", "closure", "bistable")),
    (single_vertex_ptd, ("base", "probe", "bistable")),
    (weld_close_tube, ("closure", "operator")),
    (add_local_defect, ("defect", "operator")),
]


def _face_by_id(design: Design, face_id: str) -> Face:
    for face in design.faces:
        if face.id == face_id:
            return face
    raise AuthoringError(f"unknown face id {face_id!r}")


def _empty_design(design_id: str) -> Design:
    return Design(
        design_id=design_id,
        title=design_id.replace("_", " "),
        units="mm",
        source={"created_by": "authoring", "base_pattern": {"type": "Empty", "params": {}}},
        vertices=[],
        edges=[],
        faces=[],
        semantics={"regions": [], "defects": [], "selections": []},
        topology={"weld_pairs": [], "sheet_area": 0.0},
        materials=default_materials(),
        operators=[],
    )


def _coerce_cell_design(cell: Design | dict[str, Any]) -> Design:
    if isinstance(cell, Design):
        return cell
    if not isinstance(cell, dict):
        raise AuthoringError(f"cell must be a Design or dict, got {type(cell).__name__}")
    if "geometry" in cell:
        return design_from_dict(cell)
    vertices = [
        Vertex(str(row["id"]), (float(row["coord"][0]), float(row["coord"][1])), deepcopy(row.get("meta", {})))
        for row in cell.get("vertices", [])
    ]
    edges = []
    for row in cell.get("edges", []):
        assignment = str(row.get("assignment", "F"))
        edges.append(
            Edge(
                id=str(row["id"]),
                vertices=(str(row["vertices"][0]), str(row["vertices"][1])),
                assignment=assignment,
                target_fold_angle_deg=row.get("target_fold_angle_deg", _default_target(assignment)),
                role=str(row.get("role", _role_for_assignment(assignment))),
                is_manufacturing_crease=bool(row.get("is_manufacturing_crease", assignment in {"M", "V"})),
                is_simulation_hinge=bool(row.get("is_simulation_hinge", assignment in {"M", "V", "F"})),
                k_crease=row.get("k_crease", 0.7 if assignment in {"M", "V"} else None),
                k_panel=row.get("k_panel"),
                meta=deepcopy(row.get("meta", {})),
            )
        )
    faces = [
        Face(str(row["id"]), [str(vertex_id) for vertex_id in row["vertices"]], str(row.get("role", "rigid_panel")), deepcopy(row.get("meta", {})))
        for row in cell.get("faces", [])
    ]
    design = Design(
        design_id=str(cell.get("design_id", "unit_cell")),
        title=str(cell.get("title", "Unit cell")),
        units=str(cell.get("units", "mm")),
        source=deepcopy(cell.get("source", {"created_by": "authoring", "base_pattern": {"type": "UnitCell", "params": {}}})),
        vertices=vertices,
        edges=edges,
        faces=faces,
        semantics=deepcopy(cell.get("semantics", {"regions": [], "defects": [], "selections": []})),
        topology=deepcopy(cell.get("topology", {"weld_pairs": []})),
        materials=deepcopy(cell.get("materials", default_materials())),
        operators=deepcopy(cell.get("operators", [])),
    )
    design.topology.setdefault("sheet_area", _face_area_sum(design))
    assert_authoring_invariants(design)
    return design


def _tile_pitch(pitch: float | Sequence[float]) -> tuple[float, float]:
    if isinstance(pitch, (int, float)):
        dx = dy = float(pitch)
    else:
        if len(pitch) != 2:
            raise AuthoringError("pitch must be a scalar or (dx, dy)")
        dx, dy = float(pitch[0]), float(pitch[1])
    if dx <= 0.0 or dy <= 0.0:
        raise AuthoringError(f"pitch must be positive, got {(dx, dy)!r}")
    return dx, dy


def _tile_row_offset(
    brick_offset: bool | Sequence[float],
    row_offset: Sequence[float] | None,
    dx: float,
) -> tuple[float, float]:
    if row_offset is not None:
        if len(row_offset) != 2:
            raise AuthoringError("row_offset must be (dx, dy)")
        return float(row_offset[0]), float(row_offset[1])
    if isinstance(brick_offset, bool):
        return (0.5 * dx, 0.0) if brick_offset else (0.0, 0.0)
    if len(brick_offset) != 2:
        raise AuthoringError("brick_offset sequence must be (dx, dy)")
    return float(brick_offset[0]), float(brick_offset[1])


def _tile_point(
    point: np.ndarray,
    *,
    row: int,
    col: int,
    dx: float,
    dy: float,
    mirror_axis_x: float,
    row_mirror: bool,
    row_offset: tuple[float, float],
    origin: np.ndarray,
) -> np.ndarray:
    out = np.asarray(point, dtype=float).copy()
    if row_mirror and row % 2 == 1:
        out[0] = 2.0 * mirror_axis_x - out[0]
    out += np.asarray([col * dx, row * dy], dtype=float)
    if row % 2 == 1:
        out += np.asarray(row_offset, dtype=float)
    out += origin
    return out


def _append_or_absorb_vertex_tol(
    design: Design,
    point: np.ndarray,
    *,
    snap_tol: float,
    meta: dict[str, Any] | None = None,
) -> tuple[str, set[str]]:
    existing = _find_vertex_at(design, point, tol=snap_tol)
    if existing is not None:
        design.vertex(existing).meta.update(meta or {})
        return existing, set()
    coords = _coords(design)
    for edge in list(design.edges):
        a = coords[edge.vertices[0]]
        b = coords[edge.vertices[1]]
        t, distance = project_to_segment(point, a, b, tol=snap_tol)
        if distance <= snap_tol:
            before = {row.id for row in design.edges}
            vertex_id = _ensure_point_on_edge(design, edge.id, point, t, snap_tol=snap_tol)
            design.vertex(vertex_id).meta.update(meta or {})
            after = {row.id for row in design.edges}
            return vertex_id, (before ^ after) | {edge.id}
    vertex_id = _next_id((vertex.id for vertex in design.vertices), "v")
    payload = dict(meta or {})
    design.vertices.append(Vertex(vertex_id, (float(point[0]), float(point[1])), payload))
    return vertex_id, set()


def _append_tiled_edge(design: Design, edge: Edge, id_map: dict[str, str], *, row: int, col: int) -> str | None:
    a_id = id_map[edge.vertices[0]]
    b_id = id_map[edge.vertices[1]]
    if a_id == b_id:
        return None
    existing = _edge_by_key(design, a_id, b_id)
    if existing is not None:
        if existing.assignment != edge.assignment:
            raise AuthoringError(
                f"tile_unit_cell assignment conflict on edge {sorted((a_id, b_id))}: "
                f"{existing.assignment} vs {edge.assignment}"
            )
        return None
    new_edge = deepcopy(edge)
    preferred = f"{edge.id}_r{row:03d}_c{col:03d}"
    used = {row_edge.id for row_edge in design.edges}
    new_edge.id = preferred if preferred not in used else _next_id(used, "e")
    new_edge.vertices = (a_id, b_id)
    new_edge.meta = deepcopy(edge.meta)
    new_edge.meta.update({"tile_source_edge": edge.id, "tile_row": row, "tile_col": col})
    design.edges.append(new_edge)
    return new_edge.id


def _append_tiled_face(design: Design, face: Face, id_map: dict[str, str], *, row: int, col: int) -> str | None:
    mapped = [id_map[vertex_id] for vertex_id in face.vertices]
    if len(set(mapped)) < 3:
        return None
    if _face_key(mapped) in {_face_key(existing.vertices) for existing in design.faces}:
        raise AuthoringError(f"tile_unit_cell would duplicate face with vertices {mapped}")
    preferred = f"{face.id}_r{row:03d}_c{col:03d}"
    used = {row_face.id for row_face in design.faces}
    face_id = preferred if preferred not in used else _next_id(used, "f")
    if _signed_area(_coords(design), mapped) < 0.0:
        mapped = list(reversed(mapped))
    meta = deepcopy(face.meta)
    meta.update({"tile_source_face": face.id, "tile_row": row, "tile_col": col})
    design.faces.append(Face(face_id, mapped, role=face.role, meta=meta))
    return face_id


def _face_key(vertices: Sequence[str]) -> tuple[str, ...]:
    return tuple(sorted(str(vertex_id) for vertex_id in vertices))


def _append_construction_vertex(design: Design, point: np.ndarray, meta: dict[str, Any] | None = None) -> str:
    if _find_vertex_at(design, point, tol=EPS) is not None:
        raise AuthoringError(f"vertex already exists at {point.tolist()}")
    vertex_id = _next_id((vertex.id for vertex in design.vertices), "v")
    payload = {"role": "construction_vertex"}
    payload.update(meta or {})
    design.vertices.append(Vertex(vertex_id, (float(point[0]), float(point[1])), payload))
    return vertex_id


def _append_or_absorb_vertex(design: Design, point: np.ndarray, meta: dict[str, Any] | None = None) -> str:
    existing = _find_vertex_at(design, point, tol=EPS)
    if existing is not None:
        return existing
    coords = _coords(design)
    for edge in list(design.edges):
        a = coords[edge.vertices[0]]
        b = coords[edge.vertices[1]]
        t, distance = project_to_segment(point, a, b, tol=EPS)
        if distance <= EPS:
            vertex_id = _ensure_point_on_edge(design, edge.id, point, t, snap_tol=EPS)
            design.vertex(vertex_id).meta.update(meta or {})
            return vertex_id
    return _append_construction_vertex(design, point, meta)


def _quad_diagonal_vertices(design: Design, face: Face, diagonal: str) -> tuple[str, str]:
    if len(face.vertices) != 4:
        raise AuthoringError(f"face {face.id} is not a quad")
    coords = _coords(design)
    candidates = [(face.vertices[0], face.vertices[2]), (face.vertices[1], face.vertices[3])]

    def slope_score(pair: tuple[str, str]) -> float:
        a = coords[pair[0]]
        b = coords[pair[1]]
        delta = b - a
        return float(delta[0] * delta[1])

    if diagonal == "ne":
        ordered = sorted(candidates, key=slope_score, reverse=True)
    elif diagonal == "nw":
        ordered = sorted(candidates, key=slope_score)
    else:
        raise AuthoringError(f"unknown triangulation diagonal {diagonal!r}")
    return ordered[0]


def _apply_miura_triangulation_pattern(design: Design, pattern: str) -> None:
    if pattern not in {"ne", "nw", "alternating"}:
        raise AuthoringError(f"triangulation must be 'ne', 'nw', or 'alternating', got {pattern!r}")
    for face in design.faces:
        if len(face.vertices) != 4:
            continue
        diagonal = pattern
        if pattern == "alternating":
            try:
                _, row_part, col_part = face.id.split("_")
                parity = int(row_part[1:]) + int(col_part[1:])
            except (ValueError, IndexError):
                parity = len(face.meta)
            diagonal = "ne" if parity % 2 == 0 else "nw"
        face.meta["triangulation"] = diagonal
        face.meta["triangulation_diagonal_vertices"] = list(_quad_diagonal_vertices(design, face, diagonal))


def _point(value: Sequence[float]) -> np.ndarray:
    try:
        return as_point(value)
    except ValueError as exc:
        raise AuthoringError(str(exc)) from exc


def _coords(design: Design) -> dict[str, np.ndarray]:
    return {vertex.id: np.asarray(vertex.coord, dtype=float) for vertex in design.vertices}


def _next_id(existing: Iterable[str], prefix: str) -> str:
    used = set(existing)
    index = 0
    while True:
        candidate = f"{prefix}_{index:03d}"
        if candidate not in used:
            return candidate
        index += 1


def _default_target(assignment: str) -> float:
    if assignment == "M":
        return -180.0
    if assignment == "V":
        return 180.0
    return 0.0


def _role_for_assignment(assignment: str) -> str:
    if assignment in {"M", "V"}:
        return "soft_hinge"
    if assignment == "F":
        return "facet_bend"
    return "boundary_or_cut"


def _edge_by_key(design: Design, a_id: str, b_id: str) -> Edge | None:
    key = tuple(sorted((a_id, b_id)))
    for edge in design.edges:
        if edge.key() == key:
            return edge
    return None


def _ensure_point_on_graph(design: Design, point: np.ndarray, *, snap_tol: float) -> str:
    coords = _coords(design)
    for vertex_id, coord in coords.items():
        if float(np.linalg.norm(coord - point)) <= snap_tol:
            return vertex_id
    best: tuple[float, str, float] | None = None
    for edge in design.edges:
        a = coords[edge.vertices[0]]
        b = coords[edge.vertices[1]]
        t, distance = project_to_segment(point, a, b, tol=snap_tol)
        if distance <= snap_tol:
            if best is None or distance < best[0]:
                best = (distance, edge.id, t)
    if best is None:
        raise AuthoringError(f"point {point.tolist()} does not snap to the current graph")
    return _ensure_point_on_edge(design, best[1], point, best[2], snap_tol=snap_tol)


def _ensure_point_on_edge(design: Design, edge_id: str, point: np.ndarray, t: float, *, snap_tol: float) -> str:
    edge = design.edge(edge_id)
    coords = _coords(design)
    a_id, b_id = edge.vertices
    if float(np.linalg.norm(coords[a_id] - point)) <= max(snap_tol, EPS):
        return a_id
    if float(np.linalg.norm(coords[b_id] - point)) <= max(snap_tol, EPS):
        return b_id
    existing = _find_vertex_at(design, point, tol=max(snap_tol, EPS))
    if existing is not None:
        _split_edge_at_vertex(design, edge_id, existing)
        return existing
    vertex_id = _next_id((v.id for v in design.vertices), "v")
    design.vertices.append(Vertex(vertex_id, (float(point[0]), float(point[1]))))
    _split_edge_at_vertex(design, edge_id, vertex_id)
    return vertex_id


def _find_vertex_at(design: Design, point: np.ndarray, *, tol: float) -> str | None:
    for vertex in design.vertices:
        if float(np.linalg.norm(np.asarray(vertex.coord, dtype=float) - point)) <= tol:
            return vertex.id
    return None


def _split_edge_at_vertex(design: Design, edge_id: str, vertex_id: str) -> None:
    edge = design.edge(edge_id)
    a_id, b_id = edge.vertices
    if vertex_id in edge.vertices:
        return
    edge.vertices = (a_id, vertex_id)
    new_edge = deepcopy(edge)
    new_edge.id = _next_id((row.id for row in design.edges), "e")
    new_edge.vertices = (vertex_id, b_id)
    design.edges.append(new_edge)
    for face in design.faces:
        face.vertices = _insert_vertex_on_face_edge(face.vertices, a_id, b_id, vertex_id)


def _insert_vertex_on_face_edge(vertices: list[str], a_id: str, b_id: str, vertex_id: str) -> list[str]:
    out: list[str] = []
    n = len(vertices)
    for index, current in enumerate(vertices):
        nxt = vertices[(index + 1) % n]
        out.append(current)
        if (current == a_id and nxt == b_id) or (current == b_id and nxt == a_id):
            if vertex_id not in {current, nxt}:
                out.append(vertex_id)
    return out


def _segment_graph_intersections(design: Design, p1: np.ndarray, p2: np.ndarray, *, snap_tol: float) -> list[dict[str, Any]]:
    coords = _coords(design)
    rows: list[dict[str, Any]] = []
    for edge in list(design.edges):
        a = coords[edge.vertices[0]]
        b = coords[edge.vertices[1]]
        hit = segment_intersection(p1, p2, a, b, tol=snap_tol)
        if hit is None:
            continue
        if hit["kind"] != "point":
            raise AuthoringError(f"new crease overlaps existing edge {edge.id}")
        ts = float(hit["t"])
        te = float(hit["u"])
        if ts <= snap_tol or ts >= 1.0 - snap_tol:
            continue
        rows.append({"edge_id": edge.id, "point": hit["point"], "t_segment": ts, "t_edge": te})
    return rows


def _dedupe_sorted_points(point_ids: list[tuple[float, str]]) -> list[tuple[float, str]]:
    point_ids = sorted(point_ids, key=lambda item: item[0])
    out: list[tuple[float, str]] = []
    seen: set[str] = set()
    for t, vertex_id in point_ids:
        if vertex_id in seen:
            continue
        out.append((t, vertex_id))
        seen.add(vertex_id)
    return out


def _append_edge(design: Design, a_id: str, b_id: str, assignment: str) -> str:
    edge_id = _next_id((edge.id for edge in design.edges), "e")
    is_crease = assignment in {"M", "V"}
    design.edges.append(
        Edge(
            id=edge_id,
            vertices=(a_id, b_id),
            assignment=assignment,
            target_fold_angle_deg=_default_target(assignment),
            role=_role_for_assignment(assignment),
            is_manufacturing_crease=is_crease,
            is_simulation_hinge=is_crease or assignment == "F",
            k_crease=0.7 if is_crease else None,
            k_panel=None,
        )
    )
    return edge_id


def _split_faces_by_chord(design: Design, a_id: str, b_id: str) -> set[str]:
    touched: set[str] = set()
    for face in list(design.faces):
        if a_id not in face.vertices or b_id not in face.vertices:
            continue
        ia = face.vertices.index(a_id)
        ib = face.vertices.index(b_id)
        n = len(face.vertices)
        if (ia - ib) % n in {1, n - 1}:
            continue
        lo, hi = sorted((ia, ib))
        path1 = face.vertices[lo : hi + 1]
        path2 = face.vertices[hi:] + face.vertices[: lo + 1]
        if len(path1) < 3 or len(path2) < 3:
            continue
        face.vertices = path1
        new_id = _next_id((row.id for row in design.faces), "f")
        design.faces.append(Face(new_id, path2, role=face.role, meta=deepcopy(face.meta)))
        touched.update({face.id, new_id})
        break
    return touched


def _face_has_edge(face: Face, a_id: str, b_id: str) -> bool:
    return any({x, y} == {a_id, b_id} for x, y in zip(face.vertices, face.vertices[1:] + face.vertices[:1]))


def _merge_faces(face_a: list[str], face_b: list[str], edge_vertices: tuple[str, str]) -> list[str]:
    a_id, b_id = edge_vertices
    path_a = _path_excluding_edge(face_a, b_id, a_id)
    path_b = _path_excluding_edge(face_b, a_id, b_id)
    merged = path_a[:-1] + path_b[:-1]
    return _remove_consecutive_duplicates(merged)


def _path_excluding_edge(vertices: list[str], start: str, end: str) -> list[str]:
    n = len(vertices)
    i = vertices.index(start)
    out = [start]
    while out[-1] != end:
        i = (i + 1) % n
        out.append(vertices[i])
        if len(out) > n + 1:
            raise AuthoringError("face merge failed to find path")
    return out


def _remove_consecutive_duplicates(vertices: list[str]) -> list[str]:
    out: list[str] = []
    for vertex_id in vertices:
        if not out or out[-1] != vertex_id:
            out.append(vertex_id)
    if len(out) > 1 and out[0] == out[-1]:
        out.pop()
    return out


def _remove_isolated_vertices(design: Design) -> None:
    used = {vid for edge in design.edges for vid in edge.vertices}
    used.update(vid for face in design.faces for vid in face.vertices)
    design.vertices = [vertex for vertex in design.vertices if vertex.id in used]


def _signed_area(coords: dict[str, np.ndarray], vertices: Sequence[str]) -> float:
    points = [coords[vid] for vid in vertices]
    area = 0.0
    for a, b in zip(points, points[1:] + points[:1]):
        area += float(a[0] * b[1] - b[0] * a[1])
    return 0.5 * area


def _face_area_sum(design: Design) -> float:
    coords = _coords(design)
    return sum(abs(_signed_area(coords, face.vertices)) for face in design.faces)


def _containing_face(design: Design, point: np.ndarray) -> Face | None:
    coords = _coords(design)
    for face in design.faces:
        vertices = [coords[vid] for vid in face.vertices]
        if point_in_polygon(point, vertices, tol=EPS):
            return face
    return None


def _coverage_report(design: Design, *, previous: Design | None) -> dict[str, Any]:
    actual = _face_area_sum(design)
    expected = design.topology.get("sheet_area")
    if expected is None and previous is not None:
        expected = previous.topology.get("sheet_area", _face_area_sum(previous))
        design.topology.setdefault("sheet_area", float(expected))
    if expected is None:
        expected = actual
    expected = float(expected)
    error = abs(actual - expected)
    rel = error / max(abs(expected), 1.0)
    return {"status": "pass" if rel <= 1.0e-7 else "fail", "actual_area": actual, "expected_area": expected, "relative_error": rel}


def _mesh_quality_strict(design: Design) -> dict[str, Any]:
    coords = _coords(design)
    min_area = float("inf")
    min_angle = float("inf")
    for face in design.faces:
        area = abs(_signed_area(coords, face.vertices))
        min_area = min(min_area, area)
        if area <= 1.0e-12:
            return {"status": "fail", "face": face.id, "min_area": area, "min_angle_deg": 0.0}
        for prev_id, vid, next_id in zip(face.vertices[-1:] + face.vertices[:-1], face.vertices, face.vertices[1:] + face.vertices[:1]):
            a = coords[prev_id] - coords[vid]
            b = coords[next_id] - coords[vid]
            denom = max(float(np.linalg.norm(a) * np.linalg.norm(b)), EPS)
            angle = math.degrees(math.acos(max(-1.0, min(1.0, float(np.dot(a, b) / denom)))))
            min_angle = min(min_angle, angle)
    status = "pass" if min_area > 1.0e-12 and min_angle > 1.0e-5 else "fail"
    return {"status": status, "min_area": min_area if math.isfinite(min_area) else 0.0, "min_angle_deg": min_angle if math.isfinite(min_angle) else 0.0}


def _unprocessed_intersections(design: Design) -> list[dict[str, str]]:
    coords = _coords(design)
    out: list[dict[str, str]] = []
    for i, edge_a in enumerate(design.edges):
        a0, a1 = (coords[v] for v in edge_a.vertices)
        for edge_b in design.edges[i + 1 :]:
            if set(edge_a.vertices) & set(edge_b.vertices):
                continue
            b0, b1 = (coords[v] for v in edge_b.vertices)
            hit = segment_intersection(a0, a1, b0, b1, tol=1.0e-9)
            if hit is not None and hit["kind"] == "point":
                out.append({"edge_a": edge_a.id, "edge_b": edge_b.id})
    return out


def _assert_id_stability(
    previous: Design,
    current: Design,
    *,
    touched_vertices: set[str],
    touched_edges: set[str],
    touched_faces: set[str],
) -> None:
    current_vertices = {row.id for row in current.vertices}
    current_edges = {row.id for row in current.edges}
    current_faces = {row.id for row in current.faces}
    for vertex in previous.vertices:
        if vertex.id not in touched_vertices and vertex.id not in current_vertices:
            raise InvariantError(f"untouched vertex id disappeared: {vertex.id}")
    for edge in previous.edges:
        if edge.id not in touched_edges and edge.id not in current_edges:
            raise InvariantError(f"untouched edge id disappeared: {edge.id}")
    for face in previous.faces:
        if face.id not in touched_faces and face.id not in current_faces:
            raise InvariantError(f"untouched face id disappeared: {face.id}")


def validation_report(design: Design) -> dict[str, Any]:
    """Run existing diagnostics and convert warning-level structural checks to fail-loud authoring validation."""

    diagnostics = run_diagnostics(design, run_id=canonical_design_hash(design)[:12])
    checks = diagnostics["checks"]
    blocking = []
    for name in ("topology_integrity", "mesh_quality", "self_intersection", "kawasaki", "maekawa"):
        check = checks.get(name, {})
        if check.get("status") != "pass":
            blocking.append({"check": name, "status": check.get("status"), "details": check})
    return {"status": "pass" if not blocking else "fail", "diagnostics": diagnostics, "blocking": blocking}
