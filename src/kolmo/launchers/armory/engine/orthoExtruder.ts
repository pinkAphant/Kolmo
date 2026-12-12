import * as THREE from 'three';
import type {
  CadMaterialKey,
  ModularLoadout,
  WeaponArchetypeId,
} from '../types/physicsSchema.js';
import { createArmoryMaterials } from './materials.js';
import { buildWeaponRig } from './proceduralGeometry.js';

export type OrthoCaptureScope =
  | 'full'
  | 'receiver'
  | 'slide'
  | 'grip'
  | 'optic'
  | 'magazine';

export const ORTHO_CAPTURE_SCOPES: { id: OrthoCaptureScope; label: string }[] = [
  { id: 'full', label: 'Full Silhouette' },
  { id: 'receiver', label: 'Receiver / Frame' },
  { id: 'slide', label: 'Slide / Bolt' },
  { id: 'grip', label: 'Grip / Stock' },
  { id: 'optic', label: 'Optic / Sights' },
  { id: 'magazine', label: 'Magazine / Cylinder' },
];

export interface OrthoBlueprintResult {
  archetypeId: WeaponArchetypeId;
  scope: OrthoCaptureScope;
  scopeLabel: string;
  outerZY: [number, number][];
  holesZY: [number, number][][];
  wireframeSegmentsZY: [number, number, number, number][];
  boreAxisY: number | null;
  sightAxisY: number | null;
  muzzleZ: number | null;
  bounds: {
    minZ: number;
    maxZ: number;
    minY: number;
    maxY: number;
  };
  measuredWidthM: number;
  recommendedMaterial: CadMaterialKey;
  sourceTriCount: number;
}

interface Tri2D {
  z0: number;
  y0: number;
  z1: number;
  y1: number;
  z2: number;
  y2: number;
}

function pointSegDistSq(
  pz: number,
  py: number,
  az: number,
  ay: number,
  bz: number,
  by: number
): number {
  const dz = bz - az;
  const dy = by - ay;
  const lenSq = dz * dz + dy * dy;
  if (lenSq < 1e-12) return (pz - az) * (pz - az) + (py - ay) * (py - ay);
  const t = Math.max(0, Math.min(1, ((pz - az) * dz + (py - ay) * dy) / lenSq));
  const cz = az + t * dz;
  const cy = ay + t * dy;
  return (pz - cz) * (pz - cz) + (py - cy) * (py - cy);
}

function simplifyRdpOpen(pts: [number, number][], eps: number): [number, number][] {
  if (pts.length <= 2) return pts;
  const epsSq = eps * eps;
  let maxDistSq = -1;
  let splitIdx = -1;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const dSq = pointSegDistSq(pts[i][0], pts[i][1], first[0], first[1], last[0], last[1]);
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      splitIdx = i;
    }
  }
  if (maxDistSq > epsSq && splitIdx > 0) {
    const left = simplifyRdpOpen(pts.slice(0, splitIdx + 1), eps);
    const right = simplifyRdpOpen(pts.slice(splitIdx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

export function simplifyClosedLoop(
  loop: [number, number][],
  toleranceM: number,
  maxVertices = 34
): [number, number][] {
  if (loop.length <= 4) return loop;

  // Pick two farthest boundary vertices to split the closed ring cleanly for RDP
  let iA = 0;
  let bestSpan = -1;
  let iB = Math.floor(loop.length / 2);
  const stride = Math.max(1, Math.floor(loop.length / 48));
  for (let i = 0; i < loop.length; i += stride) {
    for (let j = i + 1; j < loop.length; j += stride) {
      const dz = loop[i][0] - loop[j][0];
      const dy = loop[i][1] - loop[j][1];
      const d = dz * dz + dy * dy;
      if (d > bestSpan) {
        bestSpan = d;
        iA = i;
        iB = j;
      }
    }
  }
  if (iA > iB) {
    const t = iA;
    iA = iB;
    iB = t;
  }

  let eps = toleranceM;
  for (let pass = 0; pass < 5; pass++) {
    const arc1 = loop.slice(iA, iB + 1);
    const arc2 = [...loop.slice(iB), ...loop.slice(0, iA + 1)];
    const s1 = simplifyRdpOpen(arc1, eps);
    const s2 = simplifyRdpOpen(arc2, eps);
    const merged = [...s1.slice(0, -1), ...s2.slice(0, -1)];
    if (merged.length <= maxVertices || pass === 4) {
      return merged.length >= 3
        ? merged.map(([z, y]) => [Number(z.toFixed(4)), Number(y.toFixed(4))])
        : loop.slice(0, 3);
    }
    eps *= 1.42;
  }
  return loop;
}

function traceMaskLoops(
  mask: Uint8Array,
  cols: number,
  rows: number,
  minZ: number,
  minY: number,
  cellZ: number,
  cellY: number
): [number, number][][] {
  // Build directed boundary edges along grid-vertex lattice (cols+1) x (rows+1)
  // Solid cell (c, r) owns unit square [c, c+1] x [r, r+1] with CCW boundary:
  // bottom: (c,r)->(c+1,r), right: (c+1,r)->(c+1,r+1), top: (c+1,r+1)->(c,r+1), left: (c,r+1)->(c,r)
  const vStride = cols + 1;
  const adj = new Map<number, number[]>();
  const addEdge = (u: number, v: number) => {
    const list = adj.get(u);
    if (list) list.push(v);
    else adj.set(u, [v]);
  };
  const isSolid = (c: number, r: number): boolean => {
    if (c < 0 || c >= cols || r < 0 || r >= rows) return false;
    return mask[r * cols + c] === 1;
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!isSolid(c, r)) continue;
      const v00 = r * vStride + c;
      const v10 = r * vStride + (c + 1);
      const v11 = (r + 1) * vStride + (c + 1);
      const v01 = (r + 1) * vStride + c;

      if (!isSolid(c, r - 1)) addEdge(v00, v10);
      if (!isSolid(c + 1, r)) addEdge(v10, v11);
      if (!isSolid(c, r + 1)) addEdge(v11, v01);
      if (!isSolid(c - 1, r)) addEdge(v01, v00);
    }
  }

  const loops: [number, number][][] = [];
  for (const [startV, startEdges] of adj.entries()) {
    while (startEdges.length > 0) {
      const pts: [number, number][] = [];
      let curr = startV;
      let guard = 0;
      while (guard++ < cols * rows * 4) {
        const c = curr % vStride;
        const r = Math.floor(curr / vStride);
        pts.push([minZ + c * cellZ, minY + r * cellY]);
        const nextList = adj.get(curr);
        if (!nextList || nextList.length === 0) break;
        const nextV = nextList.pop()!;
        if (nextV === startV) break;
        curr = nextV;
      }
      if (pts.length >= 4) {
        loops.push(pts);
      }
    }
  }

  return loops;
}

function signedArea2D(pts: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [z0, y0] = pts[i];
    const [z1, y1] = pts[(i + 1) % pts.length];
    area += z0 * y1 - z1 * y0;
  }
  return 0.5 * area;
}

function isDescendantOf(node: THREE.Object3D, ancestor: THREE.Object3D | null | undefined): boolean {
  if (!ancestor) return false;
  let cur: THREE.Object3D | null = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

/**
 * Reverse-engineers any live 3D Kolmogorov Armory weapon rig (or sub-assembly) into an exact
 * `-X` side-elevation 2D blueprint: extracts technical wireframe segments, bore & sight datums,
 * outer `(Z, Y)` silhouette contour, interior `(Z, Y)` cutout contours, and measured `X` width.
 */
export function captureWeaponSideBlueprint(
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout,
  scope: OrthoCaptureScope = 'full'
): OrthoBlueprintResult {
  const mats = createArmoryMaterials(loadout.finish ?? 'parkerized');
  const rig = buildWeaponRig(archetypeId, loadout, mats, null);
  rig.root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(rig.root.matrixWorld).invert();

  const slideRoot =
    rig.slideNode ?? rig.pumpNode ?? rig.movableParts.Chamber_Breech ?? null;
  const gripRoot = rig.movableParts.Standard_GripAssembly ?? null;
  const opticRoot = rig.opticMountGroup ?? null;
  const magRoot = rig.magNode ?? null;
  const muzzleRoot = rig.movableParts.MuzzleMount ?? null;
  const underRoot = rig.movableParts.UnderbarrelMount ?? null;

  const matchesScope = (mesh: THREE.Mesh): boolean => {
    if (!mesh.visible) return false;
    if (mesh.name.startsWith('IK_') || mesh.name.startsWith('Socket_')) return false;
    if (/Reticle|Glow|Lens|Glass/i.test(mesh.name)) return false;

    if (scope === 'full') return true;
    if (scope === 'slide') return isDescendantOf(mesh, slideRoot);
    if (scope === 'grip') {
      return gripRoot ? isDescendantOf(mesh, gripRoot) : isDescendantOf(mesh, rig.receiverNode);
    }
    if (scope === 'optic') return isDescendantOf(mesh, opticRoot);
    if (scope === 'magazine') return isDescendantOf(mesh, magRoot);
    if (scope === 'receiver') {
      if (isDescendantOf(mesh, slideRoot)) return false;
      if (isDescendantOf(mesh, opticRoot)) return false;
      if (isDescendantOf(mesh, magRoot)) return false;
      if (isDescendantOf(mesh, gripRoot)) return false;
      if (isDescendantOf(mesh, muzzleRoot)) return false;
      if (isDescendantOf(mesh, underRoot)) return false;
      return isDescendantOf(mesh, rig.receiverNode);
    }
    return true;
  };

  let targetMeshes: THREE.Mesh[] = [];
  rig.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && matchesScope(obj)) {
      targetMeshes.push(obj);
    }
  });
  if (targetMeshes.length === 0) {
    rig.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.visible) targetMeshes.push(obj);
    });
  }

  const tris: Tri2D[] = [];
  const edgeMap = new Map<string, [number, number, number, number]>();
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const faceN = new THREE.Vector3();
  const localMat = new THREE.Matrix4();

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const recordEdge = (z0: number, y0: number, z1: number, y1: number) => {
    const lenSq = (z1 - z0) * (z1 - z0) + (y1 - y0) * (y1 - y0);
    if (lenSq < 0.0025 * 0.0025) return; // skip < 2.5mm micro-chamfers in blueprint overlay
    const qz0 = Math.round(z0 * 1000);
    const qy0 = Math.round(y0 * 1000);
    const qz1 = Math.round(z1 * 1000);
    const qy1 = Math.round(y1 * 1000);
    const key =
      qz0 < qz1 || (qz0 === qz1 && qy0 <= qy1)
        ? `${qz0},${qy0}:${qz1},${qy1}`
        : `${qz1},${qy1}:${qz0},${qy0}`;
    if (!edgeMap.has(key)) {
      edgeMap.set(key, [z0, y0, z1, y1]);
    }
  };

  for (const mesh of targetMeshes) {
    const geom = mesh.geometry;
    const pos = geom.getAttribute('position');
    if (!pos || pos.count < 3) continue;
    localMat.multiplyMatrices(invRoot, mesh.matrixWorld);
    const idx = geom.getIndex();
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      vA.fromBufferAttribute(pos, i0).applyMatrix4(localMat);
      vB.fromBufferAttribute(pos, i1).applyMatrix4(localMat);
      vC.fromBufferAttribute(pos, i2).applyMatrix4(localMat);

      minX = Math.min(minX, vA.x, vB.x, vC.x);
      maxX = Math.max(maxX, vA.x, vB.x, vC.x);
      minY = Math.min(minY, vA.y, vB.y, vC.y);
      maxY = Math.max(maxY, vA.y, vB.y, vC.y);
      minZ = Math.min(minZ, vA.z, vB.z, vC.z);
      maxZ = Math.max(maxZ, vA.z, vB.z, vC.z);

      tris.push({ z0: vA.z, y0: vA.y, z1: vB.z, y1: vB.y, z2: vC.z, y2: vC.y });

      ab.subVectors(vB, vA);
      ac.subVectors(vC, vA);
      faceN.crossVectors(ab, ac);
      const areaLen = faceN.length();
      if (areaLen > 1e-10) {
        const nx = Math.abs(faceN.x / areaLen);
        if (nx > 0.28) {
          recordEdge(vA.z, vA.y, vB.z, vB.y);
          recordEdge(vB.z, vB.y, vC.z, vC.y);
          recordEdge(vC.z, vC.y, vA.z, vA.y);
        }
      }
    }
  }

  // Extract bore & sight datum lines in root space
  let boreAxisY: number | null = null;
  let muzzleZ: number | null = null;
  const muzzleNode = rig.ikNodes.Socket_Muzzle;
  if (muzzleNode) {
    muzzleNode.getWorldPosition(vA).applyMatrix4(invRoot);
    boreAxisY = Number(vA.y.toFixed(4));
    muzzleZ = Number(vA.z.toFixed(4));
  }

  let sightAxisY: number | null = null;
  const sightNode =
    rig.root.getObjectByName('Socket_ScopeCamera') ?? rig.root.getObjectByName('Socket_AdsEye');
  if (sightNode) {
    sightNode.getWorldPosition(vA).applyMatrix4(invRoot);
    sightAxisY = Number(vA.y.toFixed(4));
  }

  // Dispose temporary rig geometries and materials
  const disposedGeoms = new Set<THREE.BufferGeometry>();
  rig.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !disposedGeoms.has(obj.geometry)) {
      disposedGeoms.add(obj.geometry);
      obj.geometry.dispose();
    }
  });
  mats.dispose();

  if (!Number.isFinite(minZ) || tris.length === 0) {
    return {
      archetypeId,
      scope,
      scopeLabel: ORTHO_CAPTURE_SCOPES.find((s) => s.id === scope)?.label ?? 'Silhouette',
      outerZY: [
        [-0.06, -0.02],
        [0.06, -0.02],
        [0.06, 0.02],
        [-0.06, 0.02],
      ],
      holesZY: [],
      wireframeSegmentsZY: [],
      boreAxisY,
      sightAxisY,
      muzzleZ,
      bounds: { minZ: -0.08, maxZ: 0.08, minY: -0.04, maxY: 0.04 },
      measuredWidthM: 0.028,
      recommendedMaterial: 'receiverShell',
      sourceTriCount: 0,
    };
  }

  // Rasterize 2D side-elevation onto a 200x132 occupancy grid with 2-cell border padding
  const cols = 200;
  const rows = 132;
  const spanZ = Math.max(0.03, maxZ - minZ);
  const spanY = Math.max(0.02, maxY - minY);
  const padZ = spanZ * 0.045;
  const padY = spanY * 0.045;
  const gMinZ = minZ - padZ;
  const gMinY = minY - padY;
  const cellZ = (spanZ + 2 * padZ) / cols;
  const cellY = (spanY + 2 * padY) / rows;

  const rawGrid = new Uint8Array(cols * rows);

  for (let i = 0; i < tris.length; i++) {
    const tr = tris[i];
    const tMinZ = Math.min(tr.z0, tr.z1, tr.z2);
    const tMaxZ = Math.max(tr.z0, tr.z1, tr.z2);
    const tMinY = Math.min(tr.y0, tr.y1, tr.y2);
    const tMaxY = Math.max(tr.y0, tr.y1, tr.y2);

    const c0 = Math.max(1, Math.floor((tMinZ - gMinZ) / cellZ));
    const c1 = Math.min(cols - 2, Math.ceil((tMaxZ - gMinZ) / cellZ));
    const r0 = Math.max(1, Math.floor((tMinY - gMinY) / cellY));
    const r1 = Math.min(rows - 2, Math.ceil((tMaxY - gMinY) / cellY));

    const denom = (tr.y1 - tr.y2) * (tr.z0 - tr.z2) + (tr.z2 - tr.z1) * (tr.y0 - tr.y2);
    if (Math.abs(denom) < 1e-11) {
      // Thin edge-on triangle: mark cells along its longest edge so zero thin plates vanish
      const steps = Math.max(2, Math.ceil(Math.max(c1 - c0, r1 - r0) * 1.5));
      for (let s = 0; s <= steps; s++) {
        const f = s / steps;
        const pz = tr.z0 + (tr.z1 - tr.z0) * f;
        const py = tr.y0 + (tr.y1 - tr.y0) * f;
        const cc = Math.floor((pz - gMinZ) / cellZ);
        const rr = Math.floor((py - gMinY) / cellY);
        if (cc >= 1 && cc < cols - 1 && rr >= 1 && rr < rows - 1) {
          rawGrid[rr * cols + cc] = 1;
        }
      }
      continue;
    }

    const invDen = 1 / denom;
    for (let r = r0; r <= r1; r++) {
      const py = gMinY + (r + 0.5) * cellY;
      for (let c = c0; c <= c1; c++) {
        const pz = gMinZ + (c + 0.5) * cellZ;
        const w0 = ((tr.y1 - tr.y2) * (pz - tr.z2) + (tr.z2 - tr.z1) * (py - tr.y2)) * invDen;
        const w1 = ((tr.y2 - tr.y0) * (pz - tr.z2) + (tr.z0 - tr.z2) * (py - tr.y2)) * invDen;
        const w2 = 1 - w0 - w1;
        if (w0 >= -0.04 && w1 >= -0.04 && w2 >= -0.04) {
          rawGrid[r * cols + c] = 1;
        }
      }
    }
  }

  // 1-cell morphological closing (dilate then erode) to fuse sub-millimeter dovetail/chamfer seams
  const dilated = new Uint8Array(cols * rows);
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      if (
        rawGrid[r * cols + c] ||
        rawGrid[(r - 1) * cols + c] ||
        rawGrid[(r + 1) * cols + c] ||
        rawGrid[r * cols + (c - 1)] ||
        rawGrid[r * cols + (c + 1)]
      ) {
        dilated[r * cols + c] = 1;
      }
    }
  }
  const closed = new Uint8Array(cols * rows);
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      if (
        dilated[r * cols + c] &&
        dilated[(r - 1) * cols + c] &&
        dilated[(r + 1) * cols + c] &&
        dilated[r * cols + (c - 1)] &&
        dilated[r * cols + (c + 1)]
      ) {
        closed[r * cols + c] = 1;
      }
    }
  }

  // Keep largest connected solid component so detached floating bits don't break ExtrudeGeometry
  const compIds = new Int32Array(cols * rows);
  let nextComp = 1;
  let bestComp = 1;
  let bestCompSize = 0;
  const queue = new Int32Array(cols * rows);

  for (let i = 0; i < cols * rows; i++) {
    if (closed[i] === 1 && compIds[i] === 0) {
      const id = nextComp++;
      let head = 0;
      let tail = 0;
      queue[tail++] = i;
      compIds[i] = id;
      while (head < tail) {
        const cur = queue[head++];
        const cr = Math.floor(cur / cols);
        const cc = cur % cols;
        const neighbors = [
          cr > 0 ? cur - cols : -1,
          cr < rows - 1 ? cur + cols : -1,
          cc > 0 ? cur - 1 : -1,
          cc < cols - 1 ? cur + 1 : -1,
        ];
        for (const nb of neighbors) {
          if (nb >= 0 && closed[nb] === 1 && compIds[nb] === 0) {
            compIds[nb] = id;
            queue[tail++] = nb;
          }
        }
      }
      if (tail > bestCompSize) {
        bestCompSize = tail;
        bestComp = id;
      }
    }
  }

  const solidMask = new Uint8Array(cols * rows);
  for (let i = 0; i < cols * rows; i++) {
    if (compIds[i] === bestComp) solidMask[i] = 1;
  }

  // Flood-fill exterior air from cell (0, 0) to separate exterior air from interior enclosed holes
  const extAir = new Uint8Array(cols * rows);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  extAir[0] = 1;
  while (head < tail) {
    const cur = queue[head++];
    const cr = Math.floor(cur / cols);
    const cc = cur % cols;
    const neighbors = [
      cr > 0 ? cur - cols : -1,
      cr < rows - 1 ? cur + cols : -1,
      cc > 0 ? cur - 1 : -1,
      cc < cols - 1 ? cur + 1 : -1,
    ];
    for (const nb of neighbors) {
      if (nb >= 0 && solidMask[nb] === 0 && extAir[nb] === 0) {
        extAir[nb] = 1;
        queue[tail++] = nb;
      }
    }
  }

  // Solid without holes = anything not exterior air; interior holes = !solidMask && !extAir
  const filledNoHoles = new Uint8Array(cols * rows);
  const holeMask = new Uint8Array(cols * rows);
  for (let i = 0; i < cols * rows; i++) {
    if (extAir[i] === 0) filledNoHoles[i] = 1;
    if (solidMask[i] === 0 && extAir[i] === 0) holeMask[i] = 1;
  }

  const maxSpan = Math.max(spanZ, spanY);
  const simpTol = Math.max(0.0012, maxSpan * 0.0072);

  const outerLoops = traceMaskLoops(filledNoHoles, cols, rows, gMinZ, gMinY, cellZ, cellY);
  outerLoops.sort((a, b) => Math.abs(signedArea2D(b)) - Math.abs(signedArea2D(a)));
  const rawOuter = outerLoops[0] ?? [
    [minZ, minY],
    [maxZ, minY],
    [maxZ, maxY],
    [minZ, maxY],
  ];
  const outerZY = simplifyClosedLoop(rawOuter, simpTol, 34);

  const rawHoleLoops = traceMaskLoops(holeMask, cols, rows, gMinZ, gMinY, cellZ, cellY);
  const minHoleArea = spanZ * spanY * 0.004; // ignore tiny <0.4% pinholes
  const holesZY = rawHoleLoops
    .filter((hl) => Math.abs(signedArea2D(hl)) >= minHoleArea)
    .sort((a, b) => Math.abs(signedArea2D(b)) - Math.abs(signedArea2D(a)))
    .slice(0, 2)
    .map((hl) => simplifyClosedLoop(hl, simpTol * 0.85, 18))
    .filter((hl) => hl.length >= 3);

  const wireframeSegmentsZY = Array.from(edgeMap.values())
    .sort((a, b) => {
      const la = (a[2] - a[0]) ** 2 + (a[3] - a[1]) ** 2;
      const lb = (b[2] - b[0]) ** 2 + (b[3] - b[1]) ** 2;
      return lb - la;
    })
    .slice(0, 850);

  const measuredWidthM = Number(
    Math.max(0.008, Math.min(0.12, maxX - minX || 0.028)).toFixed(4)
  );

  const recommendedMaterial: CadMaterialKey =
    scope === 'slide'
      ? 'slideSteel'
      : scope === 'grip'
        ? 'polymerGrip'
        : scope === 'optic'
          ? 'machinedRail'
          : scope === 'magazine'
            ? 'darkGunmetal'
            : 'receiverShell';

  return {
    archetypeId,
    scope,
    scopeLabel: ORTHO_CAPTURE_SCOPES.find((s) => s.id === scope)?.label ?? 'Silhouette',
    outerZY,
    holesZY,
    wireframeSegmentsZY,
    boreAxisY,
    sightAxisY,
    muzzleZ,
    bounds: {
      minZ: Number(minZ.toFixed(4)),
      maxZ: Number(maxZ.toFixed(4)),
      minY: Number(minY.toFixed(4)),
      maxY: Number(maxY.toFixed(4)),
    },
    measuredWidthM,
    recommendedMaterial,
    sourceTriCount: tris.length,
  };
}
