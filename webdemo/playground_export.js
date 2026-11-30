import { runtimeRestAngleForHinge } from "./runtime_rest.mjs";

function cloneJson(value) {
  return value == null ? null : JSON.parse(JSON.stringify(value));
}

function finiteNumber(value, fallback = null) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function normalizeAnchorAxes(axes) {
  const clean = Array.isArray(axes) ? axes : [1, 1, 1];
  const normalized = [0, 1, 2].map((axis) => (Number(clean[axis]) ? 1 : 0));
  return normalized.some(Boolean) ? normalized : [1, 1, 1];
}

function modelNodeCount(documentPayload) {
  const explicit = Number(documentPayload?.model?.node_count ?? documentPayload?.model?.nodeCount);
  if (Number.isInteger(explicit) && explicit >= 0) return explicit;
  if (Array.isArray(documentPayload?.model?.positions0)) return documentPayload.model.positions0.length;
  if (Array.isArray(documentPayload?.nodes)) return documentPayload.nodes.length;
  return 0;
}

function normalizeAnchorRows(anchors = [], nodeCount = 0) {
  const byNode = new Map();
  for (const anchor of anchors || []) {
    const node = Math.trunc(Number(anchor?.node ?? (Array.isArray(anchor?.nodes) ? anchor.nodes[0] : null)));
    if (!Number.isInteger(node) || node < 0 || (nodeCount > 0 && node >= nodeCount)) continue;
    const axes = normalizeAnchorAxes(anchor?.axes);
    byNode.set(node, {
      id: String(anchor?.id ?? `anchor_${node}`),
      label: String(anchor?.label ?? `pin node ${node}`),
      node,
      nodes: [node],
      axes,
    });
  }
  return Array.from(byNode.values()).sort((a, b) => a.node - b.node);
}

function exportAnchors(documentPayload, state = {}) {
  const nodeCount = modelNodeCount(documentPayload);
  if (Array.isArray(state.anchors)) return normalizeAnchorRows(state.anchors, nodeCount);
  if (state.userAnchors !== null && Array.isArray(state.userAnchors)) return normalizeAnchorRows(state.userAnchors, nodeCount);
  if (Array.isArray(state.defaultAnchors)) return normalizeAnchorRows(state.defaultAnchors, nodeCount);
  return normalizeAnchorRows(documentPayload?.anchors || [], nodeCount);
}

function canonicalEdgeKey(edge) {
  if (!Array.isArray(edge) || edge.length < 2) return null;
  const a = Number(edge[0]);
  const b = Number(edge[1]);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
  return a < b ? `${a},${b}` : `${b},${a}`;
}

// ⑫ 共同注視: the one canonical address string the UI hover, getState().ui and the
// export all agree on. "83,139" -> "canonical-edge:83,139".
function canonicalEdgeIdFromKey(key) {
  return key == null ? null : `canonical-edge:${key}`;
}

function positionForNode(node, fallbackIndex, flatPositions) {
  const canonical = Number(node?.canonical_index ?? node?.canonicalIndex ?? fallbackIndex);
  if (!Number.isInteger(canonical) || canonical < 0) return [null, null, null];
  const offset = 3 * canonical;
  return [0, 1, 2].map((axis) => finiteNumber(flatPositions?.[offset + axis], null));
}

function currentFoldProgress(state = {}) {
  return finiteNumber(
    state.params?.foldProgress
      ?? state.params?.fold_progress
      ?? state.params?.restAngleScale
      ?? state.params?.rest_angle_scale
      ?? state.params?.foldPercent
      ?? state.params?.fold_percent
      ?? state.params?.restDepth
      ?? state.params?.rest_depth,
    0,
  );
}

const DEFAULT_STIFFNESS = Object.freeze({
  axialStiffness: 30.0,
  creaseStiffness: 0.9,
  facetStiffness: 0.9,
  foldAngleScale: 1.0,
});

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function stiffnessParamsFromBlock(stiffness = {}, fallback = DEFAULT_STIFFNESS) {
  const source = stiffness && typeof stiffness === "object" ? stiffness : {};
  return {
    axialStiffness: positiveNumber(
      source.axialStiffness ?? source.axial ?? source.axial_stiffness,
      fallback.axialStiffness,
    ),
    creaseStiffness: positiveNumber(
      source.creaseStiffness ?? source.crease ?? source.crease_stiffness,
      fallback.creaseStiffness,
    ),
    facetStiffness: positiveNumber(
      source.facetStiffness ?? source.facet ?? source.facet_stiffness,
      fallback.facetStiffness,
    ),
    foldAngleScale: positiveNumber(
      source.foldAngleScale ?? source.fold_angle_scale,
      fallback.foldAngleScale,
    ),
  };
}

function currentStiffnessParams(documentPayload = {}, state = {}) {
  const base = stiffnessParamsFromBlock(documentPayload?.stiffness);
  return {
    axialStiffness: positiveNumber(state.params?.axialStiffness ?? state.params?.axial_stiffness, base.axialStiffness),
    creaseStiffness: positiveNumber(state.params?.creaseStiffness ?? state.params?.crease_stiffness, base.creaseStiffness),
    facetStiffness: positiveNumber(state.params?.facetStiffness ?? state.params?.facet_stiffness, base.facetStiffness),
    foldAngleScale: positiveNumber(state.params?.foldAngleScale ?? state.params?.fold_angle_scale, base.foldAngleScale),
  };
}

function stiffnessScale(current, base, key) {
  const denominator = positiveNumber(base?.[key], DEFAULT_STIFFNESS[key]);
  const numerator = positiveNumber(current?.[key], denominator);
  return numerator / denominator;
}

function applyCurrentStiffness(output, documentPayload = {}, state = {}) {
  const base = stiffnessParamsFromBlock(documentPayload?.stiffness);
  const current = currentStiffnessParams(documentPayload, state);
  const axialScale = stiffnessScale(current, base, "axialStiffness");
  const creaseScale = stiffnessScale(current, base, "creaseStiffness");
  const facetScale = stiffnessScale(current, base, "facetStiffness");

  output.stiffness = {
    ...(output.stiffness || {}),
    axial: current.axialStiffness,
    crease: current.creaseStiffness,
    facet: current.facetStiffness,
    fold_angle_scale: current.foldAngleScale,
  };
  if (output.model && typeof output.model === "object") {
    if (Array.isArray(output.model.bars)) {
      output.model.bars = output.model.bars.map((bar) => ({
        ...bar,
        stiffness: finiteNumber(bar?.stiffness, 0) * axialScale,
      }));
    }
    if (Array.isArray(output.model.hinges)) {
      output.model.hinges = output.model.hinges.map((hinge) => ({
        ...hinge,
        stiffness: finiteNumber(hinge?.stiffness, 0) * (hinge?.kind === "facet_bend" ? facetScale : creaseScale),
      }));
    }
    output.model.metadata = {
      ...(output.model.metadata || {}),
      axial_stiffness: current.axialStiffness,
      crease_stiffness: current.creaseStiffness,
      facet_stiffness: current.facetStiffness,
    };
  }
  return current;
}

function edgeStateRows(edges = [], hinges = []) {
  const hingeByEdge = new Map();
  for (const hinge of hinges || []) {
    if (hinge?.kind === "facet_bend") continue;
    const key = canonicalEdgeKey(hinge?.edge);
    if (key && !hingeByEdge.has(key)) hingeByEdge.set(key, hinge);
  }
  return edges.map((edge, index) => {
    const key = canonicalEdgeKey(edge?.canonical);
    const hinge = key ? hingeByEdge.get(key) : null;
    return {
      id: String(edge?.id ?? `e_${String(index).padStart(3, "0")}`),
      // ⑫ 共同注視: the canonical address so an AI can quote the same string the
      // human sees on hover. null only when the edge lacks a canonical node pair.
      canonical_id: canonicalEdgeIdFromKey(key),
      assignment: String(edge?.assignment ?? hinge?.assignment ?? "U"),
      target_angle: finiteNumber(edge?.target_fold_angle_deg ?? edge?.targetFoldAngleDeg, 0),
      current_dihedral: finiteNumber(hinge?.thetaDeg, null),
    };
  });
}

// ⑫ 共同注視: emit the live simulation hinges with their canonical address alongside
// the existing `source: fold_edge:N` provenance, so the hinge the AI references and the
// edge the human hovers resolve to the same "canonical-edge:a,b".
function hingeStateRows(hinges = []) {
  const rows = [];
  for (const hinge of hinges || []) {
    if (!hinge || hinge.kind === "facet_bend") continue;
    const key = canonicalEdgeKey(hinge.edge);
    if (!key) continue;
    const restAngleDeg = finiteNumber(hinge.restDeg, null);
    rows.push({
      canonical_edge: key,
      canonical_id: canonicalEdgeIdFromKey(key),
      source: hinge.source ?? null,
      assignment: String(hinge.assignment ?? "U"),
      rest_angle_deg: restAngleDeg,
      current_dihedral_deg: finiteNumber(hinge.thetaDeg, null),
    });
  }
  return rows;
}

function relaxedCoordinates(nodes = [], flatPositions = []) {
  return nodes.map((node, index) => positionForNode(node, index, flatPositions));
}

function bakeRuntimeRestIntoPayload(output, foldProgress) {
  const model = output?.model;
  if (!model || !Array.isArray(model.hinges)) return;
  model.hinges = model.hinges.map((hinge, index) => {
    const designRestAngle = Number(hinge.design_rest_angle ?? hinge.designRestAngle ?? hinge.rest_angle ?? hinge.restAngle ?? 0);
    const designHinge = { ...hinge, rest_angle: designRestAngle };
    return {
      ...hinge,
      // Keep the full-progress design rest beside the materialized runtime rest.
      // Without this additive field, export -> load treats an already-scaled rest
      // as the design value and applies foldProgress a second time.
      design_rest_angle: designRestAngle,
      rest_angle: runtimeRestAngleForHinge(designHinge, index, { progress: foldProgress }),
    };
  });
  model.metadata = {
    ...(model.metadata || {}),
    fold_progress: foldProgress,
    runtime_rest: "target_fold_angle_x_foldProgress",
  };
}

export function serializePlaygroundExport(documentPayload, state = {}, options = {}) {
  if (!documentPayload || documentPayload.schema !== "origami_design_playground_v1") {
    throw new Error("Export expects an origami_design_playground_v1 document");
  }
  const output = cloneJson(documentPayload);
  const exportedAt = options.exportedAt || new Date().toISOString();
  const schemaVersion = output.schema_version ?? options.schemaVersion ?? 1;
  // Optional view sidecar (2026-07-17, Shuto approved): how the scene was being
  // looked at, so an export/import round-trip can restore the look and not just
  // the geometry. It is deliberately OUTSIDE the design's identity — the ledger
  // strips it before hashing (canonicalLedgerPayload), so two saves that differ
  // only by camera or colouring remain one design. Absent when the caller does
  // not supply one; never invented.
  if (options.view && typeof options.view === "object" && !Array.isArray(options.view)) {
    output.view = cloneJson(options.view);
  } else {
    delete output.view;
  }
  output.provenance = {
    ...(output.provenance || {}),
    exported_from: options.exportedFrom || output.name || state.playgroundModel?.name || "sheet",
    exported_at: exportedAt,
    schema_version: schemaVersion,
  };
  // ⑫ 共同注視: stamp the canonical address onto each edge entry itself (additive —
  // does not touch fold_progress / rest angle, owned by ⑨).
  if (Array.isArray(output.edges)) {
    for (const edge of output.edges) {
      if (edge && typeof edge === "object") {
        edge.canonical_id = canonicalEdgeIdFromKey(canonicalEdgeKey(edge.canonical));
      }
    }
  }
  const foldProgress = currentFoldProgress(state);
  const currentStiffness = applyCurrentStiffness(output, documentPayload, state);
  const relaxed = relaxedCoordinates(output.nodes || [], state.positions || []);
  output.fold_progress = foldProgress;
  output.rest_angle_scale = foldProgress;
  bakeRuntimeRestIntoPayload(output, foldProgress);
  output.anchors = exportAnchors(output, state);
  output.current_state = {
    schema: "playground_current_state_v1",
    fold_progress: foldProgress,
    rest_angle_scale: foldProgress,
    runtime_rest: {
      source: "target_fold_angle_x_foldProgress",
      fold_progress: foldProgress,
      model_hinge_rest_angle: "radians",
    },
    stiffness: {
      axial: currentStiffness.axialStiffness,
      crease: currentStiffness.creaseStiffness,
      facet: currentStiffness.facetStiffness,
      fold_angle_scale: currentStiffness.foldAngleScale,
      // Export materializes the live mechanics into a new canonical file. The
      // resulting artifact is therefore file-sourced even if the live tab had
      // intentionally kept user controls over an older declaration.
      source: "file",
      mismatch: false,
    },
    anchorMode: state.anchorMode ?? null,
    anchors: cloneJson(output.anchors),
    defaultAnchors: cloneJson(state.defaultAnchors || []),
    userAnchors: state.userAnchors === null ? null : cloneJson(state.userAnchors || []),
    energy: finiteNumber(state.energy, null),
    max_face_strain_deg: finiteNumber(state.maxFaceStrain, null),
    per_edge: edgeStateRows(output.edges || [], state.hinges || []),
    hinges: hingeStateRows(state.hinges || []),
    positions: cloneJson(relaxed),
    relaxed_3d: relaxed,
  };
  return output;
}

export function playgroundExportFileName(documentPayload, exportedAt = new Date().toISOString()) {
  const base = String(documentPayload?.name || "playground_export")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "") || "playground_export";
  return `${base}_${exportedAt.replace(/[:.]/g, "-")}.json`;
}

export const _playgroundExportInternalsForTests = {
  canonicalEdgeKey,
  canonicalEdgeIdFromKey,
  currentFoldProgress,
  edgeStateRows,
  exportAnchors,
  bakeRuntimeRestIntoPayload,
  hingeStateRows,
  normalizeAnchorRows,
  relaxedCoordinates,
};
