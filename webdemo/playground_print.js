const A4_PORTRAIT = { widthMm: 210, heightMm: 297, orientation: "portrait" };
const A4_LANDSCAPE = { widthMm: 297, heightMm: 210, orientation: "landscape" };
const DEFAULT_PANEL_EDGE_MM = 25;

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(value) {
  return escapeXml(value).replace(/'/g, "&apos;");
}

function cleanId(value, fallback) {
  return String(value ?? fallback).trim() || String(fallback);
}

function edgeRole(assignment) {
  if (assignment === "B") return "boundary";
  if (assignment === "F") return "facet";
  return "crease";
}

function edgeLength(edge, nodeById) {
  const a = nodeById.get(String(edge?.vertices?.[0]));
  const b = nodeById.get(String(edge?.vertices?.[1]));
  if (!a || !b) return 0;
  return Math.hypot(finiteNumber(b.dev?.[0]) - finiteNumber(a.dev?.[0]), finiteNumber(b.dev?.[1]) - finiteNumber(a.dev?.[1]));
}

function shortestPositive(values) {
  const clean = values.filter((value) => Number.isFinite(value) && value > 1.0e-9).sort((a, b) => a - b);
  if (!clean.length) return 1;
  return clean[0];
}

function normalizeNodes(pattern = {}) {
  return (pattern.nodes || []).map((node, index) => ({
    ...node,
    id: cleanId(node.id, `v_${index}`),
    dev: [
      finiteNumber(node.dev?.[0] ?? node.rest3d?.[0], 0),
      finiteNumber(node.dev?.[1] ?? node.rest3d?.[1], 0),
    ],
  }));
}

function normalizeEdges(pattern = {}) {
  return (pattern.edges || []).map((edge, index) => {
    const assignment = String(edge.assignment || "U");
    return {
      ...edge,
      id: cleanId(edge.id, `e_${String(index).padStart(3, "0")}`),
      vertices: (edge.vertices || []).map(String),
      assignment,
      role: String(edge.role || edgeRole(assignment)),
    };
  });
}

function bboxForNodes(nodes) {
  const xs = nodes.map((node) => finiteNumber(node.dev?.[0], 0));
  const ys = nodes.map((node) => finiteNumber(node.dev?.[1], 0));
  return {
    minX: Math.min(...xs, 0),
    maxX: Math.max(...xs, 0),
    minY: Math.min(...ys, 0),
    maxY: Math.max(...ys, 0),
  };
}

function unitScaleForPattern(pattern, nodes, edges, options = {}) {
  const lengthUnit = String(options.lengthUnit || pattern.units?.length || pattern.unit || "").toLowerCase();
  if (["mm", "millimeter", "millimeters"].includes(lengthUnit)) {
    return { unitScaleMm: 1, note: "model units: mm; printed 1:1" };
  }
  if (["m", "meter", "meters"].includes(lengthUnit)) {
    return { unitScaleMm: 1000, note: "model units: m; converted to mm; printed 1:1" };
  }
  if (["cm", "centimeter", "centimeters"].includes(lengthUnit)) {
    return { unitScaleMm: 10, note: "model units: cm; converted to mm; printed 1:1" };
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const printableLengths = edges
    .filter((edge) => edge.role !== "facet")
    .map((edge) => edgeLength(edge, nodeById));
  const referenceLength = shortestPositive(printableLengths);
  const panelEdgeMm = finiteNumber(options.defaultPanelEdgeMm, DEFAULT_PANEL_EDGE_MM);
  const unitScaleMm = panelEdgeMm / Math.max(referenceLength, 1.0e-9);
  return {
    unitScaleMm,
    note: `dimensionless model: ${referenceLength.toPrecision(3)} dev unit edge = ${panelEdgeMm} mm`,
  };
}

function pageChoice(patternWidthMm, patternHeightMm) {
  // Minimal chrome: one name line up top, everything else is pattern.
  // The page is always A4 portrait (landscape @page is unreliable across print
  // dialogs); instead the PATTERN is rotated 90° whenever that prints larger.
  const headerMm = 14;
  const footerMm = 8;
  const marginMm = 8;
  const page = A4_PORTRAIT;
  const usableWidth = page.widthMm - 2 * marginMm;
  const usableHeight = page.heightMm - headerMm - footerMm;
  const fitFor = (w, h) => Math.min(usableWidth / Math.max(w, 1.0e-9), usableHeight / Math.max(h, 1.0e-9));
  const upright = fitFor(patternWidthMm, patternHeightMm);
  const rotated = fitFor(patternHeightMm, patternWidthMm);
  const rotate = rotated > upright;
  return {
    ...page,
    usableWidth,
    usableHeight,
    fitScale: rotate ? rotated : upright,
    rotate,
    headerMm,
    footerMm,
    marginMm,
  };
}

function currentFoldProgress(state = {}) {
  return finiteNumber(
    state.params?.foldProgress
      ?? state.params?.fold_progress
      ?? state.params?.foldPercent
      ?? state.params?.fold_percent
      ?? state.params?.restDepth
      ?? state.params?.rest_depth,
    0,
  );
}

function strokeForEdge(edge) {
  if (edge.role === "boundary" || edge.role === "seam" || edge.assignment === "B" || edge.assignment === "C") {
    return { color: "#111111", width: 0.38, dash: "" };
  }
  if (edge.assignment === "M") return { color: "#d62728", width: 0.42, dash: "" };
  if (edge.assignment === "V") return { color: "#1f77b4", width: 0.42, dash: "4 3" };
  return { color: "#6f7780", width: 0.32, dash: "2 2" };
}

function lineElement(edge, nodeById, transform) {
  const a = nodeById.get(String(edge.vertices[0]));
  const b = nodeById.get(String(edge.vertices[1]));
  if (!a || !b) return "";
  const p0 = transform(a.dev);
  const p1 = transform(b.dev);
  const stroke = strokeForEdge(edge);
  const dash = stroke.dash ? ` stroke-dasharray="${stroke.dash}"` : "";
  return `<line data-edge-id="${escapeAttr(edge.id)}" data-assignment="${escapeAttr(edge.assignment)}" data-role="${escapeAttr(edge.role)}" x1="${p0[0].toFixed(3)}" y1="${p0[1].toFixed(3)}" x2="${p1[0].toFixed(3)}" y2="${p1[1].toFixed(3)}" stroke="${stroke.color}" stroke-width="${stroke.width}"${dash} stroke-linecap="round" />`;
}

function textLine(x, y, text, size = 3.2, weight = "400", color = "#111111") {
  return `<text x="${x}" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="${size}" font-weight="${weight}" fill="${color}">${escapeXml(text)}</text>`;
}

function fileSafeName(value) {
  return String(value || "crease_pattern")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "") || "crease_pattern";
}

export function buildCreasePatternPrintDocument(input = {}) {
  const pattern = input.pattern || {};
  const nodes = normalizeNodes(pattern);
  const edges = normalizeEdges(pattern);
  if (!nodes.length || !edges.length) throw new Error("print export requires a crease pattern with nodes and edges");
  const printableEdges = edges.filter((edge) => edge.role !== "facet" && edge.assignment !== "F");
  const bbox = bboxForNodes(nodes);
  const scaleInfo = unitScaleForPattern({ ...pattern, units: input.units || pattern.units }, nodes, edges, input);
  const patternWidthMm = Math.max(bbox.maxX - bbox.minX, 1.0e-9) * scaleInfo.unitScaleMm;
  const patternHeightMm = Math.max(bbox.maxY - bbox.minY, 1.0e-9) * scaleInfo.unitScaleMm;
  const page = pageChoice(patternWidthMm, patternHeightMm);
  // scale the pattern to fill the page (up or down) — the print is for folding,
  // not for metrology, so fitting A4 beats holding 1:1
  const drawScale = scaleInfo.unitScaleMm * page.fitScale;
  const spanX = Math.max(bbox.maxX - bbox.minX, 1.0e-9) * drawScale;
  const spanY = Math.max(bbox.maxY - bbox.minY, 1.0e-9) * drawScale;
  const drawWidthMm = page.rotate ? spanY : spanX;
  const drawHeightMm = page.rotate ? spanX : spanY;
  const patternX = page.marginMm + (page.usableWidth - drawWidthMm) / 2;
  const patternY = page.headerMm + (page.usableHeight - drawHeightMm) / 2;
  // rotate = a pure 90° rotation of the final printed image (same determinant
  // sign as the upright transform) — a mirror here would flip M/V chirality
  const transform = page.rotate
    ? (dev) => [
        patternX + (finiteNumber(dev[1], 0) - bbox.minY) * drawScale,
        patternY + (finiteNumber(dev[0], 0) - bbox.minX) * drawScale,
      ]
    : (dev) => [
        patternX + (finiteNumber(dev[0], 0) - bbox.minX) * drawScale,
        patternY + (bbox.maxY - finiteNumber(dev[1], 0)) * drawScale,
      ];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const exportedAt = input.exportedAt || new Date().toISOString();
  const modelName = String(input.modelName || pattern.name || input.state?.playgroundModel?.name || "crease pattern");
  const foldProgress = currentFoldProgress(input.state || {});
  const pageSize = page.orientation === "landscape" ? "A4 landscape" : "A4 portrait";
  const lines = printableEdges.map((edge) => lineElement(edge, nodeById, transform)).filter(Boolean);
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${page.widthMm}mm" height="${page.heightMm}mm" viewBox="0 0 ${page.widthMm} ${page.heightMm}" data-print-export="origami-playground-cp" data-orientation="${page.orientation}">
  <title>${escapeXml(modelName)}</title>
  <rect x="0" y="0" width="${page.widthMm}" height="${page.heightMm}" fill="#ffffff" />
  ${textLine(page.marginMm, 10, modelName, 4.6, "700")}
  <g id="crease-pattern" fill="none">
    ${lines.join("\n    ")}
  </g>
</svg>`;
  return {
    svg,
    metadata: {
      schema: "origami_playground_print_export_v1",
      page: {
        size: pageSize,
        width_mm: page.widthMm,
        height_mm: page.heightMm,
        orientation: page.orientation,
      },
      model: {
        name: modelName,
        fold_progress: foldProgress,
        exported_at: exportedAt,
      },
      scale: {
        unit_scale_mm: scaleInfo.unitScaleMm,
        note: scaleInfo.note,
        pattern_width_mm: patternWidthMm,
        pattern_height_mm: patternHeightMm,
        print_scale: page.fitScale,
        rotated_90: page.rotate,
        printed_width_mm: (page.rotate ? patternHeightMm : patternWidthMm) * page.fitScale,
        printed_height_mm: (page.rotate ? patternWidthMm : patternHeightMm) * page.fitScale,
        fits_on_a4: true,
      },
      edges: {
        total: edges.length,
        printable: printableEdges.length,
        omitted_facets: edges.length - printableEdges.length,
      },
    },
  };
}

export function creasePatternPrintFileName(document, exportedAt = new Date().toISOString()) {
  const base = fileSafeName(document?.metadata?.model?.name || "crease_pattern");
  return `${base}_crease_pattern_${exportedAt.replace(/[:.]/g, "-")}.svg`;
}

export function printPageHtml(document, options = {}) {
  const svg = document?.svg || "";
  const page = document?.metadata?.page || A4_PORTRAIT;
  const filename = options.filename || creasePatternPrintFileName(document, document?.metadata?.model?.exported_at);
  const encodedSvg = encodeURIComponent(svg);
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>${escapeXml(filename)}</title>
  <style>
    @page { size: ${page.width_mm}mm ${page.height_mm}mm; margin: 0; }
    html, body { margin: 0; background: #f1f3f4; color: #111; font-family: Arial, Helvetica, sans-serif; }
    .toolbar { display: flex; gap: 8px; align-items: center; padding: 10px 12px; }
    button, a { border: 1px solid #9aa3aa; background: white; color: #111; padding: 7px 10px; border-radius: 4px; text-decoration: none; font: inherit; }
    .sheet { width: ${page.width_mm}mm; height: ${page.height_mm}mm; margin: 0 auto 16px; background: white; box-shadow: 0 3px 16px rgba(0,0,0,.18); }
    .sheet svg { display: block; width: ${page.width_mm}mm; height: ${page.height_mm}mm; }
    @media print {
      html, body { background: white; }
      .toolbar { display: none; }
      .sheet { margin: 0; box-shadow: none; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <button type="button" onclick="window.print()">Print</button>
    <a download="${escapeAttr(filename)}" href="data:image/svg+xml;charset=utf-8,${encodedSvg}">Download SVG</a>
    <span>Print at 100%; turn off fit-to-page.</span>
  </div>
  <div class="sheet">${svg}</div>
</body>
</html>`;
}

export function openCreasePatternPrintPage(document, opener = globalThis.window) {
  if (!opener?.open) return false;
  const target = opener.open("", "_blank");
  if (!target?.document) return false;
  target.document.open();
  target.document.write(printPageHtml(document));
  target.document.close();
  return true;
}
