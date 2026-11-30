import { canonicalFaceId, canonicalNodeId } from "./playground_selection.js";

export const CP_CANVAS_SELECTOR = "#creasePattern";

function finitePair(value) {
  if (!Array.isArray(value) || value.length < 2) return null;
  const pair = [Number(value[0]), Number(value[1])];
  return pair.every(Number.isFinite) ? pair : null;
}

function nodeSelectionId(node, index) {
  const canonical = Number(node?.canonical_index ?? node?.canonicalIndex ?? index);
  return node?.selectionId || (Number.isInteger(canonical) ? canonicalNodeId(canonical) : String(node?.id ?? `v_${index}`));
}

// Pure read projection shared by browser and headless CP surfaces. It deliberately
// keeps one row per flat/pre-weld source vertex: welded seam copies may therefore
// share one canonical selectionId, which is the correct live-entity aliasing.
export function cpSelectableGeometry(pattern) {
  if (!pattern) return { vertices: [], faces: [] };
  const vertices = (pattern.nodes || []).map((node, index) => {
    const dev = finitePair(node?.dev);
    const selectionId = nodeSelectionId(node, index);
    return {
      id: selectionId,
      selectionId,
      sourceId: String(node?.id ?? `v_${index}`),
      dev: dev ? dev.slice() : null,
      x: dev?.[0] ?? null,
      y: dev?.[1] ?? null,
    };
  });
  const nodeById = new Map();
  const nodeByCanonical = new Map();
  (pattern.nodes || []).forEach((node, index) => {
    const row = vertices[index];
    nodeById.set(String(node?.id ?? `v_${index}`), row);
    nodeById.set(row.selectionId, row);
    const canonical = Number(node?.canonical_index ?? node?.canonicalIndex ?? index);
    if (Number.isInteger(canonical) && !nodeByCanonical.has(canonical)) nodeByCanonical.set(canonical, row);
  });
  const faces = (pattern.faces || []).map((face, index) => {
    const faceIndex = Number.isInteger(Number(face?.index)) ? Number(face.index) : index;
    const selectionId = canonicalFaceId(faceIndex);
    let faceVertices = (face?.vertices || []).map((id) => nodeById.get(String(id))).filter(Boolean);
    if (faceVertices.length < 3) {
      faceVertices = (face?.canonical || []).map((node) => nodeByCanonical.get(Number(node))).filter(Boolean);
    }
    return {
      id: selectionId,
      selectionId,
      index: faceIndex,
      vertexIds: faceVertices.map((row) => row.selectionId),
      dev: faceVertices.map((row) => row.dev?.slice() ?? null),
    };
  });
  return { vertices, faces };
}
