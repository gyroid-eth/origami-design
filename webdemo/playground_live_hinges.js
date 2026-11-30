import { barStrains, hingeDiagnostics, modelFromCanonical } from "./solver.js";

const DEG = Math.PI / 180;

export function wrappedDegDiff(angleDeg, restDeg) {
  const angle = Number(angleDeg);
  const rest = Number(restDeg);
  if (!Number.isFinite(angle) || !Number.isFinite(rest)) return NaN;
  return Math.atan2(Math.sin((angle - rest) * DEG), Math.cos((angle - rest) * DEG)) / DEG;
}

function canonicalEdgeKey(edge) {
  if (!Array.isArray(edge) || edge.length < 2) return null;
  const a = Number(edge[0]);
  const b = Number(edge[1]);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
  return a < b ? `${a},${b}` : `${b},${a}`;
}

export function canonicalModelWithRuntimeRestSchedule(payloadOrModel, fallbackScale = 1) {
  const payload = payloadOrModel?.model ? payloadOrModel : { model: payloadOrModel };
  const source = payload?.model;
  if (!source || !Array.isArray(source.hinges)) return null;
  const currentState = payload.current_state || payload.currentState || {};
  const overrides = new Map();
  for (const row of currentState.hinges || []) {
    const key = row?.canonical_edge || row?.canonicalEdge || canonicalEdgeKey(row?.edge);
    if (!key) continue;
    const radians = row.rest_angle ?? row.restAngle;
    const degrees = row.rest_angle_deg ?? row.restDeg;
    const value = radians != null ? Number(radians) : Number(degrees) * DEG;
    if (Number.isFinite(value)) overrides.set(String(key), value);
  }
  const rawScale = currentState.rest_angle_scale
    ?? currentState.restAngleScale
    ?? currentState.fold_progress
    ?? currentState.foldProgress
    ?? payload.rest_angle_scale
    ?? payload.restAngleScale
    ?? fallbackScale;
  const scale = Number.isFinite(Number(rawScale)) ? Number(rawScale) : 1;
  return {
    ...source,
    hinges: source.hinges.map((hinge) => {
      const key = canonicalEdgeKey(hinge.edge);
      const override = key == null ? undefined : overrides.get(key);
      const designRestAngle = Number(
        hinge.design_rest_angle ?? hinge.designRestAngle ?? hinge.rest_angle ?? hinge.restAngle,
      );
      return {
        ...hinge,
        rest_angle: Number.isFinite(override)
          ? override
          : designRestAngle * scale,
      };
    }),
    metadata: {
      ...(source.metadata || {}),
      rest_angle_scale: scale,
      rest_angle_source: overrides.size ? "current_state_hinges" : "scaled_model_rest",
    },
  };
}

export function liveHingeRowsForPositions(state, positions, sourceModelOverride = null, options = {}) {
  const sourceModel = sourceModelOverride || state?.playgroundModel?.model;
  if (!sourceModel || !Array.isArray(sourceModel.hinges) || !positions || typeof positions.length !== "number") {
    return null;
  }
  const previous = Array.isArray(state?.hinges) ? state.hinges : [];
  const modelSource = state?.modelSource ?? state?.params?.modelSource;
  // The worker normalizes legacy sheet crease faces to the Python FOLD
  // convention before solving. Browser-side flip diagnostics deliberately
  // recompute theta from positions, but their flatFoldDoc source is the raw
  // pre-normalization JSON. Apply the same sheet-only ordering here so the
  // independent measurement uses the solver's signed-dihedral convention.
  // JSON/OS/compliant assets keep their serialized runtime convention.
  const diagnosticModel = sourceModel.positions0 instanceof Float64Array
    ? sourceModel
    : modelFromCanonical(sourceModel, { orientCreaseFaces: modelSource === "sheet" });
  const diagnostics = hingeDiagnostics(diagnosticModel, positions);
  return diagnostics.map((row, index) => {
    const old = previous[index] || {};
    const thetaDeg = Number(row.thetaDeg);
    const oldRestDeg = Number(old.restDeg);
    const restDeg = options.authoritativeSourceRest === true
      ? Number(row.restDeg)
      : Number.isFinite(oldRestDeg) ? oldRestDeg : Number(row.restDeg);
    const residualDeg = wrappedDegDiff(thetaDeg, restDeg);
    return {
      ...old,
      index: row.index,
      edge: row.edge,
      kind: row.kind,
      assignment: row.kind === "facet_bend" ? "F" : row.assignment,
      thetaDeg,
      restDeg,
      residualAbsDeg: Number.isFinite(residualDeg) ? Math.abs(residualDeg) : row.residualAbsDeg,
    };
  });
}

export function nodeHingeResidualRowsFromHinges(hinges, nodeCount) {
  const values = new Array(Math.max(0, Math.floor(Number(nodeCount) || 0))).fill(0);
  for (const row of hinges || []) {
    const edge = row?.edge;
    if (!Array.isArray(edge) || edge.length < 2) continue;
    const a = Number(edge[0]);
    const b = Number(edge[1]);
    const value = Number(row.residualAbsDeg);
    if (!Number.isFinite(value)) continue;
    if (Number.isInteger(a) && a >= 0 && a < values.length) values[a] = Math.max(values[a], value);
    if (Number.isInteger(b) && b >= 0 && b < values.length) values[b] = Math.max(values[b], value);
  }
  return values;
}

export function stateWithLiveHingeDiagnostics(state, positions, sourceModelOverride = null, options = {}) {
  const hinges = liveHingeRowsForPositions(state, positions, sourceModelOverride, options);
  if (!hinges) return { ...state, positions };
  const maxHingeStrain = hinges.reduce((acc, row) => Math.max(acc, Number(row.residualAbsDeg) || 0), 0);
  const maxCreaseResidual = hinges.reduce((acc, row) => (
    row.kind === "facet_bend" ? acc : Math.max(acc, Number(row.residualAbsDeg) || 0)
  ), 0);
  const maxFacetBend = hinges.reduce((acc, row) => (
    row.kind === "facet_bend" ? Math.max(acc, Number(row.residualAbsDeg) || 0) : acc
  ), 0);
  const nodeCount = Math.floor((positions?.length || 0) / 3);
  return {
    ...state,
    positions,
    hinges,
    maxFaceStrain: maxHingeStrain,
    maxCreaseResidual,
    maxFacetBend,
    maxHingeStrain,
    maxHingeResidualDeg: maxHingeStrain,
    nodeHingeResidualDeg: nodeHingeResidualRowsFromHinges(hinges, nodeCount),
  };
}

export function nodeAxialStrainRowsFromBars(model, strains) {
  const values = new Array(Math.max(0, Math.floor(Number(model?.nodeCount) || 0))).fill(0);
  (model?.bars || []).forEach((bar, index) => {
    const value = Math.abs(Number(strains?.[index]) || 0);
    if (Number.isInteger(bar.i) && bar.i >= 0 && bar.i < values.length) values[bar.i] = Math.max(values[bar.i], value);
    if (Number.isInteger(bar.j) && bar.j >= 0 && bar.j < values.length) values[bar.j] = Math.max(values[bar.j], value);
  });
  return values;
}

function liveBarRows(model, positions, strains) {
  const flat = Array.isArray(positions?.[0]) ? positions.flat().map(Number) : Array.from(positions || [], Number);
  return (model?.bars || []).map((bar, index) => {
    const dx = flat[3 * bar.j] - flat[3 * bar.i];
    const dy = flat[3 * bar.j + 1] - flat[3 * bar.i + 1];
    const dz = flat[3 * bar.j + 2] - flat[3 * bar.i + 2];
    return {
      kind: "axial_bar",
      index,
      edge: [bar.i, bar.j],
      length: Math.hypot(dx, dy, dz),
      restLength: Number(bar.length0),
      strain: Number(strains[index]) || 0,
      source: bar.source || null,
    };
  });
}

export function stateWithLiveStrainDiagnostics(state, positions, sourceModelOverride = null, options = {}) {
  const sourceModel = sourceModelOverride || state?.playgroundModel?.model;
  if (!sourceModel) return { ...state, positions };
  const model = sourceModel.positions0 instanceof Float64Array ? sourceModel : modelFromCanonical(sourceModel);
  const next = stateWithLiveHingeDiagnostics(state, positions, model, { authoritativeSourceRest: true });
  const strains = barStrains(model, positions);
  const nodeAxialStrain = nodeAxialStrainRowsFromBars(model, strains);
  const maxBarStrainFrac = strains.reduce((acc, value) => Math.max(acc, Math.abs(Number(value) || 0)), 0);
  const rmsBarStrain = Math.sqrt(strains.reduce((acc, value) => acc + (Number(value) || 0) ** 2, 0) / Math.max(strains.length, 1));
  const liveComponents = options.recomputeEnergy === true ? (() => {
    const axial = strains.reduce((sum, strain, index) => {
      const bar = model.bars[index];
      const extension = Number(strain) * Number(bar?.length0 || 0);
      return sum + 0.5 * Number(bar?.stiffness || 0) * extension * extension;
    }, 0);
    let crease = 0;
    let facetBend = 0;
    for (const [index, row] of (next.hinges || []).entries()) {
      const stiffness = Number(model.hinges[index]?.stiffness || 0);
      const residual = Number(row.residualAbsDeg || 0) * DEG;
      const value = 0.5 * stiffness * residual * residual;
      if (row.kind === "facet_bend") facetBend += value;
      else crease += value;
    }
    return { axial, crease, facet_bend: facetBend };
  })() : null;
  const liveEnergy = liveComponents
    ? liveComponents.axial + liveComponents.crease + liveComponents.facet_bend
    : null;
  return {
    ...next,
    ...(liveComponents ? { energy: liveEnergy, components: liveComponents } : {}),
    maxBarStrainPct: maxBarStrainFrac * 100,
    nodeAxialStrain,
    integrity: {
      ...(state?.integrity || {}),
      max_bar_strain: maxBarStrainFrac,
      rms_bar_strain: rmsBarStrain,
    },
    energyDiagnostics: {
      ...(state?.energyDiagnostics || {}),
      bars: liveBarRows(model, positions, strains),
      scrubRecomputed: true,
      ...(liveComponents ? {
        livePositionEnergy: {
          evaluator: options.energyEvaluator || "canonical-bar-hinge",
          coordinateSource: options.coordinateSource || "live-positions",
          energy: liveEnergy,
          components: liveComponents,
          replacedReportedEnergy: Number(state?.energy),
        },
      } : {}),
    },
  };
}
