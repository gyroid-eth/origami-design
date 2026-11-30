const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;
const OPTION_KEYS = new Set([
  "weldId",
  "compiledModel",
  "closedPositions",
  "foldDocument",
  "foldWeldProgress",
  "hingeResiduals",
  "seamEdges",
  "seamTargetInheritance",
  "sourceIdentity",
  "stiffness",
  "totalEnergy",
  "diagnostics",
]);

export class TopologyWeldError extends Error {
  constructor(code, detail = code) {
    super(detail);
    this.name = "TopologyWeldError";
    this.code = code;
  }
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

function plainObject(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TopologyWeldError("invalid_weld_proposal", `${field} must be a plain object`);
  }
  return value;
}

function identifier(value, field) {
  const normalized = String(value || "");
  if (!IDENTIFIER.test(normalized)) throw new TopologyWeldError("invalid_weld_proposal", `${field} is invalid`);
  return normalized;
}

function finiteRows(value, field, expectedLength = null) {
  if (!Array.isArray(value) || value.some((row) => !Array.isArray(row) || row.length !== 3
      || row.some((item) => !Number.isFinite(Number(item))))) {
    throw new TopologyWeldError("invalid_weld_proposal", `${field} must contain finite xyz rows`);
  }
  if (expectedLength !== null && value.length !== expectedLength) {
    throw new TopologyWeldError("invalid_weld_proposal", `${field} must contain ${expectedLength} rows`);
  }
  return value.map((row) => row.map(Number));
}

function anchorCanonicalRemap(nodes, originalToCanonical) {
  const oldToNew = new Map();
  const originalById = new Map();
  for (const [index, node] of nodes.entries()) {
    const original = Number(node?.original_index ?? node?.originalIndex ?? index);
    const oldCanonical = Number(node?.canonical_index ?? node?.canonicalIndex ?? original);
    const nextCanonical = Number(originalToCanonical[original]);
    if (!Number.isInteger(original) || !Number.isInteger(oldCanonical) || !Number.isInteger(nextCanonical)) {
      throw new TopologyWeldError("invalid_weld_document", `node ${index} cannot be mapped across the weld`);
    }
    const prior = oldToNew.get(oldCanonical);
    if (prior != null && prior !== nextCanonical) {
      throw new TopologyWeldError("invalid_weld_document", `canonical node ${oldCanonical} would split across the weld`);
    }
    oldToNew.set(oldCanonical, nextCanonical);
    originalById.set(String(node?.id ?? `v_${index}`), original);
  }
  return { oldToNew, originalById };
}

function remapAnchors(values, nodes, originalToCanonical) {
  if (!Array.isArray(values)) return values;
  const { oldToNew, originalById } = anchorCanonicalRemap(nodes, originalToCanonical);
  const mapCanonical = (value) => {
    const oldCanonical = Number(value);
    return Number.isInteger(oldCanonical) && oldToNew.has(oldCanonical)
      ? oldToNew.get(oldCanonical)
      : null;
  };
  return values.map((anchor) => {
    if (!anchor || typeof anchor !== "object" || Array.isArray(anchor)) return cloneJson(anchor);
    const mapped = cloneJson(anchor);
    if (Object.prototype.hasOwnProperty.call(mapped, "node")) {
      const node = mapCanonical(mapped.node);
      if (node == null) throw new TopologyWeldError("invalid_weld_document", `anchor node ${mapped.node} cannot be mapped across the weld`);
      mapped.node = node;
    }
    if (Array.isArray(mapped.nodes) || Array.isArray(mapped.vertex_ids) || Array.isArray(mapped.vertexIds)) {
      const canonical = [];
      for (const node of mapped.nodes || []) {
        const next = mapCanonical(node);
        if (next != null) canonical.push(next);
      }
      for (const id of mapped.vertex_ids || mapped.vertexIds || []) {
        const original = originalById.get(String(id));
        if (original != null) canonical.push(Number(originalToCanonical[original]));
      }
      mapped.nodes = Array.from(new Set(canonical)).sort((a, b) => a - b);
    }
    return mapped;
  });
}

function stableStatesFromDocument(document) {
  const existing = document?.interaction_hints?.stable_states;
  if (existing) return cloneJson(existing);
  const geometry = document?.provenance?.geometry || {};
  const h0 = Number(geometry.h0_mm);
  const h1 = Number(geometry.h1_relaxed_mm ?? geometry.h1_analytic_mm);
  if (!Number.isFinite(h0) || !Number.isFinite(h1)) return null;
  const phi0 = Number(geometry.phi0_deg);
  const phi1 = Number(geometry.phi1_deg);
  return {
    count: 2,
    deployed: { phi_deg: Number.isFinite(phi0) ? phi0 : null, height_mm: h0 },
    folded: { phi_deg: Number.isFinite(phi1) ? phi1 : null, height_mm: h1 },
  };
}

function numericPairKey(pair) {
  return pair[0] < pair[1] ? `${pair[0]},${pair[1]}` : `${pair[1]},${pair[0]}`;
}

function normalizeDirectedPairs(document, directedPairs) {
  const nodes = Array.isArray(document.nodes) ? document.nodes : [];
  if (!nodes.length) throw new TopologyWeldError("invalid_weld_document", "weld document must expose stable nodes[]");
  const originalIndexById = new Map();
  for (const [index, node] of nodes.entries()) {
    const id = identifier(node?.id, `document.nodes[${index}].id`);
    const originalIndex = Number(node.original_index ?? node.originalIndex ?? index);
    if (!Number.isInteger(originalIndex) || originalIndex < 0 || originalIndex >= nodes.length || originalIndexById.has(id)) {
      throw new TopologyWeldError("invalid_weld_document", `node ${id} has an invalid or duplicate stable identity`);
    }
    originalIndexById.set(id, originalIndex);
  }
  if (!Array.isArray(directedPairs) || !directedPairs.length) {
    throw new TopologyWeldError("invalid_weld_proposal", "directedPairs must contain at least one stable vertex pair");
  }
  const seen = new Set();
  const stablePairs = [];
  const numericPairs = [];
  for (const [index, pair] of directedPairs.entries()) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new TopologyWeldError("invalid_weld_proposal", `directedPairs[${index}] must be [vertexAId,vertexBId]`);
    }
    const a = identifier(pair[0], `directedPairs[${index}][0]`);
    const b = identifier(pair[1], `directedPairs[${index}][1]`);
    if (a === b || !originalIndexById.has(a) || !originalIndexById.has(b)) {
      throw new TopologyWeldError("invalid_weld_proposal", `directedPairs[${index}] references an unknown or identical vertex`);
    }
    const numeric = [originalIndexById.get(a), originalIndexById.get(b)];
    const key = numericPairKey(numeric);
    if (seen.has(key)) throw new TopologyWeldError("duplicate_weld_pair", `directedPairs[${index}] duplicates ${key}`);
    seen.add(key);
    stablePairs.push([a, b]);
    numericPairs.push(numeric);
  }
  return { stablePairs, numericPairs, originalIndexById };
}

function assertCompiledModel(model, nodes, numericPairs) {
  plainObject(model, "options.compiledModel");
  const nodeCount = Number(model.node_count ?? model.nodeCount);
  if (!Number.isInteger(nodeCount) || nodeCount < 1) {
    throw new TopologyWeldError("invalid_weld_proposal", "compiledModel.node_count must be a positive integer");
  }
  const positions0 = finiteRows(model.positions0, "compiledModel.positions0", nodeCount);
  const originalToCanonical = Array.from(model.original_to_canonical || model.originalToCanonical || []).map(Number);
  if (originalToCanonical.length !== nodes.length
      || originalToCanonical.some((value) => !Number.isInteger(value) || value < 0 || value >= nodeCount)) {
    throw new TopologyWeldError("invalid_weld_proposal", "compiledModel.original_to_canonical must cover every stable node");
  }
  const compiledPairs = Array.from(model.weld_pairs || model.weldPairs || [], (pair) => pair.map(Number));
  const expectedKeys = numericPairs.map(numericPairKey).sort();
  const actualKeys = compiledPairs.map(numericPairKey).sort();
  if (JSON.stringify(expectedKeys) !== JSON.stringify(actualKeys)) {
    throw new TopologyWeldError("weld_pair_mismatch", "compiled model weld_pairs differ from the stable directed pairs");
  }
  return { nodeCount, positions0, originalToCanonical };
}

function directMaxBarStrain(model, closedRows, nodeCount) {
  let maximum = 0;
  for (const [index, bar] of Array.from(model.bars || []).entries()) {
    const a = Number(bar?.i);
    const b = Number(bar?.j);
    const rest = Number(bar?.length0);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= nodeCount || b >= nodeCount
        || a === b || !Number.isFinite(rest) || !(rest > 0)) {
      throw new TopologyWeldError("invalid_weld_proposal", `compiledModel.bars[${index}] has invalid topology/rest length`);
    }
    const pa = closedRows[a];
    const pb = closedRows[b];
    const length = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
    maximum = Math.max(maximum, Math.abs(length - rest) / rest);
  }
  return maximum;
}

function foldEdgeUpdates(foldDocument) {
  plainObject(foldDocument, "options.foldDocument");
  const edgeIds = Array.from(foldDocument.x_origami_design_edge_ids || [], String);
  const edgeVertices = Array.from(foldDocument.edges_vertices || []);
  const assignments = Array.from(foldDocument.edges_assignment || []);
  const targetAngles = Array.from(foldDocument.edges_foldAngle || []);
  if (!edgeIds.length || edgeIds.length !== edgeVertices.length
      || assignments.length !== edgeIds.length || targetAngles.length !== edgeIds.length) {
    throw new TopologyWeldError("invalid_weld_proposal", "foldDocument edge arrays must have the same non-zero length");
  }
  return new Map(edgeIds.map((id, index) => [id, {
    originalVertices: edgeVertices[index].map(Number),
    assignment: String(assignments[index] || "U"),
    targetFoldAngleDeg: Number(targetAngles[index] || 0),
  }]));
}

export function applyTopologyWeld(documentInput, directedPairsInput, optionsInput = {}) {
  const document = cloneJson(plainObject(documentInput, "document"));
  const options = plainObject(optionsInput, "options");
  if (Object.prototype.hasOwnProperty.call(options, "document") || Object.prototype.hasOwnProperty.call(options, "weldedPayload")) {
    throw new TopologyWeldError("completed_payload_forbidden", "weld reducer accepts primitives, never a completed replacement document");
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.has(key)) throw new TopologyWeldError("unknown_weld_option", `unknown weld option: ${key}`);
  }

  const weldId = identifier(options.weldId, "options.weldId");
  const nodes = Array.isArray(document.nodes) ? document.nodes : [];
  const { stablePairs, numericPairs } = normalizeDirectedPairs(document, directedPairsInput);
  const compiledModel = cloneJson(options.compiledModel);
  const compiled = assertCompiledModel(compiledModel, nodes, numericPairs);
  const closedRows = finiteRows(options.closedPositions, "options.closedPositions", compiled.nodeCount);
  const computedMaxBarStrain = directMaxBarStrain(compiledModel, closedRows, compiled.nodeCount);
  const claimedDiagnostics = plainObject(options.diagnostics, "options.diagnostics");
  const claimedMaxBarStrain = Number(claimedDiagnostics.maxBarStrain);
  if (!Number.isFinite(claimedMaxBarStrain)) {
    throw new TopologyWeldError("invalid_weld_proposal", "diagnostics.maxBarStrain must be finite");
  }
  const strainAgreementTolerance = Math.max(1.0e-12, computedMaxBarStrain * 1.0e-9);
  if (Math.abs(claimedMaxBarStrain - computedMaxBarStrain) > strainAgreementTolerance) {
    throw new TopologyWeldError("weld_diagnostic_mismatch", `worker maxBarStrain ${claimedMaxBarStrain} differs from reducer diagnostic ${computedMaxBarStrain}`);
  }
  if (computedMaxBarStrain > 0.05) {
    throw new TopologyWeldError("weld_bar_strain_exceeded", `welded topology has ${(computedMaxBarStrain * 100).toFixed(2)}% bar strain (limit 5%)`);
  }
  const foldDocument = cloneJson(options.foldDocument);
  const edgeUpdates = foldEdgeUpdates(foldDocument);
  const vertexIds = Array.from(foldDocument.x_origami_design_vertex_ids || [], String);
  if (vertexIds.length !== nodes.length || vertexIds.some((id, index) => id !== String(nodes[index]?.id))) {
    throw new TopologyWeldError("stable_vertex_order_mismatch", "foldDocument vertex IDs must match document.nodes order");
  }
  const foldedRows = finiteRows(foldDocument.vertices_coords, "foldDocument.vertices_coords", nodes.length);

  const weldedNodes = nodes.map((node, index) => {
    const canonical = compiled.originalToCanonical[index];
    return {
      ...cloneJson(node),
      original_index: index,
      canonical_index: canonical,
      // Preserve the legacy welded-view CP projection: its development pane is
      // the folded x/y projection, while pre-weld CP truth remains separately
      // captured by the browser before this committed projection is loaded.
      dev: foldedRows[index].slice(0, 2),
      rest3d: compiled.positions0[canonical].slice(),
    };
  });
  const weldedEdges = (document.edges || []).map((edge, index) => {
    const id = identifier(edge?.id, `document.edges[${index}].id`);
    const update = edgeUpdates.get(id);
    if (!update || update.originalVertices.length !== 2) {
      throw new TopologyWeldError("stable_edge_mismatch", `foldDocument is missing edge ${id}`);
    }
    const canonical = update.originalVertices.map((original) => compiled.originalToCanonical[original]).sort((a, b) => a - b);
    const assignment = update.assignment;
    return {
      ...cloneJson(edge),
      canonical,
      assignment,
      role: assignment === "B" ? "boundary" : assignment === "F" ? "facet" : "crease",
      target_fold_angle_deg: update.targetFoldAngleDeg,
      is_manufacturing_crease: assignment === "M" || assignment === "V",
      is_simulation_hinge: assignment !== "B",
    };
  });

  const foldWeldProgress = Number(options.foldWeldProgress);
  if (!Number.isFinite(foldWeldProgress)) throw new TopologyWeldError("invalid_weld_proposal", "foldWeldProgress must be finite");
  const seamTargetInheritance = cloneJson(options.seamTargetInheritance || null);
  const seamEdges = cloneJson(options.seamEdges ?? null);
  const hingeResiduals = cloneJson(options.hingeResiduals || []);
  const totalEnergy = Number(options.totalEnergy);
  if (!Number.isFinite(totalEnergy)) throw new TopologyWeldError("invalid_weld_proposal", "totalEnergy must be finite");

  document.schema = "origami_design_playground_v1";
  document.schema_version = Number(document.schema_version || 1);
  document.name = `${document.name || "fold_weld"}_welded`;
  document.description = "Welded closed surface committed by org.origami.topology.weld.apply.";
  document.generator = "topology_weld.mjs pure reducer";
  document.model_source = "json";
  document.default_progress = foldWeldProgress;
  document.units = {
    length: "model units",
    model_hinge_rest_angle: "radians",
    edges_target_fold_angle: "degrees",
    ...(cloneJson(document.units || {})),
  };
  document.stiffness = cloneJson(options.stiffness || document.stiffness || {});
  document.topology = cloneJson(document.topology || {});
  document.topology.canonical_nodes = compiled.nodeCount;
  document.topology.original_nodes = nodes.length;
  document.topology.weld_pair_count = stablePairs.length;
  document.topology.fold_weld_seam_target_count = seamTargetInheritance?.seamTargets?.length ?? 0;
  document.topology.weldPairsById = cloneJson(document.topology.weldPairsById || {});
  for (const [index, pair] of stablePairs.entries()) {
    document.topology.weldPairsById[`${weldId}.pair.${index}`] = {
      vertexAId: pair[0],
      vertexBId: pair[1],
      directed: true,
      appliedWeldId: weldId,
    };
  }
  document.topology.appliedWeldsById = cloneJson(document.topology.appliedWeldsById || {});
  document.topology.appliedWeldsById[weldId] = {
    directedPairs: cloneJson(stablePairs),
    seamEdges,
    foldWeldProgress,
  };
  document.x_folded_embedding = cloneJson(compiled.positions0);
  document.faces_vertices = cloneJson(foldDocument.faces_vertices || []);
  document.model = compiledModel;
  document.hinge_roles = Array.from(compiledModel.hinges || [], (hinge) => hinge.kind === "facet_bend" ? "facet" : "crease");
  document.hingeResiduals = hingeResiduals;
  document.totalEnergy = totalEnergy;
  document.nodes = weldedNodes;
  document.edges = weldedEdges;
  document.anchors = remapAnchors(document.anchors || [], nodes, compiled.originalToCanonical);
  const existingCurrentState = document.current_state || document.currentState || null;
  if (existingCurrentState && typeof existingCurrentState === "object" && !Array.isArray(existingCurrentState)) {
    document.current_state = cloneJson(existingCurrentState);
    for (const key of ["anchors", "defaultAnchors", "userAnchors"]) {
      if (Array.isArray(document.current_state[key])) {
        document.current_state[key] = remapAnchors(document.current_state[key], nodes, compiled.originalToCanonical);
      }
    }
    delete document.currentState;
  }
  const record = {
    id: weldId,
    type: "seam",
    role: "fold_weld_close_result",
    vertex_pairs: cloneJson(stablePairs),
    weld_pairs: cloneJson(numericPairs),
    seam_edges: seamEdges,
    seam_targets: cloneJson(seamTargetInheritance?.seamTargets || []),
    fabrication_instruction: "Closed surface produced by org.origami.topology.weld.apply; stable directed vertex pairs are authoritative.",
  };
  // `weld_records` is the materialized topology of the current welded document,
  // not an append-only history (the op-log owns history). Imported fixtures can
  // carry one template/hint record; retaining it beside the applied record makes
  // one weld operation look like two welds to export/characterization consumers.
  document.weld_records = [record];
  const stableStates = stableStatesFromDocument(document);
  document.interaction_hints = {
    ...(cloneJson(document.interaction_hints || {})),
    ...(stableStates ? { stable_states: stableStates } : {}),
    welded_closed: true,
    fold_weld_progress: foldWeldProgress,
    fold_weld_seam_targets: seamTargetInheritance,
    source: "org.origami.topology.weld.apply",
  };

  return {
    document,
    primitives: {
      weldId,
      directedPairs: cloneJson(stablePairs),
      numericPairs: cloneJson(numericPairs),
      originalToCanonical: compiled.originalToCanonical.slice(),
      originalNodeCount: nodes.length,
      canonicalNodeCount: compiled.nodeCount,
      seamEdges,
    },
    diagnostics: {
      ...(cloneJson(claimedDiagnostics)),
      computedMaxBarStrain,
      totalEnergy,
      hingeResidualCount: hingeResiduals.length,
    },
  };
}
