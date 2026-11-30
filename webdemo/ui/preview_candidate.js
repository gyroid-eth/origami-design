const VERDICTS = new Set(["proposed", "evaluated", "rejected"]);
const HISTORY_LIMIT = 12;
const REJECTED_HOLD_MS = 1200;
const FADE_MS = 180;
const REDUCED_FADE_MS = 120;

const VERDICT_STYLE = {
  proposed: { color: "#9aacbe", opacity: 0.52, chip: "PROPOSED" },
  evaluated: { color: "#c8d8e8", opacity: 0.66, chip: "EVALUATED · UNCAL" },
  rejected: { color: "#c47a6a", opacity: 0.54, chip: "REJECTED" },
};

function cloneJson(value) {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function flatPositions(value) {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) return [];
  const rows = Array.from(value);
  const flat = Array.isArray(rows[0]) ? rows.flat() : rows;
  return flat.map(Number);
}

function positionsFromPayload(payload) {
  const candidates = [
    payload?.current_state?.positions,
    payload?.current_state?.relaxed_3d,
    payload?.model?.positions0,
  ];
  for (const candidate of candidates) {
    const positions = flatPositions(candidate);
    if (positions.length >= 6 && positions.length % 3 === 0 && positions.every(Number.isFinite)) return positions;
  }
  throw new TypeError("previewCandidate model needs finite current_state.positions, relaxed_3d, or model.positions0");
}

function addPair(out, seen, pair, nodeCount) {
  if (!Array.isArray(pair) || pair.length < 2) return;
  const a = Number(pair[0]);
  const b = Number(pair[1]);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= nodeCount || b >= nodeCount || a === b) return;
  const key = a < b ? `${a},${b}` : `${b},${a}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(a < b ? [a, b] : [b, a]);
}

function edgePairsFromPayload(payload, nodeCount) {
  const out = [];
  const seen = new Set();
  for (const edge of payload?.edges || []) addPair(out, seen, edge?.canonical, nodeCount);
  if (!out.length) {
    for (const hinge of payload?.model?.hinges || []) {
      if (hinge?.kind !== "facet_bend") addPair(out, seen, hinge?.edge, nodeCount);
    }
    for (const bar of payload?.model?.bars || []) addPair(out, seen, [bar?.i, bar?.j], nodeCount);
  }
  if (!out.length) {
    for (const triangle of payload?.model?.triangles || []) {
      addPair(out, seen, [triangle?.[0], triangle?.[1]], nodeCount);
      addPair(out, seen, [triangle?.[1], triangle?.[2]], nodeCount);
      addPair(out, seen, [triangle?.[2], triangle?.[0]], nodeCount);
    }
  }
  if (!out.length) throw new TypeError("previewCandidate model has no drawable edges");
  return out;
}

function cpEdgeKey(canonical, vertices) {
  const pair = Array.isArray(canonical) && canonical.length >= 2
    ? canonical.slice(0, 2).map(Number)
    : [];
  if (pair.every(Number.isInteger)) return pair[0] < pair[1] ? `c:${pair[0]},${pair[1]}` : `c:${pair[1]},${pair[0]}`;
  const ids = Array.isArray(vertices) ? vertices.slice(0, 2).map(String) : [];
  if (ids.length < 2 || !ids[0] || !ids[1]) return null;
  ids.sort();
  return `v:${ids[0]},${ids[1]}`;
}

function finiteDev(value) {
  if (!Array.isArray(value) || value.length < 2) return null;
  const out = [Number(value[0]), Number(value[1])];
  return out.every(Number.isFinite) ? out : null;
}

function cpRowsFromPayload(payload) {
  if (!Array.isArray(payload?.nodes) || !Array.isArray(payload?.edges)) return null;
  const byId = new Map();
  const byCanonical = new Map();
  for (const [index, node] of payload.nodes.entries()) {
    const dev = finiteDev(node?.dev) || finiteDev(node?.rest3d);
    if (!dev) continue;
    byId.set(String(node?.id ?? `v_${index}`), dev);
    const canonical = Number(node?.canonical_index ?? node?.canonicalIndex ?? index);
    if (Number.isInteger(canonical) && !byCanonical.has(canonical)) byCanonical.set(canonical, dev);
  }
  const rows = [];
  for (const edge of payload.edges) {
    const assignment = String(edge?.assignment || "U").toUpperCase();
    const role = String(edge?.role || "crease").toLowerCase();
    if (role === "facet" || !(role === "crease" || role === "seam" || assignment === "M" || assignment === "V")) continue;
    const canonical = Array.isArray(edge?.canonical) ? edge.canonical.slice(0, 2).map(Number) : [];
    const vertices = Array.isArray(edge?.vertices) ? edge.vertices.slice(0, 2).map(String) : [];
    const key = cpEdgeKey(canonical, vertices);
    const aDev = canonical.length >= 2 ? byCanonical.get(canonical[0]) : byId.get(vertices[0]);
    const bDev = canonical.length >= 2 ? byCanonical.get(canonical[1]) : byId.get(vertices[1]);
    if (!key || !aDev || !bDev) continue;
    rows.push({ key, assignment, role, aDev: aDev.slice(), bDev: bDev.slice() });
  }
  return { rows };
}

function sameSegment(a, b, tolerance = 1.0e-7) {
  const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  return (distance(a.aDev, b.aDev) <= tolerance && distance(a.bDev, b.bDev) <= tolerance)
    || (distance(a.aDev, b.bDev) <= tolerance && distance(a.bDev, b.aDev) <= tolerance);
}

export function diffCandidateCp(candidateCp, committedPattern) {
  if (!candidateCp) {
    return {
      dataAvailable: false,
      visible: false,
      diffEdgeCount: 0,
      addedEdgeCount: 0,
      changedEdgeCount: 0,
      flippedEdgeCount: 0,
      removedEdgeCount: 0,
      unchangedEdgeCount: 0,
      message: "No CP change · 3D geometry only.",
      rows: [],
    };
  }
  const committed = cpRowsFromPayload({
    nodes: committedPattern?.nodes,
    edges: committedPattern?.edges,
  }) || { rows: [] };
  const committedByKey = new Map(committed.rows.map((row) => [row.key, row]));
  const candidateKeys = new Set(candidateCp.rows.map((row) => row.key));
  const rows = candidateCp.rows.map((row) => {
    const base = committedByKey.get(row.key);
    if (!base) return { ...row, kind: "added" };
    const flipped = (row.assignment === "M" || row.assignment === "V")
      && (base.assignment === "M" || base.assignment === "V")
      && row.assignment !== base.assignment;
    if (flipped) return { ...row, kind: "flipped", previousAssignment: base.assignment };
    if (!sameSegment(row, base) || row.role !== base.role) return { ...row, kind: "changed" };
    return { ...row, kind: "unchanged" };
  });
  for (const row of committed.rows) {
    if (!candidateKeys.has(row.key)) rows.push({ ...row, kind: "removed" });
  }
  const count = (kind) => rows.filter((row) => row.kind === kind).length;
  const addedEdgeCount = count("added");
  const changedEdgeCount = count("changed");
  const flippedEdgeCount = count("flipped");
  const removedEdgeCount = count("removed");
  const unchangedEdgeCount = count("unchanged");
  const diffEdgeCount = addedEdgeCount + changedEdgeCount + flippedEdgeCount + removedEdgeCount;
  return {
    dataAvailable: true,
    visible: diffEdgeCount > 0,
    diffEdgeCount,
    addedEdgeCount,
    changedEdgeCount,
    flippedEdgeCount,
    removedEdgeCount,
    unchangedEdgeCount,
    message: diffEdgeCount > 0
      ? `${diffEdgeCount} CP change${diffEdgeCount === 1 ? "" : "s"} · uncommitted.`
      : "No CP change · candidate CP matches committed CP.",
    rows,
  };
}

export function normalizePreviewCandidate(payload) {
  if (!payload || typeof payload !== "object") throw new TypeError("previewCandidate expects an object payload");
  if (!payload.model || payload.model.schema !== "origami_design_playground_v1") {
    throw new TypeError("previewCandidate model must be an origami_design_playground_v1 payload");
  }
  const id = String(payload.id ?? "").trim();
  const label = String(payload.label ?? "").trim();
  const rationale = String(payload.rationale ?? "").trim();
  const verdict = String(payload.verdict ?? "").trim().toLowerCase();
  if (!id) throw new TypeError("previewCandidate id is required");
  if (!label) throw new TypeError("previewCandidate label is required");
  if (!rationale) throw new TypeError("previewCandidate rationale is required");
  if (!VERDICTS.has(verdict)) throw new TypeError('previewCandidate verdict must be "proposed", "evaluated", or "rejected"');
  const model = cloneJson(payload.model);
  const positions = positionsFromPayload(model);
  const edgePairs = edgePairsFromPayload(model, positions.length / 3);
  const candidateCp = cpRowsFromPayload(model);
  return {
    id,
    label,
    rationale,
    verdict,
    scores: payload.scores == null ? null : cloneJson(payload.scores),
    model,
    positions,
    edgePairs,
    candidateCp,
  };
}

function installStyle() {
  if (document.getElementById("previewCandidateStyle")) return;
  const style = document.createElement("style");
  style.id = "previewCandidateStyle";
  style.textContent = `
    .preview-candidate-layer { position:absolute; inset:0; z-index:4; width:100%; height:100%; pointer-events:none; overflow:hidden; contain:paint; clip-path:inset(0); opacity:0; transition:opacity ${FADE_MS}ms cubic-bezier(.23,1,.32,1); }
    .preview-candidate-layer.is-visible { opacity:var(--preview-opacity,.52); }
    .preview-candidate-layer path { fill:none; stroke:var(--preview-color,#9aacbe); stroke-width:1.45; stroke-dasharray:5 5; vector-effect:non-scaling-stroke; stroke-linecap:butt; }
    .preview-stream { position:absolute; top:112px; right:12px; z-index:7; width:min(232px,34%); max-height:min(238px,36%); display:none; flex-direction:column; border:1px solid #252d3d; border-radius:0; background:rgba(23,27,34,.92); box-shadow:none; color:#e8eef5; font:10px/1.42 'Menlo','Monaco','Lucida Console',monospace; pointer-events:auto; }
    .preview-stream.has-history { display:flex; }
    .preview-stream-head { display:flex; align-items:center; justify-content:space-between; min-height:27px; padding:0 8px; border-bottom:1px solid #252d3d; color:#9aacbe; font-size:7.5px; letter-spacing:.18em; text-transform:uppercase; }
    .preview-stream-live { color:#5c7088; font-variant-numeric:tabular-nums; letter-spacing:.08em; }
    .preview-stream-list { overflow:auto; overscroll-behavior:contain; }
    .preview-stream-empty { padding:10px 8px; color:#5c7088; }
    .preview-stream-entry { width:100%; display:grid; grid-template-columns:52px minmax(0,1fr); gap:7px; padding:8px; border:0; border-bottom:1px solid #252d3d; border-radius:0; background:transparent; box-shadow:none; color:inherit; text-align:left; font:inherit; cursor:pointer; transform-origin:right top; transition:transform 120ms cubic-bezier(.23,1,.32,1); }
    .preview-stream-entry:focus-visible { outline:1px solid #c8d8e8; outline-offset:-2px; }
    .preview-stream-entry:active { transform:scale(.97); }
    .preview-stream-time { color:#5c7088; font-variant-numeric:tabular-nums; }
    .preview-stream-copy { min-width:0; }
    .preview-stream-label { display:block; overflow:hidden; color:#e8eef5; font-size:10px; white-space:nowrap; text-overflow:ellipsis; }
    .preview-stream-verdict { display:inline-block; margin:3px 0 4px; padding-left:5px; border-left:2px solid var(--verdict-color,#9aacbe); color:var(--verdict-color,#9aacbe); font-size:7.5px; letter-spacing:.1em; }
    .preview-stream-rationale { display:block; color:#9aacbe; font-size:9px; line-height:1.45; }
    .preview-stream-cp-note { display:block; margin-top:3px; color:#71859a; font-size:8px; line-height:1.4; }
    @media (max-width:800px) { .preview-stream { top:96px; width:220px; max-height:32%; } }
    @media (prefers-reduced-motion:reduce) { .preview-candidate-layer { transition-duration:${REDUCED_FADE_MS}ms; } .preview-stream-entry { transition:none; } .preview-stream-entry:active { transform:none; } }
  `;
  document.head.appendChild(style);
}

function makeSvg(viewport) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.classList.add("preview-candidate-layer");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  svg.appendChild(path);
  viewport.appendChild(svg);
  return { svg, path };
}

function makePanel(viewport) {
  const panel = document.createElement("section");
  panel.className = "preview-stream";
  panel.setAttribute("aria-label", "AI design trace");
  panel.innerHTML = '<div class="preview-stream-head"><span>AI design trace</span><span class="preview-stream-live">0 candidates</span></div><div class="preview-stream-list"><div class="preview-stream-empty">Candidates will appear here.</div></div>';
  viewport.appendChild(panel);
  return {
    panel,
    live: panel.querySelector(".preview-stream-live"),
    list: panel.querySelector(".preview-stream-list"),
  };
}

export function createPreviewCandidateController({ THREE, root, camera, viewport, getCommittedCp, requestCpRedraw }) {
  if (!THREE || !root || !camera || !viewport) throw new TypeError("preview controller needs THREE, root, camera, and viewport");
  installStyle();
  const { svg, path } = makeSvg(viewport);
  const panel = makePanel(viewport);
  const point = new THREE.Vector3();
  const history = [];
  let current = null;
  let rejectedTimer = null;
  let fadeTimer = null;
  let sequence = 0;

  function cancelTimers() {
    if (rejectedTimer != null) clearTimeout(rejectedTimer);
    if (fadeTimer != null) clearTimeout(fadeTimer);
    rejectedTimer = null;
    fadeTimer = null;
  }

  function publicRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      label: row.label,
      rationale: row.rationale,
      verdict: row.verdict,
      scores: row.scores == null ? null : cloneJson(row.scores),
      time: row.time,
      shownAt: row.shownAt,
      expiresAt: row.expiresAt,
      edgeCount: row.edgePairs.length,
      cpDataAvailable: row.cpDiff.dataAvailable,
      cpOverlayVisible: Boolean(row.cpVisible && row.cpDiff.visible),
      diffEdgeCount: row.cpDiff.diffEdgeCount,
      cpMessage: row.cpDiff.message,
    };
  }

  function renderPanel(newSequence = null) {
    panel.panel.classList.toggle("has-history", history.length > 0);
    panel.live.textContent = `${history.length} candidate${history.length === 1 ? "" : "s"}`;
    panel.list.replaceChildren();
    if (!history.length) {
      const empty = document.createElement("div");
      empty.className = "preview-stream-empty";
      empty.textContent = "Candidates will appear here.";
      panel.list.appendChild(empty);
      return;
    }
    for (const row of history) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "preview-stream-entry";
      button.dataset.previewId = row.id;
      const style = VERDICT_STYLE[row.verdict];
      button.style.setProperty("--verdict-color", style.color);
      const time = document.createElement("span");
      time.className = "preview-stream-time";
      time.textContent = row.time;
      const copy = document.createElement("span");
      copy.className = "preview-stream-copy";
      const label = document.createElement("span");
      label.className = "preview-stream-label";
      label.textContent = row.label;
      const verdict = document.createElement("span");
      verdict.className = "preview-stream-verdict";
      verdict.textContent = style.chip;
      const rationale = document.createElement("span");
      rationale.className = "preview-stream-rationale";
      rationale.textContent = row.rationale;
      const cpNote = document.createElement("span");
      cpNote.className = "preview-stream-cp-note";
      cpNote.textContent = row.cpDiff.message;
      copy.append(label, verdict, rationale, cpNote);
      button.append(time, copy);
      button.addEventListener("click", () => activate(row, false));
      panel.list.appendChild(button);
      if (row.sequence === newSequence) {
        const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
        button.animate(
          reduced
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [{ opacity: 0, transform: "translateY(2px)" }, { opacity: 1, transform: "translateY(0)" }],
          { duration: reduced ? REDUCED_FADE_MS : FADE_MS, easing: "cubic-bezier(.23,1,.32,1)" },
        );
      }
    }
  }

  function render() {
    if (!current) return false;
    const rect = viewport.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    root.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    const projected = new Array(current.positions.length / 3);
    for (let i = 0; i < projected.length; i += 1) {
      point.set(current.positions[3 * i], current.positions[3 * i + 1], current.positions[3 * i + 2]);
      point.applyMatrix4(root.matrixWorld).project(camera);
      projected[i] = [(point.x + 1) * width / 2, (1 - point.y) * height / 2, point.z];
    }
    const commands = [];
    for (const [a, b] of current.edgePairs) {
      const pa = projected[a];
      const pb = projected[b];
      if (!pa || !pb || (pa[2] < -1 && pb[2] < -1) || (pa[2] > 1 && pb[2] > 1)) continue;
      commands.push(`M${pa[0].toFixed(2)},${pa[1].toFixed(2)}L${pb[0].toFixed(2)},${pb[1].toFixed(2)}`);
    }
    path.setAttribute("d", commands.join(""));
    return true;
  }

  function hideOverlay() {
    svg.classList.remove("is-visible");
  }

  function redrawCp() {
    if (typeof requestCpRedraw === "function") requestCpRedraw();
  }

  function clearPreview() {
    cancelTimers();
    hideOverlay();
    current = null;
    path.setAttribute("d", "");
    svg.removeAttribute("data-verdict");
    redrawCp();
    return true;
  }

  function scheduleRejectedExpiry(row) {
    if (row.verdict !== "rejected") return;
    row.expiresAt = new Date(Date.now() + REJECTED_HOLD_MS + FADE_MS).toISOString();
    rejectedTimer = setTimeout(() => {
      if (current !== row) return;
      hideOverlay();
      row.cpVisible = false;
      redrawCp();
      fadeTimer = setTimeout(() => {
        if (current === row) clearPreview();
      }, matchMedia("(prefers-reduced-motion: reduce)").matches ? REDUCED_FADE_MS : FADE_MS);
    }, REJECTED_HOLD_MS);
  }

  function activate(row, appendHistory) {
    cancelTimers();
    current = row;
    row.shownAt = new Date().toISOString();
    row.expiresAt = null;
    row.cpDiff = diffCandidateCp(row.candidateCp, typeof getCommittedCp === "function" ? getCommittedCp() : null);
    row.cpVisible = true;
    const style = VERDICT_STYLE[row.verdict];
    svg.style.setProperty("--preview-color", style.color);
    svg.style.setProperty("--preview-opacity", String(style.opacity));
    svg.dataset.verdict = row.verdict;
    render();
    hideOverlay();
    requestAnimationFrame(() => {
      if (current === row) svg.classList.add("is-visible");
    });
    if (appendHistory) {
      history.unshift(row);
      if (history.length > HISTORY_LIMIT) history.length = HISTORY_LIMIT;
      renderPanel(row.sequence);
    }
    redrawCp();
    scheduleRejectedExpiry(row);
    return getPreviewState();
  }

  function previewCandidate(payload) {
    const normalized = normalizePreviewCandidate(payload);
    const now = new Date();
    const row = {
      ...normalized,
      time: now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }),
      shownAt: now.toISOString(),
      expiresAt: null,
      sequence: ++sequence,
    };
    return activate(row, true);
  }

  function getPreviewState() {
    const cp = current?.cpDiff;
    const cpOverlayVisible = Boolean(current?.cpVisible && cp?.visible);
    return {
      current: publicRow(current),
      history: history.map(publicRow),
      overlay: {
        visible: Boolean(current && svg.classList.contains("is-visible")),
        pathCount: current ? 1 : 0,
        segmentCount: current?.edgePairs.length || 0,
        domNodeCount: svg.childElementCount,
      },
      cpOverlayVisible,
      diffEdgeCount: cp?.diffEdgeCount || 0,
      cpOverlay: {
        visible: cpOverlayVisible,
        dataAvailable: Boolean(cp?.dataAvailable),
        diffEdgeCount: cp?.diffEdgeCount || 0,
        addedEdgeCount: cp?.addedEdgeCount || 0,
        changedEdgeCount: cp?.changedEdgeCount || 0,
        flippedEdgeCount: cp?.flippedEdgeCount || 0,
        removedEdgeCount: cp?.removedEdgeCount || 0,
        unchangedEdgeCount: cp?.unchangedEdgeCount || 0,
        message: cp?.message || null,
      },
      rejectedTimerActive: rejectedTimer != null || fadeTimer != null,
      historyLimit: HISTORY_LIMIT,
    };
  }

  function drawCpOverlay(ctx, { point, width, height } = {}) {
    const diff = current?.cpDiff;
    if (!ctx || typeof point !== "function" || !current?.cpVisible || !diff?.visible) return false;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.fillStyle = "rgba(10, 15, 22, 0.42)";
    ctx.fillRect(0, 0, width, height);
    for (const row of diff.rows) {
      const [x0, y0] = point({ dev: row.aDev });
      const [x1, y1] = point({ dev: row.bDev });
      const isDiff = row.kind !== "unchanged";
      const flipColor = row.assignment === "M" ? "#d88d98" : row.assignment === "V" ? "#83b3ed" : null;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = row.kind === "flipped" ? flipColor : row.kind === "removed" ? "#7f8b98" : "#c8d8e8";
      ctx.lineWidth = isDiff ? 3.2 : 1.2;
      ctx.setLineDash(row.kind === "removed" ? [2, 7] : isDiff ? [8, 6] : [4, 8]);
      ctx.globalAlpha = isDiff ? 0.94 : 0.2;
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    const label = `CANDIDATE CP · ${diff.diffEdgeCount} Δ · UNCOMMITTED`;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    const metrics = ctx.measureText(label);
    ctx.fillStyle = "rgba(16, 22, 30, 0.9)";
    ctx.fillRect(0, 0, width, 42);
    ctx.fillStyle = "rgba(16, 22, 30, 0.96)";
    ctx.fillRect(14, 12, metrics.width + 16, 22);
    ctx.strokeStyle = "#71859a";
    ctx.lineWidth = 1;
    ctx.strokeRect(14.5, 12.5, metrics.width + 15, 21);
    ctx.fillStyle = "#c8d8e8";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, 22, 23);
    ctx.restore();
    return true;
  }

  return {
    previewCandidate,
    clearPreview,
    getPreviewState,
    render,
    drawCpOverlay,
    hasActivePreview: () => current != null,
  };
}
