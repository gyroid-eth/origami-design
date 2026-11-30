from __future__ import annotations

from pathlib import Path
import math

from .model import Design


def render_crease_diagnostic_svg(design: Design, path: Path, *, show_panel_hinges: bool = True) -> None:
    xs = [vertex.coord[0] for vertex in design.vertices]
    ys = [vertex.coord[1] for vertex in design.vertices]
    pad = 12.0
    min_x, max_x = min(xs) - pad, max(xs) + pad
    min_y, max_y = min(ys) - pad, max(ys) + pad
    width = max_x - min_x
    height = max_y - min_y
    coords = {vertex.id: vertex.coord for vertex in design.vertices}

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{min_x:.3f} {min_y:.3f} {width:.3f} {height:.3f}">',
        '<rect x="{:.3f}" y="{:.3f}" width="{:.3f}" height="{:.3f}" fill="white"/>'.format(
            min_x, min_y, width, height
        ),
    ]
    for edge in design.edges:
        if edge.role == "simulation_panel_hinge" and not show_panel_hinges:
            continue
        x0, y0 = coords[edge.vertices[0]]
        x1, y1 = coords[edge.vertices[1]]
        if edge.assignment == "M":
            color = "#d62728"
            dash = ""
            stroke_width = 1.4
        elif edge.assignment == "V":
            color = "#1f77b4"
            dash = ""
            stroke_width = 1.4
        elif edge.assignment == "B":
            color = "#222222"
            dash = ""
            stroke_width = 1.8
        else:
            color = "#999999"
            dash = ' stroke-dasharray="3 3"'
            stroke_width = 0.65
        lines.append(
            '<line x1="{:.6f}" y1="{:.6f}" x2="{:.6f}" y2="{:.6f}" '
            'stroke="{}" stroke-width="{}"{} stroke-linecap="round"/>'.format(
                x0, y0, x1, y1, color, stroke_width, dash
            )
        )
    for region in design.semantics.get("regions", []):
        if region.get("role") != "lock_region":
            continue
        for vertex_id in region.get("vertices", []):
            if vertex_id in coords:
                x, y = coords[vertex_id]
                lines.append(f'<circle cx="{x:.6f}" cy="{y:.6f}" r="2.6" fill="none" stroke="#111" stroke-width="1.2"/>')
    lines.append("</svg>")
    path.write_text("\n".join(lines) + "\n")


def render_cut_map_svg(design: Design, path: Path) -> None:
    """Printable A4-landscape cut map.

    Layout: top band = title + print-scale bar + legend, bottom band = assembly
    instruction, center = the crease pattern scaled to fill the page. The pattern
    is uniformly scaled (printed_scale reported in the title) and centered so it
    fills A4 instead of sitting tiny in a corner, and the legend/instruction live
    in dedicated margin bands so they never overlap the fold lines.
    """
    xs = [vertex.coord[0] for vertex in design.vertices]
    ys = [vertex.coord[1] for vertex in design.vertices]
    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    ptd_constraints = design.topology.get("ptd_constraints", [])
    ptd_edges = {
        edge_id
        for constraint in ptd_constraints
        for edge_id in constraint.get("affected_edges", [])
    }

    # A4 landscape page (mm) with dedicated bands so text never overlaps the pattern.
    page_w, page_h = 297.0, 210.0
    margin = 10.0
    top_band = 40.0
    bottom_band = 16.0
    area_x0, area_y0 = margin, top_band
    area_w = page_w - 2 * margin
    area_h = page_h - top_band - bottom_band

    pmin_x, pmax_x = min(xs), max(xs)
    pmin_y, pmax_y = min(ys), max(ys)
    pw = max(pmax_x - pmin_x, 1e-9)
    ph = max(pmax_y - pmin_y, 1e-9)
    scale = min(area_w / pw, area_h / ph) * 0.98
    off_x = area_x0 + (area_w - pw * scale) / 2.0
    off_y = area_y0 + (area_h - ph * scale) / 2.0

    def px(x: float) -> float:
        return off_x + (x - pmin_x) * scale

    def py(y: float) -> float:
        return off_y + (y - pmin_y) * scale

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{page_w:.1f}mm" height="{page_h:.1f}mm" viewBox="0 0 {page_w:.1f} {page_h:.1f}">',
        f'<rect x="0" y="0" width="{page_w:.1f}" height="{page_h:.1f}" fill="white"/>',
        f'<text x="{margin:.1f}" y="11" font-size="5.5" font-family="Arial" font-weight="bold">origami-design cut map</text>',
        # 50 mm print-verification bar (measure on the printout to confirm 100% scale)
        f'<line x1="{margin:.1f}" y1="20" x2="{margin + 50:.1f}" y2="20" stroke="#111" stroke-width="1.0"/>',
        f'<line x1="{margin:.1f}" y1="17.5" x2="{margin:.1f}" y2="22.5" stroke="#111" stroke-width="1.0"/>',
        f'<line x1="{margin + 50:.1f}" y1="17.5" x2="{margin + 50:.1f}" y2="22.5" stroke="#111" stroke-width="1.0"/>',
        f'<text x="{margin:.1f}" y="27.5" font-size="3.4" font-family="Arial">50 mm &#8212; print at 100% (no fit-to-page); measure this bar to verify. Printed scale {scale:.2f}x.</text>',
    ]

    if design.topology.get("tuck_constraints"):
        legend = [
            ("#d62728", "mountain fold"),
            ("#1f77b4", "valley fold"),
            ("#2ca02c", "tuck base fold (do not cut)"),
            ("#7b3294", "TUCK seam legs (fold/glue)"),
        ]
    elif ptd_constraints and not design.topology.get("weld_pairs"):
        legend = [
            ("#d62728", "mountain fold"),
            ("#1f77b4", "valley fold"),
            ("#111111", "boundary"),
            ("#ffbf00", "PTD affected crease"),
        ]
    else:
        legend = [
            ("#d62728", "mountain fold"),
            ("#1f77b4", "valley fold"),
            ("#111111", "cut / boundary"),
        ]
        if any(w.get("type") != "seam" for w in design.topology.get("weld_pairs", [])):
            legend.append(("#111111", "tape join: A to A"))
    seam_welds = [w for w in design.topology.get("weld_pairs", []) if w.get("type") == "seam"]
    if seam_welds:
        labels = "/".join(sorted({w.get("join_label", "S") for w in seam_welds}))
        legend.append(("#e67e22", f"seam: tape &#9655;{labels} to &#9665;{labels}"))
    # legend laid out as 2 columns x 2 rows in the top band, clear of the pattern
    legend_x0 = margin + 150.0
    for idx, (color, label) in enumerate(legend):
        col, row = idx % 2, idx // 2
        lx = legend_x0 + col * 70.0
        ly = 12.0 + row * 7.0
        lines.append(f'<line x1="{lx:.1f}" y1="{ly:.1f}" x2="{lx + 9:.1f}" y2="{ly:.1f}" stroke="{color}" stroke-width="1.4"/>')
        lines.append(f'<text x="{lx + 12:.1f}" y="{ly + 1.4:.1f}" font-size="3.4" font-family="Arial">{label}</text>')

    # divider under the top band
    lines.append(f'<line x1="{margin:.1f}" y1="{top_band - 4:.1f}" x2="{page_w - margin:.1f}" y2="{top_band - 4:.1f}" stroke="#ccc" stroke-width="0.4"/>')

    label_points: dict[str, tuple[float, float, str]] = {}

    def add_label_point(edge_id: str, marker: str, side: float) -> None:
        edge = design.edge(edge_id)
        x0, y0 = coords[edge.vertices[0]]
        x1, y1 = coords[edge.vertices[1]]
        dx, dy = x1 - x0, y1 - y0
        length = max((dx * dx + dy * dy) ** 0.5, 1e-9)
        # offsets in printed page mm, not pattern units, so labels stay next to
        # their edge whatever the printed scale is
        normal_mm, along_mm = 3.0 / scale, 1.6 / scale
        mx = (x0 + x1) * 0.5 + side * normal_mm * (-dy / length) + along_mm * (dx / length)
        my = (y0 + y1) * 0.5 + side * normal_mm * (dx / length) + along_mm * (dy / length)
        label_points[edge.id] = (mx, my, marker)

    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") == "seam":
            seam_label = weld.get("join_label", "S")
            for edge_a_id, edge_b_id in weld.get("edge_pairs", []):
                add_label_point(edge_a_id, f"&#9655;{seam_label}", -1.0)
                add_label_point(edge_b_id, f"&#9665;{seam_label}", 1.0)
            continue
        add_label_point(weld["edge_a"], "&#9655;A", -1.0)
        add_label_point(weld["edge_b"], "&#9665;A", 1.0)

    for edge in design.edges:
        if edge.role == "simulation_panel_hinge":
            continue
        x0, y0 = coords[edge.vertices[0]]
        x1, y1 = coords[edge.vertices[1]]
        if edge.role == "tuck_base_hinge":
            color, stroke_width, dash = "#2ca02c", 1.1, ' stroke-dasharray="2.5 1.6"'
        elif edge.role == "tuck_seam":
            color, stroke_width, dash = "#7b3294", 0.9, ' stroke-dasharray="3 1.6"'
        elif edge.role == "seam_joint":
            color, stroke_width, dash = "#e67e22", 1.1, ' stroke-dasharray="4 2"'
        elif edge.assignment == "M":
            color, stroke_width, dash = "#d62728", 0.6, ""
        elif edge.assignment == "V":
            color, stroke_width, dash = "#1f77b4", 0.6, ""
        elif edge.role == "wedge_cut":
            color, stroke_width, dash = "#111111", 1.1, ""
        elif edge.assignment in {"B", "C"}:
            color, stroke_width, dash = "#111111", 0.8, ""
        else:
            continue
        lines.append(
            '<line x1="{:.4f}" y1="{:.4f}" x2="{:.4f}" y2="{:.4f}" stroke="{}" stroke-width="{}"{} stroke-linecap="round"/>'.format(
                px(x0), py(y0), px(x1), py(y1), color, stroke_width, dash
            )
        )
        if edge.id in ptd_edges:
            lines.append(
                '<line x1="{:.4f}" y1="{:.4f}" x2="{:.4f}" y2="{:.4f}" stroke="#ffbf00" stroke-width="2.0" '
                'stroke-opacity="0.85" stroke-linecap="round"/>'.format(px(x0), py(y0), px(x1), py(y1))
            )
        if edge.id in label_points:
            mx, my, marker = label_points[edge.id]
            lines.append(f'<text x="{px(mx):.4f}" y="{py(my):.4f}" font-size="5" font-family="Arial" fill="#111">{marker}</text>')

    for tuck in design.topology.get("tuck_constraints", []):
        pts = [coords[vertex_id] for vertex_id in tuck["tuck_polygon"]]
        cx = sum(point[0] for point in pts) / len(pts) + 2.0
        cy = sum(point[1] for point in pts) / len(pts) - 2.0
        lines.append(f'<text x="{px(cx):.4f}" y="{py(cy):.4f}" font-size="5" font-family="Arial" fill="#7b3294">{tuck.get("paired_seam_label", "TUCK A")}</text>')

    instruction_y = page_h - 6.0
    if design.topology.get("tuck_constraints"):
        lines.append(f'<text x="{margin:.1f}" y="{instruction_y:.1f}" font-size="3.8" font-family="Arial">Fold TUCK A triangle under along the green base hinge; align the purple seam legs and glue. Do not cut the base.</text>')
    elif ptd_constraints and not design.topology.get("weld_pairs"):
        for constraint in ptd_constraints:
            vertex = constraint["vertex"]
            if vertex not in coords:
                continue
            x, y = coords[vertex]
            lines.append(f'<circle cx="{px(x):.4f}" cy="{py(y):.4f}" r="4.0" fill="none" stroke="#ffbf00" stroke-width="1.4"/>')
            lines.append(f'<text x="{px(x) + 5:.4f}" y="{py(y) - 5:.4f}" font-size="5" font-family="Arial" fill="#111">PTD A</text>')
        lines.append(f'<text x="{margin:.1f}" y="{instruction_y:.1f}" font-size="3.8" font-family="Arial">PTD A: precrease the whole Miura normally, then pop the marked vertex through to the opposite side. Do not cut or tape.</text>')
    elif seam_welds:
        labels = "/".join(sorted({w.get("join_label", "S") for w in seam_welds}))
        lines.append(
            f'<text x="{margin:.1f}" y="{instruction_y:.1f}" font-size="3.8" font-family="Arial">'
            f"Seam {labels}: roll the sheet and tape each &#9655;{labels} edge onto its &#9665;{labels} partner, "
            "edge-to-edge with no overlap.</text>"
        )
    else:
        lines.append(f'<text x="{margin:.1f}" y="{instruction_y:.1f}" font-size="3.8" font-family="Arial">Cut black wedge lines, then tape matching join labels together.</text>')
    lines.append("</svg>")
    path.write_text("\n".join(lines) + "\n")


def render_wedge_closeup_png(design: Design, path: Path, *, size_px: int = 900, radius_mm: float = 22.0) -> bool:
    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    weld = next((row for row in design.topology.get("weld_pairs", []) if row.get("type") == "wedge_join"), None)
    if weld is None:
        return False
    center_id = weld["vertex"]
    cx, cy = coords[center_id]
    min_x, max_x = cx - radius_mm, cx + radius_mm
    min_y, max_y = cy - radius_mm, cy + radius_mm
    scale = size_px / (2 * radius_mm)

    try:
        from PIL import Image, ImageDraw, ImageFont
    except Exception:
        return False

    image = Image.new("RGB", (size_px, size_px), "white")
    draw = ImageDraw.Draw(image)
    font = _pil_font(ImageFont, 28)

    def xy(point: tuple[float, float]) -> tuple[int, int]:
        x, y = point
        return int((x - min_x) * scale), int((y - min_y) * scale)

    def draw_label(edge_id: str, marker: str, side: float) -> None:
        edge = design.edge(edge_id)
        x0, y0 = coords[edge.vertices[0]]
        x1, y1 = coords[edge.vertices[1]]
        dx = x1 - x0
        dy = y1 - y0
        length = max(math.hypot(dx, dy), 1e-9)
        lx = (x0 + x1) * 0.5 + side * 4.0 * (-dy / length) + 2.0 * (dx / length)
        ly = (y0 + y1) * 0.5 + side * 4.0 * (dx / length) + 2.0 * (dy / length)
        draw.text(xy((lx, ly)), marker.replace("&#9655;", ">").replace("&#9665;", "<"), fill=(17, 17, 17), font=font)

    for edge in design.edges:
        if edge.role == "simulation_panel_hinge":
            continue
        p0 = coords[edge.vertices[0]]
        p1 = coords[edge.vertices[1]]
        if edge.assignment == "M":
            color = (214, 39, 40)
            width = 3
        elif edge.assignment == "V":
            color = (31, 119, 180)
            width = 3
        elif edge.role == "wedge_cut" or edge.assignment in {"B", "C"}:
            color = (17, 17, 17)
            width = 4 if edge.role == "wedge_cut" else 2
        else:
            continue
        draw.line([xy(p0), xy(p1)], fill=color, width=width)

    draw.ellipse((size_px // 2 - 7, size_px // 2 - 7, size_px // 2 + 7, size_px // 2 + 7), outline=(17, 17, 17), width=3)
    draw_label(weld["edge_a"], ">A", -1.0)
    draw_label(weld["edge_b"], "<A", 1.0)
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return True


def render_tuck_closeup_png(design: Design, path: Path, *, size_px: int = 900, radius_mm: float = 36.0) -> bool:
    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    tuck = next((row for row in design.topology.get("tuck_constraints", []) if row.get("type") == "tucked_beta_dart"), None)
    if tuck is None:
        return False
    center_id = tuck["vertex"]
    cx, cy = coords[center_id]
    min_x, max_x = cx - radius_mm, cx + radius_mm
    min_y, max_y = cy - radius_mm, cy + radius_mm
    scale = size_px / (2 * radius_mm)

    try:
        from PIL import Image, ImageDraw, ImageFont
    except Exception:
        return False

    image = Image.new("RGB", (size_px, size_px), "white")
    draw = ImageDraw.Draw(image)
    font = _pil_font(ImageFont, 28)

    def xy(point: tuple[float, float]) -> tuple[int, int]:
        x, y = point
        return int((x - min_x) * scale), int((y - min_y) * scale)

    for edge in design.edges:
        if edge.role == "simulation_panel_hinge":
            continue
        p0 = coords[edge.vertices[0]]
        p1 = coords[edge.vertices[1]]
        if edge.role == "tuck_base_hinge":
            color = (44, 160, 44)
            width = 6
        elif edge.role == "tuck_seam":
            color = (123, 50, 148)
            width = 5
        elif edge.assignment == "M":
            color = (214, 39, 40)
            width = 3
        elif edge.assignment == "V":
            color = (31, 119, 180)
            width = 3
        elif edge.assignment in {"B", "C"}:
            color = (17, 17, 17)
            width = 2
        else:
            continue
        draw.line([xy(p0), xy(p1)], fill=color, width=width)

    pts = [coords[vertex_id] for vertex_id in tuck["tuck_polygon"]]
    poly = [xy((point[0], point[1])) for point in pts]
    draw.polygon(poly, outline=(123, 50, 148), fill=None)
    lx = sum(point[0] for point in pts) / len(pts) + 2.0
    ly = sum(point[1] for point in pts) / len(pts) - 2.0
    draw.text(xy((lx, ly)), tuck.get("paired_seam_label", "TUCK A"), fill=(123, 50, 148), font=font)
    draw.ellipse((size_px // 2 - 7, size_px // 2 - 7, size_px // 2 + 7, size_px // 2 + 7), outline=(17, 17, 17), width=3)
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return True


def render_cut_map_overview_png(design: Design, path: Path, *, width_px: int = 1400) -> bool:
    try:
        from PIL import Image, ImageDraw, ImageFont
    except Exception:
        return False

    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    ptd_constraints = design.topology.get("ptd_constraints", [])
    ptd_edges = {
        edge_id
        for constraint in ptd_constraints
        for edge_id in constraint.get("affected_edges", [])
    }
    xs = [coord[0] for coord in coords.values()]
    ys = [coord[1] for coord in coords.values()]
    pad = 18.0
    min_x, max_x = min(xs) - pad, max(xs) + pad
    min_y, max_y = min(ys) - pad, max(ys) + pad
    width_mm = max_x - min_x
    height_mm = max_y - min_y
    scale = width_px / width_mm
    height_px = max(1, int(height_mm * scale))
    image = Image.new("RGB", (width_px, height_px), "white")
    draw = ImageDraw.Draw(image)
    font = _pil_font(ImageFont, 22)

    def xy(point: tuple[float, float]) -> tuple[int, int]:
        x, y = point
        return int((x - min_x) * scale), int((y - min_y) * scale)

    def label(edge_id: str, text: str, side: float) -> None:
        edge = design.edge(edge_id)
        x0, y0 = coords[edge.vertices[0]]
        x1, y1 = coords[edge.vertices[1]]
        dx = x1 - x0
        dy = y1 - y0
        length = max(math.hypot(dx, dy), 1e-9)
        lx = (x0 + x1) * 0.5 + side * 3.0 * (-dy / length) + 1.6 * (dx / length)
        ly = (y0 + y1) * 0.5 + side * 3.0 * (dx / length) + 1.6 * (dy / length)
        draw.text(xy((lx, ly)), text, fill=(17, 17, 17), font=font)

    for edge in design.edges:
        if edge.role == "simulation_panel_hinge":
            continue
        if edge.role == "tuck_base_hinge":
            color = (44, 160, 44)
            width = 5
        elif edge.role == "tuck_seam":
            color = (123, 50, 148)
            width = 4
        elif edge.role == "seam_joint":
            color = (230, 126, 34)
            width = 4
        elif edge.assignment == "M":
            color = (214, 39, 40)
            width = 3
        elif edge.assignment == "V":
            color = (31, 119, 180)
            width = 3
        elif edge.role == "wedge_cut":
            color = (17, 17, 17)
            width = 5
        elif edge.assignment in {"B", "C"}:
            color = (17, 17, 17)
            width = 3
        else:
            continue
        if edge.id in ptd_edges:
            draw.line([xy(coords[edge.vertices[0]]), xy(coords[edge.vertices[1]])], fill=(255, 191, 0), width=width + 2)
        draw.line([xy(coords[edge.vertices[0]]), xy(coords[edge.vertices[1]])], fill=color, width=width)

    for weld in design.topology.get("weld_pairs", []):
        if weld.get("type") == "seam":
            seam_label = weld.get("join_label", "S")
            for edge_a_id, edge_b_id in weld.get("edge_pairs", []):
                label(edge_a_id, f">{seam_label}", -1.0)
                label(edge_b_id, f"<{seam_label}", 1.0)
            continue
        label(weld["edge_a"], ">A", -1.0)
        label(weld["edge_b"], "<A", 1.0)
    for tuck in design.topology.get("tuck_constraints", []):
        pts = [coords[vertex_id] for vertex_id in tuck["tuck_polygon"]]
        lx = sum(point[0] for point in pts) / len(pts) + 2.0
        ly = sum(point[1] for point in pts) / len(pts) - 2.0
        draw.text(xy((lx, ly)), tuck.get("paired_seam_label", "TUCK A"), fill=(123, 50, 148), font=font)
    for constraint in ptd_constraints:
        vertex = constraint["vertex"]
        if vertex not in coords:
            continue
        x, y = xy(coords[vertex])
        draw.ellipse((x - 18, y - 18, x + 18, y + 18), outline=(255, 191, 0), width=4)
        draw.text((x + 20, y - 36), "PTD A", fill=(17, 17, 17), font=font)

    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return True


def render_ptd_closeup_png(design: Design, path: Path, *, size_px: int = 900, radius_mm: float = 28.0) -> bool:
    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    constraint = next(iter(design.topology.get("ptd_constraints", [])), None)
    if constraint is None:
        return False
    center_id = constraint["vertex"]
    if center_id not in coords:
        return False
    affected = set(constraint.get("affected_edges", []))
    cx, cy = coords[center_id]
    min_x, max_x = cx - radius_mm, cx + radius_mm
    min_y, max_y = cy - radius_mm, cy + radius_mm
    scale = size_px / (2 * radius_mm)

    try:
        from PIL import Image, ImageDraw, ImageFont
    except Exception:
        return False

    image = Image.new("RGB", (size_px, size_px), "white")
    draw = ImageDraw.Draw(image)
    font = _pil_font(ImageFont, 26)

    def xy(point: tuple[float, float]) -> tuple[int, int]:
        x, y = point
        return int((x - min_x) * scale), int((y - min_y) * scale)

    for edge in design.edges:
        if edge.role == "simulation_panel_hinge":
            continue
        if center_id not in edge.vertices and edge.id not in affected:
            continue
        p0 = coords[edge.vertices[0]]
        p1 = coords[edge.vertices[1]]
        if edge.assignment == "M":
            color = (214, 39, 40)
            width = 5
        elif edge.assignment == "V":
            color = (31, 119, 180)
            width = 5
        elif edge.assignment in {"B", "C"}:
            color = (17, 17, 17)
            width = 3
        else:
            continue
        if edge.id in affected:
            draw.line([xy(p0), xy(p1)], fill=(255, 191, 0), width=width + 3)
        draw.line([xy(p0), xy(p1)], fill=color, width=width)

    center = xy((cx, cy))
    draw.ellipse((center[0] - 18, center[1] - 18, center[0] + 18, center[1] + 18), outline=(17, 17, 17), width=4)
    draw.text((center[0] + 24, center[1] - 38), "PTD A", fill=(17, 17, 17), font=font)
    draw.rectangle((18, 18, 650, 62), fill="white")
    draw.text((24, 24), "Pop through after precreasing. Do not cut or tape.", fill=(17, 17, 17), font=font)
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return True


def _pil_font(image_font: object, size: int) -> object:
    for name in ["Arial.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf"]:
        try:
            return image_font.truetype(name, size)
        except Exception:
            pass
    try:
        return image_font.load_default(size=size)
    except TypeError:
        return image_font.load_default()


def render_svg(design: Design, path: Path, *, show_panel_hinges: bool = True) -> None:
    render_crease_diagnostic_svg(design, path, show_panel_hinges=show_panel_hinges)


def render_png_if_available(design: Design, path: Path) -> bool:
    try:
        import matplotlib.pyplot as plt
    except Exception:
        return _render_png_with_pillow(design, path)
    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    fig, ax = plt.subplots(figsize=(8, 4), dpi=150)
    for edge in design.edges:
        x0, y0 = coords[edge.vertices[0]]
        x1, y1 = coords[edge.vertices[1]]
        if edge.assignment == "M":
            color = "#d62728"
            lw = 1.1
            ls = "-"
        elif edge.assignment == "V":
            color = "#1f77b4"
            lw = 1.1
            ls = "-"
        elif edge.assignment == "B":
            color = "#222222"
            lw = 1.3
            ls = "-"
        else:
            color = "#999999"
            lw = 0.55
            ls = "--"
        ax.plot([x0, x1], [y0, y1], color=color, linewidth=lw, linestyle=ls)
    for region in design.semantics.get("regions", []):
        if region.get("role") == "lock_region":
            for vertex_id in region.get("vertices", []):
                x, y = coords[vertex_id]
                ax.scatter([x], [y], s=18, facecolors="none", edgecolors="#111111")
    ax.set_aspect("equal")
    ax.axis("off")
    fig.savefig(path, bbox_inches="tight", pad_inches=0.05)
    plt.close(fig)
    return True


def _render_png_with_pillow(design: Design, path: Path) -> bool:
    try:
        from PIL import Image, ImageDraw
    except Exception:
        return False

    coords = {vertex.id: vertex.coord for vertex in design.vertices}
    xs = [coord[0] for coord in coords.values()]
    ys = [coord[1] for coord in coords.values()]
    pad = 16.0
    scale = 6.0
    min_x, max_x = min(xs) - pad, max(xs) + pad
    min_y, max_y = min(ys) - pad, max(ys) + pad
    width = max(1, int((max_x - min_x) * scale))
    height = max(1, int((max_y - min_y) * scale))
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)

    def xy(vertex_id: str) -> tuple[int, int]:
        x, y = coords[vertex_id]
        return int((x - min_x) * scale), int((y - min_y) * scale)

    for edge in design.edges:
        if edge.assignment == "M":
            color = (214, 39, 40)
            line_width = 3
        elif edge.assignment == "V":
            color = (31, 119, 180)
            line_width = 3
        elif edge.assignment == "B":
            color = (34, 34, 34)
            line_width = 4
        else:
            color = (155, 155, 155)
            line_width = 1
        draw.line([xy(edge.vertices[0]), xy(edge.vertices[1])], fill=color, width=line_width)

    for region in design.semantics.get("regions", []):
        if region.get("role") != "lock_region":
            continue
        for vertex_id in region.get("vertices", []):
            x, y = xy(vertex_id)
            r = 8
            draw.ellipse((x - r, y - r, x + r, y + r), outline=(17, 17, 17), width=3)
    image.save(path)
    return True
