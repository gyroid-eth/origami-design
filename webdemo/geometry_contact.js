// Self-intersection (contact) diagnostic for bar-hinge triangle meshes.
//
// JS port of scripts/geometry_contact.py's tri_tri_intersect/count_self_intersections
// (Moller 1997 "A Fast Triangle-Triangle Intersection Test"). Kept in lockstep with the
// Python module -- same semantics, same eps, same coplanar-skip behavior -- so P1
// (analyze_ab.py offline) and P3 (this file, live playground) agree on every fixture.
// Parity is asserted by tests/test_playground_selfintersect.mjs against
// tests/fixtures/kresling_chain_stations/.
//
// Coplanar handling: deliberately NOT implemented (see the Python module's docstring).
// Coplanar / parallel-plane triangle pairs are reported as non-intersecting to avoid a
// flood of false positives on flat/near-flat states where many facets share a plane.

export const DEFAULT_EPS = 1.0e-9;

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// Project the edge(s) crossing the zero-plane onto the D-axis. Exactly one vertex is
// isolated on one side of the plane (the other two share the opposite sign, or are
// exactly on the plane); returns the interval swept by the two crossing edges along the
// 1-D coordinate `vv*`. Returns null if all three signed distances are zero (the
// triangle lies exactly in the other triangle's plane).
function computeIntervals(vv0, vv1, vv2, d0, d1, d2, d0d1, d0d2) {
  let a;
  let b;
  let c;
  let x0;
  let x1;
  let da;
  if (d0d1 > 0.0) {
    // d0, d1 same sign -> v2 is isolated
    a = vv2; b = vv0 - vv2; c = vv1 - vv2;
    x0 = d2 - d0; x1 = d2 - d1;
    da = d2;
  } else if (d0d2 > 0.0) {
    // d0, d2 same sign -> v1 is isolated
    a = vv1; b = vv0 - vv1; c = vv2 - vv1;
    x0 = d1 - d0; x1 = d1 - d2;
    da = d1;
  } else if (d1 * d2 > 0.0 || d0 !== 0.0) {
    // d1, d2 same sign (or d0 alone is nonzero) -> v0 is isolated
    a = vv0; b = vv1 - vv0; c = vv2 - vv0;
    x0 = d0 - d1; x1 = d0 - d2;
    da = d0;
  } else if (d1 !== 0.0) {
    a = vv1; b = vv0 - vv1; c = vv2 - vv1;
    x0 = d1 - d0; x1 = d1 - d2;
    da = d1;
  } else if (d2 !== 0.0) {
    a = vv2; b = vv0 - vv2; c = vv1 - vv2;
    x0 = d2 - d0; x1 = d2 - d1;
    da = d2;
  } else {
    return null;
  }
  const isect0 = a + (b * da) / x0;
  const isect1 = a + (c * da) / x1;
  return [isect0, isect1];
}

// Return true iff triangles `v` and `u` (each an array of 3 [x,y,z] points) intersect.
// Coplanar / parallel-plane triangle pairs are treated as non-intersecting.
export function triTriIntersect(v, u, eps = DEFAULT_EPS) {
  const [v0, v1, v2] = v;
  const [u0, u1, u2] = u;

  // Plane of U; signed distances of V's vertices to it.
  const n2 = cross(sub(u1, u0), sub(u2, u0));
  const d2 = -dot(n2, u0);
  let du0 = dot(n2, v0) + d2;
  let du1 = dot(n2, v1) + d2;
  let du2 = dot(n2, v2) + d2;
  if (Math.abs(du0) < eps) du0 = 0.0;
  if (Math.abs(du1) < eps) du1 = 0.0;
  if (Math.abs(du2) < eps) du2 = 0.0;
  const du0du1 = du0 * du1;
  const du0du2 = du0 * du2;
  if (du0du1 > 0.0 && du0du2 > 0.0) {
    // All of V strictly on one side of U's plane.
    return false;
  }

  // Plane of V; signed distances of U's vertices to it.
  const n1 = cross(sub(v1, v0), sub(v2, v0));
  const d1 = -dot(n1, v0);
  let dv0 = dot(n1, u0) + d1;
  let dv1 = dot(n1, u1) + d1;
  let dv2 = dot(n1, u2) + d1;
  if (Math.abs(dv0) < eps) dv0 = 0.0;
  if (Math.abs(dv1) < eps) dv1 = 0.0;
  if (Math.abs(dv2) < eps) dv2 = 0.0;
  const dv0dv1 = dv0 * dv1;
  const dv0dv2 = dv0 * dv2;
  if (dv0dv1 > 0.0 && dv0dv2 > 0.0) {
    // All of U strictly on one side of V's plane.
    return false;
  }

  // Direction of the line where the two planes meet; project onto its dominant axis to
  // get a 1-D coordinate for interval comparison.
  const d = cross(n1, n2);
  const absD = [Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])];
  let maxComponent = 0;
  if (absD[1] > absD[maxComponent]) maxComponent = 1;
  if (absD[2] > absD[maxComponent]) maxComponent = 2;
  if (absD[maxComponent] < eps) {
    // Planes are parallel (coplanar or non-intersecting parallel planes).
    return false;
  }

  const vp0 = v0[maxComponent];
  const vp1 = v1[maxComponent];
  const vp2 = v2[maxComponent];
  const up0 = u0[maxComponent];
  const up1 = u1[maxComponent];
  const up2 = u2[maxComponent];

  // V's own crossing interval uses V's projected coords with V's distances to U's plane
  // (du*); U's crossing interval uses U's projected coords with U's distances to V's
  // plane (dv*).
  const isectV = computeIntervals(vp0, vp1, vp2, du0, du1, du2, du0du1, du0du2);
  if (isectV === null) return false;
  const isectU = computeIntervals(up0, up1, up2, dv0, dv1, dv2, dv0dv1, dv0dv2);
  if (isectU === null) return false;

  const vLo = Math.min(isectV[0], isectV[1]);
  const vHi = Math.max(isectV[0], isectV[1]);
  const uLo = Math.min(isectU[0], isectU[1]);
  const uHi = Math.max(isectU[0], isectU[1]);
  if (vHi < uLo - eps || uHi < vLo - eps) return false;
  return true;
}

// Return the list of [i, j] triangle-index pairs that intersect.
//
// `positions` is a flat Float64Array/Array of length 3*nodeCount ([x0,y0,z0,x1,y1,z1,...])
// -- matching the playground worker's positions layout -- or an array of [x,y,z] points;
// `triangles` is an array of [a,b,c] node-index triples.
//
// Only non-adjacent triangle pairs are checked when `excludeSharedVertices` is true (the
// default): pairs that share at least one vertex index are physically adjacent facets and
// are excluded, since they are expected to touch along their shared edge/vertex.
//
// O(F^2) all-pairs comparison, same as the Python version -- fine for the 12-200 facet
// models this project currently has. See scripts/geometry_contact.py's docstring for the
// broad-phase note if that ever needs to change.
export function countSelfIntersections(positions, triangles, options = {}) {
  const { excludeSharedVertices = true, eps = DEFAULT_EPS } = options;
  const point = (index) => {
    if (positions.length && Array.isArray(positions[0])) return positions[index];
    const base = index * 3;
    return [positions[base], positions[base + 1], positions[base + 2]];
  };
  const tris = triangles.map((tri) => [tri[0] | 0, tri[1] | 0, tri[2] | 0]);
  const n = tris.length;
  const pairs = [];
  for (let i = 0; i < n; i += 1) {
    const triI = tris[i];
    const setI = new Set(triI);
    const v = [point(triI[0]), point(triI[1]), point(triI[2])];
    for (let j = i + 1; j < n; j += 1) {
      const triJ = tris[j];
      if (excludeSharedVertices && (setI.has(triJ[0]) || setI.has(triJ[1]) || setI.has(triJ[2]))) {
        continue;
      }
      const u = [point(triJ[0]), point(triJ[1]), point(triJ[2])];
      if (triTriIntersect(v, u, eps)) pairs.push([i, j]);
    }
  }
  return pairs;
}
