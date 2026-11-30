const EPS = 1.0e-12;
const UNIQUE_EPS = 1.0e-10;

function finiteNumber(value, fallback = 0.0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function edgeKey(a, b) {
  const ia = Number(a);
  const ib = Number(b);
  return ia < ib ? `${ia},${ib}` : `${ib},${ia}`;
}

function transformPoint(transform, point) {
  const [m00, m01, m10, m11] = transform.matrix;
  return [
    m00 * point[0] + m01 * point[1] + transform.offset[0],
    m10 * point[0] + m11 * point[1] + transform.offset[1],
  ];
}

function multiplyMatrices(a, b) {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
  ];
}

function multiplyMatrixVector(matrix, vector) {
  return [
    matrix[0] * vector[0] + matrix[1] * vector[1],
    matrix[2] * vector[0] + matrix[3] * vector[1],
  ];
}

function reflectionTransform(p0, p1) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const length = Math.hypot(dx, dy);
  if (length <= EPS) throw new Error("cannot reflect across a degenerate crease");
  const ux = dx / length;
  const uy = dy / length;
  const matrix = [
    2.0 * ux * ux - 1.0,
    2.0 * ux * uy,
    2.0 * uy * ux,
    2.0 * uy * uy - 1.0,
  ];
  const mapped = multiplyMatrixVector(matrix, p0);
  return {
    matrix,
    offset: [p0[0] - mapped[0], p0[1] - mapped[1]],
  };
}

function composeReflection(reflected, current) {
  const offset = multiplyMatrixVector(reflected.matrix, current.offset);
  return {
    matrix: multiplyMatrices(reflected.matrix, current.matrix),
    offset: [offset[0] + reflected.offset[0], offset[1] + reflected.offset[1]],
  };
}

function determinant2(matrix) {
  return matrix[0] * matrix[3] - matrix[1] * matrix[2];
}

function polygonArea(poly) {
  if (!poly || poly.length < 3) return 0.0;
  let twice = 0.0;
  for (let i = 0; i < poly.length; i += 1) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    twice += p0[0] * p1[1] - p0[1] * p1[0];
  }
  return 0.5 * Math.abs(twice);
}

function cross2(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

function segmentIntersection(a0, a1, b0, b1) {
  const rx = a1[0] - a0[0];
  const ry = a1[1] - a0[1];
  const sx = b1[0] - b0[0];
  const sy = b1[1] - b0[1];
  const denom = cross2(rx, ry, sx, sy);
  if (Math.abs(denom) <= EPS) return null;
  const qpx = b0[0] - a0[0];
  const qpy = b0[1] - a0[1];
  const t = cross2(qpx, qpy, sx, sy) / denom;
  const u = cross2(qpx, qpy, rx, ry) / denom;
  if (t < -UNIQUE_EPS || t > 1.0 + UNIQUE_EPS || u < -UNIQUE_EPS || u > 1.0 + UNIQUE_EPS) return null;
  return [a0[0] + t * rx, a0[1] + t * ry];
}

function polygonEdges(poly) {
  const edges = [];
  for (let i = 0; i < poly.length; i += 1) edges.push([poly[i], poly[(i + 1) % poly.length]]);
  return edges;
}

function uniqueSorted(values, eps = UNIQUE_EPS) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const out = [];
  for (const value of sorted) {
    if (out.length === 0 || Math.abs(value - out[out.length - 1]) > eps) out.push(value);
  }
  return out;
}

function unionIntervals(intervals) {
  const sorted = intervals
    .filter(([lo, hi]) => hi - lo > EPS)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const interval of sorted) {
    if (merged.length === 0 || interval[0] > merged[merged.length - 1][1] + UNIQUE_EPS) {
      merged.push(interval.slice());
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], interval[1]);
    }
  }
  return merged;
}

function yCrossingsAtX(poly, x) {
  const ys = [];
  for (const [p0, p1] of polygonEdges(poly)) {
    const x0 = p0[0];
    const x1 = p1[0];
    if (Math.abs(x1 - x0) <= EPS) continue;
    const lo = Math.min(x0, x1);
    const hi = Math.max(x0, x1);
    if (x <= lo + UNIQUE_EPS || x >= hi - UNIQUE_EPS) continue;
    const t = (x - x0) / (x1 - x0);
    ys.push(p0[1] + t * (p1[1] - p0[1]));
  }
  return uniqueSorted(ys);
}

function polygonIntervalsAtX(poly, x) {
  const ys = yCrossingsAtX(poly, x);
  const intervals = [];
  for (let i = 0; i + 1 < ys.length; i += 2) intervals.push([ys[i], ys[i + 1]]);
  return intervals;
}

function pointInPolygon(point, poly) {
  const [x, y] = point;
  let inside = false;
  for (const [p0, p1] of polygonEdges(poly)) {
    const [x0, y0] = p0;
    const [x1, y1] = p1;
    const cross = (x - x0) * (y1 - y0) - (y - y0) * (x1 - x0);
    if (Math.abs(cross) <= 1.0e-10) {
      if (
        Math.min(x0, x1) - 1.0e-10 <= x && x <= Math.max(x0, x1) + 1.0e-10
        && Math.min(y0, y1) - 1.0e-10 <= y && y <= Math.max(y0, y1) + 1.0e-10
      ) {
        return true;
      }
    }
    if ((y0 > y) !== (y1 > y)) {
      const xCross = ((x1 - x0) * (y - y0)) / (y1 - y0 + 1.0e-300) + x0;
      if (x < xCross) inside = !inside;
    }
  }
  return inside;
}

function polygonXBreaks(polygons) {
  const xs = [];
  const allEdges = [];
  for (const poly of polygons) {
    for (const point of poly) xs.push(point[0]);
    allEdges.push(...polygonEdges(poly));
  }
  for (let i = 0; i < allEdges.length; i += 1) {
    for (let j = i + 1; j < allEdges.length; j += 1) {
      const hit = segmentIntersection(allEdges[i][0], allEdges[i][1], allEdges[j][0], allEdges[j][1]);
      if (hit) xs.push(hit[0]);
    }
  }
  return uniqueSorted(xs);
}

function analyzePolygonCoverage(polygons) {
  if (!polygons.length) {
    return { footprintArea: 0.0, maxLayers: 0 };
  }
  const xBreaks = polygonXBreaks(polygons);
  let footprintArea = 0.0;
  let maxLayers = 0;
  for (let i = 0; i + 1 < xBreaks.length; i += 1) {
    const x0 = xBreaks[i];
    const x1 = xBreaks[i + 1];
    const width = x1 - x0;
    if (width <= EPS) continue;
    const xMid = 0.5 * (x0 + x1);
    const intervals = polygons.flatMap((poly) => polygonIntervalsAtX(poly, xMid));
    const merged = unionIntervals(intervals);
    footprintArea += width * merged.reduce((acc, [lo, hi]) => acc + Math.max(0.0, hi - lo), 0.0);

    const yBreaks = uniqueSorted(intervals.flat());
    for (let yIndex = 0; yIndex + 1 < yBreaks.length; yIndex += 1) {
      const y0 = yBreaks[yIndex];
      const y1 = yBreaks[yIndex + 1];
      if (y1 - y0 <= EPS) continue;
      const yMid = 0.5 * (y0 + y1);
      const count = polygons.reduce((acc, poly) => acc + (pointInPolygon([xMid, yMid], poly) ? 1 : 0), 0);
      maxLayers = Math.max(maxLayers, count);
    }
  }
  return { footprintArea, maxLayers };
}

function bboxForPolygons(polygons) {
  const points = polygons.flat();
  if (!points.length) {
    return { min: [0.0, 0.0], max: [0.0, 0.0], width: 0.0, height: 0.0 };
  }
  const min = [Infinity, Infinity];
  const max = [-Infinity, -Infinity];
  for (const point of points) {
    min[0] = Math.min(min[0], point[0]);
    min[1] = Math.min(min[1], point[1]);
    max[0] = Math.max(max[0], point[0]);
    max[1] = Math.max(max[1], point[1]);
  }
  return {
    min,
    max,
    width: max[0] - min[0],
    height: max[1] - min[1],
  };
}

function coerceFaceVertex(value, idToIndex) {
  if (typeof value === "string") {
    if (!idToIndex.has(value)) throw new Error(`unknown face vertex id: ${value}`);
    return idToIndex.get(value);
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new Error(`invalid face vertex: ${value}`);
  return number;
}

function normalizeNodes(doc) {
  const vertices = [];
  const idToIndex = new Map();
  if (Array.isArray(doc?.nodes) && doc.nodes.length > 0) {
    doc.nodes.forEach((node, fallbackIndex) => {
      const index = Number(node.canonical_index ?? node.canonicalIndex ?? node.original_index ?? node.originalIndex ?? fallbackIndex);
      if (!Number.isInteger(index) || index < 0) throw new Error(`invalid node index for ${node.id ?? fallbackIndex}`);
      const dev = node.dev || node.rest2d || node.rest3d || [0.0, 0.0];
      vertices[index] = [finiteNumber(dev[0]), finiteNumber(dev[1])];
      if (node.id != null) idToIndex.set(String(node.id), index);
    });
  }
  if (Array.isArray(doc?.vertices_coords) && doc.vertices_coords.length > 0) {
    doc.vertices_coords.forEach((point, index) => {
      if (!vertices[index]) vertices[index] = [finiteNumber(point[0]), finiteNumber(point[1])];
    });
    (doc.x_origami_design_vertex_ids || []).forEach((id, index) => idToIndex.set(String(id), index));
  }
  if (Array.isArray(doc?.model?.positions0) && doc.model.positions0.length > 0) {
    doc.model.positions0.forEach((point, index) => {
      if (!vertices[index]) vertices[index] = [finiteNumber(point[0]), finiteNumber(point[1])];
    });
  }
  if (!vertices.length) throw new Error("flat-fold layout requires nodes[].dev, vertices_coords, or model.positions0");
  for (let index = 0; index < vertices.length; index += 1) {
    if (!vertices[index]) throw new Error(`missing 2D coordinate for vertex ${index}`);
  }
  return { vertices, idToIndex };
}

function normalizeFaces(doc, idToIndex) {
  if (Array.isArray(doc?.faces) && doc.faces.length > 0) {
    return doc.faces.map((face, index) => {
      const raw = Array.isArray(face) ? face : (face.nodes || face.vertices || face.canonical || face.indices || []);
      return {
        id: String(face.id ?? face.faceId ?? `f_${String(index).padStart(3, "0")}`),
        vertices: raw.map((value) => coerceFaceVertex(value, idToIndex)),
      };
    });
  }
  if (Array.isArray(doc?.faces_vertices) && doc.faces_vertices.length > 0) {
    const faceIds = doc.x_origami_design_face_ids || [];
    return doc.faces_vertices.map((face, index) => ({
      id: String(faceIds[index] ?? `f_${String(index).padStart(3, "0")}`),
      vertices: face.map((value) => coerceFaceVertex(value, idToIndex)),
    }));
  }
  if (Array.isArray(doc?.model?.triangles) && doc.model.triangles.length > 0) {
    return doc.model.triangles.map((face, index) => ({
      id: `f_${String(index).padStart(3, "0")}`,
      vertices: face.map((value) => coerceFaceVertex(value, idToIndex)),
    }));
  }
  throw new Error("flat-fold layout requires faces, faces_vertices, or model.triangles");
}

function normalizeDocument(doc) {
  const { vertices, idToIndex } = normalizeNodes(doc);
  const faces = normalizeFaces(doc, idToIndex)
    .filter((face) => new Set(face.vertices).size >= 3);
  if (!faces.length) throw new Error("flat-fold layout requires at least one non-degenerate face");
  for (const face of faces) {
    for (const vertex of face.vertices) {
      if (!vertices[vertex]) throw new Error(`face ${face.id} references missing vertex ${vertex}`);
    }
  }
  const units = typeof doc?.units === "string" ? doc.units : doc?.units?.length;
  return {
    name: String(doc?.name ?? doc?.file_title ?? "flat_fold_document"),
    units: String(units ?? "model units"),
    vertices,
    faces,
  };
}

function facetAdjacency(faces) {
  const edgeToFaces = new Map();
  faces.forEach((face, faceIndex) => {
    for (let i = 0; i < face.vertices.length; i += 1) {
      const a = face.vertices[i];
      const b = face.vertices[(i + 1) % face.vertices.length];
      const key = edgeKey(a, b);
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

function flatFoldPlace(pattern, seedFace = 0) {
  const transforms = Array(pattern.faces.length).fill(null);
  const depths = Array(pattern.faces.length).fill(null);
  const queue = [seedFace];
  let maxCycleError = 0.0;
  transforms[seedFace] = { matrix: [1.0, 0.0, 0.0, 1.0], offset: [0.0, 0.0] };
  depths[seedFace] = 0;

  const adjacency = facetAdjacency(pattern.faces);
  while (queue.length > 0) {
    const currentIndex = queue.shift();
    const current = transforms[currentIndex];
    for (const { neighbor, edge } of adjacency[currentIndex]) {
      const p0 = transformPoint(current, pattern.vertices[edge[0]]);
      const p1 = transformPoint(current, pattern.vertices[edge[1]]);
      const next = composeReflection(reflectionTransform(p0, p1), current);
      if (!transforms[neighbor]) {
        transforms[neighbor] = next;
        depths[neighbor] = depths[currentIndex] + 1;
        queue.push(neighbor);
        continue;
      }
      const oldTransform = transforms[neighbor];
      const faceVertices = pattern.faces[neighbor].vertices;
      let squared = 0.0;
      for (const vertex of faceVertices) {
        const oldPoint = transformPoint(oldTransform, pattern.vertices[vertex]);
        const newPoint = transformPoint(next, pattern.vertices[vertex]);
        squared += (oldPoint[0] - newPoint[0]) ** 2 + (oldPoint[1] - newPoint[1]) ** 2;
      }
      maxCycleError = Math.max(maxCycleError, Math.sqrt(squared / faceVertices.length));
    }
  }

  const polygons = [];
  const unplacedFaces = [];
  pattern.faces.forEach((face, faceIndex) => {
    const transform = transforms[faceIndex];
    if (!transform) {
      unplacedFaces.push(face.id);
      return;
    }
    polygons[faceIndex] = face.vertices.map((vertex) => transformPoint(transform, pattern.vertices[vertex]));
  });
  return { transforms, depths, polygons, cycleError: maxCycleError, unplacedFaces };
}

export function computeFlatFoldLayout(doc, options = {}) {
  const pattern = normalizeDocument(doc);
  const seedFace = Number(options.seedFace ?? 0);
  if (!Number.isInteger(seedFace) || seedFace < 0 || seedFace >= pattern.faces.length) {
    throw new Error(`invalid seedFace ${options.seedFace}`);
  }
  const placement = flatFoldPlace(pattern, seedFace);
  const placedPolygons = placement.polygons.filter(Boolean);
  const sheetArea = pattern.faces.reduce((acc, face) => {
    const poly = face.vertices.map((vertex) => pattern.vertices[vertex]);
    return acc + polygonArea(poly);
  }, 0.0);
  const { footprintArea, maxLayers } = analyzePolygonCoverage(placedPolygons);
  const footprintBbox = bboxForPolygons(placedPolygons);
  const faces = pattern.faces.map((face, faceIndex) => {
    const transform = placement.transforms[faceIndex];
    return {
      faceId: face.id,
      vertices2d: placement.polygons[faceIndex] || [],
      layerIndex: placement.depths[faceIndex] ?? null,
      mirrored: transform ? determinant2(transform.matrix) < 0.0 : null,
    };
  });

  return {
    schema: "flat_fold_layout_v1",
    pattern: pattern.name,
    units: pattern.units,
    faces,
    footprintBbox,
    footprintArea,
    sheetArea,
    footprintAreaOverSheetArea: footprintArea / Math.max(sheetArea, EPS),
    maxLayers,
    cycleError: placement.cycleError,
    unplacedFaces: placement.unplacedFaces,
    layerOrderIsHeuristic: true,
    diagnostics: {
      facetCount: pattern.faces.length,
      placedFacetCount: placedPolygons.length,
      areaMethod: "vertical_decomposition_union",
      layerIndexMethod: "facet_adjacency_bfs_depth",
      cycleErrorMetric: "max_rms_vertex_delta_on_revisited_facets",
    },
  };
}

export const _flatFoldInternalsForTests = {
  normalizeDocument,
  polygonArea,
  reflectionTransform,
  analyzePolygonCoverage,
};
