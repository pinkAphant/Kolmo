import * as THREE from 'three';

export interface BvhNode {
  min: [number, number, number];
  max: [number, number, number];
  center: [number, number, number];
  depth: number;
  clusterId: number;
  left: BvhNode | null;
  right: BvhNode | null;
  triStart: number;
  triCount: number;
}

export interface ExplodableMeshRecord {
  mesh: THREE.Mesh;
  originalGeo: THREE.BufferGeometry;
  explodedGeo: THREE.BufferGeometry;
  basePositions: Float32Array;
  faceNormals: Float32Array; // per-triangle normal (3 floats per tri)
  triCentroids: Float32Array; // per-triangle local centroid (3 floats per tri)
  clusterDirs: Float32Array; // per-triangle BVH cluster outward dir (3 floats per tri)
  triCount: number;
}

export interface BvhPartitionResult {
  root: BvhNode;
  maxDepth: number;
  totalTriangles: number;
  totalClusters: number;
  records: ExplodableMeshRecord[];
  wireframeByDepth: Map<number, THREE.BufferGeometry>;
  applyExplode: (amount: number, mode: 'bvh-cluster' | 'every-tri') => void;
  restoreOriginal: () => void;
  dispose: () => void;
}

interface TriWorkItem {
  recordIdx: number;
  triIdx: number;
  cx: number;
  cy: number;
  cz: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/**
 * Builds a real Binary Bounding Volume Hierarchy (BVH) across every triangle in an Object3D
 * (works on both procedural weapon rigs and uploaded external .glb/.gltf models).
 *
 * Enables:
 *  1. Live BVH wireframe visualization at any tree depth (single merged LineSegments draw call)
 *  2. Spatial BVH Cluster explosion (separates coherent volumetric triangle chunks cleanly)
 *  3. Per-Triangle explosion ("every tri" displaced along face normal + radial centroid vector)
 */
export function buildTriangleBvh(
  rootObj: THREE.Object3D,
  targetDepth = 5
): BvhPartitionResult {
  rootObj.updateMatrixWorld(true);

  const records: ExplodableMeshRecord[] = [];
  const allTris: TriWorkItem[] = [];

  const invRootMat = new THREE.Matrix4().copy(rootObj.matrixWorld).invert();
  const meshToRoot = new THREE.Matrix4();

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const wA = new THREE.Vector3();
  const wB = new THREE.Vector3();
  const wC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();

  // 1. Collect all non-gizmo, non-shader meshes and build non-indexed per-tri buffers
  rootObj.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.isGizmo || obj.material instanceof THREE.ShaderMaterial) return;
    const origGeo = obj.geometry;
    if (!origGeo || !origGeo.attributes.position) return;

    const nonIdx = origGeo.index ? origGeo.toNonIndexed() : origGeo.clone();
    const posAttr = nonIdx.attributes.position as THREE.BufferAttribute;
    const triCount = Math.floor(posAttr.count / 3);
    if (triCount <= 0) {
      nonIdx.dispose();
      return;
    }

    // Ensure crisp flat normals on exploded geometry so every triangle catches directional light
    nonIdx.computeVertexNormals();

    const basePositions = new Float32Array(posAttr.array.length);
    basePositions.set(posAttr.array as Float32Array);

    const faceNormals = new Float32Array(triCount * 3);
    const triCentroids = new Float32Array(triCount * 3);
    const clusterDirs = new Float32Array(triCount * 3);

    meshToRoot.multiplyMatrices(invRootMat, obj.matrixWorld);
    const recIdx = records.length;

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      vA.fromBufferAttribute(posAttr, i0);
      vB.fromBufferAttribute(posAttr, i0 + 1);
      vC.fromBufferAttribute(posAttr, i0 + 2);

      // Local face normal & local centroid
      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      fn.crossVectors(e1, e2);
      const len = fn.length();
      if (len > 1e-8) fn.divideScalar(len);
      else fn.set(0, 1, 0);

      faceNormals[t * 3] = fn.x;
      faceNormals[t * 3 + 1] = fn.y;
      faceNormals[t * 3 + 2] = fn.z;

      triCentroids[t * 3] = (vA.x + vB.x + vC.x) / 3;
      triCentroids[t * 3 + 1] = (vA.y + vB.y + vC.y) / 3;
      triCentroids[t * 3 + 2] = (vA.z + vB.z + vC.z) / 3;

      // Root-space AABB for global BVH tree
      wA.copy(vA).applyMatrix4(meshToRoot);
      wB.copy(vB).applyMatrix4(meshToRoot);
      wC.copy(vC).applyMatrix4(meshToRoot);

      allTris.push({
        recordIdx: recIdx,
        triIdx: t,
        cx: (wA.x + wB.x + wC.x) / 3,
        cy: (wA.y + wB.y + wC.y) / 3,
        cz: (wA.z + wB.z + wC.z) / 3,
        minX: Math.min(wA.x, wB.x, wC.x),
        minY: Math.min(wA.y, wB.y, wC.y),
        minZ: Math.min(wA.z, wB.z, wC.z),
        maxX: Math.max(wA.x, wB.x, wC.x),
        maxY: Math.max(wA.y, wB.y, wC.y),
        maxZ: Math.max(wA.z, wB.z, wC.z),
      });
    }

    records.push({
      mesh: obj,
      originalGeo: origGeo,
      explodedGeo: nonIdx,
      basePositions,
      faceNormals,
      triCentroids,
      clusterDirs,
      triCount,
    });
  });

  // 2. Recursive Median-Split BVH Construction along Longest AABB Axis
  let clusterCounter = 0;
  let actualMaxDepth = 0;
  const maxAllowedDepth = Math.max(1, Math.min(7, targetDepth));

  const buildNode = (start: number, count: number, depth: number): BvhNode => {
    actualMaxDepth = Math.max(actualMaxDepth, depth);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let i = start; i < start + count; i++) {
      const t = allTris[i];
      if (t.minX < minX) minX = t.minX;
      if (t.minY < minY) minY = t.minY;
      if (t.minZ < minZ) minZ = t.minZ;
      if (t.maxX > maxX) maxX = t.maxX;
      if (t.maxY > maxY) maxY = t.maxY;
      if (t.maxZ > maxZ) maxZ = t.maxZ;
    }

    if (!Number.isFinite(minX)) {
      minX = minY = minZ = 0;
      maxX = maxY = maxZ = 0;
    }

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    if (depth >= maxAllowedDepth || count <= 6) {
      const cid = clusterCounter++;
      return {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        center: [cx, cy, cz],
        depth,
        clusterId: cid,
        left: null,
        right: null,
        triStart: start,
        triCount: count,
      };
    }

    // Split along longest axis
    const ex = maxX - minX;
    const ey = maxY - minY;
    const ez = maxZ - minZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;

    const slice = allTris.slice(start, start + count);
    slice.sort((a, b) =>
      axis === 0 ? a.cx - b.cx : axis === 1 ? a.cy - b.cy : a.cz - b.cz
    );
    for (let i = 0; i < count; i++) allTris[start + i] = slice[i];

    const mid = Math.floor(count / 2);
    const left = buildNode(start, mid, depth + 1);
    const right = buildNode(start + mid, count - mid, depth + 1);

    return {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      center: [cx, cy, cz],
      depth,
      clusterId: -1,
      left,
      right,
      triStart: start,
      triCount: count,
    };
  };

  const bvhRoot = buildNode(0, allTris.length, 0);
  const globalCenter = new THREE.Vector3(...bvhRoot.center);
  const globalExtent = Math.max(
    0.08,
    bvhRoot.max[0] - bvhRoot.min[0],
    bvhRoot.max[1] - bvhRoot.min[1],
    bvhRoot.max[2] - bvhRoot.min[2]
  );

  // 3. Assign per-triangle outward BVH cluster direction transformed into each mesh's local space
  const invNormalMat = new THREE.Matrix3();
  const rootToMesh = new THREE.Matrix4();
  const dirVec = new THREE.Vector3();

  const assignLeaves = (node: BvhNode) => {
    if (!node.left && !node.right) {
      dirVec
        .set(
          node.center[0] - globalCenter.x,
          node.center[1] - globalCenter.y,
          node.center[2] - globalCenter.z
        );
      const dLen = dirVec.length();
      if (dLen > 1e-5) {
        dirVec.divideScalar(dLen);
      } else {
        dirVec.set(0, 1, 0);
      }

      for (let i = node.triStart; i < node.triStart + node.triCount; i++) {
        const item = allTris[i];
        const rec = records[item.recordIdx];
        // Transform root-space cluster direction into mesh local space
        rootToMesh.copy(rec.mesh.matrixWorld).invert().multiply(rootObj.matrixWorld);
        invNormalMat.setFromMatrix4(rootToMesh);
        const localDir = dirVec.clone().applyMatrix3(invNormalMat).normalize();

        rec.clusterDirs[item.triIdx * 3] = localDir.x;
        rec.clusterDirs[item.triIdx * 3 + 1] = localDir.y;
        rec.clusterDirs[item.triIdx * 3 + 2] = localDir.z;
      }
      return;
    }
    if (node.left) assignLeaves(node.left);
    if (node.right) assignLeaves(node.right);
  };
  assignLeaves(bvhRoot);

  // 4. Pre-build merged LineSegments wireframe geometries for each BVH depth level (1 draw call!)
  const wireframeByDepth = new Map<number, THREE.BufferGeometry>();
  const boxEdgePairs = [
    [0, 1], [1, 3], [3, 2], [2, 0], // bottom
    [4, 5], [5, 7], [7, 6], [6, 4], // top
    [0, 4], [1, 5], [2, 6], [3, 7], // pillars
  ];

  for (let d = 0; d <= actualMaxDepth; d++) {
    const nodesAtDepth: BvhNode[] = [];
    const collect = (n: BvhNode) => {
      if (n.depth === d || (!n.left && !n.right && n.depth < d)) {
        nodesAtDepth.push(n);
        return;
      }
      if (n.left) collect(n.left);
      if (n.right) collect(n.right);
    };
    collect(bvhRoot);

    const lineVerts = new Float32Array(nodesAtDepth.length * 12 * 2 * 3);
    let ptr = 0;
    for (const n of nodesAtDepth) {
      const [x0, y0, z0] = n.min;
      const [x1, y1, z1] = n.max;
      const corners = [
        [x0, y0, z0], [x1, y0, z0], [x0, y1, z0], [x1, y1, z0],
        [x0, y0, z1], [x1, y0, z1], [x0, y1, z1], [x1, y1, z1],
      ];
      for (const [a, b] of boxEdgePairs) {
        const ca = corners[a];
        const cb = corners[b];
        lineVerts[ptr++] = ca[0];
        lineVerts[ptr++] = ca[1];
        lineVerts[ptr++] = ca[2];
        lineVerts[ptr++] = cb[0];
        lineVerts[ptr++] = cb[1];
        lineVerts[ptr++] = cb[2];
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(lineVerts, 3));
    wireframeByDepth.set(d, geo);
  }

  let currentlyExploded = false;

  const applyExplode = (amount: number, mode: 'bvh-cluster' | 'every-tri') => {
    if (amount <= 0.001) {
      if (currentlyExploded) {
        for (const rec of records) {
          rec.mesh.geometry = rec.originalGeo;
        }
        currentlyExploded = false;
      }
      return;
    }

    const scaleDist = globalExtent * 0.42 * amount;

    for (const rec of records) {
      if (rec.mesh.geometry !== rec.explodedGeo) {
        rec.mesh.geometry = rec.explodedGeo;
      }
      const posAttr = rec.explodedGeo.attributes.position as THREE.BufferAttribute;
      const out = posAttr.array as Float32Array;
      const base = rec.basePositions;
      const normals = rec.faceNormals;
      const cDirs = rec.clusterDirs;

      for (let t = 0; t < rec.triCount; t++) {
        let dx: number;
        let dy: number;
        let dz: number;

        if (mode === 'bvh-cluster') {
          dx = cDirs[t * 3] * scaleDist;
          dy = cDirs[t * 3 + 1] * scaleDist;
          dz = cDirs[t * 3 + 2] * scaleDist;
        } else {
          // Explode triangle along its face normal with cluster offset
          dx = (normals[t * 3] * 0.65 + cDirs[t * 3] * 0.55) * scaleDist;
          dy = (normals[t * 3 + 1] * 0.65 + cDirs[t * 3 + 1] * 0.55) * scaleDist;
          dz = (normals[t * 3 + 2] * 0.65 + cDirs[t * 3 + 2] * 0.55) * scaleDist;
        }

        const baseOff = t * 9;
        for (let v = 0; v < 3; v++) {
          const vi = baseOff + v * 3;
          out[vi] = base[vi] + dx;
          out[vi + 1] = base[vi + 1] + dy;
          out[vi + 2] = base[vi + 2] + dz;
        }
      }
      posAttr.needsUpdate = true;
    }
    currentlyExploded = true;
  };

  const restoreOriginal = () => {
    for (const rec of records) {
      rec.mesh.geometry = rec.originalGeo;
    }
    currentlyExploded = false;
  };

  const dispose = () => {
    restoreOriginal();
    for (const rec of records) {
      rec.explodedGeo.dispose();
    }
    wireframeByDepth.forEach((g) => g.dispose());
  };

  return {
    root: bvhRoot,
    maxDepth: actualMaxDepth,
    totalTriangles: allTris.length,
    totalClusters: clusterCounter,
    records,
    wireframeByDepth,
    applyExplode,
    restoreOriginal,
    dispose,
  };
}
