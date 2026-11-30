// ===========================================================================
// Model ledger — table view (DESIGN_model_ledger v0, stage 2)
//
// The lineage layer's human face: N designs with parent/ops/metrics, one row
// each, click to load into the workspace. The live `world` stays single; this
// module only reads the durable ledger through the public playgroundAPI
// (`ledger.*`) — it never reaches into `world`, so every row it shows is a row
// the twin/AI can read too (UI↔API parity).
//
// Visual canon: DESIGN_playground_ui.md + webdemo/mockups/specimen.html §15.
// The table is NOT a new part (§9 anti-pattern 14): rows are the specimen's
// candidate card (.cand), column alignment is the scoreboard's grid (.hud-row),
// headers are the section-label type token, status is the truth ladder (.chip).
// Approved by AgileNoether 2026-07-17 (msg 5410) pending Shuto's live review.
//
// Gold discipline (§2), the one rule that carries this product's philosophy:
// gold is the colour of CONFIRMED PHYSICS. "evaluated" only means "measured" —
// a row with 40% bar strain is evaluated and is emphatically not confirmed. So
// gold is spent only when the evaluator itself says the design passed both v0
// gates. The booleans come from the evaluator (metrics.clean / metrics.trulyFlat
// in headless_session.mjs::evaluateLedgerPayload); the thresholds are NOT
// re-implemented here, because a second copy of a threshold is a second truth
// source, and those diverge (規律 #22).
// ===========================================================================

import { renderThumbnailDataUrl } from "./ledger_thumbnail.js";

// Machine ids stay whole; humans read a short form. This is the ledger's own
// conversion function rather than a branch inside playground_selection.js's
// displayId(): that one is a lossless prefix-strip paired with an exact inverse
// (canonicalIdFromDisplay), and a content hash can only be shortened by
// truncation — which has no inverse. Keeping the lossy case out preserves that
// contract. The full id always remains in dataset.ledgerId + title.
const LEDGER_ID_PREFIX = "ledger_";
const DISPLAY_HASH_CHARS = 8;

export function displayLedgerId(id) {
  const value = String(id ?? "");
  if (!value) return "";
  if (!value.startsWith(LEDGER_ID_PREFIX)) return value;
  return `L:${value.slice(LEDGER_ID_PREFIX.length, LEDGER_ID_PREFIX.length + DISPLAY_HASH_CHARS)}`;
}

export function summarizeOps(ops) {
  if (!Array.isArray(ops) || ops.length === 0) return { text: "—", title: "no ops recorded (root or identity fork)" };
  const names = ops.map((op) => String(op?.command || op?.type || "op"));
  const text = names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`;
  return { text, title: names.join(" → ") };
}

// parent_id → the parent's label when the parent is in view, else its short id.
// A label is what a human named the design; the hash is the fallback, not the
// headline.
export function summarizeParent(entry, byId) {
  const parentId = entry?.parent_id;
  if (!parentId) return { text: "root", title: "no parent — lineage root", dim: true };
  const parent = byId?.get?.(parentId);
  const short = displayLedgerId(parentId);
  if (parent?.label) return { text: parent.label, title: `${parent.label} · ${parentId}`, dim: false };
  return { text: short, title: parentId, dim: false };
}

function failureReason(status) {
  const text = String(status || "");
  if (!text.startsWith("failed(") || !text.endsWith(")")) return "";
  return text.slice("failed(".length, -1);
}

// The truth ladder (§2/specimen §06). Never rounds an undecidable state to a
// flattering default (規律 #22): if the evaluator did not report the gate
// booleans, the row says so instead of quietly claiming confirmation.
export function evalView(entry) {
  const evaluation = entry?.eval;
  if (!evaluation) {
    return {
      kind: "pending",
      chipClass: "chip pending",
      text: "Pending",
      title: "not evaluated yet — run ledger.evaluate to measure this design",
    };
  }
  const status = String(evaluation.status || "");
  if (status.startsWith("failed(")) {
    const reason = failureReason(status) || "unknown-evaluation-failure";
    return { kind: "failed", chipClass: "chip reject", text: "Failed", detail: reason, title: `evaluation failed: ${reason}` };
  }
  if (status !== "evaluated") {
    return { kind: "unknown", chipClass: "chip", text: status || "Unknown", title: `unrecognized evaluation status: ${status || "(empty)"}` };
  }
  const metrics = evaluation.metrics || {};
  const clean = metrics.clean;
  const trulyFlat = metrics.trulyFlat;
  if (typeof clean !== "boolean" || typeof trulyFlat !== "boolean") {
    return {
      kind: "evaluated",
      chipClass: "chip",
      text: "Evaluated",
      title: "measured, but the evaluator reported no clean/trulyFlat gate verdict — confirmation is undecidable, not assumed",
    };
  }
  if (clean && trulyFlat) {
    return {
      kind: "confirmed",
      chipClass: "chip confirm",
      text: "Confirmed",
      title: "verified physics: bar strain within the clean gate and fold0 energy recovered to flat",
    };
  }
  const misses = [];
  if (!clean) misses.push("bar strain above the clean gate");
  if (!trulyFlat) misses.push("fold0 energy did not recover to flat");
  return { kind: "evaluated", chipClass: "chip", text: "Evaluated", title: `measured, not confirmed — ${misses.join("; ")}` };
}

// `Number(null)` is 0 and `Number("")` is 0, so a bare Number()+isFinite() check
// turns "never measured" into a confident "0.000" — the exact rounding of an
// undecidable state to a flattering default that 規律 #22 forbids, printed in the
// one place a reader trusts most. The v0 footprint metric is literally null, so
// this is not hypothetical: the pixel gate caught it reading 0.000 ratio.
// Absent stays absent.
function numeric(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function fixed(value, digits) {
  const number = numeric(value);
  return number === null ? null : number.toFixed(digits);
}

function exponential(value, digits) {
  const number = numeric(value);
  if (number === null) return null;
  if (number === 0) return "0";
  return Math.abs(number) < 1.0e-3 ? number.toExponential(digits) : number.toFixed(digits + 2);
}

// Metric cells. An absent number is never drawn as a blank or a zero: it is
// drawn as the reason it is absent (the v0 footprint metric is genuinely
// unavailable — its CLI adapter is not wired — and saying "—" would read as
// "measured zero").
export function metricViews(entry) {
  const evaluation = entry?.eval;
  const metrics = evaluation?.metrics || {};
  const evaluated = String(evaluation?.status || "") === "evaluated";
  const unmeasured = (title) => ({ text: "—", dim: true, title });
  const notEvaluated = evaluation ? "no metric recorded for this evaluation" : "not evaluated yet";

  const strainValue = fixed(metrics.maxBarStrainPct ?? metrics.max_bar_strain_pct, 2);
  const energyValue = exponential(metrics.foldEResidual ?? metrics.fold_e_residual, 2);
  const footprintRaw = metrics.flatFootprintRatio ?? metrics.flat_footprint_ratio;
  const footprintValue = fixed(footprintRaw, 3);
  const footprintStatus = String(metrics.flatFootprintStatus || "");

  return {
    strain: evaluated && strainValue !== null
      ? { text: strainValue, unit: "%", title: `max bar strain ${strainValue}% — the clean gate is the evaluator's metrics.clean` }
      : unmeasured(notEvaluated),
    energy: evaluated && energyValue !== null
      ? { text: energyValue, unit: "E", title: `fold0 recovery energy ${energyValue} — flat verdict is the evaluator's metrics.trulyFlat` }
      : unmeasured(notEvaluated),
    footprint: footprintValue !== null
      ? { text: footprintValue, unit: "ratio", title: "flat-fold footprint ratio" }
      : {
          text: footprintStatus.startsWith("pending(") ? "pending" : "—",
          dim: true,
          title: footprintStatus
            ? `flat footprint not measured: ${footprintStatus}`
            : notEvaluated,
        },
  };
}

export function conditionsView(entry) {
  const conditions = entry?.eval?.conditions;
  if (!conditions) return { text: "—", dim: true, title: "no evaluation conditions recorded" };
  const lane = String(conditions.solverLane || "?");
  const ka = Number(conditions.ka);
  const text = `${lane} · ka ${Number.isFinite(ka) ? ka : "?"}`;
  const foldPath = Array.isArray(conditions.foldPath) ? conditions.foldPath.join(" → ") : "?";
  const title = [
    `lane ${lane}`,
    `ka ${conditions.ka} · kc ${conditions.kc} · kb ${conditions.kb}`,
    `foldPath ${foldPath}`,
    `git ${conditions.gitSha || "?"}`,
  ].join("\n");
  return { text, title };
}

// The design's own name. New entries carry it as a snapshot; entries written
// before that field existed have it resolved lazily from their payload (the same
// fetch the thumbnail needs), and read "—" until then. Never guessed.
export function modelNameView(entry, resolved) {
  const name = entry?.model_name ?? resolved;
  if (typeof name === "string" && name.trim()) return { text: name.trim(), title: `model: ${name.trim()}` };
  if (entry && !("model_name" in entry)) {
    return { text: "—", dim: true, title: "model name not recorded on this entry — resolving from its payload" };
  }
  return { text: "—", dim: true, title: "this design's payload carries no model name" };
}

const COLUMNS = [
  { key: "preview", label: "" },
  { key: "label", label: "Design" },
  { key: "model", label: "Model" },
  { key: "parent", label: "Parent" },
  { key: "ops", label: "Ops" },
  { key: "strain", label: "Bar strain", numeric: true },
  { key: "energy", label: "Fold0 E", numeric: true },
  { key: "footprint", label: "Footprint", numeric: true },
  { key: "status", label: "Eval" },
  { key: "conditions", label: "Conditions" },
];

export function createLedgerPanel({ api, elements, doc = globalThis.document } = {}) {
  if (!api) throw new Error("createLedgerPanel requires the playgroundAPI surface");
  // Keyed by payload_ref, which is a content hash: identical geometry is
  // identical bytes, so one raster serves every row that shares it (an identity
  // fork costs nothing). Payload fetch + render happen only when a row actually
  // becomes visible.
  const thumbnailCache = new Map();
  const payloadNameCache = new Map();
  const thumbnailStats = { fetches: 0, renders: 0, cacheHits: 0, failures: 0 };
  const {
    overlay,
    table,
    foot,
    closeButton,
    saveButton,
    labelInput,
  } = elements || {};

  let entries = [];
  let status = { kind: "idle", message: "" };
  let busy = false;

  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function setStatus(kind, message, action = null) {
    status = { kind, message, action };
    renderFoot();
  }

  function renderFoot() {
    if (!foot) return;
    foot.innerHTML = "";
    const count = el("span", "ledger-foot-count", entries.length === 1 ? "1 design" : `${entries.length} designs`);
    foot.appendChild(count);
    if (status.message) {
      const note = el("span", `ledger-foot-note is-${status.kind}`, status.message);
      foot.appendChild(note);
    }
    // The restore offer appears where the load result is already being read, and
    // only right after a load that has a view to restore — §5 summons the verb to
    // where attention is, rather than parking a button on every row forever (#16).
    if (status.action) {
      const button = el("button", "btn ledger-foot-action", status.action.label);
      button.type = "button";
      button.title = status.action.title || "";
      button.addEventListener("click", () => { status.action.run(); });
      foot.appendChild(button);
    }
  }

  function renderMessage(kind, headline, next) {
    table.innerHTML = "";
    const box = el("div", `ledger-empty is-${kind}`);
    box.appendChild(el("div", "ledger-empty-head", headline));
    if (next) box.appendChild(el("div", "ledger-empty-next", next));
    table.appendChild(box);
  }

  function cell(view, { numeric = false, col = "" } = {}) {
    const node = el("div", `ledger-cell${numeric ? " ledger-cell-num" : ""}${view.dim ? " ledger-cell-dim" : ""}`);
    if (col) node.dataset.col = col;
    const value = el("span", "ledger-val", view.text);
    node.appendChild(value);
    if (view.unit) node.appendChild(el("span", "ledger-unit", view.unit));
    if (view.title) node.title = view.title;
    return node;
  }

  // One payload fetch per distinct design, on first sight, shared by every row
  // that needs it (thumbnail + late model name come from the same read).
  async function resolvePayload(ref, id) {
    if (thumbnailCache.has(ref)) {
      thumbnailStats.cacheHits += 1;
      return thumbnailCache.get(ref);
    }
    const pending = (async () => {
      thumbnailStats.fetches += 1;
      const result = await api["ledger.get"](id);
      const payload = result?.payload;
      payloadNameCache.set(ref, payload?.name ?? null);
      const rendered = renderThumbnailDataUrl(payload, { document: doc });
      if (rendered.ok) thumbnailStats.renders += 1;
      else thumbnailStats.failures += 1;
      return rendered;
    })().catch((error) => ({ ok: false, reason: `payload unavailable: ${error?.code || error?.message || error}` }));
    thumbnailCache.set(ref, pending);
    return pending;
  }

  async function fillThumbnail(cell, entry) {
    const ref = entry.payload_ref;
    if (!ref) {
      cell.title = "entry has no payload reference";
      return;
    }
    const rendered = await resolvePayload(ref, entry.id);
    if (!cell.isConnected) return;
    if (!rendered?.ok) {
      // An absent preview says why rather than showing an empty box.
      cell.classList.add("is-empty");
      cell.title = rendered?.reason || "preview unavailable";
      return;
    }
    const img = el("img", "ledger-thumb-img");
    img.src = rendered.dataUrl;
    img.alt = "";
    img.width = rendered.width;
    img.height = rendered.height;
    cell.innerHTML = "";
    cell.appendChild(img);
    // Late-resolved name for entries saved before model_name existed.
    const name = payloadNameCache.get(ref);
    if (name && !entry.model_name) {
      const nameCell = table.querySelector(`[data-ledger-id="${CSS.escape(entry.id)}"] .ledger-cell-model .ledger-val`);
      if (nameCell) {
        nameCell.textContent = name;
        nameCell.closest(".ledger-cell")?.classList.remove("ledger-cell-dim");
      }
    }
  }

  function observeThumbnails() {
    const cells = table.querySelectorAll(".ledger-thumb[data-thumb-pending]");
    if (!cells.length) return;
    const load = (cell) => {
      delete cell.dataset.thumbPending;
      const entry = entries.find((candidate) => candidate.id === cell.dataset.thumbFor);
      if (entry) void fillThumbnail(cell, entry);
    };
    if (typeof IntersectionObserver !== "function") {
      cells.forEach(load);
      return;
    }
    const observer = new IntersectionObserver((records) => {
      for (const record of records) {
        if (!record.isIntersecting) continue;
        observer.unobserve(record.target);
        load(record.target);
      }
    }, { root: table, rootMargin: "120px" });
    cells.forEach((cell) => observer.observe(cell));
  }

  function renderRows() {
    table.innerHTML = "";
    const header = el("div", "ledger-row ledger-head-row");
    for (const column of COLUMNS) {
      header.appendChild(el("div", `ledger-hcell${column.numeric ? " ledger-cell-num" : ""}`, column.label));
    }
    table.appendChild(header);

    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    entries.forEach((entry, index) => {
      const row = el("button", "cand ledger-row");
      row.type = "button";
      row.dataset.ledgerId = entry.id;
      row.dataset.evalKind = evalView(entry).kind;
      // Stagger is decorative; cap it so a long ledger never feels slow (§8 40ms
      // stagger; emil: long delays read as lag).
      row.style.setProperty("--ledger-stagger", `${Math.min(index, 6) * 40}ms`);

      const thumb = el("div", "ledger-cell ledger-thumb");
      thumb.dataset.col = "preview";
      thumb.dataset.thumbPending = "1";
      thumb.dataset.thumbFor = entry.id;
      row.appendChild(thumb);

      const label = el("div", "ledger-cell ledger-cell-label");
      label.dataset.col = "label";
      label.appendChild(el("span", "cid ledger-label-text", entry.label || displayLedgerId(entry.id)));
      label.appendChild(el("span", "ledger-label-id", displayLedgerId(entry.id)));
      label.title = `${entry.label || "(unnamed)"}\n${entry.id}\ncreated ${entry.created_at}`;
      row.appendChild(label);

      const model = cell(modelNameView(entry, payloadNameCache.get(entry.payload_ref)), { col: "model" });
      model.classList.add("ledger-cell-model");
      row.appendChild(model);

      row.appendChild(cell(summarizeParent(entry, byId), { col: "parent" }));
      row.appendChild(cell(summarizeOps(entry.ops), { col: "ops" }));

      const metrics = metricViews(entry);
      row.appendChild(cell(metrics.strain, { numeric: true, col: "strain" }));
      row.appendChild(cell(metrics.energy, { numeric: true, col: "energy" }));
      row.appendChild(cell(metrics.footprint, { numeric: true, col: "footprint" }));

      // Restore view: offered only where a view was actually saved. A row without
      // one says nothing rather than offering to restore a default that belongs
      // to no design (§2's honesty, and the same rule as the empty preview).
      if (entry.view && typeof entry.view === "object") {
        row.dataset.hasView = "1";
      }

      const view = evalView(entry);
      const statusCell = el("div", "ledger-cell");
      statusCell.dataset.col = "eval";
      const chip = el("span", view.chipClass, view.text);
      chip.title = view.title;
      statusCell.appendChild(chip);
      if (view.detail) {
        const detail = el("span", "ledger-reason", view.detail);
        detail.title = view.title;
        statusCell.appendChild(detail);
      }
      row.appendChild(statusCell);

      row.appendChild(cell(conditionsView(entry), { col: "conditions" }));

      row.addEventListener("click", () => { requestLoad(entry).catch(() => {}); });
      table.appendChild(row);
    });
    observeThumbnails();
  }

  function render() {
    if (!table) return;
    if (status.kind === "unreachable") return;
    if (!entries.length) {
      renderMessage(
        "empty",
        "No designs in the ledger.",
        "Save the current workspace to start a design family.",
      );
      renderFoot();
      return;
    }
    renderRows();
    renderFoot();
  }

  async function refresh() {
    try {
      entries = (await api["ledger.list"]()) || [];
      if (status.kind === "unreachable") setStatus("idle", "");
      render();
      return entries;
    } catch (error) {
      entries = [];
      // Never a silent empty table: say what broke and what to do (§7).
      const unreachable = error?.code === "ledger_host_unreachable";
      setStatus("unreachable", unreachable ? "Ledger host unreachable." : `Ledger read failed: ${error?.code || error?.message || error}`);
      renderMessage(
        "error",
        unreachable ? "Ledger host unreachable." : `Ledger read failed — ${error?.code || "unknown error"}.`,
        unreachable
          ? "The twin-server is not answering. Start it with webdemo/dev_servers.sh, then Refresh."
          : String(error?.reason || error?.message || "See console for detail."),
      );
      throw error;
    }
  }

  function unsavedEditCount() {
    try {
      return Number(api.getState?.()?.editHistoryDepth || 0);
    } catch {
      return 0;
    }
  }

  // Loading replaces the single live world, so unsaved edits get a confirm —
  // inline on the row, never a modal or a browser confirm() (§9 #13: do not
  // stop the loop with a modal; browser dialogs also freeze automation).
  function confirmRow(row, message, onConfirm) {
    const existing = table.querySelector(".ledger-confirm");
    if (existing) existing.remove();
    const box = el("div", "ledger-confirm");
    box.appendChild(el("span", "ledger-confirm-msg", message));
    const ok = el("button", "btn danger ledger-confirm-ok", "Discard & load");
    ok.type = "button";
    const cancel = el("button", "btn ledger-confirm-cancel", "Cancel");
    cancel.type = "button";
    ok.addEventListener("click", (event) => { event.stopPropagation(); box.remove(); onConfirm(); });
    cancel.addEventListener("click", (event) => { event.stopPropagation(); box.remove(); });
    box.appendChild(ok);
    box.appendChild(cancel);
    row.insertAdjacentElement("afterend", box);
  }

  async function loadEntry(entry) {
    if (busy) return null;
    busy = true;
    setStatus("busy", `Loading ${entry.label || displayLedgerId(entry.id)}…`);
    try {
      const result = await api["ledger.get"](entry.id);
      const payload = result?.payload;
      if (!payload) throw new Error("ledger entry returned no payload");
      await api.loadModelPayload(payload, { materials: "file" });
      const shown = entry.label || displayLedgerId(entry.id);
      // Design only, by design: a row click must not silently rearrange the
      // human's camera and colours. The saved look is offered, not imposed.
      const saved = result?.entry?.view ?? entry.view;
      const restorable = saved && typeof saved === "object" && typeof api.applyViewSnapshot === "function";
      setStatus("ok", `Loaded ${shown}`, restorable
        ? {
            label: "Restore view",
            title: "Restore the camera, colouring and appearance this design was saved with",
            run: () => {
              const applied = api.applyViewSnapshot(saved);
              setStatus(applied ? "ok" : "error", applied ? `Restored view of ${shown}` : "This design's saved view could not be applied");
            },
          }
        : null);
      return result;
    } catch (error) {
      setStatus("error", `Load failed: ${error?.code || error?.message || error}`);
      throw error;
    } finally {
      busy = false;
    }
  }

  async function requestLoad(entry) {
    const row = table.querySelector(`[data-ledger-id="${CSS.escape(entry.id)}"]`);
    const edits = unsavedEditCount();
    if (edits > 0 && row) {
      confirmRow(row, `Workspace has ${edits} unsaved edit${edits === 1 ? "" : "s"}.`, () => { loadEntry(entry).catch(() => {}); });
      return null;
    }
    return loadEntry(entry);
  }

  async function saveCurrent(label) {
    if (busy) return null;
    busy = true;
    const name = String(label ?? labelInput?.value ?? "").trim();
    setStatus("busy", "Saving current workspace…");
    let result;
    try {
      result = await api["ledger.addCurrent"](name);
    } catch (error) {
      setStatus("error", `Save failed: ${error?.code || error?.message || error}`);
      busy = false;
      throw error;
    }
    try {
      const entry = result?.entry;
      const shown = entry?.label || displayLedgerId(entry?.id);
      if (labelInput) labelInput.value = "";
      // Refresh BEFORE announcing. Saying "Saved X" while the table still shows
      // the old rows is a status that outruns its own data — the same shape as a
      // pending:false that means "not started" (規律 #22/#23). When the note says
      // Saved, the row it names is on screen.
      try {
        await refresh();
      } catch {
        // The write landed but the re-read did not: refresh() has already put its
        // own honest reason on screen; do not overwrite it with a success note.
        return result;
      }
      // created/dedup reported as-is: content identity means an unchanged save is
      // genuinely a no-op, and claiming a new entry would be a lie.
      setStatus(
        result?.created ? "ok" : "dedup",
        result?.created ? `Saved ${shown}` : `Identical to ${shown} — deduplicated, no new entry`,
      );
      return result;
    } finally {
      busy = false;
    }
  }

  // Opens instantly and fills in: the overlay is up before the ledger has been
  // read, which is right for a human (the panel responds at once) but is a trap
  // for anything automated. Until this promise settles the table still shows the
  // PREVIOUS open's rows — so "the overlay is visible", and even "a row exists",
  // are both true while the contents are stale. A driver that wants current data
  // must await this call, or compare the rendered ids against ledger.list();
  // tests/test_ledger_panel.mjs::openLedger does the latter after both weaker
  // waits flaked 1-in-3 under load.
  async function open() {
    if (overlay) overlay.style.display = "flex";
    try {
      await refresh();
    } catch {
      /* refresh already rendered the reason */
    }
    return true;
  }

  function close() {
    if (overlay) overlay.style.display = "none";
    return true;
  }

  function isOpen() {
    return overlay ? overlay.style.display !== "none" : false;
  }

  // The API methods reject so programmatic callers can handle failure, but at the
  // DOM boundary the failure has already been reported honestly in the status
  // line — rethrowing from a click handler only adds an unhandled rejection.
  const swallow = () => {};
  if (closeButton) closeButton.addEventListener("click", () => close());
  if (saveButton) saveButton.addEventListener("click", () => { saveCurrent().catch(swallow); });
  if (labelInput) {
    labelInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); saveCurrent().catch(swallow); }
    });
  }
  if (overlay) {
    overlay.addEventListener("click", (event) => { if (event.target === overlay) close(); });
  }

  return {
    open,
    close,
    isOpen,
    refresh,
    saveCurrent,
    loadEntry: (id) => {
      const entry = entries.find((candidate) => candidate.id === id) || { id, label: "" };
      return loadEntry(entry);
    },
    requestLoad: (id) => {
      const entry = entries.find((candidate) => candidate.id === id);
      if (!entry) throw new Error(`ledger entry ${id} is not in view`);
      return requestLoad(entry);
    },
    getEntries: () => entries.map((entry) => ({ ...entry })),
    getStatus: () => ({ ...status }),
    // Observability for the cache invariant: identical payload_ref must not be
    // fetched or rasterised twice. Without a counter that claim is untestable.
    getThumbnailStats: () => ({ ...thumbnailStats, cached: thumbnailCache.size }),
  };
}
