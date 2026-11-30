import assert from "node:assert/strict";

import {
  SPLITTER_DRAG_THRESHOLD_PX,
  splitterDragMoved,
  splitterReleaseDecision,
} from "../webdemo/splitter_drag.mjs";

assert.equal(splitterDragMoved(100, 100), false);
assert.equal(splitterDragMoved(100, 100 + SPLITTER_DRAG_THRESHOLD_PX), false);
assert.equal(splitterDragMoved(100, 100 + SPLITTER_DRAG_THRESHOLD_PX + 0.01), true);

// Regression: the splitter hit-area may receive a click with no pointermove.
// Null live width used to satisfy `null < snapPx` and collapse the CP pane.
assert.equal(
  splitterReleaseDecision({ moved: false, size: null, snapPx: 160 }),
  "identity",
);
assert.equal(
  splitterReleaseDecision({ moved: false, size: 80, snapPx: 160 }),
  "identity",
);
assert.equal(
  splitterReleaseDecision({ moved: true, size: 80, snapPx: 160 }),
  "collapse-self",
);
assert.equal(
  splitterReleaseDecision({
    moved: true,
    size: 500,
    neighborSize: 120,
    snapPx: 160,
    allowNeighborCollapse: true,
  }),
  "collapse-neighbor",
);
assert.equal(
  splitterReleaseDecision({
    moved: true,
    size: 320,
    neighborSize: 500,
    snapPx: 160,
    allowNeighborCollapse: true,
  }),
  "persist",
);
assert.equal(
  splitterReleaseDecision({ moved: true, size: null, snapPx: 160 }),
  "invalid",
);

console.log("test_splitter_drag.mjs: ok");
