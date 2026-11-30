// test_weld_force_neutral.mjs — adversarial invariant: "weld must be a
// force-neutral operation" (§4-1), written by a reviewer separate from the
// implementer (JauntyBell), per CLAUDE.md 検証規律 #11.
//
// Background (the bug this guards against): the waterbomb cylinder collapsed
// the instant a weld's result was loaded — 5.3x overfold at the seam. Root
// cause: `playground_worker.js` validates one artifact (`closedModel` +
// `closedRelax.positions`, whose energy is checked ~0 before shipping — see
// the `closedFoldedEnergy > closedFoldedEnergyTol` gate around L2196) but
// SHIPS a different artifact: `weldedPayloadModel` (`closedModel` run through
// `runtimeModelWithFoldWeldSeamTargets()`, which overwrites the SEAM hinges'
// `restAngle` with the raw fold-doc design target, e.g. -180deg) paired with
// the SAME positions. Those positions were only ever proven force-neutral
// under closedModel's original (embedding-consistent) rest angles — not under
// the seam-overridden ones actually serialized into `weldedPayload.model`
// (see `weldedPayloadFromClosedModel`, whose `closedModel` PARAMETER is
// actually `weldedPayloadModel` at the call site — a shadowing trap that
// hides the artifact swap). So the thing the browser loads has a big
// residual baked in at the seam, the instant it's opened — never mind
// relaxing it.
//
// This test measures the invariant directly on the SHIPPED artifact
// (`stageB.weldedPayload.model`), not the validated one, using the same
// `hingeDiagnostics`/`components` functions the worker itself uses (imported
// read-only from solver.js — the single source of truth for dihedral sign
// convention, so this test can't disagree with the worker on what "theta" or
// "residual" mean). Written read-only against playground.html /
// playground_worker.js / playground_soft_spring.js / solver.js (no edits) and
// the read-only fixtures.
//
// STATUS (2026-07-07, confirmed with CoralOstwald): JauntyBell's fix (a') was
// already present in the shared working tree by the time this test ran, so
// it PASSES today rather than failing-then-passing in the usual TDD order.
// To prove this isn't a vacuous/tautological pass (both sides of the
// comparison trivially agreeing because they're both derived the same way),
// this file includes a NEGATIVE CONTROL: it synthesizes the OLD buggy
// artifact (seam hinge rest forced to -180deg, matching the original
// collapse) from the same shipped model and asserts the SAME invariant DOES
// fail against it. That negative control is the actual "does this test have
// teeth" proof — see the NEGATIVE CONTROL block below.
//
// Run: node tests/test_weld_force_neutral.mjs

import { readFile } from "node:fs/promises";
import { createSession } from "../webdemo/headless_session.mjs";
import { hingeDiagnostics, components, modelFromCanonical } from "../webdemo/solver.js";

const FIXTURE_PATH = new URL("./fixtures/waterbomb_2026-07-07T15-15-10-154Z.json", import.meta.url);

// The 14 individual boundary seam edges (both chains), read from the fixture
// itself (not hardcoded from a different fixture) to avoid transcription
// drift — see SEAM_EDGE_IDS below, resolved to canonical node pairs at load.
const SEAM_EDGE_IDS = [
  "e_523", "e_522", "e_521", "e_520", "e_519", "e_518", "e_517",
  "e_488", "e_489", "e_490", "e_491", "e_492", "e_493", "e_494",
];

const FORCE_NEUTRAL_RESIDUAL_TOL_DEG = 2.0;
const FORCE_NEUTRAL_ENERGY_REL_TOL = 0.05; // 5% relative, floor handled separately

let failures = 0;
let checks = 0;

function check(condition, message) {
  checks += 1;
  if (!condition) {
    failures += 1;
    console.error(`  ✗ FAIL: ${message}`);
  } else {
    console.log(`  ✓ ${message}`);
  }
}

function flattenRows(rows) {
  const flat = new Float64Array(rows.length * 3);
  rows.forEach((row, i) => {
    flat[3 * i] = Number(row[0]);
    flat[3 * i + 1] = Number(row[1]);
    flat[3 * i + 2] = Number(row[2] ?? 0);
  });
  return flat;
}

function edgeKey(a, b) {
  const x = Number(a);
  const y = Number(b);
  return x < y ? `${x},${y}` : `${y},${x}`;
}

// hingeDiagnostics() output keyed by canonical edge — robust to any
// reordering between the validated (stageB.hinges) and shipped
// (weldedPayload.model.hinges) hinge lists (they SHOULD be index-aligned
// since weldedPayloadModel is built by mapping closedModel.hinges 1:1, but
// keying by edge avoids relying on that being true forever).
function keyedByEdge(rows) {
  const map = new Map();
  for (const row of rows) {
    const [a, b] = row.edge;
    map.set(edgeKey(a, b), row);
  }
  return map;
}

function totalEnergy(model, positions) {
  const c = components(model, positions);
  return c.axial + c.crease + c.facet_bend;
}

// Negative control (#6 positive/negative control requirement, CoralOstwald
// 2026-07-07): synthesize the OLD buggy artifact by cloning a known-good
// shipped model and forcibly overwriting the seam hinges' restAngle to
// -180deg (radians), exactly what `runtimeModelWithFoldWeldSeamTargets` used
// to bake in before JauntyBell's a' fix. Running the SAME invariant against
// this synthetic model must FAIL (large seam residual) — proving this test
// actually has teeth, rather than just tautologically agreeing with itself.
//
// NOTE: components()/hingeDiagnostics() disagree on whether they normalize a
// raw (snake_case) serialized model — hingeDiagnostics() does
// (`modelFromCanonical` fallback), components() does NOT (it assumes an
// already-normalized camelCase model with faceA/faceB/restAngle). So this
// helper normalizes FIRST via modelFromCanonical(), then mutates the
// normalized (camelCase) hinge list — safe to feed to either function.
const DEG_TO_RAD = Math.PI / 180;

function injectSeamRestAngleBug(rawModel, seamKeySet, targetDeg = -180) {
  const normalized = modelFromCanonical(rawModel);
  return {
    ...normalized,
    hinges: normalized.hinges.map((hinge) => {
      const [a, b] = hinge.edge;
      const key = edgeKey(a, b);
      if (!seamKeySet.has(key)) return { ...hinge };
      return { ...hinge, restAngle: targetDeg * DEG_TO_RAD };
    }),
  };
}

async function main() {
  console.log("=== Adversarial invariant: weld must be force-neutral (measured on the SHIPPED payload) ===");
  const payload = JSON.parse(await readFile(FIXTURE_PATH, "utf8"));
  const edgesById = new Map(payload.edges.map((edge) => [edge.id, edge]));
  const seamNodePairs = SEAM_EDGE_IDS.map((id) => {
    const edge = edgesById.get(id);
    if (!edge) throw new Error(`fixture is missing declared seam edge ${id}`);
    return edge.canonical.map(Number);
  });
  console.log(`loaded fixture: ${payload.name}, fold_progress=${payload.fold_progress}, ${payload.model.node_count} nodes, ${seamNodePairs.length} seam boundary edges`);

  const liveFoldedRows = payload.current_state.positions.map((row) => [Number(row[0]), Number(row[1]), Number(row[2] ?? 0)]);

  const session = await createSession();
  let stageA;
  let stageB;
  try {
    await session.loadDocument(payload, {
      foldPercent: payload.fold_progress,
      foldProgress: payload.fold_progress,
      iterationsPerStep: 8,
    });

    ({ stageA, stageB } = await session.foldWeldClose({
      weldEdges: seamNodePairs,
      seedFrac: 0.1,
      embedding: "folded",
      hingeRest: "embedding",
      params: { foldProgress: payload.fold_progress, foldPercent: payload.fold_progress },
      liveFoldedPositions: flattenRows(liveFoldedRows),
    }));
  } finally {
    await session.close();
  }

  console.log(`\nstageA seamMaxGap=${Number(stageA.seamMaxGap).toFixed(4)}  stageB energy(validated closedModel)=${Number(stageB.energy).toExponential(3)}  stageB.weldedPayload present=${Boolean(stageB.weldedPayload)}`);
  check(Boolean(stageB.weldedPayload), "stageB carries a weldedPayload (the artifact the browser would actually load)");
  if (!stageB.weldedPayload) {
    console.log(`\n${checks} checks run, ${failures} failed.`);
    process.exitCode = failures > 0 ? 1 : 0;
    return;
  }

  // --- The core comparison: VALIDATED artifact (stageB.hinges, computed from
  // closedModel + closedRelax.positions — the thing that passed the
  // pre-ship sanity gate) vs SHIPPED artifact (weldedPayload.model +
  // weldedPayload.model.positions0 — the thing that actually gets loaded).
  //
  // Per CoralOstwald/JauntyBell (2026-07-07, field names now confirmed):
  // weldedPayload exposes top-level `hingeResiduals` (array of
  // `{edge_key, thetaDeg, restDeg, residualDeg}`, edge_key = modelEdgeKey()'s
  // plain "a,b" string — same convention as this file's edgeKey()) and
  // `totalEnergy` (number), BOTH computed inside weldedPayloadFromClosedModel
  // using ITS OWN local `closedModel`/`closedPositions` params — which, at
  // the actual call site, are bound to `weldedPayloadModel`/`closedRelax.positions`
  // (see the block comment at the top of this file re: the shadowing trap).
  // So once wired, this field DOES reflect the shipped/overridden model's
  // residuals (it does not hide the bug) — it's the single source of truth
  // to align to. If it hasn't landed yet in the running worker, fall back to
  // hand-computing the same thing via hingeDiagnostics()/components() on
  // weldedPayload.model directly (still measuring the shipped artifact,
  // just not through JauntyBell's dedicated field yet).
  const validatedByEdge = keyedByEdge(stageB.hinges.map((h) => ({ edge: h.edge, residualAbsDeg: h.residualAbsDeg, restDeg: h.restDeg, thetaDeg: h.thetaDeg })));
  const shippedModel = stageB.weldedPayload.model;
  const shippedPositions = shippedModel.positions0; // hingeDiagnostics/components flatten nested rows internally

  // seamKeySet: the ACTUAL post-weld canonical edge keys for the seam hinges.
  // This is NOT the same as the pre-weld seamNodePairs indices! foldWeldClose
  // merges each side-A node with its corresponding side-B node (UnionFind via
  // weldPairs), which changes node numbering (node_count here dropped from
  // 195 to 187). Mapping pre-weld node indices through
  // weldedPayload.model.original_to_canonical is required to find the actual
  // seam hinge edges in the OUTPUT model's hinge list — using the raw
  // pre-weld indices directly would silently match nothing (or the wrong
  // edges), making every "is this a seam hinge?" check downstream vacuous.
  // (Caught via the negative control below: without this fix, the injected
  // -180deg bug never showed up because it was never actually applied to any
  // real hinge in the model.)
  const o2c = stageB.weldedPayload.model.original_to_canonical;
  const seamKeySet = new Set(seamNodePairs.map(([a, b]) => edgeKey(o2c[a], o2c[b])));
  console.log(`seam hinges post-weld (mapped through original_to_canonical): ${Array.from(seamKeySet).join(" | ")}`);

  const hasHingeResidualsField = Array.isArray(stageB.weldedPayload.hingeResiduals);
  console.log(`\nweldedPayload.hingeResiduals field present: ${hasHingeResidualsField} (${hasHingeResidualsField ? "using it as the source of truth" : "not landed yet — falling back to hand-computed hingeDiagnostics(weldedPayload.model, ...)"})`);
  const shippedByEdge = hasHingeResidualsField
    ? new Map(stageB.weldedPayload.hingeResiduals.map((row) => [String(row.edge_key), {
      residualAbsDeg: Math.abs(Number(row.residualDeg)),
      restDeg: Number(row.restDeg),
      thetaDeg: Number(row.thetaDeg),
    }]))
    : keyedByEdge(hingeDiagnostics(shippedModel, shippedPositions));

  console.log("\n[per-hinge residual: validated (pre-ship) vs shipped (weldedPayload)]");
  let maxDelta = 0;
  let maxDeltaEdge = null;
  let maxSeamDelta = 0;
  let maxInteriorDelta = 0;
  const rows = [];
  for (const [key, validated] of validatedByEdge) {
    const shipped = shippedByEdge.get(key);
    if (!shipped) continue;
    const delta = Math.abs(shipped.residualAbsDeg - validated.residualAbsDeg);
    const isSeam = seamKeySet.has(key);
    rows.push({ key, validated: validated.residualAbsDeg, shipped: shipped.residualAbsDeg, delta, isSeam });
    if (delta > maxDelta) { maxDelta = delta; maxDeltaEdge = key; }
    if (isSeam) maxSeamDelta = Math.max(maxSeamDelta, delta);
    else maxInteriorDelta = Math.max(maxInteriorDelta, delta);
  }
  rows.sort((a, b) => b.delta - a.delta);
  for (const row of rows.slice(0, 10)) {
    console.log(`  edge ${row.key}${row.isSeam ? " [SEAM]" : ""}: validated residual=${row.validated.toFixed(2)}deg  shipped residual=${row.shipped.toFixed(2)}deg  delta=${row.delta.toFixed(2)}deg`);
  }
  console.log(`  matched ${rows.length} hinges. max delta overall=${maxDelta.toFixed(2)}deg (edge ${maxDeltaEdge}). max SEAM delta=${maxSeamDelta.toFixed(2)}deg. max non-seam(interior) delta=${maxInteriorDelta.toFixed(2)}deg.`);

  // --- Force-neutrality assertions.
  check(
    maxDelta <= FORCE_NEUTRAL_RESIDUAL_TOL_DEG,
    `ACCEPTANCE: weld is force-neutral — every hinge's residual is unchanged (within ${FORCE_NEUTRAL_RESIDUAL_TOL_DEG}deg) between the validated artifact and the shipped payload — got max delta ${maxDelta.toFixed(2)}deg at edge ${maxDeltaEdge}`,
  );
  check(
    maxSeamDelta <= FORCE_NEUTRAL_RESIDUAL_TOL_DEG,
    `ACCEPTANCE (seam-specific): the seam hinges in particular do not get a residual spike from shipping — got max seam delta ${maxSeamDelta.toFixed(2)}deg (interior max delta for comparison: ${maxInteriorDelta.toFixed(2)}deg)`,
  );

  // --- Strengthened check (CoralOstwald 2026-07-07): the two checks above
  // compare validated-vs-shipped, but BOTH currently derive from closedModel
  // (JauntyBell's a' fix landed — see negative control below for proof this
  // isn't a tautology), so a "delta≈0" alone doesn't prove the shipped
  // payload is ACTUALLY force-neutral in absolute terms — it only proves the
  // two sides agree with each other, which they'd trivially do if BOTH sides
  // were computed identically wrong. Assert the shipped payload's own
  // ABSOLUTE residual is small, independent of any comparison to the
  // validated side.
  const shippedAbsMaxResidual = Math.max(...Array.from(shippedByEdge.values(), (row) => row.residualAbsDeg));
  console.log(`  shipped payload's own absolute max residual (independent of the validated-side comparison) = ${shippedAbsMaxResidual.toFixed(2)}deg`);
  check(
    shippedAbsMaxResidual <= FORCE_NEUTRAL_RESIDUAL_TOL_DEG,
    `ACCEPTANCE (absolute, not just relative-to-validated): shipped payload's own hinge residuals are small in absolute terms — max ${shippedAbsMaxResidual.toFixed(2)}deg (tol ${FORCE_NEUTRAL_RESIDUAL_TOL_DEG}deg)`,
  );

  // --- Energy: validated (stageB.energy, near-zero per the pre-ship sanity
  // gate) vs shipped. Prefer weldedPayload.totalEnergy (JauntyBell's
  // confirmed field, computed on the actual shipped model) if present,
  // else fall back to hand-computing it ourselves on weldedPayload.model.
  const hasTotalEnergyField = Number.isFinite(Number(stageB.weldedPayload.totalEnergy));
  console.log(`\nweldedPayload.totalEnergy field present: ${hasTotalEnergyField} (${hasTotalEnergyField ? "using it" : "not landed yet — hand-computing via components(weldedPayload.model, ...)"})`);
  const shippedEnergy = hasTotalEnergyField
    ? Number(stageB.weldedPayload.totalEnergy)
    : totalEnergy(modelFromCanonical(shippedModel), shippedPositions); // components() needs a normalized (camelCase) model, unlike hingeDiagnostics()
  const validatedEnergy = Number(stageB.energy);
  console.log(`[energy] validated (pre-ship)=${validatedEnergy.toExponential(3)}  shipped (weldedPayload)=${shippedEnergy.toExponential(3)}`);
  const energyFloor = 1.0e-6;
  const energyOk = shippedEnergy <= Math.max(energyFloor, validatedEnergy + FORCE_NEUTRAL_ENERGY_REL_TOL * Math.max(Math.abs(validatedEnergy), energyFloor))
    || shippedEnergy <= 1.0; // absolute floor: a genuinely tiny shipped energy always passes regardless of the (near-zero) validated baseline's own noise
  check(
    energyOk,
    `ACCEPTANCE: shipped payload's own static energy is not inflated relative to the validated artifact — validated=${validatedEnergy.toExponential(3)}, shipped=${shippedEnergy.toExponential(3)}`,
  );

  // =========================================================================
  // NEGATIVE CONTROL (#6, CoralOstwald 2026-07-07): prove this invariant has
  // teeth by re-running the SAME absolute-residual/energy checks against a
  // synthetic payload with the OLD bug (seam rest forced to -180deg) injected.
  // This must FAIL — if it doesn't, the invariant above is vacuous (it would
  // pass even on the known-bad artifact) rather than actually detecting the
  // force-neutrality violation.
  // =========================================================================
  console.log("\n[NEGATIVE CONTROL] injecting the old bug (seam hinge rest forced to -180deg) into a clone of the shipped model — the SAME invariant must now FAIL");
  const buggyModel = injectSeamRestAngleBug(shippedModel, seamKeySet, -180);
  const buggyDiagnostics = hingeDiagnostics(buggyModel, shippedPositions); // SAME positions — only rest_angle changed
  const buggyByEdge = keyedByEdge(buggyDiagnostics);
  const buggyAbsMaxResidual = Math.max(...Array.from(buggyByEdge.values(), (row) => row.residualAbsDeg));
  let buggyMaxSeamResidual = 0;
  for (const [key, row] of buggyByEdge) {
    if (seamKeySet.has(key)) buggyMaxSeamResidual = Math.max(buggyMaxSeamResidual, row.residualAbsDeg);
  }
  const buggyEnergy = totalEnergy(buggyModel, shippedPositions);
  console.log(`  negative control: max seam residual=${buggyMaxSeamResidual.toFixed(2)}deg, max residual overall=${buggyAbsMaxResidual.toFixed(2)}deg, energy=${buggyEnergy.toExponential(3)} (validated baseline was ${validatedEnergy.toExponential(3)})`);
  check(
    buggyMaxSeamResidual > 100,
    `NEGATIVE CONTROL: injecting the old -180deg seam-rest bug produces a large seam residual spike (>100deg, matching the reported "146deg-class" collapse magnitude) — got ${buggyMaxSeamResidual.toFixed(2)}deg. This proves the absolute-residual assertion above would have caught the original bug (it is not a tautology).`,
  );
  check(
    buggyEnergy > Math.max(1.0, validatedEnergy * 10),
    `NEGATIVE CONTROL: the same injected bug also inflates static energy far above the validated baseline (validated=${validatedEnergy.toExponential(3)}, buggy=${buggyEnergy.toExponential(3)}) — proves the energy assertion has teeth too.`,
  );

  // =========================================================================
  // §4-3 adversarial reverse/compound checks
  // =========================================================================

  // --- Reverse-path double-check: load the SHIPPED weldedPayload into a
  // fresh session exactly as a browser would (loadDocument), and confirm the
  // worker's OWN live diagnostics (via the normal load path, not our
  // hand-called hingeDiagnostics) independently reproduce the same result.
  // This guards against "my direct hingeDiagnostics call agrees with the
  // hingeResiduals field, but the REAL loadDocument path disagrees with both"
  // (e.g. rebuildDocumentModel/loadPlaygroundPayload re-deriving hinge rest
  // angles differently than the pre-serialized model.hinges blob does).
  //
  // CONTROL (important): this fixture is itself captured "moments before
  // collapse" (its OWN pre-weld current_state already reports
  // max_face_strain_deg=53.1 — already elevated). So a fresh reload of ANY
  // version of it (welded or not) settling somewhere non-trivial is NOT by
  // itself evidence of a weld-specific bug — reloading the UN-welded
  // fixture the same way must also be measured, so this check isolates
  // weld-attributable degradation rather than this fixture's pre-existing
  // marginal stability.
  console.log("\n[adversarial: reverse] loading the shipped weldedPayload fresh (as a browser would) vs. reloading the UN-welded fixture the same way (control) — isolates weld-attributable degradation from this fixture's own pre-existing near-collapse state");
  async function reloadAndMeasure(payloadToLoad, foldPercent) {
    const s = await createSession();
    let state;
    try {
      state = await s.loadDocument(payloadToLoad, {
        foldPercent,
        foldProgress: foldPercent,
        iterationsPerStep: 1, // requested minimum; the worker's own iteration floor still applies
      });
    } finally {
      await s.close();
    }
    const byEdge = keyedByEdge(state.hinges || []);
    let maxSeam = 0;
    let maxInterior = 0;
    for (const [key, row] of byEdge) {
      const isSeam = seamKeySet.has(key);
      if (isSeam) maxSeam = Math.max(maxSeam, row.residualAbsDeg);
      else maxInterior = Math.max(maxInterior, row.residualAbsDeg);
    }
    return { maxSeam, maxInterior, energy: Number(state.energy), maxFaceStrain: Number(state.maxFaceStrain) };
  }
  const weldedReload = await reloadAndMeasure(stageB.weldedPayload, stageB.weldedPayload.default_progress ?? payload.fold_progress);
  const controlReload = await reloadAndMeasure(payload, payload.fold_progress);
  console.log(`  welded reload:   max SEAM residual=${weldedReload.maxSeam.toFixed(2)}deg, max interior residual=${weldedReload.maxInterior.toFixed(2)}deg, energy=${weldedReload.energy.toExponential(3)}, maxFaceStrain=${weldedReload.maxFaceStrain.toFixed(2)}`);
  console.log(`  control reload (un-welded, same fixture, same reload path): max residual=${Math.max(controlReload.maxSeam, controlReload.maxInterior).toFixed(2)}deg, energy=${controlReload.energy.toExponential(3)}, maxFaceStrain=${controlReload.maxFaceStrain.toFixed(2)}`);
  const seamVsControlRatio = weldedReload.maxSeam / Math.max(controlReload.maxFaceStrain, 1.0e-6);
  check(
    weldedReload.maxSeam <= controlReload.maxFaceStrain * 1.5 + FORCE_NEUTRAL_RESIDUAL_TOL_DEG,
    `ADVERSARIAL (independent load path, control-adjusted): the welded reload's seam residual (${weldedReload.maxSeam.toFixed(2)}deg) is not disproportionately worse than this fixture's own pre-existing instability baseline (control maxFaceStrain=${controlReload.maxFaceStrain.toFixed(2)}deg, ratio=${seamVsControlRatio.toFixed(2)}x) — i.e. the weld itself isn't ADDING a distinct collapse on top of the fixture's already-marginal state`,
  );

  // --- Compound: fold further after the (broken) weld and see whether the
  // seam stays synchronized with the interior, or blows up disproportionately
  // as folding continues.
  console.log("\n[adversarial: compound] advancing fold progress further after weld — does the seam stay synchronized with the interior?");
  const advanceSession = await createSession();
  let advancedState;
  try {
    await advanceSession.loadDocument(stageB.weldedPayload, {
      foldPercent: stageB.weldedPayload.default_progress ?? payload.fold_progress,
      foldProgress: stageB.weldedPayload.default_progress ?? payload.fold_progress,
      iterationsPerStep: 8,
    });
    const nextFp = Math.min(1, (stageB.weldedPayload.default_progress ?? payload.fold_progress) + 0.1);
    // NOTE: session.rebuild() forces `source: "sheet"` (it's built for the
    // parametric Miura generator) — calling it on an imported document would
    // silently discard the loaded model and rebuild a trivial default sheet
    // instead, making this check measure garbage. applyParams() sends
    // `source: "mechanics"`, which merges the new foldProgress onto the
    // already-loaded imported document instead of replacing it.
    advancedState = await advanceSession.applyParams(
      { foldPercent: nextFp, foldProgress: nextFp },
      { preservePositions: true },
    );
  } finally {
    await advanceSession.close();
  }
  const advancedByEdge = keyedByEdge(advancedState.hinges || []);
  let advancedMaxSeamResidual = 0;
  let advancedMaxInteriorResidual = 0;
  for (const [key, row] of advancedByEdge) {
    const isSeam = seamKeySet.has(key);
    if (isSeam) advancedMaxSeamResidual = Math.max(advancedMaxSeamResidual, row.residualAbsDeg);
    else advancedMaxInteriorResidual = Math.max(advancedMaxInteriorResidual, row.residualAbsDeg);
  }
  console.log(`  after advancing fold further: max SEAM residual=${advancedMaxSeamResidual.toFixed(2)}deg, max interior residual=${advancedMaxInteriorResidual.toFixed(2)}deg, maxFaceStrain=${Number(advancedState.maxFaceStrain).toFixed(2)}`);
  const seamToInteriorRatio = advancedMaxSeamResidual / Math.max(advancedMaxInteriorResidual, 1.0e-6);
  check(
    seamToInteriorRatio <= 3,
    `ADVERSARIAL (compound fold-further): seam residual stays proportionate to interior residual as folding continues (no isolated seam blow-up) — seam=${advancedMaxSeamResidual.toFixed(2)}deg, interior=${advancedMaxInteriorResidual.toFixed(2)}deg, ratio=${seamToInteriorRatio.toFixed(2)}x (threshold 3x)`,
  );
}

await main();

console.log(`\n${checks} checks run, ${failures} failed.`);
if (failures > 0) {
  console.error(`\n[weld-force-neutral] ${failures} invariant violation(s) found. EXPECTED until JauntyBell's fix (a') lands — see values above.`);
  process.exit(1);
}
console.log("[weld-force-neutral] weld is force-neutral: all invariants held.");
