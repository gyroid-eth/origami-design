// seam_derive.mjs — folded-proximity weld_pair derivation (foldWeldClose v2).
//
// Owner: B-session (NobleMaxwell), address/seam SME. Parent-ruled single home for
// the correctness-critical node-correspondence rule (msg 2808); the worker imports
// this and must NOT reimplement it inline.
//
// THE RULE (and why it isn't "in-order"): the UI lets the user pick two edges to
// weld on the FLAT crease pattern. On the flat pattern the two edges are far apart
// and there is no reliable way to know which endpoint pairs with which — naive
// in-order pairing (edge1[0]↔edge2[0], edge1[1]↔edge2[1]) produces a TWISTED seam
// whenever the two edges happen to be listed with opposite orientation. This is
// exactly Shuto's "変形で同じ場所に来ない" trap. The robust rule is to decide the
// correspondence in the FOLDED embedding, where the seam is (nearly) closed and the
// endpoints that should weld are spatially coincident. Selection is flat; the
// correspondence — and the weld — are resolved at folded.
//
// Inputs use ORIGINAL node indices (pre-weld), matching how the worker derives
// weld_pairs from payload edges and applies them via UnionFind in modelFromFold.

function num(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`seam_derive: non-finite value ${value}`);
  return n;
}

// Accept either nested rows [[x,y,z],...] (the x_folded_embedding shape the worker
// passes) or a flat [x,y,z,...] array; return [x,y,z] for a node index.
function pointAt(foldedPositions, index) {
  if (!Array.isArray(foldedPositions)) throw new Error("seam_derive: foldedPositions must be an array");
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0) throw new Error(`seam_derive: bad node index ${index}`);
  const first = foldedPositions[0];
  if (Array.isArray(first)) {
    const row = foldedPositions[i];
    if (!Array.isArray(row) || row.length < 3) throw new Error(`seam_derive: missing folded row for node ${i}`);
    return [num(row[0]), num(row[1]), num(row[2])];
  }
  // flat array
  const base = 3 * i;
  if (base + 2 >= foldedPositions.length) throw new Error(`seam_derive: flat folded positions too short for node ${i}`);
  return [num(foldedPositions[base]), num(foldedPositions[base + 1]), num(foldedPositions[base + 2])];
}

function dist(pa, pb) {
  const dx = pa[0] - pb[0];
  const dy = pa[1] - pb[1];
  const dz = pa[2] - pb[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Derive weld pairs for one seam = two selected edges, by folded proximity.
 *
 * @param {[number,number]} edge1 - original node indices of selected edge A, e.g. [0,4]
 * @param {[number,number]} edge2 - original node indices of selected edge B, e.g. [3,7]
 * @param {Array} foldedPositions - x_folded_embedding: nested [[x,y,z],...] (or flat [x,y,z,...])
 * @returns {[[number,number],[number,number]]} weld pairs of original node indices
 *
 * Chooses between the parallel pairing [[a,c],[b,d]] and the crossed pairing
 * [[a,d],[b,c]] — whichever brings the welded endpoints closer in the folded
 * embedding. Orientation of either input edge does not affect the result.
 */
function normalizeEdge(edge, label) {
  if (!Array.isArray(edge) || edge.length !== 2) {
    throw new Error(`seam_derive: ${label} must be a [nodeA, nodeB] pair`);
  }
  const [a, b] = edge.map(Number);
  for (const n of [a, b]) {
    if (!Number.isInteger(n) || n < 0) throw new Error(`seam_derive: edge node index must be a non-negative integer (got ${n})`);
  }
  if (a === b) throw new Error("seam_derive: an edge cannot have two identical endpoints");
  return [a, b];
}

// The (cost, weldPairs) of welding two edges, choosing parallel vs crossed endpoint
// correspondence by folded proximity. `cost` is how "ready to weld" the pair is
// (≈0 when the edges are coincident in the folded embedding) — used both to pick
// the correspondence and, in the set version, to decide WHICH edges form a seam.
function bothPairingsForEdges(edge1, edge2, foldedPositions) {
  const [a, b] = normalizeEdge(edge1, "edge1");
  const [c, d] = normalizeEdge(edge2, "edge2");
  const pa = pointAt(foldedPositions, a);
  const pb = pointAt(foldedPositions, b);
  const pc = pointAt(foldedPositions, c);
  const pd = pointAt(foldedPositions, d);
  return [
    { cost: dist(pa, pc) + dist(pb, pd), weldPairs: [[a, c], [b, d]] }, // parallel: a↔c, b↔d
    { cost: dist(pa, pd) + dist(pb, pc), weldPairs: [[a, d], [b, c]] }, // crossed:  a↔d, b↔c
  ];
}

function pairingForEdges(edge1, edge2, foldedPositions) {
  const [parallel, crossed] = bothPairingsForEdges(edge1, edge2, foldedPositions);
  return parallel.cost <= crossed.cost ? parallel : crossed;
}

function edgesShareNode(edge1, edge2) {
  return edge1.some((node) => edge2.includes(node));
}

export function deriveSeamWeldPairs(edge1, edge2, foldedPositions) {
  // Pinch weld (slit closure): the two edges may legally share ONE endpoint —
  // e.g. an earwig-diffuser cut wedge whose two boundary edges emanate from the
  // hub vertex. The shared node contributes distance 0, so the crossed/parallel
  // choice is driven entirely by the free endpoints and naturally yields the
  // correspondence [shared,shared] + [freeA,freeB]. Welding a node to itself is
  // a no-op, so drop identity pairs; only the free-endpoint pair remains.
  const { weldPairs } = pairingForEdges(edge1, edge2, foldedPositions);
  const realPairs = weldPairs.filter(([a, b]) => a !== b);
  if (realPairs.length === 0) {
    throw new Error("seam_derive: edges weld entirely onto themselves (same edge selected twice?)");
  }
  return realPairs;
}

// Min-weight perfect matching over edge indices (exhaustive — exact for the small
// edge counts a seam selection ever has). Returns the list of matched index pairs.
function minWeightPerfectMatching(n, costOf) {
  if (n % 2 !== 0) throw new Error("seam_derive: need an even number of edges to pair");
  if (n > 14) return greedyMinWeightMatching(n, costOf);
  const used = new Array(n).fill(false);
  let best = null;
  let bestCost = Infinity;
  const acc = [];
  const recurse = (running) => {
    if (running >= bestCost) return; // prune
    let i = 0;
    while (i < n && used[i]) i += 1;
    if (i === n) { bestCost = running; best = acc.map((p) => p.slice()); return; }
    used[i] = true;
    for (let j = i + 1; j < n; j += 1) {
      if (used[j]) continue;
      used[j] = true;
      acc.push([i, j]);
      recurse(running + costOf(i, j));
      acc.pop();
      used[j] = false;
    }
    used[i] = false;
  };
  recurse(0);
  if (!best) throw new Error("seam_derive: no valid edge matching found");
  return best;
}

function greedyMinWeightMatching(n, costOf) {
  const candidates = [];
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      candidates.push({ i, j, cost: costOf(i, j) });
    }
  }
  candidates.sort((a, b) => a.cost - b.cost || a.i - b.i || a.j - b.j);
  const used = new Array(n).fill(false);
  const pairs = [];
  for (const candidate of candidates) {
    if (used[candidate.i] || used[candidate.j]) continue;
    used[candidate.i] = true;
    used[candidate.j] = true;
    pairs.push([candidate.i, candidate.j]);
    if (pairs.length === n / 2) return pairs;
  }
  throw new Error("seam_derive: greedy edge matching failed");
}

function selectedEdgeComponents(edges) {
  const used = new Array(edges.length).fill(false);
  const components = [];
  for (let i = 0; i < edges.length; i += 1) {
    if (used[i]) continue;
    used[i] = true;
    const stack = [i];
    const component = [];
    while (stack.length) {
      const current = stack.pop();
      component.push(current);
      for (let j = 0; j < edges.length; j += 1) {
        if (!used[j] && edgesShareNode(edges[current], edges[j])) {
          used[j] = true;
          stack.push(j);
        }
      }
    }
    components.push(component.sort((a, b) => a - b));
  }
  return components.sort((a, b) => a[0] - b[0]);
}

function componentAwareMatching(edges, costOf) {
  const components = selectedEdgeComponents(edges);
  if (components.length === 2 && components[0].length === components[1].length) {
    const left = components[0].slice();
    const rightUnused = new Set(components[1]);
    const pairs = [];
    for (const i of left) {
      let best = null;
      for (const j of rightUnused) {
        const cost = costOf(i, j);
        if (!Number.isFinite(cost)) continue;
        if (!best || cost < best.cost || (cost === best.cost && j < best.j)) best = { j, cost };
      }
      if (!best) break;
      rightUnused.delete(best.j);
      pairs.push(i < best.j ? [i, best.j] : [best.j, i]);
    }
    if (pairs.length === edges.length / 2) return pairs;
  }
  return greedyMinWeightMatching(edges.length, costOf);
}

/**
 * Multi-seam, selection-order-independent derivation: given a SET of selected
 * boundary edges (even count), auto-pair them into seams by folded proximity and
 * derive every weld pair. Generalises deriveSeamWeldPairs (one seam) to N seams.
 *
 * Two folded-proximity decisions, both order-independent:
 *   1. WHICH edges weld together — a min-weight perfect matching whose cost is the
 *      folded endpoint-matching cost (edges coincident in the folded embedding pair
 *      up; e.g. top free-end ↔ top free-end, never top ↔ bottom).
 *   2. WHICH endpoint maps to which — per pair, parallel vs crossed (deriveSeamWeldPairs).
 *
 * @param {Array<[number,number]>} selectedEdges - each [origA, origB]; even length ≥ 2
 * @param {Array} foldedPositions - x_folded_embedding (nested or flat)
 * @returns {Array<{edgeIndices:[number,number], weldPairs:Array<[number,number]>}>}
 *          one entry per derived seam, in a selection-order-independent stable order.
 *          The worker flattens `.weldPairs` across entries for modelFromFold.
 */
// Ordered vertex walk of an open chain of [a,b] edges; null if not one open chain.
function chainVerticesFromEdges(edgeList) {
  const adj = new Map();
  const add = (x, y) => {
    if (!adj.has(x)) adj.set(x, []);
    adj.get(x).push(y);
  };
  for (const [a, b] of edgeList) {
    add(a, b);
    add(b, a);
  }
  const ends = [...adj.entries()].filter(([, nb]) => nb.length === 1).map(([node]) => node);
  if (ends.length !== 2) return null;
  const start = Math.min(...ends);
  const seq = [start];
  let prev = null;
  let cur = start;
  while (true) {
    const next = (adj.get(cur) || []).find((x) => x !== prev);
    if (next == null) break;
    seq.push(next);
    prev = cur;
    cur = next;
  }
  return seq.length === edgeList.length + 1 ? seq : null;
}

function resolveSeamGroupCorrespondence(matching, edges, foldedPositions, pairing) {
  // Group matched seams into components: two seams are connected when any of their
  // four edges share a node (a zipper's consecutive seam edges do).
  const seamShares = (s1, s2) => {
    for (const e1 of s1) for (const e2 of s2) {
      if (edgesShareNode(edges[e1], edges[e2])) return true;
    }
    return false;
  };
  const used = new Array(matching.length).fill(false);
  const components = [];
  for (let i = 0; i < matching.length; i += 1) {
    if (used[i]) continue;
    used[i] = true;
    const stack = [i];
    const comp = [];
    while (stack.length) {
      const cur = stack.pop();
      comp.push(cur);
      for (let j = 0; j < matching.length; j += 1) {
        if (!used[j] && seamShares(matching[cur], matching[j])) {
          used[j] = true;
          stack.push(j);
        }
      }
    }
    components.push(comp);
  }

  const perSeam = ([i, j]) => ({
    edgeIndices: [i, j],
    weldPairs: pairing[Math.min(i, j)][Math.max(i, j)].weldPairs.filter(([a, b]) => a !== b),
  });

  const seams = [];
  for (const comp of components) {
    if (comp.length === 1) {
      seams.push(perSeam(matching[comp[0]]));
      continue;
    }
    // Split the component's edges into the two sides: edges connected by shared
    // nodes belong to the same side chain (a seam never welds an edge to a
    // node-sharing neighbor — costOf() made that Infinity).
    const edgeIdxs = [...new Set(comp.flatMap((seamIdx) => matching[seamIdx]))];
    const sideOf = new Map([[edgeIdxs[0], 0]]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const seamIdx of comp) {
        const [i, j] = matching[seamIdx];
        if (sideOf.has(i) && !sideOf.has(j)) { sideOf.set(j, 1 - sideOf.get(i)); changed = true; }
        if (sideOf.has(j) && !sideOf.has(i)) { sideOf.set(i, 1 - sideOf.get(j)); changed = true; }
      }
      for (const a of edgeIdxs) for (const b of edgeIdxs) {
        if (a !== b && sideOf.has(a) && !sideOf.has(b) && edgesShareNode(edges[a], edges[b])) {
          sideOf.set(b, sideOf.get(a));
          changed = true;
        }
      }
    }
    const sideA = edgeIdxs.filter((e) => sideOf.get(e) === 0).map((e) => edges[e]);
    const sideB = edgeIdxs.filter((e) => sideOf.get(e) === 1).map((e) => edges[e]);
    const chainA = chainVerticesFromEdges(sideA);
    const chainB = chainVerticesFromEdges(sideB);
    if (!chainA || !chainB || chainA.length !== chainB.length) {
      // Not two clean open chains — fall back to per-seam proximity.
      for (const seamIdx of comp) seams.push(perSeam(matching[seamIdx]));
      continue;
    }
    // ONE orientation decision for the whole zipper: forward vs reversed chain B.
    const total = (bOrder) => chainA.reduce((sum, a, k) => sum + dist(pointAt(foldedPositions, a), pointAt(foldedPositions, bOrder[k])), 0);
    const reversed = chainB.slice().reverse();
    const bOrder = total(chainB) <= total(reversed) ? chainB : reversed;
    const pairsByNode = new Map(chainA.map((a, k) => [a, bOrder[k]]));
    for (const seamIdx of comp) {
      const [i, j] = matching[seamIdx];
      const aEdge = sideOf.get(i) === 0 ? edges[i] : edges[j];
      const weldPairs = aEdge
        .map((a) => [a, pairsByNode.get(a)])
        .filter(([a, b]) => b != null && a !== b);
      seams.push({ edgeIndices: [i, j], weldPairs });
    }
  }
  return seams;
}

export function deriveSeamWeldPairsFromEdges(selectedEdges, foldedPositions) {
  if (!Array.isArray(selectedEdges) || selectedEdges.length < 2 || selectedEdges.length % 2 !== 0) {
    throw new Error("seam_derive: selectedEdges must be an even-length (≥2) array of [a,b] edges");
  }
  const edges = selectedEdges.map((e, i) => normalizeEdge(e, `selectedEdges[${i}]`));
  const n = edges.length;
  if (n === 2) {
    // Exactly two edges: the seam assignment is unambiguous, so shared-endpoint
    // (pinch weld / slit closure) pairs are allowed here. The shared-node
    // Infinity cost below exists only to stop the AUTO-matcher from spuriously
    // pairing adjacent boundary edges when it has real alternatives.
    return [{ edgeIndices: [0, 1], weldPairs: deriveSeamWeldPairs(edges[0], edges[1], foldedPositions) }];
  }
  // Precompute pairwise folded-proximity pairings.
  const pairing = Array.from({ length: n }, () => new Array(n).fill(null));
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      pairing[i][j] = pairingForEdges(edges[i], edges[j], foldedPositions);
    }
  }
  const costOf = (i, j) => {
    if (edgesShareNode(edges[i], edges[j])) return Infinity;
    const a = Math.min(i, j);
    const b = Math.max(i, j);
    return pairing[a][b].cost;
  };
  const matching = n > 14
    ? componentAwareMatching(edges, costOf)
    : minWeightPerfectMatching(n, costOf);
  if (matching.some(([i, j]) => !Number.isFinite(costOf(i, j)))) {
    throw new Error("seam_derive: selected edge set could not be paired without adjacent/self seams");
  }
  // Joint endpoint-correspondence resolution (2026-07-11): when matched seams form a
  // contiguous ZIPPER (adjacent seam edges share endpoint nodes), each seam's own
  // parallel/crossed choice is made from nearly-degenerate distances at deep folds —
  // at a flat-folded state the two costs coincide — so independent per-seam choices
  // can DISAGREE about a shared node's partner. Contradictory pairs then over-merge
  // the topology in UnionFind and the welded model physically cannot reach its rest
  // (the waterbomb auto weld left ~20% bar strain; the old rest-baking scheme hid
  // exactly this). For a zipper the correspondence is decided by TOPOLOGY: order
  // each side into its vertex chain, then make ONE orientation decision for the
  // whole chain by summed folded proximity — interior assignments follow from
  // adjacency and cannot contradict each other. Isolated seams (no shared nodes)
  // keep the per-seam proximity rule.
  const seams = resolveSeamGroupCorrespondence(matching, edges, foldedPositions, pairing);
  // Stable order so the output is identical regardless of selection order.
  seams.sort((s1, s2) => {
    const k1 = s1.weldPairs.flat().slice().sort((a, b) => a - b).join(",");
    const k2 = s2.weldPairs.flat().slice().sort((a, b) => a - b).join(",");
    return k1 < k2 ? -1 : k1 > k2 ? 1 : 0;
  });
  return seams;
}

// Parent's name (msg 2824) for the same set-version derivation.
export const deriveSeamWeldPairsFromSet = deriveSeamWeldPairsFromEdges;

/**
 * General seam-chain version (Miura/Kresling, next phase): match each node of one
 * chain to its nearest folded neighbour in the other chain. The two chains must be
 * the same length and form an unambiguous seam (each node has a distinct closest
 * partner). Greedy nearest-neighbour is exact for well-formed periodic seams; it
 * throws if the match is not a bijection (a sign the seam is ambiguous/malformed).
 *
 * @param {number[]} chainA - original node indices along one seam edge
 * @param {number[]} chainB - original node indices along the other seam edge
 * @param {Array} foldedPositions - folded embedding (nested or flat)
 * @returns {Array<[number,number]>} weld pairs
 */
export function deriveSeamWeldPairsChain(chainA, chainB, foldedPositions) {
  if (!Array.isArray(chainA) || !Array.isArray(chainB) || chainA.length !== chainB.length || chainA.length === 0) {
    throw new Error("seam_derive: chains must be non-empty arrays of equal length");
  }
  if (chainA.length === 2 && chainB.length === 2) {
    return deriveSeamWeldPairs(chainA, chainB, foldedPositions);
  }
  const usedB = new Set();
  const pairs = [];
  for (const a of chainA) {
    const pa = pointAt(foldedPositions, a);
    let best = -1;
    let bestDist = Infinity;
    for (const bIdx of chainB) {
      if (usedB.has(bIdx)) continue;
      const db = dist(pa, pointAt(foldedPositions, bIdx));
      if (db < bestDist) { bestDist = db; best = bIdx; }
    }
    if (best < 0) throw new Error("seam_derive: chain match is not a bijection (ambiguous/malformed seam)");
    usedB.add(best);
    pairs.push([Number(a), Number(best)]);
  }
  return pairs;
}
