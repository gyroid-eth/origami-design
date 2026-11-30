import {
  StoreError,
  assertIdentifier,
  assertPlainObject,
  cloneJson,
  defaultDocument,
  hashJson,
} from "../op_schema.mjs";
import { TopologyWeldError, applyTopologyWeld } from "./topology_weld.mjs";
import { AreaWeldError, applyAreaWeld } from "./area_weld.mjs";

function finiteVector3(value, fieldName) {
  if (!Array.isArray(value) || value.length !== 3 || value.some((item) => !Number.isFinite(Number(item)))) {
    throw new StoreError("invalid_vector", `${fieldName} must be three finite numbers`, 400);
  }
  return value.map(Number);
}

function patchObject(target, patch, fieldName) {
  assertPlainObject(patch, fieldName);
  for (const [key, value] of Object.entries(patch)) target[key] = cloneJson(value);
}

function requireEntry(map, id, kind) {
  const value = map[id];
  if (!value) throw new StoreError("missing_entity", `${kind} ${id} does not exist`, 409, { id, kind });
  return value;
}

function ensurePrecondition(actual, expected, fieldName) {
  if (expected === undefined) return;
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new StoreError("precondition_failed", `${fieldName} precondition failed`, 409, { actual, expected });
  }
}

function requireReferencedId(map, id, kind, owner) {
  if (id === undefined || id === null) return;
  assertIdentifier(id, owner);
  requireEntry(map, id, kind);
}

export function validateDocumentIntegrity(document) {
  assertPlainObject(document, "document");
  const vertices = assertPlainObject(document.geometry?.verticesById, "document.geometry.verticesById");
  const edges = assertPlainObject(document.geometry?.edgesById, "document.geometry.edgesById");
  const semanticEdges = assertPlainObject(document.semantics?.edgesById, "document.semantics.edgesById");
  for (const edgeId of Object.keys(semanticEdges)) requireReferencedId(edges, edgeId, "edge", `semantics edge ${edgeId}`);
  for (const [edgeId, edge] of Object.entries(edges)) {
    if (!edge || typeof edge !== "object") continue;
    requireReferencedId(vertices, edge.startVertexId, "vertex", `edge ${edgeId}.startVertexId`);
    requireReferencedId(vertices, edge.endVertexId, "vertex", `edge ${edgeId}.endVertexId`);
    if (Array.isArray(edge.vertexIds)) {
      for (const [index, vertexId] of edge.vertexIds.entries()) {
        requireReferencedId(vertices, vertexId, "vertex", `edge ${edgeId}.vertexIds[${index}]`);
      }
    }
  }
  for (const [anchorId, anchor] of Object.entries(document.constraints?.anchorsById || {})) {
    if (anchor && typeof anchor === "object") {
      requireReferencedId(vertices, anchor.vertexId, "vertex", `anchor ${anchorId}.vertexId`);
    }
  }
  for (const [pairId, pair] of Object.entries(document.topology?.weldPairsById || {})) {
    if (!pair || typeof pair !== "object") continue;
    for (const field of ["edgeAId", "edgeBId", "firstEdgeId", "secondEdgeId"]) {
      requireReferencedId(edges, pair[field], "edge", `weld pair ${pairId}.${field}`);
    }
  }
  return document;
}

async function reduceDocumentCommandUnchecked(commandId, args, current, context) {
  const document = cloneJson(current);

  if (commandId === "org.origami.document.metadata.patch") {
    patchObject(document.metadata, args.patch, "args.patch");
    return { effect: "document", document, result: { metadata: cloneJson(document.metadata) } };
  }

  if (commandId === "org.origami.document.parameters.set") {
    patchObject(document.parameters, args.patch, "args.patch");
    return { effect: "document", document, result: { parameters: cloneJson(document.parameters) } };
  }

  if (commandId === "org.origami.edge.assignment.set") {
    const edgeId = assertIdentifier(args.edgeId, "args.edgeId");
    requireEntry(document.geometry.edgesById, edgeId, "edge");
    const assignment = String(args.assignment || "");
    if (!/^[MVFBCU]$/.test(assignment)) throw new StoreError("invalid_assignment", "assignment must be M/V/F/B/C/U", 400);
    const edge = document.semantics.edgesById[edgeId] || {};
    ensurePrecondition(edge.assignment, args.preconditionAssignment, "assignment");
    document.semantics.edgesById[edgeId] = { ...edge, assignment };
    return { effect: "document", document, result: { edgeId, assignment } };
  }

  if (commandId === "org.origami.geometry.vertex.move") {
    const vertexId = assertIdentifier(args.vertexId, "args.vertexId");
    if (Object.keys(document.geometry.verticesById).length === 0) {
      throw new StoreError(
        "canonical_geometry_unavailable",
        "this imported document has no typed canonical geometry; vertex move is parked until the S2c canonical import/compile slice",
        409,
        { vertexId, parkedSlice: "S2c", paletteExposure: false },
      );
    }
    const vertex = requireEntry(document.geometry.verticesById, vertexId, "vertex");
    const position = finiteVector3(vertex.position, "vertex.position");
    ensurePrecondition(position, args.preconditionPosition, "position");
    if (args.space !== "document") {
      throw new StoreError("invalid_space", "args.space must be document for Slice 1 canonical moves", 400, { space: args.space });
    }
    const direction = finiteVector3(args.direction, "args.direction");
    const norm = Math.hypot(...direction);
    if (!(norm > 0)) throw new StoreError("invalid_vector", "direction must be non-zero", 400);
    const unit = direction.map((value) => value / norm);
    const amount = Number(args.amount);
    if (!Number.isFinite(amount)) throw new StoreError("invalid_amount", "amount must be finite", 400);
    const nextPosition = position.map((value, index) => value + unit[index] * amount);
    document.geometry.verticesById[vertexId] = { ...vertex, position: nextPosition };
    return { effect: "document", document, result: { vertexId, position: nextPosition, directionDocument: unit, amountDocument: amount } };
  }

  if (commandId === "org.origami.constraint.anchor.set") {
    const anchorId = assertIdentifier(args.anchorId, "args.anchorId");
    const value = assertPlainObject(args.value, "args.value");
    document.constraints.anchorsById[anchorId] = cloneJson(value);
    return { effect: "document", document, result: { anchorId } };
  }

  if (commandId === "org.origami.constraint.anchor.remove") {
    const anchorId = assertIdentifier(args.anchorId, "args.anchorId");
    requireEntry(document.constraints.anchorsById, anchorId, "anchor");
    delete document.constraints.anchorsById[anchorId];
    return { effect: "document", document, result: { anchorId } };
  }

  if (commandId === "org.origami.constraint.thread.upsert") {
    const threadId = assertIdentifier(args.threadId, "args.threadId");
    const value = assertPlainObject(args.value, "args.value");
    document.constraints.threadsById[threadId] = cloneJson(value);
    return { effect: "document", document, result: { threadId } };
  }

  if (commandId === "org.origami.constraint.thread.delete") {
    const threadId = assertIdentifier(args.threadId, "args.threadId");
    requireEntry(document.constraints.threadsById, threadId, "thread");
    delete document.constraints.threadsById[threadId];
    return { effect: "document", document, result: { threadId } };
  }

  if (commandId === "org.origami.topology.weldPair.upsert") {
    const pairId = assertIdentifier(args.pairId, "args.pairId");
    document.topology.weldPairsById[pairId] = cloneJson(assertPlainObject(args.value, "args.value"));
    return { effect: "document", document, result: { pairId } };
  }

  if (commandId === "org.origami.topology.weldPair.delete") {
    const pairId = assertIdentifier(args.pairId, "args.pairId");
    requireEntry(document.topology.weldPairsById, pairId, "weld pair");
    delete document.topology.weldPairsById[pairId];
    return { effect: "document", document, result: { pairId } };
  }

  if (commandId === "org.origami.topology.weld.apply") {
    try {
      const sourceIdentity = assertPlainObject(args.options?.sourceIdentity, "args.options.sourceIdentity");
      const sourceDocId = assertIdentifier(sourceIdentity.docId, "args.options.sourceIdentity.docId");
      const sourceDocumentHash = String(sourceIdentity.documentHash || "");
      if (sourceDocId !== current.docId || sourceDocumentHash !== hashJson(current)) {
        throw new StoreError("stale_weld_proposal", "weld proposal is not bound to the current committed document", 409, {
          sourceDocId,
          currentDocId: current.docId,
          sourceDocumentHash,
          currentDocumentHash: hashJson(current),
        });
      }
      const applied = applyTopologyWeld(document, args.directedPairs, args.options);
      return {
        effect: "document",
        document: applied.document,
        result: {
          primitives: applied.primitives,
          diagnostics: applied.diagnostics,
        },
      };
    } catch (error) {
      if (!(error instanceof TopologyWeldError)) throw error;
      throw new StoreError(error.code, error.message, 422);
    }
  }

  if (commandId === "org.origami.topology.areaWeld.apply") {
    try {
      const payload = assertPlainObject(args.payload, "args.payload");
      // The payload carries only a source stamp and live material rows; the
      // reducer itself recompiles model/mapping/source records.  It must never
      // be a vehicle for importing a completed replacement document.
      if (Object.prototype.hasOwnProperty.call(payload, "document")
          || Object.prototype.hasOwnProperty.call(payload, "compiledModel")) {
        throw new StoreError("completed_payload_forbidden", "area-weld command accepts primitives, never a completed document", 422);
      }
      const sourceIdentity = assertPlainObject(payload.sourceIdentity, "args.payload.sourceIdentity");
      const sourceDocId = assertIdentifier(sourceIdentity.docId, "args.payload.sourceIdentity.docId");
      const sourceDocumentHash = String(sourceIdentity.documentHash || "");
      if (sourceDocId !== current.docId || sourceDocumentHash !== hashJson(current)) {
        throw new StoreError("stale_area_weld_proposal", "area-weld proposal is not bound to the current committed document", 409, {
          sourceDocId,
          currentDocId: current.docId,
          sourceDocumentHash,
          currentDocumentHash: hashJson(current),
        });
      }
      const applied = applyAreaWeld(document, payload);
      return {
        effect: "document",
        document: applied.document,
        result: {
          record: applied.record,
          removedRecord: applied.removedRecord,
          bonds: applied.bonds,
          mapping: applied.mapping,
          diagnostics: applied.diagnostics,
        },
      };
    } catch (error) {
      if (!(error instanceof AreaWeldError)) throw error;
      throw new StoreError(error.code, error.message, 422);
    }
  }

  if (commandId === "org.origami.import.replace" || commandId === "org.origami.mo.candidate.accept") {
    if (!args.documentBlobRef) throw new StoreError("missing_blob_ref", "documentBlobRef is required after CAS staging", 500);
    const imported = await context.loadBlob(args.documentBlobRef);
    const replacement = defaultDocument(current.docId, assertPlainObject(imported, "CAS document"));
    return {
      effect: "document",
      document: replacement,
      result: {
        documentBlobRef: args.documentBlobRef,
        sourceArtifactBlobRef: args.sourceArtifactBlobRef || null,
      },
    };
  }

  if (commandId === "org.origami.mo.run.record" || commandId === "org.origami.analysis.run.record") {
    return { effect: "lineage", document, result: { recorded: true, manifestRef: args.manifestRef || null } };
  }

  throw new StoreError("unknown_reducer", `no reducer for ${commandId}`, 422, { commandId });
}

export async function reduceDocumentCommand(commandId, args, current, context) {
  const reduced = await reduceDocumentCommandUnchecked(commandId, args, current, context);
  if (reduced.effect === "document") validateDocumentIntegrity(reduced.document);
  return reduced;
}
