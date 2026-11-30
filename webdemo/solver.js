const EPS = 1.0e-12;
const DEG = Math.PI / 180.0;

function edgeKey(a, b) {
  if (a === b) throw new Error("degenerate edge");
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function keyPair(key) {
  return key.split(",").map((value) => Number(value));
}

function norm3(ax, ay, az) {
  return Math.hypot(ax, ay, az);
}

function point(data, index) {
  const offset = 3 * index;
  return [data[offset], data[offset + 1], data[offset + 2]];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function unit(v) {
  const length = norm3(v[0], v[1], v[2]);
  if (length <= EPS) return [0, 0, 0];
  return [v[0] / length, v[1] / length, v[2] / length];
}

function flattenPositions(positions) {
  if (positions instanceof Float64Array) return new Float64Array(positions);
  if (Array.isArray(positions) && positions.length > 0 && Array.isArray(positions[0])) {
    const out = new Float64Array(positions.length * 3);
    positions.forEach((p, index) => {
      out[3 * index] = Number(p[0]);
      out[3 * index + 1] = Number(p[1]);
      out[3 * index + 2] = Number(p[2] || 0);
    });
    return out;
  }
  return new Float64Array(positions || []);
}

function linearConstraintError(message) {
  const error = new Error(`linear constraint: ${message}`);
  error.code = "invalid_linear_constraint";
  return error;
}

// A linear position constraint removes exactly one translational DOF:
//     direction . q_node = targetProjection
// The two directions orthogonal to the normalized direction remain free.  This
// is the coordinate-free generalization of one entry in fixedDofs.
export function normalizeLinearConstraints(constraintsInput, nodeCountInput, positionsInput = null) {
  if (constraintsInput == null) return [];
  if (!Array.isArray(constraintsInput)) throw linearConstraintError("constraints must be an array");
  const nodeCount = Math.trunc(Number(nodeCountInput));
  const positions = positionsInput == null ? null : flattenPositions(positionsInput);
  const seen = new Set();
  return constraintsInput.map((row, index) => {
    const node = Number(row?.node);
    if (!Number.isInteger(node) || node < 0 || node >= nodeCount) {
      throw linearConstraintError(`row ${index} has invalid node ${row?.node}`);
    }
    if (seen.has(node)) throw linearConstraintError(`node ${node} has more than one linear constraint`);
    seen.add(node);
    if (!Array.isArray(row?.direction) && !ArrayBuffer.isView(row?.direction)) {
      throw linearConstraintError(`row ${index} direction must be a finite xyz vector`);
    }
    const raw = Array.from(row.direction);
    if (raw.length !== 3 || raw.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
      throw linearConstraintError(`row ${index} direction must be a finite xyz vector`);
    }
    const length = Math.hypot(raw[0], raw[1], raw[2]);
    if (!(length > EPS)) throw linearConstraintError(`row ${index} direction must be non-zero`);
    const direction = raw.map((value) => value / length);

    let targetProjection = Number(row.targetProjection ?? row.target_projection);
    if (!Number.isFinite(targetProjection)) {
      const targetPosition = row.position;
      if (Array.isArray(targetPosition) || ArrayBuffer.isView(targetPosition)) {
        const target = Array.from(targetPosition);
        if (target.length !== 3 || target.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
          throw linearConstraintError(`row ${index} position must be a finite xyz vector`);
        }
        targetProjection = dot(target, direction);
      } else {
        const distance = Number(row.distance ?? row.magnitude);
        if (!Number.isFinite(distance)) {
          throw linearConstraintError(`row ${index} needs finite targetProjection, position, or distance`);
        }
        const referenceInput = row.referencePosition ?? row.reference_position ?? row.origin ?? row.q0;
        let reference = null;
        if (Array.isArray(referenceInput) || ArrayBuffer.isView(referenceInput)) {
          reference = Array.from(referenceInput);
          if (reference.length !== 3 || reference.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
            throw linearConstraintError(`row ${index} reference position must be a finite xyz vector`);
          }
        } else if (positions && positions.length === nodeCount * 3) {
          reference = [positions[3 * node], positions[3 * node + 1], positions[3 * node + 2]];
        } else {
          throw linearConstraintError(`row ${index} distance needs a reference position`);
        }
        targetProjection = dot(reference, direction) + distance;
      }
    }
    if (!Number.isFinite(targetProjection)) throw linearConstraintError(`row ${index} target projection is non-finite`);

    let requestedDirection = direction;
    if (row.requestedDirection != null) {
      if (!Array.isArray(row.requestedDirection) && !ArrayBuffer.isView(row.requestedDirection)) {
        throw linearConstraintError(`row ${index} requested direction must be a finite xyz vector`);
      }
      const requestedRaw = Array.from(row.requestedDirection);
      if (requestedRaw.length !== 3
          || requestedRaw.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
        throw linearConstraintError(`row ${index} requested direction must be a finite xyz vector`);
      }
      const requestedLength = Math.hypot(...requestedRaw);
      if (!(requestedLength > EPS)) throw linearConstraintError(`row ${index} requested direction must be non-zero`);
      requestedDirection = requestedRaw.map((value) => value / requestedLength);
    }
    const requestedTargetInput = Number(row.requestedTargetProjection ?? row.requested_target_projection);
    const requestedTargetProjection = Number.isFinite(requestedTargetInput)
      ? requestedTargetInput
      : targetProjection;
    const requestedDistanceInput = Number(row.requestedDistance ?? row.requested_distance);
    const reference = positions && positions.length === nodeCount * 3
      ? [positions[3 * node], positions[3 * node + 1], positions[3 * node + 2]]
      : null;
    const requestedDistance = Number.isFinite(requestedDistanceInput)
      ? requestedDistanceInput
      : reference
        ? requestedTargetProjection - dot(reference, requestedDirection)
        : null;
    return {
      node,
      direction,
      targetProjection,
      requestedDirection,
      requestedTargetProjection,
      requestedDistance,
      fixedAxes: Array.isArray(row.fixedAxes) ? row.fixedAxes.slice() : [0, 0, 0],
      projectedByFixedDofs: row.projectedByFixedDofs === true,
      blockedByFixedDofs: row.blockedByFixedDofs === true,
      projectionResolved: row.projectionResolved === true,
    };
  });
}

// Reconcile a scalar directional constraint with Cartesian pins on the same
// node.  The requested direction is projected into that node's free coordinate
// subspace and renormalized, preserving the signed distance in model units.  A
// fully pinned direction becomes an observable blocked request rather than an
// exception or a hidden force that tears the structure.
export function projectLinearConstraintsToFreeDofs(constraints, fixedDofsInput, positionsInput) {
  const fixedDofs = fixedDofsInput instanceof Set
    ? fixedDofsInput
    : new Set(Array.from(fixedDofsInput || [], Number));
  const positions = flattenPositions(positionsInput);
  const active = [];
  const blocked = [];
  for (const constraint of constraints || []) {
    const node = constraint.node;
    const fixedAxes = [0, 1, 2].map((axis) => (fixedDofs.has(3 * node + axis) ? 1 : 0));
    if (constraint.projectionResolved === true
        && fixedAxes.every((value, axis) => value === Number(constraint.fixedAxes?.[axis] || 0))) {
      (constraint.blockedByFixedDofs ? blocked : active).push({ ...constraint, fixedAxes });
      continue;
    }
    const requestedDirection = Array.from(constraint.requestedDirection || constraint.direction, Number);
    const requestedTargetProjection = Number.isFinite(Number(constraint.requestedTargetProjection))
      ? Number(constraint.requestedTargetProjection)
      : Number(constraint.targetProjection);
    const offset = 3 * node;
    const reference = [positions[offset], positions[offset + 1], positions[offset + 2]];
    const requestedDistance = Number.isFinite(Number(constraint.requestedDistance))
      ? Number(constraint.requestedDistance)
      : requestedTargetProjection - dot(reference, requestedDirection);
    const freeDirection = requestedDirection.map((value, axis) => (fixedAxes[axis] ? 0 : value));
    const freeLength = Math.hypot(...freeDirection);
    const base = {
      ...constraint,
      requestedDirection,
      requestedTargetProjection,
      requestedDistance,
      fixedAxes,
      projectionResolved: true,
    };
    const removedRequestedComponent = Math.hypot(...requestedDirection.map((value, axis) => (
      fixedAxes[axis] ? value : 0
    )));
    if (removedRequestedComponent <= EPS) {
      const direction = Array.from(constraint.direction, Number);
      active.push({
        ...base,
        direction,
        effectiveDirection: direction.slice(),
        targetProjection: Number(constraint.targetProjection),
        projectedByFixedDofs: false,
        blockedByFixedDofs: false,
      });
      continue;
    }
    if (!(freeLength > EPS)) {
      blocked.push({
        ...base,
        effectiveDirection: null,
        projectedByFixedDofs: fixedAxes.some(Boolean),
        blockedByFixedDofs: true,
      });
      continue;
    }
    const direction = freeDirection.map((value) => value / freeLength);
    const targetProjection = dot(reference, direction) + requestedDistance;
    active.push({
      ...base,
      direction,
      effectiveDirection: direction.slice(),
      targetProjection,
      projectedByFixedDofs: fixedAxes.some((fixed, axis) => fixed && Math.abs(requestedDirection[axis]) > EPS),
      blockedByFixedDofs: false,
    });
  }
  return {
    active,
    blocked,
    requestedCount: active.length + blocked.length,
    projectedCount: [...active, ...blocked].filter((row) => row.projectedByFixedDofs).length,
  };
}

export function projectLinearConstraintVectors(vectorInput, constraints) {
  const vector = vectorInput;
  for (const constraint of constraints || []) {
    const offset = 3 * constraint.node;
    const direction = constraint.direction;
    const along = vector[offset] * direction[0]
      + vector[offset + 1] * direction[1]
      + vector[offset + 2] * direction[2];
    vector[offset] -= along * direction[0];
    vector[offset + 1] -= along * direction[1];
    vector[offset + 2] -= along * direction[2];
  }
  return vector;
}

export function enforceLinearConstraintPositions(positionsInput, constraints) {
  const positions = positionsInput;
  for (const constraint of constraints || []) {
    const offset = 3 * constraint.node;
    const direction = constraint.direction;
    const projection = positions[offset] * direction[0]
      + positions[offset + 1] * direction[1]
      + positions[offset + 2] * direction[2];
    const correction = constraint.targetProjection - projection;
    positions[offset] += correction * direction[0];
    positions[offset + 1] += correction * direction[1];
    positions[offset + 2] += correction * direction[2];
  }
  return positions;
}

export function unflattenPositions(flat) {
  const out = [];
  for (let i = 0; i < flat.length; i += 3) out.push([flat[i], flat[i + 1], flat[i + 2]]);
  return out;
}

function triangleNormal(points, face) {
  const a = point(points, face[0]);
  const b = point(points, face[1]);
  const c = point(points, face[2]);
  return unit(cross(sub(b, a), sub(c, a)));
}

export function signedDihedral(points, faceA, faceB, edge) {
  const n1 = triangleNormal(points, faceA);
  const n2 = triangleNormal(points, faceB);
  const p0 = point(points, edge[0]);
  const p1 = point(points, edge[1]);
  const edgeVec = unit(sub(p1, p0));
  const clipped = Math.max(-1, Math.min(1, dot(n1, n2)));
  return Math.atan2(dot(cross(n1, edgeVec), n2), clipped);
}

function edgeDirectionInFace(face, edge) {
  const [a, b] = edge;
  for (let index = 0; index < face.length; index += 1) {
    const value = Number(face[index]);
    const next = Number(face[(index + 1) % face.length]);
    if (value === a && next === b) return 1;
    if (value === b && next === a) return -1;
  }
  return 0;
}

// Direct port of scripts/bar_hinge_static.py:_orient_crease_faces_for_fold_angle.
// With a consistently wound mesh, put the face traversing the canonical sorted
// edge direction first so FOLD V-positive/M-negative agrees with signedDihedral.
function orientCreaseFacesForFoldAngle(faceA, faceB, edge) {
  const directionA = edgeDirectionInFace(faceA, edge);
  const directionB = edgeDirectionInFace(faceB, edge);
  return directionA < 0 && directionB > 0 ? [faceB, faceA] : [faceA, faceB];
}

function normalizeHinge(raw, options = {}) {
  const edge = [Number(raw.edge[0]), Number(raw.edge[1])];
  let faceA = Array.from(raw.face_a || raw.faceA).map(Number);
  let faceB = Array.from(raw.face_b || raw.faceB).map(Number);
  const kind = String(raw.kind);
  const assignment = String(raw.assignment || "");
  // Legacy direct playground JSON predates the Python converter's face-order
  // normalization. Only M/V creases carry the FOLD signed-angle contract;
  // compliant springs deliberately use their serialized face/edge convention.
  if (options.orientCreaseFaces === true && kind === "crease" && (assignment === "M" || assignment === "V")) {
    [faceA, faceB] = orientCreaseFacesForFoldAngle(faceA, faceB, edge);
  }
  return {
    edge,
    faceA,
    faceB,
    // Runtime exports carry both the materialized effective rest_angle and its
    // full-progress design source. Prefer the design value so load applies the
    // document fold progress exactly once.
    restAngle: Number(raw.design_rest_angle ?? raw.designRestAngle ?? raw.rest_angle ?? raw.restAngle),
    stiffness: Number(raw.stiffness),
    kind,
    assignment,
    source: String(raw.source || ""),
  };
}

export function wrappedAngleDiff(angle, rest) {
  return Math.atan2(Math.sin(angle - rest), Math.cos(angle - rest));
}

function normalizeModel(raw, options = {}) {
  return {
    nodeCount: raw.node_count ?? raw.nodeCount ?? raw.positions0.length,
    positions0: flattenPositions(raw.positions0),
    originalPositions: flattenPositions(raw.original_positions || raw.originalPositions || raw.positions0),
    originalToCanonical: Array.from(raw.original_to_canonical || raw.originalToCanonical || []),
    bars: (raw.bars || []).map((bar) => ({
      i: Number(bar.i),
      j: Number(bar.j),
      length0: Number(bar.length0),
      stiffness: Number(bar.stiffness),
      source: String(bar.source || ""),
    })),
    hinges: (raw.hinges || []).map((hinge) => normalizeHinge(hinge, options)),
    triangles: (raw.triangles || []).map((tri) => Array.from(tri).map(Number)),
    weldPairs: (raw.weld_pairs || raw.weldPairs || []).map((pair) => Array.from(pair).map(Number)),
    preweldGaps: Array.from(raw.preweld_gaps || raw.preweldGaps || []).map(Number),
    metadata: raw.metadata || {},
  };
}

export function modelFromCanonical(raw, options = {}) {
  return normalizeModel(raw, options);
}

class UnionFind {
  constructor(n) {
    this.parent = Array.from({ length: n }, (_, index) => index);
    this.rank = Array.from({ length: n }, () => 0);
  }

  find(item) {
    if (this.parent[item] !== item) this.parent[item] = this.find(this.parent[item]);
    return this.parent[item];
  }

  union(a, b) {
    let ra = this.find(a);
    let rb = this.find(b);
    if (ra === rb) return;
    if (this.rank[ra] < this.rank[rb]) [ra, rb] = [rb, ra];
    this.parent[rb] = ra;
    if (this.rank[ra] === this.rank[rb]) this.rank[ra] += 1;
  }
}

// Fan triangulation anchors at clean[0], so a quad's virtual (facet_bend) diagonal is
// clean[0]-clean[2]. For a distorted parallelogram that can be the LONG diagonal, which
// yields near-degenerate slivers (solver hangs / wrong bending) and a visibly wrong crease.
// `positions` (flat layout) lets us pick the rotation minimizing the fan's internal-diagonal
// length = the SHORT diagonal (connecting the obtuse corners), matching the canonical
// origami_design/operators.py:_shortest_quad_diagonal. Ties keep clean[0] (squares unchanged).
//
// GUARD (interior-constraint): a CONCAVE quad has one interior and one exterior diagonal; the
// shorter one can be the exterior, whose fan makes an inverted (opposite-winding) triangle. So
// only consider rotations whose fan triangles ALL share the polygon's winding sign (= interior
// diagonal), then minimize length among those. For a convex quad both are interior (unchanged).
// For a concave n-gon where NO single-vertex fan is valid (needs ear-clipping, deferred) we fall
// back to legacy fan-from-0. positions omitted => legacy fan-from-0.
function bestFanRotation(clean, positions) {
  const n = clean.length;
  if (n <= 3 || !positions) return clean;
  const dist = (a, b) => {
    const pa = point(positions, a);
    const pb = point(positions, b);
    return norm3(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
  };
  // 2x signed area in flat xy (winding reference / per-triangle orientation)
  const polyArea2 = () => {
    let s = 0;
    for (let i = 0; i < n; i += 1) {
      const a = point(positions, clean[i]);
      const b = point(positions, clean[(i + 1) % n]);
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s;
  };
  const triArea2 = (a, b, c) => {
    const pa = point(positions, a);
    const pb = point(positions, b);
    const pc = point(positions, c);
    return (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
  };
  const polySign = Math.sign(polyArea2());
  let best = null;
  let bestSum = Infinity;
  for (let k = 0; k < n; k += 1) {
    // fan from clean[k]: triangles (clean[k], clean[k+i], clean[k+i+1])
    let valid = true;
    for (let i = 1; i <= n - 2; i += 1) {
      const s = Math.sign(triArea2(clean[k], clean[(k + i) % n], clean[(k + i + 1) % n]));
      // skip degenerate (s===0, collinear); only an opposite-winding triangle is an inversion
      if (polySign !== 0 && s !== 0 && s !== polySign) { valid = false; break; }
    }
    if (!valid) continue;
    let sum = 0;
    for (let off = 2; off <= n - 2; off += 1) sum += dist(clean[k], clean[(k + off) % n]);
    if (sum < bestSum - 1.0e-12) {
      bestSum = sum;
      best = [];
      for (let t = 0; t < n; t += 1) best.push(clean[(k + t) % n]);
    }
  }
  return best || clean; // no winding-valid fan (concave n-gon, ear-clipping deferred) => legacy
}

function triangulateFaces(faces, positions) {
  const triangles = [];
  const edgeToFaces = new Map();
  const virtualEdges = new Set();
  const triangleParentFaces = [];
  const addTri = (tri, parentFace) => {
    if (new Set(tri).size < 3) return;
    const faceIndex = triangles.length;
    triangles.push(tri);
    triangleParentFaces.push(parentFace);
    for (let k = 0; k < 3; k += 1) {
      const key = edgeKey(tri[k], tri[(k + 1) % 3]);
      if (!edgeToFaces.has(key)) edgeToFaces.set(key, []);
      edgeToFaces.get(key).push(faceIndex);
    }
  };
  for (let parentFace = 0; parentFace < faces.length; parentFace += 1) {
    const face = faces[parentFace];
    const raw = face.map(Number);
    if (new Set(raw).size < 3) continue;
    if (raw.length === 3) {
      addTri([raw[0], raw[1], raw[2]], parentFace);
      continue;
    }
    const clean = bestFanRotation(raw, positions);
    const anchor = clean[0];
    for (let offset = 1; offset < clean.length - 1; offset += 1) {
      addTri([anchor, clean[offset], clean[offset + 1]], parentFace);
      if (offset > 1) virtualEdges.add(edgeKey(anchor, clean[offset]));
      if (offset < clean.length - 2) virtualEdges.add(edgeKey(anchor, clean[offset + 1]));
    }
  }
  return { triangles, edgeToFaces, virtualEdges, triangleParentFaces };
}

export function modelFromFold(fold, options = {}) {
  const axialStiffness = Number(options.axialStiffness ?? 20.0);
  const creaseStiffness = Number(options.creaseStiffness ?? 0.7);
  const facetStiffness = Number(options.facetStiffness ?? 0.7);
  const foldAngleScale = Number(options.foldAngleScale ?? 1.0);
  const weldStrategy = options.weldStrategy || "average";
  const original = (fold.vertices_coords || []).map((coord) => [
    Number(coord[0]),
    Number(coord[1]),
    Number(coord[2] || 0),
  ]);
  const weldPairs = (options.weldPairs || fold.x_origami_design_weld_pairs || fold.weld_pairs || []).map((pair) => pair.map(Number));
  const uf = new UnionFind(original.length);
  const preweldGaps = [];
  for (const [a, b] of weldPairs) {
    const pa = original[a];
    const pb = original[b];
    preweldGaps.push(norm3(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]));
    uf.union(a, b);
  }
  const rootToCanonical = new Map();
  const originalToCanonical = [];
  for (let index = 0; index < original.length; index += 1) {
    const root = uf.find(index);
    if (!rootToCanonical.has(root)) rootToCanonical.set(root, rootToCanonical.size);
    originalToCanonical.push(rootToCanonical.get(root));
  }
  const nodeCount = rootToCanonical.size;
  const positions = Array.from({ length: nodeCount }, () => [0, 0, 0]);
  const counts = Array.from({ length: nodeCount }, () => 0);
  original.forEach((coord, originalIndex) => {
    const canonical = originalToCanonical[originalIndex];
    if (weldStrategy === "first" && counts[canonical] > 0) return;
    positions[canonical][0] += coord[0];
    positions[canonical][1] += coord[1];
    positions[canonical][2] += coord[2];
    counts[canonical] += 1;
  });
  positions.forEach((coord, index) => {
    const count = counts[index] || 1;
    coord[0] /= count;
    coord[1] /= count;
    coord[2] /= count;
  });

  const edgeAssignments = fold.edges_assignment || [];
  const edgeAngles = fold.edges_foldAngle || [];
  const edgeProps = new Map();
  const edgeRecordsByKey = new Map();
  const barsByKey = new Map();
  const positionsFlat = flattenPositions(positions);

  for (let edgeIndex = 0; edgeIndex < (fold.edges_vertices || []).length; edgeIndex += 1) {
    const [a0, b0] = fold.edges_vertices[edgeIndex].map(Number);
    const a = originalToCanonical[a0];
    const b = originalToCanonical[b0];
    if (a === b) continue;
    const key = edgeKey(a, b);
    const assignment = String(edgeAssignments[edgeIndex] ?? "U");
    const rawAngle = edgeAngles[edgeIndex];
    const restAngle = rawAngle == null ? null : Number(rawAngle) * DEG * foldAngleScale;
    const record = {
      assignment, restAngle, source: `fold_edge:${edgeIndex}`,
      originalEdge: edgeKey(a0, b0), isVirtual: false,
    };
    if (!edgeRecordsByKey.has(key)) edgeRecordsByKey.set(key, []);
    edgeRecordsByKey.get(key).push(record);
    if (!edgeProps.has(key)) edgeProps.set(key, record);
    // Material truth: a bar's rest length is a property of the EDGE, so measure it
    // between the edge's ORIGINAL endpoints. Canonical positions are averaged across
    // welded pairs, so measuring there rewrites every seam-adjacent bar's rest by up
    // to gap/2 per welded endpoint — welding a still-open seam then bakes the
    // deformation in as the new rest and maxBarStrainPct reads ~0 on genuinely
    // stretched geometry (2026-07-11 earwig weld: 15.24 -> 49.30, +224%, caught by
    // eye, invisible to the metric). With a closed seam (gap≈0, the intended weld
    // precondition) original and canonical distances coincide, so fixture behavior
    // is unchanged.
    const paO = original[a0];
    const pbO = original[b0];
    const length0 = norm3(paO[0] - pbO[0], paO[1] - pbO[1], paO[2] - pbO[2]);
    if (length0 > EPS && !barsByKey.has(key)) {
      barsByKey.set(key, { i: a, j: b, length0, stiffness: axialStiffness / length0, source: `fold_edge:${edgeIndex}` });
    }
  }

  const originalFaces = fold.faces_vertices || [];
  const canonicalFaces = [];
  const canonicalFaceSources = [];
  for (let originalFaceIndex = 0; originalFaceIndex < originalFaces.length; originalFaceIndex += 1) {
    const face = originalFaces[originalFaceIndex];
    const mapped = face.map((v) => originalToCanonical[Number(v)]);
    if (new Set(mapped).size >= 3) {
      canonicalFaces.push(mapped);
      canonicalFaceSources.push(originalFaceIndex);
    }
  }
  const { triangles, edgeToFaces, virtualEdges, triangleParentFaces } = triangulateFaces(canonicalFaces, positionsFlat);
  const trianglesByOriginalFace = new Map();
  triangleParentFaces.forEach((canonicalFaceIndex, triangleIndex) => {
    const sourceFaceIndex = canonicalFaceSources[canonicalFaceIndex];
    if (!trianglesByOriginalFace.has(sourceFaceIndex)) trianglesByOriginalFace.set(sourceFaceIndex, []);
    trianglesByOriginalFace.get(sourceFaceIndex).push(triangleIndex);
  });
  for (const key of virtualEdges) {
    const [a, b] = keyPair(key);
    const pa = point(positionsFlat, a);
    const pb = point(positionsFlat, b);
    const length0 = norm3(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
    if (length0 <= EPS) continue;
    if (!edgeProps.has(key)) edgeProps.set(key, {
      assignment: "F", restAngle: 0.0, source: "virtual_panel_diagonal", isVirtual: true,
    });
    if (!barsByKey.has(key)) barsByKey.set(key, { i: a, j: b, length0, stiffness: axialStiffness / length0, source: "virtual_panel_diagonal" });
  }

  const hinges = [];
  let preservedNonmanifoldHinges = 0;
  const appendHinge = (key, prop, firstFace, secondFace) => {
    const isFacet = prop.isVirtual === true || prop.assignment === "F";
    if ((prop.assignment === "B" || prop.assignment === "C") && !isFacet) return false;
    if (prop.restAngle == null) return false;
    const [a, b] = keyPair(key);
    const pa = point(positionsFlat, a);
    const pb = point(positionsFlat, b);
    const length = norm3(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
    if (length <= EPS) return false;
    let faceA = firstFace;
    let faceB = secondFace;
    if (!isFacet) [faceA, faceB] = orientCreaseFacesForFoldAngle(faceA, faceB, [a, b]);
    hinges.push({
      edge: [a, b], faceA, faceB, restAngle: prop.restAngle,
      stiffness: (isFacet ? facetStiffness : creaseStiffness) * length,
      kind: isFacet ? "facet_bend" : "crease",
      assignment: prop.assignment,
      source: prop.source,
    });
    return true;
  };
  for (const [key, adjacent] of edgeToFaces.entries()) {
    if (adjacent.length < 2) continue;
    if (adjacent.length === 2) {
      const prop = edgeProps.get(key);
      if (prop) appendHinge(key, prop, triangles[adjacent[0]], triangles[adjacent[1]]);
      continue;
    }

    // A welded junction may place 3+ material faces on one canonical edge.
    // Keep each authored pre-weld edge's own face pair; never infer the full fan.
    for (const prop of edgeRecordsByKey.get(key) || []) {
      const originalEdge = keyPair(prop.originalEdge);
      const ownerFaces = [];
      originalFaces.forEach((face, faceIndex) => {
        if (edgeDirectionInFace(face, originalEdge) !== 0) ownerFaces.push(faceIndex);
      });
      if (ownerFaces.length !== 2) continue;
      const pairedTriangles = [];
      for (const ownerFace of ownerFaces) {
        const matches = (trianglesByOriginalFace.get(ownerFace) || [])
          .filter((triangleIndex) => {
            const tri = triangles[triangleIndex];
            const [a, b] = keyPair(key);
            return tri.includes(a) && tri.includes(b);
          });
        if (matches.length !== 1) { pairedTriangles.length = 0; break; }
        pairedTriangles.push(triangles[matches[0]]);
      }
      if (pairedTriangles.length === 2 && appendHinge(key, prop, pairedTriangles[0], pairedTriangles[1])) {
        preservedNonmanifoldHinges += 1;
      }
    }

    // A virtual diagonal belongs to one material face even if other welded
    // faces share its canonical edge.
    if (virtualEdges.has(key)) {
      for (const triangleIndices of trianglesByOriginalFace.values()) {
        const local = triangleIndices.filter((index) => adjacent.includes(index));
        if (local.length === 2 && appendHinge(
          key,
          { assignment: "F", restAngle: 0.0, source: "virtual_panel_diagonal", isVirtual: true },
          triangles[local[0]],
          triangles[local[1]],
        )) preservedNonmanifoldHinges += 1;
      }
    }
  }

  return normalizeModel({
    node_count: nodeCount,
    positions0: positions,
    original_positions: original,
    original_to_canonical: originalToCanonical,
    bars: Array.from(barsByKey.values()),
    hinges,
    triangles,
    weld_pairs: weldPairs,
    preweld_gaps: preweldGaps,
    metadata: {
      source: "FOLD",
      axial_stiffness: axialStiffness,
      crease_stiffness: creaseStiffness,
      facet_stiffness: facetStiffness,
      nonmanifold_edge_count: Array.from(edgeToFaces.values()).filter((faces) => faces.length > 2).length,
      preserved_nonmanifold_hinge_count: preservedNonmanifoldHinges,
    },
  });
}

export function components(model, positionsInput) {
  const positions = flattenPositions(positionsInput || model.positions0);
  let axial = 0.0;
  for (const bar of model.bars) {
    const pi = point(positions, bar.i);
    const pj = point(positions, bar.j);
    const length = norm3(pj[0] - pi[0], pj[1] - pi[1], pj[2] - pi[2]);
    axial += 0.5 * bar.stiffness * (length - bar.length0) ** 2;
  }
  let crease = 0.0;
  let facetBend = 0.0;
  for (const hinge of model.hinges) {
    const theta = signedDihedral(positions, hinge.faceA, hinge.faceB, hinge.edge);
    const value = 0.5 * hinge.stiffness * wrappedAngleDiff(theta, hinge.restAngle) ** 2;
    if (hinge.kind === "facet_bend") facetBend += value;
    else crease += value;
  }
  return { axial, crease, facet_bend: facetBend };
}

export function energy(model, positionsInput, externalForcesInput = null) {
  const positions = flattenPositions(positionsInput || model.positions0);
  const c = components(model, positions);
  let total = c.axial + c.crease + c.facet_bend;
  if (externalForcesInput) {
    const forces = flattenPositions(externalForcesInput);
    for (let i = 0; i < positions.length; i += 1) total -= forces[i] * positions[i];
  }
  return total;
}

export function barStrains(model, positionsInput) {
  const positions = flattenPositions(positionsInput || model.positions0);
  const strains = [];
  for (const bar of model.bars) {
    const pi = point(positions, bar.i);
    const pj = point(positions, bar.j);
    const length = norm3(pj[0] - pi[0], pj[1] - pi[1], pj[2] - pi[2]);
    strains.push((length - bar.length0) / Math.max(bar.length0, EPS));
  }
  return strains;
}

export function integrity(model, positionsInput) {
  const strains = barStrains(model, positionsInput || model.positions0);
  const maxBarStrain = strains.reduce((acc, value) => Math.max(acc, Math.abs(value)), 0);
  const rmsBarStrain = Math.sqrt(strains.reduce((acc, value) => acc + value * value, 0) / Math.max(strains.length, 1));
  const edgeFaces = new Map();
  for (const triangle of model.triangles) {
    for (let index = 0; index < triangle.length; index += 1) {
      const key = edgeKey(triangle[index], triangle[(index + 1) % triangle.length]);
      if (!edgeFaces.has(key)) edgeFaces.set(key, []);
      edgeFaces.get(key).push(triangle);
    }
  }
  const supportedNonmanifoldEdges = [];
  const overusedEdges = [];
  for (const [key, incidentFaces] of edgeFaces.entries()) {
    const faceCount = incidentFaces.length;
    if (faceCount <= 2) continue;
    const paired = model.hinges.filter((hinge) => edgeKey(...hinge.edge) === key);
    const hingeCount = paired.length;
    const row = { edge: keyPair(key), face_count: faceCount, hinge_count: hingeCount };
    const incidentSignatures = incidentFaces.map((face) => face.join(",")).sort();
    const pairedSignatures = paired.flatMap((hinge) => [hinge.faceA, hinge.faceB])
      .map((face) => face.join(",")).sort();
    // Exact winding-aware multiset coverage rejects missing or duplicated
    // pair members even when the aggregate hinge count happens to match.
    if (JSON.stringify(pairedSignatures) === JSON.stringify(incidentSignatures)) supportedNonmanifoldEdges.push(row);
    else overusedEdges.push(row);
  }
  return {
    original_nodes: model.originalPositions.length / 3,
    canonical_nodes: model.nodeCount,
    weld_pair_count: model.weldPairs.length,
    bars: model.bars.length,
    hinges: model.hinges.length,
    triangles: model.triangles.length,
    max_bar_strain: maxBarStrain,
    rms_bar_strain: rmsBarStrain,
    supported_nonmanifold_edges: supportedNonmanifoldEdges,
    overused_edges: overusedEdges,
    pass: overusedEdges.length === 0,
  };
}

export function hingeDiagnostics(modelInput, positionsInput) {
  const model = modelInput.positions0 instanceof Float64Array ? modelInput : modelFromCanonical(modelInput);
  const positions = flattenPositions(positionsInput || model.positions0);
  return model.hinges.map((hinge, index) => {
    const theta = signedDihedral(positions, hinge.faceA, hinge.faceB, hinge.edge);
    const residual = wrappedAngleDiff(theta, hinge.restAngle);
    return {
      index,
      edge: hinge.edge.slice(),
      kind: hinge.kind,
      assignment: hinge.assignment,
      source: hinge.source,
      faceA: hinge.faceA.slice(),
      faceB: hinge.faceB.slice(),
      theta,
      restAngle: hinge.restAngle,
      residual,
      thetaDeg: theta / DEG,
      restDeg: hinge.restAngle / DEG,
      residualDeg: residual / DEG,
      residualAbsDeg: Math.abs(residual / DEG),
    };
  });
}

function adConst(value, dim) {
  return { value, deriv: new Float64Array(dim) };
}

function adVar(value, dim, index) {
  const deriv = new Float64Array(dim);
  deriv[index] = 1.0;
  return { value, deriv };
}

function adAdd(a, b) {
  const deriv = new Float64Array(a.deriv.length);
  for (let i = 0; i < deriv.length; i += 1) deriv[i] = a.deriv[i] + b.deriv[i];
  return { value: a.value + b.value, deriv };
}

function adSub(a, b) {
  const deriv = new Float64Array(a.deriv.length);
  for (let i = 0; i < deriv.length; i += 1) deriv[i] = a.deriv[i] - b.deriv[i];
  return { value: a.value - b.value, deriv };
}

function adMul(a, b) {
  const deriv = new Float64Array(a.deriv.length);
  for (let i = 0; i < deriv.length; i += 1) deriv[i] = a.deriv[i] * b.value + a.value * b.deriv[i];
  return { value: a.value * b.value, deriv };
}

function adDot(a, b) {
  return adAdd(adAdd(adMul(a[0], b[0]), adMul(a[1], b[1])), adMul(a[2], b[2]));
}

function adSub3(a, b) {
  return [adSub(a[0], b[0]), adSub(a[1], b[1]), adSub(a[2], b[2])];
}

function adCross(a, b) {
  return [
    adSub(adMul(a[1], b[2]), adMul(a[2], b[1])),
    adSub(adMul(a[2], b[0]), adMul(a[0], b[2])),
    adSub(adMul(a[0], b[1]), adMul(a[1], b[0])),
  ];
}

function adUnit(v) {
  const dim = v[0].deriv.length;
  const length = Math.hypot(v[0].value, v[1].value, v[2].value);
  if (length <= EPS) return [adConst(0, dim), adConst(0, dim), adConst(0, dim)];
  const inv = 1.0 / length;
  const lengthDeriv = new Float64Array(dim);
  for (let i = 0; i < dim; i += 1) {
    lengthDeriv[i] = (
      v[0].value * v[0].deriv[i]
      + v[1].value * v[1].deriv[i]
      + v[2].value * v[2].deriv[i]
    ) * inv;
  }
  return v.map((component) => {
    const deriv = new Float64Array(dim);
    for (let i = 0; i < dim; i += 1) {
      deriv[i] = component.deriv[i] * inv - component.value * lengthDeriv[i] * inv * inv;
    }
    return { value: component.value * inv, deriv };
  });
}

function adClampUnit(value) {
  if (value.value <= -1.0 || value.value >= 1.0) {
    return adConst(Math.max(-1.0, Math.min(1.0, value.value)), value.deriv.length);
  }
  return value;
}

function adAtan2(y, x) {
  const deriv = new Float64Array(y.deriv.length);
  const denom = x.value * x.value + y.value * y.value;
  if (denom > EPS) {
    for (let i = 0; i < deriv.length; i += 1) {
      deriv[i] = (x.value * y.deriv[i] - y.value * x.deriv[i]) / denom;
    }
  }
  return { value: Math.atan2(y.value, x.value), deriv };
}

export function adSignedDihedral(positions, hinge) {
  const nodes = [];
  const localIndex = new Map();
  const addNode = (node) => {
    if (!localIndex.has(node)) {
      localIndex.set(node, nodes.length);
      nodes.push(node);
    }
  };
  hinge.faceA.forEach(addNode);
  hinge.faceB.forEach(addNode);
  hinge.edge.forEach(addNode);

  const dim = nodes.length * 3;
  const pointAd = (node) => {
    const local = localIndex.get(node);
    const globalOffset = 3 * node;
    const localOffset = 3 * local;
    return [
      adVar(positions[globalOffset], dim, localOffset),
      adVar(positions[globalOffset + 1], dim, localOffset + 1),
      adVar(positions[globalOffset + 2], dim, localOffset + 2),
    ];
  };
  const triangleNormalAd = (face) => {
    const a = pointAd(face[0]);
    const b = pointAd(face[1]);
    const c = pointAd(face[2]);
    return adUnit(adCross(adSub3(b, a), adSub3(c, a)));
  };

  const n1 = triangleNormalAd(hinge.faceA);
  const n2 = triangleNormalAd(hinge.faceB);
  const p0 = pointAd(hinge.edge[0]);
  const p1 = pointAd(hinge.edge[1]);
  const edgeVec = adUnit(adSub3(p1, p0));
  const clipped = adClampUnit(adDot(n1, n2));
  const y = adDot(adCross(n1, edgeVec), n2);
  const theta = adAtan2(y, clipped);
  return { theta: theta.value, deriv: theta.deriv, nodes };
}

// --- Closed-form hinge dihedral gradient (Tier 1) -------------------------
// Replaces the forward-mode AD `angle.deriv` (θ Jacobian) with an allocation-
// free analytic gradient of the SAME scalar θ that adSignedDihedral computes:
//   n1 = unit(cross(fA1-fA0, fA2-fA0)),  n2 = unit(cross(fB1-fB0, fB2-fB0))
//   t  = unit(e1 - e0)
//   c  = clamp(dot(n1,n2), -1, 1)        (adClampUnit: |c|>=1 -> dc = 0)
//   y  = dot(cross(n1,t), n2)
//   θ  = atan2(y, c)
// dθ = (c*dy - y*dc) / (c^2 + y^2), with dc=0 when clamped and dθ=0 when the
// denominator <= EPS (matches adAtan2). Unit-vector Jacobian uses the standard
// (I - n n^T)/L projector and dropped to 0 when the raw length <= EPS (adUnit).
// The energy / wrappedAngleDiff / scale path is untouched — only the Jacobian.

// Topology of a hinge is position-independent, so dedup the touched nodes once
// and cache (non-enumerable -> not copied by {...hinge} model rebuilds, so a
// rebuilt hinge re-derives it). Mirrors adSignedDihedral's node ordering
// (faceA, faceB, edge) so closed-form deriv aligns element-wise with the AD.
function hingeGradTopo(hinge) {
  if (hinge._gradTopo) return hinge._gradTopo;
  const nodes = [];
  const localIndex = new Map();
  const add = (node) => {
    if (!localIndex.has(node)) {
      localIndex.set(node, nodes.length);
      nodes.push(node);
    }
  };
  hinge.faceA.forEach(add);
  hinge.faceB.forEach(add);
  hinge.edge.forEach(add);
  const topo = {
    nodes,
    a: hinge.faceA.map((n) => localIndex.get(n)),
    b: hinge.faceB.map((n) => localIndex.get(n)),
    e: hinge.edge.map((n) => localIndex.get(n)),
  };
  Object.defineProperty(hinge, "_gradTopo", { value: topo, configurable: true });
  return topo;
}

// Computes θ and writes the per-local-node gradient of θ into `deriv`
// (length topo.nodes.length*3, must be pre-zeroed by the caller). Returns θ.
// Zero heap allocation: all intermediates are scalar locals.
function dihedralGrad(positions, hinge, topo, deriv) {
  const fA = hinge.faceA;
  const fB = hinge.faceB;
  const eg = hinge.edge;
  const a0 = 3 * fA[0]; const a1 = 3 * fA[1]; const a2 = 3 * fA[2];
  const b0 = 3 * fB[0]; const b1 = 3 * fB[1]; const b2 = 3 * fB[2];
  const c0 = 3 * eg[0]; const c1 = 3 * eg[1];

  // face A: uA = a1-a0, vA = a2-a0, mA = uA x vA, n1 = mA/LA
  const uAx = positions[a1] - positions[a0];
  const uAy = positions[a1 + 1] - positions[a0 + 1];
  const uAz = positions[a1 + 2] - positions[a0 + 2];
  const vAx = positions[a2] - positions[a0];
  const vAy = positions[a2 + 1] - positions[a0 + 1];
  const vAz = positions[a2 + 2] - positions[a0 + 2];
  const mAx = uAy * vAz - uAz * vAy;
  const mAy = uAz * vAx - uAx * vAz;
  const mAz = uAx * vAy - uAy * vAx;
  const LA = Math.hypot(mAx, mAy, mAz);
  const hasA = LA > EPS;
  let n1x = 0; let n1y = 0; let n1z = 0;
  if (hasA) { const inv = 1.0 / LA; n1x = mAx * inv; n1y = mAy * inv; n1z = mAz * inv; }

  // face B
  const uBx = positions[b1] - positions[b0];
  const uBy = positions[b1 + 1] - positions[b0 + 1];
  const uBz = positions[b1 + 2] - positions[b0 + 2];
  const vBx = positions[b2] - positions[b0];
  const vBy = positions[b2 + 1] - positions[b0 + 1];
  const vBz = positions[b2 + 2] - positions[b0 + 2];
  const mBx = uBy * vBz - uBz * vBy;
  const mBy = uBz * vBx - uBx * vBz;
  const mBz = uBx * vBy - uBy * vBx;
  const LB = Math.hypot(mBx, mBy, mBz);
  const hasB = LB > EPS;
  let n2x = 0; let n2y = 0; let n2z = 0;
  if (hasB) { const inv = 1.0 / LB; n2x = mBx * inv; n2y = mBy * inv; n2z = mBz * inv; }

  // edge: t = unit(e1-e0)
  const wx = positions[c1] - positions[c0];
  const wy = positions[c1 + 1] - positions[c0 + 1];
  const wz = positions[c1 + 2] - positions[c0 + 2];
  const Le = Math.hypot(wx, wy, wz);
  const hasE = Le > EPS;
  let tx = 0; let ty = 0; let tz = 0;
  if (hasE) { const inv = 1.0 / Le; tx = wx * inv; ty = wy * inv; tz = wz * inv; }

  const cRaw = n1x * n2x + n1y * n2y + n1z * n2z;
  const clamped = cRaw <= -1.0 || cRaw >= 1.0;
  const cc = clamped ? (cRaw <= -1.0 ? -1.0 : 1.0) : cRaw;
  // cxt = n1 x t = cross(n1, edgeVec)
  const cxtx = n1y * tz - n1z * ty;
  const cxty = n1z * tx - n1x * tz;
  const cxtz = n1x * ty - n1y * tx;
  const yy = cxtx * n2x + cxty * n2y + cxtz * n2z;
  const theta = Math.atan2(yy, cc);

  const denom = cc * cc + yy * yy;
  if (denom <= EPS) return theta; // adAtan2: zero gradient on degenerate denom

  const g = 1.0 / denom;
  const yc = clamped ? 0.0 : yy; // -y*dc term vanishes when clamp freezes c
  // t x n2
  const txn2x = ty * n2z - tz * n2y;
  const txn2y = tz * n2x - tx * n2z;
  const txn2z = tx * n2y - ty * n2x;
  // n2 x n1
  const n2n1x = n2y * n1z - n2z * n1y;
  const n2n1y = n2z * n1x - n2x * n1z;
  const n2n1z = n2x * n1y - n2y * n1x;
  // coefficient vectors: dθ = dn1.P1 + dt.Pe + dn2.P2
  const P1x = g * (cc * txn2x - yc * n2x);
  const P1y = g * (cc * txn2y - yc * n2y);
  const P1z = g * (cc * txn2z - yc * n2z);
  const Pex = g * cc * n2n1x;
  const Pey = g * cc * n2n1y;
  const Pez = g * cc * n2n1z;
  const P2x = g * (cc * cxtx - yc * n1x);
  const P2y = g * (cc * cxty - yc * n1y);
  const P2z = g * (cc * cxtz - yc * n1z);

  // face A: project P1 through unit-normal Jacobian q1 = (I - n1 n1^T) P1 / LA
  if (hasA) {
    const invLA = 1.0 / LA;
    const dotP1 = n1x * P1x + n1y * P1y + n1z * P1z;
    const q1x = (P1x - n1x * dotP1) * invLA;
    const q1y = (P1y - n1y * dotP1) * invLA;
    const q1z = (P1z - n1z * dotP1) * invLA;
    // ∂θ/∂a0 = q1 x (vA-uA); ∂θ/∂a1 = -(q1 x vA); ∂θ/∂a2 = q1 x uA
    const sAx = vAx - uAx; const sAy = vAy - uAy; const sAz = vAz - uAz;
    const la0 = 3 * topo.a[0]; const la1 = 3 * topo.a[1]; const la2 = 3 * topo.a[2];
    deriv[la0] += q1y * sAz - q1z * sAy;
    deriv[la0 + 1] += q1z * sAx - q1x * sAz;
    deriv[la0 + 2] += q1x * sAy - q1y * sAx;
    deriv[la1] += -(q1y * vAz - q1z * vAy);
    deriv[la1 + 1] += -(q1z * vAx - q1x * vAz);
    deriv[la1 + 2] += -(q1x * vAy - q1y * vAx);
    deriv[la2] += q1y * uAz - q1z * uAy;
    deriv[la2 + 1] += q1z * uAx - q1x * uAz;
    deriv[la2 + 2] += q1x * uAy - q1y * uAx;
  }

  // face B: q2 = (I - n2 n2^T) P2 / LB
  if (hasB) {
    const invLB = 1.0 / LB;
    const dotP2 = n2x * P2x + n2y * P2y + n2z * P2z;
    const q2x = (P2x - n2x * dotP2) * invLB;
    const q2y = (P2y - n2y * dotP2) * invLB;
    const q2z = (P2z - n2z * dotP2) * invLB;
    const sBx = vBx - uBx; const sBy = vBy - uBy; const sBz = vBz - uBz;
    const lb0 = 3 * topo.b[0]; const lb1 = 3 * topo.b[1]; const lb2 = 3 * topo.b[2];
    deriv[lb0] += q2y * sBz - q2z * sBy;
    deriv[lb0 + 1] += q2z * sBx - q2x * sBz;
    deriv[lb0 + 2] += q2x * sBy - q2y * sBx;
    deriv[lb1] += -(q2y * vBz - q2z * vBy);
    deriv[lb1 + 1] += -(q2z * vBx - q2x * vBz);
    deriv[lb1 + 2] += -(q2x * vBy - q2y * vBx);
    deriv[lb2] += q2y * uBz - q2z * uBy;
    deriv[lb2 + 1] += q2z * uBx - q2x * uBz;
    deriv[lb2 + 2] += q2x * uBy - q2y * uBx;
  }

  // edge: qe = (I - t t^T) Pe / Le; ∂θ/∂e0 = -qe, ∂θ/∂e1 = +qe
  if (hasE) {
    const invLe = 1.0 / Le;
    const dotPe = tx * Pex + ty * Pey + tz * Pez;
    const qex = (Pex - tx * dotPe) * invLe;
    const qey = (Pey - ty * dotPe) * invLe;
    const qez = (Pez - tz * dotPe) * invLe;
    const le0 = 3 * topo.e[0]; const le1 = 3 * topo.e[1];
    deriv[le0] += -qex; deriv[le0 + 1] += -qey; deriv[le0 + 2] += -qez;
    deriv[le1] += qex; deriv[le1 + 1] += qey; deriv[le1 + 2] += qez;
  }

  return theta;
}

// Reused scratch for analyticGradientFull's hinge loop (single-threaded, no
// reentrancy). 8 unique nodes is the max for a (faceA=3, faceB=3, edge=2) hinge.
const HINGE_GRAD_SCRATCH = new Float64Array(24);

// Drop-in shape-match of adSignedDihedral for the agreement test / external use.
export function closedFormSignedDihedral(positions, hinge) {
  const topo = hingeGradTopo(hinge);
  const deriv = new Float64Array(topo.nodes.length * 3);
  const theta = dihedralGrad(positions, hinge, topo, deriv);
  return { theta, deriv, nodes: topo.nodes };
}

export function analyticGradientFull(modelInput, positionsInput, externalForcesInput = null) {
  const model = modelInput.positions0 instanceof Float64Array ? modelInput : modelFromCanonical(modelInput);
  const positions = flattenPositions(positionsInput || model.positions0);
  const grad = new Float64Array(positions.length);

  for (const bar of model.bars) {
    const iOffset = 3 * bar.i;
    const jOffset = 3 * bar.j;
    const dx = positions[jOffset] - positions[iOffset];
    const dy = positions[jOffset + 1] - positions[iOffset + 1];
    const dz = positions[jOffset + 2] - positions[iOffset + 2];
    const length = norm3(dx, dy, dz);
    if (length <= EPS) continue;
    const scale = bar.stiffness * (length - bar.length0) / length;
    grad[iOffset] -= scale * dx;
    grad[iOffset + 1] -= scale * dy;
    grad[iOffset + 2] -= scale * dz;
    grad[jOffset] += scale * dx;
    grad[jOffset + 1] += scale * dy;
    grad[jOffset + 2] += scale * dz;
  }

  // Closed-form hinge gradient (Tier 1): reuse a single scratch buffer across
  // all hinges (max 8 unique nodes = 24 dofs) so the hinge loop allocates zero.
  // adSignedDihedral is retained as the positive control for the agreement test.
  // globalThis.__ORIGAMI_USE_AD_HINGE__ (default off) routes back to the AD path
  // for in-process A/B diagnostics; production always uses the closed form.
  const useAd = globalThis.__ORIGAMI_USE_AD_HINGE__ === true;
  const hingeDeriv = HINGE_GRAD_SCRATCH;
  for (const hinge of model.hinges) {
    let theta;
    let nodes;
    let deriv;
    if (useAd) {
      const angle = adSignedDihedral(positions, hinge);
      theta = angle.theta; nodes = angle.nodes; deriv = angle.deriv;
    } else {
      const topo = hingeGradTopo(hinge);
      const dim = topo.nodes.length * 3;
      for (let i = 0; i < dim; i += 1) hingeDeriv[i] = 0;
      theta = dihedralGrad(positions, hinge, topo, hingeDeriv);
      nodes = topo.nodes; deriv = hingeDeriv;
    }
    const residual = wrappedAngleDiff(theta, hinge.restAngle);
    const scale = hinge.stiffness * residual;
    for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
      const globalOffset = 3 * nodes[nodeIndex];
      const localOffset = 3 * nodeIndex;
      grad[globalOffset] += scale * deriv[localOffset];
      grad[globalOffset + 1] += scale * deriv[localOffset + 1];
      grad[globalOffset + 2] += scale * deriv[localOffset + 2];
    }
  }

  if (externalForcesInput) {
    const forces = flattenPositions(externalForcesInput);
    for (let i = 0; i < positions.length; i += 1) grad[i] -= forces[i];
  }
  return grad;
}

export function analyticGradient(model, positions, freeDofs, externalForces = null) {
  const full = analyticGradientFull(model, positions, externalForces);
  const grad = new Float64Array(freeDofs.length);
  for (let i = 0; i < freeDofs.length; i += 1) grad[i] = full[freeDofs[i]];
  return grad;
}

export function solve(modelInput, options = {}) {
  const model = modelInput.positions0 instanceof Float64Array ? modelInput : modelFromCanonical(modelInput);
  const positions = flattenPositions(options.initialPositions || options.initial_positions || model.positions0);
  const requestedLinearConstraints = normalizeLinearConstraints(
    options.linearConstraints ?? options.linear_constraints ?? options.directionalConstraints ?? options.directional_constraints,
    model.nodeCount,
    positions,
  );
  const fixedNodes = new Set((options.fixedNodes || options.fixed_nodes || []).map(Number));
  const fixedDofs = new Set((options.fixedDofs || options.fixed_dofs || [])
    .map((value) => Math.trunc(Number(value)))
    .filter((value) => Number.isInteger(value) && value >= 0 && value < model.nodeCount * 3));
  for (const node of fixedNodes) {
    if (!Number.isInteger(node) || node < 0 || node >= model.nodeCount) continue;
    fixedDofs.add(3 * node);
    fixedDofs.add(3 * node + 1);
    fixedDofs.add(3 * node + 2);
  }
  if (fixedDofs.size === 0 && requestedLinearConstraints.length === 0 && model.nodeCount > 0) {
    fixedDofs.add(0);
    fixedDofs.add(1);
    fixedDofs.add(2);
  }
  const linearProjection = projectLinearConstraintsToFreeDofs(
    requestedLinearConstraints,
    fixedDofs,
    positions,
  );
  const linearConstraints = linearProjection.active;
  enforceLinearConstraintPositions(positions, linearConstraints);
  const freeDofs = [];
  for (let node = 0; node < model.nodeCount; node += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      const dof = 3 * node + axis;
      if (!fixedDofs.has(dof)) freeDofs.push(dof);
    }
  }
  const externalForces = options.externalForces ? flattenPositions(options.externalForces) : null;
  const maxIterations = Number(options.maxIterations ?? options.max_iterations ?? 400);
  const tolerance = Number(options.tolerance ?? 1.0e-9);
  let step = Number(options.stepSize ?? 0.2);
  let currentEnergy = energy(model, positions, externalForces);
  let gradNorm = 0.0;
  let iterations = 0;

  const constrainedGradient = (sourcePositions) => {
    const grad = analyticGradientFull(model, sourcePositions, externalForces);
    for (const dof of fixedDofs) grad[dof] = 0;
    return projectLinearConstraintVectors(grad, linearConstraints);
  };
  const effectiveFreeDofCount = Math.max(freeDofs.length - linearConstraints.length, 1);

  for (; iterations < maxIterations; iterations += 1) {
    const grad = constrainedGradient(positions);
    let gradSquared = 0;
    for (const dof of freeDofs) gradSquared += grad[dof] * grad[dof];
    gradNorm = Math.sqrt(gradSquared / effectiveFreeDofCount);
    if (gradNorm <= tolerance) break;
    let accepted = false;
    let trialStep = step;
    for (let ls = 0; ls < 30; ls += 1) {
      const trial = new Float64Array(positions);
      for (const dof of freeDofs) trial[dof] -= trialStep * grad[dof];
      enforceLinearConstraintPositions(trial, linearConstraints);
      const trialEnergy = energy(model, trial, externalForces);
      if (Number.isFinite(trialEnergy) && trialEnergy <= currentEnergy) {
        positions.set(trial);
        currentEnergy = trialEnergy;
        step = Math.min(trialStep * 1.15, 1.0);
        accepted = true;
        break;
      }
      trialStep *= 0.5;
    }
    if (!accepted) break;
  }

  const c = components(model, positions);
  const strains = barStrains(model, positions);
  const maxBarStrain = strains.reduce((acc, value) => Math.max(acc, Math.abs(value)), 0);
  const rmsBarStrain = Math.sqrt(strains.reduce((acc, value) => acc + value * value, 0) / Math.max(strains.length, 1));
  const successEnergy = Math.max(1.0e-8, tolerance * 100.0);
  return {
    positions,
    positionsNested: unflattenPositions(positions),
    success: Number.isFinite(currentEnergy) && (gradNorm <= Math.max(tolerance * 10, 1.0e-8) || currentEnergy <= successEnergy),
    iterations,
    energy: c.axial + c.crease + c.facet_bend,
    components: c,
    maxBarStrain,
    rmsBarStrain,
    gradientNorm: gradNorm,
    linearConstraintCount: linearConstraints.length,
    linearConstraintRequestedCount: linearProjection.requestedCount,
    linearConstraintBlockedCount: linearProjection.blocked.length,
    linearConstraintProjections: [...linearProjection.active, ...linearProjection.blocked],
  };
}

export function rmsDistance(aInput, bInput) {
  const a = flattenPositions(aInput);
  const b = flattenPositions(bInput);
  if (a.length !== b.length) throw new Error("position arrays have different lengths");
  let total = 0.0;
  for (let i = 0; i < a.length; i += 1) total += (a[i] - b[i]) ** 2;
  return Math.sqrt(total / Math.max(a.length, 1));
}
