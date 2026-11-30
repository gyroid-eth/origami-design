import { StoreError, assertPlainObject } from "../op_schema.mjs";
import { reduceDocumentCommand, validateDocumentIntegrity } from "./document.mjs";

export { validateDocumentIntegrity };

const REGISTRY = new Map(Object.entries({
  "org.origami.document.metadata.patch": { effect: "document", args: ["patch"] },
  "org.origami.document.parameters.set": { effect: "document", args: ["patch"] },
  "org.origami.edge.assignment.set": { effect: "document", args: ["edgeId", "assignment", "preconditionAssignment"] },
  "org.origami.geometry.vertex.move": { effect: "document", args: ["vertexId", "direction", "amount", "space", "preconditionPosition"] },
  "org.origami.constraint.anchor.set": { effect: "document", args: ["anchorId", "value"] },
  "org.origami.constraint.anchor.remove": { effect: "document", args: ["anchorId"] },
  "org.origami.constraint.thread.upsert": { effect: "document", args: ["threadId", "value"] },
  "org.origami.constraint.thread.delete": { effect: "document", args: ["threadId"] },
  "org.origami.topology.weldPair.upsert": { effect: "document", args: ["pairId", "value"] },
  "org.origami.topology.weldPair.delete": { effect: "document", args: ["pairId"] },
  "org.origami.topology.weld.apply": { effect: "document", args: ["directedPairs", "options"] },
  "org.origami.topology.areaWeld.apply": { effect: "document", args: ["payload"] },
  "org.origami.import.replace": {
    effect: "document",
    args: ["document", "candidateDocument", "externalArtifactPath", "sourceArtifact", "temporaryLease", "documentBlobRef", "sourceArtifactBlobRef"],
  },
  "org.origami.mo.candidate.accept": {
    effect: "document",
    args: ["document", "candidateDocument", "externalArtifactPath", "sourceArtifact", "temporaryLease", "documentBlobRef", "sourceArtifactBlobRef"],
  },
  "org.origami.mo.run.record": { effect: "lineage", args: ["manifestRef"] },
  "org.origami.analysis.run.record": { effect: "lineage", args: ["manifestRef"] },
}).map(([commandId, descriptor]) => [commandId, Object.freeze({
  effect: descriptor.effect,
  args: Object.freeze([...descriptor.args]),
})]));

// Compatibility inspection surface. Mutators are deliberately inert; authority
// decisions use the private REGISTRY above and cannot be changed by consumers.
const compatibilityEffects = new Map(Array.from(REGISTRY, ([commandId, descriptor]) => [commandId, descriptor.effect]));
export const COMMAND_EFFECTS = Object.freeze({
  get(commandId) { return compatibilityEffects.get(commandId); },
  has(commandId) { return compatibilityEffects.has(commandId); },
  entries() { return compatibilityEffects.entries(); },
  keys() { return compatibilityEffects.keys(); },
  values() { return compatibilityEffects.values(); },
  [Symbol.iterator]() { return compatibilityEffects[Symbol.iterator](); },
  set() { return COMMAND_EFFECTS; },
  delete() { return false; },
  clear() {},
});

export function hasReducer(commandId) {
  return REGISTRY.has(commandId);
}

export function commandEffect(commandId) {
  return REGISTRY.get(commandId)?.effect || null;
}

export function validateCommandArgs(commandId, args) {
  const descriptor = REGISTRY.get(commandId);
  if (!descriptor) throw new StoreError("unknown_reducer", `no reducer for ${commandId}`, 422, { commandId });
  assertPlainObject(args, "args");
  const allowed = new Set(descriptor.args);
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      throw new StoreError("unknown_args_field", `unknown args field for ${commandId}: ${key}`, 400, { commandId, field: key });
    }
  }
  return args;
}

export async function reduceCommand(commandId, args, current, context) {
  validateCommandArgs(commandId, args);
  const reduced = await reduceDocumentCommand(commandId, args, current, context);
  const expectedEffect = commandEffect(commandId);
  if (reduced?.effect !== expectedEffect) {
    throw new StoreError("reducer_effect_mismatch", `reducer effect for ${commandId} was ${reduced?.effect}; expected ${expectedEffect}`, 500, {
      commandId,
      expectedEffect,
      actualEffect: reduced?.effect,
    });
  }
  return reduced;
}
