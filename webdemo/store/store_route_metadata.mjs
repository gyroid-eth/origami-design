// Browser-safe single source of truth for public playgroundAPI methods whose
// implementations are backed by command-registry/store routes. Keep this module
// data-only: it is imported by both the Node registry and the browser deny guard.
export const STORE_ROUTE_API_NAMES_BY_COMMAND = Object.freeze({
  "org.origami.document.parameters.set": Object.freeze(["applyParams", "setStiffness"]),
  "org.origami.geometry.vertex.move": Object.freeze(["moveVertex", "vertexMoveGesture"]),
  "org.origami.import.replace": Object.freeze(["loadLibraryModel", "loadModelPayload", "loadModelPreset"]),
  "org.origami.sim.node.force.apply": Object.freeze(["applyNodeForce"]),
  "org.origami.sim.node.force.release": Object.freeze(["releaseNodeForce"]),
  "org.origami.topology.areaWeld.apply": Object.freeze(["addAreaWeld", "removeAreaWeld"]),
  "org.origami.topology.weld.apply": Object.freeze(["runFoldWeldClose", "weldExplicitPairs", "weldSelectedEdges"]),
});

export const STORE_MODE_INTENTIONALLY_UNROUTED_API_METHODS = Object.freeze([
  "addExplicitWeldPair",
  "addExplicitWeldPairEdges",
  "analyzeAB",
  "applyCpEdits",
  "applySeamPatternContinuation",
  "attachSoftSprings",
  "clearDeclaredWeldPair",
  "clearExplicitWeldPairs",
  "declareWeldPair",
  "driveEdge",
  "editEdge",
  "flipSelectedEdge",
  "flipWeldPair",
  "markA",
  "markB",
  "pairSelectedWeldEdgesConsecutive",
  "pairSelectedWeldEdgesInOrder",
  "redo",
  // Answering "apply file" is a real material change with no store route of its
  // own yet, so it is denied in store mode like every other unmigrated mutation
  // here. Declared explicitly because the guard refuses to install rather than
  // let a new API method fall silently to the deny side (規律 #14-b) — which is
  // exactly how this omission was caught.
  "resolveMaterialChoice",
  "removeExplicitWeldPair",
  "setEdgesAssignment",
  "setNodeAnchor",
  "setSelectedEdgeTarget",
  "undo",
  "undoExplicitWeldPair",
]);

export function storeRouteApiNamesForCommand(commandId) {
  return STORE_ROUTE_API_NAMES_BY_COMMAND[commandId] || Object.freeze([]);
}

export function allStoreRouteApiNames() {
  const owners = new Map();
  for (const [commandId, methods] of Object.entries(STORE_ROUTE_API_NAMES_BY_COMMAND)) {
    for (const method of methods) {
      const prior = owners.get(method);
      if (prior) {
        const error = new Error(`${method} is routed by both ${prior} and ${commandId}`);
        error.code = "duplicate_store_route_api";
        error.method = method;
        error.commandIds = [prior, commandId];
        throw error;
      }
      owners.set(method, commandId);
    }
  }
  return Object.freeze(Array.from(owners.keys()).sort());
}
