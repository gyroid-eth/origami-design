const DEG = Math.PI / 180.0;

function finiteProgress(value, fallback = 0) {
  const number = Number(value);
  const progress = Number.isFinite(number) ? number : Number(fallback);
  return Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
}

export function miuraZigzagRestMagRad(rhoAxialDeg, alphaDeg) {
  const rhoA = Math.abs(Number(rhoAxialDeg) || 0) * DEG;
  const alpha = (Number(alphaDeg) || 0) * DEG;
  return 2.0 * Math.atan(Math.tan(rhoA / 2.0) / Math.cos(alpha));
}

export function runtimeRestAngleForHinge(hinge, index, options = {}) {
  const progress = finiteProgress(options.progress, 0);
  const representation = options.representation || null;
  if (representation === "compliant") return Number(hinge.restAngle ?? hinge.rest_angle ?? 0);

  const family = Array.isArray(options.families) ? options.families[index] : null;
  const kind = String(hinge.kind || "");
  if (kind === "facet_bend" || family === "facet") return 0.0;

  const baseRest = Number(hinge.restAngle ?? hinge.rest_angle ?? 0);
  if (family === "zigzag") {
    const rhoAxialDeg = 178.0 * progress;
    const mag = miuraZigzagRestMagRad(rhoAxialDeg, Number(options.alphaDeg ?? 60.0));
    // baseRest already carries the canonical M/V sign (M < 0, V > 0).
    // The Miura compatibility relation changes only the magnitude; reversing
    // this sign makes every zigzag crease fold against its design assignment.
    return Math.sign(baseRest || 1) * mag;
  }
  return baseRest * progress;
}

export function runtimeRestAnglesForModel(template, options = {}) {
  return (template?.hinges || []).map((hinge, index) => runtimeRestAngleForHinge(hinge, index, options));
}
