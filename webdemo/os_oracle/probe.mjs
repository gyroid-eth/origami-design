import { createOrigamiSimulatorOracle } from "./oracle.mjs";

const out = document.getElementById("out");

function write(value) {
  out.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

const now = () => (window.performance && performance.now ? performance.now() : Date.now());

// Ramp creasePercent 0 -> 0.95 in 0.05 steps, settling at each. Records the true
// edge-stretch (maxStretch) and solver residual at each stop, plus per-stop latency.
// Acceptance gate (matches the parent's OS ground truth): max edge stretch < 1% at
// every stop, no NaN/jump, and we log total latency.
async function rampAndGate(oracle, label, opts = {}) {
  const STRETCH_TOL = opts.stretchTol != null ? opts.stretchTol : 0.01; // 1%
  const stops = [];
  for (let p = 0; p <= 0.951; p += 0.05) stops.push(Math.round(p * 100) / 100);
  const results = [];
  const t0 = now();
  for (const percent of stops) {
    const tA = now();
    await oracle.setCreasePercent(percent);
    // NOTE: miura mid-fold is NOT isometric under OS's linear creasePercent (peaks
    // ~3% FOLD / ~7% SVG at p=0.5; ~0 only near the flat-foldable endpoints), so
    // settle caps on time at mid-fold rather than reaching residTol. That is faithful
    // OS behaviour, not a defect — see the LOG / agent-mail report.
    const { frame, stepped, trace } = await oracle.settle({ chunk: 300, maxSteps: 12000, maxMs: 4000, stretchTol: 0.008, residTol: 0.2 });
    const tB = now();
    const m = frame.metrics || {};
    const s = m.strain || {};
    const positions = frame.positions || new Float32Array();
    let hasNaN = false;
    for (let i = 0; i < positions.length; i++) { if (!Number.isFinite(positions[i])) { hasNaN = true; break; } }
    results.push({
      percent,
      maxStretch: s.maxStretch ?? null,
      maxTensile: s.maxTensile ?? null,
      maxCompressive: s.maxCompressive ?? null,
      meanAbsStretch: s.meanAbsStretch ?? null,
      countOver1pct: s.countOver1pct ?? null,
      maxNodeError: m.maxNodeError ?? null,
      globalError: m.globalError ?? null,
      nodeCount: m.nodeCount ?? null,
      settleSteps: stepped,
      latencyMs: +(tB - tA).toFixed(1),
      hasNaN,
    });
  }
  const totalMs = +(now() - t0).toFixed(1);
  const maxStretchAll = Math.max(...results.map(r => r.maxStretch ?? Infinity));
  const anyNaN = results.some(r => r.hasNaN);
  const pass = Number.isFinite(maxStretchAll) && maxStretchAll < STRETCH_TOL && !anyNaN;
  return { label, pass, maxStretchAll: +maxStretchAll.toFixed(5), anyNaN, totalMs, results };
}

export async function runOsOracleProbe(options = {}) {
  const oracle = createOrigamiSimulatorOracle({ hidden: true });
  window.__osOracle = oracle;
  await oracle.ready;
  await oracle.pause();

  // 1) OS-bundled miura-ori.svg — verifies the SVG import wiring end to end.
  const svgLoad0 = now();
  await oracle.loadDemoSvg("assets/Tessellations/miura-ori.svg");
  await oracle.settle({ chunk: 300, maxSteps: 8000, maxMs: 8000, stretchTol: 0.005, residTol: 0.1 }); // settle flat first
  const svgLoadMs = +(now() - svgLoad0).toFixed(1);
  const svg = await rampAndGate(oracle, "miura-ori.svg (OS bundled)");
  svg.loadMs = svgLoadMs;

  const report = { ok: true, svg };

  // 2) converted FOLD (importFold path) — the format the playground actually feeds.
  if (options.includeFold !== false) {
    try {
      const foldLoad0 = now();
      await oracle.loadConvertedFold("../data/converted/miura-ori.json");
      await oracle.settle({ chunk: 100, maxSteps: 2000, tol: 0.05 });
      const foldLoadMs = +(now() - foldLoad0).toFixed(1);
      const fold = await rampAndGate(oracle, "miura-ori.json (converted FOLD)");
      fold.loadMs = foldLoadMs;
      report.fold = fold;
    } catch (err) {
      report.fold = { ok: false, error: err.message };
    }
  }

  report.pass = report.svg.pass && (report.fold ? report.fold.pass : true);
  return report;
}

// Focused convergence diagnostic: park at one fold percent and settle with full
// budget, logging the residual/stretch trace. Answers "can mid-fold reach <1%?".
export async function runConvergenceDiag(percent = 0.5) {
  const oracle = createOrigamiSimulatorOracle({ hidden: true });
  window.__osOracle = oracle;
  await oracle.ready;
  await oracle.pause();
  await oracle.loadDemoSvg("assets/Tessellations/miura-ori.svg");
  await oracle.settle({ chunk: 300, maxSteps: 8000, maxMs: 8000, stretchTol: 0.005, residTol: 0.1 });
  await oracle.setCreasePercent(percent);
  const t0 = now();
  const { frame, stepped, trace } = await oracle.settle({ chunk: 500, maxSteps: 80000, maxMs: 40000, stretchTol: 0.008, residTol: 0.15 });
  const m = frame.metrics || {};
  return { percent, stepped, ms: +(now() - t0).toFixed(0), finalStretch: +((m.strain?.maxStretch ?? 0) * 100).toFixed(3), finalResid: +(m.maxNodeError ?? 0).toFixed(3), trace };
}
window.runConvergenceDiag = runConvergenceDiag;

// Fine "slow slider drag" ramp: advance creasePercent in tiny increments with a
// light settle each, so the solver tracks the nearby isometric state continuously
// instead of jumping into a strained basin. Distinguishes basin-trapping (fine ramp
// stays low) from genuine linear-interpolation incompatibility (fine ramp also high).
export async function runFineRampDiag(target = 0.5, inc = 0.025, settleSteps = 600) {
  const oracle = createOrigamiSimulatorOracle({ hidden: true });
  window.__osOracle = oracle;
  await oracle.ready;
  await oracle.pause();
  await oracle.loadDemoSvg("assets/Tessellations/miura-ori.svg");
  await oracle.settle({ chunk: 300, maxSteps: 8000, maxMs: 8000, stretchTol: 0.005, residTol: 0.1 });
  const trace = [];
  const t0 = now();
  for (let p = inc; p <= target + 1e-9; p += inc) {
    const pr = Math.round(p * 1000) / 1000;
    await oracle.setCreasePercent(pr);
    // light settle: a few chunks, like a few frames between slider moves
    let f = null;
    for (let k = 0; k < Math.ceil(settleSteps / 100); k++) f = await oracle.step(100);
    const m = f.metrics || {};
    trace.push({ p: pr, stretch: +((m.strain?.maxStretch ?? 0) * 100).toFixed(2), resid: +(m.maxNodeError ?? 0).toFixed(2), over1: m.strain?.countOver1pct ?? null });
  }
  // then settle hard at the target
  const settled = await oracle.settle({ chunk: 200, maxSteps: 40000, maxMs: 20000, stretchTol: 0.008, residTol: 0.15 });
  const sm = settled.frame.metrics || {};
  return { target, inc, ms: +(now() - t0).toFixed(0), finalStretch: +((sm.strain?.maxStretch ?? 0) * 100).toFixed(3), finalResid: +(sm.maxNodeError ?? 0).toFixed(3), trace };
}
window.runFineRampDiag = runFineRampDiag;

// Quick spot-check comparing the converted-FOLD import path against the SVG path:
// sample a few fold percents with a light settle and report settled stretch. The
// converted FOLD carries explicit per-edge foldAngle, which may interpolate more
// (or less) isometrically than the SVG path's default crease targets.
export async function runFoldSpotDiag() {
  const oracle = createOrigamiSimulatorOracle({ hidden: true });
  window.__osOracle = oracle;
  await oracle.ready;
  await oracle.pause();
  await oracle.loadConvertedFold("../data/converted/miura-ori.json");
  await oracle.settle({ chunk: 300, maxSteps: 8000, maxMs: 8000, stretchTol: 0.005, residTol: 0.1 });
  const out = [];
  for (const p of [0, 0.25, 0.5, 0.75, 0.9, 0.95]) {
    await oracle.setCreasePercent(p);
    const { frame } = await oracle.settle({ chunk: 200, maxSteps: 30000, maxMs: 9000, stretchTol: 0.008, residTol: 0.15 });
    const m = frame.metrics || {};
    out.push({ p, stretch: +((m.strain?.maxStretch ?? 0) * 100).toFixed(2), resid: +(m.maxNodeError ?? 0).toFixed(2), over1: m.strain?.countOver1pct ?? null, nodes: m.nodeCount });
  }
  return { path: "converted FOLD miura-ori.json", out };
}
window.runFoldSpotDiag = runFoldSpotDiag;

// Visible render for the vision gate: show the OS iframe on-screen, fold miura to a
// percent, settle, switch OS to its axialStrain colour view so strain is visible.
export async function runShow(percent = 0.95, useFold = true) {
  document.body.style.margin = "0";
  const oracle = createOrigamiSimulatorOracle({ hidden: false, width: window.innerWidth || 1024, height: (window.innerHeight || 760) - 30 });
  window.__osOracle = oracle;
  Object.assign(oracle.iframe.style, { position: "static", display: "block", border: "0" });
  await oracle.ready;
  await oracle.pause();
  if (useFold) await oracle.loadConvertedFold("../data/converted/miura-ori.json");
  else await oracle.loadDemoSvg("assets/Tessellations/miura-ori.svg");
  await oracle.settle({ chunk: 300, maxSteps: 8000, maxMs: 8000, stretchTol: 0.005, residTol: 0.1 });
  await oracle.setCreasePercent(percent);
  await oracle.settle({ chunk: 200, maxSteps: 30000, maxMs: 10000, stretchTol: 0.008, residTol: 0.15 });
  const m = oracle.getMetrics() || {};
  out.style.cssText = "position:fixed;top:4px;left:4px;background:#000;color:#0f0;font:12px monospace;padding:4px;z-index:9";
  write(`cp=${percent} ${useFold ? "FOLD" : "SVG"}  maxStretch=${((m.strain?.maxStretch ?? 0) * 100).toFixed(2)}%  resid=${(m.maxNodeError ?? 0).toFixed(2)}%`);
  return m;
}
window.runShow = runShow;

const params = new URLSearchParams(location.search);
if (params.has("show")) {
  const pct = parseFloat(params.get("show"));
  runShow(Number.isFinite(pct) ? pct : 0.95, params.get("path") !== "svg").then((m) => { window.__show = m; }).catch((e) => { write({ error: e.message }); });
} else if (params.has("foldspot")) {
  runFoldSpotDiag().then((r) => { window.__diag = r; write(r); }).catch((e) => { window.__diag = { error: e.message }; write(window.__diag); });
} else if (params.has("fineramp")) {
  const tgt = parseFloat(params.get("fineramp")) || 0.5;
  runFineRampDiag(tgt).then((r) => { window.__diag = r; write(r); }).catch((e) => { window.__diag = { error: e.message }; write(window.__diag); });
} else if (params.has("diag")) {
  const pct = parseFloat(params.get("diag")) || 0.5;
  runConvergenceDiag(pct).then((r) => { window.__diag = r; write(r); }).catch((e) => { window.__diag = { error: e.message }; write(window.__diag); });
} else {
window.runOsOracleProbe = runOsOracleProbe;
runOsOracleProbe().then((result) => {
  window.__osOracleProbe = result;
  write(result);
}).catch((error) => {
  window.__osOracleProbe = { ok: false, error: error.message, stack: error.stack };
  write(window.__osOracleProbe);
});
}
