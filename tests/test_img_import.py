"""Synthetic regression tests for scripts/img_to_playground.py."""
from __future__ import annotations

import sys
from pathlib import Path

import cv2
import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.img_to_playground import img_to_playground, img_to_svg  # noqa: E402

GREEN = (0, 255, 0)
RED = (0, 0, 255)
BLUE = (255, 0, 0)


def _pattern(*, thickness: int = 3, line_type: int = cv2.LINE_8) -> np.ndarray:
    image = np.full((256, 256, 3), 255, dtype=np.uint8)
    # Creases first, boundary last: this mimics a printed outline covering crease ends.
    cv2.line(image, (40, 40), (216, 216), RED, thickness, line_type)
    cv2.line(image, (216, 40), (40, 216), BLUE, thickness, line_type)
    cv2.rectangle(image, (40, 40), (216, 216), GREEN, thickness, line_type)
    return image


def _topology(payload: dict) -> tuple[int, int, int, tuple[int, int]]:
    model = payload["model"]
    creases = [h for h in model["hinges"] if h.get("kind") == "crease"]
    fold_angles = [float(h["rest_angle"]) for h in creases]
    return (
        model["node_count"],
        len(model["triangles"]),
        len(creases),
        (sum(angle < 0 for angle in fold_angles), sum(angle > 0 for angle in fold_angles)),
    )


def test_rgb_square_diagonals_payload_and_stats():
    payload, stats = img_to_playground(_pattern(), name="rgb_square", vert_tol=5.0)
    assert payload["schema"] == "origami_design_playground_v1"
    assert payload["provenance"]["source_format"] == "IMG"
    assert payload["units"]["length"] == "pixel"
    assert payload["meta"]["img_import"] == stats
    assert payload["model"]["node_count"] == 5
    assert len(payload["model"]["triangles"]) == 4
    assert _topology(payload) == (5, 4, 4, (2, 2))
    assert stats["segments_by_color"]["red"] == 1
    assert stats["segments_by_color"]["blue"] == 1
    assert stats["segments_by_color"]["green"] == 4
    assert stats["by_assign"] == {"M": 1, "V": 1, "B": 4}
    assert stats["fallback_segments"] >= 0
    assert stats["warnings"] == []


def test_thick_antialiased_lines_keep_same_topology():
    baseline, _ = img_to_playground(_pattern(), vert_tol=5.0)
    hand_drawn = _pattern(thickness=9, line_type=cv2.LINE_AA)
    cv2.GaussianBlur(hand_drawn, (3, 3), 0.7, dst=hand_drawn)
    payload, stats = img_to_playground(hand_drawn, vert_tol=7.0)
    assert _topology(payload) == _topology(baseline)
    assert stats["by_assign"] == {"M": 1, "V": 1, "B": 4}


def test_zero_color_channel_is_loud():
    image = _pattern()
    image[(image[:, :, 0] > 180) & (image[:, :, 1] < 80)] = 255  # erase blue/V
    _svg, stats = img_to_svg(image, vert_tol=5.0)
    assert stats["by_assign"]["V"] == 0
    assert "no blue/V segments detected" in stats["warnings"]
    assert any("single-colored" in warning for warning in stats["warnings"])


def test_black_printed_outline_is_accepted_as_boundary():
    image = _pattern()
    green = (image[:, :, 1] > 180) & (image[:, :, 0] < 80) & (image[:, :, 2] < 80)
    image[green] = (0, 0, 0)
    payload, stats = img_to_playground(image, vert_tol=5.0)
    assert _topology(payload) == (5, 4, 4, (2, 2))
    assert stats["segments_by_color"]["green"] == 0
    assert stats["segments_by_color"]["black"] == 4
    assert stats["by_assign"]["B"] == 4


def test_jpeg_quality_85_keeps_topology():
    baseline, _ = img_to_playground(_pattern(), vert_tol=5.0)
    ok, encoded = cv2.imencode(".jpg", _pattern(thickness=5, line_type=cv2.LINE_AA), [cv2.IMWRITE_JPEG_QUALITY, 85])
    assert ok
    decoded = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    payload, stats = img_to_playground(decoded, vert_tol=7.0)
    assert _topology(payload) == _topology(baseline)
    assert stats["by_assign"] == {"M": 1, "V": 1, "B": 4}


def test_crossing_lines_are_split_into_a_center_node():
    payload, _ = img_to_playground(_pattern(), vert_tol=5.0)
    coords = payload["model"]["positions0"]
    xs = [float(row[0]) for row in coords]
    ys = [float(row[1]) for row in coords]
    center = ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)
    assert any(abs(float(x) - center[0]) < 6 and abs(float(y) - center[1]) < 6 for x, y, _z in coords)
    assert len(payload["model"]["triangles"]) == 4


def test_open_boundary_is_loud_or_rejected():
    image = _pattern()
    cv2.line(image, (38, 100), (45, 155), (255, 255, 255), 14, cv2.LINE_8)
    try:
        _payload, stats = img_to_playground(image, vert_tol=5.0)
    except (ValueError, RuntimeError):
        return
    assert any("boundary is not closed" in warning for warning in stats["warnings"])


def test_server_ui_manifest_expose_img_import_contract():
    serve = (PROJECT_ROOT / "webdemo" / "serve.mjs").read_text()
    html = (PROJECT_ROOT / "webdemo" / "playground.html").read_text() + "\n" + (PROJECT_ROOT / "webdemo" / "ui" / "playground.js").read_text()
    assert '["img", "scripts/img_to_playground.py"]' in serve
    assert "expected fold|svg|dxf|img" in serve
    assert 'accept=".fold,.svg,.dxf,.png,.jpg,.jpeg' in html
    assert "const isImg = /\\.(png|jpe?g)$/i" in html
    assert "payload?.meta?.img_import?.warnings" in html
    assert (PROJECT_ROOT / "scripts" / "img_to_playground.py").is_file()
