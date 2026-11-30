// Pure, browser-safe area-weld lowering.  A face weld is an exact node
// identification over two whole material polygons, never a stiffness law.
import { energy, integrity, modelFromFold, signedDihedral } from "./solver.js";

const EPS = 1.0e-10;
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;
const AREA_TYPE = "area_weld";
const AREA_LAW = "exact_node_identification";
const SOURCE_KEY = "x_area_weld_source";

export class AreaWeldError extends Error {
  constructor(code, detail = code) {
    super(detail);
    this.name = "AreaWeldError";
    this.code = code;
  }
}

function clone(value) {
  return structuredClone(value);
}

function object(value, field, code = "invalid_area_weld") {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new AreaWeldError(code, `${field} must be a plain object`);
  }
  return value;
}

function identifier(value, field) {
  const normalized = String(value || "");
  if (!IDENTIFIER.test(normalized)) throw new AreaWeldError("invalid_area_weld", `${field} is invalid`);
  return normalized;
}

function finiteRows(value, field, expected = null) {
  if (!Array.isArray(value) || value.some((row) => !Array.isArray(row) || row.length !== 3
      || row.some((number) => !Number.isFinite(Number(number))))) {
    throw new AreaWeldError("invalid_area_weld", `${field} must contain finite xyz rows`);
  }
  if (expected !== null && value.length !== expected) {
    throw new AreaWeldError("invalid_area_weld", `${field} must contain exactly ${expected} material rows`);
  }
  return value.map((row) => row.map(Number));
}

function pairKey(left, right) {
  return left < right ? `${left},${right}` : `${right},${left}`;
}

function distance(left, right) {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}

function subtract(left, right) {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function cross(left, right) {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ];
}

function norm(vector) {
  return Math.hypot(...vector);
}

function sourceNodeOrder(document) {
  const nodes = Array.isArray(document.nodes) ? document.nodes : [];
  if (!nodes.length) throw new AreaWeldError("missing_material_source", "document.nodes must expose original material vertices");
  const ordered = Array(nodes.length);
  for (const [index, node] of nodes.entries()) {
    const original = Number(node?.original_index ?? node?.originalIndex ?? index);
    const id = identifier(node?.id, `document.nodes[${index}].id`);
    if (!Number.isInteger(original) || original < 0 || original >= nodes.length || ordered[original]) {
      throw new AreaWeldError("invalid_material_source", "document nodes must have a unique complete original_index order");
    }
    ordered[original] = { ...clone(node), id, original };
  }
  return ordered;
}

function sourceFromDocument(documentInput) {
  const document = object(documentInput, "document");
  if (document[SOURCE_KEY]) return reconcileCachedSource(document, normalizeSource(document[SOURCE_KEY]));

  const nodes = sourceNodeOrder(document);
  const count = nodes.length;
  const model = object(document.model, "document.model", "missing_material_source");
  const originalPositions = finiteRows(model.original_positions || model.originalPositions, "document.model.original_positions", count);
  const vertexIds = nodes.map((node) => node.id);
  const idToOriginal = new Map(vertexIds.map((id, index) => [id, index]));
  const development = finiteRows(document.x_flat_development || document.xFlatDevelopment
    || nodes.map((node) => [node.dev?.[0], node.dev?.[1], 0]), "document development", count);
  const faces = Array.from(document.faces_vertices || document.facesVertices || [], (face, index) => {
    if (!Array.isArray(face) || face.length < 3 || face.some((vertex) => !Number.isInteger(Number(vertex)))) {
      throw new AreaWeldError("invalid_material_source", `faces_vertices[${index}] is not an original polygon`);
    }
    return face.map(Number);
  });
  const provenanceIds = document.provenance?.fold_ids?.x_origami_design_face_ids;
  const faceIds = Array.from(document.x_origami_design_face_ids || document.xOrigamiDesignFaceIds || provenanceIds
    || faces.map((_, index) => `f_${index}`), String);
  if (faceIds.length !== faces.length || new Set(faceIds).size !== faceIds.length) {
    throw new AreaWeldError("invalid_material_source", "source faces need one unique stable face ID each");
  }

  const edges = Array.from(document.edges || [], (edge, index) => {
    const edgeId = identifier(edge?.id, `document.edges[${index}].id`);
    const ids = Array.from(edge?.vertices || [] , String);
    if (ids.length !== 2 || !idToOriginal.has(ids[0]) || !idToOriginal.has(ids[1])) {
      throw new AreaWeldError("invalid_material_source", `edge ${edgeId} must retain original stable vertex IDs`);
    }
    return {
      id: edgeId,
      originalVertices: [idToOriginal.get(ids[0]), idToOriginal.get(ids[1])],
      assignment: String(edge.assignment || "U"),
      targetFoldAngleDeg: Number(edge.target_fold_angle_deg ?? edge.targetFoldAngleDeg ?? 0),
      template: clone(edge),
    };
  });
  if (!edges.length || new Set(edges.map((edge) => edge.id)).size !== edges.length
      || edges.some((edge) => !Number.isFinite(edge.targetFoldAngleDeg))) {
    throw new AreaWeldError("invalid_material_source", "source edges must retain finite original assignments and fold angles");
  }
  const legacyPairs = Array.from(model.weld_pairs || model.weldPairs || [], (pair, index) => validateNumericPair(pair, count, `model.weld_pairs[${index}]`));
  const records = Array.from(document.weld_records || []).filter((record) => record?.type === AREA_TYPE).map(clone);
  return normalizeSource({
    version: 1,
    vertexIds,
    originalPositions,
    development,
    faces,
    faceIds,
    edges,
    nodeTemplates: nodes.map((node) => clone(node)),
    legacyPairs,
    recordCatalog: records,
    stiffness: clone(document.stiffness || {}),
  });
}

// The cached source owns original material topology/rest coordinates, but it
// must not overwrite later durable authored changes made by stable edge ID.
// Reconcile precisely the editable material laws which affect recompile.
function reconcileCachedSource(document, source) {
  const currentEdges = new Map(Array.from(document.edges || [], (edge) => [String(edge?.id || ""), edge]));
  for (const edge of source.edges) {
    const current = currentEdges.get(edge.id);
    if (!current) throw new AreaWeldError("stale_material_source", `cached source edge ${edge.id} no longer exists`);
    const ids = Array.from(current.vertices || [], String);
    const expected = edge.originalVertices.map((original) => source.vertexIds[original]);
    if (ids.length !== 2 || ids[0] !== expected[0] || ids[1] !== expected[1]) {
      throw new AreaWeldError("stale_material_source", `cached source edge ${edge.id} no longer has its original material endpoints`);
    }
    const target = Number(current.target_fold_angle_deg ?? current.targetFoldAngleDeg);
    if (!Number.isFinite(target)) throw new AreaWeldError("stale_material_source", `current edge ${edge.id} has a non-finite fold target`);
    edge.assignment = String(current.assignment || "U");
    edge.targetFoldAngleDeg = target;
    edge.template = clone(current);
  }
  source.stiffness = clone(document.stiffness || source.stiffness || {});
  return source;
}

function validateNumericPair(pair, count, field) {
  if (!Array.isArray(pair) || pair.length !== 2) throw new AreaWeldError("invalid_material_source", `${field} must be an original pair`);
  const values = pair.map(Number);
  if (values.some((value) => !Number.isInteger(value) || value < 0 || value >= count) || values[0] === values[1]) {
    throw new AreaWeldError("invalid_material_source", `${field} has an invalid original material vertex`);
  }
  return values;
}

function normalizeSource(raw) {
  const source = clone(object(raw, SOURCE_KEY, "invalid_material_source"));
  const count = Array.isArray(source.vertexIds) ? source.vertexIds.length : 0;
  if (!count || new Set(source.vertexIds.map((id, index) => identifier(id, `source.vertexIds[${index}]`))).size !== count) {
    throw new AreaWeldError("invalid_material_source", "area-weld source needs unique stable material vertex IDs");
  }
  source.vertexIds = source.vertexIds.map(String);
  source.originalPositions = finiteRows(source.originalPositions, "source.originalPositions", count);
  source.development = finiteRows(source.development, "source.development", count);
  if (!Array.isArray(source.faces) || !Array.isArray(source.faceIds) || source.faces.length !== source.faceIds.length
      || new Set(source.faceIds.map((id, index) => identifier(id, `source.faceIds[${index}]`))).size !== source.faces.length) {
    throw new AreaWeldError("invalid_material_source", "area-weld source needs unique stable original face IDs");
  }
  source.faceIds = source.faceIds.map(String);
  source.faces = source.faces.map((face, index) => validateFaceRing(face, count, `source.faces[${index}]`));
  if (!Array.isArray(source.edges) || !source.edges.length || !Array.isArray(source.nodeTemplates)
      || source.nodeTemplates.length !== count) {
    throw new AreaWeldError("invalid_material_source", "area-weld source is missing original CP data");
  }
  source.edges = source.edges.map((edge, index) => {
    object(edge, `source.edges[${index}]`, "invalid_material_source");
    return {
      id: identifier(edge.id, `source.edges[${index}].id`),
      originalVertices: validateNumericPair(edge.originalVertices, count, `source.edges[${index}].originalVertices`),
      assignment: String(edge.assignment || "U"),
      targetFoldAngleDeg: finiteNumber(edge.targetFoldAngleDeg, `source.edges[${index}].targetFoldAngleDeg`),
      template: clone(edge.template || {}),
    };
  });
  if (new Set(source.edges.map((edge) => edge.id)).size !== source.edges.length) {
    throw new AreaWeldError("invalid_material_source", "area-weld source edge IDs must be unique");
  }
  source.legacyPairs = Array.from(source.legacyPairs || [], (pair, index) => validateNumericPair(pair, count, `source.legacyPairs[${index}]`));
  source.recordCatalog = Array.from(source.recordCatalog || [], clone);
  source.stiffness = clone(source.stiffness || {});
  source.version = 1;
  return source;
}

function finiteNumber(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new AreaWeldError("invalid_area_weld", `${field} must be finite`);
  return number;
}

function validateFaceRing(raw, count, field) {
  if (!Array.isArray(raw) || raw.length < 3) throw new AreaWeldError("invalid_face", `${field} needs at least three corners`);
  const ring = raw.map(Number);
  if (ring.some((vertex) => !Number.isInteger(vertex) || vertex < 0 || vertex >= count) || new Set(ring).size !== ring.length) {
    throw new AreaWeldError("invalid_face", `${field} has duplicate or out-of-range material vertices`);
  }
  return ring;
}

function faceIndex(source, faceId) {
  const index = source.faceIds.indexOf(identifier(faceId, "face ID"));
  if (index < 0) throw new AreaWeldError("unknown_face", `unknown material face ${faceId}`);
  return index;
}

function projectedPolygon(ring, positions, label) {
  let normal = [0, 0, 0];
  for (let index = 0; index < ring.length; index += 1) {
    const a = positions[ring[index]];
    const b = positions[ring[(index + 1) % ring.length]];
    normal = [
      normal[0] + (a[1] - b[1]) * (a[2] + b[2]),
      normal[1] + (a[2] - b[2]) * (a[0] + b[0]),
      normal[2] + (a[0] - b[0]) * (a[1] + b[1]),
    ];
  }
  if (norm(normal) <= EPS) throw new AreaWeldError("degenerate_face", `${label} has zero area`);
  const drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
  const polygon = ring.map((vertex) => {
    const row = positions[vertex];
    return drop === 0 ? [row[1], row[2]] : drop === 1 ? [row[0], row[2]] : [row[0], row[1]];
  });
  let area = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index];
    const b = polygon[(index + 1) % polygon.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(area) <= EPS) throw new AreaWeldError("degenerate_face", `${label} has zero projected area`);
  return { polygon, area };
}

function orientation(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a, b, point) {
  return Math.min(a[0], b[0]) - EPS <= point[0] && point[0] <= Math.max(a[0], b[0]) + EPS
    && Math.min(a[1], b[1]) - EPS <= point[1] && point[1] <= Math.max(a[1], b[1]) + EPS;
}

function segmentsIntersect(a, b, c, d) {
  const abC = orientation(a, b, c);
  const abD = orientation(a, b, d);
  const cdA = orientation(c, d, a);
  const cdB = orientation(c, d, b);
  if (((abC > EPS && abD < -EPS) || (abC < -EPS && abD > EPS))
      && ((cdA > EPS && cdB < -EPS) || (cdA < -EPS && cdB > EPS))) return true;
  return (Math.abs(abC) <= EPS && onSegment(a, b, c))
    || (Math.abs(abD) <= EPS && onSegment(a, b, d))
    || (Math.abs(cdA) <= EPS && onSegment(c, d, a))
    || (Math.abs(cdB) <= EPS && onSegment(c, d, b));
}

function validatePolygon(ring, positions, label) {
  const { polygon, area } = projectedPolygon(ring, positions, label);
  for (let index = 0; index < polygon.length; index += 1) {
    const next = (index + 1) % polygon.length;
    const following = (index + 2) % polygon.length;
    if (Math.abs(orientation(polygon[index], polygon[next], polygon[following])) <= EPS) {
      throw new AreaWeldError("degenerate_face", `${label} has a collinear corner`);
    }
    for (let other = index + 1; other < polygon.length; other += 1) {
      const otherNext = (other + 1) % polygon.length;
      if (index === other || next === other || index === otherNext) continue;
      if (segmentsIntersect(polygon[index], polygon[next], polygon[other], polygon[otherNext])) {
        throw new AreaWeldError("self_crossing_face", `${label} is self-crossing`);
      }
    }
  }
  return { polygon, area };
}

function bestFan(ring, positions2d) {
  if (ring.length <= 3) return ring.slice();
  const point2 = (index) => positions2d[index];
  const signedArea = ring.reduce((sum, vertex, index) => {
    const a = point2(vertex); const b = point2(ring[(index + 1) % ring.length]);
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0);
  const sign = Math.sign(signedArea);
  let winner = null;
  let winnerLength = Infinity;
  for (let start = 0; start < ring.length; start += 1) {
    let valid = true;
    for (let offset = 1; offset <= ring.length - 2; offset += 1) {
      const a = point2(ring[start]); const b = point2(ring[(start + offset) % ring.length]); const c = point2(ring[(start + offset + 1) % ring.length]);
      const localSign = Math.sign(orientation(a, b, c));
      if (localSign === 0 || (sign !== 0 && localSign !== sign)) { valid = false; break; }
    }
    if (!valid) continue;
    let sum = 0;
    for (let offset = 2; offset <= ring.length - 2; offset += 1) {
      const a = point2(ring[start]); const b = point2(ring[(start + offset) % ring.length]);
      sum += Math.hypot(a[0] - b[0], a[1] - b[1]);
    }
    if (sum < winnerLength - 1.0e-12) {
      winnerLength = sum;
      winner = Array.from({ length: ring.length }, (_, index) => ring[(start + index) % ring.length]);
    }
  }
  if (!winner) throw new AreaWeldError("unsupported_triangulation", "face needs unsupported non-fan triangulation");
  return winner;
}

function triangulationSignature(ring, development, label) {
  validatePolygon(ring, development, label);
  const fan = bestFan(ring, development);
  const triangles = [];
  for (let index = 1; index < fan.length - 1; index += 1) {
    const triangle = [fan[0], fan[index], fan[index + 1]];
    const a = development[triangle[0]]; const b = development[triangle[1]]; const c = development[triangle[2]];
    if (Math.abs(orientation(a, b, c)) <= EPS) throw new AreaWeldError("unsupported_triangulation", `${label} has a degenerate triangle`);
    triangles.push(triangle.sort((left, right) => left - right).join(","));
  }
  if (triangles.length !== ring.length - 2) throw new AreaWeldError("unsupported_triangulation", `${label} is not completely triangulated`);
  return triangles.sort();
}

function cyclicPairs(ringA, ringB, pairs) {
  const mapping = new Map(pairs);
  const mapped = ringA.map((vertex) => mapping.get(vertex));
  const start = ringB.indexOf(mapped[0]);
  if (start < 0) return false;
  const forward = ringB.map((_, index) => ringB[(start + index) % ringB.length]);
  const reverse = ringB.map((_, index) => ringB[(start - index + ringB.length) % ringB.length]);
  return mapped.every((vertex, index) => vertex === forward[index]) || mapped.every((vertex, index) => vertex === reverse[index]);
}

function recordFromFaces(source, fields) {
  const faceA = identifier(fields.faceA, "bond.faceA");
  const faceB = identifier(fields.faceB, "bond.faceB");
  const id = identifier(fields.id || `area.${faceA}.${faceB}`, "bond.id");
  const tolerance = fields.coincidenceTolerance === undefined ? 1.0e-9 : finiteNumber(fields.coincidenceTolerance, "bond.coincidenceTolerance");
  if (tolerance < 0) throw new AreaWeldError("invalid_tolerance", "coincidence tolerance must be non-negative");
  const indexA = faceIndex(source, faceA); const indexB = faceIndex(source, faceB);
  if (indexA === indexB) throw new AreaWeldError("same_face", "an area weld requires two distinct material faces");
  const ringA = source.faces[indexA]; const ringB = source.faces[indexB];
  if (ringA.some((vertex) => ringB.includes(vertex))) throw new AreaWeldError("shared_material_vertices", "welded faces must be separate material sheets");
  if (ringA.length !== ringB.length) throw new AreaWeldError("face_vertex_count_mismatch", "welded faces must have equal complete ring lengths");
  validatePolygon(ringA, source.development, `face ${faceA}`);
  validatePolygon(ringB, source.development, `face ${faceB}`);
  const pairs = [];
  const usedB = new Set();
  for (const a of ringA) {
    const matches = ringB.filter((b) => distance(source.originalPositions[a], source.originalPositions[b]) <= tolerance);
    if (matches.length !== 1 || usedB.has(matches[0])) {
      throw new AreaWeldError("noncoincident_or_ambiguous", "each selected face corner needs one unique coincident material counterpart");
    }
    usedB.add(matches[0]);
    pairs.push([a, matches[0]]);
  }
  if (usedB.size !== ringB.length || !cyclicPairs(ringA, ringB, pairs)) {
    throw new AreaWeldError("noncyclic_bijection", "face correspondence must be a complete cyclic bijection");
  }
  const map = new Map(pairs);
  const mappedTriangles = triangulationSignature(ringA, source.development, `face ${faceA}`)
    .map((signature) => signature.split(",").map(Number).map((vertex) => map.get(vertex)).sort((left, right) => left - right).join(",")).sort();
  const trianglesB = triangulationSignature(ringB, source.development, `face ${faceB}`);
  if (JSON.stringify(mappedTriangles) !== JSON.stringify(trianglesB)) {
    throw new AreaWeldError("incompatible_triangulation", "the complete material polygons do not have matching triangulations");
  }
  const vertexPairs = pairs.map(([a, b]) => [source.vertexIds[a], source.vertexIds[b]]);
  return {
    type: AREA_TYPE,
    id,
    face_a: faceA,
    face_b: faceB,
    vertex_pairs: vertexPairs,
    law: AREA_LAW,
    coincidence_tolerance: tolerance,
    max_gap: Math.max(...pairs.map(([a, b]) => distance(source.originalPositions[a], source.originalPositions[b])), 0),
  };
}

function normalRecord(source, raw, field = "area-weld record") {
  const record = object(raw, field);
  if (record.type !== AREA_TYPE || (record.law !== undefined && record.law !== AREA_LAW)) {
    throw new AreaWeldError("invalid_area_weld", `${field} must be an exact area-weld record`);
  }
  const derived = recordFromFaces(source, {
    id: record.id,
    faceA: record.face_a ?? record.faceA,
    faceB: record.face_b ?? record.faceB,
    coincidenceTolerance: record.coincidence_tolerance ?? record.coincidenceTolerance,
  });
  const supplied = Array.from(record.vertex_pairs || record.vertexPairs || [], (pair) => Array.from(pair || [], String));
  if (supplied.length && JSON.stringify(supplied) !== JSON.stringify(derived.vertex_pairs)) {
    throw new AreaWeldError("record_pair_mismatch", `${field} must retain the derived complete cyclic material correspondence`);
  }
  return derived;
}

function catalog(source) {
  const byId = new Map();
  for (const [index, raw] of source.recordCatalog.entries()) {
    const record = normalRecord(source, raw, `source.recordCatalog[${index}]`);
    if (byId.has(record.id)) throw new AreaWeldError("duplicate_bond_id", `duplicate source area bond ${record.id}`);
    byId.set(record.id, record);
  }
  return byId;
}

function activeRecords(source, document) {
  const byId = new Map();
  for (const [index, raw] of Array.from(document.weld_records || []).entries()) {
    if (raw?.type !== AREA_TYPE) continue;
    const record = normalRecord(source, raw, `document.weld_records[${index}]`);
    if (byId.has(record.id)) throw new AreaWeldError("duplicate_bond_id", `duplicate active area bond ${record.id}`);
    byId.set(record.id, record);
  }
  return byId;
}

function numericPairsForRecords(source, records) {
  const indexById = new Map(source.vertexIds.map((id, index) => [id, index]));
  const pairs = [];
  for (const record of records) {
    for (const pair of record.vertex_pairs) {
      const a = indexById.get(pair[0]); const b = indexById.get(pair[1]);
      if (a === undefined || b === undefined) throw new AreaWeldError("invalid_material_source", "area record references an unknown material vertex");
      pairs.push([a, b]);
    }
  }
  return pairs;
}

function allSemanticPairKeys(source) {
  return new Set(numericPairsForRecords(source, catalog(source).values()).map(([a, b]) => pairKey(a, b)));
}

function materialFold(source, active) {
  const activePairs = numericPairsForRecords(source, active.values());
  const managedKeys = allSemanticPairKeys(source);
  const unmanaged = source.legacyPairs.filter(([a, b]) => !managedKeys.has(pairKey(a, b)));
  const pairMap = new Map();
  for (const pair of [...unmanaged, ...activePairs]) pairMap.set(pairKey(pair[0], pair[1]), pair);
  return {
    vertices_coords: clone(source.originalPositions),
    x_origami_design_vertices_dev: source.development.map((row) => row.slice(0, 2)),
    edges_vertices: source.edges.map((edge) => edge.originalVertices.slice()),
    edges_assignment: source.edges.map((edge) => edge.assignment),
    edges_foldAngle: source.edges.map((edge) => edge.targetFoldAngleDeg),
    faces_vertices: clone(source.faces),
    x_origami_design_vertex_ids: source.vertexIds.slice(),
    x_origami_design_edge_ids: source.edges.map((edge) => edge.id),
    x_origami_design_face_ids: source.faceIds.slice(),
    x_origami_design_weld_pairs: Array.from(pairMap.values(), clone)
      .sort(([a0, a1], [b0, b1]) => a0 - b0 || a1 - b1),
  };
}

function solverOptions(source, runtimeRestScale = 1) {
  const stiffness = source.stiffness || {};
  const designFoldAngleScale = Number(stiffness.fold_angle_scale ?? stiffness.foldAngleScale ?? 1);
  return {
    axialStiffness: Number(stiffness.axial ?? stiffness.axial_stiffness ?? 20),
    creaseStiffness: Number(stiffness.crease ?? stiffness.crease_stiffness ?? 0.7),
    facetStiffness: Number(stiffness.facet ?? stiffness.facet_stiffness ?? 0.7),
    foldAngleScale: designFoldAngleScale * runtimeRestScale,
  };
}

function rowsFromFlat(flat, count, field) {
  if (!flat || flat.length !== count * 3) throw new AreaWeldError("invalid_compiled_model", `${field} has an invalid flattened length`);
  return Array.from({ length: count }, (_, index) => [
    Number(flat[3 * index]), Number(flat[3 * index + 1]), Number(flat[3 * index + 2]),
  ]);
}

// solver.js deliberately returns a fast internal normalized (camelCase,
// Float64Array) representation.  Persisted playground documents are the
// snake_case JSON transport form; serializing explicitly here prevents a
// topology action from silently changing the import/export contract.
function serializePlaygroundModel(model, designModel, source) {
  const designScale = Number(source.stiffness?.fold_angle_scale ?? source.stiffness?.foldAngleScale ?? 1);
  if (model.hinges.length !== designModel.hinges.length) {
    throw new AreaWeldError("invalid_compiled_model", "runtime and design hinge topology disagree");
  }
  return {
    node_count: model.nodeCount,
    positions0: rowsFromFlat(model.positions0, model.nodeCount, "model.positions0"),
    original_positions: rowsFromFlat(model.originalPositions, source.vertexIds.length, "model.originalPositions"),
    original_to_canonical: model.originalToCanonical.slice(),
    bars: model.bars.map((bar) => ({
      i: bar.i, j: bar.j, length0: bar.length0, stiffness: bar.stiffness, source: bar.source,
    })),
    hinges: model.hinges.map((hinge, index) => ({
      edge: hinge.edge.slice(),
      face_a: hinge.faceA.slice(),
      face_b: hinge.faceB.slice(),
      rest_angle: hinge.restAngle,
      design_rest_angle: designModel.hinges[index].restAngle,
      stiffness: hinge.stiffness,
      kind: hinge.kind,
      assignment: hinge.assignment,
      source: hinge.source,
    })),
    triangles: model.triangles.map((triangle) => triangle.slice()),
    weld_pairs: model.weldPairs.map((pair) => pair.slice()),
    preweld_gaps: model.preweldGaps.slice(),
    metadata: {
      ...clone(model.metadata || {}),
      fold_angle_scale: designScale,
      runtime_rest: "target_fold_angle_x_rest_angle_scale",
    },
  };
}

function currentMaterialRows(payload, count) {
  const runtime = object(payload.runtime, "payload.runtime");
  return finiteRows(runtime.materialPositions, "payload.runtime.materialPositions", count);
}

function runtimeState(document, payload, count) {
  const runtime = object(payload.runtime, "payload.runtime");
  const rows = currentMaterialRows(payload, count);
  const state = clone(object(document.current_state || document.currentState || {}, "document.current_state"));
  state.positions = rows;
  if (!Object.prototype.hasOwnProperty.call(runtime, "foldProgress")) {
    throw new AreaWeldError("missing_runtime_field", "payload.runtime.foldProgress is required; checkpoint fold state is not authoritative");
  }
  state.fold_progress = finiteNumber(runtime.foldProgress, "payload.runtime.foldProgress");
  state.rest_angle_scale = Number.isFinite(Number(runtime.restAngleScale)) ? Number(runtime.restAngleScale) : state.fold_progress;
  for (const key of ["anchors", "defaultAnchors", "userAnchors", "anchorMode"]) {
    if (Object.prototype.hasOwnProperty.call(runtime, key)) state[key] = clone(runtime[key]);
  }
  // All of these are derived against old canonical topology.  They are
  // regenerated after the new mapping exists, never carried across by index.
  delete state.hinges;
  delete state.per_edge;
  delete state.energy;
  delete state.max_face_strain_deg;
  state.relaxed_3d = clone(rows);
  return state;
}

function canonicalRowsFromMaterial(materialRows, model) {
  const rows = Array(model.nodeCount).fill(null);
  for (let original = 0; original < model.originalToCanonical.length; original += 1) {
    const canonical = model.originalToCanonical[original];
    const row = materialRows[original];
    if (rows[canonical] && distance(rows[canonical], row) > EPS) {
      throw new AreaWeldError("current_position_gap", "material rows for one exact canonical node disagree; positions are never averaged");
    }
    if (!rows[canonical]) rows[canonical] = row.slice();
  }
  if (rows.some((row) => !row)) throw new AreaWeldError("invalid_compiled_model", "compiled canonical map has an unpopulated node");
  return rows;
}

function flattenRows(rows) {
  return new Float64Array(rows.flat());
}

function canonicalEdgeKey(edge) {
  const [left, right] = edge.slice().sort((a, b) => a - b);
  return `${left},${right}`;
}

function refreshedRuntimeSchedule(state, model, canonicalRows, source, edges) {
  const flat = flattenRows(canonicalRows);
  const creaseHinges = model.hinges.filter((hinge) => hinge.kind === "crease");
  const hingeRows = creaseHinges.map((hinge) => {
    const canonical_edge = canonicalEdgeKey(hinge.edge);
    return {
      canonical_edge,
      canonical_id: `canonical-edge:${canonical_edge}`,
      source: hinge.source,
      assignment: hinge.assignment,
      rest_angle_deg: hinge.restAngle * 180 / Math.PI,
      current_dihedral_deg: signedDihedral(flat, hinge.faceA, hinge.faceB, hinge.edge) * 180 / Math.PI,
    };
  });
  const hingeBySource = new Map(hingeRows.map((row) => [row.source, row]));
  state.hinges = hingeRows;
  state.per_edge = edges.map((edge, index) => {
    const canonical_edge = canonicalEdgeKey(edge.canonical);
    const hinge = hingeBySource.get(`fold_edge:${index}`);
    return {
      id: edge.id,
      canonical_id: `canonical-edge:${canonical_edge}`,
      assignment: edge.assignment,
      target_angle: edge.target_fold_angle_deg,
      current_dihedral: hinge ? hinge.current_dihedral_deg : null,
    };
  });
  state.runtime_rest = {
    source: "target_fold_angle_x_rest_angle_scale",
    fold_progress: state.fold_progress,
    model_hinge_rest_angle: "radians",
  };
  state.stiffness = { ...(clone(state.stiffness || {})), ...clone(source.stiffness || {}) };
  state.energy = energy(model, flat);
}

function currentGap(record, source, positions) {
  const byId = new Map(source.vertexIds.map((id, index) => [id, index]));
  return Math.max(...record.vertex_pairs.map(([a, b]) => distance(positions[byId.get(a)], positions[byId.get(b)])), 0);
}

function oldCanonicalToOriginals(document, count) {
  const result = new Map();
  const nodes = sourceNodeOrder(document);
  if (nodes.length !== count) throw new AreaWeldError("invalid_material_source", "current nodes disagree with source material count");
  for (const node of nodes) {
    const canonical = Number(node.canonical_index ?? node.canonicalIndex);
    if (!Number.isInteger(canonical) || canonical < 0) throw new AreaWeldError("invalid_material_source", "current node lacks canonical_index");
    if (!result.has(canonical)) result.set(canonical, []);
    result.get(canonical).push(node.original);
  }
  return result;
}

function expandAnchorRows(rows, oldToOriginals, nextMap, source) {
  if (!Array.isArray(rows)) return clone(rows);
  const sourceIndex = new Map(source.vertexIds.map((id, index) => [id, index]));
  const originalsFor = (canonical) => oldToOriginals.get(Number(canonical)) || [];
  const expanded = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { expanded.push(clone(raw)); continue; }
    const anchor = clone(raw);
    const originals = new Set();
    if (Object.prototype.hasOwnProperty.call(anchor, "node")) originalsFor(anchor.node).forEach((value) => originals.add(value));
    for (const canonical of anchor.nodes || []) originalsFor(canonical).forEach((value) => originals.add(value));
    for (const id of anchor.vertex_ids || anchor.vertexIds || []) {
      if (sourceIndex.has(String(id))) originals.add(sourceIndex.get(String(id)));
    }
    if (!originals.size) { expanded.push(anchor); continue; }
    const targets = Array.from(new Set(Array.from(originals, (original) => nextMap[original]))).sort((a, b) => a - b);
    for (const [index, node] of targets.entries()) {
      const copy = clone(anchor);
      if (typeof copy.id === "string" && index > 0) copy.id = `${copy.id}:material:${node}`;
      copy.node = node;
      copy.nodes = [node];
      expanded.push(copy);
    }
  }
  // Re-welding can merge the material incidences we deliberately split above.
  // Collapse only mechanically identical rows then, so an add→remove→add
  // cycle restores one pin rather than doubling the same constraint.
  const unique = new Map();
  for (const row of expanded) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      unique.set(`scalar:${unique.size}`, row);
      continue;
    }
    const normalized = clone(row);
    if (typeof normalized.id === "string") normalized.id = normalized.id.replace(/:material:\d+$/, "");
    const key = JSON.stringify(normalized);
    if (!unique.has(key)) unique.set(key, normalized);
  }
  return Array.from(unique.values());
}

function transformedDocument(documentInput, payload, source, active, record, removedRecord) {
  const document = clone(documentInput);
  const currentState = runtimeState(document, payload, source.vertexIds.length);
  for (const activeRecord of active.values()) {
    const gap = currentGap(activeRecord, source, currentState.positions);
    if (gap > activeRecord.coincidence_tolerance) {
      throw new AreaWeldError("current_position_gap", `active bond ${activeRecord.id} has current material gap ${gap}; positions are never averaged`);
    }
  }
  const fold = materialFold(source, active);
  const runtimeRestScale = Number.isFinite(Number(currentState.rest_angle_scale)) ? Number(currentState.rest_angle_scale) : 1;
  const model = modelFromFold(fold, solverOptions(source, runtimeRestScale));
  const designModel = modelFromFold(fold, solverOptions(source, 1));
  const modelIntegrity = integrity(model, model.positions0);
  if (!modelIntegrity.pass) throw new AreaWeldError("invalid_compiled_model", "area-weld lowering failed solver model integrity");
  const canonicalRows = canonicalRowsFromMaterial(currentState.positions, model);
  const oldToOriginals = oldCanonicalToOriginals(document, source.vertexIds.length);
  const nodes = source.nodeTemplates.map((template, original) => ({
    ...clone(template),
    id: source.vertexIds[original],
    original_index: original,
    canonical_index: model.originalToCanonical[original],
    dev: source.development[original].slice(0, 2),
    rest3d: rowsFromFlat(model.positions0, model.nodeCount, "model.positions0")[model.originalToCanonical[original]],
  }));
  const edges = source.edges.map((edge) => ({
    ...clone(edge.template),
    id: edge.id,
    vertices: edge.originalVertices.map((original) => source.vertexIds[original]),
    canonical: edge.originalVertices.map((original) => model.originalToCanonical[original]).sort((a, b) => a - b),
    assignment: edge.assignment,
    target_fold_angle_deg: edge.targetFoldAngleDeg,
  }));
  document[SOURCE_KEY] = clone(source);
  document.model = serializePlaygroundModel(model, designModel, source);
  document.nodes = nodes;
  document.edges = edges;
  document.faces_vertices = clone(source.faces);
  document.x_origami_design_face_ids = source.faceIds.slice();
  document.x_flat_development = clone(source.development);
  document.weld_records = [
    ...Array.from(document.weld_records || []).filter((item) => item?.type !== AREA_TYPE).map(clone),
    ...Array.from(active.values(), clone),
  ];
  document.topology = clone(document.topology || {});
  document.topology.original_nodes = source.vertexIds.length;
  document.topology.canonical_nodes = model.nodeCount;
  document.topology.weld_pair_count = model.weldPairs.length;
  document.topology.areaWeldsById = Object.fromEntries(Array.from(active, ([id, value]) => [id, clone(value)]));
  document.anchors = expandAnchorRows(document.anchors || [], oldToOriginals, model.originalToCanonical, source);
  document.current_state = currentState;
  refreshedRuntimeSchedule(document.current_state, model, canonicalRows, source, edges);
  delete document.x_folded_embedding;
  document.hinge_roles = model.hinges.map((hinge) => hinge.kind === "facet_bend" ? "facet" : "crease");
  for (const key of ["anchors", "defaultAnchors", "userAnchors"]) {
    if (Array.isArray(document.current_state[key])) {
      document.current_state[key] = expandAnchorRows(document.current_state[key], oldToOriginals, model.originalToCanonical, source);
    }
  }
  delete document.currentState;
  if (Number.isFinite(Number(document.current_state.fold_progress))) document.fold_progress = Number(document.current_state.fold_progress);
  if (Number.isFinite(Number(document.current_state.rest_angle_scale))) document.rest_angle_scale = Number(document.current_state.rest_angle_scale);
  return {
    document,
    record: record ? clone(record) : null,
    removedRecord: removedRecord ? clone(removedRecord) : null,
    bonds: listAreaWelds(document),
    mapping: {
      originalToCanonical: model.originalToCanonical.slice(),
      originalNodeCount: source.vertexIds.length,
      canonicalNodeCount: model.nodeCount,
    },
    diagnostics: {
      modelIntegrity,
      materialPositionRows: currentState.positions.length,
      activeAreaWeldCount: active.size,
    },
  };
}

function faceComponents(source) {
  const adjacency = Array.from({ length: source.faces.length }, () => new Set());
  const owners = new Map();
  source.faces.forEach((face, faceIndex) => face.forEach((vertex) => {
    const earlier = owners.get(vertex) || [];
    earlier.forEach((other) => { adjacency[faceIndex].add(other); adjacency[other].add(faceIndex); });
    earlier.push(faceIndex); owners.set(vertex, earlier);
  }));
  const components = Array(source.faces.length).fill(-1);
  let next = 0;
  for (let start = 0; start < components.length; start += 1) {
    if (components[start] >= 0) continue;
    const stack = [start]; components[start] = next;
    while (stack.length) {
      const current = stack.pop();
      for (const neighbor of adjacency[current]) if (components[neighbor] < 0) { components[neighbor] = next; stack.push(neighbor); }
    }
    next += 1;
  }
  return components;
}

export function listAreaWeldFaces(documentInput) {
  const source = sourceFromDocument(documentInput);
  const components = faceComponents(source);
  return source.faces.map((ring, index) => {
    const centroidDev = ring.reduce((sum, vertex) => [sum[0] + source.development[vertex][0], sum[1] + source.development[vertex][1]], [0, 0])
      .map((value) => value / ring.length);
    const sheetIndex = components[index];
    return {
      faceId: source.faceIds[index],
      side: sheetIndex === 0 ? "upper" : sheetIndex === 1 ? "lower" : `material-${sheetIndex}`,
      sheetIndex,
      originalPolygonId: source.faceIds[index],
      sourceNodeIds: ring.map((vertex) => source.vertexIds[vertex]),
      centroidDev,
    };
  });
}

export function listAreaWelds(documentInput) {
  const source = sourceFromDocument(documentInput);
  return Array.from(activeRecords(source, documentInput).values(), (record) => ({
    bondId: record.id,
    faceA: record.face_a,
    faceB: record.face_b,
    vertexPairs: clone(record.vertex_pairs),
    coincidenceTolerance: record.coincidence_tolerance,
    label: record.id,
  }));
}

export function previewAreaWeld(documentInput, proposal = {}) {
  try {
    const source = sourceFromDocument(documentInput);
    const record = recordFromFaces(source, {
      id: proposal.bondId ?? proposal.id,
      faceA: proposal.faceA,
      faceB: proposal.faceB,
      coincidenceTolerance: proposal.coincidenceTolerance,
    });
    const active = activeRecords(source, documentInput);
    if (active.has(record.id)) throw new AreaWeldError("bond_already_active", `area bond ${record.id} already exists`);
    if (Array.from(active.values()).some((item) => item.face_a === record.face_a && item.face_b === record.face_b)) {
      throw new AreaWeldError("bond_already_active", "this material face pair is already welded");
    }
    return {
      canApply: true,
      reason: null,
      record: {
        bondId: record.id,
        faceA: record.face_a,
        faceB: record.face_b,
        vertexPairs: clone(record.vertex_pairs),
        coincidenceTolerance: record.coincidence_tolerance,
      },
      maxGap: record.max_gap,
      faces: [record.face_a, record.face_b],
    };
  } catch (error) {
    if (!(error instanceof AreaWeldError)) throw error;
    return { canApply: false, reason: error.code, detail: error.message, record: null };
  }
}

export function applyAreaWeld(documentInput, payloadInput) {
  const document = object(documentInput, "document");
  const payload = object(payloadInput, "payload");
  for (const key of Object.keys(payload)) {
    if (!new Set(["action", "bond", "bondId", "runtime", "sourceIdentity"]).has(key)) {
      throw new AreaWeldError("unknown_area_weld_field", `unknown area-weld payload field ${key}`);
    }
  }
  if (payload.action !== "add" && payload.action !== "remove") throw new AreaWeldError("invalid_area_weld_action", "action must be add or remove");
  const source = sourceFromDocument(document);
  const active = activeRecords(source, document);
  const catalogById = catalog(source);
  let record = null;
  let removedRecord = null;
  if (payload.action === "add") {
    if (payload.bondId && !payload.bond) {
      const id = identifier(payload.bondId, "payload.bondId");
      record = catalogById.get(id);
      if (!record) throw new AreaWeldError("unknown_bond", `no known removed area bond ${id}`);
    } else {
      const bond = object(payload.bond, "payload.bond");
      record = recordFromFaces(source, {
        id: bond.id ?? bond.bondId,
        faceA: bond.faceA,
        faceB: bond.faceB,
        coincidenceTolerance: bond.coincidenceTolerance,
      });
      catalogById.set(record.id, record);
    }
    if (active.has(record.id)) throw new AreaWeldError("bond_already_active", `area bond ${record.id} already exists`);
    if (Array.from(active.values()).some((item) => item.face_a === record.face_a && item.face_b === record.face_b)) {
      throw new AreaWeldError("bond_already_active", "this material face pair is already welded");
    }
    const positions = currentMaterialRows(payload, source.vertexIds.length);
    const gap = currentGap(record, source, positions);
    if (gap > record.coincidence_tolerance) {
      throw new AreaWeldError("current_position_gap", `current material gap ${gap} exceeds coincidence tolerance; positions are never averaged`);
    }
    active.set(record.id, record);
  } else {
    const id = identifier(payload.bondId, "payload.bondId");
    removedRecord = active.get(id);
    if (!removedRecord) throw new AreaWeldError("unknown_active_bond", `area bond ${id} is not active`);
    active.delete(id);
  }
  source.recordCatalog = Array.from(catalogById.values(), clone);
  return transformedDocument(document, payload, source, active, record, removedRecord);
}
