import * as THREE from 'three';
import type { EcctrlPropellerMeta, EcctrlWheelMeta, KhrJointSpec, VehicleSemanticRole } from './vehicleSpecs';
import type { BuiltVehicleRig } from './vehicleBuilder';
import {
  buildCompoundCollidersFromObject,
  computeCompositeMass,
  disposeObjectTree,
  type PartMassItem,
} from './massInertia';
import { buildWheelPuckGroup, DEFAULT_WHEEL_PUCK } from './wheelMaker';
/**
 * Builds a flat-shaded, watertight, closed 2-manifold solid shell mesh
 * (outer cap + inner extruded cap + sealed perimeter jamb walls) from ordered 3D vertices.
 * Supports convex and concave polygons (ear-clipped on tangent plane) across `0.01..0.20 m` (`1..20 cm`).
 */
export function buildExtrudedSealedPolygon(
  pts: readonly THREE.Vector3[],
  thicknessM: number,
  flipWinding = false,
  hintOutward?: THREE.Vector3
): THREE.BufferGeometry {
  const cleanPts: THREE.Vector3[] = [];
  for (const p of pts) {
    if (cleanPts.length === 0 || cleanPts[cleanPts.length - 1].distanceToSquared(p) > 1e-10) {
      cleanPts.push(p);
    }
  }
  while (cleanPts.length > 2 && cleanPts[cleanPts.length - 1].distanceToSquared(cleanPts[0]) <= 1e-10) {
    cleanPts.pop();
  }

  const n = cleanPts.length;
  const positions: number[] = [];
  const normals: number[] = [];
  if (n < 3) return new THREE.BufferGeometry();

  // Outward polygon normal via Newell's method
  const avgN = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const cur = cleanPts[i];
    const nxt = cleanPts[(i + 1) % n];
    avgN.x += (cur.y - nxt.y) * (cur.z + nxt.z);
    avgN.y += (cur.z - nxt.z) * (cur.x + nxt.x);
    avgN.z += (cur.x - nxt.x) * (cur.y + nxt.y);
  }
  if (avgN.lengthSq() < 1e-12) avgN.set(0, 1, 0);
  else avgN.normalize();

  const centroid = new THREE.Vector3();
  for (const p of cleanPts) centroid.add(p);
  centroid.divideScalar(n);

  const interiorRef = new THREE.Vector3(
    0,
    Math.min(0.35, centroid.y * 0.5),
    THREE.MathUtils.clamp(centroid.z * 0.5, -0.8, 0.8)
  );
  const outRef =
    hintOutward && hintOutward.lengthSq() > 1e-6
      ? hintOutward.clone().normalize()
      : centroid.clone().sub(interiorRef);

  let reverseOrder = false;
  if (avgN.dot(outRef) < 0) {
    avgN.negate();
    reverseOrder = true;
  }
  if (flipWinding) {
    avgN.negate();
    reverseOrder = !reverseOrder;
  }

  const ordered = reverseOrder ? [...cleanPts].reverse() : [...cleanPts];
  const wallT = THREE.MathUtils.clamp(thicknessM, 0.01, 0.2);
  const inner = ordered.map((p) => p.clone().addScaledVector(avgN, -wallT));

  // Project onto right-handed tangent basis (uAxis x vAxis = +avgN) for concave-safe ear clipping
  const refUp = Math.abs(avgN.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(refUp, avgN).normalize();
  const vAxis = new THREE.Vector3().crossVectors(avgN, uAxis).normalize();
  const contour2D = ordered.map((p) => new THREE.Vector2(p.dot(uAxis), p.dot(vAxis)));

  const capTris = n === 3 ? [[0, 1, 2]] : THREE.ShapeUtils.triangulateShape(contour2D, []);
  if (capTris.length === 0) {
    for (let i = 1; i + 1 < n; i++) capTris.push([0, i, i + 1]);
  }

  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();
  const pushTri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
    e1.subVectors(b, a);
    e2.subVectors(c, a);
    fn.crossVectors(e1, e2);
    const len = fn.length();
    if (len < 1e-11) return;
    fn.divideScalar(len);
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    normals.push(fn.x, fn.y, fn.z, fn.x, fn.y, fn.z, fn.x, fn.y, fn.z);
  };

  for (const tri of capTris) {
    let [ia, ib, ic] = tri;
    const cross2D =
      (contour2D[ib].x - contour2D[ia].x) * (contour2D[ic].y - contour2D[ia].y) -
      (contour2D[ib].y - contour2D[ia].y) * (contour2D[ic].x - contour2D[ia].x);
    if (cross2D < 0) { const tmp = ib; ib = ic; ic = tmp; }
    pushTri(ordered[ia], ordered[ib], ordered[ic]);
    pushTri(inner[ia], inner[ic], inner[ib]);
  }

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    pushTri(ordered[i], inner[i], inner[j]);
    pushTri(ordered[i], inner[j], ordered[j]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}


export interface TraceVertex { id: number; pos: [number, number, number]; normal: [number, number, number]; centerline: boolean; }
export interface TracePanel {
  id: string; name: string; role: VehicleSemanticRole; colorHex: string;
  vertexIds: number[]; thicknessM: number; mirrorX: boolean; bridgeCenter: boolean; hingeEdgeIndex: number | null;
}
export interface OpenRingEdge { v0: number; v1: number; fromPanel: string; }
export interface TraceShellState {
  vertices: TraceVertex[]; panels: TracePanel[]; draftVertexIds: number[];
  openEdges: OpenRingEdge[]; activeOpenEdgeIdx: number; nextVertexId: number;
}

export const RING_SEQUENCE: {
  role: VehicleSemanticRole; name: string; label: string; colorHex: string; mirrorX: boolean; bridgeCenter: boolean; hinged: boolean;
}[] = [
  { role: 'canopy', name: 'canopy', label: '1. Cockpit Canopy (Bridge L↔R)', colorHex: '#38bdf8', mirrorX: false, bridgeCenter: true, hinged: true },
  { role: 'static_part', name: 'nose_cone', label: '2. Nose / Radome (Bridge L↔R)', colorHex: '#3b6bc4', mirrorX: false, bridgeCenter: true, hinged: false },
  { role: 'door_fl', name: 'door_fl', label: '3. Cheek / Door L (+Mirror R)', colorHex: '#d1322c', mirrorX: true, bridgeCenter: false, hinged: true },
  { role: 'static_part', name: 'wing_l', label: '4. Main Wing L (+Mirror R)', colorHex: '#2d8a4e', mirrorX: true, bridgeCenter: false, hinged: false },
  { role: 'flap_l', name: 'flap_l', label: '5. Wing Flap L (+Mirror R)', colorHex: '#ea580c', mirrorX: true, bridgeCenter: false, hinged: true },
  { role: 'static_part', name: 'fuselage_spine', label: '6. Dorsal Spine (Bridge L↔R)', colorHex: '#3dc4c9', mirrorX: false, bridgeCenter: true, hinged: false },
  { role: 'static_part', name: 'tail_fin_l', label: '7. Tail Stabilizer (+Mirror)', colorHex: '#f4be37', mirrorX: true, bridgeCenter: false, hinged: false },
  { role: 'cargo_ramp', name: 'cargo_ramp', label: '8. Belly Bay Ramp (Bridge L↔R)', colorHex: '#c93b98', mirrorX: false, bridgeCenter: true, hinged: true },
  { role: 'static_part', name: 'nacelle_l', label: '9. Engine Nacelle (+Mirror)', colorHex: '#9b55c7', mirrorX: true, bridgeCenter: false, hinged: false },
];

export function createEmptyTraceState(): TraceShellState {
  return { vertices: [], panels: [], draftVertexIds: [], openEdges: [], activeOpenEdgeIdx: 0, nextVertexId: 1 };
}

export function computeOpenRingEdges(panels: readonly TracePanel[]): OpenRingEdge[] {
  const edgeCounts = new Map<string, { v0: number; v1: number; fromPanel: string; count: number }>();
  for (const p of panels) {
    const ids = p.vertexIds, limit = p.bridgeCenter ? ids.length - 1 : ids.length;
    for (let i = 0; i < limit; i++) {
      const a = ids[i], b = ids[(i + 1) % ids.length];
      if (a === b) continue;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`, prev = edgeCounts.get(key);
      if (prev) prev.count++;
      else edgeCounts.set(key, { v0: b, v1: a, fromPanel: p.name, count: 1 });
    }
  }
  return Array.from(edgeCounts.values()).filter((e) => e.count === 1);
}

export function findOrAddTraceVertex(
  state: TraceShellState, point: [number, number, number], normal: [number, number, number],
  snapRadiusM = 0.12, centerSnapM = 0.07
): { state: TraceShellState; vertexId: number } {
  let bestId = -1, bestD2 = snapRadiusM * snapRadiusM;
  for (const v of state.vertices) {
    const d2 = (v.pos[0] - point[0]) ** 2 + (v.pos[1] - point[1]) ** 2 + (v.pos[2] - point[2]) ** 2;
    if (d2 <= bestD2) { bestD2 = d2; bestId = v.id; }
  }
  if (bestId > 0) return { state, vertexId: bestId };
  const isCenter = Math.abs(point[0]) <= centerSnapM;
  const rawN: [number, number, number] = isCenter ? [0, normal[1], normal[2]] : normal;
  const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]) || 1;
  const newVert: TraceVertex = {
    id: state.nextVertexId, pos: [isCenter ? 0 : point[0], point[1], point[2]],
    normal: [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen], centerline: isCenter,
  };
  return { state: { ...state, vertices: [...state.vertices, newVert], nextVertexId: state.nextVertexId + 1 }, vertexId: newVert.id };
}

export function sealDraftPanel(
  state: TraceShellState,
  spec: { name: string; role: VehicleSemanticRole; colorHex: string; thicknessM: number; mirrorX: boolean; bridgeCenter: boolean; hinged: boolean }
): TraceShellState {
  const uniqueIds = Array.from(new Set(state.draftVertexIds));
  if (uniqueIds.length < (spec.bridgeCenter ? 2 : 3)) return state;
  const panel: TracePanel = {
    id: `${spec.name}_${state.panels.length + 1}`, name: spec.name, role: spec.role,
    colorHex: spec.colorHex, vertexIds: uniqueIds, thicknessM: spec.thicknessM,
    mirrorX: spec.mirrorX, bridgeCenter: spec.bridgeCenter, hingeEdgeIndex: spec.hinged ? 0 : null,
  };
  const panels = [...state.panels, panel], vertMap = new Map(state.vertices.map((v) => [v.id, v]));
  const openEdges = computeOpenRingEdges(panels).sort((ea, eb) => {
    const aR = ea.fromPanel === panel.name ? 1 : 0, bR = eb.fromPanel === panel.name ? 1 : 0;
    if (aR !== bR) return bR - aR;
    const ay = ((vertMap.get(ea.v0)?.pos[1] ?? 0) + (vertMap.get(ea.v1)?.pos[1] ?? 0)) * 0.5;
    const by = ((vertMap.get(eb.v0)?.pos[1] ?? 0) + (vertMap.get(eb.v1)?.pos[1] ?? 0)) * 0.5;
    return by - ay;
  });
  const nextEdge = openEdges[0];
  return { ...state, panels, openEdges, activeOpenEdgeIdx: 0, draftVertexIds: nextEdge ? [nextEdge.v0, nextEdge.v1] : [] };
}

export function cycleSharedRingEdge(state: TraceShellState): TraceShellState {
  if (state.openEdges.length === 0) return state;
  const idx = (state.activeOpenEdgeIdx + 1) % state.openEdges.length, e = state.openEdges[idx];
  return { ...state, activeOpenEdgeIdx: idx, draftVertexIds: [e.v0, e.v1] };
}

export function compileTracedShellGroup(state: TraceShellState): {
  root: THREE.Group; joints: KhrJointSpec[]; pivotsByName: Map<string, THREE.Group>;
} {
  const root = new THREE.Group(); root.name = 'Traced_Airframe_Shell';
  const chassis = new THREE.Group(); chassis.name = 'Chassis'; root.add(chassis);
  const vertMap = new Map(state.vertices.map((v) => [v.id, v]));
  const joints: KhrJointSpec[] = [], pivotsByName = new Map<string, THREE.Group>();

  for (const panel of state.panels) {
    const baseVerts = panel.vertexIds.map((id) => vertMap.get(id)).filter((v): v is TraceVertex => Boolean(v));
    if (baseVerts.length < (panel.bridgeCenter ? 2 : 3)) continue;
    const isGlass = panel.role === 'glass' || panel.role === 'moonroof';
    const makePanelMat = (n: string) => new THREE.MeshStandardMaterial({
      name: `${n}_Mat`, color: new THREE.Color(panel.colorHex), roughness: isGlass ? 0.08 : 0.52,
      metalness: 0.14, transparent: isGlass, opacity: isGlass ? 0.34 : 1.0, flatShading: true,
      side: isGlass ? THREE.DoubleSide : THREE.FrontSide,
    });
    const avgNorm = new THREE.Vector3();
    for (const v of baseVerts) avgNorm.add(new THREE.Vector3(v.normal[0], v.normal[1], v.normal[2]));

    if (panel.bridgeCenter) {
      const posSide = baseVerts.map((v) => new THREE.Vector3(Math.abs(v.pos[0]), v.pos[1], v.pos[2]));
      const negSide = [...baseVerts].reverse().filter((v) => Math.abs(v.pos[0]) > 1e-3).map((v) => new THREE.Vector3(-Math.abs(v.pos[0]), v.pos[1], v.pos[2]));
      const loop = [...posSide, ...negSide];
      if (loop.length >= 3) {
        const hintC = new THREE.Vector3(0, avgNorm.y, avgNorm.z);
        attachPanel(chassis, panel.name, panel.role, panel.hingeEdgeIndex, loop, buildExtrudedSealedPolygon(loop, panel.thicknessM, false, hintC), makePanelMat(panel.name), hintC, joints, pivotsByName);
      }
      continue;
    }

    const ptsL = baseVerts.map((v) => new THREE.Vector3(v.pos[0], v.pos[1], v.pos[2]));
    attachPanel(chassis, panel.name, panel.role, panel.hingeEdgeIndex, ptsL, buildExtrudedSealedPolygon(ptsL, panel.thicknessM, false, avgNorm), makePanelMat(panel.name), avgNorm, joints, pivotsByName);
    if (panel.mirrorX) {
      const mName = panel.name.includes('_fl') ? panel.name.replace('_fl', '_fr') : panel.name.includes('_rl') ? panel.name.replace('_rl', '_rr') : panel.name.replace('_l', '_r');
      const mRole: VehicleSemanticRole = panel.role === 'door_fl' ? 'door_fr' : panel.role === 'door_rl' ? 'door_rr' : panel.role;
      const ptsR = baseVerts.map((v) => new THREE.Vector3(-v.pos[0], v.pos[1], v.pos[2]));
      const normR = new THREE.Vector3(-avgNorm.x, avgNorm.y, avgNorm.z);
      attachPanel(chassis, mName, mRole, panel.hingeEdgeIndex, ptsR, buildExtrudedSealedPolygon(ptsR, panel.thicknessM, false, normR), makePanelMat(mName), normR, joints, pivotsByName);
    }
  }
  return { root, joints, pivotsByName };
}

function pickHingeEdgeIndex(pts: THREE.Vector3[], role: VehicleSemanticRole, fallback: number): number {
  let bestIdx = fallback % pts.length, bestScore = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const midY = (a.y + b.y) * 0.5, midZ = (a.z + b.z) * 0.5, spanX = Math.abs(b.x - a.x);
    const score =
      role === 'hood' ? -midZ + spanX * 0.25 :
      role === 'tailgate' ? -midY + spanX * 0.25 :
      role === 'trunk' ? midZ + midY * 0.5 : midZ;
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  }
  return bestIdx;
}

function attachPanel(
  chassis: THREE.Group, nodeName: string, role: VehicleSemanticRole, hingeEdgeIndex: number | null,
  worldPts: THREE.Vector3[], worldGeo: THREE.BufferGeometry, mat: THREE.Material, hintOut: THREE.Vector3,
  joints: KhrJointSpec[], pivotsByName: Map<string, THREE.Group>
): void {
  if (hingeEdgeIndex !== null && worldPts.length >= 3) {
    const i0 = pickHingeEdgeIndex(worldPts, role, hingeEdgeIndex), i1 = (i0 + 1) % worldPts.length;
    const pivotPos = new THREE.Vector3().addVectors(worldPts[i0], worldPts[i1]).multiplyScalar(0.5);
    const axis = new THREE.Vector3().subVectors(worldPts[i1], worldPts[i0]);
    if (axis.lengthSq() < 1e-10) axis.set(0, 1, 0); else axis.normalize();
    const dom = Math.abs(axis.x) >= Math.abs(axis.y) && Math.abs(axis.x) >= Math.abs(axis.z) ? 0 : Math.abs(axis.y) >= Math.abs(axis.z) ? 1 : 2;
    if (axis.getComponent(dom) < 0) axis.negate();

    const centroid = new THREE.Vector3();
    for (const p of worldPts) centroid.add(p);
    centroid.divideScalar(worldPts.length);
    const outDir = hintOut.lengthSq() > 1e-6 ? hintOut.clone().normalize() : centroid.clone().sub(new THREE.Vector3(0, 0.35, 0)).normalize();
    const swing = new THREE.Vector3().crossVectors(axis, centroid.clone().sub(pivotPos)).dot(outDir);
    const maxRad = role === 'hood' || role === 'trunk' ? 0.95 : role === 'tailgate' ? 1.42 : 1.15;

    const localGeo = worldGeo.clone().translate(-pivotPos.x, -pivotPos.y, -pivotPos.z);
    const pivot = new THREE.Group();
    pivot.name = nodeName; pivot.position.copy(pivotPos);
    const mesh = new THREE.Mesh(localGeo, mat); mesh.castShadow = true; mesh.receiveShadow = true;
    pivot.add(mesh); chassis.add(pivot); pivotsByName.set(nodeName, pivot);
    worldGeo.dispose();
    joints.push({
      nodeName, connectedNodeName: 'Chassis', role, kind: 'revolute',
      axis: [r3(axis.x), r3(axis.y), r3(axis.z)],
      limits: swing >= 0 ? [0, maxRad] : [-maxRad, 0], stiffness: 60, damping: 12, massKg: 24, breakawayImpulseNs: 2600,
    });
    return;
  }
  const mesh = new THREE.Mesh(worldGeo, mat);
  mesh.name = nodeName; mesh.castShadow = true; mesh.receiveShadow = true;
  chassis.add(mesh);
}

/**
 * Compiles a traced paper-shell vehicle into a complete drivable `BuiltVehicleRig`
 * with underbody spine, 4 12-gon wheel pucks, compound KHR colliders, and shell inertia.
 */
export function compileTracedShellToVehicleRig(
  state: TraceShellState,
  guideBoundsSizeM?: [number, number, number] | null
): BuiltVehicleRig {
  const { root, joints } = compileTracedShellGroup(state);
  const chassisGroup = (root.getObjectByName('Chassis') as THREE.Group | undefined) ?? root;
  const partsByName = new Map<string, THREE.Object3D>();
  const jointByNode = new Map(joints.map((j) => [j.nodeName, j]));
  const massItems: PartMassItem[] = [];

  root.updateMatrixWorld(true);
  const shellBox = new THREE.Box3().setFromObject(chassisGroup);
  const mBox = new THREE.Box3();
  const mc = new THREE.Vector3();
  const ms = new THREE.Vector3();

  for (const child of chassisGroup.children) {
    partsByName.set(child.name, child);
    mBox.setFromObject(child);
    if (mBox.isEmpty()) continue;
    mBox.getCenter(mc);
    mBox.getSize(ms);
    const isJointed = jointByNode.has(child.name);
    const sx = Math.max(0.06, ms.x), sy = Math.max(0.06, ms.y), sz = Math.max(0.06, ms.z);
    const massKg = isJointed ? (jointByNode.get(child.name)?.massKg ?? 24) : Math.max(22, sx * sy * sz * 175);
    massItems.push({ massKg, center: [mc.x, mc.y, mc.z], articulated: isJointed });
  }

  const W = Math.max(1.4, guideBoundsSizeM?.[0] ?? (shellBox.isEmpty() ? 1.78 : shellBox.max.x - shellBox.min.x));
  const H = Math.max(1.1, guideBoundsSizeM?.[1] ?? (shellBox.isEmpty() ? 1.48 : shellBox.max.y));
  const L = Math.max(2.8, guideBoundsSizeM?.[2] ?? (shellBox.isEmpty() ? 4.45 : shellBox.max.z - shellBox.min.z));
  const halfW = W * 0.5;
  const wheelR = THREE.MathUtils.clamp(L * 0.08, 0.28, 0.44);
  const wheelW = THREE.MathUtils.clamp(wheelR * 0.66, 0.18, 0.3);
  const floorY = Math.max(wheelR * 0.76, 0.26);

  // Add structural underbody spine so traced shells have a solid floorplate
  const spineLen = L * 0.78;
  const spineW = Math.max(0.45, W - wheelW * 2 - 0.24);
  const spineMat = new THREE.MeshStandardMaterial({ name: 'Traced_Floor_Mat', color: 0x262930, roughness: 0.65, metalness: 0.15, flatShading: true });
  const spine = new THREE.Mesh(new THREE.BoxGeometry(spineW, 0.07, spineLen), spineMat);
  spine.name = 'chassis_floorplate';
  spine.position.set(0, floorY, 0);
  spine.castShadow = true;
  spine.receiveShadow = true;
  chassisGroup.add(spine);
  partsByName.set(spine.name, spine);
  massItems.push({ massKg: 480, center: [0, floorY, 0], articulated: false });

  const puckSpec = { ...DEFAULT_WHEEL_PUCK, radius: wheelR, width: wheelW };
  const travel = 0.34;
  const sag = 0.11;
  const axlesZ = [L * 0.31, -L * 0.3];
  const wheels: EcctrlWheelMeta[] = [];

  for (let a = 0; a < 2; a++) {
    const isFront = a === 0;
    const az = axlesZ[a];
    for (const s of [1, -1] as const) {
      const wName = `wheel_${isFront ? 'f' : 'r'}${s > 0 ? 'l' : 'r'}`;
      const wx = s * (halfW - wheelW * 0.44);
      const wg = buildWheelPuckGroup(puckSpec, s, wName, true);
      wg.position.set(wx, wheelR, az);
      root.add(wg);
      partsByName.set(wName, wg);
      wheels.push({
        name: wName,
        position: [r3(wx), r3(wheelR), r3(az)],
        radius: r3(wheelR),
        width: r3(wheelW),
        travel,
        sag,
        steer: isFront,
        drive: true,
        brake: true,
        driveTorqueWeight: isFront ? 0.72 : 1.28,
        tireGripFactor: 1.48,
      });
    }
  }

  // Attach twin aft jet booster bells so traced airframes fly immediately on the Test Range!
  const thrusters: EcctrlPropellerMeta[] = [];
  const bellMat = new THREE.MeshStandardMaterial({ name: 'Traced_Bell_Mat', color: 0xf97316, roughness: 0.4, metalness: 0.6, flatShading: true });
  for (const s of [1, -1] as const) {
    const bName = s > 0 ? 'traced_jet_l' : 'traced_jet_r';
    const bx = s * Math.min(0.45, halfW * 0.35);
    const by = floorY + H * 0.25;
    const bz = -L * 0.46;
    const bellGeo = new THREE.CylinderGeometry(0.14, 0.24, 0.42, 10).toNonIndexed();
    bellGeo.computeVertexNormals();
    const bellMesh = new THREE.Mesh(bellGeo, bellMat);
    bellMesh.name = bName;
    bellMesh.position.set(bx, by, bz);
    bellMesh.rotation.set(Math.PI / 2, 0, 0);
    chassisGroup.add(bellMesh);
    partsByName.set(bName, bellMesh);
    thrusters.push({
      name: bName,
      position: [r3(bx), r3(by), r3(bz)],
      rotation: [r3(Math.PI / 2), 0, 0],
      maxThrust: 6800,
      torqueRatio: 0,
      invertThrust: false,
      invertTorque: false,
      spinVisual: false,
      boostMultiplier: 1.6,
      roleTag: 'booster',
    });
  }

  const chassisColliders = buildCompoundCollidersFromObject(
    chassisGroup,
    wheelR,
    (obj) => obj !== chassisGroup && jointByNode.has(obj.name)
  );
  const mass = computeCompositeMass(massItems);
  const aeroCenter: [number, number, number] = [0, r3((H + floorY) * 0.5), -0.18];

  return {
    root,
    chassisGroup,
    partsByName,
    joints,
    wheels,
    thrusters,
    mass,
    engineHp: Math.max(240, Math.round(mass.totalMassKg * 0.3)),
    chassisBoxSize: [r3(W * 0.86), r3(Math.max(0.4, H - floorY)), r3(L * 0.9)],
    chassisBoxCenter: [0, r3((H + floorY) * 0.5), 0],
    chassisColliders,
    aeroCenter,
    flightTune: {
      controlMode: 'FLIGHT',
      wingArea: r3(Math.max(14, W * L * 0.42)),
      liftSlope: 5.2,
      zeroLiftDrag: 0.024,
      stallAngle: 0.35,
      airDensity: 1.225,
      aeroCenterOffset: aeroCenter,
      maxPitchRate: 2.2,
      maxRollRate: 3.0,
      maxYawRate: 1.5,
      rateP: 5.5,
      controlAuthorityTorque: 1.25,
      baseControlTorque: 0.45,
    },
    ikDots: [],
    dispose: () => disposeObjectTree(root),
  };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
