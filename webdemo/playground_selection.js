export function edgeKey(a, b) {
  const left = Number(a);
  const right = Number(b);
  return left < right ? `${left},${right}` : `${right},${left}`;
}

export function canonicalNodeId(node) {
  return `canonical-node:${Number(node)}`;
}

export function canonicalEdgeId(edge) {
  if (!Array.isArray(edge) || edge.length < 2) return null;
  return `canonical-edge:${edgeKey(edge[0], edge[1])}`;
}

export function canonicalFaceId(faceIndex) {
  return `canonical-face:${Number(faceIndex)}`;
}

// ⑫ 共同注視: one label formatter shared by every surface (CP labels, 3D sprites,
// twin/getState) so the human hover string and the AI-quoted id are byte-identical.
// Renders a signed dihedral: 25.8 -> "+25.8°", -150 -> "-150.0°", 0 -> "+0.0°".
export function formatDihedralDeg(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return null;
  const rounded = n.toFixed(1);
  return `${n < 0 ? "" : "+"}${rounded}°`;
}

// ⑫ 共同注視 R3 (Shuto実機フィードバック 2026-07-06): "canonical-edge:" on every
// chip is zero-information decoration once you know what surface you're looking
// at. Machine layer (getState/exportJson/playgroundAPI args/twin) stays the full
// canonical-* string — unchanged, byte-match tests still hold. Display layer
// (3D chips, CP tags, right-panel readout) shows the short form instead. ONE
// conversion function, reused everywhere text is rendered for a human:
//   canonical-node:139     -> N139
//   canonical-edge:83,139  -> E83,139
//   canonical-face:42      -> F42
export function displayId(canonicalId) {
  const id = String(canonicalId ?? "");
  if (id.startsWith("canonical-node:")) return `N${id.slice("canonical-node:".length)}`;
  if (id.startsWith("canonical-edge:")) return `E${id.slice("canonical-edge:".length)}`;
  if (id.startsWith("canonical-face:")) return `F${id.slice("canonical-face:".length)}`;
  return id;
}

// Inverse of displayId. Returns the input unchanged if it isn't a recognized
// short form (so passing an already-canonical id through is a safe no-op).
export function canonicalIdFromDisplay(display) {
  const id = String(display ?? "");
  if (/^N\d+$/.test(id)) return `canonical-node:${id.slice(1)}`;
  if (/^E\d+,\d+$/.test(id)) return `canonical-edge:${id.slice(1)}`;
  if (/^F\d+$/.test(id)) return `canonical-face:${id.slice(1)}`;
  return id;
}

// playgroundAPI id ARGUMENTS accept either form — poking at the console with the
// short id you just read off a chip should just work, not require re-typing the
// full canonical-edge:a,b string.
export function canonicalizeIncomingId(id) {
  const s = String(id ?? "");
  if (/^canonical-(node|edge|face):/.test(s)) return s;
  return canonicalIdFromDisplay(s);
}

// Sign convention (measured, intact/undamaged region): M ≈ −69°, V ≈ +68°.
// A "smoothed" crease (PTD-style local flattening, or just near-flat at rest) has
// too small a magnitude for its sign to mean anything — checked before flip.
// (One threshold for both smoothed-cutoff and flip-gate — a worked example from
// the spec, V at -14.2°, is called "flipped", which only holds if the smoothed
// cutoff is <=10°, not the originally-suggested 15°.)
export const GAZE_SMOOTHED_THRESHOLD_DEG = 10;

// Does the live dihedral's sign match what the M/V assignment predicts?
// Returns null when there's no assignment or no live angle to judge (badge omitted).
export function gazeConsistencyBadge(assignment, currentDihedralDeg) {
  if (assignment !== "M" && assignment !== "V") return null;
  const n = Number(currentDihedralDeg);
  if (!Number.isFinite(n)) return null;
  if (Math.abs(n) < GAZE_SMOOTHED_THRESHOLD_DEG) return "smoothed";
  const expectedSign = assignment === "M" ? -1 : 1;
  return Math.sign(n) === expectedSign ? "✓" : "flipped ⚠"; // ✓ / flipped ⚠
}

// Compose the co-gaze DISPLAY label from a canonical id plus optional role/angle:
//   canonicalGazeLabel({ id: "canonical-edge:83,139", assignment: "M", currentDihedralDeg: -55.8 })
//     -> "E83,139 · M -55.8° ✓"
// The short displayId() is always the FIRST token; canonicalIdFromGazeLabel() below
// recovers the full canonical-* machine id from it.
export function canonicalGazeLabel(info = {}) {
  const parts = [displayId(info?.id)];
  const assignment = info?.assignment;
  if (assignment === "M" || assignment === "V") {
    const angle = formatDihedralDeg(info?.currentDihedralDeg);
    const badge = gazeConsistencyBadge(assignment, info?.currentDihedralDeg);
    const seg = [assignment, angle, badge].filter(Boolean).join(" ");
    if (seg) parts.push(seg);
  } else if (info?.role === "boundary") {
    parts.push("boundary");
  } else if (info?.role === "facet") {
    parts.push("facet");
  }
  return parts.join(" · ");
}

// Inverse of canonicalGazeLabel: recovers the full canonical-* machine id from a
// gaze label's first (display-form) token.
export function canonicalIdFromGazeLabel(label) {
  if (label == null) return "";
  return canonicalIdFromDisplay(String(label).split(" · ")[0]);
}

export function normalizeIds(ids) {
  return Array.isArray(ids) ? ids : [ids];
}

function integerLike(value) {
  return Number.isInteger(Number(value)) && String(value).trim() !== "";
}

export function selectionCandidates(value, type = null) {
  if (value == null) return [];
  if (type === "edge" && Array.isArray(value) && value.length >= 2) {
    const id = canonicalEdgeId(value);
    return id ? [id] : [];
  }
  if (type === "face" && integerLike(value)) {
    return [canonicalFaceId(value), `face:${Number(value)}`, String(value)];
  }
  if ((type === "node" || type === "vertex") && integerLike(value)) {
    return [canonicalNodeId(value), `v_${Number(value)}`, String(value)];
  }
  return [String(value)];
}

function appendResolved(out, value, type, exists) {
  const candidates = selectionCandidates(value, type);
  const resolved = candidates.find((candidate) => exists(candidate)) || candidates[0];
  if (resolved != null && !out.includes(resolved)) out.push(resolved);
}

export function normalizeSelectionInput(input, exists = () => true) {
  const out = [];
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const value of normalizeIds(input.vertices ?? input.nodes ?? [])) appendResolved(out, value, "node", exists);
    for (const value of normalizeIds(input.edges ?? [])) appendResolved(out, value, "edge", exists);
    for (const value of normalizeIds(input.faces ?? [])) appendResolved(out, value, "face", exists);
    for (const value of normalizeIds(input.ids ?? input.selection ?? [])) appendResolved(out, value, null, exists);
    return out.filter((id) => exists(id));
  }
  for (const value of normalizeIds(input)) appendResolved(out, value, null, exists);
  return out.filter((id) => exists(id));
}

export function applySelectionSet(currentIds, id, options = {}) {
  const cleanId = String(id);
  if (options.toggle) {
    const next = currentIds.filter((row) => row !== cleanId);
    if (next.length === currentIds.length) next.push(cleanId);
    return next;
  }
  return [cleanId];
}

export function distancePointToSegment(point, start, end) {
  const [px, py] = point;
  const [ax, ay] = start;
  const [bx, by] = end;
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  if (length2 <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function pointInPolygon(point, polygon) {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (distancePointToSegment(point, [xi, yi], [xj, yj]) <= 1e-9) return true;
    const denom = yj - yi;
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (Math.abs(denom) > 1e-12 ? denom : 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function adaptiveNodeHitRadius(maxRadius, minIncidentSpan) {
  const maximum = Number(maxRadius);
  if (!(maximum > 0)) return 0;
  const span = Number(minIncidentSpan);
  if (!(span > 0)) return maximum;
  // Preserve an edge-selectable interior even when a dense CP renders an edge
  // only a few pixels long. Long/sparse edges retain the normal 10 CSS-px halo.
  return Math.min(maximum, span * 0.3);
}

export function hitCreasePattern(point, nodes, edges, faces, options = {}) {
  const nodeRadius = Number(options.nodeRadius ?? 10);
  const edgeRadius = Number(options.edgeRadius ?? 10);
  let bestNode = null;
  let bestNodeDistance = Infinity;
  for (const node of nodes) {
    const candidateRadius = Number(node.radius);
    const hitRadius = Number.isFinite(candidateRadius)
      ? Math.max(0, Math.min(nodeRadius, candidateRadius))
      : nodeRadius;
    const distance = Math.hypot(point[0] - node.point[0], point[1] - node.point[1]);
    if (distance < hitRadius && distance < bestNodeDistance) {
      bestNode = { id: node.id, type: "vertex" };
      bestNodeDistance = distance;
    }
  }
  if (bestNode) return bestNode;

  let bestEdge = null;
  let bestEdgeDistance = edgeRadius;
  for (const edge of edges) {
    const distance = distancePointToSegment(point, edge.points[0], edge.points[1]);
    if (distance < bestEdgeDistance) {
      bestEdge = { id: edge.id, type: "edge" };
      bestEdgeDistance = distance;
    }
  }
  if (bestEdge) return bestEdge;

  for (const face of faces) {
    if (pointInPolygon(point, face.points)) return { id: face.id, type: "face" };
  }
  return null;
}
