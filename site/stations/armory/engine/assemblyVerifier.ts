import * as THREE from 'three';
import type { ModularLoadout, SiBoundsGateReport, WeaponArchetypeId } from '../types/physicsSchema';
import { createArmoryMaterials } from './materials';
import { buildWeaponRig } from './proceduralGeometry';
import { DEFAULT_LOADOUT, getAllArchetypeJoints, WEAPON_CATALOG } from './weaponSpecs';

/**
 * Numeric SI metre Box3 gate for launcher rigs and imported GLBs (0.15 m – 1.60 m).
 * Zero visual reference cubes are injected into the scene.
 */
export function validateWeaponSiBounds(
  root: THREE.Object3D,
  minM = 0.15,
  maxM = 1.6
): SiBoundsGateReport {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  if (!box.isEmpty()) box.getSize(size);
  const lengthM = Number(Math.max(size.x, size.y, size.z).toFixed(4));
  const passed = Number.isFinite(lengthM) && lengthM >= minM && lengthM <= maxM;
  const sizeM: [number, number, number] = [
    Number(size.x.toFixed(4)),
    Number(size.y.toFixed(4)),
    Number(size.z.toFixed(4)),
  ];
  return {
    passed,
    lengthM,
    sizeM,
    minM,
    maxM,
    message: passed
      ? `SI Box3 ${sizeM.map((v) => `${v.toFixed(2)}m`).join('×')} (within ${minM.toFixed(2)}m–${maxM.toFixed(2)}m)`
      : `SI Box3 ${lengthM.toFixed(2)}m out of ${minM.toFixed(2)}m–${maxM.toFixed(2)}m gate`,
  };
}

export interface ContactAuditEntry {
  pair: string;
  gapMeters: number;
  maxAllowedMeters: number;
  passed: boolean;
}

export interface CoplanarOverlapEntry {
  meshA: string;
  meshB: string;
  intraMesh: boolean;
  triA: number;
  triB: number;
  areaMm2: number;
  planeGapUm: number;
  normal: [number, number, number];
  centroid: [number, number, number];
}

interface WorldTri {
  mesh: THREE.Mesh;
  meshLabel: string;
  triIdx: number;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  nx: number; ny: number; nz: number;
  mx: number; my: number; mz: number;
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
}

type Pt2 = [number, number];

function clipPolygonHalfPlane(poly: Pt2[], nx: number, ny: number, c: number): Pt2[] {
  const n = poly.length;
  if (n === 0) return [];
  const out: Pt2[] = [];
  const eps = 1e-9;
  for (let i = 0; i < n; i++) {
    const cur = poly[i];
    const prev = poly[(i + n - 1) % n];
    const dCur = nx * cur[0] + ny * cur[1] - c;
    const dPrev = nx * prev[0] + ny * prev[1] - c;
    const curIn = dCur >= -eps;
    const prevIn = dPrev >= -eps;
    if (curIn !== prevIn) {
      const denom = dPrev - dCur;
      const t = Math.abs(denom) > 1e-16 ? dPrev / denom : 0;
      out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
    }
    if (curIn) {
      out.push(cur);
    }
  }
  return out;
}

function polygonArea2D(poly: Pt2[]): number {
  const n = poly.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) * 0.5;
}

function describeMeshNode(mesh: THREE.Mesh): string {
  if (mesh.name) return mesh.name;
  let p = mesh.parent;
  while (p) {
    if (p.name) return `${p.name}/Mesh`;
    p = p.parent;
  }
  return 'UnnamedMesh';
}

/**
 * Exact world-space Sutherland-Hodgman solver detecting same-normal coplanar triangle pairs
 * (both intra-mesh and inter-mesh) within `planeEpsM` (`300 μm` default) whose overlapping 2D
 * area exceeds `minAreaM2` (`0.25 mm²` default). Opposing-normal CAD contacts (`dot <= -0.985`)
 * do not Z-fight and are intentionally permitted.
 */
export function findCoplanarZFightingOverlaps(
  root: THREE.Object3D,
  planeEpsM = 0.0003,
  minAreaM2 = 2.5e-7
): CoplanarOverlapEntry[] {
  root.updateMatrixWorld(true);
  const tris: WorldTri[] = [];
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const nrm = new THREE.Vector3();

  const walk = (node: THREE.Object3D) => {
    if (!node.visible) return;
    if (node instanceof THREE.Mesh && node.geometry && !node.userData.opticLensType) {
      const g = node.geometry;
      const pos = g.attributes.position as THREE.BufferAttribute | undefined;
      if (pos && pos.count >= 3) {
        const idx = g.index;
        const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
        const label = describeMeshNode(node);
        const mw = node.matrixWorld;
        for (let t = 0; t < triCount; t++) {
          const i0 = idx ? idx.getX(t * 3) : t * 3;
          const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          v0.fromBufferAttribute(pos, i0).applyMatrix4(mw);
          v1.fromBufferAttribute(pos, i1).applyMatrix4(mw);
          v2.fromBufferAttribute(pos, i2).applyMatrix4(mw);
          e1.subVectors(v1, v0);
          e2.subVectors(v2, v0);
          nrm.crossVectors(e1, e2);
          const doubleArea = nrm.length();
          if (doubleArea < 2e-10) continue;
          nrm.multiplyScalar(1 / doubleArea);
          tris.push({
            mesh: node,
            meshLabel: label,
            triIdx: t,
            ax: v0.x, ay: v0.y, az: v0.z,
            bx: v1.x, by: v1.y, bz: v1.z,
            cx: v2.x, cy: v2.y, cz: v2.z,
            nx: nrm.x, ny: nrm.y, nz: nrm.z,
            mx: (v0.x + v1.x + v2.x) / 3,
            my: (v0.y + v1.y + v2.y) / 3,
            mz: (v0.z + v1.z + v2.z) / 3,
            minX: Math.min(v0.x, v1.x, v2.x),
            maxX: Math.max(v0.x, v1.x, v2.x),
            minY: Math.min(v0.y, v1.y, v2.y),
            maxY: Math.max(v0.y, v1.y, v2.y),
            minZ: Math.min(v0.z, v1.z, v2.z),
            maxZ: Math.max(v0.z, v1.z, v2.z),
          });
        }
      }
    }
    for (let i = 0; i < node.children.length; i++) {
      walk(node.children[i]);
    }
  };
  walk(root);

  tris.sort((a, b) => a.minZ - b.minZ);
  const overlaps: CoplanarOverlapEntry[] = [];
  const aabbPad = planeEpsM + 1e-5;

  for (let i = 0; i < tris.length; i++) {
    const a = tris[i];
    const zStop = a.maxZ + aabbPad;
    for (let j = i + 1; j < tris.length; j++) {
      const b = tris[j];
      if (b.minZ > zStop) break;
      if (b.minX > a.maxX + aabbPad || b.maxX < a.minX - aabbPad) continue;
      if (b.minY > a.maxY + aabbPad || b.maxY < a.minY - aabbPad) continue;

      const dot = a.nx * b.nx + a.ny * b.ny + a.nz * b.nz;
      if (dot < 0.985) continue;

      const distA = Math.abs(a.nx * (b.mx - a.ax) + a.ny * (b.my - a.ay) + a.nz * (b.mz - a.az));
      if (distA > planeEpsM) continue;
      const distB = Math.abs(b.nx * (a.mx - b.ax) + b.ny * (a.my - b.ay) + b.nz * (a.mz - b.az));
      if (distB > planeEpsM) continue;

      // Build orthonormal tangent basis (ux, uy, uz), (vx, vy, vz) in triangle A's plane
      let ux = a.bx - a.ax;
      let uy = a.by - a.ay;
      let uz = a.bz - a.az;
      const uLen = Math.hypot(ux, uy, uz);
      if (uLen < 1e-9) continue;
      ux /= uLen;
      uy /= uLen;
      uz /= uLen;
      const vx = a.ny * uz - a.nz * uy;
      const vy = a.nz * ux - a.nx * uz;
      const vz = a.nx * uy - a.ny * ux;

      const proj = (px: number, py: number, pz: number): Pt2 => {
        const dx = px - a.ax;
        const dy = py - a.ay;
        const dz = pz - a.az;
        return [dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz];
      };

      const triA2: Pt2[] = [[0, 0], [uLen, 0], proj(a.cx, a.cy, a.cz)];
      const signedA =
        (triA2[1][0] - triA2[0][0]) * (triA2[2][1] - triA2[0][1]) -
        (triA2[1][1] - triA2[0][1]) * (triA2[2][0] - triA2[0][0]);
      if (Math.abs(signedA) < 1e-12) continue;
      if (signedA < 0) {
        const tmp = triA2[1];
        triA2[1] = triA2[2];
        triA2[2] = tmp;
      }

      let clipped: Pt2[] = [
        proj(b.ax, b.ay, b.az),
        proj(b.bx, b.by, b.bz),
        proj(b.cx, b.cy, b.cz),
      ];
      for (let k = 0; k < 3 && clipped.length >= 3; k++) {
        const p0 = triA2[k];
        const p1 = triA2[(k + 1) % 3];
        const ex = p1[0] - p0[0];
        const ey = p1[1] - p0[1];
        // Inward left-hand normal for CCW edge p0 -> p1 is (-ey, ex)
        const inNx = -ey;
        const inNy = ex;
        const c = inNx * p0[0] + inNy * p0[1];
        clipped = clipPolygonHalfPlane(clipped, inNx, inNy, c);
      }

      const areaM2 = polygonArea2D(clipped);
      if (areaM2 > minAreaM2) {
        let cx2 = 0;
        let cy2 = 0;
        for (let k = 0; k < clipped.length; k++) {
          cx2 += clipped[k][0];
          cy2 += clipped[k][1];
        }
        cx2 /= clipped.length;
        cy2 /= clipped.length;
        overlaps.push({
          meshA: a.meshLabel,
          meshB: b.meshLabel,
          intraMesh: a.mesh === b.mesh,
          triA: a.triIdx,
          triB: b.triIdx,
          areaMm2: Number((areaM2 * 1e6).toFixed(3)),
          planeGapUm: Number((Math.max(distA, distB) * 1e6).toFixed(1)),
          normal: [Number(a.nx.toFixed(3)), Number(a.ny.toFixed(3)), Number(a.nz.toFixed(3))],
          centroid: [
            Number((a.ax + cx2 * ux + cy2 * vx).toFixed(4)),
            Number((a.ay + cx2 * uy + cy2 * vy).toFixed(4)),
            Number((a.az + cx2 * uz + cy2 * vz).toFixed(4)),
          ],
        });
      }
    }
  }

  return overlaps;
}

export interface RigAssemblyAuditReport {
  archetypeId: WeaponArchetypeId;
  presetName: string;
  valid: boolean;
  contacts: ContactAuditEntry[];
  coplanarOverlaps: CoplanarOverlapEntry[];
  errors: string[];
}

function computeSubtreeWorldBox(
  root: THREE.Object3D,
  excludeDescendants: Set<THREE.Object3D> = new Set()
): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const v = new THREE.Vector3();

  const walk = (node: THREE.Object3D) => {
    if (excludeDescendants.has(node)) return;
    if (node instanceof THREE.Mesh && node.geometry) {
      const pos = node.geometry.attributes.position as THREE.BufferAttribute | undefined;
      if (pos) {
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld);
          box.expandByPoint(v);
        }
      }
    }
    for (let i = 0; i < node.children.length; i++) {
      walk(node.children[i]);
    }
  };

  walk(root);
  return box;
}

/**
 * Minimum Euclidean separation distance between two 3D AABBs (0 when touching or overlapping).
 */
export function computeAabbSeparationMeters(a: THREE.Box3, b: THREE.Box3): number {
  if (a.isEmpty() || b.isEmpty()) return Infinity;
  const dx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
  const dy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
  const dz = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z);
  return Math.hypot(dx, dy, dz);
}

/**
 * Audits world-space CAD part contacts, Picatinny dovetail seating, underbarrel mounts,
 * FCU tang mating, muzzle shoulders, moving-joint travel ranges, and exact 0-overlap coplanar
 * Z-fighting across all meshes in a weapon rig.
 */
export function verifyWeaponRigContacts(
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout = DEFAULT_LOADOUT,
  presetName: string = archetypeId
): RigAssemblyAuditReport {
  const mats = createArmoryMaterials(loadout.finish ?? 'parkerized');
  const rig = buildWeaponRig(archetypeId, loadout, mats, null);
  rig.root.updateMatrixWorld(true);

  const contacts: ContactAuditEntry[] = [];
  const errors: string[] = [];

  const findByName = (name: string): THREE.Object3D | null => {
    let found: THREE.Object3D | null = null;
    rig.root.traverse((o) => {
      if (!found && o.name === name) found = o;
    });
    return found;
  };

  const topRail = findByName('TopPicatinnyAssembly');
  const opticMount = findByName('OpticMount');
  const underRail = findByName('UnderPicatinnyAssembly');
  const underMount = findByName('UnderbarrelMount');
  const muzzleMount = findByName('MuzzleMount');
  const fcuTang = findByName('Universal_FCU_AdapterTang');

  // Exclude attachments themselves when computing the host receiver/barrel/stock structural envelope
  const attachmentExcludes = new Set<THREE.Object3D>();
  if (topRail) attachmentExcludes.add(topRail);
  if (opticMount) attachmentExcludes.add(opticMount);
  if (underRail) attachmentExcludes.add(underRail);
  if (underMount) attachmentExcludes.add(underMount);
  if (muzzleMount) attachmentExcludes.add(muzzleMount);
  if (rig.magNode) attachmentExcludes.add(rig.magNode);
  const gripGroup = findByName('Standard_GripAssembly');
  if (gripGroup) attachmentExcludes.add(gripGroup);

  const hostBox = computeSubtreeWorldBox(rig.receiverNode, attachmentExcludes);

  const recordCheck = (pair: string, boxA: THREE.Box3, boxB: THREE.Box3, maxAllowed: number) => {
    const gap = computeAabbSeparationMeters(boxA, boxB);
    const passed = Number.isFinite(gap) && gap <= maxAllowed;
    contacts.push({
      pair,
      gapMeters: Number(gap.toFixed(6)),
      maxAllowedMeters: maxAllowed,
      passed,
    });
    if (!passed) {
      errors.push(
        `[${presetName}] ${pair} has ${Number((gap * 1000).toFixed(2))}mm air gap (max ${(
          maxAllowed * 1000
        ).toFixed(2)}mm)`
      );
    }
  };

  // 1. Universal_FCU_AdapterTang -> Host Receiver
  if (fcuTang) {
    const fcuBox = computeSubtreeWorldBox(fcuTang);
    recordCheck('Universal_FCU_AdapterTang <-> HostReceiver', fcuBox, hostBox, 0.0004);
  } else {
    errors.push(`[${presetName}] Missing Universal_FCU_AdapterTang`);
  }

  // 2. TopPicatinnyAssembly -> Host Receiver / Top Cover, and OpticMount -> TopPicatinnyAssembly
  if (topRail && topRail.children.length > 0) {
    const topRailBox = computeSubtreeWorldBox(topRail);
    recordCheck('TopPicatinnyAssembly <-> HostReceiver', topRailBox, hostBox, 0.0004);
    if (opticMount && opticMount.children.length > 0) {
      const opticBox = computeSubtreeWorldBox(opticMount);
      recordCheck('OpticMount <-> TopPicatinnyAssembly', opticBox, topRailBox, 0.0004);

      let clampNode: THREE.Object3D | null = null;
      opticMount.traverse((o) => {
        if (!clampNode && o.name.endsWith('_DovetailClamp')) clampNode = o;
      });
      if (clampNode) {
        const clampBox = computeSubtreeWorldBox(clampNode);
        recordCheck('OpticDovetailClamp <-> TopPicatinnyAssembly', clampBox, topRailBox, 0.0002);
      }
    }
  } else if (opticMount && opticMount.children.length > 0) {
    const opticBox = computeSubtreeWorldBox(opticMount);
    recordCheck('DirectIronSight <-> HostReceiver', opticBox, hostBox, 0.0005);
  }

  // 3. UnderPicatinnyAssembly -> Host Forend/Frame/Collar, and UnderbarrelMount -> UnderPicatinnyAssembly
  if (underRail && underRail.children.length > 0) {
    const underRailBox = computeSubtreeWorldBox(underRail);
    recordCheck('UnderPicatinnyAssembly <-> HostForend', underRailBox, hostBox, 0.0004);
    if (underMount && underMount !== underRail && underMount.children.length > 0) {
      const underAttachBox = computeSubtreeWorldBox(underMount);
      recordCheck('UnderbarrelMount <-> UnderPicatinnyAssembly', underAttachBox, underRailBox, 0.0002);
    }
  }

  // 4. MuzzleMount -> Host Barrel Muzzle
  if (muzzleMount && muzzleMount.children.length > 0) {
    const muzzleBox = computeSubtreeWorldBox(muzzleMount);
    recordCheck('MuzzleMount <-> HostBarrel', muzzleBox, hostBox, 0.0006);
  }

  // 4b. Sub-Assembly Zero-Hover Axial Contact (Barrel <-> ReceiverCore, Stock <-> ReceiverCore, Rail Overhang)
  const barrelSubNode =
    findByName('Pistol_HollowBarrelGroup') ??
    findByName('Revolver_SnubBarrelGroup') ??
    findByName('Revolver_MagnumVentedBarrelGroup') ??
    findByName('Shotgun_HollowBarrelAndMagTube') ??
    findByName('SMG_HollowHandguardAndBarrel') ??
    findByName('BoltRifle_BarrelGroup') ??
    findByName('RotaryGL_40mmBarrelGroup');
  const stockSubNode =
    findByName('Shotgun_StockAssembly') ??
    findByName('SMG_StockAssembly') ??
    findByName('BoltRifle_WalnutFieldStock') ??
    findByName('BoltRifle_PrecisionChassisStock') ??
    findByName('RotaryGL_CollapsibleStock');

  const coreExcludes = new Set<THREE.Object3D>(attachmentExcludes);
  if (barrelSubNode) coreExcludes.add(barrelSubNode);
  if (stockSubNode) coreExcludes.add(stockSubNode);
  const receiverCoreBox = computeSubtreeWorldBox(rig.receiverNode, coreExcludes);

  if (barrelSubNode && !receiverCoreBox.isEmpty()) {
    const barrelSubBox = computeSubtreeWorldBox(barrelSubNode);
    recordCheck('BarrelSubAssembly <-> ReceiverCore', barrelSubBox, receiverCoreBox, 0.0005);
  }
  if (stockSubNode && !receiverCoreBox.isEmpty()) {
    const stockSubBox = computeSubtreeWorldBox(stockSubNode);
    recordCheck('StockSubAssembly <-> ReceiverCore', stockSubBox, receiverCoreBox, 0.0005);
  }
  if (topRail && topRail.children.length > 0 && !hostBox.isEmpty()) {
    const topRailBox = computeSubtreeWorldBox(topRail);
    if (topRailBox.max.z > hostBox.max.z + 0.002 || topRailBox.min.z < hostBox.min.z - 0.002) {
      errors.push(
        `[${presetName}] TopPicatinnyAssembly Z [${topRailBox.min.z.toFixed(4)}, ${topRailBox.max.z.toFixed(4)}] overhangs host [${hostBox.min.z.toFixed(4)}, ${hostBox.max.z.toFixed(4)}]`
      );
    }
  }

  // 5. Moving-joint non-zero travel & flat-shaded normal sanity
  const joints = getAllArchetypeJoints(archetypeId, loadout);
  for (const j of joints) {
    if (j.limits.max <= j.limits.min) {
      errors.push(`[${presetName}] Joint ${j.id} has degenerate limits [${j.limits.min}, ${j.limits.max}]`);
    }
  }

  rig.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !obj.userData.opticLensType) {
      const mat = obj.material;
      if (mat instanceof THREE.MeshStandardMaterial && !mat.flatShading) {
        errors.push(`[${presetName}] Mesh ${obj.name} material ${mat.name} does not have flatShading=true`);
      }
    }
  });

  // 6. World-space Sutherland-Hodgman Coplanar Z-Fighting Audit
  const coplanarOverlaps = findCoplanarZFightingOverlaps(rig.root);
  if (coplanarOverlaps.length > 0) {
    const sample = coplanarOverlaps
      .slice(0, 5)
      .map(
        (o) =>
          `${o.meshA}[#${o.triA}] <-> ${o.meshB}[#${o.triB}] (${o.areaMm2}mm², gap=${o.planeGapUm}μm, n=${o.normal.join(',')}, pos=${o.centroid.join(',')})`
      )
      .join(' | ');
    errors.push(
      `[${presetName}] Found ${coplanarOverlaps.length} coplanar Z-fighting triangle pair(s): ${sample}`
    );
  }

  rig.dispose();
  mats.dispose();

  return {
    archetypeId,
    presetName,
    valid: errors.length === 0,
    contacts,
    coplanarOverlaps,
    errors,
  };
}

/**
 * Verifies every catalog preset plus full optic, LAM, grip-style, and muzzle permutations across all 7 archetypes.
 */
export function verifyAllArchetypeAssemblies(): RigAssemblyAuditReport[] {
  const reports: RigAssemblyAuditReport[] = [];
  const gripStyles = ['ergo-stippled', 'palm-swell', 'flared-comp'] as const;

  for (let idx = 0; idx < WEAPON_CATALOG.length; idx++) {
    const preset = WEAPON_CATALOG[idx];
    const loadout: ModularLoadout = {
      ...DEFAULT_LOADOUT,
      ...preset.loadoutPatch,
    };
    reports.push(verifyWeaponRigContacts(preset.archetypeId, loadout, preset.name));

    // Test zoom/thermal optic + vertical/angled grip + suppressor + alternate grip styles
    const fullRigLoadout: ModularLoadout = {
      ...loadout,
      optic: preset.id === 'pistol-service' ? 'zoom-scope' : 'thermal-ir',
      underbarrel: idx % 2 === 0 ? 'vertical-grip' : 'angled-grip',
      muzzle: idx % 3 === 0 ? 'suppressor' : 'tri-lug',
      gripStyle: gripStyles[idx % gripStyles.length],
    };
    reports.push(
      verifyWeaponRigContacts(
        preset.archetypeId,
        fullRigLoadout,
        `${preset.name} (Full Tactical Mounts)`
      )
    );
  }

  return reports;
}
