import assert from "node:assert/strict";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { HeadlessSession } from "../headless_session.mjs";
import { makeMiuraSheet } from "../sheetgen.js";
import { components, hingeDiagnostics, integrity, modelFromCanonical, modelFromFold, signedDihedral } from "../solver.js";
import { MAX_FLAT_REST_DEG, foldPercentToFoldDepth, foldPercentToRestAngleDeg } from "../playground_core.js";
import {
  assertBranchSignaturesEqual,
  assertDistinctBranchIds,
  branchId,
  compareBranchSignatures,
  mirrorZPositions,
} from "./branch_id.mjs";

const HARNESS_DIR = dirname(fileURLToPath(import.meta.url));
const WEBDEMO_DIR = dirname(HARNESS_DIR);
const ROOT = dirname(WEBDEMO_DIR);
const DEG = 180.0 / Math.PI;
const RAD = Math.PI / 180.0;
const EPS = 1.0e-12;

async function fileExists(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function edgeKey(a, b) {
  const left = Number(a);
  const right = Number(b);
  return left < right ? `${left},${right}` : `${right},${left}`;
}

function chunkPositions(values) {
  const out = [];
  for (let i = 0; i < values.length; i += 3) out.push([values[i], values[i + 1], values[i + 2]]);
  return out;
}

function flattenPositions(points) {
  if (points instanceof Float64Array) return new Float64Array(points);
  if (!Array.isArray(points)) return new Float64Array([]);
  if (points.length > 0 && Array.isArray(points[0])) {
    const out = new Float64Array(points.length * 3);
    points.forEach((point, index) => {
      out[3 * index] = Number(point[0]);
      out[3 * index + 1] = Number(point[1]);
      out[3 * index + 2] = Number(point[2] || 0);
    });
    return out;
  }
  return new Float64Array(points.map(Number));
}

function maxCreaseResidualDeg(model, positions) {
  return hingeDiagnostics(model, positions)
    .filter((row) => row.kind !== "facet_bend")
    .reduce((acc, row) => Math.max(acc, row.residualAbsDeg), 0.0);
}

function totalEnergy(model, positions) {
  const c = components(model, positions);
  return c.axial + c.crease + c.facet_bend;
}

function mean(values) {
  return values.length === 0 ? NaN : values.reduce((acc, value) => acc + value, 0.0) / values.length;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function wrappedDegDiff(actualDeg, targetDeg) {
  const delta = (actualDeg - targetDeg) * RAD;
  return Math.atan2(Math.sin(delta), Math.cos(delta)) * DEG;
}

function miuraAnalyticZigzagDeg(axialDeg, sectorAngleDeg) {
  const halfAxial = Math.abs(axialDeg) * RAD / 2.0;
  const sector = Math.abs(sectorAngleDeg) * RAD;
  return 2.0 * Math.atan(Math.tan(halfAxial) / Math.cos(sector)) * DEG;
}

function bboxDimensions(positions) {
  const flat = flattenPositions(positions);
  if (flat.length === 0) return [0, 0, 0];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < flat.length; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      min[k] = Math.min(min[k], flat[i + k]);
      max[k] = Math.max(max[k], flat[i + k]);
    }
  }
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

function centeredPoints(positions) {
  const flat = flattenPositions(positions);
  const count = Math.floor(flat.length / 3);
  const centroid = [0, 0, 0];
  for (let i = 0; i < flat.length; i += 3) {
    centroid[0] += flat[i];
    centroid[1] += flat[i + 1];
    centroid[2] += flat[i + 2];
  }
  if (count > 0) {
    centroid[0] /= count;
    centroid[1] /= count;
    centroid[2] /= count;
  }
  const points = [];
  for (let i = 0; i < flat.length; i += 3) {
    points.push([flat[i] - centroid[0], flat[i + 1] - centroid[1], flat[i + 2] - centroid[2]]);
  }
  return { points, centroid, count };
}

function covariance3(moving, target) {
  const h = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let index = 0; index < moving.length; index += 1) {
    const a = moving[index];
    const b = target[index];
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) h[r][c] += a[r] * b[c];
    }
  }
  return h;
}

function hornMatrix(h) {
  const [hxx, hxy, hxz] = h[0];
  const [hyx, hyy, hyz] = h[1];
  const [hzx, hzy, hzz] = h[2];
  const trace = hxx + hyy + hzz;
  return [
    [trace, hyz - hzy, hzx - hxz, hxy - hyx],
    [hyz - hzy, hxx - hyy - hzz, hxy + hyx, hzx + hxz],
    [hzx - hxz, hxy + hyx, -hxx + hyy - hzz, hyz + hzy],
    [hxy - hyx, hzx + hxz, hyz + hzy, -hxx - hyy + hzz],
  ];
}

function matVec4(matrix, vector) {
  return matrix.map((row) => row.reduce((acc, value, index) => acc + value * vector[index], 0.0));
}

function normalize4(vector) {
  const norm = Math.hypot(vector[0], vector[1], vector[2], vector[3]);
  return norm <= EPS ? [1, 0, 0, 0] : vector.map((value) => value / norm);
}

function rayleigh4(matrix, vector) {
  const mv = matVec4(matrix, vector);
  return vector.reduce((acc, value, index) => acc + value * mv[index], 0.0);
}

function largestQuaternion(matrix) {
  const starts = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
    [0.5, 0.5, 0.5, 0.5],
  ];
  let best = starts[0];
  let bestValue = -Infinity;
  for (const start of starts) {
    let q = normalize4(start);
    for (let iter = 0; iter < 80; iter += 1) q = normalize4(matVec4(matrix, q));
    const value = rayleigh4(matrix, q);
    if (value > bestValue) {
      bestValue = value;
      best = q;
    }
  }
  return best;
}

function rotationFromQuaternion(qInput) {
  const [w, x, y, z] = normalize4(qInput);
  return [
    [1 - 2 * y * y - 2 * z * z, 2 * x * y - 2 * z * w, 2 * x * z + 2 * y * w],
    [2 * x * y + 2 * z * w, 1 - 2 * x * x - 2 * z * z, 2 * y * z - 2 * x * w],
    [2 * x * z - 2 * y * w, 2 * y * z + 2 * x * w, 1 - 2 * x * x - 2 * y * y],
  ];
}

function transpose3(matrix) {
  return [
    [matrix[0][0], matrix[1][0], matrix[2][0]],
    [matrix[0][1], matrix[1][1], matrix[2][1]],
    [matrix[0][2], matrix[1][2], matrix[2][2]],
  ];
}

function applyRotation(matrix, point) {
  return [
    matrix[0][0] * point[0] + matrix[0][1] * point[1] + matrix[0][2] * point[2],
    matrix[1][0] * point[0] + matrix[1][1] * point[1] + matrix[1][2] * point[2],
    matrix[2][0] * point[0] + matrix[2][1] * point[1] + matrix[2][2] * point[2],
  ];
}

function rmsForRotation(matrix, moving, target) {
  let sumSq = 0.0;
  for (let index = 0; index < moving.length; index += 1) {
    const p = applyRotation(matrix, moving[index]);
    const q = target[index];
    sumSq += (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
  }
  return Math.sqrt(sumSq / Math.max(moving.length, 1));
}

function kabschRms(movingPositions, targetPositions) {
  const moving = centeredPoints(movingPositions);
  const target = centeredPoints(targetPositions);
  assert.equal(moving.count, target.count, "Kabsch comparison requires equal point counts");
  if (moving.count === 0) return { rms: 0, rms_rel: 0, scale: 1 };
  const covariance = covariance3(moving.points, target.points);
  const rotation = rotationFromQuaternion(largestQuaternion(hornMatrix(covariance)));
  const rms = Math.min(
    rmsForRotation(rotation, moving.points, target.points),
    rmsForRotation(transpose3(rotation), moving.points, target.points),
  );
  const scale = Math.max(...bboxDimensions(targetPositions), EPS);
  return { rms, rms_rel: rms / scale, scale };
}

function rawRms(movingPositions, targetPositions) {
  const moving = flattenPositions(movingPositions);
  const target = flattenPositions(targetPositions);
  assert.equal(moving.length, target.length, "raw RMS comparison requires equal coordinate counts");
  let sumSq = 0.0;
  for (let index = 0; index < moving.length; index += 1) sumSq += (moving[index] - target[index]) ** 2;
  return Math.sqrt(sumSq / Math.max(moving.length / 3, 1));
}

function buildH1OracleModel(oracle) {
  const params = oracle.fold_params || {};
  const fold = makeMiuraSheet({
    rows: params.rows,
    cols: params.cols,
    a: params.a,
    b: params.b,
    angleDeg: params.angleDeg,
    restAngleDeg: params.axialFoldDeg,
    discretization: "single",
  });
  return modelFromFold(fold, {
    axialStiffness: 30,
    creaseStiffness: 0.8,
    facetStiffness: 0.8,
  });
}

function h1OracleRows(oracle, { includeFacetBend = false } = {}) {
  return (oracle.realised_per_hinge_dihedral_deg || [])
    .filter((row) => includeFacetBend || row.kind !== "facet_bend")
    .map((row) => ({
      hinge: Number(row.hinge),
      kind: String(row.kind),
      family: String(row.family || ""),
      dihedralDeg: Number(row.dihedralDeg),
    }));
}

function h1FamilyMeans(oracle) {
  const byFamily = new Map();
  for (const row of h1OracleRows(oracle)) {
    if (!byFamily.has(row.family)) byFamily.set(row.family, []);
    byFamily.get(row.family).push(Math.abs(row.dihedralDeg));
  }
  return Object.fromEntries([...byFamily.entries()].map(([family, values]) => [family, mean(values)]));
}

function validateH1Oracle(oracle, model) {
  const errors = [];
  const rows = h1OracleRows(oracle, { includeFacetBend: true });
  const creases = h1OracleRows(oracle);
  if (oracle.schema !== "origami_h1_fk_oracle_v1") errors.push(`unexpected schema ${oracle.schema}`);
  if (rows.length !== model.hinges.length) errors.push(`hinge count mismatch: oracle ${rows.length} model ${model.hinges.length}`);
  if (creases.length !== model.hinges.filter((hinge) => hinge.kind !== "facet_bend").length) {
    errors.push(`crease count mismatch: oracle ${creases.length}`);
  }

  for (const row of rows) {
    const hinge = model.hinges[row.hinge];
    if (!hinge) errors.push(`oracle hinge ${row.hinge} missing from model`);
    else if (hinge.kind !== row.kind) errors.push(`hinge ${row.hinge} kind mismatch: ${row.kind} != ${hinge.kind}`);
  }

  const params = oracle.fold_params || {};
  const anchor = oracle.analytic_anchor || {};
  const tolerances = oracle.tolerances || {};
  const analyticZigzag = miuraAnalyticZigzagDeg(Number(anchor.axial_deg), Number(params.angleDeg));
  const familyMeans = h1FamilyMeans(oracle);
  const axialErr = Math.abs(familyMeans.axial - Number(anchor.axial_deg));
  const zigzagErr = Math.abs(familyMeans.zigzag - Number(anchor.zigzag_deg));
  const analyticFormulaErr = Math.abs(analyticZigzag - Number(anchor.zigzag_deg));
  const crossCheckTol = Number(tolerances.analytic_family_mean_deg ?? 2.0);
  if (!Number.isFinite(axialErr) || axialErr > crossCheckTol) errors.push(`axial analytic cross-check failed: ${axialErr}`);
  if (!Number.isFinite(zigzagErr) || zigzagErr > crossCheckTol) errors.push(`zigzag analytic cross-check failed: ${zigzagErr}`);
  if (!Number.isFinite(analyticFormulaErr) || analyticFormulaErr > 0.01) {
    errors.push(`zigzag formula mismatch: ${analyticFormulaErr}`);
  }
  if (Number(oracle.max_bar_strain) > Number(tolerances.oracle_max_bar_strain ?? tolerances.max_bar_strain ?? Infinity)) {
    errors.push(`oracle max_bar_strain too high: ${oracle.max_bar_strain}`);
  }

  const referencePositions = oracle.samples?.kabsch_reference_positions;
  const referenceBranch = referencePositions ? branchId(referencePositions, model).branchKey : null;
  if (referenceBranch !== oracle.branch_id) errors.push(`reference branch_id mismatch: ${referenceBranch} != ${oracle.branch_id}`);

  return {
    pass: errors.length === 0,
    errors,
    metrics: {
      oracle_schema: oracle.schema,
      model_hinges: model.hinges.length,
      oracle_hinges: rows.length,
      crease_count: creases.length,
      analytic_formula_zigzag_deg: analyticZigzag,
      analytic_family_means_realised_deg: familyMeans,
      analytic_errors_deg: { axial: axialErr, zigzag: zigzagErr, formula_zigzag: analyticFormulaErr },
      analytic_cross_check_tol_deg: crossCheckTol,
      reference_branch_id: referenceBranch,
      expected_branch_id: oracle.branch_id,
      max_bar_strain: Number(oracle.max_bar_strain),
    },
  };
}

function compareH1OraclePositions(oracle, model, positions) {
  const coords = flattenPositions(positions);
  const tolerances = oracle.tolerances || {};
  const signature = branchId(coords, model);
  const residuals = [];
  for (const row of h1OracleRows(oracle)) {
    const hinge = model.hinges[row.hinge];
    const actualDeg = signedDihedral(coords, hinge.faceA, hinge.faceB, hinge.edge) * DEG;
    residuals.push(wrappedDegDiff(actualDeg, row.dihedralDeg));
  }
  const absResiduals = residuals.map((value) => Math.abs(value));
  const maxDihedralResidualDeg = Math.max(...absResiduals);
  const rmsDihedralResidualDeg = Math.sqrt(mean(residuals.map((value) => value * value)));
  const referencePositions = oracle.samples?.kabsch_reference_positions;
  const kabsch = referencePositions ? kabschRms(coords, referencePositions) : null;
  const raw = referencePositions ? rawRms(coords, referencePositions) : null;
  const restIntegrity = integrity(model, coords);
  const pass = signature.branchKey === oracle.branch_id
    && maxDihedralResidualDeg <= Number(tolerances.tight_driver_max_dihedral_residual_deg ?? Infinity)
    && rmsDihedralResidualDeg <= Number(tolerances.tight_driver_rms_dihedral_residual_deg ?? Infinity)
    && (!kabsch || kabsch.rms_rel <= Number(tolerances.kabsch_rms_rel ?? Infinity))
    && restIntegrity.max_bar_strain <= Number(tolerances.driver_max_bar_strain ?? tolerances.max_bar_strain ?? Infinity);
  return {
    pass,
    branch_pass: signature.branchKey === oracle.branch_id,
    branch_id: signature.branchKey,
    expected_branch_id: oracle.branch_id,
    max_dihedral_residual_deg: maxDihedralResidualDeg,
    rms_dihedral_residual_deg: rmsDihedralResidualDeg,
    kabsch_rms: kabsch?.rms ?? null,
    kabsch_rms_rel: kabsch?.rms_rel ?? null,
    raw_rms_not_used_for_pass: raw,
    max_bar_strain: restIntegrity.max_bar_strain,
  };
}

function rigidTransformPositions(positions) {
  const flat = flattenPositions(positions);
  const out = new Float64Array(flat.length);
  const angle = 0.5;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  for (let i = 0; i < flat.length; i += 3) {
    const x = flat[i];
    const y = flat[i + 1];
    const z = flat[i + 2];
    out[i] = c * x - s * y + 13.0;
    out[i + 1] = s * x + c * y - 7.0;
    out[i + 2] = z + 5.0;
  }
  return out;
}

function scaleZPositions(positions, scale) {
  const out = flattenPositions(positions);
  for (let i = 2; i < out.length; i += 3) out[i] *= scale;
  return out;
}

function h1TeethFixtureSummary(oracle) {
  const driverCases = oracle.teeth_reference?.driver_vs_oracle || oracle.teeth_reference?.cases || [];
  const crossCheckCases = oracle.teeth_reference?.cross_check || [];
  const findCase = (needle) => driverCases.find((row) => String(row.name || "").includes(needle));
  const findCrossCheck = (needle) => crossCheckCases.find((row) => String(row.name || "").includes(needle));
  const rigid = findCase("rigid_move");
  const wrong = findCase("wrong_branch");
  const partial = findCase("partial_fold");
  const trueMiura = findCrossCheck("true_miura");
  const scrambled = findCrossCheck("scrambled");
  const tightTol = Number(oracle.tolerances?.tight_driver_max_dihedral_residual_deg ?? 1.0);
  const degeneracyMargin = Math.min(
    Number(wrong?.max_dihedral_diff_deg ?? 0),
    Number(partial?.max_dihedral_diff_deg ?? 0),
  ) / tightTol;
  return {
    pass: rigid?.pass === true
      && wrong?.fails === true
      && partial?.fails === true
      && degeneracyMargin >= 10.0
      && (crossCheckCases.length === 0 || (trueMiura?.pass === true && scrambled?.fails === true)),
    schema: oracle.teeth_reference?.schema || null,
    driver_vs_oracle: driverCases,
    cross_check: crossCheckCases,
    tight_tol_deg: tightTol,
    degeneracy_margin_x: degeneracyMargin,
  };
}

async function freshH1HeadlessDriverComparison(oracle, model) {
  const params = oracle.fold_params || {};
  const foldPercent = Number(params.axialFoldDeg) / MAX_FLAT_REST_DEG;
  const session = new HeadlessSession();
  try {
    const state = await session.loadSheet(foldPercent, {
      rows: params.rows,
      cols: params.cols,
      a: params.a,
      b: params.b,
      angleDeg: params.angleDeg,
      axialStiffness: 30,
      creaseStiffness: 0.8,
      facetStiffness: 0.8,
      discretization: "single",
      iterationsPerStep: Number(oracle.tolerances?.fresh_driver_iterations ?? 240),
      initialState: "auto",
    });
    const liveState = session.getState();
    const driver = compareH1OraclePositions(oracle, model, liveState.positions);
    const mirrorFail = compareH1OraclePositions(oracle, model, mirrorZPositions(liveState.positions));
    const partialFail = compareH1OraclePositions(oracle, model, scaleZPositions(liveState.positions, 0.5));
    return {
      pass: driver.pass && !mirrorFail.pass && !partialFail.pass,
      fold_percent: foldPercent,
      worker_state: {
        success: Boolean(state.success),
        iterations: Number(state.iterations ?? 0),
        energy: Number(state.energy),
        max_crease_residual_deg: Number(state.maxCreaseResidual),
        max_bar_strain: Number(state.integrity?.max_bar_strain),
        model_source: state.modelSource,
        model_name: state.playgroundModel?.name || null,
      },
      driver,
      falsification_teeth: {
        mirror_fails: mirrorFail,
        partial_fails: partialFail,
      },
    };
  } catch (error) {
    return {
      pass: false,
      fold_percent: foldPercent,
      error: error.message,
    };
  } finally {
    await session.close();
  }
}

function normalizePlaygroundDesign(payload) {
  const nodes = payload.nodes || [];
  const canonicalSums = [];
  const canonicalCounts = [];
  const nodeIdToCanonical = new Map();
  nodes.forEach((node, fallbackIndex) => {
    const canonical = Number(node.canonical_index ?? node.canonicalIndex ?? fallbackIndex);
    if (!Number.isInteger(canonical) || canonical < 0) return;
    nodeIdToCanonical.set(String(node.id ?? `v_${fallbackIndex}`), canonical);
    if (!canonicalSums[canonical]) {
      canonicalSums[canonical] = [0.0, 0.0, 0.0];
      canonicalCounts[canonical] = 0;
    }
    const p = node.dev || node.rest3d || [0, 0, 0];
    canonicalSums[canonical][0] += Number(p[0] ?? 0);
    canonicalSums[canonical][1] += Number(p[1] ?? 0);
    canonicalSums[canonical][2] += Number(node.rest3d?.[2] ?? p[2] ?? 0);
    canonicalCounts[canonical] += 1;
  });

  let vertices = canonicalSums.map((sum, index) => {
    const count = Math.max(canonicalCounts[index] || 0, 1);
    return [sum[0] / count, sum[1] / count, sum[2] / count];
  });
  if (vertices.length === 0 && payload.model?.positions0) {
    vertices = chunkPositions(flattenPositions(payload.model.positions0));
  }

  const edges = (payload.edges || []).map((edge, index) => {
    const canonical = Array.isArray(edge.canonical) && edge.canonical.length >= 2
      ? edge.canonical.map(Number)
      : (edge.vertices || []).map((id) => nodeIdToCanonical.get(String(id)));
    return {
      id: String(edge.id ?? `e_${String(index).padStart(3, "0")}`),
      vertices: canonical.slice(0, 2),
      assignment: String(edge.assignment || "U"),
      role: String(edge.role || ""),
    };
  });

  return {
    name: payload.name || "playground_design",
    vertices,
    edges,
    faces: (payload.faces || []).map((face) => (face.vertices || face).map(Number)),
    model: payload.model || null,
  };
}

function normalizeFoldDesign(fold) {
  return {
    name: fold.file_title || fold.name || "fold_design",
    vertices: (fold.vertices_coords || []).map((point) => [
      Number(point[0] ?? 0),
      Number(point[1] ?? 0),
      Number(point[2] ?? 0),
    ]),
    edges: (fold.edges_vertices || []).map((edge, index) => ({
      id: String(fold.x_origami_design_edge_ids?.[index] ?? `e_${String(index).padStart(3, "0")}`),
      vertices: edge.map(Number),
      assignment: String(fold.edges_assignment?.[index] || "U"),
      role: String(fold.edges_assignment?.[index] === "B" ? "boundary" : "crease"),
    })),
    faces: (fold.faces_vertices || []).map((face) => face.map(Number)),
    model: null,
  };
}

function normalizeDesign(design) {
  if (design?.schema === "origami_design_playground_v1") return normalizePlaygroundDesign(design);
  return normalizeFoldDesign(design || {});
}

function sectorAnglesDeg(center, incident) {
  const rows = incident
    .map((row) => {
      const p = row.point;
      return {
        ...row,
        angle: Math.atan2(p[1] - center[1], p[0] - center[0]),
        radius: Math.hypot(p[0] - center[0], p[1] - center[1]),
      };
    })
    .filter((row) => row.radius > EPS)
    .sort((a, b) => a.angle - b.angle);
  if (rows.length !== incident.length) return null;
  const out = [];
  for (let i = 0; i < rows.length; i += 1) {
    const current = rows[i].angle;
    const next = rows[(i + 1) % rows.length].angle + (i + 1 === rows.length ? Math.PI * 2 : 0);
    out.push((next - current) * DEG);
  }
  return out;
}

function structuralValidate(design) {
  const normalized = normalizeDesign(design);
  const issues = [];
  const diagnostics = {
    integrity: {
      vertices: normalized.vertices.length,
      edges: normalized.edges.length,
      faces: normalized.faces.length,
      duplicate_edges: 0,
      invalid_edges: 0,
      degenerate_edges: 0,
      model: null,
    },
    maekawa: { vertices: [] },
    kawasaki: { vertices: [] },
    orientability: { nonmanifold_edges: 0 },
  };

  const seenEdges = new Set();
  for (const edge of normalized.edges) {
    const [a, b] = edge.vertices;
    const valid = Number.isInteger(a) && Number.isInteger(b)
      && a >= 0 && b >= 0
      && a < normalized.vertices.length && b < normalized.vertices.length;
    if (!valid) {
      diagnostics.integrity.invalid_edges += 1;
      issues.push({ gate: "integrity", severity: "error", message: `invalid edge endpoint in ${edge.id}` });
      continue;
    }
    if (a === b) {
      diagnostics.integrity.degenerate_edges += 1;
      issues.push({ gate: "integrity", severity: "error", message: `degenerate edge ${edge.id}` });
      continue;
    }
    const key = edgeKey(a, b);
    if (seenEdges.has(key)) diagnostics.integrity.duplicate_edges += 1;
    seenEdges.add(key);
  }
  if (diagnostics.integrity.duplicate_edges > 0) {
    issues.push({
      gate: "integrity",
      severity: "error",
      message: `${diagnostics.integrity.duplicate_edges} duplicate canonical edges`,
    });
  }

  if (normalized.model) {
    try {
      const model = modelFromCanonical(normalized.model);
      const modelIntegrity = integrity(model, model.positions0);
      diagnostics.integrity.model = modelIntegrity;
      if (modelIntegrity.max_bar_strain > 1.0e-9) {
        issues.push({
          gate: "integrity",
          severity: "error",
          message: `model rest max bar strain ${modelIntegrity.max_bar_strain}`,
        });
      }
    } catch (error) {
      issues.push({ gate: "integrity", severity: "error", message: `canonical model failed to load: ${error.message}` });
    }
  }

  const faceOwners = new Map();
  normalized.faces.forEach((face, faceIndex) => {
    if (new Set(face).size < 3) {
      issues.push({ gate: "integrity", severity: "error", message: `degenerate face ${faceIndex}` });
      return;
    }
    for (let i = 0; i < face.length; i += 1) {
      const key = edgeKey(face[i], face[(i + 1) % face.length]);
      if (!faceOwners.has(key)) faceOwners.set(key, []);
      faceOwners.get(key).push(faceIndex);
    }
  });
  for (const [key, owners] of faceOwners.entries()) {
    if (owners.length > 2) {
      diagnostics.orientability.nonmanifold_edges += 1;
      issues.push({ gate: "orientability", severity: "error", message: `nonmanifold face edge ${key}` });
    }
  }

  const incident = new Map();
  for (const edge of normalized.edges) {
    if (edge.assignment !== "M" && edge.assignment !== "V") continue;
    const [a, b] = edge.vertices;
    if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
    if (!incident.has(a)) incident.set(a, []);
    if (!incident.has(b)) incident.set(b, []);
    incident.get(a).push({ other: b, assignment: edge.assignment, point: normalized.vertices[b], edgeId: edge.id });
    incident.get(b).push({ other: a, assignment: edge.assignment, point: normalized.vertices[a], edgeId: edge.id });
  }

  for (const [vertex, rows] of incident.entries()) {
    if (rows.length !== 4) continue;
    const m = rows.filter((row) => row.assignment === "M").length;
    const v = rows.filter((row) => row.assignment === "V").length;
    const maekawaDelta = Math.abs(m - v);
    const maekawaRow = { vertex, degree: rows.length, M: m, V: v, maekawa_delta: maekawaDelta };
    diagnostics.maekawa.vertices.push(maekawaRow);
    if (maekawaDelta !== 2) {
      issues.push({
        gate: "maekawa",
        severity: "error",
        message: `vertex ${vertex} has |M-V|=${maekawaDelta}, expected 2`,
      });
    }

    const sectors = sectorAnglesDeg(normalized.vertices[vertex], rows);
    if (!sectors) {
      issues.push({ gate: "kawasaki", severity: "error", message: `vertex ${vertex} has a zero-length sector ray` });
      continue;
    }
    const alternateA = sectors[0] + sectors[2];
    const alternateB = sectors[1] + sectors[3];
    const kawasakiDeltaDeg = Math.max(Math.abs(alternateA - 180.0), Math.abs(alternateB - 180.0));
    diagnostics.kawasaki.vertices.push({
      vertex,
      sectors_deg: sectors,
      alternate_sums_deg: [alternateA, alternateB],
      kawasaki_delta_deg: kawasakiDeltaDeg,
    });
    if (kawasakiDeltaDeg > 1.0e-6) {
      issues.push({
        gate: "kawasaki",
        severity: "error",
        message: `vertex ${vertex} Kawasaki delta ${kawasakiDeltaDeg} deg`,
      });
    }
  }

  const passed = issues.filter((issue) => issue.severity !== "info").length === 0;
  return {
    schema: "origami_validate_result_v1",
    ok: passed,
    passed,
    diagnostics,
    issues,
  };
}

function normalizeValidateResult(raw) {
  if (typeof raw === "boolean") {
    return { schema: "origami_validate_result_v1", ok: raw, passed: raw, diagnostics: {}, issues: [] };
  }
  const passed = Boolean(raw?.ok ?? raw?.passed ?? raw?.valid ?? raw?.pass ?? false);
  return {
    schema: raw?.schema || "origami_validate_result_v1",
    ok: passed,
    passed,
    diagnostics: raw?.diagnostics || {},
    issues: Array.isArray(raw?.issues) ? raw.issues : [],
    raw,
  };
}

export async function loadValidator(options = {}) {
  const validatePath = join(WEBDEMO_DIR, "validate.mjs");
  if (await fileExists(validatePath)) {
    const module = await import(pathToFileURL(validatePath).href);
    const validate = module.validate || module.default;
    if (typeof validate !== "function") {
      throw new Error("webdemo/validate.mjs exists but does not export validate()");
    }
    return { source: "webdemo/validate.mjs", validate };
  }
  if (options.allowFallback === false) {
    throw new Error("webdemo/validate.mjs is not available");
  }
  return { source: "webdemo/harness fallback structural validator", validate: structuralValidate };
}

function makeRng(seedText) {
  let state = 2166136261;
  for (const char of seedText) {
    state ^= char.charCodeAt(0);
    state = Math.imul(state, 16777619) >>> 0;
  }
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function singleVertexFold({ name, sectorsDeg, assignments, knownValid, seed, radiusJitter = [1, 1, 1, 1] }) {
  const vertices = [[0, 0, 0]];
  let angle = 0.0;
  for (let i = 0; i < 4; i += 1) {
    const radius = radiusJitter[i];
    vertices.push([
      Number((radius * Math.cos(angle * RAD)).toFixed(12)),
      Number((radius * Math.sin(angle * RAD)).toFixed(12)),
      0.0,
    ]);
    angle += sectorsDeg[i];
  }
  const edges = [];
  const edgeAssignments = [];
  for (let i = 0; i < 4; i += 1) {
    edges.push([0, i + 1]);
    edgeAssignments.push(assignments[i]);
  }
  for (let i = 0; i < 4; i += 1) {
    edges.push([i + 1, ((i + 1) % 4) + 1]);
    edgeAssignments.push("B");
  }
  const faces = [
    [0, 1, 2],
    [0, 2, 3],
    [0, 3, 4],
    [0, 4, 1],
  ];
  return {
    name,
    knownValid,
    expectedValid: knownValid,
    seed,
    design: {
      file_spec: 1.2,
      file_creator: "webdemo/harness/golden_corpus.mjs",
      file_title: name,
      vertices_coords: vertices,
      edges_vertices: edges,
      edges_assignment: edgeAssignments,
      edges_foldAngle: edgeAssignments.map((assignment) => (assignment === "M" ? -180 : assignment === "V" ? 180 : 0)),
      faces_vertices: faces,
      metadata: {
        name,
        flatFoldable: true,
        knownValid,
        harness: "B-harness E2 fuzzer",
      },
      x_harness_known_valid: knownValid,
      x_harness_seed: seed,
      x_harness_sectors_deg: sectorsDeg,
    },
  };
}

export function buildFoldFuzzerCases(options = {}) {
  const seed = options.seed || "B-harness-E2-v1";
  const validCount = Number(options.validCount ?? 10);
  const rng = makeRng(seed);
  const cases = [];
  for (let i = 0; i < validCount; i += 1) {
    const a = 35.0 + rng() * 110.0;
    const b = 35.0 + rng() * 110.0;
    const sectors = [a, b, 180.0 - a, 180.0 - b];
    const odd = rng() > 0.5;
    const minority = Math.floor(rng() * 4);
    const assignments = Array.from({ length: 4 }, (_, index) => (index === minority ? (odd ? "M" : "V") : (odd ? "V" : "M")));
    const radiusJitter = Array.from({ length: 4 }, () => 0.8 + rng() * 0.6);
    cases.push(singleVertexFold({
      name: `known_valid_single_vertex_${String(i).padStart(2, "0")}`,
      sectorsDeg: sectors,
      assignments,
      knownValid: true,
      seed,
      radiusJitter,
    }));
  }

  cases.push(singleVertexFold({
    name: "injected_maekawa_violation",
    sectorsDeg: [60, 120, 120, 60],
    assignments: ["M", "M", "V", "V"],
    knownValid: false,
    seed,
  }));
  cases.push(singleVertexFold({
    name: "injected_kawasaki_violation",
    sectorsDeg: [60, 110, 130, 60],
    assignments: ["M", "V", "V", "V"],
    knownValid: false,
    seed,
  }));
  return cases;
}

async function validateFuzzerCases(validatorInfo, cases) {
  const rows = [];
  for (const harnessCase of cases) {
    let result;
    try {
      result = normalizeValidateResult(await validatorInfo.validate(harnessCase.design, {
        caseName: harnessCase.name,
        knownValid: harnessCase.knownValid,
        expectedValid: harnessCase.expectedValid,
      }));
    } catch (error) {
      result = {
        schema: "origami_validate_result_v1",
        ok: false,
        passed: false,
        diagnostics: {},
        issues: [{ gate: "exception", severity: "error", message: error.message }],
      };
    }
    const classification = harnessCase.knownValid
      ? (result.passed ? "accepted_known_valid" : "false_positive")
      : (result.passed ? "false_negative" : "expected_reject");
    rows.push({
      name: harnessCase.name,
      known_valid: harnessCase.knownValid,
      expected_valid: harnessCase.expectedValid,
      validator_passed: result.passed,
      classification,
      issue_count: result.issues.length,
      issues: result.issues,
    });
  }
  const counts = rows.reduce((acc, row) => {
    acc[row.classification] = (acc[row.classification] || 0) + 1;
    return acc;
  }, {});
  return {
    schema: "b_harness_fuzzer_result_v1",
    seed: cases[0]?.seed || null,
    total: rows.length,
    counts,
    pass: (counts.false_positive || 0) === 0
      && (counts.false_negative || 0) === 0
      && (counts.expected_reject || 0) >= 2
      && (counts.accepted_known_valid || 0) >= 1,
    rows,
  };
}

async function makePlaygroundWorker() {
  const workerUrl = pathToFileURL(join(WEBDEMO_DIR, "playground_worker.js")).href;
  const harness = `
    import { parentPort } from "node:worker_threads";
    const bridge = { onmessage: null, postMessage: (message) => parentPort.postMessage(message) };
    globalThis.self = bridge;
    parentPort.on("message", (data) => bridge.onmessage?.({ data }));
    await import(${JSON.stringify(workerUrl)});
  `;
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(harness)}`), {
    type: "module",
    execArgv: [],
  });
  const queued = [];
  let pending = null;
  worker.on("message", (data) => {
    if (data.type === "snap") return;
    if (pending) {
      const current = pending;
      pending = null;
      if (data.type === "error") current.reject(new Error(data.message));
      else current.resolve(data);
      return;
    }
    queued.push(data);
  });
  worker.on("error", (error) => {
    if (pending) {
      const current = pending;
      pending = null;
      current.reject(error);
    } else {
      throw error;
    }
  });
  return {
    send(message) {
      return new Promise((resolve, reject) => {
        if (queued.length > 0) {
          const data = queued.shift();
          if (data.type === "error") reject(new Error(data.message));
          else resolve(data);
          return;
        }
        pending = { resolve, reject };
        worker.postMessage(message);
      });
    },
    async terminate() {
      await worker.terminate();
    },
  };
}

const W2_MIURA_PARAMS = Object.freeze({
  rows: 6,
  cols: 6,
  a: 20,
  b: 30,
  angleDeg: 60,
  axialStiffness: 30,
  creaseStiffness: 0.8,
  facetStiffness: 0.8,
  discretization: "single",
  iterationsPerStep: 240,
});

const W2_EDGE_TOLERANCES = Object.freeze({
  max_valid_residual_deg: 6.0,
  repeat_realised_deg: 0.05,
  repeat_kabsch_rms_rel: 2.0e-5,
  contract_state_deg: 0.05,
  min_motion_deg: 0.25,
  min_motion_rms_rel: 1.0e-5,
  max_bar_strain: 5.0e-2,
});

function w2MiuraFold(restAngleDeg = MAX_FLAT_REST_DEG) {
  return makeMiuraSheet({
    rows: W2_MIURA_PARAMS.rows,
    cols: W2_MIURA_PARAMS.cols,
    a: W2_MIURA_PARAMS.a,
    b: W2_MIURA_PARAMS.b,
    angleDeg: W2_MIURA_PARAMS.angleDeg,
    restAngleDeg,
    discretization: W2_MIURA_PARAMS.discretization,
  });
}

function w2MiuraModel() {
  return modelFromFold(w2MiuraFold(MAX_FLAT_REST_DEG), {
    axialStiffness: W2_MIURA_PARAMS.axialStiffness,
    creaseStiffness: W2_MIURA_PARAMS.creaseStiffness,
    facetStiffness: W2_MIURA_PARAMS.facetStiffness,
  });
}

function w2EdgeRecord(fold, predicate) {
  const index = (fold.x_sheetgen_edge_families || []).findIndex(predicate);
  if (index < 0) throw new Error("W2 edge selector did not match the generated Miura sheet");
  const assignment = fold.edges_assignment[index];
  return {
    edgeId: fold.x_origami_design_edge_ids[index],
    family: fold.x_sheetgen_edge_families[index].family,
    familyRow: fold.x_sheetgen_edge_families[index].row,
    familyCol: fold.x_sheetgen_edge_families[index].col,
    assignment,
    canonical: fold.edges_vertices[index].slice(),
  };
}

function signedTargetForAssignment(assignment, absTargetDeg) {
  return assignment === "M" ? -Math.abs(absTargetDeg) : Math.abs(absTargetDeg);
}

function buildW2EdgeGoldenCases() {
  const fold = w2MiuraFold(MAX_FLAT_REST_DEG);
  const axial = w2EdgeRecord(fold, (row) => row.family === "axial" && row.row === 3 && row.col === 2);
  const zigzag = w2EdgeRecord(fold, (row) => row.family === "zigzag" && row.row === 2 && row.col === 3);
  const boundaryAdjacent = w2EdgeRecord(fold, (row) => row.family === "zigzag" && row.row === 0 && row.col === 1);
  return [
    {
      name: "axial_internal_drive_close",
      ...axial,
      targetDeg: signedTargetForAssignment(axial.assignment, 104),
      foldPercent: 0.55,
      iterations: 240,
    },
    {
      name: "zigzag_internal_drive_close",
      ...zigzag,
      targetDeg: signedTargetForAssignment(zigzag.assignment, 128),
      foldPercent: 0.55,
      iterations: 240,
    },
    {
      name: "boundary_adjacent_crease_drive_close",
      ...boundaryAdjacent,
      targetDeg: signedTargetForAssignment(boundaryAdjacent.assignment, 84),
      foldPercent: 0.45,
      iterations: 240,
    },
  ];
}

function branchKeyOf(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return null;
  return value.branchKey ?? value.branch_id ?? value.branchId ?? null;
}

function branchKeyFromStateHinges(hinges = [], flatThresholdDeg = 5) {
  return hinges
    .filter((row) => row?.kind !== "facet_bend")
    .map((row) => {
      const theta = Number(row?.thetaDeg);
      if (!Number.isFinite(theta)) return "?";
      if (Math.abs(theta) < flatThresholdDeg) return "0";
      return theta > 0 ? "+" : "-";
    })
    .join("");
}

function findAddressEdge(state, edgeId) {
  return (state?.address?.edges || []).find((edge) => edge.id === edgeId) || null;
}

function hasDriveContractShape(raw) {
  return raw && typeof raw === "object"
    && Object.hasOwn(raw, "ok")
    && Object.hasOwn(raw, "edgeAddress")
    && Number.isFinite(Number(raw.requestedDeg))
    && Number.isFinite(Number(raw.realisedDeg))
    && Number.isFinite(Number(raw.residualDeg))
    && branchKeyOf(raw.branchId) != null
    && Number.isFinite(Number(raw.energy))
    && typeof raw.converged === "boolean";
}

function normalizeDriveContract(raw, state, edgeId, targetDeg, model) {
  const edge = findAddressEdge(state, edgeId);
  const computedBranchFromPositions = state?.positions ? branchId(state.positions, model).branchKey : null;
  const computedBranchFromHinges = branchKeyFromStateHinges(state?.hinges || []);
  const computedRealisedDeg = Number(edge?.thetaDeg);
  const computedResidualAbsDeg = Number.isFinite(computedRealisedDeg)
    ? Math.abs(wrappedDegDiff(computedRealisedDeg, targetDeg))
    : NaN;
  const shape = hasDriveContractShape(raw);
  const rawBranch = branchKeyOf(raw?.branchId);
  const realisedDeg = Number(raw?.realisedDeg);
  const residualDeg = Number(raw?.residualDeg);
  const residualAbsDeg = Math.abs(residualDeg);
  return {
    shape,
    ok: raw?.ok === true,
    edge_address: raw?.edgeAddress ?? null,
    requested_deg: Number(raw?.requestedDeg),
    realised_deg: realisedDeg,
    residual_deg: residualDeg,
    residual_abs_deg: residualAbsDeg,
    branch_id: rawBranch,
    energy: Number(raw?.energy),
    converged: raw?.converged === true,
    computed: {
      edge_found: Boolean(edge),
      realised_deg: computedRealisedDeg,
      residual_abs_deg: computedResidualAbsDeg,
      branch_id_from_positions: computedBranchFromPositions,
      branch_id_from_hinges: computedBranchFromHinges,
      energy: Number(state?.energy),
      max_bar_strain: Number(state?.integrity?.max_bar_strain),
    },
    state_match: shape
      && Math.abs(wrappedDegDiff(realisedDeg, computedRealisedDeg)) <= W2_EDGE_TOLERANCES.contract_state_deg
      && Math.abs(residualAbsDeg - computedResidualAbsDeg) <= W2_EDGE_TOLERANCES.contract_state_deg
      && (rawBranch === computedBranchFromPositions || rawBranch === computedBranchFromHinges),
  };
}

function perturbOneVertex(positions) {
  const flat = flattenPositions(positions);
  const dims = bboxDimensions(flat);
  const delta = Math.max(...dims, 1) * 0.12;
  if (flat.length >= 3) flat[2] += delta;
  return flat;
}

function summarizeW2DriveRun(run) {
  return {
    name: run.name,
    edge_id: run.edgeId,
    family: run.family,
    family_row: run.familyRow,
    family_col: run.familyCol,
    target_deg: run.targetDeg,
    classification: run.classification,
    pass: run.pass,
    error: run.error || null,
    contract: run.contract ? {
      shape: run.contract.shape,
      ok: run.contract.ok,
      edge_address: run.contract.edge_address,
      requested_deg: run.contract.requested_deg,
      realised_deg: run.contract.realised_deg,
      residual_deg: run.contract.residual_deg,
      residual_abs_deg: run.contract.residual_abs_deg,
      branch_id: run.contract.branch_id,
      converged: run.contract.converged,
      state_match: run.contract.state_match,
      computed: run.contract.computed,
    } : null,
    motion: run.motion || null,
  };
}

async function runW2DriveCase(caseDef) {
  const session = new HeadlessSession();
  const model = w2MiuraModel();
  try {
    await session.loadSheet(caseDef.foldPercent ?? 0.55, {
      ...W2_MIURA_PARAMS,
      initialState: caseDef.initialState || "auto",
    });
    const beforeState = session.getState();
    const beforeEdge = findAddressEdge(beforeState, caseDef.edgeId);
    const raw = await session.editEdge(caseDef.edgeId, "drive", caseDef.targetDeg, caseDef.iterations ?? 240);
    let afterState = null;
    try {
      afterState = session.getState();
    } catch {
      afterState = raw?.positions ? raw : null;
    }
    const afterEdge = findAddressEdge(afterState, caseDef.edgeId);
    const contract = normalizeDriveContract(raw, afterState, caseDef.edgeId, caseDef.targetDeg, model);
    const footprint = afterState?.positions ? kabschRms(afterState.positions, beforeState.positions) : null;
    const selectedDeltaDeg = Number.isFinite(Number(afterEdge?.thetaDeg)) && Number.isFinite(Number(beforeEdge?.thetaDeg))
      ? Math.abs(wrappedDegDiff(Number(afterEdge.thetaDeg), Number(beforeEdge.thetaDeg)))
      : NaN;
    const moved = selectedDeltaDeg >= W2_EDGE_TOLERANCES.min_motion_deg
      || Number(footprint?.rms_rel ?? 0) >= W2_EDGE_TOLERANCES.min_motion_rms_rel;
    const pass = contract.shape
      && contract.ok
      && contract.converged
      && contract.state_match
      && contract.residual_abs_deg <= W2_EDGE_TOLERANCES.max_valid_residual_deg
      && contract.computed.max_bar_strain <= W2_EDGE_TOLERANCES.max_bar_strain
      && moved;
    return {
      ...caseDef,
      pass,
      classification: pass ? "valid_converged" : "valid_failed",
      contract,
      positions: afterState?.positions ? flattenPositions(afterState.positions) : null,
      motion: {
        kabsch_rms: footprint?.rms ?? null,
        kabsch_rms_rel: footprint?.rms_rel ?? null,
        selected_delta_deg: selectedDeltaDeg,
        moved,
      },
    };
  } catch (error) {
    return {
      ...caseDef,
      pass: false,
      classification: "error",
      error: error.message,
    };
  } finally {
    await session.close();
  }
}

function compareW2DriveGolden(actual, expected) {
  const errors = [];
  if (!actual?.positions) errors.push("actual positions missing");
  if (actual?.edgeId !== expected.edgeId) errors.push(`edge id mismatch ${actual?.edgeId} != ${expected.edgeId}`);
  if (Math.abs(Number(actual?.targetDeg) - Number(expected.targetDeg)) > EPS) errors.push("target mismatch");
  if (actual?.contract?.converged !== true) errors.push("drive did not converge");
  if (actual?.contract?.branch_id !== expected.branchId) errors.push("branchId mismatch");
  if (Math.abs(wrappedDegDiff(Number(actual?.contract?.realised_deg), Number(expected.realisedDeg))) > W2_EDGE_TOLERANCES.repeat_realised_deg) {
    errors.push("realisedDeg drift");
  }
  if (Number(actual?.contract?.residual_abs_deg) > W2_EDGE_TOLERANCES.max_valid_residual_deg) errors.push("residual too high");
  if (actual?.positions && expected.positions) {
    const footprint = kabschRms(actual.positions, expected.positions);
    if (footprint.rms_rel > W2_EDGE_TOLERANCES.repeat_kabsch_rms_rel) errors.push(`footprint drift ${footprint.rms_rel}`);
  }
  return { pass: errors.length === 0, errors };
}

async function goldenW2ArbitraryEdgeClose() {
  const rows = [];
  const teeth = [];
  for (const edgeCase of buildW2EdgeGoldenCases()) {
    const first = await runW2DriveCase(edgeCase);
    const repeat = await runW2DriveCase(edgeCase);
    const expected = first.positions ? {
      edgeId: first.edgeId,
      targetDeg: first.targetDeg,
      realisedDeg: first.contract?.realised_deg,
      branchId: first.contract?.branch_id,
      positions: first.positions,
    } : null;
    const selfComparison = expected ? compareW2DriveGolden(first, expected) : { pass: false, errors: ["missing expected"] };
    const repeatComparison = expected ? compareW2DriveGolden(repeat, expected) : { pass: false, errors: ["missing expected"] };
    const badTarget = expected ? compareW2DriveGolden(first, { ...expected, targetDeg: expected.targetDeg + 20 }) : { pass: false };
    const badBranch = expected ? compareW2DriveGolden(first, { ...expected, branchId: `${expected.branchId || ""}x` }) : { pass: false };
    const badFootprint = expected ? compareW2DriveGolden(first, { ...expected, positions: perturbOneVertex(expected.positions) }) : { pass: false };
    rows.push({
      case: summarizeW2DriveRun(first),
      repeat: summarizeW2DriveRun(repeat),
      self_comparison: selfComparison,
      repeat_comparison: repeatComparison,
    });
    teeth.push({
      name: edgeCase.name,
      bad_target_fails: !badTarget.pass,
      bad_branch_fails: !badBranch.pass,
      bad_footprint_fails: !badFootprint.pass,
    });
  }
  return {
    name: "w2_arbitrary_edge_close_drive_golden",
    pass: rows.length >= 3
      && rows.every((row) => row.case.pass && row.repeat.pass && row.self_comparison.pass && row.repeat_comparison.pass)
      && teeth.every((row) => row.bad_target_fails && row.bad_branch_fails && row.bad_footprint_fails),
    metrics: {
      seam: "HeadlessSession.editEdge(edgeAddress, \"drive\", targetFoldAngleDeg, iterations)",
      cases: rows,
      teeth,
    },
    tolerances: W2_EDGE_TOLERANCES,
  };
}

function buildW2EdgeFuzzerCases() {
  const fold = w2MiuraFold(MAX_FLAT_REST_DEG);
  const rng = makeRng("W2-4-edge-selection-fuzzer-v1");
  const editable = (fold.x_sheetgen_edge_families || [])
    .map((family, index) => ({ family, index }))
    .filter(({ family, index }) => (family.family === "axial" || family.family === "zigzag")
      && (fold.edges_assignment[index] === "M" || fold.edges_assignment[index] === "V"));
  const valid = buildW2EdgeGoldenCases().map((row) => ({ ...row, expectation: "valid" }));
  for (let i = 0; i < 4; i += 1) {
    const picked = editable[Math.floor(rng() * editable.length)];
    const edgeId = fold.x_origami_design_edge_ids[picked.index];
    const assignment = fold.edges_assignment[picked.index];
    const absTarget = [72, 96, 118, 142][i % 4];
    valid.push({
      name: `fuzzer_valid_${String(i).padStart(2, "0")}`,
      edgeId,
      family: picked.family.family,
      familyRow: picked.family.row,
      familyCol: picked.family.col,
      assignment,
      targetDeg: signedTargetForAssignment(assignment, absTarget),
      foldPercent: 0.35 + 0.1 * (i % 3),
      iterations: 220,
      expectation: "valid",
    });
  }
  const boundaryIndex = (fold.x_sheetgen_edge_families || []).findIndex((row) => row.family === "boundary");
  const boundaryEdgeId = boundaryIndex >= 0 ? fold.x_origami_design_edge_ids[boundaryIndex] : "e_boundary_missing";
  const invalid = ["e_missing_w2_4", "v_r0_c0", "e_999", boundaryEdgeId].map((edgeId, index) => ({
    name: `fuzzer_invalid_${index}`,
    edgeId,
    targetDeg: 90,
    foldPercent: 0.5,
    iterations: 60,
    expectation: "invalid",
  }));
  const stallSource = valid[0];
  const stall = [1, 2].map((iterations, index) => ({
    ...stallSource,
    name: `fuzzer_stall_${index}`,
    targetDeg: signedTargetForAssignment(stallSource.assignment, 132),
    iterations,
    expectation: "stall",
  }));
  return [...valid, ...invalid, ...stall];
}

async function runW2EdgeFuzzer() {
  const rows = [];
  for (const fuzzerCase of buildW2EdgeFuzzerCases()) {
    const run = await runW2DriveCase(fuzzerCase);
    let classification = run.classification;
    let pass = false;
    if (fuzzerCase.expectation === "invalid") {
      const loud = Boolean(run.error)
        && /unknown edge address|selected edge was not found|unknown edge id|only crease simulation edges are editable/i.test(run.error);
      classification = loud ? "loud_error" : "invalid_not_loud";
      pass = loud;
    } else if (fuzzerCase.expectation === "stall") {
      const stalled = !run.error && run.contract?.shape && run.contract.converged === false;
      classification = stalled ? "stall" : (run.error ? "stall_error" : "stall_silent_wrong");
      pass = stalled;
    } else {
      pass = run.pass;
      classification = run.pass
        ? "valid_converged"
        : (run.error
          ? "valid_error"
          : (run.contract?.shape && run.contract.converged === false ? "valid_not_converged" : "valid_silent_wrong"));
    }
    rows.push({
      ...summarizeW2DriveRun(run),
      expectation: fuzzerCase.expectation,
      classification,
      pass,
    });
  }
  const counts = rows.reduce((acc, row) => {
    acc[row.classification] = (acc[row.classification] || 0) + 1;
    return acc;
  }, {});
  return {
    schema: "w2_4_edge_selection_fuzzer_v1",
    seed: "W2-4-edge-selection-fuzzer-v1",
    total: rows.length,
    counts,
    pass: rows.every((row) => row.pass)
      && (counts.valid_converged || 0) >= 3
      && (counts.loud_error || 0) >= 3
      && (counts.stall || 0) >= 1,
    rows,
  };
}

async function goldenMiuraFk() {
  const foldPercent = 0.5;
  const commonParams = {
    rows: 3,
    cols: 3,
    angleDeg: 60,
    axialStiffness: 30,
    creaseStiffness: 0.9,
    facetStiffness: 0.9,
    discretization: "single",
    iterationsPerStep: 24,
  };
  const worker = await makePlaygroundWorker();
  try {
    const state = await worker.send({
      type: "rebuild",
      params: {
        ...commonParams,
        foldPercent,
        foldDepth: foldPercentToFoldDepth(foldPercent),
        restAngleDeg: foldPercentToRestAngleDeg(foldPercent),
      },
      preservePositions: false,
    });
    const metrics = {
      fold_percent: foldPercent,
      max_crease_residual_deg: state.maxCreaseResidual,
      max_bar_strain: state.integrity.max_bar_strain,
      energy: state.energy,
      axial_energy: state.components.axial,
      crease_energy: state.components.crease,
      facet_bend_energy: state.components.facet_bend,
      model_source: state.modelSource,
      model_name: state.playgroundModel?.name || null,
    };
    const tolerances = {
      max_crease_residual_deg: 7.0,
      max_bar_strain: 2.5e-2,
      max_energy: 5.0e-2,
    };
    return {
      name: "miura_3x3_fk_half_fold",
      pass: metrics.model_source === "sheet"
        && metrics.max_crease_residual_deg <= tolerances.max_crease_residual_deg
        && metrics.max_bar_strain <= tolerances.max_bar_strain
        && metrics.energy <= tolerances.max_energy,
      metrics,
      tolerances,
    };
  } finally {
    await worker.terminate();
  }
}

async function goldenH1FkStaticOracle() {
  const oracle = await readJson(join(HARNESS_DIR, "golden_fk_miura6x6.json"));
  const model = buildH1OracleModel(oracle);
  const validation = validateH1Oracle(oracle, model);
  const reference = compareH1OraclePositions(oracle, model, oracle.samples.kabsch_reference_positions);
  const driver = compareH1OraclePositions(oracle, model, oracle.samples.driver_folded_positions);
  const wrongBranch = compareH1OraclePositions(
    oracle,
    model,
    mirrorZPositions(oracle.samples.driver_folded_positions),
  );
  const partialFold = compareH1OraclePositions(
    oracle,
    model,
    scaleZPositions(oracle.samples.driver_folded_positions, 0.5),
  );
  const rigidMove = compareH1OraclePositions(
    oracle,
    model,
    rigidTransformPositions(oracle.samples.driver_folded_positions),
  );
  const badAnalyticOracle = cloneJson(oracle);
  badAnalyticOracle.analytic_anchor.zigzag_deg = Number(oracle.analytic_anchor.zigzag_deg) - 8.0;
  const badAnalytic = validateH1Oracle(badAnalyticOracle, model);
  const teethFixture = h1TeethFixtureSummary(oracle);
  const freshDriver = await freshH1HeadlessDriverComparison(oracle, model);

  return {
    name: "miura_6x6_h1_fk_static_oracle",
    pass: validation.pass
      && reference.pass
      && driver.pass
      && freshDriver.pass
      && !wrongBranch.pass
      && !partialFold.pass
      && rigidMove.pass
      && !badAnalytic.pass
      && teethFixture.pass,
    metrics: {
      oracle_path: "webdemo/harness/golden_fk_miura6x6.json",
      source: oracle.source,
      policy: oracle.policy,
      validation: validation.metrics,
      reference,
      driver,
      fresh_post_retire_driver: freshDriver,
      teeth: {
        wrong_branch_driver_oracle_fail: wrongBranch,
        partial_fold_driver_oracle_fail: partialFold,
        rigid_transform_driver_oracle_pass: rigidMove,
        bad_analytic_anchor_cross_check_fail: {
          pass: !badAnalytic.pass,
          errors: badAnalytic.errors,
          metrics: badAnalytic.metrics,
        },
        a_dyn_fixture: teethFixture,
      },
    },
    tolerances: oracle.tolerances,
  };
}

async function goldenSeamCylinder() {
  const payload = await readJson(join(WEBDEMO_DIR, "data", "playground_seam_cylinder.json"));
  const model = modelFromCanonical(payload.model);
  const restIntegrity = integrity(model, model.positions0);
  const c = components(model, model.positions0);
  const metrics = {
    topology_max_preweld_gap: payload.topology.max_preweld_gap,
    max_bar_strain_at_rest: restIntegrity.max_bar_strain,
    rms_bar_strain_at_rest: restIntegrity.rms_bar_strain,
    energy_at_rest: c.axial + c.crease + c.facet_bend,
    weld_pair_count: restIntegrity.weld_pair_count,
  };
  const tolerances = {
    max_bar_strain_at_rest: 2.5e-16,
    energy_at_rest: 1.0e-26,
  };
  return {
    name: "seam_cylinder_rest_zero_strain",
    pass: metrics.weld_pair_count > 0
      && metrics.max_bar_strain_at_rest <= tolerances.max_bar_strain_at_rest
      && metrics.energy_at_rest <= tolerances.energy_at_rest,
    metrics,
    tolerances,
  };
}

async function goldenSingleVertexMaekawa() {
  const payload = await readJson(join(WEBDEMO_DIR, "data", "playground_miura_vertex.json"));
  const result = structuralValidate(payload);
  const degree4Rows = result.diagnostics.maekawa.vertices.filter((row) => row.degree === 4);
  const central = degree4Rows.find((row) => row.maekawa_delta === 2);
  const metrics = {
    degree4_vertex_count: degree4Rows.length,
    central_vertex: central?.vertex ?? null,
    central_M: central?.M ?? null,
    central_V: central?.V ?? null,
    central_maekawa_delta: central?.maekawa_delta ?? null,
    validation_issues: result.issues,
  };
  return {
    name: "single_vertex_maekawa",
    pass: degree4Rows.length >= 1
      && central
      && result.issues.filter((issue) => issue.gate === "maekawa").length === 0,
    metrics,
    tolerances: { maekawa_delta: 2 },
  };
}

async function goldenSolverParityFixtures() {
  const payload = await readJson(join(WEBDEMO_DIR, "data", "solver_parity_fixtures.json"));
  const rows = [];
  for (const fixture of payload.fixtures || []) {
    const model = modelFromCanonical(fixture.model);
    const positions = flattenPositions(fixture.expected.positions);
    const restIntegrity = integrity(model, positions);
    rows.push({
      name: fixture.name,
      energy: totalEnergy(model, positions),
      max_bar_strain: restIntegrity.max_bar_strain,
      max_crease_residual_deg: maxCreaseResidualDeg(model, positions),
    });
  }
  const tolerances = {
    max_energy: 1.0e-10,
    max_bar_strain: 1.0e-7,
  };
  return {
    name: "solver_parity_fixture_equilibria",
    pass: rows.length >= 3
      && rows.every((row) => row.energy <= tolerances.max_energy)
      && rows.every((row) => row.max_bar_strain <= tolerances.max_bar_strain),
    metrics: { rows },
    tolerances,
  };
}

function singleHingeBranchModel() {
  const positions0 = new Float64Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  return {
    positions0,
    hinges: [{
      edge: [0, 1],
      faceA: [0, 1, 2],
      faceB: [0, 1, 3],
      kind: "crease",
      assignment: "M",
      source: "synthetic-single-hinge",
    }],
  };
}

function singleHingePositions(thetaDeg) {
  const theta = thetaDeg * RAD;
  return new Float64Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
    0, Math.cos(theta), Math.sin(theta),
  ]);
}

function summarizeBranchSignature(signature) {
  return {
    branch_id: signature.branchKey,
    signs: signature.signs,
    excludedMask: signature.excludedMask,
    eps: signature.eps,
    theta_deg: signature.rows.map((row) => row.theta_deg),
  };
}

async function goldenBranchIdPositiveControl() {
  const payload = await readJson(join(WEBDEMO_DIR, "data", "playground_m1_bistable.json"));
  const model = modelFromCanonical(payload.model);
  const sigA = branchId(model.positions0, model);
  const mirrored = mirrorZPositions(model.positions0);
  const sigB = branchId(mirrored, model);
  const branchA = {
    label: "Waitukaitis-positive-control-A",
    branch_id: sigA.branchKey,
    branchKey: sigA.branchKey,
    signs: sigA.signs,
    excludedMask: sigA.excludedMask,
    source: "playground_m1_bistable.positions0",
  };
  const branchB = {
    label: "Waitukaitis-positive-control-B",
    branch_id: sigB.branchKey,
    branchKey: sigB.branchKey,
    signs: sigB.signs,
    excludedMask: sigB.excludedMask,
    source: "z-mirrored positions0 fixture",
  };
  assertDistinctBranchIds([branchA, branchB]);
  const selfComparison = assertBranchSignaturesEqual(sigA, branchId(model.positions0, model));
  const branchComparison = compareBranchSignatures(sigA, sigB);
  assert.equal(branchComparison.pass, false, "branchId collapsed two known Waitukaitis branches");
  const epsSweep = [0.5, 1, 2, 3, 5, 8, 12, 20, 30, 45].map((eps) => {
    const left = branchId(model.positions0, model, { eps });
    const right = branchId(mirrored, model, { eps });
    const comparison = compareBranchSignatures(left, right);
    return {
      eps,
      distinct: !comparison.pass,
      compared: comparison.compared.length,
      mismatch_count: comparison.mismatches.length,
      left_branch_id: left.branchKey,
      right_branch_id: right.branchKey,
    };
  });
  const maxDistinctEps = Math.max(...epsSweep.filter((row) => row.distinct).map((row) => row.eps));
  const defaultEps = sigA.eps;
  const singleHinge = singleHingeBranchModel();
  const nearFlatLeft = branchId(singleHingePositions(4), singleHinge);
  const nearFlatRight = branchId(singleHingePositions(6), singleHinge);
  const nearFlatComparison = compareBranchSignatures(nearFlatLeft, nearFlatRight);
  const nearCuspLeft = branchId(singleHingePositions(178), singleHinge);
  const nearCuspRight = branchId(singleHingePositions(-178), singleHinge);
  const nearCuspComparison = compareBranchSignatures(nearCuspLeft, nearCuspRight);
  const activeOppositeLeft = branchId(singleHingePositions(10), singleHinge);
  const activeOppositeRight = branchId(singleHingePositions(-10), singleHinge);
  const activeOppositeComparison = compareBranchSignatures(activeOppositeLeft, activeOppositeRight);
  assert.equal(nearFlatComparison.pass, true, "near-flat jitter should be masked by the shared branchId excludedMask");
  assert.equal(nearCuspComparison.pass, true, "near-cusp jitter should be masked by the shared branchId excludedMask");
  assert.equal(activeOppositeComparison.pass, false, "active opposite folds should not collapse to one branch signature");
  const rows = [branchA, branchB];
  return {
    name: "branch_id_dihedral_sign_positive_control",
    pass: rows.length === 2
      && new Set(rows.map((row) => row.branch_id)).size === 2
      && selfComparison.pass
      && !branchComparison.pass
      && defaultEps <= maxDistinctEps
      && nearFlatComparison.pass
      && nearCuspComparison.pass
      && !activeOppositeComparison.pass,
    metrics: {
      rows,
      eps: defaultEps,
      max_distinct_eps: maxDistinctEps,
      eps_sweep: epsSweep,
      same_branch_comparison: selfComparison,
      opposite_branch_comparison: branchComparison,
      falsification_teeth: {
        false_positive_near_flat_jitter: {
          left: summarizeBranchSignature(nearFlatLeft),
          right: summarizeBranchSignature(nearFlatRight),
          comparison: nearFlatComparison,
        },
        false_positive_near_cusp_jitter: {
          left: summarizeBranchSignature(nearCuspLeft),
          right: summarizeBranchSignature(nearCuspRight),
          comparison: nearCuspComparison,
        },
        false_negative_active_opposite_folds: {
          left: summarizeBranchSignature(activeOppositeLeft),
          right: summarizeBranchSignature(activeOppositeRight),
          comparison: activeOppositeComparison,
        },
      },
      consumer_contract: [
        "basin-replay",
        "branch-selection-positive-control",
        "D1-replay",
        "physics-gate-2",
      ],
    },
    tolerances: {
      distinct_branch_ids: true,
      default_eps_within_positive_control_distinct_range: true,
      near_flat_jitter_masked: true,
      near_cusp_jitter_masked: true,
      active_opposite_folds_distinct: true,
    },
  };
}

function outputDirForNow(now) {
  const stamp = now.toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  return join(ROOT, "runs", `tmp_w2-4_harness_${stamp}`);
}

export async function runGoldenHarness(options = {}) {
  const startedAt = options.startedAt ? new Date(options.startedAt) : new Date();
  const outputDir = options.outputDir || outputDirForNow(startedAt);
  await mkdir(outputDir, { recursive: true });
  const validatorInfo = await loadValidator({ allowFallback: true });
  const fuzzerCases = buildFoldFuzzerCases({ seed: options.seed || "B-harness-E2-v1" });
  const golden = [
    await goldenH1FkStaticOracle(),
    await goldenW2ArbitraryEdgeClose(),
    await goldenMiuraFk(),
    await goldenSeamCylinder(),
    await goldenSingleVertexMaekawa(),
    await goldenSolverParityFixtures(),
    await goldenBranchIdPositiveControl(),
  ];
  const fuzzer = await validateFuzzerCases(validatorInfo, fuzzerCases);
  const edgeFuzzer = await runW2EdgeFuzzer();
  const summary = {
    schema: "b_harness_summary_v1",
    started_at: startedAt.toISOString(),
    output_dir: outputDir,
    validator: {
      source: validatorInfo.source,
      seam3_input: "validate(design, { caseName, knownValid, expectedValid })",
      normalized_result_schema: "origami_validate_result_v1",
    },
    seed_contract: {
      seam: "SEAM2",
      seed: fuzzer.seed,
      deterministic: true,
      replay_assertion: "tolerance-based gates; no step-count assertions",
      branch_id_export: "webdemo/harness/branch_id.mjs",
      branch_id_signature: "branchId(positions, model, options?)",
      seed_record_generator_field: "generator",
      h1_fk_oracle: "webdemo/harness/golden_fk_miura6x6.json",
      h1_fk_schema: "realised-tight driver oracle plus analytic live cross-check",
      h1_fresh_driver_gate: "HeadlessSession live positions -> compareH1OraclePositions",
      w2_drive_api: "HeadlessSession.editEdge(edgeAddress, \"drive\", targetFoldAngleDeg, iterations)",
      w2_edge_fuzzer_seed: edgeFuzzer.seed,
    },
    golden,
    fuzzer,
    edge_fuzzer: edgeFuzzer,
  };
  summary.pass = golden.every((row) => row.pass) && fuzzer.pass && edgeFuzzer.pass;
  await writeFile(join(outputDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(join(outputDir, "fuzzer_cases.json"), `${JSON.stringify(fuzzerCases, null, 2)}\n`);
  await writeFile(join(outputDir, "edge_fuzzer.json"), `${JSON.stringify(edgeFuzzer, null, 2)}\n`);
  return summary;
}

export function assertGoldenHarnessSummary(summary) {
  assert.equal(summary.schema, "b_harness_summary_v1");
  for (const row of summary.golden) {
    assert.equal(row.pass, true, `${row.name} failed: ${JSON.stringify(row.metrics)}`);
  }
  assert.equal(summary.fuzzer.pass, true, `fuzzer failed: ${JSON.stringify(summary.fuzzer.counts)}`);
  assert.equal(summary.edge_fuzzer.pass, true, `edge fuzzer failed: ${JSON.stringify(summary.edge_fuzzer.counts)}`);
  assert.equal(summary.pass, true);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const summary = await runGoldenHarness();
  assertGoldenHarnessSummary(summary);
  console.log(JSON.stringify(summary, null, 2));
}
