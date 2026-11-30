// CP edit v1 — dev-space line-set editor shared by the browser UI and Node tests.
// Geometry compilation stays authoritative in scripts/svg_to_playground.py; this
// module only owns pre-Apply edits, validation, snapping, and SVG composition.

const EPS = 1.0e-8;
export const CP_EDIT_HISTORY_LIMIT = 20;
const COLOR_BY_ASSIGNMENT = Object.freeze({ M: "#ff0000", V: "#0000ff", B: "#000000" });
export const DEFAULT_CP_SNAP_OPTIONS = Object.freeze({
  vertices: true,
  intersections: true,
  edges: true,
  normals: false,
  axis: "off",
  radiusPx: 8,
});

export function normalizeCpSnapOptions(options = {}) {
  const axisRaw = String(options.axis ?? DEFAULT_CP_SNAP_OPTIONS.axis).toUpperCase();
  const axis = axisRaw === "X" || axisRaw === "Y" ? axisRaw : "off";
  const radius = Number(options.radiusPx ?? DEFAULT_CP_SNAP_OPTIONS.radiusPx);
  return {
    vertices: options.vertices === undefined ? DEFAULT_CP_SNAP_OPTIONS.vertices : Boolean(options.vertices),
    intersections: options.intersections === undefined ? DEFAULT_CP_SNAP_OPTIONS.intersections : Boolean(options.intersections),
    edges: options.edges === undefined ? DEFAULT_CP_SNAP_OPTIONS.edges : Boolean(options.edges),
    normals: options.normals === undefined ? DEFAULT_CP_SNAP_OPTIONS.normals : Boolean(options.normals),
    axis,
    radiusPx: Number.isFinite(radius) ? Math.max(1, Math.min(40, radius)) : DEFAULT_CP_SNAP_OPTIONS.radiusPx,
  };
}

export class CpEditError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CpEditError";
    this.code = code;
    this.details = details;
  }
}

function finite(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new CpEditError("CP_EDIT_NONFINITE", `${label} must be finite`);
  return n;
}

function assignment(value) {
  const a = String(value || "").toUpperCase();
  if (!(a in COLOR_BY_ASSIGNMENT)) {
    throw new CpEditError("CP_EDIT_ASSIGNMENT", `assignment must be M, V, or B (got ${value})`);
  }
  return a;
}

function cloneLine(line) {
  return {
    ...line,
    vertexIds: Array.isArray(line.vertexIds) ? line.vertexIds.map(String) : [null, null],
  };
}

function cloneLines(lines) {
  return (lines || []).map(cloneLine);
}

function point(line, side) {
  return side === 0 ? [line.x1, line.y1] : [line.x2, line.y2];
}

function setPoint(line, side, p) {
  if (side === 0) {
    line.x1 = p[0]; line.y1 = p[1];
  } else {
    line.x2 = p[0]; line.y2 = p[1];
  }
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function orient(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentIntersection(a, b, c, d, includeEndpoints = false) {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) <= EPS) return null;
  const qx = c[0] - a[0];
  const qy = c[1] - a[1];
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  const lo = includeEndpoints ? -EPS : EPS;
  const hi = includeEndpoints ? 1 + EPS : 1 - EPS;
  if (t < lo || t > hi || u < lo || u > hi) return null;
  return { point: [a[0] + t * rx, a[1] + t * ry], t, u };
}

function projectedPoint(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 <= EPS * EPS) return null;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return { point: [a[0] + t * dx, a[1] + t * dy], t };
}

function nearest(candidates, p, radius) {
  let best = null;
  for (const row of candidates) {
    const distance = dist(row.point, p);
    if (distance > radius + EPS) continue;
    if (!best || distance < best.distance - EPS
        || (Math.abs(distance - best.distance) <= EPS && String(row.id).localeCompare(String(best.id)) < 0)) {
      best = { ...row, distance };
    }
  }
  return best;
}

export function cpLinesFromPattern(pattern) {
  if (!pattern || !Array.isArray(pattern.nodes) || !Array.isArray(pattern.edges)) {
    throw new CpEditError("CP_EDIT_PATTERN", "a loaded crease pattern is required");
  }
  const nodeById = pattern.nodeById instanceof Map
    ? pattern.nodeById
    : new Map(pattern.nodes.flatMap((node) => {
      const ids = [node.id, node.selectionId].filter(Boolean).map(String);
      return ids.map((id) => [id, node]);
    }));
  const lines = [];
  for (const [index, edge] of pattern.edges.entries()) {
    const role = String(edge.role || "");
    const rawAssignment = String(edge.assignment || "").toUpperCase();
    if (role === "facet" || rawAssignment === "F") continue;
    const a = nodeById.get(String(edge.vertices?.[0]));
    const b = nodeById.get(String(edge.vertices?.[1]));
    if (!a?.dev || !b?.dev) continue;
    const id = String(edge.selectionId || edge.id || `cp-edge-${index}`);
    const aId = String(a.selectionId || a.id || `cp-vertex-${index}-0`);
    const bId = String(b.selectionId || b.id || `cp-vertex-${index}-1`);
    lines.push({
      id,
      sourceId: String(edge.id || id),
      x1: finite(a.dev[0], `${id}.x1`),
      y1: finite(a.dev[1], `${id}.y1`),
      x2: finite(b.dev[0], `${id}.x2`),
      y2: finite(b.dev[1], `${id}.y2`),
      assignment: rawAssignment === "M" || rawAssignment === "V" ? rawAssignment : "B",
      role: role === "boundary" ? "boundary" : "crease",
      vertexIds: [aId, bId],
      added: false,
    });
  }
  validateLineSet(lines, { requireBoundary: true, allowImportedCutLips: true });
  return lines;
}

function cpSupportLinesFromPattern(pattern) {
  const nodeById = pattern.nodeById instanceof Map
    ? pattern.nodeById
    : new Map((pattern.nodes || []).flatMap((node) => [node.id, node.selectionId]
      .filter(Boolean).map((id) => [String(id), node])));
  const lines = [];
  for (const [index, edge] of (pattern.edges || []).entries()) {
    const rawAssignment = String(edge.assignment || "").toUpperCase();
    if (String(edge.role || "") !== "facet" && rawAssignment !== "F") continue;
    const a = nodeById.get(String(edge.vertices?.[0]));
    const b = nodeById.get(String(edge.vertices?.[1]));
    if (!a?.dev || !b?.dev) continue;
    lines.push({
      id: String(edge.selectionId || edge.id || `cp-facet-${index}`),
      x1: finite(a.dev[0], `facet-${index}.x1`),
      y1: finite(a.dev[1], `facet-${index}.y1`),
      x2: finite(b.dev[0], `facet-${index}.x2`),
      y2: finite(b.dev[1], `facet-${index}.y2`),
      assignment: "F",
      role: "facet",
      vertexIds: [String(a.selectionId || a.id), String(b.selectionId || b.id)],
    });
  }
  return lines;
}

export function createCpEditState(pattern, options = {}) {
  const baseLines = cpLinesFromPattern(pattern);
  return {
    sourceModel: String(options.sourceModel || pattern.name || "imported model"),
    baseLines,
    lines: cloneLines(baseLines),
    // Facet diagonals stay hidden/non-editable, but must cross the SVG compiler.
    // Otherwise vertices connected only by triangulation disappear when one real
    // crease is edited (BoxPleatPyramid lost exactly 324 such vertices).
    supportLines: cloneLines(cpSupportLinesFromPattern(pattern)),
    operations: [],
    undoStack: [],
    redoStack: [],
    nextLineId: 1,
    nextVertexId: 1,
  };
}

function cloneOperation(row) {
  return JSON.parse(JSON.stringify(row));
}

function editSnapshot(state) {
  return {
    lines: cloneLines(state.lines),
    supportLines: cloneLines(state.supportLines || []),
    operations: state.operations.map(cloneOperation),
    nextLineId: state.nextLineId,
    nextVertexId: state.nextVertexId,
  };
}

function cloneEditSnapshot(snapshot) {
  return {
    lines: cloneLines(snapshot?.lines || []),
    supportLines: cloneLines(snapshot?.supportLines || []),
    operations: (snapshot?.operations || []).map(cloneOperation),
    nextLineId: Number(snapshot?.nextLineId ?? 1),
    nextVertexId: Number(snapshot?.nextVertexId ?? 1),
  };
}

function pushHistory(stack, snapshot) {
  stack.push(cloneEditSnapshot(snapshot));
  if (stack.length > CP_EDIT_HISTORY_LIMIT) stack.splice(0, stack.length - CP_EDIT_HISTORY_LIMIT);
}

export function cloneCpEditState(state) {
  if (!state) return null;
  return {
    sourceModel: String(state.sourceModel || "imported model"),
    baseLines: cloneLines(state.baseLines),
    lines: cloneLines(state.lines),
    supportLines: cloneLines(state.supportLines || []),
    operations: (state.operations || []).map(cloneOperation),
    undoStack: (state.undoStack || []).map(cloneEditSnapshot),
    redoStack: (state.redoStack || []).map(cloneEditSnapshot),
    nextLineId: Number(state.nextLineId ?? 1),
    nextVertexId: Number(state.nextVertexId ?? 1),
  };
}

function saveUndo(state) {
  pushHistory(state.undoStack, editSnapshot(state));
  state.redoStack = [];
}

function restoreSnapshot(state, snapshot) {
  state.lines = cloneLines(snapshot.lines);
  state.supportLines = cloneLines(snapshot.supportLines || []);
  state.operations = snapshot.operations.map((row) => ({ ...row }));
  state.nextLineId = snapshot.nextLineId;
  state.nextVertexId = snapshot.nextVertexId;
}

function lineLength(line) {
  return Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
}

function sameSegment(a, b, tol = EPS) {
  const direct = dist(point(a, 0), point(b, 0)) <= tol && dist(point(a, 1), point(b, 1)) <= tol;
  const reverse = dist(point(a, 0), point(b, 1)) <= tol && dist(point(a, 1), point(b, 0)) <= tol;
  return direct || reverse;
}

function collinearOverlap(a, b, tol = EPS) {
  const a0 = point(a, 0); const a1 = point(a, 1);
  const b0 = point(b, 0); const b1 = point(b, 1);
  const scale = Math.max(lineLength(a), lineLength(b), 1);
  if (Math.abs(orient(a0, a1, b0)) > tol * scale || Math.abs(orient(a0, a1, b1)) > tol * scale) return false;
  const useX = Math.abs(a1[0] - a0[0]) >= Math.abs(a1[1] - a0[1]);
  const av = [a0[useX ? 0 : 1], a1[useX ? 0 : 1]].sort((x, y) => x - y);
  const bv = [b0[useX ? 0 : 1], b1[useX ? 0 : 1]].sort((x, y) => x - y);
  return Math.min(av[1], bv[1]) - Math.max(av[0], bv[0]) > tol;
}

export function validateLineSet(lines, options = {}) {
  const tol = Number(options.tolerance ?? EPS);
  for (const line of lines || []) {
    for (const key of ["x1", "y1", "x2", "y2"]) finite(line[key], `${line.id || "line"}.${key}`);
    assignment(line.assignment);
    if (lineLength(line) <= tol) {
      throw new CpEditError("CP_EDIT_ZERO_LENGTH", `zero-length line rejected (${line.id || "unnamed"})`, { id: line.id });
    }
  }
  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      // Imported zero-width cuts have separate material edges at the same
      // planar coordinates. Preserve both for observation; edit/SVG compiler
      // callers keep strict validation so coordinate merging cannot heal a cut.
      const a = lines[i]; const b = lines[j];
      const distinctVertices = a.vertexIds?.length === 2 && b.vertexIds?.length === 2
        && a.vertexIds.slice().sort().join("|") !== b.vertexIds.slice().sort().join("|");
      if (options.allowImportedCutLips && a.added === false && b.added === false
          && a.role === "boundary" && b.role === "boundary"
          && a.assignment === "B" && b.assignment === "B"
          && a.id !== b.id && distinctVertices && sameSegment(a, b, tol)) continue;
      if (sameSegment(lines[i], lines[j], tol)) {
        throw new CpEditError("CP_EDIT_DUPLICATE", `duplicate line rejected (${lines[i].id}, ${lines[j].id})`, { ids: [lines[i].id, lines[j].id] });
      }
      if (collinearOverlap(lines[i], lines[j], tol)) {
        throw new CpEditError("CP_EDIT_OVERLAP", `overlapping collinear lines rejected (${lines[i].id}, ${lines[j].id})`, { ids: [lines[i].id, lines[j].id] });
      }
    }
  }
  if (options.requireBoundary && !(lines || []).some((line) => line.role === "boundary")) {
    throw new CpEditError("CP_EDIT_NO_BOUNDARY", "crease pattern has no editable sheet boundary");
  }
  return true;
}

export function snapCpPoint(lines, x, y, radius, options = {}) {
  const p = [finite(x, "x"), finite(y, "y")];
  const r = Math.max(0, finite(radius, "radius"));
  const snapOptions = normalizeCpSnapOptions(options);
  const excludeVertexId = options.excludeVertexId == null ? null : String(options.excludeVertexId);
  const vertices = [];
  const seenVertices = new Set();
  for (const line of lines || []) {
    for (const side of [0, 1]) {
      const vertexId = line.vertexIds?.[side] == null ? `${line.id}:${side}` : String(line.vertexIds[side]);
      if (vertexId === excludeVertexId || seenVertices.has(vertexId)) continue;
      seenVertices.add(vertexId);
      vertices.push({ id: vertexId, vertexId, point: point(line, side), type: "vertex" });
    }
  }
  if (snapOptions.vertices) {
    const vertex = nearest(vertices, p, r);
    if (vertex) return vertex;
  }

  if (snapOptions.intersections) {
    const intersections = [];
    for (let i = 0; i < lines.length; i += 1) {
      for (let j = i + 1; j < lines.length; j += 1) {
        const hit = segmentIntersection(point(lines[i], 0), point(lines[i], 1), point(lines[j], 0), point(lines[j], 1));
        if (!hit) continue;
        intersections.push({ id: `${lines[i].id}&${lines[j].id}`, point: hit.point, type: "intersection", lineIds: [lines[i].id, lines[j].id] });
      }
    }
    const intersection = nearest(intersections, p, r);
    if (intersection) return intersection;
  }

  if (snapOptions.edges) {
    const projections = [];
    for (const line of lines || []) {
      const projection = projectedPoint(p, point(line, 0), point(line, 1));
      if (!projection || projection.t <= EPS || projection.t >= 1 - EPS) continue;
      projections.push({ id: String(line.id), point: projection.point, type: "projection", lineId: line.id, t: projection.t });
    }
    const projection = nearest(projections, p, r);
    if (projection) return projection;
  }
  return { id: null, point: p, type: "free", distance: 0 };
}

export function constrainCpAxisPoint(anchor, target, axis = "off") {
  const a = [finite(anchor?.[0], "anchor.x"), finite(anchor?.[1], "anchor.y")];
  const p = [finite(target?.[0], "target.x"), finite(target?.[1], "target.y")];
  const normalized = normalizeCpSnapOptions({ axis }).axis;
  if (normalized === "X") return [p[0], a[1]];
  if (normalized === "Y") return [a[0], p[1]];
  return p;
}

export function constrainCpLineEndpoint(lines, anchor, x, y, radius, options = {}) {
  const snapOptions = normalizeCpSnapOptions(options);
  const snapped = snapCpPoint(lines, x, y, radius, options);
  if (snapOptions.axis !== "off") {
    const constrained = constrainCpAxisPoint(anchor, snapped.point, snapOptions.axis);
    const preservesSnapPoint = dist(constrained, snapped.point) <= EPS;
    return {
      ...snapped,
      id: preservesSnapPoint ? snapped.id : null,
      vertexId: preservesSnapPoint ? snapped.vertexId : undefined,
      point: constrained,
      type: "axis",
      axis: snapOptions.axis,
      sourceSnapType: snapped.type,
    };
  }
  // Positional snaps keep the established vertex > intersection > edge priority.
  // Normal-direction snapping is the next, opt-in tier and only adjusts a free end.
  if (!snapOptions.normals || snapped.type !== "free") return snapped;
  const a = [finite(anchor?.[0], "anchor.x"), finite(anchor?.[1], "anchor.y")];
  const v = [snapped.point[0] - a[0], snapped.point[1] - a[1]];
  if (Math.hypot(v[0], v[1]) <= EPS) return snapped;
  const candidates = [];
  for (const line of lines || []) {
    const dx = line.x2 - line.x1;
    const dy = line.y2 - line.y1;
    const length = Math.hypot(dx, dy);
    if (length <= EPS) continue;
    const normal = [-dy / length, dx / length];
    const along = v[0] * normal[0] + v[1] * normal[1];
    const candidate = [a[0] + along * normal[0], a[1] + along * normal[1]];
    candidates.push({
      id: String(line.id),
      lineId: line.id,
      point: candidate,
      type: "normal",
      normal,
      sourceSnapType: snapped.type,
    });
  }
  return nearest(candidates, snapped.point, Math.max(0, Number(radius) || 0)) || snapped;
}

function boundaryLines(lines) {
  return (lines || []).filter((line) => line.role === "boundary");
}

function pointOnSegment(p, a, b, tol = EPS) {
  if (Math.abs(orient(a, b, p)) > tol * Math.max(dist(a, b), 1)) return false;
  return p[0] >= Math.min(a[0], b[0]) - tol && p[0] <= Math.max(a[0], b[0]) + tol
    && p[1] >= Math.min(a[1], b[1]) - tol && p[1] <= Math.max(a[1], b[1]) + tol;
}

export function pointInsideCpBoundary(lines, x, y) {
  const p = [Number(x), Number(y)];
  const boundary = boundaryLines(lines);
  if (!boundary.length) return false;
  for (const line of boundary) {
    if (pointOnSegment(p, point(line, 0), point(line, 1))) return true;
  }
  let crossings = 0;
  for (const line of boundary) {
    const a = point(line, 0); const b = point(line, 1);
    const straddles = (a[1] > p[1]) !== (b[1] > p[1]);
    if (!straddles) continue;
    const hitX = a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
    if (hitX > p[0] + EPS) crossings += 1;
  }
  return crossings % 2 === 1;
}

function assertLineInsideBoundary(lines, line) {
  for (let i = 0; i <= 16; i += 1) {
    const t = i / 16;
    const x = line.x1 + t * (line.x2 - line.x1);
    const y = line.y1 + t * (line.y2 - line.y1);
    if (!pointInsideCpBoundary(lines, x, y)) {
      throw new CpEditError("CP_EDIT_OUTSIDE_SHEET", "line outside sheet boundary rejected", { point: [x, y] });
    }
  }
}

export function addCpCreaseLine(state, x1, y1, x2, y2, assign = "M", options = {}) {
  const a = assignment(assign);
  const radius = Math.max(0, Number(options.snapRadius ?? 0));
  const snapOptions = normalizeCpSnapOptions(options.snapOptions || options);
  const snapA = snapCpPoint(state.lines, x1, y1, radius, snapOptions);
  const snapB = constrainCpLineEndpoint(state.lines, snapA.point, x2, y2, radius, snapOptions);
  const id = `cp-edit-${state.nextLineId}`;
  const line = {
    id,
    sourceId: id,
    x1: snapA.point[0], y1: snapA.point[1], x2: snapB.point[0], y2: snapB.point[1],
    assignment: a,
    role: a === "B" ? "boundary" : "crease",
    vertexIds: [snapA.vertexId || `cp-edit-v-${state.nextVertexId}`, snapB.vertexId || `cp-edit-v-${state.nextVertexId + 1}`],
    added: true,
  };
  if (a !== "B") assertLineInsideBoundary(state.lines, line);
  validateLineSet([...state.lines, line], { requireBoundary: true });
  saveUndo(state);
  state.nextLineId += 1;
  state.nextVertexId += 2;
  state.lines.push(line);
  state.operations.push({ op: "add", id, assignment: a });
  return { line: cloneLine(line), snaps: [snapA, snapB] };
}

function matchingLineIds(line) {
  return new Set([line.id, line.sourceId].filter(Boolean).map(String));
}

export function deleteCpLines(state, edgeIds) {
  const wanted = new Set((Array.isArray(edgeIds) ? edgeIds : [edgeIds]).filter((id) => id != null).map(String));
  if (!wanted.size) throw new CpEditError("CP_EDIT_DELETE_EMPTY", "select one or more crease lines to delete");
  const found = state.lines.filter((line) => [...matchingLineIds(line)].some((id) => wanted.has(id)));
  if (found.length !== wanted.size) {
    const foundIds = new Set(found.flatMap((line) => [...matchingLineIds(line)]));
    const missing = [...wanted].filter((id) => !foundIds.has(id));
    throw new CpEditError("CP_EDIT_UNKNOWN_EDGE", `unknown crease line(s): ${missing.join(", ")}`, { missing });
  }
  const blocked = found.filter((line) => line.role === "boundary");
  if (blocked.length) {
    throw new CpEditError("CP_EDIT_BOUNDARY_DELETE", `boundary deletion rejected (${blocked.map((line) => line.id).join(", ")})`, { ids: blocked.map((line) => line.id) });
  }
  saveUndo(state);
  const removedIds = new Set(found.map((line) => line.id));
  state.lines = state.lines.filter((line) => !removedIds.has(line.id));
  state.operations.push({ op: "delete", ids: [...removedIds] });
  return found.map(cloneLine);
}

export function moveCpVertex(state, vertexId, x, y, options = {}) {
  const id = String(vertexId);
  const occurrences = [];
  for (let index = 0; index < state.lines.length; index += 1) {
    for (const side of [0, 1]) {
      if (String(state.lines[index].vertexIds?.[side]) === id) occurrences.push({ index, side });
    }
  }
  if (!occurrences.length) throw new CpEditError("CP_EDIT_UNKNOWN_VERTEX", `unknown CP vertex: ${id}`);
  const radius = Math.max(0, Number(options.snapRadius ?? 0));
  const snapOptions = normalizeCpSnapOptions(options.snapOptions || options);
  const rawSnap = snapCpPoint(state.lines, x, y, radius, { ...snapOptions, excludeVertexId: id });
  const origin = point(state.lines[occurrences[0].index], occurrences[0].side);
  const constrainedPoint = constrainCpAxisPoint(origin, rawSnap.point, snapOptions.axis);
  const snap = snapOptions.axis === "off"
    ? rawSnap
    : { ...rawSnap, point: constrainedPoint, type: "axis", axis: snapOptions.axis, sourceSnapType: rawSnap.type };
  const next = cloneLines(state.lines);
  for (const occurrence of occurrences) setPoint(next[occurrence.index], occurrence.side, snap.point);
  validateLineSet(next, { requireBoundary: true });
  for (const line of next.filter((row) => row.role !== "boundary")) assertLineInsideBoundary(next, line);
  saveUndo(state);
  state.lines = next;
  const supportNext = cloneLines(state.supportLines || []);
  for (const line of supportNext) {
    for (const side of [0, 1]) {
      if (String(line.vertexIds?.[side]) === id) setPoint(line, side, snap.point);
    }
  }
  state.supportLines = supportNext;
  state.operations.push({ op: "move", vertexId: id, point: snap.point.slice() });
  return { vertexId: id, point: snap.point.slice(), snap, affectedEdges: occurrences.map((row) => next[row.index].id) };
}

export function setCpLineAssignments(state, edgeIds, action) {
  const ids = new Set((Array.isArray(edgeIds) ? edgeIds : [edgeIds]).filter(Boolean).map(String));
  if (!ids.size) throw new CpEditError("CP_EDIT_ASSIGN_EMPTY", "select crease lines before changing M/V");
  const next = cloneLines(state.lines);
  const changed = [];
  for (const line of next) {
    if (![...matchingLineIds(line)].some((id) => ids.has(id))) continue;
    let value;
    if (action === "flip") {
      if (line.assignment !== "M" && line.assignment !== "V") continue;
      value = line.assignment === "M" ? "V" : "M";
    } else {
      value = assignment(action === "neutral" ? "B" : action);
    }
    if (line.assignment === value) continue;
    line.assignment = value;
    // Assignment and sheet-boundary identity are separate while editing. A neutral
    // interior crease must not become an undeletable outer boundary in preview state.
    if (line.role !== "boundary") line.role = "crease";
    changed.push(line.id);
  }
  if (!changed.length) return { changed: 0, ids: [] };
  validateLineSet(next, { requireBoundary: true });
  saveUndo(state);
  state.lines = next;
  state.operations.push({ op: "assign", ids: changed.slice(), action: String(action) });
  return { changed: changed.length, ids: changed };
}

export function undoCpEdit(state) {
  const snapshot = state.undoStack.pop();
  if (!snapshot) return false;
  pushHistory(state.redoStack, editSnapshot(state));
  restoreSnapshot(state, snapshot);
  return true;
}

export function redoCpEdit(state) {
  const snapshot = state.redoStack.pop();
  if (!snapshot) return false;
  pushHistory(state.undoStack, editSnapshot(state));
  restoreSnapshot(state, snapshot);
  return true;
}

export function revertCpEdits(state) {
  const changed = state.operations.length;
  state.lines = cloneLines(state.baseLines);
  state.operations = [];
  state.undoStack = [];
  state.redoStack = [];
  return { reverted: changed };
}

export function cpEditIsDirty(state) {
  return Boolean(state?.operations?.length);
}

export function hitCpLine(lines, x, y, radius) {
  const p = [Number(x), Number(y)];
  const candidates = [];
  for (const line of lines || []) {
    const projection = projectedPoint(p, point(line, 0), point(line, 1));
    if (!projection) continue;
    candidates.push({ id: line.id, line, point: projection.point, type: "line" });
  }
  return nearest(candidates, p, radius);
}

export function hitCpVertex(lines, x, y, radius) {
  const p = [Number(x), Number(y)];
  const rows = [];
  const seen = new Set();
  for (const line of lines || []) {
    for (const side of [0, 1]) {
      const id = String(line.vertexIds?.[side] ?? `${line.id}:${side}`);
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push({ id, vertexId: id, point: point(line, side), type: "vertex" });
    }
  }
  return nearest(rows, p, radius);
}

function xml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function composeCpSvg(lines, options = {}) {
  validateLineSet(lines, { requireBoundary: true });
  const xs = lines.flatMap((line) => [line.x1, line.x2]);
  const ys = lines.flatMap((line) => [line.y1, line.y2]);
  const minX = Math.min(...xs); const maxX = Math.max(...xs);
  const minY = Math.min(...ys); const maxY = Math.max(...ys);
  const width = Math.max(maxX - minX, 1.0e-6);
  const height = Math.max(maxY - minY, 1.0e-6);
  const editableBody = lines.map((line) => `  <line data-cp-id="${xml(line.id)}" x1="${line.x1}" y1="${line.y1}" x2="${line.x2}" y2="${line.y2}" stroke="${COLOR_BY_ASSIGNMENT[assignment(line.assignment)]}"/>`);
  const supportBody = (options.supportLines || []).map((line) => `  <line data-cp-support-id="${xml(line.id)}" x1="${finite(line.x1, `${line.id}.x1`)}" y1="${finite(line.y1, `${line.id}.y1`)}" x2="${finite(line.x2, `${line.id}.x2`)}" y2="${finite(line.y2, `${line.id}.y2`)}" stroke="#ffff00"/>`);
  const body = [...editableBody, ...supportBody].join("\n");
  const name = xml(options.name || "cp-edit");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${width} ${height}" data-name="${name}">\n${body}\n</svg>\n`;
}

export function cpEditVertexTolerance(lines) {
  validateLineSet(lines, { requireBoundary: true });
  const points = lines.flatMap((line) => [[Number(line.x1), Number(line.y1)], [Number(line.x2), Number(line.y2)]]);
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const span = Math.max(Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)), 1.0e-9);
  let minDistance = Infinity;
  for (let a = 0; a < points.length; a += 1) {
    for (let b = a + 1; b < points.length; b += 1) {
      const distance = Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]);
      if (distance > span * 1.0e-12) minDistance = Math.min(minDistance, distance);
    }
  }
  // CP endpoints already share canonical coordinates. This tolerance only absorbs
  // floating serialization noise; it must stay far below the shortest real edge.
  return Math.max(span * 1.0e-9, Math.min(span * 1.0e-6, minDistance * 1.0e-4));
}

export function decorateCpEditPayload(payload, state) {
  if (!payload || payload.schema !== "origami_design_playground_v1") {
    throw new CpEditError("CP_EDIT_CONVERT_PAYLOAD", "SVG converter returned an invalid playground payload");
  }
  const copy = JSON.parse(JSON.stringify(payload));
  copy.name = state.sourceModel;
  copy.meta = {
    ...(copy.meta || {}),
    cp_edit: {
      applied_ops: state.operations.length,
      source_model: state.sourceModel,
    },
  };
  return copy;
}

export function cpAssignmentCounts(lines) {
  const counts = { M: 0, V: 0, B: 0 };
  for (const line of lines || []) counts[assignment(line.assignment)] += 1;
  return counts;
}
