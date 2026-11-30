// Canonical browser/headless -> solver-worker request protocol.
//
// Every request must declare both its semantic effect and its settle-latch policy.
// There is deliberately no default: an unregistered request throws before it can
// reach the worker, so adding a handler without classifying it cannot silently
// reset (or preserve) quiescence.

export const WORKER_MESSAGE_EFFECT = Object.freeze({
  MUTATION: "mutation",
  RELAXATION: "relaxation",
  OBSERVATION: "observation",
});

const DESCRIPTORS = {
  loadModel: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  rebuild: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  liveFoldPreview: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  liveFoldStep: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  commitRuntimeFoldState: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  editEdge: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  undoEdit: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  redoEdit: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  reset: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  setAnchors: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  setGpuFoldForceCpu: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  drag: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  release: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  softSpringAttach: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  softSpringDetach: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  softSpringSetTension: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  softSpringSetContraction: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  softSpringNudge: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],
  foldWeldClose: [WORKER_MESSAGE_EFFECT.MUTATION, "clear"],

  // A normal relaxation step advances positions, but it must preserve the
  // stable-frame accumulator: clearing it before every step would make the
  // consecutive-frame settle detector impossible to satisfy.
  step: [WORKER_MESSAGE_EFFECT.RELAXATION, "preserve"],

  checkSelfIntersections: [WORKER_MESSAGE_EFFECT.OBSERVATION, "preserve"],
  softSpringGetState: [WORKER_MESSAGE_EFFECT.OBSERVATION, "preserve"],
  exportDocument: [WORKER_MESSAGE_EFFECT.OBSERVATION, "preserve"],
  sampleEnergyCurve: [WORKER_MESSAGE_EFFECT.OBSERVATION, "preserve"],
  foldWeldGapPreview: [WORKER_MESSAGE_EFFECT.OBSERVATION, "preserve"],
  snapshot: [WORKER_MESSAGE_EFFECT.OBSERVATION, "preserve"],
};

const EFFECTS = new Set(Object.values(WORKER_MESSAGE_EFFECT));
const SETTLE_POLICIES = new Set(["clear", "preserve"]);

export const WORKER_MESSAGE_PROTOCOL = Object.freeze(Object.fromEntries(
  Object.entries(DESCRIPTORS).map(([type, [effect, settle]]) => [type, Object.freeze({ effect, settle })]),
));

export const WORKER_MESSAGE_TYPES = Object.freeze(Object.keys(WORKER_MESSAGE_PROTOCOL));

export function assertWorkerMessageProtocol() {
  for (const [type, descriptor] of Object.entries(WORKER_MESSAGE_PROTOCOL)) {
    if (!type || !EFFECTS.has(descriptor.effect) || !SETTLE_POLICIES.has(descriptor.settle)) {
      throw new Error(`invalid worker message classification for ${type || "(empty)"}`);
    }
    if (descriptor.effect === WORKER_MESSAGE_EFFECT.MUTATION && descriptor.settle !== "clear") {
      throw new Error(`state-changing worker message ${type} must clear settled`);
    }
    if (descriptor.effect === WORKER_MESSAGE_EFFECT.OBSERVATION && descriptor.settle !== "preserve") {
      throw new Error(`read-only worker message ${type} must preserve settled`);
    }
  }
  return true;
}

export function assertWorkerMessageHandlerCoverage(handledTypes) {
  const handled = [...new Set(Array.from(handledTypes || [], String))].sort();
  const classified = [...WORKER_MESSAGE_TYPES].sort();
  if (handled.length !== classified.length || handled.some((type, index) => type !== classified[index])) {
    const missingHandlers = classified.filter((type) => !handled.includes(type));
    const unclassifiedHandlers = handled.filter((type) => !classified.includes(type));
    throw new Error(`worker message protocol/handler mismatch: ${JSON.stringify({ missingHandlers, unclassifiedHandlers })}`);
  }
  return true;
}

export function workerMessageDescriptor(type) {
  const descriptor = WORKER_MESSAGE_PROTOCOL[type];
  if (!descriptor) throw new Error(`unclassified worker message type: ${String(type)}`);
  return descriptor;
}

export function workerMessageClearsSettled(type) {
  return workerMessageDescriptor(type).settle === "clear";
}

// Evaluate the registry as the module loads. This catches malformed or internally
// inconsistent classifications during application startup, before a Worker exists.
assertWorkerMessageProtocol();
