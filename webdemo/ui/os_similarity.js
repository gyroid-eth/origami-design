// (BraveGuericke) --- OS -> model-mm similarity (Umeyama / Procrustes WITH scale) ---
// OS solves in a normalized unit frame; the playground lives in model mm. At the flat
// (creasePercent 0) state both are the SAME developable sheet, so a single similarity
// (uniform scale + rotation + translation, NO shear) maps OS-flat exactly onto
// model.positions0. We reuse that transform for every folded frame because OS keeps a
// fixed normalization across the fold path. Implemented inline (no deps): SVD of the
// 3x3 cross-covariance via Jacobi eigendecomposition of MᵀM.
function osSimMatMul(A, B) {
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) {
    let s = 0; for (let k = 0; k < 3; k += 1) s += A[i][k] * B[k][j]; C[i][j] = s;
  }
  return C;
}
function osSimTranspose(M) {
  return [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
}
function osSimDet3(M) {
  return M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1])
    - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0])
    + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
}
function osSimJacobiSym3(A) {
  let a = [[A[0][0], A[0][1], A[0][2]], [A[1][0], A[1][1], A[1][2]], [A[2][0], A[2][1], A[2][2]]];
  let V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let iter = 0; iter < 100; iter += 1) {
    let p = 0, q = 1, max = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > max) { max = Math.abs(a[0][2]); p = 0; q = 2; }
    if (Math.abs(a[1][2]) > max) { max = Math.abs(a[1][2]); p = 1; q = 2; }
    if (max < 1e-15) break;
    const app = a[p][p], aqq = a[q][q], apq = a[p][q];
    const phi = 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(phi), s = Math.sin(phi);
    const A2 = [[a[0][0], a[0][1], a[0][2]], [a[1][0], a[1][1], a[1][2]], [a[2][0], a[2][1], a[2][2]]];
    for (let k = 0; k < 3; k += 1) { A2[p][k] = c * a[p][k] - s * a[q][k]; A2[q][k] = s * a[p][k] + c * a[q][k]; }
    const A3 = [[A2[0][0], A2[0][1], A2[0][2]], [A2[1][0], A2[1][1], A2[1][2]], [A2[2][0], A2[2][1], A2[2][2]]];
    for (let k = 0; k < 3; k += 1) { A3[k][p] = c * A2[k][p] - s * A2[k][q]; A3[k][q] = s * A2[k][p] + c * A2[k][q]; }
    a = A3;
    const V2 = [[V[0][0], V[0][1], V[0][2]], [V[1][0], V[1][1], V[1][2]], [V[2][0], V[2][1], V[2][2]]];
    for (let k = 0; k < 3; k += 1) { V2[k][p] = c * V[k][p] - s * V[k][q]; V2[k][q] = s * V[k][p] + c * V[k][q]; }
    V = V2;
  }
  const vals = [a[0][0], a[1][1], a[2][2]];
  const idx = [0, 1, 2].sort((i, j) => vals[j] - vals[i]);
  return { vals: idx.map((i) => vals[i]), vecs: idx.map((i) => [V[0][i], V[1][i], V[2][i]]) };
}
function osSimSvd3(M) {
  const MtM = osSimMatMul(osSimTranspose(M), M);
  const { vals, vecs } = osSimJacobiSym3(MtM);
  const sigma = vals.map((v) => Math.sqrt(Math.max(v, 0)));
  const V = [[vecs[0][0], vecs[1][0], vecs[2][0]], [vecs[0][1], vecs[1][1], vecs[2][1]], [vecs[0][2], vecs[1][2], vecs[2][2]]];
  const Ucols = [];
  for (let i = 0; i < 3; i += 1) {
    const vi = [V[0][i], V[1][i], V[2][i]];
    let u = [
      M[0][0] * vi[0] + M[0][1] * vi[1] + M[0][2] * vi[2],
      M[1][0] * vi[0] + M[1][1] * vi[1] + M[1][2] * vi[2],
      M[2][0] * vi[0] + M[2][1] * vi[1] + M[2][2] * vi[2],
    ];
    if (sigma[i] > 1e-12) u = u.map((x) => x / sigma[i]);
    Ucols.push(u);
  }
  // Degenerate singular value (planar flat data): rebuild last U column orthonormally.
  if (sigma[2] <= 1e-9) {
    Ucols[2] = [
      Ucols[0][1] * Ucols[1][2] - Ucols[0][2] * Ucols[1][1],
      Ucols[0][2] * Ucols[1][0] - Ucols[0][0] * Ucols[1][2],
      Ucols[0][0] * Ucols[1][1] - Ucols[0][1] * Ucols[1][0],
    ];
  }
  const U = [[Ucols[0][0], Ucols[1][0], Ucols[2][0]], [Ucols[0][1], Ucols[1][1], Ucols[2][1]], [Ucols[0][2], Ucols[1][2], Ucols[2][2]]];
  return { U, D: sigma, V };
}
export function osComputeSimilarity(src, tgt, n) {
  const mq = [0, 0, 0], mp = [0, 0, 0];
  for (let i = 0; i < n; i += 1) for (let k = 0; k < 3; k += 1) { mq[k] += src[3 * i + k]; mp[k] += tgt[3 * i + k]; }
  for (let k = 0; k < 3; k += 1) { mq[k] /= n; mp[k] /= n; }
  const Sig = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let varq = 0;
  for (let i = 0; i < n; i += 1) {
    const q = [src[3 * i] - mq[0], src[3 * i + 1] - mq[1], src[3 * i + 2] - mq[2]];
    const p = [tgt[3 * i] - mp[0], tgt[3 * i + 1] - mp[1], tgt[3 * i + 2] - mp[2]];
    for (let aa = 0; aa < 3; aa += 1) for (let bb = 0; bb < 3; bb += 1) Sig[aa][bb] += p[aa] * q[bb];
    varq += q[0] * q[0] + q[1] * q[1] + q[2] * q[2];
  }
  for (let aa = 0; aa < 3; aa += 1) for (let bb = 0; bb < 3; bb += 1) Sig[aa][bb] /= n;
  varq /= n;
  const { U, D, V } = osSimSvd3(Sig);
  const S = [1, 1, 1];
  if (osSimDet3(U) * osSimDet3(V) < 0) S[2] = -1;
  const R = osSimMatMul(U, osSimMatMul([[S[0], 0, 0], [0, S[1], 0], [0, 0, S[2]]], osSimTranspose(V)));
  const trDS = D[0] * S[0] + D[1] * S[1] + D[2] * S[2];
  const s = varq > 1e-20 ? trDS / varq : 1;
  const Rmq = [
    R[0][0] * mq[0] + R[0][1] * mq[1] + R[0][2] * mq[2],
    R[1][0] * mq[0] + R[1][1] * mq[1] + R[1][2] * mq[2],
    R[2][0] * mq[0] + R[2][1] * mq[1] + R[2][2] * mq[2],
  ];
  const t = [mp[0] - s * Rmq[0], mp[1] - s * Rmq[1], mp[2] - s * Rmq[2]];
  // Residual RMS of fitting src -> tgt (per-node distance).
  let sse = 0;
  for (let i = 0; i < n; i += 1) {
    const x = src[3 * i], y = src[3 * i + 1], z = src[3 * i + 2];
    const fx = s * (R[0][0] * x + R[0][1] * y + R[0][2] * z) + t[0];
    const fy = s * (R[1][0] * x + R[1][1] * y + R[1][2] * z) + t[1];
    const fz = s * (R[2][0] * x + R[2][1] * y + R[2][2] * z) + t[2];
    const dx = fx - tgt[3 * i], dy = fy - tgt[3 * i + 1], dz = fz - tgt[3 * i + 2];
    sse += dx * dx + dy * dy + dz * dz;
  }
  return { s, R, t, residRMS: Math.sqrt(sse / n) };
}
export function osApplySimilarity(transform, src, n) {
  const { s, R, t } = transform;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i += 1) {
    const x = src[3 * i], y = src[3 * i + 1], z = src[3 * i + 2];
    out[3 * i] = s * (R[0][0] * x + R[0][1] * y + R[0][2] * z) + t[0];
    out[3 * i + 1] = s * (R[1][0] * x + R[1][1] * y + R[1][2] * z) + t[1];
    out[3 * i + 2] = s * (R[2][0] * x + R[2][1] * y + R[2][2] * z) + t[2];
  }
  return out;
}
