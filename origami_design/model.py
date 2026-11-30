from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any


SCHEMA_VERSION = "origami-design-0.1"


@dataclass
class Vertex:
    id: str
    coord: tuple[float, float]
    meta: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"id": self.id, "coord": [self.coord[0], self.coord[1]]}
        out.update(self.meta)
        return out


@dataclass
class Edge:
    id: str
    vertices: tuple[str, str]
    assignment: str
    target_fold_angle_deg: float | None
    role: str
    is_manufacturing_crease: bool
    is_simulation_hinge: bool
    k_crease: float | None = 0.7
    k_panel: float | None = None
    meta: dict[str, Any] = field(default_factory=dict)

    def key(self) -> tuple[str, str]:
        return tuple(sorted(self.vertices))

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "vertices": list(self.vertices),
            "assignment": self.assignment,
            "target_fold_angle_deg": self.target_fold_angle_deg,
            "role": self.role,
            "is_manufacturing_crease": self.is_manufacturing_crease,
            "is_simulation_hinge": self.is_simulation_hinge,
            "k_crease": self.k_crease,
            "k_panel": self.k_panel,
        }
        out.update(self.meta)
        return out


@dataclass
class Face:
    id: str
    vertices: list[str]
    role: str = "rigid_panel"
    meta: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"id": self.id, "vertices": list(self.vertices), "role": self.role}
        out.update(self.meta)
        return out


@dataclass
class Design:
    design_id: str
    title: str
    units: str
    source: dict[str, Any]
    vertices: list[Vertex]
    edges: list[Edge]
    faces: list[Face]
    semantics: dict[str, Any]
    topology: dict[str, Any]
    materials: dict[str, Any]
    operators: list[dict[str, Any]]
    exports: dict[str, Any] = field(default_factory=dict)

    def copy(self, *, design_id: str | None = None, title: str | None = None) -> "Design":
        new = deepcopy(self)
        if design_id is not None:
            new.design_id = design_id
        if title is not None:
            new.title = title
        return new

    def vertex(self, vertex_id: str) -> Vertex:
        for vertex in self.vertices:
            if vertex.id == vertex_id:
                return vertex
        raise KeyError(vertex_id)

    def edge(self, edge_id: str) -> Edge:
        for edge in self.edges:
            if edge.id == edge_id:
                return edge
        raise KeyError(edge_id)

    def incident_edges(self, vertex_id: str, *, manufacturing_only: bool = True) -> list[Edge]:
        return [
            edge
            for edge in self.edges
            if vertex_id in edge.vertices and (edge.is_manufacturing_crease or not manufacturing_only)
        ]

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "design_id": self.design_id,
            "title": self.title,
            "units": self.units,
            "source": self.source,
            "geometry": {
                "vertices": [vertex.to_dict() for vertex in self.vertices],
                "edges": [edge.to_dict() for edge in self.edges],
                "faces": [face.to_dict() for face in self.faces],
            },
            "topology": self.topology,
            "semantics": self.semantics,
            "materials": self.materials,
            "operators": self.operators,
            "exports": self.exports,
        }


def default_materials() -> dict[str, Any]:
    return {
        "defaults": {
            "panel_stiffness": 0.7,
            "crease_stiffness": 0.7,
            "axial_stiffness": 20.0,
            "face_stiffness": 0.2,
            "thickness": 0.2,
        },
        "edge_overrides": [],
    }
