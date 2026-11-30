const DEFAULT_TIMEOUT_MS = 15000;

export class OrigamiSimulatorOracle {
  constructor(options = {}) {
    if (typeof document === "undefined") {
      throw new Error("OrigamiSimulatorOracle requires a browser document");
    }
    const src = options.src || new URL("./index.html?noDefault=1", import.meta.url).href;
    this.timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    this.targetOrigin = options.targetOrigin || "*";
    this.latestPositions = null;
    this.latestMetrics = null;
    this._waiters = new Set();
    this._acks = new Set();
    this._requestSeq = 0;
    this._readyResolve = null;
    this._readyReject = null;
    this.ready = new Promise((resolve, reject) => {
      this._readyResolve = resolve;
      this._readyReject = reject;
    });

    this.iframe = document.createElement("iframe");
    this.iframe.src = src;
    this.iframe.title = "Origami Simulator oracle";
    // OS needs a real WebGL viewport: a 1x1 iframe gives canvas clientW/H=0 and the
    // GPU solver never converges (residual error stays ~2% even when flat). Keep it
    // offscreen (left:-10000px) but at a real, non-zero size.
    const width = options.width || 1024;
    const height = options.height || 768;
    if (options.hidden !== false) {
      Object.assign(this.iframe.style, {
        position: "fixed",
        width: `${width}px`,
        height: `${height}px`,
        left: "-10000px",
        top: "0",
        border: "0",
        pointerEvents: "none",
      });
      this.iframe.setAttribute("aria-hidden", "true");
      this.iframe.tabIndex = -1;
    } else {
      this.iframe.style.width = `${width}px`;
      this.iframe.style.height = `${height}px`;
    }

    this._onMessage = this._onMessage.bind(this);
    window.addEventListener("message", this._onMessage);
    (options.container || document.body).appendChild(this.iframe);

    this._readyTimer = window.setTimeout(() => {
      this._readyReject?.(new Error("Timed out waiting for Origami Simulator iframe"));
    }, this.timeoutMs);
  }

  dispose() {
    window.removeEventListener("message", this._onMessage);
    window.clearTimeout(this._readyTimer);
    this.iframe.remove();
    this._rejectWaiters(new Error("OrigamiSimulatorOracle disposed"));
  }

  async loadFold(fold, options = {}) {
    const doc = extractFoldDocument(fold);
    const requestId = this._nextRequestId("importFold");
    const wait = this._waitForNextPositions(options.timeoutMs, requestId);
    await this._post({ op: "importFold", fold: doc, requestId });
    const frame = await wait;
    if (options.settleSteps) return this.step(options.settleSteps, options);
    return frame;
  }

  async loadSvg(svg, options = {}) {
    const requestId = this._nextRequestId("importSVG");
    const wait = this._waitForNextPositions(options.timeoutMs, requestId);
    await this._post({
      op: "importSVG",
      svg,
      filename: options.filename || "oracle.svg",
      vertTol: options.vertTol,
      requestId,
    });
    const frame = await wait;
    if (options.settleSteps) return this.step(options.settleSteps, options);
    return frame;
  }

  async loadDemoSvg(assetPath = "assets/Tessellations/miura-ori.svg", options = {}) {
    const response = await fetch(new URL(assetPath, import.meta.url), { cache: "no-store" });
    if (!response.ok) throw new Error(`Failed to fetch ${assetPath}: ${response.status}`);
    const svg = await response.text();
    return this.loadSvg(svg, { filename: assetPath.split("/").pop(), ...options });
  }

  async loadConvertedFold(url = "../data/converted/miura-ori.json", options = {}) {
    const response = await fetch(new URL(url, import.meta.url), { cache: "no-store" });
    if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status}`);
    const payload = await response.json();
    return this.loadFold(payload, options);
  }

  async setCreasePercent(percent) {
    await this._post({ op: "setCreasePercent", percent });
    return this.getMetrics();
  }

  async configure(options = {}) {
    return this._post({ op: "configure", options });
  }

  async reset(options = {}) {
    const requestId = this._nextRequestId("reset");
    const wait = this._waitForNextPositions(options.timeoutMs, requestId);
    await this._post({ op: "reset", requestId });
    return wait;
  }

  async step(steps = 100, options = {}) {
    const requestId = this._nextRequestId("step");
    const wait = this._waitForNextPositions(options.timeoutMs, requestId);
    await this._post({ op: "step", steps, requestId });
    return wait;
  }

  async pumpFrame(options = {}) {
    if (options.percent != null) await this.setCreasePercent(options.percent);
    const chunks = Math.max(1, Math.floor(Number(options.chunks ?? 1)));
    const steps = Math.max(0, Math.floor(Number(options.steps ?? options.stepsPerChunk ?? 100)));
    let frame = null;
    for (let i = 0; i < chunks; i += 1) {
      frame = await this.step(steps, options);
    }
    return frame;
  }

  // Step in chunks until the model reaches equilibrium: either the true edge
  // stretch drops below `stretchTol`, or the solver residual drops below
  // `residTol`, or `maxSteps`/`maxMs` is exhausted. miura-ori is rigidly foldable
  // (isometric) at every fold angle, so a settled state should have ~0 stretch;
  // OS is underdamped (percentDamping 0.45) and rings, so mid-fold needs many
  // frames. We do NOT early-break on "small delta" — that false-positives on slow
  // underdamped convergence and was the cause of the spurious mid-fold transients.
  async settle(options = {}) {
    const chunk = options.chunk || 300;
    const maxSteps = options.maxSteps || 60000;
    const maxMs = options.maxMs || 20000;
    const stretchTol = options.stretchTol != null ? options.stretchTol : 0.008; // 0.8%
    const residTol = options.residTol != null ? options.residTol : 0.2; // maxNodeError %
    const t0 = (window.performance && performance.now ? performance.now() : Date.now());
    let stepped = 0;
    let frame = null;
    const trace = [];
    while (stepped < maxSteps) {
      frame = await this.step(chunk, options);
      stepped += chunk;
      const err = frame.metrics ? frame.metrics.maxNodeError : Infinity;
      const stretch = frame.metrics?.strain?.maxStretch ?? Infinity;
      trace.push({ stepped, maxNodeError: +err.toFixed(3), maxStretch: +(stretch * 100).toFixed(3) });
      if (stretch <= stretchTol || err <= residTol) break;
      const elapsed = (window.performance && performance.now ? performance.now() : Date.now()) - t0;
      if (elapsed > maxMs) break;
    }
    return { frame, stepped, trace };
  }

  async getPositions(options = {}) {
    const requestId = this._nextRequestId("getPositions");
    const wait = this._waitForNextPositions(options.timeoutMs, requestId);
    await this._post({ op: "getPositions", requestId });
    const frame = await wait;
    return frame.positions;
  }

  getMetrics() {
    return this.latestMetrics ? { ...this.latestMetrics } : null;
  }

  async pause() {
    return this._post({ op: "pause" });
  }

  async resume() {
    return this._post({ op: "resume" });
  }

  async setNumSteps(steps) {
    return this._post({ op: "setNumSteps", steps });
  }

  _onMessage(event) {
    if (event.source !== this.iframe.contentWindow) return;
    const data = event.data;
    if (!data || data.from !== "OrigamiSimulator") return;
    if (data.status === "ready") {
      window.clearTimeout(this._readyTimer);
      this._readyResolve(this);
      return;
    }
    if (data.op === "osPositions") {
      const positions = data.positions instanceof Float32Array
        ? data.positions
        : new Float32Array(data.positions || []);
      this.latestPositions = positions;
      this.latestMetrics = {
        frame: data.frame || 0,
        substeps: data.substeps || 0,
        creasePercent: data.creasePercent || 0,
        globalError: data.globalError || 0,
        maxNodeError: data.maxNodeError || 0,
        nodeCount: data.nodeCount || positions.length / 3,
        requestId: data.requestId || null,
        importSeq: data.importSeq || 0,
        strain: data.strain || null,
        timestamp: data.timestamp || 0,
      };
      this._resolvePositionWaiters({ positions, metrics: this.getMetrics(), requestId: data.requestId || null });
      return;
    }
    if (data.op === "osAck") {
      for (const waiter of Array.from(this._acks)) {
        const opMatches = !waiter.requestOp || waiter.requestOp === data.requestOp;
        const requestMatches = !waiter.requestId || waiter.requestId === data.requestId;
        if (opMatches && requestMatches) {
          this._acks.delete(waiter);
          window.clearTimeout(waiter.timer);
          waiter.resolve(data);
        }
      }
      return;
    }
    if (data.op === "osError") {
      const error = new Error(data.message || `Origami Simulator oracle error: ${data.requestOp || "unknown op"}`);
      error.payload = data;
      this._rejectMatching(data.requestOp, data.requestId || null, error);
    }
  }

  async _post(message) {
    await this.ready;
    const requestId = message.requestId || this._nextRequestId(message.op || "request");
    const tagged = { ...message, requestId };
    const ack = this._waitForAck(tagged.op, requestId);
    this.iframe.contentWindow.postMessage(tagged, this.targetOrigin);
    return ack;
  }

  _nextRequestId(op) {
    this._requestSeq += 1;
    return `${op || "os"}:${this._requestSeq}`;
  }

  _waitForNextPositions(timeoutMs = this.timeoutMs, requestId = null) {
    return new Promise((resolve, reject) => {
      const waiter = {
        requestId,
        resolve,
        reject,
        timer: window.setTimeout(() => {
          this._waiters.delete(waiter);
          reject(new Error("Timed out waiting for OS positions"));
        }, timeoutMs),
      };
      this._waiters.add(waiter);
    });
  }

  _waitForAck(requestOp, requestId = null) {
    return new Promise((resolve, reject) => {
      const waiter = {
        requestOp,
        requestId,
        resolve,
        reject,
        timer: window.setTimeout(() => {
          this._acks.delete(waiter);
          reject(new Error(`Timed out waiting for OS ack: ${requestOp}`));
        }, this.timeoutMs),
      };
      this._acks.add(waiter);
    });
  }

  _resolvePositionWaiters(frame) {
    for (const waiter of Array.from(this._waiters)) {
      if (waiter.requestId && waiter.requestId !== frame.requestId) continue;
      this._waiters.delete(waiter);
      window.clearTimeout(waiter.timer);
      waiter.resolve(frame);
    }
  }

  _rejectMatching(requestOp, requestId, error) {
    for (const waiter of Array.from(this._waiters)) {
      if (requestId && waiter.requestId && waiter.requestId !== requestId) continue;
      this._waiters.delete(waiter);
      window.clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    for (const waiter of Array.from(this._acks)) {
      const opMatches = !requestOp || !waiter.requestOp || waiter.requestOp === requestOp;
      const requestMatches = !requestId || !waiter.requestId || waiter.requestId === requestId;
      if (!opMatches || !requestMatches) continue;
      this._acks.delete(waiter);
      window.clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  _rejectWaiters(error) {
    for (const waiter of Array.from(this._waiters)) {
      this._waiters.delete(waiter);
      window.clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    for (const waiter of Array.from(this._acks)) {
      this._acks.delete(waiter);
      window.clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }
}

export function createOrigamiSimulatorOracle(options) {
  return new OrigamiSimulatorOracle(options);
}

export function extractFoldDocument(payload) {
  if (!payload || typeof payload !== "object") throw new Error("Missing FOLD payload");
  if (isFoldDocument(payload)) return payload;
  for (const key of ["fold", "foldDoc", "fold_doc", "sourceFold"]) {
    if (isFoldDocument(payload[key])) return payload[key];
  }
  if (payload.schema === "origami_design_playground_v1") return playgroundV1ToFold(payload);
  throw new Error("Payload is not a FOLD document or supported playground_v1 model");
}

export function playgroundV1ToFold(doc) {
  const nodes = doc.nodes || [];
  const edges = doc.edges || [];
  const triangles = doc.model?.triangles || [];
  if (!nodes.length || !edges.length || !triangles.length) {
    throw new Error("playground_v1 document is missing nodes, edges, or model.triangles");
  }

  const edges_vertices = edges.map((edge) => edge.canonical || edge.vertices);
  const edges_assignment = edges.map((edge) => edge.assignment || "U");
  const edges_foldAngle = edges.map((edge) => edge.target_fold_angle_deg || 0);

  // (BraveGuericke) systemic bug fix: our model edges only list the boundary + M/V crease
  // edges. The face triangulation adds a DIAGONAL per panel that is NOT present in `edges`,
  // so OS (which builds a crease only for each edge in edges_vertices, see pattern.js
  // getFacesAndVerticesForEdges) never makes a crease for those diagonals. Without a crease,
  // panelStiffness never clamps them -> the two triangles of a panel hinge freely about the
  // diagonal -> panels flex/buckle (mapfold facet bend ~70deg; miura too). Emit each missing
  // triangle diagonal as a FLAT facet crease ("F", foldAngle 0): OS assigns crease type by
  // foldAngle (model.js: type = angle!=0 ? 1 : 0), so angle 0 -> type-0 panel crease which
  // gets panelStiffness (crease.js:46) and targets a flat dihedral at every fold percent,
  // keeping the panel planar without participating in the fold motion.
  const edgeKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const existing = new Set();
  for (const ev of edges_vertices) {
    if (Array.isArray(ev) && ev.length >= 2) existing.add(edgeKey(ev[0], ev[1]));
  }
  const diagonalSeen = new Set();
  for (const tri of triangles) {
    const triEdges = [[tri[0], tri[1]], [tri[1], tri[2]], [tri[2], tri[0]]];
    for (const [a, b] of triEdges) {
      const key = edgeKey(a, b);
      if (existing.has(key) || diagonalSeen.has(key)) continue; // already a model edge, or already emitted
      diagonalSeen.add(key);
      edges_vertices.push([a, b]);
      edges_assignment.push("F");
      edges_foldAngle.push(0);
    }
  }

  const fold = {
    file_spec: 1.1,
    file_creator: "origami-design webdemo/os_oracle/oracle.mjs",
    file_title: doc.name || "playground_v1",
    vertices_coords: nodes.map((node) => node.dev || [node.rest3d?.[0] || 0, node.rest3d?.[1] || 0]),
    edges_vertices,
    edges_assignment,
    edges_foldAngle,
    faces_vertices: triangles.map((tri) => tri.slice()),
  };
  if (edges_assignment.includes("C")) addSortedVertexAdjacency(fold);
  return fold;
}

// OS splits cut ("C") edges in pattern.js splitCuts, which walks each vertex's edges in angular
// order and so needs fold.vertices_vertices (sorted) and fold.vertices_edges. OS's own SVG
// importer builds both before processFold (pattern.js loadSVG -> sort_vertices_vertices); a FOLD
// sent via importFold had neither, so every kirigami model threw in sortVerticesEdges and never
// folded. Sort counterclockwise in the flat 2D development, as FOLD's sort_vertices_vertices does
// (processFold lifts coords to 3D before splitCuts runs, so sorting must happen here).
function addSortedVertexAdjacency(fold) {
  const coords = fold.vertices_coords;
  const neighbors = coords.map(() => []);
  const incident = coords.map(() => []);
  fold.edges_vertices.forEach(([a, b], edgeIndex) => {
    incident[a].push(edgeIndex);
    incident[b].push(edgeIndex);
    if (!neighbors[a].includes(b)) neighbors[a].push(b);
    if (!neighbors[b].includes(a)) neighbors[b].push(a);
  });
  fold.vertices_vertices = neighbors.map((list, v) => {
    const [x0, y0] = coords[v];
    return list
      .map((n) => ({ n, angle: Math.atan2(coords[n][1] - y0, coords[n][0] - x0) }))
      .sort((p, q) => p.angle - q.angle)
      .map((entry) => entry.n);
  });
  fold.vertices_edges = incident;
  return fold;
}

function isFoldDocument(value) {
  return !!value
    && Array.isArray(value.vertices_coords)
    && Array.isArray(value.edges_vertices)
    && Array.isArray(value.faces_vertices);
}
