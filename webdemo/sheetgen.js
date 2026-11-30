function edgeKey(a, b) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function foldAngleFor(assignment, restAngleDeg) {
  if (assignment === "M") return -Math.abs(restAngleDeg);
  if (assignment === "V") return Math.abs(restAngleDeg);
  return 0.0;
}

function canonicalMiuraAssignment(family, row, col) {
  // Matches Origami Simulator assets/Tessellations/miura-ori.svg:
  // red stroke = M, blue stroke = V.
  if (family === "axial") return (row + col) % 2 === 0 ? "V" : "M";
  if (family === "zigzag") return col % 2 === 0 ? "M" : "V";
  throw new Error(`unknown Miura edge family: ${family}`);
}

function dist2(a, b, vertices) {
  const pa = vertices[a];
  const pb = vertices[b];
  const dx = Number(pa[0]) - Number(pb[0]);
  const dy = Number(pa[1]) - Number(pb[1]);
  const dz = Number(pa[2] || 0) - Number(pb[2] || 0);
  return dx * dx + dy * dy + dz * dz;
}

function faceOrderWithShortDiagonal(corners, vertices) {
  const [v0, v1, v2, v3] = corners;
  const d02 = dist2(v0, v2, vertices);
  const d13 = dist2(v1, v3, vertices);
  return d13 < d02 ? [v1, v2, v3, v0] : [v0, v1, v2, v3];
}

export function makeMiuraSheet(options = {}) {
  const rows = Number(options.rows ?? 3);
  const cols = Number(options.cols ?? 6);
  const a = Number(options.a ?? options.cellA ?? 20.0);
  const b = Number(options.b ?? options.cellB ?? 30.0);
  const angleDeg = Number(options.angleDeg ?? options.angle_deg ?? 60.0);
  const restAngleDeg = Number(options.restAngleDeg ?? options.rest_angle_deg ?? 0.0);
  const foldDepth = Number(options.foldDepth ?? options.fold_depth ?? 0.0);
  const discretization = options.discretization || "single";
  const theta = angleDeg * Math.PI / 180.0;
  const dx = b * Math.cos(theta);
  const dy = b * Math.sin(theta);
  const vertices = [];
  const vertexIds = [];
  const vid = (r, c) => r * (cols + 1) + c;

  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c <= cols; c += 1) {
      const x = c * a + (r % 2 ? dx : 0.0);
      const y = r * dy;
      const z = foldDepth * (((r + c) % 2 === 0) ? 1.0 : -1.0);
      vertices.push([Number(x.toFixed(9)), Number(y.toFixed(9)), Number(z.toFixed(9))]);
      vertexIds.push(`v_r${r}_c${c}`);
    }
  }

  const edges = [];
  const assignments = [];
  const angles = [];
  const edgeIds = [];
  const edgeFamilies = [];
  const seen = new Set();
  const addEdge = (aIndex, bIndex, assignment, family, grid = null) => {
    const key = edgeKey(aIndex, bIndex);
    if (seen.has(key)) return;
    seen.add(key);
    edgeIds.push(`e_${String(edges.length).padStart(3, "0")}`);
    edges.push([aIndex, bIndex]);
    assignments.push(assignment);
    angles.push(foldAngleFor(assignment, restAngleDeg));
    edgeFamilies.push({ family, row: grid?.row ?? null, col: grid?.col ?? null });
  };

  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const boundary = r === 0 || r === rows;
      const family = boundary ? "boundary" : "axial";
      const assignment = boundary ? "B" : canonicalMiuraAssignment("axial", r, c);
      addEdge(vid(r, c), vid(r, c + 1), assignment, family, { row: r, col: c });
    }
  }
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c <= cols; c += 1) {
      const boundary = c === 0 || c === cols;
      const family = boundary ? "boundary" : "zigzag";
      const assignment = boundary ? "B" : canonicalMiuraAssignment("zigzag", r, c);
      addEdge(vid(r, c), vid(r + 1, c), assignment, family, { row: r, col: c });
    }
  }

  edgeFamilies.forEach((entry, index) => {
    if (entry.family !== "axial" && entry.family !== "zigzag") return;
    const expected = canonicalMiuraAssignment(entry.family, entry.row, entry.col);
    if (assignments[index] !== expected) {
      throw new Error(`Miura M/V assignment differs from canonical OS reference at edge ${edgeIds[index]}: ${assignments[index]} != ${expected}`);
    }
  });

  const faces = [];
  const faceIds = [];
  if (discretization === "x") {
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const corners = [vid(r, c), vid(r, c + 1), vid(r + 1, c + 1), vid(r + 1, c)];
        const center = vertices.length;
        const centerCoord = corners.reduce((acc, index) => {
          acc[0] += vertices[index][0] / 4;
          acc[1] += vertices[index][1] / 4;
          acc[2] += vertices[index][2] / 4;
          return acc;
        }, [0, 0, 0]);
        vertices.push(centerCoord);
        vertexIds.push(`v_r${r}_c${c}_center`);
        for (const corner of corners) addEdge(center, corner, "F", "panel_x");
        for (let k = 0; k < 4; k += 1) {
          faceIds.push(`f_r${r}_c${c}_t${k}`);
          faces.push([center, corners[k], corners[(k + 1) % 4]]);
        }
      }
    }
  } else {
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const corners = [vid(r, c), vid(r, c + 1), vid(r + 1, c + 1), vid(r + 1, c)];
        faceIds.push(`f_r${r}_c${c}`);
        faces.push(faceOrderWithShortDiagonal(corners, vertices));
      }
    }
  }

  return {
    file_spec: 1.2,
    file_creator: "webdemo/sheetgen.js",
    file_title: "Parametric Miura sheet",
    vertices_coords: vertices,
    edges_vertices: edges,
    edges_assignment: assignments,
    edges_foldAngle: angles,
    faces_vertices: faces,
    x_origami_design_vertex_ids: vertexIds,
    x_origami_design_edge_ids: edgeIds,
    x_origami_design_face_ids: faceIds,
    x_sheetgen_edge_families: edgeFamilies,
    x_sheetgen_params: { rows, cols, a, b, angleDeg, restAngleDeg, foldDepth, discretization },
  };
}
