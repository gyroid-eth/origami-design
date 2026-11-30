const SPECIAL_MODEL_REASONS = Object.freeze({
  miura3x3_beta: "β=15° wedge-defect model for the snap-lock concept; use miura3x3 for the standard plain 3×3 Miura.",
  m1_single_vertex: "Single-vertex research reference, not a general sheet model.",
  zf_vertex_compliant: "Compliant single-vertex research fixture, not a standard rigid-origami model.",
  seam_cylinder: "Purpose-built seam/weld fixture.",
  tri_prism_3square: "Purpose-built three-square weld demonstration fixture.",
  tri_prism_3x2: "Purpose-built two-seam weld demonstration fixture.",
  kresling_foldweld: "Purpose-built Kresling column-weld demonstration fixture.",
  miura_svg_demo: "Pre-converted SVG-path demonstration asset, not the standard plain 3×3 Miura.",
});

function cleanName(value) {
  return String(value || "").trim();
}

export function presetNameFromPath(path, label = "") {
  if (path === "sheet") return "sheet";
  const fileName = String(path || "").split("/").pop() || "";
  const fromPath = fileName.replace(/^playground_/, "").replace(/\.json$/i, "");
  if (fromPath) return fromPath;
  return cleanName(label).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

export function presetLibraryModels(options = []) {
  return Array.from(options, (option) => {
    const path = cleanName(option.path ?? option.value);
    const label = cleanName(option.label ?? option.textContent ?? option.text);
    const name = presetNameFromPath(path, label);
    return {
      name,
      label: label || name,
      source: "preset",
      status: "ready",
      vert_count: null,
      heavy: false,
      category: "Preset",
      load_path: path,
      origin: "preset",
      parametric: path === "sheet",
    };
  }).filter((model) => model.name && model.load_path);
}

function manifestLoadPath(model) {
  if (model.load_path) return String(model.load_path);
  const baked = model.baked_file || (model.prebaked ? `${model.name}.json` : null);
  return baked ? `./data/converted/${baked}` : null;
}

export function normalizeLibraryModel(model, origin = "manifest") {
  const name = cleanName(model?.name);
  if (!name) throw new Error(`library model from ${origin} has no name`);
  const specialReason = cleanName(model.special_reason || SPECIAL_MODEL_REASONS[name]);
  const status = cleanName(model.status || "ready");
  const loadPath = origin === "preset" ? cleanName(model.load_path) : manifestLoadPath(model);
  const rawVertCount = model.vert_count;
  return Object.freeze({
    name,
    display_name: name,
    source: cleanName(model.source || origin),
    status,
    vert_count: rawVertCount !== null && rawVertCount !== undefined && rawVertCount !== ""
      && Number.isFinite(Number(rawVertCount)) ? Number(rawVertCount) : null,
    heavy: model.heavy === true,
    category: cleanName(model.category || (origin === "preset" ? "Preset" : "Uncategorized")),
    special: specialReason.length > 0,
    reason: specialReason || cleanName(model.reason),
    special_reason: specialReason || null,
    load_path: loadPath || null,
    loadable: status === "ready" && (model.parametric === true || Boolean(loadPath)),
    parametric: model.parametric === true,
    origins: Object.freeze([origin]),
  });
}

export function buildModelLibrary({ manifestModels = [], localModels = [], presetModels = [], extraModels = [] } = {}) {
  const rows = [
    ...Array.from(localModels, (model) => [model, "local"]),
    ...Array.from(manifestModels, (model) => [model, model.library_origin || "manifest"]),
    ...Array.from(presetModels, (model) => [model, "preset"]),
    ...Array.from(extraModels, (model) => [model, model.origin || "extra"]),
  ];
  const byName = new Map();
  for (const [raw, origin] of rows) {
    const normalized = normalizeLibraryModel(raw, origin);
    const key = normalized.name.toLowerCase();
    const previous = byName.get(key);
    if (!previous) {
      byName.set(key, normalized);
      continue;
    }
    if (previous.load_path !== normalized.load_path || previous.parametric !== normalized.parametric) {
      // Human libraries may contain genuinely different assets with the same
      // display name (currently Kresling FOLD, SVG, and retained JSON). Keep all
      // of them addressable instead of silently making two UI cards load the
      // first payload. The first keeps the short name; collisions get a stable
      // source-qualified canonical name.
      const suffix = cleanName(normalized.source || origin).toLowerCase().replace(/[^a-z0-9]+/g, "-") || origin;
      const aliasBase = `${normalized.name}@${suffix}`;
      let alias = aliasBase;
      let serial = 2;
      while (byName.has(alias.toLowerCase())) alias = `${aliasBase}-${serial++}`;
      byName.set(alias.toLowerCase(), Object.freeze({ ...normalized, name: alias }));
      continue;
    }
    byName.set(key, Object.freeze({
      ...previous,
      special: previous.special || normalized.special,
      reason: previous.reason || normalized.reason,
      special_reason: previous.special_reason || normalized.special_reason,
      origins: Object.freeze([...new Set([...previous.origins, ...normalized.origins])]),
    }));
  }
  return Object.freeze([...byName.values()].sort((a, b) => a.name.localeCompare(b.name)));
}

export function findLibraryModel(models, name) {
  const key = cleanName(name).toLowerCase();
  if (!key) throw new Error("library model name is required");
  const model = Array.from(models || []).find((candidate) => candidate.name.toLowerCase() === key);
  if (!model) throw new Error(`unknown library model: ${name}`);
  if (!model.loadable) throw new Error(`library model ${model.name} is not loadable (${model.status}${model.reason ? `: ${model.reason}` : ""})`);
  return model;
}

export const MODEL_LIBRARY_SPECIAL_REASONS = SPECIAL_MODEL_REASONS;
