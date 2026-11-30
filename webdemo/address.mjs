// webdemo/address.mjs
//
// C1 address contract + D3 typed-model round-trip (B-address).
// Plan: DESIGN_realtime_general_platform.md §6.1 (C1, D3), §6.4 (versioned schema),
// §6.5 trap 1 (the hard part of IDs is mutation, not read).
//
// CORE INVARIANT (C1): the semantic ID (`v_*` for vertices, `e_*` for edges/creases)
// is the ONLY external address. `canonical_index` is the weld-remapped INTERNAL index
// of the runtime bar-and-hinge model; it is read-advisory only and MUST NOT be used as
// an external key. The trap (§6.5): welding two vertices unions their original indices,
// which SHIFTS every canonical_index >= the merged slot. A naive "ID == current index"
// map therefore silently aliases a different element after any weld/add — an AI
// mis-operation hazard. The defense is mint/anchor/alias-map:
//   * mint   — every element gets a stable semantic ID + a pre-weld ANCHOR (original
//              index) the moment it is created; the anchor never changes.
//   * anchor — address resolution is always  id -> anchor(original idx) -> canonical,
//              never  id -> (mutable) canonical index.
//   * alias  — a weld does NOT delete an ID; the welded IDs simply resolve to the SAME
//              canonical slot. The merge is recorded explicitly (alias/merge map), so a
//              lookup of a "vanished" element returns its alias target + a merged flag,
//              never null and never a wrong element.
//
// Phase scope (plan §8): phase1 establishes the read exposure + mint/anchor/alias SCHEMA
// and keeps the id<->canonical maps authoritative through welds. The full interactive
// mutation allocator (incremental add/weld editing on a live session) is phase3; the
// schema and the weld-stability guarantee land here so B-session rides it unmodified.
//
// D3: the typed model (vertices/creases/welds/params=intent) is the source of truth.
// load->save is idempotent. The canonical runtime model (bars/hinges/triangles/
// original_to_canonical) is a LOSSY compile target and is NOT part of the round-trip.
//
// Only depends on the existing playground payload shape (origami_design_playground_v1);
// imports nothing from solver.js (the canonical UnionFind numbering is replicated here
// so address resolution matches the runtime model bit-for-bit without a solver import).

// Single source of truth for the external address schema version. Consumers (e.g.
// headless_session.mjs) MUST import this rather than re-declaring it (S3), so a bump
// can never drift between the C1 builder and a fallback builder.
export const ADDRESS_SCHEMA_VERSION = 1;
// Builder markers (S2): which builder produced a `state.address`. Only the C1 builder
// guarantees the alias-safe fields; a fallback builder tags itself so consumers detect it.
export const ADDRESS_SOURCE_C1 = "c1";
export const ADDRESS_SOURCE_FALLBACK = "fallback";
export const TYPED_MODEL_SCHEMA = "origami_design_typed_model_v1";
export const TYPED_MODEL_SCHEMA_VERSION = 1;

const EPS = 1.0e-12;

// ---------------------------------------------------------------------------
// number / json normalization (for deterministic round-trip)
// ---------------------------------------------------------------------------

// Normalize a coordinate to a plain finite number; -0 -> 0 so equality/serialize
// is stable. Non-finite -> 0 (typed-model intent never carries NaN/Inf).
function num(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n === 0 ? 0 : n;
}

function coord2(point) {
  const p = Array.isArray(point) ? point : [];
  return [num(p[0]), num(p[1])];
}

function coord3(point) {
  const p = Array.isArray(point) ? point : [];
  return [num(p[0]), num(p[1]), num(p[2])];
}

// Stable stringify with recursively sorted object keys. Arrays keep order
// (order is meaningful for vertices/creases — it carries the anchor identity).
export function stableStringify(value) {
  return JSON.stringify(sortKeysDeep(value));
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------
// D3 — typed model extraction / serialization / round-trip
// ---------------------------------------------------------------------------

// Pull the intent-bearing typed model out of an origami_design_playground_v1 payload.
// DROPS every compile-derived field: the `model` block (bars/hinges/triangles/
// original_to_canonical), `hinge_roles`, `push_candidates`, and the per-node/edge
// advisory indices (original_index / canonical_index / canonical / is_* flags).
// What survives is design intent only, addressed purely by semantic ID.
export function extractTypedModel(payload) {
  if (!payload || payload.schema !== "origami_design_playground_v1") {
    throw new Error("extractTypedModel: expected origami_design_playground_v1 payload");
  }
  // Order vertices by original_index when present so the array position == anchor
  // (== runtime original index), keeping canonical numbering identical to the solver.
  const rawNodes = Array.isArray(payload.nodes) ? payload.nodes.slice() : [];
  const hasOrig = rawNodes.every((n) => Number.isInteger(Number(n?.original_index)));
  if (hasOrig) rawNodes.sort((a, b) => Number(a.original_index) - Number(b.original_index));

  const vertices = rawNodes.map((node) => ({
    id: String(node.id),
    dev: coord2(node.dev),
    rest3d: coord3(node.rest3d ?? [node.dev?.[0], node.dev?.[1], 0]),
  }));

  const creases = (payload.edges || []).map((edge) => ({
    id: String(edge.id),
    vertices: [String(edge.vertices?.[0]), String(edge.vertices?.[1])],
    assignment: String(edge.assignment ?? "U"),
    role: String(edge.role ?? roleFromAssignment(edge.assignment)),
    target_fold_angle_deg: num(edge.target_fold_angle_deg),
  }));

  const welds = (payload.weld_records || []).map((rec) => normalizeWeldRecord(rec));

  const anchors = (payload.anchors || []).map((set) => ({
    id: String(set.id),
    label: set.label != null ? String(set.label) : "",
    axes: normalizeAxes(set.axes),
    vertex_ids: (set.vertex_ids || []).map(String),
  }));

  const params = {
    name: payload.name != null ? String(payload.name) : "",
    description: payload.description != null ? String(payload.description) : "",
    model_source: payload.model_source != null ? String(payload.model_source) : "json",
    default_progress: num(payload.default_progress ?? 1.0),
    stiffness: normalizeStiffness(payload.stiffness),
    units: payload.units ? sortKeysDeep(payload.units) : {},
    provenance: payload.provenance ? sortKeysDeep(payload.provenance) : {},
    // SEAM2 (A-dyn Seed contract): the deterministic seed/nudge that selects the
    // adopted branch lives in intent so the (typed model + seed) -> realization is
    // reproducible. Addresses themselves are branch-INDEPENDENT (minted at creation),
    // so C1 adopted-branch address determinism reduces to "record the seed here".
    branch_seed: payload.branch_seed != null ? sortKeysDeep(payload.branch_seed) : null,
  };

  return normalizeTypedModel({
    schema: TYPED_MODEL_SCHEMA,
    schema_version: TYPED_MODEL_SCHEMA_VERSION,
    params,
    vertices,
    creases,
    welds,
    anchors,
  });
}

function roleFromAssignment(assignment) {
  const a = String(assignment ?? "U");
  if (a === "B") return "boundary";
  if (a === "F") return "facet";
  return "crease";
}

function normalizeAxes(axes) {
  const a = Array.isArray(axes) ? axes : [1, 1, 1];
  return [0, 1, 2].map((i) => (Number(a[i]) ? 1 : 0));
}

function normalizeStiffness(stiffness) {
  const s = stiffness || {};
  const out = {};
  for (const key of Object.keys(s).sort()) {
    const v = s[key];
    out[key] = typeof v === "number" ? num(v) : v;
  }
  return out;
}

// Canonicalize a weld record losslessly (all original fields preserved, deterministic
// key order) while guaranteeing a `vertex_pairs` field holding the semantic-id pairs
// that actually get welded — the single source the union-find reads. Different record
// types encode that pair differently: `seam` uses `vertex_pairs`; `wedge_join` (β dart)
// uses `opposite_endpoints`. We derive `vertex_pairs` from whichever is present so the
// typed model always carries welds as semantic-id pairs regardless of record flavour.
function normalizeWeldRecord(rec) {
  const out = sortKeysDeep({ ...rec }); // lossless: keep every field, sorted for stability
  out.id = String(rec.id);
  out.type = String(rec.type ?? "seam");
  let pairs = null;
  if (Array.isArray(rec.vertex_pairs)) {
    pairs = rec.vertex_pairs.map((pair) => [String(pair[0]), String(pair[1])]);
  } else if (Array.isArray(rec.opposite_endpoints) && rec.opposite_endpoints.length === 2) {
    pairs = [[String(rec.opposite_endpoints[0]), String(rec.opposite_endpoints[1])]];
  } else {
    pairs = [];
  }
  out.vertex_pairs = pairs;
  if (Array.isArray(rec.edge_pairs)) out.edge_pairs = rec.edge_pairs.map((pair) => [String(pair[0]), String(pair[1])]);
  return out;
}

// Canonicalize a typed model into the one true shape (idempotent). Re-running this on
// its own output is a fixed point — this is what makes load->save bit-stable.
export function normalizeTypedModel(tm) {
  if (!tm || tm.schema !== TYPED_MODEL_SCHEMA) {
    throw new Error("normalizeTypedModel: expected " + TYPED_MODEL_SCHEMA);
  }
  return {
    schema: TYPED_MODEL_SCHEMA,
    schema_version: Number(tm.schema_version ?? TYPED_MODEL_SCHEMA_VERSION),
    params: {
      name: String(tm.params?.name ?? ""),
      description: String(tm.params?.description ?? ""),
      model_source: String(tm.params?.model_source ?? "json"),
      default_progress: num(tm.params?.default_progress ?? 1.0),
      stiffness: normalizeStiffness(tm.params?.stiffness),
      units: tm.params?.units ? sortKeysDeep(tm.params.units) : {},
      provenance: tm.params?.provenance ? sortKeysDeep(tm.params.provenance) : {},
      branch_seed: tm.params?.branch_seed != null ? sortKeysDeep(tm.params.branch_seed) : null,
    },
    vertices: (tm.vertices || []).map((v) => ({
      id: String(v.id),
      dev: coord2(v.dev),
      rest3d: coord3(v.rest3d),
    })),
    creases: (tm.creases || []).map((c) => ({
      id: String(c.id),
      vertices: [String(c.vertices[0]), String(c.vertices[1])],
      assignment: String(c.assignment ?? "U"),
      role: String(c.role ?? roleFromAssignment(c.assignment)),
      target_fold_angle_deg: num(c.target_fold_angle_deg),
    })),
    welds: (tm.welds || []).map(normalizeWeldRecord),
    anchors: (tm.anchors || []).map((a) => ({
      id: String(a.id),
      label: String(a.label ?? ""),
      axes: normalizeAxes(a.axes),
      vertex_ids: (a.vertex_ids || []).map(String),
    })),
  };
}

// Deterministic serialization of the typed model. Sorted keys, normalized numbers.
export function serializeTypedModel(tm) {
  return stableStringify(normalizeTypedModel(tm));
}

// Parse a serialized typed model (string or object) back into canonical form.
export function deserializeTypedModel(jsonOrObj) {
  const obj = typeof jsonOrObj === "string" ? JSON.parse(jsonOrObj) : jsonOrObj;
  return normalizeTypedModel(obj);
}

// True iff two typed models are structurally identical (after normalization).
export function typedModelsEqual(a, b) {
  return serializeTypedModel(a) === serializeTypedModel(b);
}

// ---------------------------------------------------------------------------
// C1 — address book (mint / anchor / alias-map), weld-stable id<->canonical
// ---------------------------------------------------------------------------

class UnionFind {
  constructor(n) {
    this.parent = Array.from({ length: n }, (_, i) => i);
    this.rank = new Array(n).fill(0);
  }
  find(x) {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]];
      x = this.parent[x];
    }
    return x;
  }
  union(a, b) {
    let ra = this.find(a);
    let rb = this.find(b);
    if (ra === rb) return;
    if (this.rank[ra] < this.rank[rb]) [ra, rb] = [rb, ra];
    this.parent[rb] = ra;
    if (this.rank[ra] === this.rank[rb]) this.rank[ra] += 1;
  }
}

function edgeKey(a, b) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

// Build the address book from a typed model. This is the authority B-session pulls
// id<->canonical from. Resolution is always  id -> anchor(original) -> canonical;
// the canonical numbering replicates solver.js modelFromFold EXACTLY (first-seen root
// in original-index order) so external addresses line up with the runtime model.
export function buildAddressBook(typedModel) {
  const tm = normalizeTypedModel(typedModel);

  // anchor: semantic id -> original index = position in vertices[] (pre-weld identity).
  const anchorOf = new Map();
  const idByAnchor = [];
  tm.vertices.forEach((v, index) => {
    anchorOf.set(v.id, index);
    idByAnchor[index] = v.id;
  });
  const originalCount = tm.vertices.length;

  // welds union original indices (mapped from semantic vertex pairs).
  const uf = new UnionFind(originalCount);
  const weldPairsOriginal = [];
  for (const rec of tm.welds) {
    for (const [idA, idB] of rec.vertex_pairs) {
      const a = anchorOf.get(idA);
      const b = anchorOf.get(idB);
      if (a == null || b == null) {
        throw new Error(`buildAddressBook: weld references unknown vertex (${idA} / ${idB})`);
      }
      weldPairsOriginal.push([a, b]);
      uf.union(a, b);
    }
  }

  const book = new AddressBook({ tm, anchorOf, idByAnchor, originalCount, uf, weldPairsOriginal });
  book._recompute();
  return book;
}

export class AddressBook {
  constructor(state) {
    this._tm = state.tm;
    this._anchorOf = state.anchorOf;          // id -> original index (immutable anchor)
    this._idByAnchor = state.idByAnchor;      // original index -> id
    this._originalCount = state.originalCount;
    this._uf = state.uf;                      // union-find over original indices
    this._weldPairsOriginal = state.weldPairsOriginal;
    // mint counters: keep minted ids collision-free & deterministic
    this._vertexMintCounter = 0;
    this._edgeMintCounter = nextEdgeNumber(this._tm.creases);
  }

  // --- canonical numbering (replicates modelFromFold) -----------------------
  _recompute() {
    const rootToCanonical = new Map();
    const originalToCanonical = new Array(this._originalCount);
    for (let i = 0; i < this._originalCount; i += 1) {
      const root = this._uf.find(i);
      if (!rootToCanonical.has(root)) rootToCanonical.set(root, rootToCanonical.size);
      originalToCanonical[i] = rootToCanonical.get(root);
    }
    this._originalToCanonical = originalToCanonical;
    this._canonicalCount = rootToCanonical.size;

    // merge groups: canonical index -> [semantic ids that resolve to it]
    const groups = new Map();
    for (let i = 0; i < this._originalCount; i += 1) {
      const c = originalToCanonical[i];
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push(this._idByAnchor[i]);
    }
    this._mergeGroups = groups;

    // edge canonical keys + alias groups (two creases collapsing to one hinge).
    const edgeKeyToIds = new Map();
    const edgeInfo = new Map();
    for (const crease of this._tm.creases) {
      const ca = this.resolveVertex(crease.vertices[0]);
      const cb = this.resolveVertex(crease.vertices[1]);
      const degenerate = ca === cb; // both endpoints welded together -> no hinge
      const key = degenerate ? `degenerate:${crease.id}` : edgeKey(ca, cb);
      if (!edgeKeyToIds.has(key)) edgeKeyToIds.set(key, []);
      edgeKeyToIds.get(key).push(crease.id);
      edgeInfo.set(crease.id, { key, canonical: degenerate ? [ca, cb] : [Math.min(ca, cb), Math.max(ca, cb)], degenerate });
    }
    this._edgeKeyToIds = edgeKeyToIds;
    this._edgeInfo = edgeInfo;
  }

  // --- vertex resolution (id -> canonical, ALWAYS via anchor) ----------------
  hasVertex(id) {
    return this._anchorOf.has(id);
  }

  anchor(id) {
    const a = this._anchorOf.get(id);
    if (a == null) throw new Error(`AddressBook: unknown vertex id ${id}`);
    return a;
  }

  // Resolve a semantic vertex id to its CURRENT canonical index. Stable across welds
  // because it routes through the immutable anchor, never a cached index.
  resolveVertex(id) {
    return this._originalToCanonical[this.anchor(id)];
  }

  // All semantic ids welded into the same logical vertex as `id` (includes `id`).
  aliasGroupForVertex(id) {
    const c = this.resolveVertex(id);
    return (this._mergeGroups.get(c) || [id]).slice();
  }

  // The deterministic representative id of a logical vertex (min id in its group).
  representativeVertex(id) {
    const group = this.aliasGroupForVertex(id);
    return group.slice().sort()[0];
  }

  // The deterministic representative semantic id for a canonical index (min id in the
  // merge group). Used to name a live pin (worker reports anchors by canonical index;
  // C1 resolves that back to a semantic address). Returns null if the index is unknown.
  representativeForCanonical(canonical) {
    const ids = this._mergeGroups.get(canonical);
    if (!ids || ids.length === 0) return null;
    return ids.slice().sort()[0];
  }

  // --- edge resolution (guard 2: vanished edge id resolves, never null) ------
  hasEdge(id) {
    return this._edgeInfo.has(id);
  }

  // Resolve a crease/edge id. Returns its canonical endpoint pair, whether it is
  // degenerate (endpoints welded), the full alias group (creases sharing the hinge),
  // and `merged` (true iff >1 crease maps to this hinge). A "vanished" edge — one whose
  // partner now owns the hinge — still resolves here with merged:true + aliasOf set;
  // it is NEVER null and NEVER points at a wrong element.
  resolveEdge(id) {
    const info = this._edgeInfo.get(id);
    if (!info) throw new Error(`AddressBook: unknown edge id ${id}`);
    const group = (this._edgeKeyToIds.get(info.key) || [id]).slice().sort();
    const representative = group[0];
    return {
      id,
      canonical: info.canonical.slice(),
      degenerate: info.degenerate,
      aliasGroup: group,
      representative,
      merged: group.length > 1,
      aliasOf: representative === id ? null : representative,
    };
  }

  // --- mint (stable id + fresh anchor; schema for phase3 allocator) ----------
  // Deterministic: counter-based, no randomness. A minted vertex gets the next
  // original index as its permanent anchor, so it survives subsequent welds the same
  // way loaded vertices do.
  mintVertexId() {
    let id;
    do {
      id = `v_mint${this._vertexMintCounter}`;
      this._vertexMintCounter += 1;
    } while (this._anchorOf.has(id));
    return id;
  }

  mintEdgeId() {
    let id;
    do {
      id = `e_${String(this._edgeMintCounter).padStart(3, "0")}`;
      this._edgeMintCounter += 1;
    } while (this._edgeInfo.has(id));
    return id;
  }

  // Add a vertex to the address space (phase1 schema demo of mint/anchor). Returns id.
  addVertex(dev, rest3d) {
    const id = this.mintVertexId();
    const anchor = this._originalCount;
    this._anchorOf.set(id, anchor);
    this._idByAnchor[anchor] = id;
    this._originalCount += 1;
    this._tm.vertices.push({ id, dev: coord2(dev), rest3d: coord3(rest3d ?? [dev?.[0], dev?.[1], 0]) });
    // grow union-find
    this._uf.parent[anchor] = anchor;
    this._uf.rank[anchor] = 0;
    this._recompute();
    return id;
  }

  // Weld two vertices by semantic id. Neither id is destroyed; both resolve to the
  // same canonical slot afterwards (explicit alias, never silent). Demonstrates the
  // C1 weld-stability invariant; the interactive editing allocator is phase3.
  applyWeld(idA, idB, recordMeta = {}) {
    const a = this.anchor(idA);
    const b = this.anchor(idB);
    this._uf.union(a, b);
    this._weldPairsOriginal.push([a, b]);
    const rec = normalizeWeldRecord({
      id: recordMeta.id ?? `weld_${this._tm.welds.length}`,
      type: recordMeta.type ?? "seam",
      vertex_pairs: [[idA, idB]],
      ...recordMeta,
    });
    this._tm.welds.push(rec);
    this._recompute();
    return rec;
  }

  // --- snapshots & external contract ----------------------------------------
  canonicalCount() {
    return this._canonicalCount;
  }

  originalToCanonical() {
    return this._originalToCanonical.slice();
  }

  // The authoritative id<->canonical maps B-session reads from. Recomputed from
  // anchor+weld state — never written as "id == index".
  authoritativeNodeMap() {
    return this._tm.vertices.map((v) => ({ id: v.id, canonical_index: this.resolveVertex(v.id) }));
  }

  authoritativeEdgeMap() {
    return this._tm.creases.map((c) => {
      const r = this.resolveEdge(c.id);
      return { id: c.id, canonical: r.canonical, degenerate: r.degenerate, merged: r.merged, aliasOf: r.aliasOf };
    });
  }

  // The versioned address_book block embedded in playgroundModel (B-session reads it
  // with zero code changes). Guard 1: schemaVersion present so fields can be added later.
  toAddressBookSchema() {
    const mergeGroups = {};
    for (const [canonical, ids] of this._mergeGroups.entries()) {
      mergeGroups[canonical] = ids.slice().sort();
    }
    // canonicalCount < originalCount  <=>  at least one weld actually collapsed nodes.
    // aliasGroupCount = number of canonical slots with >=2 semantic ids (the alias-bearing
    // ones). Consumers use these to assert a weld fixture is NON-VACUOUS (truly exercises
    // the index-shift) at generation time, not just "is welded" (S1, parent msg 2602).
    let aliasGroupCount = 0;
    for (const ids of this._mergeGroups.values()) if (ids.length >= 2) aliasGroupCount += 1;
    return {
      schemaVersion: ADDRESS_SCHEMA_VERSION,
      source: ADDRESS_SOURCE_C1,
      originalCount: this._originalCount,
      canonicalCount: this._canonicalCount,
      aliasGroupCount,
      // C1's recomputed original->canonical map. Carried here so getState can run the
      // EXACT S1 cross-check (worker live model.originalToCanonical == this) even on the
      // json/weld path where compactPlaygroundPayload drops payload.model (NobleMaxwell
      // msg 2608). This is the diffuser-critical welded path.
      originalToCanonical: this._originalToCanonical.slice(),
      vertices: this._tm.vertices.map((v) => {
        const canonical = this.resolveVertex(v.id);
        const rep = this.representativeVertex(v.id);
        return {
          id: v.id,
          anchor: this.anchor(v.id),
          canonical_index: canonical,
          aliasOf: rep === v.id ? null : rep,
        };
      }),
      edges: this._tm.creases.map((c) => this.resolveEdge(c.id)),
      anchors: this._tm.anchors.flatMap((set) =>
        set.vertex_ids.map((vid) => ({
          set_id: set.id,
          id: vid,
          canonical_index: this.resolveVertex(vid),
          aliasOf: this.representativeVertex(vid) === vid ? null : this.representativeVertex(vid),
          axes: set.axes.slice(),
        })),
      ),
      mergeGroups,
    };
  }
}

function nextEdgeNumber(creases) {
  let max = -1;
  for (const c of creases || []) {
    const m = /^e_(\d+)$/.exec(String(c.id));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

// ---------------------------------------------------------------------------
// Seam helper for B-session — build state.address in the parent-approved format
// ---------------------------------------------------------------------------

// Compose the external `state.address` block (the C1<->HEADLESS-0 agreed contract,
// parent-gated msg 2577) from a worker snapshot + the typed model. Hinge diagnostics
// are matched to edges by canonical endpoint pair. B-session MAY import this directly
// instead of re-deriving — it pulls id<->canonical only from the address book.
export function buildExternalAddress(snapshot, typedModel) {
  const book = buildAddressBook(typedModel);
  const positions = snapshot?.positions || [];
  const posOf = (canonical) => [
    num(positions[3 * canonical]),
    num(positions[3 * canonical + 1]),
    num(positions[3 * canonical + 2]),
  ];

  // index hinge diagnostics by sorted canonical endpoint key
  const hingeByKey = new Map();
  for (const h of snapshot?.hinges || []) {
    if (!Array.isArray(h.edge)) continue;
    const key = edgeKey(h.edge[0], h.edge[1]);
    if (!hingeByKey.has(key)) hingeByKey.set(key, h);
  }

  const vertices = book._tm.vertices.map((v) => {
    const canonical = book.resolveVertex(v.id);
    return { id: v.id, canonical_index: canonical, position: posOf(canonical) };
  });

  const edges = book._tm.creases.map((c) => {
    const r = book.resolveEdge(c.id);
    const hinge = r.degenerate ? null : hingeByKey.get(edgeKey(r.canonical[0], r.canonical[1]));
    // `c` is the crease being mapped; the prior `creases.find(x => x.id === c.id)`
    // re-scanned all creases to return `c` itself (ids are unique) — O(creases^2)
    // per buildExternalAddress (~26M cmp / 65ms per getState at 2601v). Use `c`
    // directly: O(n), behavior-identical (proven byte-equal on the 2601v box pleat).
    return {
      id: c.id,
      assignment: c.assignment,
      role: c.role,
      canonical: r.canonical,
      degenerate: r.degenerate,
      merged: r.merged,
      aliasOf: r.aliasOf,
      hingeIndex: hinge ? hinge.index : null,
      thetaDeg: hinge ? hinge.thetaDeg : null,
      restDeg: hinge ? hinge.restDeg : null,
      residualAbsDeg: hinge ? hinge.residualAbsDeg : null,
      isSimulationHinge: hinge != null,
    };
  });

  // Anchors: live pins win. A live session pins via setAnchors and the worker reports
  // EFFECTIVE pins in snapshot.anchors as {node: canonicalIndex, axes}; sheets carry no
  // static doc anchor sets. So when live anchors are present we build address.anchors
  // from them (canonical -> representative semantic id via C1), making C1 the single
  // generator of the external anchor address (B-session needs no override). When there
  // are no live pins, fall back to the document's static anchor sets.
  const liveAnchors = (snapshot?.anchors || []).filter((a) => Number.isInteger(Number(a.node)));
  let anchors;
  if (liveAnchors.length > 0) {
    anchors = liveAnchors.map((a) => {
      const canonical = Number(a.node);
      return { id: book.representativeForCanonical(canonical), canonical_index: canonical, axes: normalizeAxes(a.axes) };
    });
  } else {
    anchors = book._tm.anchors.flatMap((set) =>
      set.vertex_ids.map((vid) => ({ id: vid, canonical_index: book.resolveVertex(vid), axes: normalizeAxes(set.axes) })),
    );
  }

  return {
    schemaVersion: ADDRESS_SCHEMA_VERSION,
    // builder marker (S2): the C1 generator emits the full alias-safe shape
    // (edges[].{degenerate,merged,aliasOf}, addressBook). A non-C1 fallback builder
    // (e.g. for non-playground_v1 docs) MUST set source:"fallback" so consumers can
    // detect that the alias-safety fields are absent without relying on schemaVersion.
    source: ADDRESS_SOURCE_C1,
    vertices,
    edges,
    anchors,
    addressBook: book.toAddressBookSchema(),
  };
}

// ---------------------------------------------------------------------------
// S1 — canonical-numbering consistency check (the API version of CLAUDE.md #8)
// ---------------------------------------------------------------------------

// Cross-check the address book's RECOMPUTED canonical numbering against the runtime
// truth carried by a payload (and, optionally, the live positions array). The two
// numberings have different origins — the address book recomputes from the typed model
// via union-find, while the worker assigns indices itself — so if `extractTypedModel`'s
// payload-order fallback (no original_index) diverges from the solver's original-index
// order, `position` (canonical-indexed) is silently wrong and parity stays green because
// both sessions share the error. This surfaces that divergence as DATA, not a guess.
//
// Returns { ok, issues: [...] }. Callers (getState) should LOUD-FAIL on !ok rather than
// silently falling back. Cheap: O(V+E).
export function checkCanonicalConsistency(book, payload, options = {}) {
  const issues = [];
  const model = payload?.model;
  if (model) {
    if (Number.isInteger(Number(model.node_count)) && book.canonicalCount() !== Number(model.node_count)) {
      issues.push(`canonicalCount ${book.canonicalCount()} != model.node_count ${model.node_count}`);
    }
    const expected = model.original_to_canonical;
    if (Array.isArray(expected)) {
      const got = book.originalToCanonical();
      if (got.length !== expected.length) {
        issues.push(`original_to_canonical length ${got.length} != ${expected.length}`);
      } else {
        for (let i = 0; i < expected.length; i += 1) {
          if (got[i] !== Number(expected[i])) {
            issues.push(`original_to_canonical[${i}] recomputed ${got[i]} != runtime ${expected[i]}`);
            break;
          }
        }
      }
    }
  }
  for (const node of payload?.nodes || []) {
    if (!Number.isInteger(Number(node.canonical_index))) continue;
    if (!book.hasVertex(node.id)) {
      issues.push(`node ${node.id} present in payload but missing from address book`);
      continue;
    }
    const got = book.resolveVertex(node.id);
    if (got !== Number(node.canonical_index)) {
      issues.push(`resolveVertex(${node.id}) recomputed ${got} != node.canonical_index ${node.canonical_index}`);
    }
  }
  const positions = options.positions;
  if (Array.isArray(positions)) {
    if (positions.length % 3 !== 0) {
      issues.push(`positions length ${positions.length} not a multiple of 3`);
    } else if (positions.length / 3 !== book.canonicalCount()) {
      issues.push(`positions node count ${positions.length / 3} != canonicalCount ${book.canonicalCount()}`);
    }
  }
  return { ok: issues.length === 0, issues };
}

// Throwing variant for callers that want a hard gate.
export function assertCanonicalConsistency(book, payload, options = {}) {
  const { ok, issues } = checkCanonicalConsistency(book, payload, options);
  if (!ok) throw new Error(`address canonical-numbering mismatch:\n  - ${issues.join("\n  - ")}`);
}

// ---------------------------------------------------------------------------
// S4 — single shared adapter: typed model -> validate() structural-gate design
// ---------------------------------------------------------------------------

// Project the typed model onto the FLAT developable (pre-weld) CP that validate()'s
// STRUCTURAL gate consumes: 2D dev coords, edges_vertices in ORIGINAL-index space, and
// weld_pairs in ORIGINAL-index space. This is the one true adapter — consumers must NOT
// roll their own id->index scheme (that was a third, parallel numbering). Crucially it
// NEVER uses post-weld canonical indices: feeding canonical indices into edges_vertices
// is exactly the §6.5 C1 trap the §5 diffuser (welded/closed) would step on during
// post-weld validation. Original indices = the immutable anchors, so this is trap-safe.
//
// NOTE: getState.address.position is REALIZED 3D and is NOT a structural-gate input — it
// is the input for the physics/authenticity gate (gate ②). Structural gate => this
// adapter (flat dev CP); physics gate => getState realized positions.
//
// ORIENTABILITY (S4 silent-failure, SunnyOstwald msg 2603): the orientability gate needs
// faces. The typed model is intent-only and carries NO faces (raising faces from a planar
// CP needs min-cycle extraction), so WITHOUT face data validate()'s orientability gate is
// `applicable:false` and a non-orientable (Möbius) weld SILENTLY passes — the §5 diffuser
// post-weld trap. The compiled model already has canonical (post-weld) `triangles`, so the
// caller passes them in: `typedModelToValidateDesign(tm, { triangles: payload.model.triangles })`.
// validate() consumes `triangles` AS-IS (already canonical); `faces` (original indices) is
// the alternative and validate() remaps it via weld_pairs. Pass exactly one. When neither is
// given we tag metadata.orientabilityInput="absent" so callers can detect (not silently miss)
// that orientability won't run.
export function typedModelToValidateDesign(typedModel, options = {}) {
  const tm = normalizeTypedModel(typedModel);
  const indexOf = new Map();
  tm.vertices.forEach((v, i) => indexOf.set(v.id, i)); // original index == anchor == array pos
  const idx = (id, ctx) => {
    const i = indexOf.get(id);
    if (i == null) throw new Error(`typedModelToValidateDesign: ${ctx} references unknown vertex ${id}`);
    return i;
  };

  const vertices_coords = tm.vertices.map((v) => [v.dev[0], v.dev[1]]);
  const edges_vertices = [];
  const edges_assignment = [];
  const edges_foldAngle = [];
  const x_origami_design_edge_ids = [];
  for (const c of tm.creases) {
    edges_vertices.push([idx(c.vertices[0], `crease ${c.id}`), idx(c.vertices[1], `crease ${c.id}`)]);
    edges_assignment.push(c.assignment);
    edges_foldAngle.push(c.target_fold_angle_deg);
    x_origami_design_edge_ids.push(c.id);
  }
  const weld_pairs = [];
  for (const rec of tm.welds) {
    for (const [idA, idB] of rec.vertex_pairs) {
      weld_pairs.push([idx(idA, `weld ${rec.id}`), idx(idB, `weld ${rec.id}`)]);
    }
  }

  const design = {
    // FLAT developable (pre-weld) CP in ORIGINAL-index space — never post-weld canonical.
    vertices_coords,
    edges_vertices,
    edges_assignment,
    edges_foldAngle,
    weld_pairs,
    x_origami_design_vertex_ids: tm.vertices.map((v) => v.id),
    x_origami_design_edge_ids,
    metadata: { source: "typedModelToValidateDesign", typed_model_schema: tm.schema },
  };

  // Face data for the orientability gate (see note above). triangles=canonical (as-is);
  // faces=original indices (validate remaps via weld_pairs). Pass exactly one.
  const triangles = options.triangles;
  const faces = options.faces ?? options.faces_vertices;
  if (Array.isArray(triangles) && triangles.length) {
    design.triangles = triangles.map((t) => t.map(Number));
    design.metadata.orientabilityInput = "triangles_canonical";
  } else if (Array.isArray(faces) && faces.length) {
    design.faces_vertices = faces.map((f) => f.map(Number));
    design.metadata.orientabilityInput = "faces_original";
  } else {
    // No face data: orientability cannot run. Surface it loudly so a welded/closed design
    // (diffuser) is never assumed orientable just because the gate was N/A.
    design.metadata.orientabilityInput = "absent";
    design.metadata.orientabilityWarning =
      tm.welds.length > 0
        ? "welded design with no faces/triangles — orientability gate will be N/A (non-orientable welds pass silently); pass options.triangles=model.triangles"
        : "no faces/triangles — orientability gate N/A";
  }
  return design;
}

// Alias matching SunnyOstwald's B-validate reference name (msg 2603). Same contract.
export const designFromTypedModel = typedModelToValidateDesign;
