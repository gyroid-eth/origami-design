import { readFile } from "node:fs/promises";
import { buildCreasePatternPrintDocument, creasePatternPrintFileName, printPageHtml } from "./playground_print.js";
import { makeMiuraSheet } from "./sheetgen.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function patternFromPayload(payload) {
  return {
    schema: payload.schema,
    schema_version: payload.schema_version,
    name: payload.name,
    units: payload.units,
    nodes: (payload.nodes || []).map((node, index) => ({
      id: String(node.id ?? `v_${index}`),
      dev: [
        Number(node.dev?.[0] ?? node.rest3d?.[0] ?? 0),
        Number(node.dev?.[1] ?? node.rest3d?.[1] ?? 0),
      ],
    })),
    edges: (payload.edges || []).map((edge, index) => ({
      id: String(edge.id ?? `e_${index}`),
      vertices: (edge.vertices || []).map(String),
      assignment: String(edge.assignment || "U"),
      role: String(edge.role || (edge.assignment === "B" ? "boundary" : edge.assignment === "F" ? "facet" : "crease")),
    })),
  };
}

function patternFromSheet() {
  const fold = makeMiuraSheet({ rows: 3, cols: 3, a: 1, b: 1.2, angleDeg: 60, restAngleDeg: 180, foldDepth: 0, discretization: "single" });
  const vertexIds = fold.x_origami_design_vertex_ids || fold.vertices_coords.map((_, index) => `v_${index}`);
  const edgeIds = fold.x_origami_design_edge_ids || fold.edges_vertices.map((_, index) => `e_${index}`);
  return {
    schema: "origami_design_playground_v1",
    name: "parametric_miura_live",
    units: { length: "unitless" },
    nodes: fold.vertices_coords.map((coord, index) => ({
      id: vertexIds[index],
      dev: [coord[0], coord[1]],
    })),
    edges: fold.edges_vertices.map((pair, index) => {
      const assignment = fold.edges_assignment[index] || "U";
      return {
        id: edgeIds[index],
        vertices: pair.map((node) => vertexIds[node]),
        assignment,
        role: assignment === "B" ? "boundary" : assignment === "F" ? "facet" : "crease",
      };
    }),
  };
}

const kresling = JSON.parse(await readFile(new URL("./data/playground_kresling.json", import.meta.url), "utf8"));
const beta = JSON.parse(await readFile(new URL("./data/playground_miura3x3_beta.json", import.meta.url), "utf8"));
const html = await readFile(new URL("./playground.html", import.meta.url), "utf8");
// UI logic was extracted from playground.html into ui/playground.js — the wiring
// asserts must read the file that actually contains it (this test was silently
// red from that extraction until 2026-07-17).
const uiJs = await readFile(new URL("./ui/playground.js", import.meta.url), "utf8");
const kDoc = buildCreasePatternPrintDocument({
  pattern: patternFromPayload(kresling),
  modelName: "Kresling cylinder",
  state: { params: { foldProgress: 1 } },
  exportedAt: "2026-06-12T00:00:00.000Z",
});

assert(kDoc.metadata.schema === "origami_playground_print_export_v1", "print export metadata schema must be versioned");
assert(kDoc.metadata.page.size.startsWith("A4"), "print export must use A4");
assert(kDoc.metadata.scale.unit_scale_mm === 1, "Kresling mm preset keeps mm unit scale");
// 2026-07-17 spec (Shuto): the print is for folding — always scale to fit A4,
// and keep chrome to a single model-name line (no legend, no scale bar, no steps).
assert(kDoc.metadata.scale.print_scale > 0, "print export must record its fit-to-page scale");
assert(kDoc.metadata.scale.printed_width_mm <= kDoc.metadata.page.width_mm, "printed pattern must fit page width");
assert(kDoc.metadata.scale.printed_height_mm <= kDoc.metadata.page.height_mm, "printed pattern must fit page height");
// page is always A4 portrait; wide patterns must be rotated 90° to print largest
assert(kDoc.metadata.page.orientation === "portrait", "page must always be A4 portrait");
if (kDoc.metadata.scale.pattern_width_mm > kDoc.metadata.scale.pattern_height_mm) {
  assert(kDoc.metadata.scale.rotated_90 === true, "wide patterns must rotate 90 degrees to maximize print size");
}
assert(!kDoc.svg.includes('data-role="facet"'), "SVG must not include facet diagonals");
assert(kDoc.svg.includes('fill="#ffffff"'), "SVG must force a white background");
assert(kDoc.svg.includes(">Kresling cylinder</text>"), "SVG must show the model name");
const svgTextCount = (kDoc.svg.match(/<text/g) || []).length;
assert(svgTextCount === 1, `SVG must contain exactly one text line (model name), got ${svgTextCount}`);
assert(!kDoc.svg.includes("scale bar"), "SVG must not include a scale bar");
assert(!kDoc.svg.includes("mountain fold"), "SVG must not include an M/V legend");
assert(!kDoc.svg.includes("Score all printed fold lines"), "SVG must not include folding steps");
assert(kDoc.svg.includes('stroke="#d62728"'), "SVG must draw M creases in red");
assert(kDoc.svg.includes('stroke="#1f77b4"'), "SVG must draw V creases in blue");
assert(kDoc.svg.includes('stroke-dasharray="4 3"'), "SVG must draw V creases dashed");
assert(kDoc.svg.includes('stroke="#111111"'), "SVG must draw boundary/cut edges in black");
assert(creasePatternPrintFileName(kDoc, "2026-06-12T00:00:00.000Z").endsWith(".svg"), "print filename must be an SVG download");
assert(printPageHtml(kDoc).includes("@media print"), "print page must include print stylesheet");
assert(html.includes("id=\"printCp\""), "playground UI must expose a CP print button");
assert(uiJs.includes("buildCreasePatternPrintDocument"), "playground must use the print exporter module");
assert(uiJs.includes("openCreasePatternPrintPage"), "playground must open a print-specific page");
assert(uiJs.includes("printCreasePattern(options = {})"), "playground API must expose CP print export");

const sheetDoc = buildCreasePatternPrintDocument({
  pattern: patternFromSheet(),
  modelName: "Miura sheet",
  state: { params: { foldProgress: 0.5 } },
  exportedAt: "2026-06-12T00:00:00.000Z",
});
assert(sheetDoc.metadata.scale.note.includes("dimensionless model"), "parametric sheet must document unit conversion");
assert(Math.abs(sheetDoc.metadata.scale.unit_scale_mm - 25) < 1.0e-9, "unit sheet should default to 25mm panel scale");
const betaDoc = buildCreasePatternPrintDocument({
  pattern: patternFromPayload(beta),
  modelName: "Miura beta",
  state: { params: { foldProgress: 1 } },
  exportedAt: "2026-06-12T00:00:00.000Z",
});
assert(betaDoc.metadata.edges.omitted_facets > 0, "print export must omit virtual facet diagonals when present");
assert(!betaDoc.svg.includes('data-role="facet"'), "beta SVG must not include facet diagonals");

console.log(JSON.stringify({
  kresling: {
    page: kDoc.metadata.page,
    scale: kDoc.metadata.scale,
    edges: kDoc.metadata.edges,
  },
  sheet: {
    scale: sheetDoc.metadata.scale,
  },
  beta: {
    edges: betaDoc.metadata.edges,
  },
}, null, 2));
