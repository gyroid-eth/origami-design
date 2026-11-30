// tests/test_address_roundtrip.mjs
//
// Property tests for B-address (C1 address contract + D3 typed-model round-trip).
// Plan: DESIGN_realtime_general_platform.md §6.1 (C1, D3), §6.5 trap 1, parent guards
// in agent-mail msg 2577 (schema versioning / edge-merge alias / anchor-id alias).
//
//   node tests/test_address_roundtrip.mjs            # run, print PASS/FAIL
//   node tests/test_address_roundtrip.mjs --out DIR  # also write summary.json
//
// Self-verification this test closes (per SPEC_B-address §自己検証):
//   * 意味 ID で要素を指す → weld/add 後も同じ論理要素を指し続ける (alias map)  [C1]
//   * typed model の load->save->load が構造冪等                                  [D3]
//   * 採択分枝アドレス決定性: address は分枝非依存 (mint 時固定)                  [SEAM2]

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  ADDRESS_SCHEMA_VERSION,
  ADDRESS_SOURCE_C1,
  TYPED_MODEL_SCHEMA,
  extractTypedModel,
  serializeTypedModel,
  deserializeTypedModel,
  typedModelsEqual,
  buildAddressBook,
  buildExternalAddress,
  checkCanonicalConsistency,
  assertCanonicalConsistency,
  typedModelToValidateDesign,
} from "../webdemo/address.mjs";
import { validate } from "../webdemo/validate.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "..", "webdemo", "data");

const PAYLOADS = [
  "playground_miura_vertex.json",
  "playground_seam_cylinder.json",
  "playground_square_twist.json",
  "playground_kresling.json",
  "playground_m1_single_vertex.json",
  "playground_m1_bistable.json",
  "playground_miura3x3_beta.json",
];

function loadPayload(name) {
  return JSON.parse(readFileSync(join(DATA_DIR, name), "utf8"));
}

// ---- tiny harness ----------------------------------------------------------
const results = [];
let failures = 0;
function check(name, fn) {
  try {
    fn();
    results.push({ name, status: "PASS" });
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures += 1;
    results.push({ name, status: "FAIL", error: String(err && err.message || err) });
    console.error(`FAIL  ${name}\n      ${err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n      ") : err}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}
function assertEq(a, b, msg) {
  if (a !== b) throw new Error(`${msg || "expected equal"}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
}

// ===========================================================================
// D3 — typed-model round-trip (load -> save -> load idempotent, lossy compile drop)
// ===========================================================================
for (const name of PAYLOADS) {
  check(`D3 round-trip idempotent: ${name}`, () => {
    const payload = loadPayload(name);
    const tm = extractTypedModel(payload);
    assertEq(tm.schema, TYPED_MODEL_SCHEMA, "typed model schema");
    // lossy compile target must NOT survive into the typed model
    assert(!("model" in tm), "typed model must not carry compiled `model` block");
    assert(!("hinge_roles" in tm), "typed model must not carry hinge_roles");
    assert(!("push_candidates" in tm), "typed model must not carry push_candidates");
    // and per-element advisory indices must be dropped (addresses are semantic ids only)
    for (const v of tm.vertices) {
      assert(!("canonical_index" in v) && !("original_index" in v), "vertex must not carry indices");
      assert(typeof v.id === "string" && v.id.length > 0, "vertex id present");
    }
    for (const c of tm.creases) {
      assert(!("canonical" in c), "crease must not carry canonical index pair");
      assert(typeof c.id === "string" && c.id.length > 0, "crease id present");
    }

    const s1 = serializeTypedModel(tm);
    const back = deserializeTypedModel(s1);
    const s2 = serializeTypedModel(back);
    assertEq(s1, s2, "serialize is a fixed point (bit-identical)");
    assert(typedModelsEqual(tm, back), "load->save->load structurally identical");

    // triple round-trip for paranoia
    const s3 = serializeTypedModel(deserializeTypedModel(s2));
    assertEq(s2, s3, "third round-trip stable");
  });
}

// ===========================================================================
// C1 — canonical numbering matches the runtime solver (the address bridge)
// ===========================================================================
for (const name of PAYLOADS) {
  check(`C1 canonical numbering matches runtime model.original_to_canonical: ${name}`, () => {
    const payload = loadPayload(name);
    const tm = extractTypedModel(payload);
    const book = buildAddressBook(tm);
    const expected = payload.model?.original_to_canonical;
    if (!Array.isArray(expected)) return; // no runtime model to compare against
    const got = book.originalToCanonical();
    assertEq(got.length, expected.length, "original_to_canonical length");
    for (let i = 0; i < expected.length; i += 1) {
      assertEq(got[i], Number(expected[i]), `original_to_canonical[${i}]`);
    }
    assertEq(book.canonicalCount(), Number(payload.model.node_count), "canonical node count");
  });
}

// Per-node resolution agrees with the payload's advisory canonical_index.
for (const name of PAYLOADS) {
  check(`C1 resolveVertex == payload node.canonical_index: ${name}`, () => {
    const payload = loadPayload(name);
    const book = buildAddressBook(extractTypedModel(payload));
    for (const node of payload.nodes || []) {
      if (!Number.isInteger(Number(node.canonical_index))) continue;
      assertEq(book.resolveVertex(node.id), Number(node.canonical_index), `resolveVertex(${node.id})`);
    }
  });
}

// ===========================================================================
// C1 §6.5 trap 1 — silent-alias prevention under weld-induced index shift
// ===========================================================================
check("C1 silent-alias: weld shifts canonical index but logical identity is stable", () => {
  // miura_vertex has 9 vertices, no welds -> clean index space to perturb.
  const payload = loadPayload("playground_miura_vertex.json");
  const tm = extractTypedModel(payload);
  const book = buildAddressBook(tm);

  const ids = tm.vertices.map((v) => v.id);
  const v0 = ids[0];
  const v1 = ids[1];
  const vLast = ids[ids.length - 1];

  const beforeIdx = book.resolveVertex(vLast);
  const beforeCount = book.canonicalCount();
  const naiveCachedIndex = beforeIdx; // what a naive "id == current index" map would store
  assertEq(beforeIdx, ids.length - 1, "no-weld: index == position");

  // Weld two EARLIER, previously-separate vertices -> collapses one canonical slot,
  // renumbering every canonical index above it (including vLast).
  assert(book.resolveVertex(v0) !== book.resolveVertex(v1), "v0,v1 start separate");
  book.applyWeld(v0, v1, { id: "test_weld_shift" });

  const afterIdx = book.resolveVertex(vLast);
  const afterCount = book.canonicalCount();

  // (a) the raw index DID shift -> proves index is unsafe as an external key
  assertEq(afterCount, beforeCount - 1, "weld collapsed exactly one canonical slot");
  assert(afterIdx !== beforeIdx, "vLast's canonical index shifted after weld");
  assertEq(afterIdx, beforeIdx - 1, "vLast shifted down by exactly one");

  // (b) the LOGICAL vertex is unchanged: same id, same anchor, same dev coords
  const devBefore = tm.vertices[tm.vertices.length - 1].dev;
  assert(book.hasVertex(vLast), "vLast id still resolves (never destroyed)");
  assertEq(book.anchor(vLast), ids.length - 1, "anchor (pre-weld identity) is immutable");
  // vLast is alone in its canonical group (it was not welded)
  const grp = book.aliasGroupForVertex(vLast);
  assertEq(grp.length, 1, "unwelded vertex has a singleton alias group");
  assertEq(grp[0], vLast, "alias group is itself");

  // (c) the naive cached index now ALIASES the wrong thing (the trap we prevent)
  assert(naiveCachedIndex >= afterCount, "naive cached index is now out of range -> would silent-alias");

  // (d) the welded pair share one canonical slot, BOTH ids still resolve
  assertEq(book.resolveVertex(v0), book.resolveVertex(v1), "welded pair shares canonical slot");
  const weldedGroup = book.aliasGroupForVertex(v0);
  assert(weldedGroup.includes(v0) && weldedGroup.includes(v1), "both welded ids in alias group");
  assertEq(weldedGroup.length, 2, "alias group has exactly the two welded ids");
  void devBefore;
});

// Welded vertices in real seam data resolve to the SAME canonical index (alias, not null).
check("C1 seam_cylinder: welded vertex pairs alias to one canonical slot", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const book = buildAddressBook(extractTypedModel(payload));
  const rec = (payload.weld_records || [])[0];
  assert(rec && rec.vertex_pairs && rec.vertex_pairs.length > 0, "seam weld record present");
  for (const [idA, idB] of rec.vertex_pairs) {
    assert(book.hasVertex(idA) && book.hasVertex(idB), "both welded ids exist");
    assertEq(book.resolveVertex(idA), book.resolveVertex(idB), `weld ${idA}~${idB} shares canonical`);
    const group = book.aliasGroupForVertex(idA);
    assert(group.includes(idA) && group.includes(idB), "alias group holds both welded ids");
  }
});

// ===========================================================================
// Parent guard 2 — a "vanished" / merged edge id still resolves (never null)
// ===========================================================================
check("guard2 edge-merge: both crease ids resolve to the same hinge (alias, never null)", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const book = buildAddressBook(extractTypedModel(payload));
  const rec = (payload.weld_records || [])[0];
  const edgePairs = rec?.edge_pairs || [];
  assert(edgePairs.length > 0, "seam record exposes welded edge pairs");
  let sawMerge = false;
  for (const [eA, eB] of edgePairs) {
    assert(book.hasEdge(eA) && book.hasEdge(eB), `both edge ids exist (${eA}/${eB})`);
    const rA = book.resolveEdge(eA);
    const rB = book.resolveEdge(eB);
    assert(rA != null && rB != null, "resolveEdge never returns null");
    if (!rA.degenerate && !rB.degenerate) {
      // welded edges collapse to the same canonical hinge
      assertEq(JSON.stringify(rA.canonical), JSON.stringify(rB.canonical), `${eA}/${eB} share hinge`);
      assert(rA.aliasGroup.includes(eA) && rA.aliasGroup.includes(eB), "alias group holds both edge ids");
      assert(rA.merged === true, "merged flag set on shared hinge");
      // the non-representative ("vanished") id points at the representative, not null
      const rep = rA.representative;
      assert(rA.aliasGroup.includes(rep), "representative is in the group");
      const vanished = rA.aliasGroup.find((id) => id !== rep);
      if (vanished) {
        const rv = book.resolveEdge(vanished);
        assertEq(rv.aliasOf, rep, "vanished edge id resolves to alias target (not null)");
      }
      sawMerge = true;
    }
  }
  assert(sawMerge, "at least one genuine edge merge observed");
});

// ===========================================================================
// Parent guard 1 — versioned address schema (forward-compatible)
// ===========================================================================
check("guard1 address schema is versioned", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const book = buildAddressBook(extractTypedModel(payload));
  const schema = book.toAddressBookSchema();
  assertEq(schema.schemaVersion, ADDRESS_SCHEMA_VERSION, "address_book schemaVersion");
  assert(Array.isArray(schema.vertices) && Array.isArray(schema.edges), "schema shape");
  // external address (B-session contract) is also versioned
  const ext = buildExternalAddress({ positions: payload.model.positions0.flat(), hinges: [], anchors: [] }, extractTypedModel(payload));
  assertEq(ext.schemaVersion, ADDRESS_SCHEMA_VERSION, "external address schemaVersion");
  assert(Array.isArray(ext.vertices) && Array.isArray(ext.edges) && Array.isArray(ext.anchors), "external address shape");
});

// ===========================================================================
// Parent guard 3 — anchor ids are vertex v_*, and follow welds via alias
// ===========================================================================
check("guard3 anchor ids resolve and follow welds via alias", () => {
  const payload = loadPayload("playground_miura_vertex.json");
  assert(Array.isArray(payload.anchors) && payload.anchors.length > 0, "miura_vertex has anchors");
  const tm = extractTypedModel(payload);
  const book = buildAddressBook(tm);
  // every anchor vertex id must resolve (it is a v_* address)
  for (const set of tm.anchors) {
    for (const vid of set.vertex_ids) {
      assert(/^v_/.test(vid), `anchor id is a vertex address: ${vid}`);
      assert(book.hasVertex(vid), `anchor vertex resolves: ${vid}`);
    }
  }
  // weld an anchor vertex to another vertex -> the anchor id still resolves, now aliased
  const anchorId = tm.anchors[0].vertex_ids[0];
  const other = tm.vertices.map((v) => v.id).find((id) => id !== anchorId && book.resolveVertex(id) !== book.resolveVertex(anchorId));
  assert(other, "found a distinct vertex to weld the anchor to");
  book.applyWeld(anchorId, other, { id: "test_anchor_weld" });
  assert(book.hasVertex(anchorId), "anchor id survives weld");
  assertEq(book.resolveVertex(anchorId), book.resolveVertex(other), "anchor now aliases its weld partner");
  const schema = book.toAddressBookSchema();
  const anchorRow = schema.anchors.find((a) => a.id === anchorId);
  assert(anchorRow, "anchor row present in schema");
  assertEq(anchorRow.canonical_index, book.resolveVertex(anchorId), "anchor row canonical follows weld");
});

// ===========================================================================
// mint — fresh id + stable anchor that survives subsequent welds
// ===========================================================================
check("C1 mint: added vertex gets stable anchor surviving later welds", () => {
  const payload = loadPayload("playground_miura_vertex.json");
  const book = buildAddressBook(extractTypedModel(payload));
  const newId = book.addVertex([99, 99], [99, 99, 0]);
  assert(/^v_mint\d+$/.test(newId), "minted id format");
  const anchorAtMint = book.anchor(newId);
  const idxAtMint = book.resolveVertex(newId);
  // weld two OTHER vertices -> shifts indices below; minted vertex keeps its anchor
  const ids = book._tm.vertices.map((v) => v.id).filter((id) => id !== newId);
  book.applyWeld(ids[0], ids[1], { id: "test_mint_shift" });
  assertEq(book.anchor(newId), anchorAtMint, "minted anchor immutable across weld");
  assert(book.hasVertex(newId), "minted vertex still resolves");
  assert(book.resolveVertex(newId) <= idxAtMint, "minted vertex index shifted (or held) but id stable");
});

// ===========================================================================
// SEAM2 — adopted-branch address determinism: addresses are branch-independent
// ===========================================================================
check("SEAM2 addresses are branch-independent & deterministic (seed in intent)", () => {
  const payload = loadPayload("playground_m1_bistable.json");
  const tm = extractTypedModel(payload);
  // branch_seed lives in intent (params); two different seeds give the SAME address space
  const tmSeedA = deserializeTypedModel(serializeTypedModel({ ...tm, params: { ...tm.params, branch_seed: { nudge: 0.01, sign: +1 } } }));
  const tmSeedB = deserializeTypedModel(serializeTypedModel({ ...tm, params: { ...tm.params, branch_seed: { nudge: 0.01, sign: -1 } } }));
  const bookA = buildAddressBook(tmSeedA);
  const bookB = buildAddressBook(tmSeedB);
  const mapA = JSON.stringify(bookA.authoritativeNodeMap());
  const mapB = JSON.stringify(bookB.authoritativeNodeMap());
  assertEq(mapA, mapB, "address space identical regardless of adopted-branch seed");
  // and building twice from the same model is deterministic
  assertEq(JSON.stringify(buildAddressBook(tm).authoritativeNodeMap()), JSON.stringify(buildAddressBook(tm).authoritativeNodeMap()), "address build is deterministic");
});

// ===========================================================================
// B-session integration — live pins override static anchor sets (C1 single source)
// ===========================================================================
check("live anchors override static sets; canonical resolves to representative id", () => {
  const payload = loadPayload("playground_miura_vertex.json");
  const tm = extractTypedModel(payload);
  const o2c = payload.model.original_to_canonical || [];
  const positions = payload.model.positions0.flat();

  // static-only (no live pins) -> falls back to the document's anchor sets
  const staticAddr = buildExternalAddress({ positions, hinges: [], anchors: [] }, tm);
  const staticIds = new Set(staticAddr.anchors.map((a) => a.id));
  assert(staticAddr.anchors.length > 0, "static anchor sets surface when no live pins");

  // live pins (setAnchors equivalent): worker reports {node: canonicalIndex, axes}
  const liveSnapshot = { positions, hinges: [], anchors: [{ node: 0, axes: [0, 0, 1] }] };
  const liveAddr = buildExternalAddress(liveSnapshot, tm);
  assertEq(liveAddr.anchors.length, 1, "live pins win over static sets");
  const pin = liveAddr.anchors[0];
  assertEq(pin.canonical_index, 0, "live pin canonical index preserved");
  assertEq(JSON.stringify(pin.axes), JSON.stringify([0, 0, 1]), "live pin axes (z-only) surfaced");
  assert(typeof pin.id === "string" && /^v_/.test(pin.id), "live pin named by a semantic vertex id");
  // representative id for canonical 0 must be the min semantic id resolving to it
  const idsAtZero = tm.vertices.map((v) => v.id).filter((id) => o2c[tm.vertices.findIndex((x) => x.id === id)] === 0);
  assertEq(pin.id, idsAtZero.slice().sort()[0], "live pin id == representative of its canonical group");
  void staticIds;
});

// ===========================================================================
// S1 — canonical-numbering consistency check (loud-fail on divergence)
// ===========================================================================
for (const name of PAYLOADS) {
  check(`S1 checkCanonicalConsistency ok: ${name}`, () => {
    const payload = loadPayload(name);
    const book = buildAddressBook(extractTypedModel(payload));
    const positions = payload.model?.positions0 ? payload.model.positions0.flat() : undefined;
    const { ok, issues } = checkCanonicalConsistency(book, payload, { positions });
    assert(ok, `consistency issues: ${issues.join("; ")}`);
    assertCanonicalConsistency(book, payload, { positions }); // throwing variant must not throw
  });
}

check("S1 checkCanonicalConsistency CATCHES a divergence (negative control)", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const book = buildAddressBook(extractTypedModel(payload));
  // Corrupt the runtime truth -> the recomputed numbering must flag it (proves the
  // check has teeth and isn't vacuously passing).
  const corrupted = JSON.parse(JSON.stringify(payload));
  corrupted.model.original_to_canonical[7] = 999;
  const { ok, issues } = checkCanonicalConsistency(book, corrupted);
  assert(!ok, "must detect corrupted original_to_canonical");
  assert(issues.some((s) => s.includes("original_to_canonical[7]")), "names the divergent slot");
  // and a node-level mismatch
  const corrupted2 = JSON.parse(JSON.stringify(payload));
  corrupted2.nodes[1].canonical_index = 999;
  assert(!checkCanonicalConsistency(book, corrupted2).ok, "must detect node canonical_index mismatch");
  // and a positions count mismatch
  assert(!checkCanonicalConsistency(book, payload, { positions: new Array(3) }).ok, "must detect positions count mismatch");
});

// ===========================================================================
// S4 — single shared adapter: typedModel -> validate() structural-gate design
// ===========================================================================
for (const name of PAYLOADS) {
  check(`S4 adapter feeds validate() structural gate (trap-safe, original indices): ${name}`, () => {
    const payload = loadPayload(name);
    const tm = extractTypedModel(payload);
    const design = typedModelToValidateDesign(tm);

    // (a) coords are 2D dev (flat CP), one per vertex in original-index order
    assertEq(design.vertices_coords.length, tm.vertices.length, "one coord per vertex");
    for (let i = 0; i < tm.vertices.length; i += 1) {
      assertEq(JSON.stringify(design.vertices_coords[i]), JSON.stringify(tm.vertices[i].dev), `coord[${i}] == dev`);
    }
    // (b) edges_vertices are ORIGINAL indices into vertices_coords, in range
    for (const [a, b] of design.edges_vertices) {
      assert(Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= 0 && a < tm.vertices.length && b < tm.vertices.length, "edge index in range");
    }
    // (c) THE TRAP CHECK: weld_pairs use ORIGINAL indices, identical to the runtime
    // model.weld_pairs (which are original) — NOT post-weld canonical indices.
    if (Array.isArray(payload.model?.weld_pairs)) {
      const got = design.weld_pairs.map((p) => p.slice().sort((x, y) => x - y));
      const exp = payload.model.weld_pairs.map((p) => p.slice().map(Number).sort((x, y) => x - y));
      got.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      exp.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      assertEq(JSON.stringify(got), JSON.stringify(exp), "adapter weld_pairs == runtime (original-index) weld_pairs, not canonical");
    }
    // (d) it actually PLUGS IN: validate()'s structural gate runs on the adapter output
    const result = validate(design);
    assert(result && typeof result === "object", "validate() returns a result object");
  });
}

// S4 orientability (SunnyOstwald msg 2603 / parent msg 2605): the adapter MUST carry the
// compiled model's canonical triangles, else orientability is N/A and a non-orientable
// weld passes silently. Prove with-triangles makes the gate run, without makes it N/A,
// and a corrupted winding is actually rejected (teeth).
check("S4 orientability: canonical triangles make the gate applicable; absent => N/A (the trap)", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const tm = extractTypedModel(payload);

  // WITHOUT face data -> orientability N/A (silent-pass trap), warning surfaced for welded design
  const designNoFaces = typedModelToValidateDesign(tm);
  assertEq(designNoFaces.metadata.orientabilityInput, "absent", "no-face design tagged absent");
  assert(/orientability gate will be N\/A/.test(designNoFaces.metadata.orientabilityWarning || ""), "welded no-face design warns loudly");
  const vNo = validate(designNoFaces);
  assertEq(vNo.gates.orientability.applicable, false, "orientability N/A without faces (the gap)");

  // WITH compiled canonical triangles (parent signature: designFromTypedModel(tm, compiledModel))
  const designTri = typedModelToValidateDesign(tm, payload.model);
  assertEq(designTri.metadata.orientabilityInput, "triangles_canonical", "triangles loaded as canonical");
  const vTri = validate(designTri);
  assertEq(vTri.gates.orientability.applicable, true, "orientability runs once triangles supplied");
  assertEq(vTri.gates.orientability.pass, true, "seam_cylinder is an orientable manifold");
});

check("S4 orientability teeth: a non-manifold triangle set is rejected via the adapter", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const tm = extractTypedModel(payload);
  const design = typedModelToValidateDesign(tm, payload.model);
  // Make canonical edge (0,1) non-manifold: put it in 3 triangles. orientability's manifold
  // check must reject (proves the gate has teeth once triangles are supplied — the fix).
  // (A genuine Möbius non-orientable reject is SunnyOstwald's owned fixture, test_validate 3.)
  const broken = JSON.parse(JSON.stringify(design));
  broken.triangles.push([0, 1, 5], [0, 1, 6], [0, 1, 7]);
  const v = validate(broken);
  assertEq(v.gates.orientability.applicable, true, "gate applicable with triangles");
  assertEq(v.gates.orientability.pass, false, "non-manifold edge is rejected");
  assertEq(v.gates.orientability.manifold, false, "edge shared by >2 faces flagged non-manifold");
});

// ===========================================================================
// S1 address-layer non-vacuity (parent msg 2605 (b)) — address.vertices keeps the
// alias: >=2 semantic v_* must share one canonical_index (not collapsed to 1:1).
// ===========================================================================
check("S1 address-layer: >=2 semantic ids share a canonical_index in address.vertices", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const ext = buildExternalAddress({ positions: payload.model.positions0.flat(), hinges: [], anchors: [] }, extractTypedModel(payload));
  const byCanonical = new Map();
  for (const v of ext.vertices) {
    if (!byCanonical.has(v.canonical_index)) byCanonical.set(v.canonical_index, []);
    byCanonical.get(v.canonical_index).push(v.id);
  }
  const aliased = [...byCanonical.values()].filter((ids) => ids.length >= 2);
  assert(aliased.length >= 1, "address.vertices must expose >=1 alias (>=2 ids sharing a canonical_index)");
  // the aliased rows must agree on position too (same logical node)
  for (const ids of aliased) {
    const rows = ids.map((id) => ext.vertices.find((v) => v.id === id));
    const p0 = JSON.stringify(rows[0].position);
    assert(rows.every((r) => JSON.stringify(r.position) === p0), "aliased rows share one position");
  }
  // and the addressBook agrees the fixture is non-vacuous
  assert(ext.addressBook.aliasGroupCount >= 1 && ext.addressBook.canonicalCount < ext.addressBook.originalCount, "addressBook confirms collapse");
});

// ===========================================================================
// S1 non-vacuity (parent msg 2602) — weld fixtures MUST actually collapse canonical
// ===========================================================================
// A welded fixture that does NOT collapse nodes still passes alias checks vacuously
// (both builders are trivially equal under 1:1). These assert the real weld fixtures
// genuinely exercise the index-shift, at "generation" time.
const WELD_FIXTURES = ["playground_seam_cylinder.json", "playground_miura3x3_beta.json"];
for (const name of WELD_FIXTURES) {
  check(`S1 non-vacuity: weld fixture actually collapses canonical: ${name}`, () => {
    const payload = loadPayload(name);
    const book = buildAddressBook(extractTypedModel(payload));
    const schema = book.toAddressBookSchema();
    // (1) collapse happened: fewer canonical slots than vertices
    assert(schema.canonicalCount < schema.originalCount, `expected collapse: canonicalCount ${schema.canonicalCount} >= originalCount ${schema.originalCount}`);
    assert(book.canonicalCount() < book._tm.vertices.length, "canonicalCount < vertices.length");
    // (2) at least one alias group (>=2 semantic ids -> same canonical)
    assert(schema.aliasGroupCount >= 1, "expected >=1 alias group (>=2 ids sharing a canonical)");
    const bigGroups = Object.values(schema.mergeGroups).filter((ids) => ids.length >= 2);
    assert(bigGroups.length === schema.aliasGroupCount, "aliasGroupCount matches mergeGroups");
    assert(bigGroups.every((ids) => new Set(ids.map((id) => book.resolveVertex(id))).size === 1), "each alias group resolves to one canonical");
  });
}

// Teeth: deliberately mis-swapping an alias-group member must be detectable, AND the
// naive "id == original index" assumption is provably wrong on the aliased member.
check("S1 falsification: alias mis-resolution is caught; naive id==index is wrong", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const book = buildAddressBook(extractTypedModel(payload));
  // v_r0_c0 (orig 0) and v_r0_c6 (orig 6) weld -> both canonical 0.
  const aliased = "v_r0_c6";
  const partner = "v_r0_c0";
  const origIndexOfAliased = book.anchor(aliased); // 6
  const correct = book.resolveVertex(aliased);     // 0
  assertEq(book.resolveVertex(partner), correct, "welded pair shares canonical");
  // the naive "id == original index" map would say 6 -> a DIFFERENT (wrong) element
  assert(correct !== origIndexOfAliased, "naive id==index (6) != true canonical (0) -> would silent-alias");
  // a consumer expecting the naive value is caught by a node-level consistency mismatch
  const corrupted = JSON.parse(JSON.stringify(payload));
  for (const n of corrupted.nodes) if (n.id === aliased) n.canonical_index = origIndexOfAliased; // inject the naive (wrong) value
  const { ok, issues } = checkCanonicalConsistency(book, corrupted);
  assert(!ok && issues.some((s) => s.includes(aliased)), "mis-resolved alias member is flagged");
});

// addressBook carries the recomputed original->canonical so getState can run the EXACT
// S1 cross-check on the welded path (where payload.model is dropped by compact). NobleMaxwell 2608.
for (const name of WELD_FIXTURES) {
  check(`S1 addressBook exposes original_to_canonical matching runtime: ${name}`, () => {
    const payload = loadPayload(name);
    const book = buildAddressBook(extractTypedModel(payload));
    const schema = book.toAddressBookSchema();
    assert(Array.isArray(schema.originalToCanonical), "addressBook.originalToCanonical present");
    assertEq(JSON.stringify(schema.originalToCanonical), JSON.stringify(book.originalToCanonical()), "schema o2c == method o2c");
    const exp = payload.model?.original_to_canonical;
    if (Array.isArray(exp)) {
      assertEq(JSON.stringify(schema.originalToCanonical), JSON.stringify(exp.map(Number)), "schema o2c == runtime model.original_to_canonical (enables welded-path exact check)");
    }
  });
}

// ===========================================================================
// S2 — builder marker so a fallback address is detectable
// ===========================================================================
check("S2 external address carries source marker 'c1'", () => {
  const payload = loadPayload("playground_seam_cylinder.json");
  const ext = buildExternalAddress({ positions: payload.model.positions0.flat(), hinges: [], anchors: [] }, extractTypedModel(payload));
  assertEq(ext.source, ADDRESS_SOURCE_C1, "C1 builder tags source");
  assertEq(ext.schemaVersion, ADDRESS_SCHEMA_VERSION, "schemaVersion present");
});

// ===========================================================================
// SEAM2 — adopted-branch address: seedRecord lives in intent (params.branch_seed),
// is document-local, round-trips via D3, and never perturbs the address space.
// (A-dyn SwiftArrhenius contract, msg 2625.)
// ===========================================================================
check("SEAM2 seedRecord in params.branch_seed round-trips (D3) and addresses stay branch-independent", () => {
  const payload = loadPayload("playground_m1_bistable.json");
  const tm = extractTypedModel(payload);
  // realistic A-dyn seedRecord (default form: id+kind+fraction+axis+generator, no vector)
  // field name `generator` matches the producer (dynamics.mjs) so SEED-2's
  // `seedRecord.generator === CURRENT_GENERATOR` check never reads undefined (SilverNewton 2638).
  const seedRecord = { id: 2, kind: "z-nudge", fraction: 0.01, axis: 2, generator: "dynamics.mjs@v0", applied: true };
  const withSeed = normalizeTypedModelClone(tm, seedRecord);
  // D3: load->save->load idempotent with the seedRecord present
  const s1 = serializeTypedModel(withSeed);
  const s2 = serializeTypedModel(deserializeTypedModel(s1));
  assertEq(s1, s2, "branch_seed round-trips bit-stable");
  assertEq(deserializeTypedModel(s1).params.branch_seed.id, 2, "seed id survives round-trip");
  // adopted-branch determinism: different branch ids => SAME address space (ids are minted
  // at creation, branch-independent; the seed only selects the realization).
  const a = buildAddressBook(normalizeTypedModelClone(tm, { ...seedRecord, id: 0 })).authoritativeNodeMap();
  const b = buildAddressBook(normalizeTypedModelClone(tm, { ...seedRecord, id: 1 })).authoritativeNodeMap();
  assertEq(JSON.stringify(a), JSON.stringify(b), "branch id does not change the address space");
  // explicit vector must be a PLAIN array (not Float64Array) to round-trip as an array
  const vec = [0, 0, 0.5, 0, 0, -0.5];
  const withVec = normalizeTypedModelClone(tm, { id: 3, kind: "displacement", vector: vec });
  const back = deserializeTypedModel(serializeTypedModel(withVec));
  assert(Array.isArray(back.params.branch_seed.vector), "explicit vector round-trips as a plain array");
});

function normalizeTypedModelClone(tm, branch_seed) {
  return deserializeTypedModel(serializeTypedModel({ ...tm, params: { ...tm.params, branch_seed } }));
}

// Parent ruling section D (msg 2634): the ENRICHED replay-critical record (vector-bearing
// + generator stamp, the converged SEAM2 v1 shape) must round-trip in params.branch_seed.
// The default-form test above covers id+fraction+axis only.
check("SEAM2 v1 enriched (replay-critical, vector-bearing) seedRecord round-trips bit-stable", () => {
  const payload = loadPayload("playground_m1_bistable.json");
  const tm = extractTypedModel(payload);
  const n = tm.vertices.length;
  // converged v1 replay-critical record: the ACTUAL applied seed vector saved as a PLAIN
  // number array (NOT Float64Array), generator stamped. (A-dyn persists via Array.from.)
  const vector = Array.from({ length: 3 * n }, (_, i) => (i % 3 === 2 ? (i % 2 ? 0.013 : -0.013) : 0));
  const record = { id: 1, kind: "displacement", fraction: 0.013, axis: null, vector, generator: "dynamics.mjs@v1", applied: true };

  const back = normalizeTypedModelClone(tm, record);
  const s1 = serializeTypedModel({ ...tm, params: { ...tm.params, branch_seed: record } });
  assertEq(s1, serializeTypedModel(back), "enriched record round-trips bit-stable");
  const rv = back.params.branch_seed.vector;
  assert(Array.isArray(rv) && rv.length === 3 * n, "vector survives as a plain array of length 3N");
  assertEq(JSON.stringify(rv), JSON.stringify(vector), "vector element-wise identical after round-trip");
  assertEq(back.params.branch_seed.generator, "dynamics.mjs@v1", "generator stamp preserved (SEED-2)");
  assertEq(back.params.branch_seed.id, 1, "branch id preserved");

  // addresses stay branch-independent even with a full applied vector recorded
  const a = buildAddressBook(normalizeTypedModelClone(tm, { ...record, id: 0 })).authoritativeNodeMap();
  const b = buildAddressBook(normalizeTypedModelClone(tm, { ...record, id: 9 })).authoritativeNodeMap();
  assertEq(JSON.stringify(a), JSON.stringify(b), "enriched seed does not perturb the address space");

  // D3 constraint teeth: a Float64Array vector does NOT survive as an array (=> A-dyn must
  // Array.from before persisting). Demonstrates the one constraint we put on the v1 record.
  const bad = normalizeTypedModelClone(tm, { id: 2, kind: "displacement", vector: Float64Array.from(vector) });
  assert(!Array.isArray(bad.params.branch_seed.vector), "Float64Array vector breaks array round-trip (must use Array.from)");
});

// ---- report ----------------------------------------------------------------
const summary = {
  suite: "test_address_roundtrip",
  total: results.length,
  passed: results.filter((r) => r.status === "PASS").length,
  failed: failures,
  results,
};
console.log(`\n${summary.passed}/${summary.total} passed, ${summary.failed} failed`);

const outFlagIdx = process.argv.indexOf("--out");
if (outFlagIdx !== -1 && process.argv[outFlagIdx + 1]) {
  const outPath = join(process.argv[outFlagIdx + 1], "summary.json");
  writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(`wrote ${outPath}`);
}

process.exit(failures === 0 ? 0 : 1);
