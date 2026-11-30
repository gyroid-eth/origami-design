import assert from "node:assert/strict";

import { modelFromCanonical, signedDihedral } from "../solver.js";

const DEG = 180.0 / Math.PI;
export const DEFAULT_BRANCH_EPS_DEG = 5.0;

function normalizeModel(modelInput) {
  return modelInput?.positions0 instanceof Float64Array ? modelInput : modelFromCanonical(modelInput);
}

function flattenPositions(positions) {
  if (positions instanceof Float64Array) return new Float64Array(positions);
  if (!Array.isArray(positions)) return new Float64Array([]);
  if (positions.length > 0 && Array.isArray(positions[0])) {
    const out = new Float64Array(positions.length * 3);
    positions.forEach((point, index) => {
      out[3 * index] = Number(point[0] ?? 0);
      out[3 * index + 1] = Number(point[1] ?? 0);
      out[3 * index + 2] = Number(point[2] ?? 0);
    });
    return out;
  }
  return new Float64Array(positions.map(Number));
}

function canonicalHingeKey(hinge) {
  const [a, b] = hinge.edge.map(Number);
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function signNumber(thetaRad, epsRad) {
  const absTheta = Math.abs(thetaRad);
  if (absTheta <= epsRad) return 0;
  if (Math.abs(Math.PI - absTheta) <= epsRad) return 0;
  return thetaRad > 0 ? 1 : -1;
}

function signSymbol(sign) {
  if (sign === 0) return "0";
  return sign > 0 ? "+" : "-";
}

export function branchSignRows(positions, modelInput, options = {}) {
  const model = normalizeModel(modelInput);
  const coords = flattenPositions(positions);
  const eps = Number(options.eps ?? options.epsDeg ?? options.flatDeadbandDeg ?? options.flatThresholdDeg ?? DEFAULT_BRANCH_EPS_DEG);
  const epsRad = eps * Math.PI / 180.0;
  const includeFacetBend = Boolean(options.includeFacetBend);
  const rows = [];
  model.hinges.forEach((hinge, hingeIndex) => {
    if (!includeFacetBend && hinge.kind === "facet_bend") return;
    const theta = signedDihedral(coords, hinge.faceA, hinge.faceB, hinge.edge);
    const sign = signNumber(theta, epsRad);
    const symbol = signSymbol(sign);
    if (options.flatMode === "omit" && sign === 0) return;
    rows.push({
      branch_index: rows.length,
      hinge_index: hingeIndex,
      hinge_key: canonicalHingeKey(hinge),
      edge: hinge.edge.slice(),
      kind: hinge.kind,
      assignment: hinge.assignment || "",
      source: hinge.source || "",
      theta,
      theta_deg: theta * DEG,
      sign,
      symbol,
      excluded: sign === 0,
      excluded_reason: sign === 0
        ? (Math.abs(theta) <= epsRad ? "near-flat" : "near-cusp")
        : null,
      active: sign !== 0,
    });
  });
  return rows;
}

export function branchId(positions, modelInput, options = {}) {
  const rows = branchSignRows(positions, modelInput, options);
  const eps = Number(options.eps ?? options.epsDeg ?? options.flatDeadbandDeg ?? options.flatThresholdDeg ?? DEFAULT_BRANCH_EPS_DEG);
  const branchKey = rows.map((row) => row.symbol).join("");
  const hingeKeys = rows.map((row) => row.hinge_key);
  const signs = rows.map((row) => row.sign);
  const excludedMask = rows.map((row) => row.excluded);
  const activeMask = rows.map((row) => row.active);
  return {
    schema: "origami_branch_signature_v1",
    contract: "Compare only signatures from the same model topology and faceA/faceB/edge orientation convention.",
    eps,
    eps_units: "degrees",
    branchKey,
    branch_id: branchKey,
    hingeKeys,
    hinge_keys: hingeKeys,
    signs,
    symbols: rows.map((row) => row.symbol),
    excludedMask,
    excluded_mask: excludedMask,
    activeMask,
    active_mask: activeMask,
    rows,
  };
}

export const branchSignature = branchId;

export function compareBranchSignatures(left, right, options = {}) {
  assert.deepEqual(left.hingeKeys, right.hingeKeys, "branch signatures use different hinge sets");
  const maskMode = options.maskMode || "union";
  const compared = [];
  const mismatches = [];
  const excludedMask = [];
  for (let index = 0; index < left.signs.length; index += 1) {
    const excluded = maskMode === "intersection"
      ? (left.excludedMask[index] && right.excludedMask[index])
      : (left.excludedMask[index] || right.excludedMask[index]);
    excludedMask.push(excluded);
    if (excluded) continue;
    compared.push(index);
    if (left.signs[index] !== right.signs[index]) {
      mismatches.push({
        index,
        hinge_key: left.hingeKeys[index],
        left: left.signs[index],
        right: right.signs[index],
      });
    }
  }
  return {
    schema: "origami_branch_signature_comparison_v1",
    pass: mismatches.length === 0,
    mask_mode: maskMode,
    compared,
    excludedMask,
    excluded_mask: excludedMask,
    mismatches,
    left_branch_id: left.branchKey,
    right_branch_id: right.branchKey,
  };
}

export function assertBranchId(positions, modelInput, expected, options = {}) {
  const actual = branchId(positions, modelInput, options);
  const expectedKey = typeof expected === "string" ? expected : expected.branchKey;
  assert.equal(actual.branchKey, expectedKey, options.message || `branch-id mismatch: ${actual.branchKey} != ${expectedKey}`);
  return actual;
}

export function assertBranchSignaturesEqual(left, right, options = {}) {
  const comparison = compareBranchSignatures(left, right, options);
  assert.equal(comparison.pass, true, options.message || `branch signatures differ: ${JSON.stringify(comparison.mismatches)}`);
  return comparison;
}

export function assertDistinctBranchIds(cases) {
  const ids = cases.map((row) => row.branchKey ?? row.branch_id);
  assert.equal(new Set(ids).size, ids.length, `branch IDs are not distinct: ${ids.join(", ")}`);
  return ids;
}

export function mirrorZPositions(positions) {
  const out = flattenPositions(positions);
  for (let i = 2; i < out.length; i += 3) out[i] *= -1;
  return out;
}
