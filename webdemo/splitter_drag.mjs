export const SPLITTER_DRAG_THRESHOLD_PX = 3;

export function splitterDragMoved(start, current, thresholdPx = SPLITTER_DRAG_THRESHOLD_PX) {
  const delta = Math.abs(Number(current) - Number(start));
  return Number.isFinite(delta) && delta > Math.max(0, Number(thresholdPx) || 0);
}

export function splitterReleaseDecision({
  moved,
  size,
  neighborSize = null,
  snapPx,
  allowNeighborCollapse = false,
} = {}) {
  if (!moved) return "identity";
  if (size == null || snapPx == null) return "invalid";
  const own = Number(size);
  const neighbor = Number(neighborSize);
  const snap = Number(snapPx);
  if (!Number.isFinite(own) || !Number.isFinite(snap) || snap <= 0) return "invalid";
  if (own < snap) return "collapse-self";
  if (allowNeighborCollapse && Number.isFinite(neighbor) && neighbor < snap) return "collapse-neighbor";
  return "persist";
}
