import { REGISTRY_BUILD_DIGEST, StoreError, assertPlainObject, cloneJson, deepFreeze, hashJson } from "./op_schema.mjs";
import { hasReducer } from "./reducers/index.mjs";
import { GESTURE_TUNING_PROVISIONAL } from "./gesture_session.mjs";
import { storeRouteApiNamesForCommand } from "./store_route_metadata.mjs";

export const COMMAND_REGISTRY_SCHEMA = "org.origami.command-registry";
export const COMMAND_REGISTRY_VERSION = 1;

export const COMMAND_CLASSES = Object.freeze(["public", "internal-test", "legacy-worker"]);
export const RUNTIME_CONTEXTS = Object.freeze([
  "production-host",
  "browser",
  "headless",
  "ephemeral-headless",
  "internal-test-browser",
  "internal-test-twin",
  "internal-test-ephemeral",
  "legacy-worker-harness",
]);

const PUBLIC_RUNTIMES = Object.freeze(["production-host", "browser", "headless", "ephemeral-headless"]);
const INTERNAL_RUNTIMES = Object.freeze(["internal-test-browser", "internal-test-twin", "internal-test-ephemeral"]);
const LEGACY_RUNTIMES = Object.freeze(["legacy-worker-harness"]);
const RESULT_OBJECT = Object.freeze({ type: "object", additionalProperties: true });

function schema(properties = {}, required = []) {
  return deepFreeze({ type: "object", additionalProperties: false, properties, required });
}

const anyObject = Object.freeze({ type: "object" });
const anyArray = Object.freeze({ type: "array" });
const stringValue = Object.freeze({ type: "string" });
const numberValue = Object.freeze({ type: "number" });

function durable(id, effect, argsSchema, allowedPointers, inversePolicy = "exact", extra = {}) {
  return {
    id,
    version: 1,
    argsSchema,
    resultSchema: RESULT_OBJECT,
    effect,
    runtimeFollowUp: null,
    opBuilder: (args) => deepFreeze({ type: id, version: 1, args: cloneJson(args) }),
    reducer: id,
    reducerBuildDigest: REGISTRY_BUILD_DIGEST,
    allowedPointers,
    inversePolicy,
    gesturePolicy: "atomic",
    commandClass: "public",
    allowedRuntimes: PUBLIC_RUNTIMES,
    capabilityPredicate: "session-or-ephemeral-owner",
    uiExposure: false,
    playgroundApiName: null,
    storeRouteApiNames: Object.freeze([]),
    twinExposure: true,
    headlessExposure: true,
    docs: `${id} durable command`,
    ...extra,
  };
}

function runtime(id, argsSchema, extra = {}) {
  return {
    id,
    version: 1,
    argsSchema,
    resultSchema: RESULT_OBJECT,
    effect: "runtime",
    runtimeFollowUp: null,
    opBuilder: null,
    reducer: null,
    reducerBuildDigest: null,
    allowedPointers: [],
    inversePolicy: "none",
    gesturePolicy: "runtime-only",
    commandClass: "public",
    allowedRuntimes: PUBLIC_RUNTIMES,
    capabilityPredicate: "session-or-ephemeral-owner",
    uiExposure: false,
    playgroundApiName: null,
    storeRouteApiNames: Object.freeze([]),
    twinExposure: true,
    headlessExposure: true,
    workerMessageType: null,
    docs: `${id} runtime command`,
    ...extra,
  };
}

const DESCRIPTORS = [
  durable("org.origami.document.metadata.patch", "document", schema({ patch: anyObject }, ["patch"]), ["/metadata"]),
  durable("org.origami.document.parameters.set", "document", schema({ patch: anyObject }, ["patch"]), ["/parameters"], "exact", {
    storeRouteApiNames: storeRouteApiNamesForCommand("org.origami.document.parameters.set"),
  }),
  durable("org.origami.edge.assignment.set", "document", schema({
    edgeId: stringValue,
    assignment: stringValue,
    preconditionAssignment: {},
  }, ["edgeId", "assignment"]), ["/semantics/edgesById"], "compensating"),
  durable("org.origami.geometry.vertex.move", "document", schema({
    vertexId: stringValue,
    direction: anyArray,
    amount: numberValue,
    space: stringValue,
    preconditionPosition: anyArray,
  }, ["vertexId", "direction", "amount", "space"]), ["/geometry/verticesById"], "compensating", {
    gesturePolicy: Object.freeze({
      durable: "commit-on-end",
      coalesceKey: "vertexId",
      maxLifetimeMs: GESTURE_TUNING_PROVISIONAL.maxLifetimeMs,
      cancelPolicy: "discard",
    }),
    // Parked by Shuto until S2c canonical import/compile. Keep the command and
    // reducer for typed fixtures, but do not let M6 generate a palette action.
    uiExposure: false,
    playgroundApiName: "moveVertex",
    storeRouteApiNames: storeRouteApiNamesForCommand("org.origami.geometry.vertex.move"),
    docs: "Experimental/parked: imported playground documents lack typed canonical geometry until S2c; hidden from generated UI palettes.",
  }),
  durable("org.origami.constraint.anchor.set", "document", schema({ anchorId: stringValue, value: anyObject }, ["anchorId", "value"]), ["/constraints/anchorsById"]),
  durable("org.origami.constraint.anchor.remove", "document", schema({ anchorId: stringValue }, ["anchorId"]), ["/constraints/anchorsById"]),
  durable("org.origami.constraint.thread.upsert", "document", schema({ threadId: stringValue, value: anyObject }, ["threadId", "value"]), ["/constraints/threadsById"]),
  durable("org.origami.constraint.thread.delete", "document", schema({ threadId: stringValue }, ["threadId"]), ["/constraints/threadsById"]),
  durable("org.origami.topology.weldPair.upsert", "document", schema({ pairId: stringValue, value: anyObject }, ["pairId", "value"]), ["/topology/weldPairsById"], "compensating"),
  durable("org.origami.topology.weldPair.delete", "document", schema({ pairId: stringValue }, ["pairId"]), ["/topology/weldPairsById"], "compensating"),
  durable("org.origami.topology.weld.apply", "document", schema({
    directedPairs: anyArray,
    options: anyObject,
  }, ["directedPairs", "options"]), [
    "/topology",
    "/model",
    "/nodes",
    "/edges",
    "/weld_records",
    "/interaction_hints",
  ], "none", {
    playgroundApiName: "runFoldWeldClose",
    storeRouteApiNames: storeRouteApiNamesForCommand("org.origami.topology.weld.apply"),
    docs: "Commit stable directed weld pairs and worker-produced primitives through the pure topology reducer.",
  }),
  durable("org.origami.topology.areaWeld.apply", "document", schema({
    payload: anyObject,
  }, ["payload"]), [
    "/topology",
    "/model",
    "/nodes",
    "/edges",
    "/weld_records",
    "/anchors",
    "/hinge_roles",
    "/current_state",
    "/fold_progress",
    "/rest_angle_scale",
    "/x_flat_development",
    "/x_folded_embedding",
    "/x_area_weld_source",
  ], "none", {
    storeRouteApiNames: storeRouteApiNamesForCommand("org.origami.topology.areaWeld.apply"),
    docs: "Atomically add or remove an explicit whole-face exact-node bond from live original-material rows; the reducer rebuilds model/mapping/source records itself.",
  }),
  durable("org.origami.import.replace", "document", schema({
    document: anyObject,
    candidateDocument: anyObject,
    externalArtifactPath: stringValue,
    sourceArtifact: anyObject,
    temporaryLease: {},
    documentBlobRef: stringValue,
    sourceArtifactBlobRef: stringValue,
  }), [""], "none", {
    storeRouteApiNames: storeRouteApiNamesForCommand("org.origami.import.replace"),
  }),
  durable("org.origami.mo.candidate.accept", "document", schema({
    document: anyObject,
    candidateDocument: anyObject,
    externalArtifactPath: stringValue,
    sourceArtifact: anyObject,
    temporaryLease: {},
    documentBlobRef: stringValue,
    sourceArtifactBlobRef: stringValue,
  }), [""], "none"),
  durable("org.origami.mo.run.record", "lineage", schema({ manifestRef: stringValue }), ["/lineage"], "none"),
  durable("org.origami.analysis.run.record", "lineage", schema({ manifestRef: stringValue }), ["/lineage"], "none"),
  runtime("org.origami.sim.step", schema({ iterations: numberValue }), { workerMessageType: "step" }),
  runtime("org.origami.sim.selfIntersections.check", schema({}), { workerMessageType: "checkSelfIntersections" }),
  runtime("org.origami.sim.node.force.apply", schema({
    nodeId: stringValue,
    direction: anyArray,
    magnitude: numberValue,
    space: stringValue,
    mode: stringValue,
    termination: anyObject,
    actuationId: stringValue,
    clientRequestId: stringValue,
    iterations: numberValue,
  }, ["nodeId", "direction", "magnitude", "space", "mode", "termination", "actuationId", "clientRequestId"]), {
    workerMessageType: "drag",
    gesturePolicy: "at-most-once-actuation",
    uiExposure: true,
    playgroundApiName: "applyNodeForce",
    storeRouteApiNames: storeRouteApiNamesForCommand("org.origami.sim.node.force.apply"),
  }),
  runtime("org.origami.sim.node.force.release", schema({
    actuationId: stringValue,
    clientRequestId: stringValue,
    iterations: numberValue,
  }, ["actuationId", "clientRequestId"]), {
    workerMessageType: "release",
    gesturePolicy: "idempotent-release",
    uiExposure: true,
    playgroundApiName: "releaseNodeForce",
    storeRouteApiNames: storeRouteApiNamesForCommand("org.origami.sim.node.force.release"),
  }),
  runtime("org.origami.preview.show", schema({ candidate: anyObject }, ["candidate"])),
  runtime("org.origami.preview.clear", schema({})),
  runtime("org.origami.ui.session.mutate", schema({ patch: anyObject }, ["patch"])),
  runtime("org.origami.userPrefs.patch", schema({ patch: anyObject }, ["patch"]), { effect: "user-prefs" }),
  runtime("org.origami.test.fold.step", schema({ fp: numberValue, iterationsPerStep: numberValue }), {
    commandClass: "internal-test",
    allowedRuntimes: INTERNAL_RUNTIMES,
    capabilityPredicate: "internal-test-token",
    playgroundApiName: "testFoldStep",
    workerMessageType: "rebuild",
    docs: "Internal characterization fold step; token-bound and unavailable to production twin.",
  }),
  runtime("org.origami.legacy.worker.send", schema({ message: anyObject }, ["message"]), {
    commandClass: "legacy-worker",
    allowedRuntimes: LEGACY_RUNTIMES,
    capabilityPredicate: "legacy-worker-capability",
    twinExposure: false,
    headlessExposure: false,
    docs: "Explicit raw-worker harness only; default-denied everywhere else.",
  }),
];

function validateSchemaValue(value, valueSchema, path) {
  if (!valueSchema || Object.keys(valueSchema).length === 0) return;
  if (valueSchema.enum && !valueSchema.enum.includes(value)) {
    throw new StoreError("invalid_command_args", `${path} must be one of ${valueSchema.enum.join(", ")}`, 400, { path });
  }
  if (valueSchema.type === "object" && (!value || typeof value !== "object" || Array.isArray(value))) {
    throw new StoreError("invalid_command_args", `${path} must be an object`, 400, { path });
  }
  if (valueSchema.type === "array" && !Array.isArray(value)) {
    throw new StoreError("invalid_command_args", `${path} must be an array`, 400, { path });
  }
  if (valueSchema.type === "string" && typeof value !== "string") {
    throw new StoreError("invalid_command_args", `${path} must be a string`, 400, { path });
  }
  if (valueSchema.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
    throw new StoreError("invalid_command_args", `${path} must be a finite number`, 400, { path });
  }
  if (valueSchema.type === "boolean" && typeof value !== "boolean") {
    throw new StoreError("invalid_command_args", `${path} must be a boolean`, 400, { path });
  }
}

export function validateArgsSchema(argsSchema, args, commandId = "command") {
  assertPlainObject(args, "args");
  const properties = argsSchema?.properties || {};
  if (argsSchema?.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) {
        throw new StoreError("unknown_args_field", `unknown args field for ${commandId}: ${key}`, 400, { commandId, field: key });
      }
    }
  }
  for (const key of argsSchema?.required || []) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) {
      throw new StoreError("missing_args_field", `missing args field for ${commandId}: ${key}`, 400, { commandId, field: key });
    }
  }
  for (const [key, value] of Object.entries(args)) validateSchemaValue(value, properties[key], `args.${key}`);
  return args;
}

function validateDescriptor(raw) {
  const descriptor = deepFreeze({
    ...raw,
    allowedPointers: [...raw.allowedPointers],
    allowedRuntimes: [...raw.allowedRuntimes],
    storeRouteApiNames: [...(raw.storeRouteApiNames || [])],
  });
  if (!descriptor.id || !Number.isInteger(descriptor.version) || descriptor.version < 1) throw new Error(`invalid command descriptor identity: ${descriptor.id}`);
  if (!COMMAND_CLASSES.includes(descriptor.commandClass)) throw new Error(`invalid command class for ${descriptor.id}`);
  if (!descriptor.allowedRuntimes.length || descriptor.allowedRuntimes.some((runtimeContext) => !RUNTIME_CONTEXTS.includes(runtimeContext))) {
    throw new Error(`invalid allowed runtimes for ${descriptor.id}`);
  }
  if (descriptor.storeRouteApiNames.some((name) => typeof name !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name))
      || new Set(descriptor.storeRouteApiNames).size !== descriptor.storeRouteApiNames.length) {
    throw new Error(`invalid store route API names for ${descriptor.id}`);
  }
  if (["document", "lineage"].includes(descriptor.effect)) {
    if (!descriptor.opBuilder || !descriptor.reducer || !descriptor.reducerBuildDigest || !descriptor.allowedPointers.length) {
      throw new Error(`durable command ${descriptor.id} lacks op/reducer/pointer contract`);
    }
    if (!hasReducer(descriptor.reducer)) throw new Error(`durable command ${descriptor.id} has no installed reducer`);
  }
  return descriptor;
}

const REGISTRY = new Map();
for (const raw of DESCRIPTORS) {
  const descriptor = validateDescriptor(raw);
  if (REGISTRY.has(descriptor.id)) throw new Error(`duplicate command registry id: ${descriptor.id}`);
  REGISTRY.set(descriptor.id, descriptor);
}

function descriptorDigestView(descriptor) {
  return {
    id: descriptor.id,
    version: descriptor.version,
    argsSchema: descriptor.argsSchema,
    resultSchema: descriptor.resultSchema,
    effect: descriptor.effect,
    runtimeFollowUp: descriptor.runtimeFollowUp,
    reducer: descriptor.reducer,
    reducerBuildDigest: descriptor.reducerBuildDigest,
    allowedPointers: descriptor.allowedPointers,
    inversePolicy: descriptor.inversePolicy,
    gesturePolicy: descriptor.gesturePolicy,
    commandClass: descriptor.commandClass,
    allowedRuntimes: descriptor.allowedRuntimes,
    capabilityPredicate: descriptor.capabilityPredicate,
    uiExposure: descriptor.uiExposure,
    playgroundApiName: descriptor.playgroundApiName,
    storeRouteApiNames: descriptor.storeRouteApiNames,
    twinExposure: descriptor.twinExposure,
    headlessExposure: descriptor.headlessExposure,
    workerMessageType: descriptor.workerMessageType || null,
  };
}

export const COMMAND_REGISTRY_BUILD_DIGEST = hashJson({
  schema: COMMAND_REGISTRY_SCHEMA,
  version: COMMAND_REGISTRY_VERSION,
  commands: Array.from(REGISTRY.values(), descriptorDigestView),
});

export function commandDescriptor(commandId) {
  const descriptor = REGISTRY.get(commandId);
  if (!descriptor) throw new StoreError("unknown_command", `command is not registered: ${commandId}`, 404, { commandId });
  return descriptor;
}

export function validateCommandArgs(commandId, args) {
  const descriptor = commandDescriptor(commandId);
  validateArgsSchema(descriptor.argsSchema, args, commandId);
  return descriptor;
}

export function listCommandDescriptors() {
  return Object.freeze(Array.from(REGISTRY.values()));
}

export function commandRegistrySnapshot() {
  return deepFreeze({
    schema: COMMAND_REGISTRY_SCHEMA,
    version: COMMAND_REGISTRY_VERSION,
    commandRegistryBuildDigest: COMMAND_REGISTRY_BUILD_DIGEST,
    reducerBuildDigest: REGISTRY_BUILD_DIGEST,
    commands: Array.from(REGISTRY.values(), (descriptor) => ({
      id: descriptor.id,
      version: descriptor.version,
      effect: descriptor.effect,
      commandClass: descriptor.commandClass,
      allowedRuntimes: descriptor.allowedRuntimes,
      capabilityPredicate: descriptor.capabilityPredicate,
      playgroundApiName: descriptor.playgroundApiName,
      storeRouteApiNames: descriptor.storeRouteApiNames,
      twinExposure: descriptor.twinExposure,
      headlessExposure: descriptor.headlessExposure,
    })),
  });
}

export function registryAuthorizationDecision(descriptor, runtimeContext, capabilityKind) {
  if (!RUNTIME_CONTEXTS.includes(runtimeContext)) return Object.freeze({ allowed: false, code: "unknown_runtime_context" });
  if (!descriptor.allowedRuntimes.includes(runtimeContext)) return Object.freeze({ allowed: false, code: "runtime_context_denied" });
  if (descriptor.commandClass === "public") {
    const expected = runtimeContext === "ephemeral-headless" ? "ephemeral-owner" : "session";
    return Object.freeze({ allowed: capabilityKind === expected, code: capabilityKind === expected ? "allow" : "capability_denied", expected });
  }
  if (descriptor.commandClass === "internal-test") {
    return Object.freeze({ allowed: capabilityKind === "internal-test", code: capabilityKind === "internal-test" ? "allow" : "capability_denied", expected: "internal-test" });
  }
  if (descriptor.commandClass === "legacy-worker") {
    return Object.freeze({ allowed: capabilityKind === "legacy-worker", code: capabilityKind === "legacy-worker" ? "allow" : "capability_denied", expected: "legacy-worker" });
  }
  return Object.freeze({ allowed: false, code: "command_class_denied" });
}
