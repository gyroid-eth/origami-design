// test_seam_derive.mjs — folded-proximity weld_pair derivation (foldWeldClose v2).
// Owner: B-session (NobleMaxwell). Gates the parent-required property: the result
// is decided by FOLDED proximity, not edge orientation — so an orientation-flipped
// selection still yields the correct (un-twisted) weld pairs.

import { deriveSeamWeldPairs, deriveSeamWeldPairsChain, deriveSeamWeldPairsFromEdges } from "../webdemo/seam_derive.mjs";

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
}
function eqPairs(actual, expected) {
  // compare as a set of unordered node-pairs
  const norm = (pairs) => pairs.map((p) => [Number(p[0]), Number(p[1])].sort((a, b) => a - b).join(",")).sort().join("|");
  return norm(actual) === norm(expected);
}

const h = Math.sqrt(3) / 2;
// tri_prism_3square folded embedding (from triPrism3SquareFixture): nodes 0≡3 at
// [0,0,0] and 4≡7 at [0,1,0] are coincident — that is where the seam closes.
const folded = [
  [0, 0, 0], [1, 0, 0], [0.5, 0, h], [0, 0, 0],
  [0, 1, 0], [1, 1, 0], [0.5, 1, h], [0, 1, 0],
];
const E_SEAM_LEFT = [0, 4];
const E_SEAM_RIGHT = [3, 7];
const EXPECTED = [[0, 3], [4, 7]];

// [1] positive control: canonical orientation -> the known welded pairs.
{
  const got = deriveSeamWeldPairs(E_SEAM_LEFT, E_SEAM_RIGHT, folded);
  assert(eqPairs(got, EXPECTED), `[1] tri_prism: got ${JSON.stringify(got)} expected ${JSON.stringify(EXPECTED)}`);
  console.log("[1] tri_prism canonical orientation: OK ->", JSON.stringify(got));
}

// [2] FALSIFICATION (parent-required teeth): flip edge2's orientation. Naive
// in-order pairing would give the TWISTED [[0,7],[4,3]]; folded-proximity must
// still give [[0,3],[4,7]].
{
  const flipped = deriveSeamWeldPairs(E_SEAM_LEFT, [7, 3], folded);
  assert(eqPairs(flipped, EXPECTED), `[2] edge2 flipped: got ${JSON.stringify(flipped)} expected ${JSON.stringify(EXPECTED)}`);
  // prove it is NOT the naive in-order result
  const naiveInOrder = [[0, 7], [4, 3]];
  assert(!eqPairs(flipped, naiveInOrder), "[2] folded-proximity collapsed to naive in-order (no teeth!)");
  console.log("[2] orientation-flip falsification: OK -> still", JSON.stringify(flipped), "(not the twisted [[0,7],[4,3]])");
}

// [3] flip both edges -> still the same correct pairing (orientation-independent).
{
  const both = deriveSeamWeldPairs([4, 0], [7, 3], folded);
  assert(eqPairs(both, EXPECTED), `[3] both flipped: got ${JSON.stringify(both)}`);
  console.log("[3] both edges flipped: OK ->", JSON.stringify(both));
}

// [4] a geometry where the CROSSED pairing is correct (guards the dA<=dX branch).
// Put the coincident partners diagonally: edge1=[0,1], edge2=[2,3] with folded
// 0≡3 and 1≡2 -> correct pairing is the crossed [[0,3],[1,2]].
{
  const fold2 = [[0, 0, 0], [1, 0, 0], [1, 0, 0], [0, 0, 0]];
  const got = deriveSeamWeldPairs([0, 1], [2, 3], fold2);
  assert(eqPairs(got, [[0, 3], [1, 2]]), `[4] crossed-correct: got ${JSON.stringify(got)}`);
  console.log("[4] crossed-pairing branch: OK ->", JSON.stringify(got));
}

// [5] chain version reduces to the 2-node case, and matches a longer seam.
{
  const two = deriveSeamWeldPairsChain(E_SEAM_LEFT, E_SEAM_RIGHT, folded);
  assert(eqPairs(two, EXPECTED), `[5a] chain(2-node): got ${JSON.stringify(two)}`);
  // 3-node seam chains, folded so a-i coincide pairwise (reversed order to exercise matching)
  const fold3 = [
    [0, 0, 0], [0, 1, 0], [0, 2, 0],   // chainA nodes 0,1,2
    [0, 2, 0], [0, 1, 0], [0, 0, 0],   // chainB nodes 3,4,5 (reversed positions)
  ];
  const chain = deriveSeamWeldPairsChain([0, 1, 2], [3, 4, 5], fold3);
  assert(eqPairs(chain, [[0, 5], [1, 4], [2, 3]]), `[5b] chain(3-node): got ${JSON.stringify(chain)}`);
  console.log("[5] chain version (2-node reduce + 3-node nearest-neighbour): OK");
}

// [6] input-validation teeth (loud fail, no silent garbage).
{
  let threwLen = false;
  try { deriveSeamWeldPairs([0], [3, 7], folded); } catch { threwLen = true; }
  assert(threwLen, "[6] expected throw on malformed edge");
  let threwIdx = false;
  try { deriveSeamWeldPairs([0, 99], [3, 7], folded); } catch { threwIdx = true; }
  assert(threwIdx, "[6] expected throw on out-of-range node index");
  let threwDup = false;
  try { deriveSeamWeldPairs([0, 0], [3, 7], folded); } catch { threwDup = true; }
  assert(threwDup, "[6] expected throw on degenerate edge");
  console.log("[6] input-validation teeth: OK (malformed/out-of-range/degenerate all loud)");
}

// ---- multi-seam set version (3×2 = 2-stage prism: 4 free-end edges -> 2 seams) ----
// Folded so the TOP free-ends coincide (top seam) and the BOTTOM free-ends coincide
// (bottom seam), with top/bottom separated in z. Correct auto-pairing must be
// top↔top / bottom↔bottom, never top↔bottom.
const foldedTwoStage = [
  [0, 0, 0], [0, 1, 0],   // 0,1  top-left free edge
  [0, 0, 0], [0, 1, 0],   // 2,3  top-right free edge  (≡ top-left)
  [0, 0, 5], [0, 1, 5],   // 4,5  bottom-left free edge (z=5, other stage)
  [0, 0, 5], [0, 1, 5],   // 6,7  bottom-right free edge (≡ bottom-left)
];
const TL = [0, 1], TR = [2, 3], BL = [4, 5], BR = [6, 7];
const EXPECTED_MULTI = [[0, 2], [1, 3], [4, 6], [5, 7]]; // top seam + bottom seam

function eqPairSet(actual, expected) {
  const norm = (pairs) => pairs.map((p) => [Number(p[0]), Number(p[1])].sort((a, b) => a - b).join(",")).sort().join("|");
  return norm(actual) === norm(expected);
}

// [7] multi-seam auto-pairing: 4 edges -> 2 seams by folded proximity.
{
  const seams = deriveSeamWeldPairsFromEdges([TL, TR, BL, BR], foldedTwoStage);
  const weldPairs = seams.flatMap((s) => s.weldPairs);
  assert(seams.length === 2, `[7] expected 2 seams, got ${seams.length}`);
  assert(seams.every((s) => Array.isArray(s.edgeIndices) && s.edgeIndices.length === 2), "[7] each seam must carry edgeIndices");
  assert(eqPairSet(weldPairs, EXPECTED_MULTI), `[7] multi: got ${JSON.stringify(weldPairs)} expected ${JSON.stringify(EXPECTED_MULTI)}`);
  // explicit: no top↔bottom weld (e.g. node 0 must weld to 2, never to 4 or 6)
  for (const [i, j] of weldPairs) {
    const zi = foldedTwoStage[i][2], zj = foldedTwoStage[j][2];
    assert(zi === zj, `[7] cross-stage weld leaked: ${i}(z${zi})<->${j}(z${zj})`);
  }
  console.log("[7] multi-seam auto-pairing (4 edges -> 2 seams, top/bottom only): OK ->", JSON.stringify(weldPairs));
}

// [8] FALSIFICATION (parent-required teeth): selection ORDER must not change result.
{
  const orders = [
    [TL, TR, BL, BR],
    [BR, BL, TR, TL],
    [BL, TL, BR, TR],
    [TR, BL, TL, BR],
    [TL, BL, TR, BR], // interleaved top/bottom — the case "consecutive pairing" would mis-pair
  ];
  const flat = (ord) => deriveSeamWeldPairsFromEdges(ord, foldedTwoStage).flatMap((s) => s.weldPairs);
  const ref = flat(orders[0]);
  for (const ord of orders) {
    const got = flat(ord);
    assert(eqPairSet(got, ref), `[8] order-dependence: ${JSON.stringify(ord)} -> ${JSON.stringify(got)} != ${JSON.stringify(ref)}`);
  }
  // prove the interleaved order would have been WRONG under naive consecutive pairing:
  // consecutive of [TL,BL,TR,BR] pairs TL↔BL (top↔bottom) which our result must NOT do.
  assert(eqPairSet(ref, EXPECTED_MULTI), "[8] reference pairing must be the correct top/bottom seams");
  console.log("[8] selection-order falsification: OK — all 5 orders (incl. interleaved) give identical correct seams");
}

// [9] backward-compat: the set version with one pair (2 edges) == deriveSeamWeldPairs.
{
  const single = deriveSeamWeldPairsFromEdges([E_SEAM_LEFT, E_SEAM_RIGHT], folded);
  assert(single.length === 1, "[9] expected 1 seam for 2 edges");
  const singleWeld = single.flatMap((s) => s.weldPairs);
  assert(eqPairSet(singleWeld, EXPECTED), `[9] 1-pair via set: got ${JSON.stringify(singleWeld)}`);
  console.log("[9] 1-pair backward-compat via set version: OK ->", JSON.stringify(singleWeld));
}

// [10] input teeth for the set version (odd count / too few are loud).
{
  let threwOdd = false;
  try { deriveSeamWeldPairsFromEdges([TL, TR, BL], foldedTwoStage); } catch { threwOdd = true; }
  assert(threwOdd, "[10] expected throw on odd edge count");
  console.log("[10] set-version input teeth (odd count loud): OK");
}

// ---- pinch weld (slit closure, 2026-07-11): edges sharing ONE endpoint ----
// An earwig-diffuser cut wedge: two boundary edges [7,8] and [8,9] hinge at hub
// node 8; welding the slit identifies ONLY the free endpoints 7↔9. Flat-ish
// geometry: hub at origin, free ends L=10 apart at a narrow wedge angle.
const foldedPinch = [
  [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], // 0-6 unused
  [10, 1, 0],   // 7  free end of slit edge A
  [0, 0, 0],    // 8  shared hub vertex
  [10, -1, 0],  // 9  free end of slit edge B
];

// [11] pinch weld: shared vertex allowed, identity pair dropped, only free pair returned.
{
  const got = deriveSeamWeldPairs([7, 8], [8, 9], foldedPinch);
  assert(eqPairs(got, [[7, 9]]), `[11] pinch: got ${JSON.stringify(got)} expected [[7,9]]`);
  assert(got.length === 1, `[11] identity pair must be dropped (got ${got.length} pairs)`);
  console.log("[11] pinch weld (shared vertex): OK ->", JSON.stringify(got));
}

// [12] pinch weld orientation independence (shared vertex listed first/last/mixed).
{
  const variants = [
    [[8, 7], [8, 9]],
    [[7, 8], [9, 8]],
    [[8, 7], [9, 8]],
  ];
  for (const [e1, e2] of variants) {
    const got = deriveSeamWeldPairs(e1, e2, foldedPinch);
    assert(eqPairs(got, [[7, 9]]), `[12] pinch orientation ${JSON.stringify([e1, e2])}: got ${JSON.stringify(got)}`);
  }
  console.log("[12] pinch weld orientation independence: OK — all listings give [[7,9]]");
}

// [13] same edge twice is still loud (both pairs would be identity).
{
  let threw = false;
  try { deriveSeamWeldPairs([7, 8], [7, 8], foldedPinch); } catch { threw = true; }
  assert(threw, "[13] expected throw when both derived pairs are identity (same edge)");
  console.log("[13] same-edge-twice teeth: OK (loud)");
}

// [14] set version with exactly 2 shared-endpoint edges routes through the pinch path.
{
  const seams = deriveSeamWeldPairsFromEdges([[7, 8], [8, 9]], foldedPinch);
  assert(seams.length === 1, `[14] expected 1 seam, got ${seams.length}`);
  const weldPairs = seams.flatMap((s) => s.weldPairs);
  assert(eqPairs(weldPairs, [[7, 9]]), `[14] set-version pinch: got ${JSON.stringify(weldPairs)}`);
  console.log("[14] set version n=2 pinch weld: OK ->", JSON.stringify(weldPairs));
}

// [15] the auto-matcher (n>2) still refuses to pair adjacent edges when it has
// real alternatives — the shared-node Infinity cost must survive the pinch change.
{
  const seams = deriveSeamWeldPairsFromEdges([TL, TR, BL, BR], foldedTwoStage);
  const weldPairs = seams.flatMap((s) => s.weldPairs);
  assert(eqPairSet(weldPairs, EXPECTED_MULTI), `[15] auto-matcher regressed: ${JSON.stringify(weldPairs)}`);
  console.log("[15] n>2 auto-matcher unchanged by pinch support: OK");
}

console.log("\nALL seam_derive TESTS PASSED.");
