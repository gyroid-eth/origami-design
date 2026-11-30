// ===========================================================================
// Static design thumbnail for ledger rows (Shuto usage feedback 2026-07-17:
// "モデル名と小さい 3D preview くらいはほしい").
//
// This is the smallest possible cousin of DESIGN_model_ledger's static ghost:
// it draws the design's SAVED geometry straight from the stored payload —
// `current_state.positions` through `model.triangles` — and never touches the
// solver or the live world. So it cannot perturb the simulation, and it costs
// nothing per frame: one raster per distinct payload, reused forever after.
//
// Colour discipline (§2/§9 #11): no gold, no strain map, no new hues. The shape
// is read purely through shading between two existing text tones, the way the
// canvas reads paper in moonlight — lightness, not colour, carries the fold.
// ===========================================================================

// A fixed three-quarter view. A flat sheet seen from straight above is a
// rectangle, which would make every unfolded design identical; tilting means
// fold 0 and fold 54% are distinguishable at 44px.
const YAW = Math.PI * 0.22;
const PITCH = Math.PI * 0.30;

export const THUMBNAIL_UNAVAILABLE = Object.freeze({
  noPositions: "design has no saved positions (current_state.positions) — nothing to draw",
  noTriangles: "design has no faces (model.triangles) — nothing to draw",
  degenerate: "design geometry is degenerate (zero extent)",
});

function project(point) {
  const [x, y, z] = point;
  const cy = Math.cos(YAW), sy = Math.sin(YAW);
  const cp = Math.cos(PITCH), sp = Math.sin(PITCH);
  const rx = x * cy + z * sy;
  const rz = -x * sy + z * cy;
  const ry = y * cp - rz * sp;
  const depth = y * sp + rz * cp;
  return [rx, -ry, depth];
}

// Pure geometry step, exported so it can be tested in Node without a canvas.
// Returns null (with a reason) rather than an empty picture when the payload
// cannot support a drawing — an absent thumbnail must be explainable.
export function thumbnailGeometry(payload, { width = 96, height = 44, pad = 3 } = {}) {
  const positions = payload?.current_state?.positions;
  const triangles = payload?.model?.triangles;
  if (!Array.isArray(positions) || positions.length === 0) {
    return { ok: false, reason: THUMBNAIL_UNAVAILABLE.noPositions };
  }
  if (!Array.isArray(triangles) || triangles.length === 0) {
    return { ok: false, reason: THUMBNAIL_UNAVAILABLE.noTriangles };
  }
  const projected = [];
  for (const point of positions) {
    if (!Array.isArray(point) || point.length < 3 || !point.every((v) => Number.isFinite(Number(v)))) {
      return { ok: false, reason: THUMBNAIL_UNAVAILABLE.noPositions };
    }
    projected.push(project(point.map(Number)));
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of projected) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const span = Math.max(spanX, spanY);
  if (!Number.isFinite(span) || span <= 1e-9) {
    return { ok: false, reason: THUMBNAIL_UNAVAILABLE.degenerate };
  }
  // Uniform scale (no aspect distortion) and centred: a squashed thumbnail would
  // misreport the design's proportions.
  const scale = Math.min((width - pad * 2) / span, (height - pad * 2) / span);
  const offsetX = (width - spanX * scale) / 2 - minX * scale;
  const offsetY = (height - spanY * scale) / 2 - minY * scale;
  const screen = projected.map(([x, y, depth]) => [x * scale + offsetX, y * scale + offsetY, depth]);

  const faces = [];
  for (const triangle of triangles) {
    if (!Array.isArray(triangle) || triangle.length < 3) continue;
    const [a, b, c] = triangle;
    if (![a, b, c].every((i) => Number.isInteger(i) && i >= 0 && i < screen.length)) continue;
    const pa = screen[a], pb = screen[b], pc = screen[c];
    // Painter's algorithm needs a per-face depth; the mean is enough for a sheet.
    const depth = (pa[2] + pb[2] + pc[2]) / 3;
    // Screen-space winding stands in for the surface normal: how edge-on a facet
    // sits is what makes a fold legible at this size.
    const area = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pc[0] - pa[0]) * (pb[1] - pa[1]);
    faces.push({ points: [pa, pb, pc].map(([x, y]) => [x, y]), depth, area });
  }
  if (!faces.length) return { ok: false, reason: THUMBNAIL_UNAVAILABLE.noTriangles };
  faces.sort((a, b) => a.depth - b.depth);
  const maxArea = faces.reduce((max, face) => Math.max(max, Math.abs(face.area)), 0) || 1;
  return { ok: true, width, height, faces, maxArea };
}

function mix(a, b, t) {
  const k = Math.min(1, Math.max(0, t));
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * k));
}

// --m7-txt-3 → --m7-txt-2: the dim end of the ladder, so a 44px thumbnail reads
// as a quiet object in the row and never competes with the numbers (§2).
const SHADE_DARK = [92, 112, 136];
const SHADE_LIGHT = [154, 172, 190];

export function drawThumbnail(context, geometry) {
  if (!geometry?.ok) return false;
  context.clearRect(0, 0, geometry.width, geometry.height);
  for (const face of geometry.faces) {
    const facing = Math.min(1, Math.abs(face.area) / geometry.maxArea);
    const [r, g, b] = mix(SHADE_DARK, SHADE_LIGHT, 0.25 + facing * 0.75);
    context.fillStyle = `rgb(${r}, ${g}, ${b})`;
    context.beginPath();
    context.moveTo(face.points[0][0], face.points[0][1]);
    context.lineTo(face.points[1][0], face.points[1][1]);
    context.lineTo(face.points[2][0], face.points[2][1]);
    context.closePath();
    context.fill();
    // Hairline in the same tone welds coplanar triangles into one panel instead
    // of showing the triangulation's interior diagonals as seams.
    context.strokeStyle = `rgb(${r}, ${g}, ${b})`;
    context.lineWidth = 0.5;
    context.stroke();
  }
  return true;
}

export function renderThumbnailDataUrl(payload, options = {}) {
  const width = options.width ?? 96;
  const height = options.height ?? 44;
  const scale = options.scale ?? 2;
  const geometry = thumbnailGeometry(payload, { width, height });
  if (!geometry.ok) return { ok: false, reason: geometry.reason };
  const canvas = (options.document || document).createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  if (!context) return { ok: false, reason: "canvas 2d context unavailable" };
  context.scale(scale, scale);
  drawThumbnail(context, geometry);
  return { ok: true, dataUrl: canvas.toDataURL("image/png"), width, height };
}
