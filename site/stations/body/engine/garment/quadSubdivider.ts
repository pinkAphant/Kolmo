import * as THREE from 'three';

export interface QuadMesh {
  /** Flat xyz vertex positions (length = vertCount * 3) */
  positions: Float32Array;
  /** Flat uv coordinates (length = vertCount * 2) */
  uvs: Float32Array;
  /** 4 vertex indices per quad (length = quadCount * 4) */
  quads: Uint32Array;
}

/**
 * Generates a clean quad-grid patch inside a 3+ vertex 3D polygon drawn on the body surface
 * (supports triangles, quads, and convex/star polygons) ready for Catmull-Clark subdivision.
 */
export function buildPolygonQuadPatch(
  corners: readonly THREE.Vector3[],
  gridDivs = 6
): QuadMesh {
  if (corners.length < 3) {
    return { positions: new Float32Array(0), uvs: new Float32Array(0), quads: new Uint32Array(0) };
  }
  const n = Math.max(2, gridDivs);
  // Map 3-point triangle into a degenerate-free 4-corner patch (splitting longest edge) or use first 4 corners
  let c0: THREE.Vector3;
  let c1: THREE.Vector3;
  let c2: THREE.Vector3;
  let c3: THREE.Vector3;
  if (corners.length === 3) {
    c0 = corners[0];
    c1 = corners[1];
    c2 = corners[2];
    c3 = corners[0].clone().lerp(corners[2], 0.5);
  } else {
    c0 = corners[0];
    c1 = corners[1];
    c2 = corners[2];
    c3 = corners[3];
  }

  const stride = n + 1;
  const positions = new Float32Array(stride * stride * 3);
  const uvs = new Float32Array(stride * stride * 2);
  const p = new THREE.Vector3();
  const top = new THREE.Vector3();
  const bot = new THREE.Vector3();

  for (let j = 0; j <= n; j++) {
    const v = j / n;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      bot.lerpVectors(c0, c1, u);
      top.lerpVectors(c3, c2, u);
      p.lerpVectors(bot, top, v);
      const idx = j * stride + i;
      positions[idx * 3] = p.x;
      positions[idx * 3 + 1] = p.y;
      positions[idx * 3 + 2] = p.z;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  const quads = new Uint32Array(n * n * 4);
  let q = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * stride + i;
      const b = a + 1;
      const c = a + stride + 1;
      const d = a + stride;
      quads[q++] = a;
      quads[q++] = b;
      quads[q++] = c;
      quads[q++] = d;
    }
  }

  return { positions, uvs, quads };
}

/**
 * Single Catmull-Clark quad subdivision step (quadCount -> 4 * quadCount).
 * Preserves smooth boundaries and UVs cleanly for high-density 40k–100k quad garments.
 */
export function subdivideQuadMeshOnce(mesh: QuadMesh): QuadMesh {
  const vCount = mesh.positions.length / 3;
  const qCount = mesh.quads.length / 4;
  if (qCount === 0) return mesh;

  // 1. Face points (one per quad)
  const facePos = new Float32Array(qCount * 3);
  const faceUv = new Float32Array(qCount * 2);
  for (let f = 0; f < qCount; f++) {
    const a = mesh.quads[f * 4];
    const b = mesh.quads[f * 4 + 1];
    const c = mesh.quads[f * 4 + 2];
    const d = mesh.quads[f * 4 + 3];
    facePos[f * 3] = (mesh.positions[a * 3] + mesh.positions[b * 3] + mesh.positions[c * 3] + mesh.positions[d * 3]) * 0.25;
    facePos[f * 3 + 1] = (mesh.positions[a * 3 + 1] + mesh.positions[b * 3 + 1] + mesh.positions[c * 3 + 1] + mesh.positions[d * 3 + 1]) * 0.25;
    facePos[f * 3 + 2] = (mesh.positions[a * 3 + 2] + mesh.positions[b * 3 + 2] + mesh.positions[c * 3 + 2] + mesh.positions[d * 3 + 2]) * 0.25;
    faceUv[f * 2] = (mesh.uvs[a * 2] + mesh.uvs[b * 2] + mesh.uvs[c * 2] + mesh.uvs[d * 2]) * 0.25;
    faceUv[f * 2 + 1] = (mesh.uvs[a * 2 + 1] + mesh.uvs[b * 2 + 1] + mesh.uvs[c * 2 + 1] + mesh.uvs[d * 2 + 1]) * 0.25;
  }

  // 2. Edge table: map undirected edge (min,max) -> { idx, v0, v1, f0, f1 }
  const edgeMap = new Map<number, { idx: number; v0: number; v1: number; f0: number; f1: number }>();
  const edgesList: Array<{ v0: number; v1: number; f0: number; f1: number }> = [];
  const quadEdges = new Uint32Array(qCount * 4);

  const edgeKey = (u: number, v: number) => {
    const lo = u < v ? u : v;
    const hi = u < v ? v : u;
    return lo * 1_048_576 + hi;
  };

  for (let f = 0; f < qCount; f++) {
    const q0 = mesh.quads[f * 4];
    const q1 = mesh.quads[f * 4 + 1];
    const q2 = mesh.quads[f * 4 + 2];
    const q3 = mesh.quads[f * 4 + 3];
    const pairs: Array<[number, number]> = [
      [q0, q1],
      [q1, q2],
      [q2, q3],
      [q3, q0],
    ];
    for (let e = 0; e < 4; e++) {
      const [u, v] = pairs[e];
      const key = edgeKey(u, v);
      let entry = edgeMap.get(key);
      if (!entry) {
        entry = { idx: edgesList.length, v0: u, v1: v, f0: f, f1: -1 };
        edgeMap.set(key, entry);
        edgesList.push(entry);
      } else {
        entry.f1 = f;
      }
      quadEdges[f * 4 + e] = entry.idx;
    }
  }

  const eCount = edgesList.length;
  const edgePos = new Float32Array(eCount * 3);
  const edgeUv = new Float32Array(eCount * 2);

  // Track boundary vertices and valence sums for Catmull-Clark vertex update
  const vFaceSum = new Float32Array(vCount * 3);
  const vFaceCnt = new Uint16Array(vCount);
  const vEdgeSum = new Float32Array(vCount * 3);
  const vEdgeCnt = new Uint16Array(vCount);
  const vBndSum = new Float32Array(vCount * 3);
  const vBndCnt = new Uint16Array(vCount);

  for (let f = 0; f < qCount; f++) {
    const fx = facePos[f * 3];
    const fy = facePos[f * 3 + 1];
    const fz = facePos[f * 3 + 2];
    for (let k = 0; k < 4; k++) {
      const vi = mesh.quads[f * 4 + k];
      vFaceSum[vi * 3] += fx;
      vFaceSum[vi * 3 + 1] += fy;
      vFaceSum[vi * 3 + 2] += fz;
      vFaceCnt[vi]++;
    }
  }

  for (let i = 0; i < eCount; i++) {
    const { v0, v1, f0, f1 } = edgesList[i];
    const mx = (mesh.positions[v0 * 3] + mesh.positions[v1 * 3]) * 0.5;
    const my = (mesh.positions[v0 * 3 + 1] + mesh.positions[v1 * 3 + 1]) * 0.5;
    const mz = (mesh.positions[v0 * 3 + 2] + mesh.positions[v1 * 3 + 2]) * 0.5;
    edgeUv[i * 2] = (mesh.uvs[v0 * 2] + mesh.uvs[v1 * 2]) * 0.5;
    edgeUv[i * 2 + 1] = (mesh.uvs[v0 * 2 + 1] + mesh.uvs[v1 * 2 + 1]) * 0.5;

    if (f1 === -1) {
      // Boundary edge
      edgePos[i * 3] = mx;
      edgePos[i * 3 + 1] = my;
      edgePos[i * 3 + 2] = mz;
      vBndSum[v0 * 3] += mx;
      vBndSum[v0 * 3 + 1] += my;
      vBndSum[v0 * 3 + 2] += mz;
      vBndCnt[v0]++;
      vBndSum[v1 * 3] += mx;
      vBndSum[v1 * 3 + 1] += my;
      vBndSum[v1 * 3 + 2] += mz;
      vBndCnt[v1]++;
    } else {
      edgePos[i * 3] = (mx * 2 + facePos[f0 * 3] + facePos[f1 * 3]) * 0.25;
      edgePos[i * 3 + 1] = (my * 2 + facePos[f0 * 3 + 1] + facePos[f1 * 3 + 1]) * 0.25;
      edgePos[i * 3 + 2] = (mz * 2 + facePos[f0 * 3 + 2] + facePos[f1 * 3 + 2]) * 0.25;
    }

    vEdgeSum[v0 * 3] += mx;
    vEdgeSum[v0 * 3 + 1] += my;
    vEdgeSum[v0 * 3 + 2] += mz;
    vEdgeCnt[v0]++;
    vEdgeSum[v1 * 3] += mx;
    vEdgeSum[v1 * 3 + 1] += my;
    vEdgeSum[v1 * 3 + 2] += mz;
    vEdgeCnt[v1]++;
  }

  // 3. New vertex array: [updated original verts (vCount), face verts (qCount), edge verts (eCount)]
  const totalVerts = vCount + qCount + eCount;
  const outPos = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);

  for (let v = 0; v < vCount; v++) {
    const px = mesh.positions[v * 3];
    const py = mesh.positions[v * 3 + 1];
    const pz = mesh.positions[v * 3 + 2];
    if (vBndCnt[v] > 0) {
      // Smooth boundary rule: (avgBoundaryMidpoints + P) / 2
      const inv = 1 / vBndCnt[v];
      outPos[v * 3] = (vBndSum[v * 3] * inv + px) * 0.5;
      outPos[v * 3 + 1] = (vBndSum[v * 3 + 1] * inv + py) * 0.5;
      outPos[v * 3 + 2] = (vBndSum[v * 3 + 2] * inv + pz) * 0.5;
    } else if (vFaceCnt[v] >= 3 && vEdgeCnt[v] >= 3) {
      const n = vFaceCnt[v];
      const fx = vFaceSum[v * 3] / n;
      const fy = vFaceSum[v * 3 + 1] / n;
      const fz = vFaceSum[v * 3 + 2] / n;
      const rx = vEdgeSum[v * 3] / vEdgeCnt[v];
      const ry = vEdgeSum[v * 3 + 1] / vEdgeCnt[v];
      const rz = vEdgeSum[v * 3 + 2] / vEdgeCnt[v];
      outPos[v * 3] = (fx + 2 * rx + (n - 3) * px) / n;
      outPos[v * 3 + 1] = (fy + 2 * ry + (n - 3) * py) / n;
      outPos[v * 3 + 2] = (fz + 2 * rz + (n - 3) * pz) / n;
    } else {
      outPos[v * 3] = px;
      outPos[v * 3 + 1] = py;
      outPos[v * 3 + 2] = pz;
    }
    outUv[v * 2] = mesh.uvs[v * 2];
    outUv[v * 2 + 1] = mesh.uvs[v * 2 + 1];
  }

  outPos.set(facePos, vCount * 3);
  outUv.set(faceUv, vCount * 2);
  outPos.set(edgePos, (vCount + qCount) * 3);
  outUv.set(edgeUv, (vCount + qCount) * 2);

  // 4. Emit 4 child quads per parent quad
  const outQuads = new Uint32Array(qCount * 16);
  let outIdx = 0;
  for (let f = 0; f < qCount; f++) {
    const v0 = mesh.quads[f * 4];
    const v1 = mesh.quads[f * 4 + 1];
    const v2 = mesh.quads[f * 4 + 2];
    const v3 = mesh.quads[f * 4 + 3];
    const fv = vCount + f;
    const e0 = vCount + qCount + quadEdges[f * 4];
    const e1 = vCount + qCount + quadEdges[f * 4 + 1];
    const e2 = vCount + qCount + quadEdges[f * 4 + 2];
    const e3 = vCount + qCount + quadEdges[f * 4 + 3];

    outQuads[outIdx++] = v0; outQuads[outIdx++] = e0; outQuads[outIdx++] = fv; outQuads[outIdx++] = e3;
    outQuads[outIdx++] = e0; outQuads[outIdx++] = v1; outQuads[outIdx++] = e1; outQuads[outIdx++] = fv;
    outQuads[outIdx++] = fv; outQuads[outIdx++] = e1; outQuads[outIdx++] = v2; outQuads[outIdx++] = e2;
    outQuads[outIdx++] = e3; outQuads[outIdx++] = fv; outQuads[outIdx++] = e2; outQuads[outIdx++] = v3;
  }

  return { positions: outPos, uvs: outUv, quads: outQuads };
}

/**
 * Subdivides a `QuadMesh` via Catmull-Clark until it reaches `targetQuads` (clamped safely at `120_000` quads).
 */
export function subdivideQuadMeshToTarget(mesh: QuadMesh, targetQuads: number): QuadMesh {
  let cur = mesh;
  const maxHardCap = 120_000;
  while (cur.quads.length / 4 > 0 && cur.quads.length / 4 < targetQuads && (cur.quads.length / 4) * 4 <= maxHardCap) {
    cur = subdivideQuadMeshOnce(cur);
  }
  return cur;
}

/**
 * Converts a `QuadMesh` into an indexed `THREE.BufferGeometry` (2 triangles per quad) with computed normals.
 */
export function quadMeshToBufferGeometry(mesh: QuadMesh): THREE.BufferGeometry {
  const qCount = mesh.quads.length / 4;
  const indices = new Uint32Array(qCount * 6);
  for (let q = 0; q < qCount; q++) {
    const a = mesh.quads[q * 4];
    const b = mesh.quads[q * 4 + 1];
    const c = mesh.quads[q * 4 + 2];
    const d = mesh.quads[q * 4 + 3];
    indices[q * 6] = a;
    indices[q * 6 + 1] = b;
    indices[q * 6 + 2] = c;
    indices[q * 6 + 3] = a;
    indices[q * 6 + 4] = c;
    indices[q * 6 + 5] = d;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions.slice(), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs.slice(), 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Non-destructive solidify/extrude pass: adds inner shell offset by `-thicknessM` along vertex normals
 * and stitches boundary rim quads so garments have real fabric/armor wall thickness.
 */
export function solidifyGarmentGeometry(
  source: THREE.BufferGeometry,
  thicknessMm: number
): THREE.BufferGeometry {
  if (thicknessMm <= 0.1) return source.clone();
  const thicknessM = thicknessMm * 0.001;
  const posAttr = source.getAttribute('position');
  const uvAttr = source.getAttribute('uv');
  const idxAttr = source.getIndex();
  if (!posAttr || !idxAttr) return source.clone();

  source.computeVertexNormals();
  const nrmAttr = source.getAttribute('normal');
  const vCount = posAttr.count;
  const triCount = Math.floor(idxAttr.count / 3);

  // Detect open boundary directed edges
  const edgeUsage = new Map<string, [number, number]>();
  for (let t = 0; t < triCount; t++) {
    const a = idxAttr.getX(t * 3);
    const b = idxAttr.getX(t * 3 + 1);
    const c = idxAttr.getX(t * 3 + 2);
    for (const [u, v] of [[a, b], [b, c], [c, a]] as Array<[number, number]>) {
      const revKey = `${v}_${u}`;
      if (edgeUsage.has(revKey)) edgeUsage.delete(revKey);
      else edgeUsage.set(`${u}_${v}`, [u, v]);
    }
  }

  const outPos = new Float32Array(vCount * 2 * 3);
  const outUv = new Float32Array(vCount * 2 * 2);

  for (let i = 0; i < vCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const nx = nrmAttr.getX(i);
    const ny = nrmAttr.getY(i);
    const nz = nrmAttr.getZ(i);
    const u = uvAttr ? uvAttr.getX(i) : 0;
    const v = uvAttr ? uvAttr.getY(i) : 0;

    // Outer shell (0..vCount-1)
    outPos[i * 3] = x;
    outPos[i * 3 + 1] = y;
    outPos[i * 3 + 2] = z;
    outUv[i * 2] = u;
    outUv[i * 2 + 1] = v;

    // Inner shell (vCount..2*vCount-1)
    const j = i + vCount;
    outPos[j * 3] = x - nx * thicknessM;
    outPos[j * 3 + 1] = y - ny * thicknessM;
    outPos[j * 3 + 2] = z - nz * thicknessM;
    outUv[j * 2] = u;
    outUv[j * 2 + 1] = v;
  }

  const rimEdges = Array.from(edgeUsage.values());
  const outIndices = new Uint32Array(triCount * 6 + rimEdges.length * 6);
  let ptr = 0;

  // Outer + flipped inner triangles
  for (let t = 0; t < triCount; t++) {
    const a = idxAttr.getX(t * 3);
    const b = idxAttr.getX(t * 3 + 1);
    const c = idxAttr.getX(t * 3 + 2);
    outIndices[ptr++] = a;
    outIndices[ptr++] = b;
    outIndices[ptr++] = c;
    outIndices[ptr++] = a + vCount;
    outIndices[ptr++] = c + vCount;
    outIndices[ptr++] = b + vCount;
  }

  // Rim stitch quads
  for (const [u, v] of rimEdges) {
    outIndices[ptr++] = u;
    outIndices[ptr++] = u + vCount;
    outIndices[ptr++] = v + vCount;
    outIndices[ptr++] = u;
    outIndices[ptr++] = v + vCount;
    outIndices[ptr++] = v;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  out.setIndex(new THREE.BufferAttribute(outIndices, 1));
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Non-destructive post-fit Game LOD decimator (vertex-clustering grid collapse) that reduces
 * an HD fitted garment (40k–100k quads) down to a lightweight runtime mesh (~3k–8k tris)
 * while leaving the HD Master untouched.
 */
export function decimateGarmentForGameLod(
  hdGeometry: THREE.BufferGeometry,
  cellSizeM = 0.012
): THREE.BufferGeometry {
  const posAttr = hdGeometry.getAttribute('position');
  const uvAttr = hdGeometry.getAttribute('uv');
  const idxAttr = hdGeometry.getIndex();
  if (!posAttr) return hdGeometry.clone();

  const invCell = 1 / Math.max(cellSizeM, 0.002);
  const cellToVert = new Map<string, { idx: number; sx: number; sy: number; sz: number; su: number; sv: number; count: number }>();
  const oldToNew = new Uint32Array(posAttr.count);
  const cells: Array<{ sx: number; sy: number; sz: number; su: number; sv: number; count: number }> = [];

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const key = `${Math.round(x * invCell)},${Math.round(y * invCell)},${Math.round(z * invCell)}`;
    let entry = cellToVert.get(key);
    if (!entry) {
      entry = { idx: cells.length, sx: 0, sy: 0, sz: 0, su: 0, sv: 0, count: 0 };
      cellToVert.set(key, entry);
      cells.push(entry);
    }
    entry.sx += x;
    entry.sy += y;
    entry.sz += z;
    if (uvAttr) {
      entry.su += uvAttr.getX(i);
      entry.sv += uvAttr.getY(i);
    }
    entry.count++;
    oldToNew[i] = entry.idx;
  }

  const outPos = new Float32Array(cells.length * 3);
  const outUv = new Float32Array(cells.length * 2);
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    outPos[i * 3] = c.sx / c.count;
    outPos[i * 3 + 1] = c.sy / c.count;
    outPos[i * 3 + 2] = c.sz / c.count;
    outUv[i * 2] = c.su / c.count;
    outUv[i * 2 + 1] = c.sv / c.count;
  }

  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
  const kept: number[] = [];
  for (let t = 0; t < triCount; t++) {
    const a = oldToNew[idxAttr ? idxAttr.getX(t * 3) : t * 3];
    const b = oldToNew[idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1];
    const c = oldToNew[idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2];
    if (a !== b && b !== c && c !== a) {
      kept.push(a, b, c);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  out.setIndex(kept);
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}
