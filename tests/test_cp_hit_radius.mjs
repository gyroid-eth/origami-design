import assert from "node:assert/strict";
import {
  adaptiveNodeHitRadius,
  canonicalEdgeId,
  canonicalNodeId,
  hitCreasePattern,
} from "../webdemo/playground_selection.js";

// Measured triPerfTess projection at the parity viewport: the first drive edge
// is 21.4 CSS px long. Pointer events preserve its fractional midpoint, but the
// follow-up click event rounds to integer client coordinates and lands 9.97 px
// from one endpoint. A fixed 10 px vertex halo therefore made the edge
// practically unselectable even though hover correctly reported the edge.
const denseSpan = 21.4;
const denseNodeRadius = adaptiveNodeHitRadius(10, denseSpan);
const denseNodes = [
  { id: canonicalNodeId(0), point: [0, 0], radius: denseNodeRadius },
  { id: canonicalNodeId(1), point: [denseSpan, 0], radius: denseNodeRadius },
];
const denseEdges = [
  { id: canonicalEdgeId([0, 1]), points: [[0, 0], [denseSpan, 0]] },
];

assert.ok(denseNodeRadius < 10);
assert.deepEqual(
  hitCreasePattern([9.97, 0], denseNodes, denseEdges, [], { nodeRadius: 10, edgeRadius: 4 }),
  { id: canonicalEdgeId([0, 1]), type: "edge" },
);
assert.deepEqual(
  hitCreasePattern([2, 0], denseNodes, denseEdges, [], { nodeRadius: 10, edgeRadius: 4 }),
  { id: canonicalNodeId(0), type: "vertex" },
);
assert.equal(adaptiveNodeHitRadius(10, 100), 10, "sparse CP vertices must retain the normal hit radius");

console.log("test_cp_hit_radius.mjs: ok");
