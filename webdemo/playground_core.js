export const MAX_FLAT_REST_DEG = 178.0;
export const OPEN_FOLD_LOCK_PERCENT = 0.005;
export const FLAT_FOLD_LOCK_PERCENT = 0.995;
export const FOLD_PROGRESS_MAX = 1.0;

const EPS = 1.0e-12;

function clamp01(value) {
  return Math.max(0, Math.min(1, Number(value)));
}

export function normalizeFoldProgress(value, fallback = 1.0) {
  const raw = Number(value);
  const clean = Number.isFinite(raw) ? raw : Number(fallback);
  return Math.max(0, Math.min(FOLD_PROGRESS_MAX, Number.isFinite(clean) ? clean : 1.0));
}

export function normalizeRestDepth(value, fallback = 1.0) {
  return normalizeFoldProgress(value, fallback);
}

export function defaultProgressFromPlaygroundPayload(payload) {
  const explicit = Number(
    payload?.default_progress
      ?? payload?.defaultProgress
      ?? payload?.provenance?.default_progress
      ?? payload?.provenance?.bistability?.default_progress,
  );
  if (Number.isFinite(explicit) && explicit >= 0) return normalizeFoldProgress(explicit);
  const legacyDepth = Number(payload?.provenance?.bistability?.rest_depth);
  if (Number.isFinite(legacyDepth) && legacyDepth >= 0) return normalizeFoldProgress(legacyDepth);
  const candidates = [
    payload?.provenance?.bistability?.rest_template,
    payload?.description,
  ].filter((value) => typeof value === "string");
  for (const text of candidates) {
    const match = text.match(/rest_depth\s+([0-9]*\.?[0-9]+)/i);
    if (!match) continue;
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed >= 0) return normalizeFoldProgress(parsed);
  }
  return 1.0;
}

export function restDepthFromPlaygroundPayload(payload) {
  return defaultProgressFromPlaygroundPayload(payload);
}

function edgeKey(a, b) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function applyTransform(transform, point) {
  const { matrix, offset } = transform;
  return [
    matrix[0] * point[0] + matrix[1] * point[1] + offset[0],
    matrix[2] * point[0] + matrix[3] * point[1] + offset[1],
  ];
}

function reflectionTransform(p0, p1) {
  const axis = [p1[0] - p0[0], p1[1] - p0[1]];
  const length = Math.hypot(axis[0], axis[1]);
  if (length <= EPS) return { matrix: [1, 0, 0, 1], offset: [0, 0] };
  const ux = axis[0] / length;
  const uy = axis[1] / length;
  const matrix = [
    2 * ux * ux - 1,
    2 * ux * uy,
    2 * ux * uy,
    2 * uy * uy - 1,
  ];
  const offset = [
    p0[0] - matrix[0] * p0[0] - matrix[1] * p0[1],
    p0[1] - matrix[2] * p0[0] - matrix[3] * p0[1],
  ];
  return { matrix, offset };
}

function composeReflection(reflection, current) {
  const a = reflection.matrix;
  const b = current.matrix;
  const matrix = [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
  ];
  const offset = [
    a[0] * current.offset[0] + a[1] * current.offset[1] + reflection.offset[0],
    a[2] * current.offset[0] + a[3] * current.offset[1] + reflection.offset[1],
  ];
  return { matrix, offset };
}

function facetAdjacency(faces) {
  const edgeToFaces = new Map();
  faces.forEach((face, faceIndex) => {
    for (let i = 0; i < face.length; i += 1) {
      const key = edgeKey(face[i], face[(i + 1) % face.length]);
      if (!edgeToFaces.has(key)) edgeToFaces.set(key, []);
      edgeToFaces.get(key).push(faceIndex);
    }
  });
  const adjacency = Array.from({ length: faces.length }, () => []);
  for (const [key, owners] of edgeToFaces.entries()) {
    if (owners.length !== 2) continue;
    const [a, b] = owners;
    const edge = key.split(",").map(Number);
    adjacency[a].push({ neighbor: b, edge });
    adjacency[b].push({ neighbor: a, edge });
  }
  return adjacency;
}

export function foldPercentToRestAngleDeg(percent) {
  return MAX_FLAT_REST_DEG * clamp01(percent);
}

export function foldPercentToFoldDepth(percent) {
  const p = clamp01(percent);
  return 0.42 * Math.sin(Math.PI * p);
}

export function nearFlatBlend(percent) {
  const p = clamp01(percent);
  const t = Math.max(0, Math.min(1, (p - 0.82) / 0.18));
  return t * t * (3 - 2 * t);
}

export function flatFoldLockActive(percent) {
  return clamp01(percent) >= FLAT_FOLD_LOCK_PERCENT;
}

export function openFoldLockActive(percent) {
  return clamp01(percent) <= OPEN_FOLD_LOCK_PERCENT;
}

export const PIN_AXES = Object.freeze({
  full: Object.freeze([1, 1, 1]),
  z: Object.freeze([0, 0, 1]),
  xy: Object.freeze([1, 1, 0]),
});

export function normalizePinAxes(axes = PIN_AXES.full) {
  const clean = Array.isArray(axes) ? axes : PIN_AXES.full;
  const normalized = [0, 1, 2].map((axis) => (Number(clean[axis]) ? 1 : 0));
  return normalized.some(Boolean) ? normalized : PIN_AXES.full.slice();
}

export function pinAxesType(axes = PIN_AXES.full) {
  const [x, y, z] = normalizePinAxes(axes);
  if (x && y && z) return "full";
  if (!x && !y && z) return "z";
  if (x && y && !z) return "xy";
  return "custom";
}

export function pinAxesLabel(axes = PIN_AXES.full) {
  const type = pinAxesType(axes);
  if (type === "full") return "full";
  if (type === "z") return "z";
  if (type === "xy") return "xy";
  const names = ["x", "y", "z"];
  return normalizePinAxes(axes).map((value, index) => (value ? names[index] : "")).filter(Boolean).join("");
}

export function normalizeAnchors(values, nodeCount) {
  const byNode = new Map();
  for (const row of values || []) {
    const node = Math.trunc(Number(row?.node));
    if (!Number.isInteger(node) || node < 0 || node >= nodeCount) continue;
    byNode.set(node, { node, axes: normalizePinAxes(row.axes) });
  }
  return Array.from(byNode.values()).sort((a, b) => a.node - b.node);
}

export function anchorSetToAnchors(anchorSet, nodeCount) {
  const axes = normalizePinAxes(anchorSet?.axes);
  return normalizeAnchors((anchorSet?.nodes || []).map((node) => ({ node, axes })), nodeCount);
}

export function defaultAnchorsFromPlaygroundPayload(payload, nodeCount) {
  const rows = Array.isArray(payload?.anchors)
    ? payload.anchors
    : (Array.isArray(payload?.current_state?.anchors) ? payload.current_state.anchors : []);
  if (rows.some((row) => row && Object.prototype.hasOwnProperty.call(row, "node"))) {
    return normalizeAnchors(rows, nodeCount);
  }
  const firstSet = rows[0] || null;
  return anchorSetToAnchors(firstSet, nodeCount);
}

export function effectiveAnchors(defaultAnchors, userAnchors, nodeCount) {
  const fallback = normalizeAnchors(defaultAnchors, nodeCount);
  if (userAnchors != null) return { anchors: normalizeAnchors(userAnchors, nodeCount), mode: "user" };
  return { anchors: fallback, mode: "default" };
}

export function flatFoldPositions(fold, model, foldPercent = 1.0) {
  const p = clamp01(foldPercent);
  const vertices2 = (fold.vertices_coords || []).map((point) => [Number(point[0]), Number(point[1])]);
  const faces = (fold.faces_vertices || [])
    .map((face) => face.map(Number))
    .filter((face) => new Set(face).size >= 3);
  const transforms = new Map();
  if (faces.length > 0) {
    transforms.set(0, { matrix: [1, 0, 0, 1], offset: [0, 0] });
    const adjacency = facetAdjacency(faces);
    const queue = [0];
    while (queue.length > 0) {
      const currentIndex = queue.shift();
      const current = transforms.get(currentIndex);
      for (const { neighbor, edge } of adjacency[currentIndex]) {
        if (transforms.has(neighbor)) continue;
        const p0 = applyTransform(current, vertices2[edge[0]]);
        const p1 = applyTransform(current, vertices2[edge[1]]);
        transforms.set(neighbor, composeReflection(reflectionTransform(p0, p1), current));
        queue.push(neighbor);
      }
    }
  }

  const originalSums = vertices2.map(() => [0, 0, 0]);
  const originalCounts = vertices2.map(() => 0);
  faces.forEach((face, faceIndex) => {
    const transform = transforms.get(faceIndex);
    if (!transform) return;
    for (const vertex of face) {
      const placed = applyTransform(transform, vertices2[vertex]);
      originalSums[vertex][0] += placed[0];
      originalSums[vertex][1] += placed[1];
      originalCounts[vertex] += 1;
    }
  });
  vertices2.forEach((point, index) => {
    if (originalCounts[index] === 0) {
      originalSums[index][0] = point[0];
      originalSums[index][1] = point[1];
      originalCounts[index] = 1;
    }
  });

  const out = new Float64Array(model.nodeCount * 3);
  const counts = Array.from({ length: model.nodeCount }, () => 0);
  const originalToCanonical = model.originalToCanonical && model.originalToCanonical.length
    ? model.originalToCanonical
    : vertices2.map((_, index) => index);
  for (let original = 0; original < vertices2.length; original += 1) {
    const canonical = originalToCanonical[original];
    if (canonical == null || canonical >= model.nodeCount) continue;
    const count = Math.max(originalCounts[original], 1);
    out[3 * canonical] += originalSums[original][0] / count;
    out[3 * canonical + 1] += originalSums[original][1] / count;
    counts[canonical] += 1;
  }
  for (let node = 0; node < model.nodeCount; node += 1) {
    const count = Math.max(counts[node], 1);
    out[3 * node] = counts[node] ? out[3 * node] / count : model.positions0[3 * node];
    out[3 * node + 1] = counts[node] ? out[3 * node + 1] / count : model.positions0[3 * node + 1];
    out[3 * node + 2] = model.positions0[3 * node + 2] * (1 - p) * (1 - p);
  }
  return out;
}
