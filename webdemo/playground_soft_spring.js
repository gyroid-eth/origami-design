const EPS = 1.0e-9;

const AXIS = new Map([
  ["x", 0], ["y", 1], ["z", 2],
  [0, 0], [1, 1], [2, 2],
  ["0", 0], ["1", 1], ["2", 2],
]);

function clamp01(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

function finiteNumber(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function axisIndex(value, fallback = 2) {
  return AXIS.has(value) ? AXIS.get(value) : fallback;
}

function isFlatPositionArray(value) {
  return ArrayBuffer.isView(value)
    || (Array.isArray(value) && value.length > 0 && typeof value[0] === "number");
}

function positionRows(positions) {
  if (!positions) throw new Error("positions are required");
  if (isFlatPositionArray(positions)) {
    if (positions.length % 3 !== 0) {
      throw new Error(`flat positions length must be divisible by 3, got ${positions.length}`);
    }
    return Array.from({ length: positions.length / 3 }, (_, i) => [
      Number(positions[3 * i]),
      Number(positions[3 * i + 1]),
      Number(positions[3 * i + 2]),
    ]);
  }
  if (Array.isArray(positions)) {
    return positions.map((row, index) => {
      if (!Array.isArray(row) && !ArrayBuffer.isView(row)) {
        throw new Error(`positions[${index}] must be a 3-vector`);
      }
      return [Number(row[0]), Number(row[1]), Number(row[2])];
    });
  }
  throw new Error("positions must be either flat xyz values or rows");
}

function rowsLikeTemplate(rows, template) {
  if (isFlatPositionArray(template)) {
    const flat = new Float64Array(rows.length * 3);
    for (let i = 0; i < rows.length; i += 1) {
      flat[3 * i] = rows[i][0];
      flat[3 * i + 1] = rows[i][1];
      flat[3 * i + 2] = rows[i][2];
    }
    return flat;
  }
  return rows.map((row) => row.slice());
}

function canonicalNode(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function explicitPairNodes(pair) {
  if (!Array.isArray(pair?.nodes) || pair.nodes.length !== 2) return null;
  const a = canonicalNode(pair.nodes[0]);
  const b = canonicalNode(pair.nodes[1]);
  return a === null || b === null ? null : [a, b];
}

function endpointWeights(ref) {
  if (typeof ref === "number" || typeof ref === "string") {
    const node = canonicalNode(ref);
    if (node === null) throw new Error(`invalid node reference: ${ref}`);
    return [{ nodeIndex: node, weight: 1 }];
  }
  if (Array.isArray(ref) || ArrayBuffer.isView(ref)) {
    if (ref.length === 1) {
      const node = canonicalNode(ref[0]);
      if (node === null) throw new Error(`invalid node reference: ${ref}`);
      return [{ nodeIndex: node, weight: 1 }];
    }
    if (ref.length === 2) {
      const a = canonicalNode(ref[0]);
      const b = canonicalNode(ref[1]);
      if (a === null || b === null) throw new Error(`invalid edge reference: ${ref}`);
      return [{ nodeIndex: a, weight: 0.5 }, { nodeIndex: b, weight: 0.5 }];
    }
  }
  if (ref && typeof ref === "object") {
    if ("nodeIndex" in ref || "node" in ref) {
      const node = canonicalNode(ref.nodeIndex ?? ref.node);
      if (node === null) throw new Error(`invalid node reference: ${JSON.stringify(ref)}`);
      return [{ nodeIndex: node, weight: 1 }];
    }
    if ("edge" in ref || "canonical" in ref || "nodes" in ref) {
      return endpointWeights(ref.edge ?? ref.canonical ?? ref.nodes);
    }
  }
  throw new Error(`unsupported spring endpoint reference: ${JSON.stringify(ref)}`);
}

function pairEndpoint(pair, side) {
  if (Array.isArray(pair)) return pair[side];
  if (pair.edges) return pair.edges[side];
  if (pair.edgeA || pair.edgeB) return side === 0 ? pair.edgeA : pair.edgeB;
  if (pair.nodeA !== undefined || pair.nodeB !== undefined) {
    return side === 0 ? pair.nodeA : pair.nodeB;
  }
  if (pair.a !== undefined || pair.b !== undefined) return side === 0 ? pair.a : pair.b;
  if (pair.from !== undefined || pair.to !== undefined) return side === 0 ? pair.from : pair.to;
  throw new Error(`spring pair is missing endpoints: ${JSON.stringify(pair)}`);
}

function anchorFromRef(ref, rows) {
  const weights = endpointWeights(ref);
  const point = [0, 0, 0];
  for (const { nodeIndex, weight } of weights) {
    const row = rows[nodeIndex];
    if (!row) {
      const error = new RangeError(`node ${nodeIndex} is outside positions`);
      error.code = "SOFT_SPRING_NODE_OUT_OF_RANGE";
      error.nodeIndex = nodeIndex;
      throw error;
    }
    point[0] += weight * row[0];
    point[1] += weight * row[1];
    point[2] += weight * row[2];
  }
  return { weights, point };
}

function resolvedPair(pair, rows) {
  // UI-authored weld springs deliberately carry both the source `edges` metadata
  // and the flip-aware physical `nodes` correspondence.  `nodes` is authoritative:
  // resolving the edge arrays first and then applying a node hint silently selected
  // ref[0] from each edge, so the force disagreed with the correctly drawn overlay.
  // Keep edge-midpoint handling as a fallback only for pairs without a valid node pair.
  const nodes = explicitPairNodes(pair);
  if (nodes) {
    return {
      anchorA: anchorFromRef(nodes[0], rows),
      anchorB: anchorFromRef(nodes[1], rows),
    };
  }
  const aRef = pairEndpoint(pair, 0);
  const bRef = pairEndpoint(pair, 1);
  return {
    anchorA: anchorFromRef(aRef, rows),
    anchorB: anchorFromRef(bRef, rows),
  };
}

function distanceBetweenAnchors(anchorA, anchorB) {
  const dx = anchorB.point[0] - anchorA.point[0];
  const dy = anchorB.point[1] - anchorA.point[1];
  const dz = anchorB.point[2] - anchorA.point[2];
  return { dx, dy, dz, length: Math.hypot(dx, dy, dz) };
}

function addForce(out, nodeIndex, fx, fy, fz) {
  const key = String(nodeIndex);
  if (!out[key]) out[key] = [0, 0, 0];
  out[key][0] += fx;
  out[key][1] += fy;
  out[key][2] += fz;
}

export function softSpringPairDistances({ pairs = [], positions }) {
  const rows = positionRows(positions);
  return pairs.map((pair, index) => {
    const base = {
      index,
      id: pair?.id ?? null,
      targetLength: finiteNumber(pair?.targetLength ?? pair?.targetGap ?? pair?.gap, null),
      restLength: finiteNumber(pair?.restLength ?? pair?.initialLength ?? pair?.rest_length, null),
    };
    try {
      const { anchorA, anchorB } = resolvedPair(pair, rows);
      const { length } = distanceBetweenAnchors(anchorA, anchorB);
      return { ...base, length, warning: null };
    } catch (error) {
      // Pair distances are an observability path used while building snapshots.
      // A model replacement can temporarily expose a stale node reference; that
      // must be loud in state but must never suppress the entire postState reply.
      // Keep malformed endpoint specifications throwing so configuration bugs are
      // not silently converted into missing data.
      if (error?.code !== "SOFT_SPRING_NODE_OUT_OF_RANGE") throw error;
      return {
        ...base,
        length: null,
        warning: {
          code: error.code,
          nodeIndex: error.nodeIndex,
          message: error.message,
        },
      };
    }
  });
}

export function computeSoftSpringForces({ pairs = [], positions, params = {} } = {}) {
  const rows = positionRows(positions);
  const out = {};
  const globallyAttached = params.attached !== false;
  if (!globallyAttached) return out;

  const globalTension = clamp01(params.tension, 1);
  const globalStiffness = finiteNumber(params.stiffness ?? params.k, 1);
  const globalTarget = finiteNumber(params.targetLength ?? params.targetGap ?? params.gap, 0);
  const globalContraction = clamp01(params.contraction ?? params.shrink, 1);
  const globalMaxForce = finiteNumber(params.maxForce, Infinity);
  const allowCompression = params.allowCompression === true;

  for (const pair of pairs || []) {
    if (!pair || pair.attached === false) continue;
    const tension = clamp01(pair.tension ?? globalTension, globalTension);
    if (tension <= 0) continue;

    const { anchorA, anchorB } = resolvedPair(pair, rows);
    const { dx, dy, dz, length } = distanceBetweenAnchors(anchorA, anchorB);
    if (!(length > EPS)) continue;

    const targetLength = Math.max(0, finiteNumber(
      pair.targetLength ?? pair.targetGap ?? pair.gap,
      globalTarget,
    ));
    const restLength = finiteNumber(pair.restLength ?? pair.initialLength ?? pair.rest_length, null);
    const contraction = clamp01(pair.contraction ?? pair.shrink ?? globalContraction, globalContraction);
    const effectiveRest = restLength === null
      ? targetLength
      : Math.max(0, restLength + (targetLength - restLength) * contraction);
    const extension = length - effectiveRest;
    if (!allowCompression && extension <= 0) continue;

    const stiffness = finiteNumber(pair.stiffness ?? pair.k, globalStiffness);
    let magnitude = tension * stiffness * extension;
    const maxForce = Math.max(0, finiteNumber(pair.maxForce, globalMaxForce));
    if (Number.isFinite(maxForce)) {
      magnitude = Math.max(-maxForce, Math.min(maxForce, magnitude));
    }

    const ux = dx / length;
    const uy = dy / length;
    const uz = dz / length;
    for (const { nodeIndex, weight } of anchorA.weights) {
      addForce(out, nodeIndex, weight * magnitude * ux, weight * magnitude * uy, weight * magnitude * uz);
    }
    for (const { nodeIndex, weight } of anchorB.weights) {
      addForce(out, nodeIndex, -weight * magnitude * ux, -weight * magnitude * uy, -weight * magnitude * uz);
    }
  }
  return out;
}

export function applySymmetryBreakNudge(positions, options = {}) {
  const rows = positionRows(positions);
  const axis = axisIndex(options.axis ?? "z", 2);
  const gradientAxis = axisIndex(options.gradientAxis ?? options.centerAxis ?? "x", 0);
  const magnitude = finiteNumber(options.magnitude, 0);
  const profile = options.profile || "curl";
  if (magnitude === 0) return rowsLikeTemplate(rows, positions);

  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    min = Math.min(min, row[gradientAxis]);
    max = Math.max(max, row[gradientAxis]);
  }
  const center = finiteNumber(options.center, 0.5 * (min + max));
  const span = Math.max(EPS, max - min);
  const next = rows.map((row) => row.slice());
  for (const row of next) {
    const t = Math.max(-1, Math.min(1, (row[gradientAxis] - center) / (0.5 * span)));
    let shape = t;
    if (profile === "sine") shape = Math.sin(t * Math.PI * 0.5);
    else if (profile === "quadratic") shape = t * Math.abs(t);
    else if (profile === "one-sided") shape = Math.max(0, t);
    row[axis] += magnitude * shape;
  }
  return rowsLikeTemplate(next, positions);
}

function pairWithRestLength(pair, positions) {
  const copy = { ...pair };
  if (!positions || finiteNumber(copy.restLength ?? copy.initialLength ?? copy.rest_length, null) !== null) {
    return copy;
  }
  const rows = positionRows(positions);
  const { anchorA, anchorB } = resolvedPair(copy, rows);
  copy.restLength = distanceBetweenAnchors(anchorA, anchorB).length;
  return copy;
}

export function createSoftSpringState(initial = {}) {
  return {
    attached: initial.attached === true,
    params: {
      tension: clamp01(initial.params?.tension ?? initial.tension, 0),
      stiffness: finiteNumber(initial.params?.stiffness ?? initial.stiffness, 1),
      targetLength: Math.max(0, finiteNumber(initial.params?.targetLength ?? initial.targetLength, 0)),
      contraction: clamp01(initial.params?.contraction ?? initial.contraction, 1),
      maxForce: finiteNumber(initial.params?.maxForce ?? initial.maxForce, Infinity),
    },
    pairs: (initial.pairs || []).map((pair) => ({ ...pair })),
  };
}

export function registerSoftSpringPair(state, pair, positions = null) {
  const next = createSoftSpringState(state);
  next.pairs.push(pairWithRestLength(pair, positions));
  return next;
}

export function setSoftSpringPairs(state, pairs, positions = null) {
  const next = createSoftSpringState(state);
  next.pairs = (pairs || []).map((pair) => pairWithRestLength(pair, positions));
  return next;
}

export function attachSoftSprings(state, positions = null) {
  const next = createSoftSpringState(state);
  next.attached = true;
  next.params.tension = clamp01(next.params.tension, 1);
  next.pairs = next.pairs.map((pair) => pairWithRestLength({ ...pair, attached: true }, positions));
  return next;
}

export function detachSoftSprings(state) {
  const next = createSoftSpringState(state);
  next.attached = false;
  next.pairs = next.pairs.map((pair) => ({ ...pair, attached: false }));
  return next;
}

export function setSoftSpringTension(state, tension) {
  const next = createSoftSpringState(state);
  next.params.tension = clamp01(tension, next.params.tension);
  return next;
}

export function setSoftSpringContraction(state, contraction) {
  const next = createSoftSpringState(state);
  next.params.contraction = clamp01(contraction, next.params.contraction);
  return next;
}

export function getSpringState(state) {
  return JSON.parse(JSON.stringify(createSoftSpringState(state)));
}

export function forcesToFlatArray(forces, nodeCount) {
  const flat = new Float64Array(Math.max(0, Number(nodeCount) || 0) * 3);
  for (const [key, value] of Object.entries(forces || {})) {
    const node = canonicalNode(key);
    if (node === null || node >= nodeCount) continue;
    flat[3 * node] = Number(value[0]) || 0;
    flat[3 * node + 1] = Number(value[1]) || 0;
    flat[3 * node + 2] = Number(value[2]) || 0;
  }
  return flat;
}
