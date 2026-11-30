import { canonicalEdgeId, canonicalFaceId, canonicalNodeId } from "./playground_selection.js";

export const WELDED_CP_READ_ONLY_REASON = "welded_cp_read_only";

function finiteIndex(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

function originalIndex(node, fallback) {
  return finiteIndex(node?.original_index ?? node?.originalIndex ?? fallback);
}

function flattenEdgeIds(value, target) {
  if (Array.isArray(value)) {
    for (const item of value) flattenEdgeIds(item, target);
    return;
  }
  if (typeof value === "string" && value) target.add(value);
}

function seamSourceEdgeIds(records) {
  const ids = new Set();
  for (const record of records || []) {
    flattenEdgeIds(record?.seam_edges, ids);
    flattenEdgeIds(record?.edge_pairs, ids);
    flattenEdgeIds(record?.weld_edges, ids);
    flattenEdgeIds(record?.edge_a, ids);
    flattenEdgeIds(record?.edge_b, ids);
  }
  return ids;
}

function canonicalByOriginalIndex(weldedPayload, livePattern) {
  const result = new Map();
  const mapping = weldedPayload?.model?.original_to_canonical
    || weldedPayload?.original_to_canonical
    || [];
  mapping.forEach((canonical, original) => {
    const value = finiteIndex(canonical);
    if (value != null) result.set(original, value);
  });
  for (const [index, node] of (livePattern?.nodes || []).entries()) {
    const original = originalIndex(node, index);
    const canonical = finiteIndex(node?.canonical_index ?? node?.canonicalIndex);
    if (original != null && canonical != null) result.set(original, canonical);
  }
  return result;
}

function applyVertexPairAliases(canonicalByOriginal, preNodeByRawId, liveNodeByRawId, records) {
  for (const record of records || []) {
    for (const pair of record?.vertex_pairs || []) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const nodes = pair.map((id) => preNodeByRawId.get(String(id))).filter(Boolean);
      const liveCanonical = pair
        .map((id) => liveNodeByRawId.get(String(id)))
        .map((node) => finiteIndex(node?.canonical_index ?? node?.canonicalIndex))
        .find((value) => value != null);
      const mappedCanonical = nodes
        .map((node, index) => canonicalByOriginal.get(originalIndex(node, index)))
        .find((value) => value != null);
      const canonical = liveCanonical ?? mappedCanonical;
      if (canonical == null) continue;
      for (const [index, node] of nodes.entries()) {
        const original = originalIndex(node, index);
        if (original != null) canonicalByOriginal.set(original, canonical);
      }
    }
    for (const pair of record?.weld_pairs || []) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const canonical = pair
        .map((original) => canonicalByOriginal.get(finiteIndex(original)))
        .find((value) => value != null);
      if (canonical == null) continue;
      for (const original of pair) {
        const index = finiteIndex(original);
        if (index != null) canonicalByOriginal.set(index, canonical);
      }
    }
  }
}

export function projectWeldedCpReadModel({ preWeldPattern, weldedPayload, livePattern }) {
  if (!preWeldPattern?.nodes?.length || !preWeldPattern?.edges?.length) {
    return { pattern: null, seamEdgeIds: [] };
  }
  const payloadRecords = Array.isArray(weldedPayload?.weld_records) ? weldedPayload.weld_records : [];
  const recordSource = payloadRecords.length ? payloadRecords : (livePattern?.weldRecords || []);
  const records = recordSource.map((record) => ({ ...record }));
  const preNodeByRawId = new Map((preWeldPattern.nodes || []).map((node) => [String(node.id), node]));
  const liveNodeByRawId = new Map((livePattern?.nodes || []).map((node) => [String(node.id), node]));
  const canonicalByOriginal = canonicalByOriginalIndex(weldedPayload, livePattern);
  applyVertexPairAliases(canonicalByOriginal, preNodeByRawId, liveNodeByRawId, records);

  const nodes = preWeldPattern.nodes.map((node, index) => {
    const original = originalIndex(node, index);
    const canonical = canonicalByOriginal.get(original)
      ?? finiteIndex(node?.canonical_index ?? node?.canonicalIndex)
      ?? index;
    return {
      ...node,
      original_index: original ?? index,
      canonical_index: canonical,
      selectionId: canonicalNodeId(canonical),
      dev: Array.isArray(node.dev) ? node.dev.slice() : node.dev,
      rest3d: Array.isArray(node.rest3d) ? node.rest3d.slice() : node.rest3d,
    };
  });
  const projectedNodeByRawId = new Map(nodes.map((node) => [String(node.id), node]));
  const projectedNodeByOriginal = new Map(nodes.map((node, index) => [originalIndex(node, index), node]));
  const edges = preWeldPattern.edges.map((edge, index) => {
    const vertices = (edge.vertices || []).map(String);
    const canonical = vertices
      .map((id) => projectedNodeByRawId.get(id)?.canonical_index)
      .filter((value) => value != null);
    const selectionId = canonical.length >= 2
      ? canonicalEdgeId(canonical)
      : String(edge.selectionId || edge.id || `e_${index}`);
    return {
      ...edge,
      id: String(edge.id || `e_${index}`),
      vertices,
      canonical,
      selectionId,
    };
  });
  const edgeByRawId = new Map(edges.map((edge) => [edge.id, edge]));
  const seamEdgeIds = Array.from(seamSourceEdgeIds(records))
    .map((id) => edgeByRawId.get(id)?.selectionId)
    .filter(Boolean)
    .filter((id, index, all) => all.indexOf(id) === index);
  const faces = (preWeldPattern.faces || []).map((face, index) => {
    const faceIndex = finiteIndex(face?.index) ?? index;
    // attachPatternFaces stores canonical-node:* aliases in face.vertices. Those
    // aliases change meaning after welding, so rebuild the polygon through the
    // immutable pre-weld triangle indices and raw source node ids.
    const sourceNodes = (face?.canonical || [])
      .map((original) => projectedNodeByOriginal.get(finiteIndex(original)))
      .filter(Boolean);
    const fallbackNodes = (face?.vertices || [])
      .map((id) => projectedNodeByRawId.get(String(id)))
      .filter(Boolean);
    const faceNodes = sourceNodes.length >= 3 ? sourceNodes : fallbackNodes;
    return {
      ...face,
      id: canonicalFaceId(faceIndex),
      selectionId: canonicalFaceId(faceIndex),
      index: faceIndex,
      vertices: faceNodes.map((node) => String(node.id)),
      canonical: faceNodes.map((node) => node.canonical_index),
    };
  });

  return {
    pattern: {
      ...preWeldPattern,
      nodes,
      edges,
      faces,
      weldRecords: records,
    },
    seamEdgeIds,
  };
}
