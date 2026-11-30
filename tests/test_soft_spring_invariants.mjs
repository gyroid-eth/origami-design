// test_soft_spring_invariants.mjs — adversarial invariant tests for the soft-spring
// (rubber-band seam closer) feature (webdemo/playground_soft_spring.js +
// webdemo/playground_worker.js softSpring* message handlers).
//
// Written by a reviewer separate from the implementers (JauntyBell=worker,
// AF=UI, PluckyTuring=module). Per CLAUDE.md 検証規律 #11: an implementer who only
// checks their own forward happy-path misses bugs that only show up on reverse /
// extreme / compound operations. These tests assert "must NOT do X", not "does Y",
// and are run against BOTH the pure module (fast, no worker) and the live worker
// via headless_session.mjs (the real regression surface — the documented restLength
// rebase bug lived entirely in the worker's softSpringAttach handler, not in the
// pure module).
//
// Run: node tests/test_soft_spring_invariants.mjs

import { readFile } from "node:fs/promises";
import {
  computeSoftSpringForces,
  createSoftSpringState,
  setSoftSpringPairs,
  attachSoftSprings,
  detachSoftSprings,
  getSpringState,
  softSpringPairDistances,
} from "../webdemo/playground_soft_spring.js";
import { createSession } from "../webdemo/headless_session.mjs";
import { deriveSeamWeldPairs } from "../webdemo/seam_derive.mjs";

const SOFT_SPRING_MODULE_URL = new URL("../webdemo/playground_soft_spring.js", import.meta.url);
const WATERBOMB_FIXTURE_URL = new URL("./fixtures/waterbomb_fold057_target.json", import.meta.url);
const TRI_PRISM_FIXTURE_URL = new URL("../webdemo/data/playground_tri_prism_3square.json", import.meta.url);
const WATERBOMB_SEAM_EDGE_IDS = [
  ["e_523", "e_488"],
  ["e_522", "e_489"],
  ["e_521", "e_490"],
  ["e_520", "e_491"],
  ["e_519", "e_492"],
  ["e_518", "e_493"],
  ["e_517", "e_494"],
];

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

function numericPositions(values) {
  return ArrayBuffer.isView(values) ? Array.from(values, Number) : (values || []).map(Number);
}

function nodeDistance(flatPositions, a, b) {
  const p = numericPositions(flatPositions);
  const dx = p[3 * a] - p[3 * b];
  const dy = p[3 * a + 1] - p[3 * b + 1];
  const dz = p[3 * a + 2] - p[3 * b + 2];
  return Math.hypot(dx, dy, dz);
}

function flattenRows(rows) {
  return rows.flatMap((row) => [Number(row[0]), Number(row[1]), Number(row[2] ?? 0)]);
}

function jointKey(nodes) {
  return nodes.map(Number).sort((a, b) => a - b).join(",");
}

function uiShapedFlippedPair() {
  // Same shape as playground.html::buildSoftSpringPairsFromEdgeIds: `edges` is
  // retained as metadata while `nodes` is the flip-aware weld correspondence.
  // The historical edges-first bug pulled 47<->37; the declared spring is 47<->128.
  return {
    id: "e_493<->e_517#flipped",
    edgeIds: ["e_493", "e_517"],
    edges: [[47, 116], [37, 128]],
    nodes: [47, 128],
    flipped: true,
    endpointIndex: 1,
    restLength: 0,
    targetLength: 0,
    stiffness: 1,
    maxForce: 200,
  };
}

function uiPairProbePositions() {
  const positions = Array(129 * 3).fill(0);
  const set = (node, x, y, z = 0) => positions.splice(3 * node, 3, x, y, z);
  set(47, 0, 0);
  set(128, 10, 0);
  set(37, 0, 100);
  set(116, 100, 100);
  return positions;
}

// ---------------------------------------------------------------------------
// Part A — pure module invariants (webdemo/playground_soft_spring.js, no worker)
// ---------------------------------------------------------------------------

function partA_oneSidedZeroForceWhenSlack() {
  console.log("\n[A1] one-sided: slack pair (length < effectiveRest) must produce EXACTLY zero force");
  // node0 at origin, node1 at distance 3 along x. restLength=10 (way beyond actual
  // gap), targetLength=0, contraction=0 => effectiveRest = restLength = 10.
  // extension = 3 - 10 = -7 < 0 => must be skipped entirely (no key in `out`).
  const positions = [0, 0, 0, 3, 0, 0];
  const pairs = [{ id: "slack", nodes: [0, 1], restLength: 10, targetLength: 0, stiffness: 5, maxForce: 500 }];
  const forces = computeSoftSpringForces({ pairs, positions, params: { attached: true, tension: 1, contraction: 0, allowCompression: false } });
  check(Object.keys(forces).length === 0, "slack pair contributes no force entries at all (not just zero-valued ones)");
}

function partA_exactZeroExtensionIsAlsoSkipped() {
  console.log("\n[A2] boundary: extension === 0 exactly (length === effectiveRest) must also be skipped (extension<=0, not <0)");
  const positions = [0, 0, 0, 5, 0, 0];
  const pairs = [{ id: "boundary", nodes: [0, 1], restLength: 5, targetLength: 5, stiffness: 5 }];
  const forces = computeSoftSpringForces({ pairs, positions, params: { attached: true, tension: 1, contraction: 0.5, allowCompression: false } });
  check(Object.keys(forces).length === 0, "exactly-at-rest pair produces no force (guards against a `< 0` vs `<= 0` off-by-one reintroducing a compression push)");
}

function partA_extensionProducesOppositePull() {
  console.log("\n[A3] sanity/control: an actually-extended pair DOES pull, symmetric and opposite on both nodes");
  const positions = [0, 0, 0, 10, 0, 0];
  const pairs = [{ id: "pull", nodes: [0, 1], restLength: 2, targetLength: 0, stiffness: 3, contraction: 0 }];
  const forces = computeSoftSpringForces({ pairs, positions, params: { attached: true, tension: 1, allowCompression: false } });
  check(forces["0"] && forces["1"], "both endpoints receive a force entry when extended");
  check(forces["0"][0] > 0, `node0 pulled toward node1 (+x): got ${forces["0"]?.[0]}`);
  check(forces["1"][0] < 0, `node1 pulled toward node0 (-x): got ${forces["1"]?.[0]}`);
  check(Math.abs(forces["0"][0] + forces["1"][0]) < 1e-9, "opposite forces are exactly equal in magnitude (no phantom net force)");
}

function partA_globallyDetachedMeansZeroForceRegardlessOfPairs() {
  console.log("\n[A4] params.attached===false must zero out ALL force regardless of individual pair state");
  const positions = [0, 0, 0, 10, 0, 0];
  const pairs = [{ id: "pull", nodes: [0, 1], restLength: 0, targetLength: 0, stiffness: 100 }];
  const forces = computeSoftSpringForces({ pairs, positions, params: { attached: false, tension: 1 } });
  check(Object.keys(forces).length === 0, "globally-detached params produce no force even for a pair that would otherwise pull hard");
}

function partA_restLengthNotRebasedWhenExplicitlyProvided() {
  console.log("\n[A5] setSoftSpringPairs must NOT recompute restLength for a pair that already carries one");
  const state0 = createSoftSpringState({ attached: false, params: { tension: 1, contraction: 0 } });
  // pair already has an explicit restLength=42; positions imply an actual distance of 3.
  // The module must preserve the explicit 42, not silently rebase it to 3.
  const positions = [0, 0, 0, 3, 0, 0];
  const pairs = [{ id: "explicit", nodes: [0, 1], restLength: 42 }];
  const next = setSoftSpringPairs(state0, pairs, positions);
  check(next.pairs[0].restLength === 42, `explicit restLength preserved (got ${next.pairs[0].restLength})`);
}

function partA_restLengthIsRebasedOnlyForFreshPairsMissingIt() {
  console.log("[A6] control: a pair WITHOUT restLength gets it computed from current positions (this is the intended fresh-pair path)");
  const state0 = createSoftSpringState({ attached: false, params: { tension: 1, contraction: 0 } });
  const positions = [0, 0, 0, 7, 0, 0];
  const pairs = [{ id: "fresh", nodes: [0, 1] }];
  const next = setSoftSpringPairs(state0, pairs, positions);
  check(Math.abs(next.pairs[0].restLength - 7) < 1e-9, `fresh pair restLength computed from current gap (got ${next.pairs[0].restLength})`);
}

function partA_contractionIsPureFunctionNoHysteresis() {
  console.log("\n[A7] effectiveRest computation must be a pure function of (restLength,targetLength,contraction) — no hidden path/history dependence");
  const positions = [0, 0, 0, 20, 0, 0];
  const pairs = [{ id: "c", nodes: [0, 1], restLength: 10, targetLength: 0 }];
  const forceAt = (contraction) => {
    const forces = computeSoftSpringForces({ pairs, positions, params: { attached: true, tension: 1, stiffness: 1, contraction, allowCompression: true } });
    return forces["0"]?.[0] ?? 0;
  };
  const sequence = [0, 0.5, 1.0, 0.5, 0.0].map(forceAt);
  check(Math.abs(sequence[1] - sequence[3]) < 1e-9, `contraction=0.5 gives the same force whether reached going up or coming back down (${sequence[1]} vs ${sequence[3]})`);
  check(Math.abs(sequence[0] - sequence[4]) < 1e-9, `contraction=0.0 gives the same force at the start and after a full 0->1->0 round trip (${sequence[0]} vs ${sequence[4]})`);
}

function partA_detachSetsAttachedFalseButDoesNotMutatePairGeometry() {
  console.log("\n[A8] detachSoftSprings must flip attached=false without corrupting pair geometry (restLength survives a detach/re-attach cycle)");
  let state = createSoftSpringState({ attached: false, params: { tension: 1, contraction: 0 } });
  state = setSoftSpringPairs(state, [{ id: "p", nodes: [0, 1], restLength: 15 }], null);
  state = attachSoftSprings(state, [0, 0, 0, 3, 0, 0]);
  check(state.attached === true, "attach sets attached=true");
  const detached = detachSoftSprings(state);
  check(detached.attached === false, "detach sets top-level attached=false");
  check(detached.pairs[0].attached === false, "detach sets each pair's attached=false too");
  check(detached.pairs[0].restLength === 15, "restLength is untouched by detach (15 survives)");
  const snapshot = getSpringState(detached);
  check(snapshot.attached === false, "getSpringState reflects detached state");
}

function partA_uiEdgesAndNodesUseDeclaredNodeAnchors() {
  console.log("\n[A9] UI-shaped edges+nodes pair: physical force and distance must use flip-aware nodes, never edge metadata");
  const pair = uiShapedFlippedPair();
  const positions = uiPairProbePositions();
  const forces = computeSoftSpringForces({
    pairs: [pair],
    positions,
    params: { attached: true, tension: 1, contraction: 1, allowCompression: false },
  });
  const forceNodes = Object.keys(forces).map(Number).sort((a, b) => a - b);
  check(JSON.stringify(forceNodes) === JSON.stringify([47, 128]), `force keys are exactly label nodes [47,128], got ${JSON.stringify(forceNodes)}`);
  check(!forces["37"] && !forces["116"], "flipped pair does not pull either edge-metadata diagonal node (37 or 116)");

  const [distance] = softSpringPairDistances({ pairs: [pair], positions });
  check(Math.abs(distance.length - nodeDistance(positions, 47, 128)) < 1.0e-12, `reported distance follows label nodes 47<->128 (${distance.length})`);
  check(Math.abs(distance.length - nodeDistance(positions, 47, 37)) > 1, "reported distance is not the historical unflipped 47<->37 diagonal");
}

async function partA_edgesFirstMutationIsKilled() {
  console.log("\n[A10] mutation guard: deliberately restoring edges-first resolution must fail the UI-anchor invariant");
  const source = await readFile(SOFT_SPRING_MODULE_URL, "utf8");
  const start = source.indexOf("function resolvedPair(pair, rows) {");
  const marker = "\n}\n\nfunction distanceBetweenAnchors";
  const endMarker = source.indexOf(marker, start);
  check(start >= 0 && endMarker > start, "mutation harness found the authoritative resolvedPair implementation");
  if (!(start >= 0 && endMarker > start)) return;
  const edgesFirst = `function resolvedPair(pair, rows) {
  const aRef = pairEndpoint(pair, 0);
  const bRef = pairEndpoint(pair, 1);
  return {
    anchorA: anchorFromRef(Array.isArray(aRef) ? aRef[0] : aRef, rows),
    anchorB: anchorFromRef(Array.isArray(bRef) ? bRef[0] : bRef, rows),
  };
}`;
  const mutantSource = source.slice(0, start) + edgesFirst + source.slice(endMarker + 2);
  const mutant = await import(`data:text/javascript;base64,${Buffer.from(mutantSource).toString("base64")}`);
  const mutantForces = mutant.computeSoftSpringForces({
    pairs: [uiShapedFlippedPair()],
    positions: uiPairProbePositions(),
    params: { attached: true, tension: 1, contraction: 1, allowCompression: false },
  });
  const mutantNodes = Object.keys(mutantForces).map(Number).sort((a, b) => a - b);
  check(JSON.stringify(mutantNodes) !== JSON.stringify([47, 128]), `edges-first mutant is killed: it pulls ${JSON.stringify(mutantNodes)}, not declared [47,128]`);
}

function partA_edgesOnlyStillUseMidpointFallback() {
  console.log("\n[A11] compatibility: edges-only pairs retain the historical edge-midpoint anchor fallback");
  const positions = [
    0, 0, 0,
    2, 0, 0,
    0, 4, 0,
    2, 4, 0,
  ];
  const pair = { id: "edges-only", edges: [[0, 1], [2, 3]], restLength: 0, targetLength: 0 };
  const [distance] = softSpringPairDistances({ pairs: [pair], positions });
  check(Math.abs(distance.length - 4) < 1.0e-12, `edges-only distance is midpoint-to-midpoint (4), got ${distance.length}`);
  const forces = computeSoftSpringForces({ pairs: [pair], positions, params: { attached: true, tension: 1 } });
  check(JSON.stringify(Object.keys(forces).map(Number).sort((a, b) => a - b)) === JSON.stringify([0, 1, 2, 3]), "midpoint fallback distributes force across both nodes of both edges");
}

function partA_outOfRangeDistanceWarnsAndContinues() {
  console.log("\n[A12] observability: one stale out-of-range pair becomes length=null + warning without hiding valid pairs");
  const distances = softSpringPairDistances({
    pairs: [
      { id: "stale", nodes: [0, 4] },
      { id: "valid", nodes: [0, 1] },
    ],
    positions: [0, 0, 0, 3, 4, 0],
  });
  check(distances.length === 2, "distance observability returns one row per pair after an out-of-range reference");
  check(distances[0].length === null, "stale pair length is null");
  check(distances[0].warning?.code === "SOFT_SPRING_NODE_OUT_OF_RANGE", `stale pair carries a structured warning (${JSON.stringify(distances[0].warning)})`);
  check(distances[0].warning?.nodeIndex === 4, "warning identifies the invalid node index");
  check(Math.abs(distances[1].length - 5) < 1.0e-12, `valid pair after the stale pair is still measured (${distances[1].length})`);
  check(distances[1].warning === null, "valid pair has no warning");
}

const partATests = [
  partA_oneSidedZeroForceWhenSlack,
  partA_exactZeroExtensionIsAlsoSkipped,
  partA_extensionProducesOppositePull,
  partA_globallyDetachedMeansZeroForceRegardlessOfPairs,
  partA_restLengthNotRebasedWhenExplicitlyProvided,
  partA_restLengthIsRebasedOnlyForFreshPairsMissingIt,
  partA_contractionIsPureFunctionNoHysteresis,
  partA_detachSetsAttachedFalseButDoesNotMutatePairGeometry,
  partA_uiEdgesAndNodesUseDeclaredNodeAnchors,
  partA_edgesFirstMutationIsKilled,
  partA_edgesOnlyStillUseMidpointFallback,
  partA_outOfRangeDistanceWarnsAndContinues,
];

console.log("=== Part A: pure module invariants (playground_soft_spring.js) ===");
for (const test of partATests) {
  // eslint-disable-next-line no-await-in-loop
  await test();
}

// ---------------------------------------------------------------------------
// Part B — live worker integration invariants (via headless_session.mjs)
// This is the real regression surface: the documented "one-sided-pull bug fix"
// (restLength preserved across re-attach) lives in playground_worker.js's
// softSpringAttach handler, NOT in the pure module.
// ---------------------------------------------------------------------------

async function partB_restLengthSurvivesReattach() {
  console.log("\n[B1] worker regression guard: re-issuing softSpringAttach with the same pair id must NOT rebase restLength to the (already-contracted) current gap");
  const session = await createSession();
  try {
    await session.loadSheet(0.3);
    const pairSpec = [{ id: "seam", nodes: [0, 15], targetLength: 0, stiffness: 1, maxForce: 200 }];

    const attach1 = await session.send({ type: "softSpringAttach", pairs: pairSpec, tension: 1 });
    const restLength0 = attach1.softSpring?.pairs?.[0]?.restLength;
    check(Number.isFinite(restLength0) && restLength0 > 0, `initial attach captures a positive restLength (got ${restLength0})`);

    // Reel in with a real contraction so the gap actually shrinks before the re-attach.
    const contracted = await session.send({ type: "softSpringSetContraction", contraction: 0.6 });
    const gapAfterContraction = contracted.softSpring?.pairs?.[0]?.currentLength;
    check(Number.isFinite(gapAfterContraction), `contracted gap is observable (got ${gapAfterContraction})`);
    check(gapAfterContraction < restLength0, `contraction actually shrank the gap below the original restLength (${gapAfterContraction} < ${restLength0})`);

    // Re-issue attach exactly as the UI does on every subsequent UI action
    // (see playground.html attachSoftSprings() -> worker.postMessage softSpringAttach).
    const attach2 = await session.send({ type: "softSpringAttach", pairs: pairSpec, tension: 1 });
    const restLength1 = attach2.softSpring?.pairs?.[0]?.restLength;
    check(restLength1 === restLength0, `restLength unchanged across re-attach (${restLength1} === ${restLength0}), NOT rebased to the shrunk gap (${gapAfterContraction})`);
  } finally {
    await session.close();
  }
}

async function partB_slackPairDoesNotPushGapOpen() {
  console.log("\n[B2] worker: a slack pair (restLength far beyond actual gap) must not move nodes at all, in contrast to a taut pulling pair over the same step count");
  const stepsToRun = 6;
  const iterationsPerStep = 8;

  const slackSession = await createSession();
  const pullSession = await createSession();
  try {
    const slackLoaded = await slackSession.loadSheet(0.3);
    const pullLoaded = await pullSession.loadSheet(0.3);
    // Baseline BEFORE any spring is attached (attach() itself runs a relax step
    // with the spring already active, so sampling currentLength from the attach
    // reply — not the pre-attach state — would hide however much pulling already
    // happened inside that very first step).
    const slackGap0 = nodeDistance(slackLoaded.positions, 0, 15);
    const pullGap0 = nodeDistance(pullLoaded.positions, 0, 15);
    check(Math.abs(slackGap0 - pullGap0) < 1e-6, `sanity: both sessions start from the same pre-attach geometry (${slackGap0} vs ${pullGap0})`);

    await slackSession.send({
      type: "softSpringAttach",
      pairs: [{ id: "slack", nodes: [0, 15], restLength: 999, targetLength: 0, stiffness: 5, maxForce: 500 }],
      tension: 1,
    });
    await pullSession.send({
      type: "softSpringAttach",
      pairs: [{ id: "pull", nodes: [0, 15], restLength: 0, targetLength: 0, stiffness: 5, maxForce: 500 }],
      tension: 1,
    });

    let slackGapN = slackGap0;
    let pullGapN = pullGap0;
    for (let i = 0; i < stepsToRun; i += 1) {
      const slackState = await slackSession.step(iterationsPerStep);
      const pullState = await pullSession.step(iterationsPerStep);
      slackGapN = slackState.softSpring.pairs[0].currentLength;
      pullGapN = pullState.softSpring.pairs[0].currentLength;
    }

    const slackDrift = Math.abs(slackGapN - slackGap0);
    const pullShrink = pullGap0 - pullGapN;
    check(pullShrink > 0.05 * pullGap0, `control: the taut pulling pair actually shrinks the gap materially relative to the pre-attach baseline over ${stepsToRun} steps (shrank by ${pullShrink}, from ${pullGap0} to ${pullGapN})`);
    check(slackDrift < 0.05 * pullShrink || slackDrift < 1e-3, `slack pair drifts far less than the pulling control relative to the same pre-attach baseline (slack drift ${slackDrift} vs pulling shrink ${pullShrink}) — one-sided spring is not silently pushing`);
  } finally {
    await slackSession.close();
    await pullSession.close();
  }
}

// B3 was originally a single "contraction round trip is path-independent"
// test. 2026-07-07 (Shuto/CoralOstwald): JauntyBell's ② crease-hold changes
// the soft spring's relax step so a plain path-independence assertion no
// longer applies universally — but the exact shape of ② turned out to differ
// from what was first assumed. Timeline (kept for whoever reads this next):
//   1. First assumed ② was a "ratchet" that holds the fold shut even when the
//      spring's pull (contraction) is loosened afterward (tension staying
//      firm). Wrote a ratchet-monotonicity assert for that.
//   2. Measured it directly (contraction-only loosen, tension=1 held firm):
//      reopenedGap climbed back to ~70% of the original open gap
//      (openGap=4.233 -> closedGap=0.669 -> reopenedGap=2.989, 2026-07-07).
//   3. CoralOstwald confirmed with Shuto: ② does NOT hold on loosen — it only
//      suppresses springback WHILE closing (per-step follow of the current
//      dihedral tracks both directions, i.e. it floats with contraction, it
//      doesn't latch). "② = ratchet" was the wrong assumption, not a bug in
//      this test or in ②. A true "stays held after loosening" ratchet is a
//      SEPARATE, not-yet-decided feature (freeze-on-full-close or weld) that
//      Shuto is still evaluating.
//
// So the ratchet-monotonicity assert is PARKED (measured, logged, but not a
// pass/fail gate) until that separate feature is scoped. B3's only hard
// assertion for now is determinism: crease-hold makes the spring genuinely
// stateful (order/history-dependent), so the one invariant regardless of
// design churn above is that the SAME input sequence must always produce the
// SAME result — no hidden nondeterminism smuggled in alongside the new
// per-step statefulness.

async function creaseHoldRoundTrip(session) {
  await session.send({
    type: "softSpringAttach",
    pairs: [{ id: "hold", nodes: [0, 15], targetLength: 0, stiffness: 2, maxForce: 300 }],
    tension: 1,
    contraction: 0,
  });
  const openState = await session.step(4);
  const openGap = openState.softSpring.pairs[0].currentLength;

  // Close the seam.
  for (const c of [0.3, 0.6, 1.0]) {
    await session.send({ type: "softSpringSetContraction", contraction: c });
    await session.step(10);
  }
  const closedState = await session.step(4);
  const closedGap = closedState.softSpring.pairs[0].currentLength;

  // Loosen the spring's PULL (contraction back to 0) while keeping the thread
  // attached (tension stays firm, >0). Per CoralOstwald/Shuto's semantics,
  // crease-hold is gated on tension>0 — softSpringActive requires
  // tension>0 (see SOFT_SPRING_HOOK in playground_worker.js), so it is ONLY
  // this contraction-only loosening (thread still attached) that should stay
  // held. Dropping tension to 0 fully detaches the thread (uncommitted;
  // persistence is via weld) and is EXPECTED to let the fold reopen — that is
  // a separate, correct behavior, not tested here.
  await session.send({ type: "softSpringSetContraction", contraction: 0 });
  const reopenedState = await session.step(20);
  const reopenedGap = reopenedState.softSpring.pairs[0].currentLength;

  return { openGap, closedGap, reopenedGap };
}

async function partB_creaseHoldDeterminism() {
  console.log("\n[B3] worker: crease-hold determinism — replaying the identical attach/close/loosen sequence from a fresh session must always reproduce the same result. (Ratchet-monotonicity — 'does loosening reopen the seam?' — is measured and logged below but is NOT asserted: ② turns out not to hold on loosening by design (measured 2026-07-07: reopenedGap climbs back to ~70% of openGap even with tension kept firm and only contraction loosened). A true post-close hold is a separate, not-yet-scoped feature; see block comment above.)");
  const session = await createSession();
  let result;
  try {
    await session.loadSheet(0.3);
    result = await creaseHoldRoundTrip(session);
  } finally {
    await session.close();
  }
  console.log(`  openGap=${result.openGap.toFixed(3)} closedGap=${result.closedGap.toFixed(3)} reopenedGap(after contraction-only loosen, tension held firm)=${result.reopenedGap.toFixed(3)} [measured, not asserted]`);

  // Determinism: replaying the identical input sequence from a fresh
  // session must reproduce the same result. This is the only hard gate B3
  // enforces right now.
  const repeatSession = await createSession();
  let repeat;
  try {
    await repeatSession.loadSheet(0.3);
    repeat = await creaseHoldRoundTrip(repeatSession);
  } finally {
    await repeatSession.close();
  }
  check(
    Math.abs(repeat.closedGap - result.closedGap) < 1.0e-9 && Math.abs(repeat.reopenedGap - result.reopenedGap) < 1.0e-9,
    `determinism: replaying the identical attach/close/loosen sequence from a fresh session reproduces the same closedGap (${result.closedGap} vs ${repeat.closedGap}) and reopenedGap (${result.reopenedGap} vs ${repeat.reopenedGap}) — crease-hold's statefulness must not mean nondeterminism`,
  );
}

async function partB_detachRemovesForceAndNullsObservability() {
  console.log("\n[B4] worker: detach must (a) stop pulling and (b) report maxGap/meanGap as null, not 0");
  const session = await createSession();
  try {
    await session.loadSheet(0.3);
    await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "d", nodes: [0, 15], restLength: 0, targetLength: 0, stiffness: 5, maxForce: 500 }],
      tension: 1,
    });
    let state = null;
    for (let i = 0; i < 4; i += 1) state = await session.step(8);

    const detachState = await session.send({ type: "softSpringDetach" });
    check(detachState.softSpring.attached === false, "attached flips to false on detach");
    check(detachState.softSpring.maxGap === null, `maxGap is null after detach (not 0): got ${detachState.softSpring.maxGap}`);
    check(detachState.softSpring.meanGap === null, `meanGap is null after detach (not 0): got ${detachState.softSpring.meanGap}`);

    // NOTE: once detached, the sheet's OWN elastic energy (axial/crease/facet
    // springs, not the soft spring) is free to relax the seam back toward its
    // natural rest gap — that is EXPECTED and is not evidence of a leftover
    // spring force. The actual invariant under test is narrower: detach must
    // not cause the gap to keep SHRINKING (a continued shrink would mean an
    // artificial pulling force is still being applied after "detach").
    let stateAfter = null;
    for (let i = 0; i < 4; i += 1) stateAfter = await session.step(8);
    const gapAfterDetach = nodeDistance(stateAfter.positions, 0, 15);
    const gapAtDetach = nodeDistance(state.positions, 0, 15);
    check(
      gapAfterDetach >= gapAtDetach - 1.0e-6,
      `gap does not shrink further after detach (gap at detach ${gapAtDetach}, ${4} steps later ${gapAfterDetach} — a decrease here would mean the spring is still pulling)`,
    );
  } finally {
    await session.close();
  }
}

async function partB_foldChangeDoesNotSilentlyDetach() {
  console.log("\n[B5] worker: changing fold progress while a spring is attached must NOT silently detach it");
  const session = await createSession();
  try {
    await session.loadSheet(0.3);
    const attach = await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "f", nodes: [0, 15], targetLength: 0, stiffness: 1 }],
      tension: 1,
    });
    check(attach.softSpring.attached === true, "attached immediately after attach");

    const rebuilt = await session.rebuild(0.3, { preservePositions: true });
    check(rebuilt.softSpring.attached === true, `attached survives a fold-progress change to 0.3 (got attached=${rebuilt.softSpring.attached})`);
    check(rebuilt.softSpring.pairs.length > 0, "spring pairs are not dropped by a fold-progress change");

    const explicitGet = await session.send({ type: "softSpringGetState" });
    check(explicitGet.softSpring.attached === true, "explicit softSpringGetState confirms attached=true post-fold-change (not just the rebuild reply)");
  } finally {
    await session.close();
  }
}

async function partB_observabilityShape() {
  console.log("\n[B6] worker: getSpringState observability shape — attached bool, numeric params, per-pair currentLength, top-level maxGap/meanGap");
  const session = await createSession();
  try {
    await session.loadSheet(0.3);
    const attach = await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "shape", nodes: [0, 15], targetLength: 0, stiffness: 1 }],
      tension: 1,
      contraction: 0.4,
    });
    const ss = attach.softSpring;
    check(typeof ss.attached === "boolean", "softSpring.attached is a boolean");
    check(Number.isFinite(Number(ss.params?.contraction)), "softSpring.params.contraction is numeric");
    check(Number.isFinite(Number(ss.params?.tension)), "softSpring.params.tension is numeric");
    check(Array.isArray(ss.pairs) && ss.pairs.length === 1, "softSpring.pairs is an array with the one attached pair");
    check(Number.isFinite(Number(ss.pairs[0].currentLength)), "pair.currentLength is numeric");
    check(Number.isFinite(Number(ss.maxGap)) && Number.isFinite(Number(ss.meanGap)), "top-level maxGap/meanGap are numeric while attached");
  } finally {
    await session.close();
  }
}

async function partB_zeroTensionMeansNoForceEvenWhileAttached() {
  console.log("\n[B7] adversarial: tension=0 while attached=true must still produce zero pulling (tension is a hard gate, not just a scale factor that rounds down)");
  const session = await createSession();
  try {
    await session.loadSheet(0.3);
    const attach = await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "zt", nodes: [0, 15], restLength: 0, targetLength: 0, stiffness: 50, maxForce: 1000 }],
      tension: 0,
    });
    const gap0 = attach.softSpring.pairs[0].currentLength;
    let state = attach;
    for (let i = 0; i < 4; i += 1) state = await session.step(8);
    const gapN = state.softSpring.pairs[0].currentLength;
    check(Math.abs(gapN - gap0) < 0.05 * Math.max(gap0, 1e-6), `tension=0 pair does not pull despite a very stiff, fully-contracted spec (gap ${gap0} -> ${gapN})`);
  } finally {
    await session.close();
  }
}

async function partB_reusedIdWithDifferentNodesMustNotInheritStaleRestLength() {
  console.log("\n[B8] ADVERSARIAL FINDING: re-attaching with the SAME pair id but DIFFERENT node endpoints must get a FRESH restLength, not the previous (structurally unrelated) pair's restLength");
  // playground_worker.js's softSpringAttach re-attach fix (existingRestLengthById)
  // keys purely on `pair.id` and blindly carries the recorded restLength forward
  // whenever the incoming pair spec omits restLength — it never checks that the
  // incoming pair still refers to the same node/edge endpoints. If a caller (UI
  // or, per this project's UI<->API parity principle, a twin-command-channel
  // script) reuses an id for a structurally different pair, the new pair silently
  // inherits an unrelated distance as its "rest" baseline.
  const session = await createSession();
  try {
    await session.loadSheet(0.3);
    const first = await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "seam", nodes: [0, 15], targetLength: 0, stiffness: 1 }],
      tension: 1,
    });
    const firstRestLength = first.softSpring.pairs[0].restLength;

    // Re-attach with the SAME id, but a completely different (much shorter) node pair.
    const second = await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "seam", nodes: [0, 3], targetLength: 0, stiffness: 1 }],
      tension: 1,
    });
    const secondRestLength = second.softSpring.pairs[0].restLength;
    const secondActualGap = second.softSpring.pairs[0].currentLength;

    check(
      Math.abs(secondRestLength - secondActualGap) < 1.0e-6,
      `reused-id pair with different nodes gets its restLength freshly computed from ITS OWN current gap (${secondActualGap}), not inherited from the old pair's restLength (${firstRestLength}) — got restLength=${secondRestLength}`,
    );
  } finally {
    await session.close();
  }
}

async function partB_uiPairObservabilityAndPassthroughDedup() {
  console.log("\n[B9] worker: UI edges+nodes pairs use node-distance observability and duplicate shared joints collapse to one spring");
  const session = await createSession();
  try {
    await session.loadSheet(0.3);
    const pair = {
      id: "ui-a",
      edges: [[1, 2], [3, 4]],
      nodes: [0, 15],
      flipped: true,
      endpointIndex: 0,
      targetLength: 0,
      stiffness: 1,
    };
    const attached = await session.send({
      type: "softSpringAttach",
      pairs: [pair, { ...pair, id: "ui-b", nodes: [15, 0], endpointIndex: 1 }],
      tension: 0,
      contraction: 0,
      iterations: 0,
    });
    const expectedLength = nodeDistance(attached.positions, 0, 15);
    check(attached.softSpring.pairs.length === 1, `reversed duplicate [15,0] is deduplicated by unordered resolved node pair (count=${attached.softSpring.pairs.length})`);
    check(JSON.stringify(attached.softSpring.pairs[0].nodes) === JSON.stringify([0, 15]), `first UI declaration owns the shared joint metadata (${JSON.stringify(attached.softSpring.pairs[0].nodes)})`);
    check(Math.abs(attached.softSpring.pairs[0].currentLength - expectedLength) < 1.0e-9, `getSpringState currentLength equals label-nodes distance (${attached.softSpring.pairs[0].currentLength} vs ${expectedLength})`);
  } finally {
    await session.close();
  }
}

async function partB_outOfRangeObservabilityDoesNotKillSnapshot() {
  console.log("\n[B10] worker defense: stale node references warn with currentLength=null but snapshot/postState stays alive");
  const payload = JSON.parse(await readFile(TRI_PRISM_FIXTURE_URL, "utf8"));
  const session = await createSession();
  try {
    await session.loadDocument(payload, { iterationsPerStep: 1 });
    const state = await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "stale-observer", nodes: [10, 12], restLength: 1, targetLength: 0 }],
      tension: 0,
      iterations: 1,
    });
    check(state.positions.length === payload.model.node_count * 3, "worker returned a complete model snapshot despite the stale pair");
    check(state.softSpring.attached === true, "defense test actually retains the deliberately stale attached state");
    check(state.softSpring.pairs[0].currentLength === null, "stale worker pair reports currentLength=null");
    check(state.softSpring.warnings?.length === 1, `worker exposes exactly one loud warning (${JSON.stringify(state.softSpring.warnings)})`);
    check(state.softSpring.warnings?.[0]?.pairId === "stale-observer", "warning identifies the stale pair");
    check(state.softSpring.warnings?.[0]?.code === "SOFT_SPRING_NODE_OUT_OF_RANGE", "worker warning retains the machine-readable range code");
  } finally {
    await session.close();
  }
}

async function partB_modelReplacementResetsSoftSpringState() {
  console.log("\n[B11] worker model scope: loadModel and loaded->sheet replacement reset attached springs before snapshot");
  const payload = JSON.parse(await readFile(TRI_PRISM_FIXTURE_URL, "utf8"));
  const session = await createSession();
  try {
    await session.loadSheet(0.3);
    const attachedOnSheet = await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "old-sheet-pair", nodes: [10, 12], targetLength: 0 }],
      tension: 0,
      iterations: 1,
    });
    check(attachedOnSheet.softSpring.attached === true && attachedOnSheet.softSpring.pairs.length === 1, "precondition: spring is attached to the 16-node sheet");

    const loaded = await session.loadDocument(payload, { iterationsPerStep: 1 });
    check(loaded.positions.length === payload.model.node_count * 3, "loadModel with fewer nodes still posts its new-model snapshot");
    check(loaded.softSpring.attached === false, "loadModel resets attached=false before its first snapshot");
    check(loaded.softSpring.pairs.length === 0, "loadModel drops all model-scoped spring pairs");
    check(loaded.softSpring.warnings?.length === 0, "successful loadModel reset has no stale-node warning");

    const attachedOnDocument = await session.send({
      type: "softSpringAttach",
      pairs: [{ id: "old-document-pair", nodes: [0, 7], targetLength: 0 }],
      tension: 0,
      iterations: 1,
    });
    check(attachedOnDocument.softSpring.attached === true, "precondition: a new spring can attach to the loaded document");
    const sheet = await session.loadSheet(0.3, { iterationsPerStep: 1 });
    check(sheet.softSpring.attached === false, "loaded-document to generated-sheet replacement resets attached=false");
    check(sheet.softSpring.pairs.length === 0, "loaded-document to generated-sheet replacement drops old document pairs");
    check(sheet.softSpring.warnings?.length === 0, "sheet replacement snapshot has no stale-node warning");
  } finally {
    await session.close();
  }
}

async function partB_waterbombUiPathClosesEveryDeclaredEndpointCleanly() {
  console.log("\n[B12] waterbomb fixture E2E: declare UI-shaped pairs -> attach -> contraction ramp 0..1 closes every endpoint with low bar strain");
  const payload = JSON.parse(await readFile(WATERBOMB_FIXTURE_URL, "utf8"));
  const seedPositions = flattenRows(payload.current_state.positions);
  const edgesById = new Map(payload.edges.map((edge) => [edge.id, edge.canonical.map(Number)]));
  const declaredPairs = WATERBOMB_SEAM_EDGE_IDS.flatMap(([idA, idB]) => {
    const edgeA = edgesById.get(idA);
    const edgeB = edgesById.get(idB);
    if (!edgeA || !edgeB) throw new Error(`waterbomb fixture is missing ${idA} or ${idB}`);
    return deriveSeamWeldPairs(edgeA, edgeB, seedPositions).map((nodes, endpointIndex) => ({
      id: `${idA}<->${idB}#${endpointIndex}`,
      edgeIds: [idA, idB],
      edges: [edgeA.slice(), edgeB.slice()],
      nodes: nodes.map(Number),
      flipped: nodes[1] === edgeB[1 - endpointIndex],
      endpointIndex,
      targetLength: 0,
      stiffness: 1,
      maxForce: 200,
    }));
  });
  const uniqueDeclared = Array.from(new Map(declaredPairs.map((pair) => [jointKey(pair.nodes), pair])).values());
  check(declaredPairs.some((pair) => pair.flipped), "waterbomb UI-shaped fixture includes flipped=true endpoint rows");
  check(uniqueDeclared.length < declaredPairs.length, `fixture contains shared joints that require dedup (${declaredPairs.length} declarations -> ${uniqueDeclared.length} physical joints)`);

  const session = await createSession();
  try {
    await session.loadDocument(payload, {
      foldPercent: payload.fold_progress,
      foldProgress: payload.fold_progress,
      iterationsPerStep: 24,
    });
    let state = await session.send({
      type: "softSpringAttach",
      seedPositions,
      pairs: declaredPairs,
      tension: 0,
      contraction: 0,
      iterations: 1,
    });
    check(state.softSpring.pairs.length === uniqueDeclared.length, `worker registers exactly one spring per physical shared joint (${state.softSpring.pairs.length})`);

    const samples = [];
    const sample = (contraction, current) => {
      const gaps = new Map(uniqueDeclared.map((pair) => [jointKey(pair.nodes), nodeDistance(current.positions, pair.nodes[0], pair.nodes[1])]));
      samples.push({ contraction, gaps, maxGap: Math.max(...gaps.values()), maxBarStrainPct: Number(current.maxBarStrainPct) });
    };
    sample(0, state);
    await session.send({ type: "softSpringSetTension", tension: 1, iterations: 24 });
    for (const contraction of Array.from({ length: 10 }, (_, index) => (index + 1) / 10)) {
      state = await session.send({ type: "softSpringSetContraction", contraction, iterations: 24 });
      for (let settle = 0; settle < 10; settle += 1) state = await session.step(24);
      sample(contraction, state);
    }
    // Keep the fully contracted string attached while the bars shed the last
    // transient strain.  This is still the c=1 state, not a detach/weld shortcut.
    for (let settle = 0; settle < 60; settle += 1) state = await session.step(24);
    samples.pop();
    sample(1, state);

    for (let i = 1; i < samples.length; i += 1) {
      check(
        samples[i].maxGap <= samples[i - 1].maxGap + 1.0e-6 * Math.max(1, samples[i - 1].maxGap),
        `maximum declared endpoint gap is monotone at contraction ${samples[i].contraction}: ${samples[i - 1].maxGap.toFixed(6)} -> ${samples[i].maxGap.toFixed(6)}`,
      );
    }
    const milestoneSamples = samples.filter((row) => row.contraction === 0 || row.contraction === 0.5 || row.contraction === 1);
    for (const pair of uniqueDeclared) {
      const key = jointKey(pair.nodes);
      for (let i = 1; i < milestoneSamples.length; i += 1) {
        const previous = milestoneSamples[i - 1].gaps.get(key);
        const current = milestoneSamples[i].gaps.get(key);
        check(current <= previous + 1.0e-6 * Math.max(1, previous), `${key} gap is monotone across ramp milestone c=${milestoneSamples[i].contraction}: ${previous.toFixed(6)} -> ${current.toFixed(6)}`);
      }
    }

    const final = samples.at(-1);
    const observedByJoint = new Map(state.softSpring.pairs.map((pair) => [jointKey(pair.nodes), pair]));
    for (const pair of uniqueDeclared) {
      const key = jointKey(pair.nodes);
      const observed = observedByJoint.get(key);
      check(Boolean(observed), `getSpringState retains declared joint ${key}`);
      if (observed) {
        check(Math.abs(observed.currentLength - final.gaps.get(key)) < 1.0e-6, `${key} currentLength equals its label-nodes distance (${observed.currentLength})`);
      }
    }
    check(final.maxGap < 2, `all declared waterbomb endpoint gaps close below 2 model units (max=${final.maxGap.toFixed(6)})`);
    check(final.maxBarStrainPct < 5, `waterbomb contraction remains within a few percent bar strain (maxBarStrainPct=${final.maxBarStrainPct.toFixed(6)}%)`);
    console.log(`  waterbomb ramp: ${samples.map((row) => `c=${row.contraction.toFixed(1)} maxGap=${row.maxGap.toFixed(4)} strain=${row.maxBarStrainPct.toFixed(3)}%`).join(" | ")}`);
  } finally {
    await session.close();
  }
}

const partBTests = [
  partB_restLengthSurvivesReattach,
  partB_slackPairDoesNotPushGapOpen,
  partB_creaseHoldDeterminism,
  partB_detachRemovesForceAndNullsObservability,
  partB_foldChangeDoesNotSilentlyDetach,
  partB_observabilityShape,
  partB_zeroTensionMeansNoForceEvenWhileAttached,
  partB_reusedIdWithDifferentNodesMustNotInheritStaleRestLength,
  partB_uiPairObservabilityAndPassthroughDedup,
  partB_outOfRangeObservabilityDoesNotKillSnapshot,
  partB_modelReplacementResetsSoftSpringState,
  partB_waterbombUiPathClosesEveryDeclaredEndpointCleanly,
];

console.log("\n=== Part B: live worker integration invariants (headless_session.mjs) ===");
for (const test of partBTests) {
  // eslint-disable-next-line no-await-in-loop
  await test();
}

console.log(`\n${checks} checks run, ${failures} failed.`);
if (failures > 0) {
  console.error(`\n[soft-spring-invariants] ${failures} INVARIANT VIOLATION(S) FOUND — see ✗ FAIL lines above.`);
  process.exit(1);
}
console.log("[soft-spring-invariants] all invariants held.");
