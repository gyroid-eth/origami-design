from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .model import Design


def fold_dict(design: Design) -> dict[str, Any]:
    vertex_index = {vertex.id: idx for idx, vertex in enumerate(design.vertices)}
    return {
        "file_spec": 1.2,
        "file_creator": "Codex origami_design v0.1",
        "file_author": "shutoito",
        "file_title": design.title,
        "file_classes": ["singleModel"],
        "frame_classes": ["creasePattern"],
        "frame_attributes": ["2D"],
        "vertices_coords": [[vertex.coord[0], vertex.coord[1]] for vertex in design.vertices],
        "edges_vertices": [[vertex_index[a], vertex_index[b]] for a, b in (edge.vertices for edge in design.edges)],
        "edges_assignment": [edge.assignment for edge in design.edges],
        "edges_foldAngle": [edge.target_fold_angle_deg for edge in design.edges],
        "faces_vertices": [[vertex_index[v] for v in face.vertices] for face in design.faces],
        "x_origami_design_edge_ids": [edge.id for edge in design.edges],
        "x_origami_design_face_ids": [face.id for face in design.faces],
        "x_origami_design_vertex_ids": [vertex.id for vertex in design.vertices],
        "x_origami_design_weld_pairs": design.topology.get("weld_pairs", []),
        "x_origami_design_tuck_constraints": design.topology.get("tuck_constraints", []),
        "x_origami_design_layer_order": design.topology.get("layer_order", []),
        "x_origami_design_semantics": design.semantics,
    }


def simulator_profile(design: Design) -> dict[str, Any]:
    defaults = design.materials["defaults"]
    return {
        "profile": "origami_simulator_default",
        "edge_roles": {
            "physical_crease": {"is_manufacturing_crease": True, "is_simulation_hinge": True},
            "panel_hinge": {"is_manufacturing_crease": False, "is_simulation_hinge": True},
            "boundary_or_cut": {"is_manufacturing_crease": False, "is_simulation_hinge": False},
        },
        "stiffness": {
            "creaseStiffness": defaults["crease_stiffness"],
            "panelStiffness": defaults["panel_stiffness"],
            "axialStiffness": defaults["axial_stiffness"],
            "faceStiffness": defaults["face_stiffness"],
        },
    }


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def write_design_outputs(design: Design, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    design.exports = {
        "fold": "pattern.fold",
        "cut_map_svg": "cut_map.svg",
        "crease_diagnostic_svg": "crease_diagnostic.svg",
        "sim_profile": "origami_simulator_default",
    }
    design.operators.append(
        {
            "op": "export_fold",
            "params": {"sim_profile": "origami_simulator_default", "include_design_ids": True},
            "diagnostics_ref": "diagnostics.steps.5",
        }
    )
    write_json(out_dir / "design.json", design.to_dict())
    write_json(out_dir / "pattern.fold", fold_dict(design))
    write_json(out_dir / "simulator_profile.json", simulator_profile(design))
