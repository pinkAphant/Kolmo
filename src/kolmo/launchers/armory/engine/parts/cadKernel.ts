import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type CustomCadPartSpec } from '../../types/physicsSchema.js';
import { type ArmoryMaterials } from '../materials.js';

export type UvTrimBand = 0 | 1 | 2 | 3;

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _fn = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _upY = new THREE.Vector3(0, 1, 0);

function pingPong01(val: number): number {
  const m = ((val % 2) + 2) % 2;
  return m <= 1 ? m : 2 - m;
}

/**
 * Sanitizes triangles, emits exact per-triangle flat CAD face normals (zero smoothing),
 * analytical orthogonal tangents, and metric trim-sheet UVs.
 */
export function sanitizeAndBoxProjectGeometry(
  rawGeo: THREE.BufferGeometry,
  uvScalePerMeter = 8.0,
  uvBand: UvTrimBand = 3,
  preserveExistingUvs = false
): THREE.BufferGeometry {
  const nonIdx = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();
  const posAttr = nonIdx.attributes.position as THREE.BufferAttribute;
  const existingUv = preserveExistingUvs
    ? (nonIdx.attributes.uv as THREE.BufferAttribute | undefined)
    : undefined;
  const triCount = Math.floor(posAttr.count / 3);

  const vMin = uvBand * 0.25 + 0.015;
  const vSpan = 0.22;

  const validPositions: number[] = [];
  const validNormals: number[] = [];
  const validTangents: number[] = [];
  const validUvs: number[] = [];

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    _vA.fromBufferAttribute(posAttr, i0);
    _vB.fromBufferAttribute(posAttr, i0 + 1);
    _vC.fromBufferAttribute(posAttr, i0 + 2);

    if (
      !Number.isFinite(_vA.x) ||
      !Number.isFinite(_vA.y) ||
      !Number.isFinite(_vA.z) ||
      !Number.isFinite(_vB.x) ||
      !Number.isFinite(_vB.y) ||
      !Number.isFinite(_vB.z) ||
      !Number.isFinite(_vC.x) ||
      !Number.isFinite(_vC.y) ||
      !Number.isFinite(_vC.z)
    ) {
      continue;
    }

    _e1.subVectors(_vB, _vA);
    _e2.subVectors(_vC, _vA);
    _fn.crossVectors(_e1, _e2);
    const area2 = _fn.length();
    if (area2 < 1e-10) {
      continue;
    }

    _fn.divideScalar(area2);

    const ax = Math.abs(_fn.x);
    const ay = Math.abs(_fn.y);
    const az = Math.abs(_fn.z);

    if (ax >= ay && ax >= az) {
      _tan.set(0, 0, 1);
    } else if (ay >= ax && ay >= az) {
      _tan.set(0, 0, 1);
    } else {
      _tan.set(1, 0, 0);
    }
    _tan.addScaledVector(_fn, -_tan.dot(_fn));
    const tanLen = _tan.length();
    if (tanLen > 1e-5) {
      _tan.divideScalar(tanLen);
    } else {
      _tan.set(1, 0, 0);
    }

    const verts = [_vA, _vB, _vC];
    for (let v = 0; v < 3; v++) {
      const p = verts[v];
      validPositions.push(p.x, p.y, p.z);
      validNormals.push(_fn.x, _fn.y, _fn.z);
      validTangents.push(_tan.x, _tan.y, _tan.z, 1.0);

      if (existingUv) {
        validUvs.push(existingUv.getX(i0 + v), existingUv.getY(i0 + v));
      } else {
        let rawU = 0;
        let rawV = 0;
        if (ax >= ay && ax >= az) {
          rawU = p.z * uvScalePerMeter;
          rawV = p.y * uvScalePerMeter;
        } else if (ay >= ax && ay >= az) {
          rawU = p.z * uvScalePerMeter;
          rawV = p.x * uvScalePerMeter;
        } else {
          rawU = p.x * uvScalePerMeter;
          rawV = p.y * uvScalePerMeter;
        }
        const mappedV = vMin + pingPong01(rawV) * vSpan;
        validUvs.push(rawU, mappedV);
      }
    }
  }

  nonIdx.dispose();

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(validPositions, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(validNormals, 3));
  out.setAttribute('tangent', new THREE.Float32BufferAttribute(validTangents, 4));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(validUvs, 2));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

export function projectPrimitive(
  rawGeo: THREE.BufferGeometry,
  uvBand: UvTrimBand = 3,
  uvScalePerMeter = 9.0
): THREE.BufferGeometry {
  const clean = sanitizeAndBoxProjectGeometry(rawGeo, uvScalePerMeter, uvBand, false);
  clean.userData.trimProjected = true;
  rawGeo.dispose();
  return clean;
}

export function mergeClean(
  geometries: THREE.BufferGeometry[],
  defaultBand: UvTrimBand = 3,
  uvScalePerMeter = 8.0
): THREE.BufferGeometry {
  const prepped = geometries.map((raw) => {
    if (raw.userData.trimProjected) {
      return raw.index ? raw.toNonIndexed() : raw.clone();
    }
    return sanitizeAndBoxProjectGeometry(raw, uvScalePerMeter, defaultBand, false);
  });
  const merged = mergeGeometries(prepped, false);
  prepped.forEach((g) => g.dispose());
  geometries.forEach((g) => g.dispose());
  if (!merged) {
    throw new Error('mergeGeometries failed to merge procedural CAD parts');
  }
  const clean = sanitizeAndBoxProjectGeometry(merged, uvScalePerMeter, defaultBand, true);
  clean.userData.trimProjected = true;
  merged.dispose();
  return clean;
}

export function extrudeSideProfile(
  pointsZY: [number, number][],
  widthX: number,
  bevel = 0,
  holesZY: [number, number][][] = [],
  uvBand: UvTrimBand = 3
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  pointsZY.forEach(([z, y], idx) => {
    if (idx === 0) shape.moveTo(z, y);
    else shape.lineTo(z, y);
  });
  shape.closePath();

  for (const holePts of holesZY) {
    if (holePts.length < 3) continue;
    const hole = new THREE.Path();
    holePts.forEach(([z, y], idx) => {
      if (idx === 0) hole.moveTo(z, y);
      else hole.lineTo(z, y);
    });
    hole.closePath();
    shape.holes.push(hole);
  }

  const useBevel = bevel > 0.0004;
  const b = useBevel ? Math.min(bevel, widthX * 0.24) : 0;
  const depth = Math.max(0.0008, widthX - b * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    curveSegments: 6,
    bevelEnabled: useBevel,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 1,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.rotateY(-Math.PI / 2);
  const clean = sanitizeAndBoxProjectGeometry(geo, 9.0, uvBand, false);
  clean.userData.trimProjected = true;
  geo.dispose();
  return clean;
}

export interface CircularHole2D {
  kind: 'circle';
  cx: number;
  cy: number;
  r: number;
  segments?: number;
}

export interface PolygonHole2D {
  kind: 'poly';
  points: [number, number][];
}

export type Hole2D = CircularHole2D | PolygonHole2D;

export function extrudeFrontProfile(
  pointsXY: [number, number][],
  lengthZ: number,
  bevel = 0,
  holesXY: Hole2D[] = [],
  uvBand: UvTrimBand = 3
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  pointsXY.forEach(([x, y], idx) => {
    if (idx === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();

  for (const h of holesXY) {
    const path = new THREE.Path();
    if (h.kind === 'circle') {
      const segs = Math.min(14, Math.max(6, h.segments ?? 12));
      for (let i = 0; i < segs; i++) {
        const a = -(i / segs) * Math.PI * 2;
        const px = h.cx + Math.cos(a) * h.r;
        const py = h.cy + Math.sin(a) * h.r;
        if (i === 0) path.moveTo(px, py);
        else path.lineTo(px, py);
      }
      path.closePath();
    } else {
      h.points.forEach(([x, y], idx) => {
        if (idx === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      });
      path.closePath();
    }
    shape.holes.push(path);
  }

  const useBevel = bevel > 0.0004;
  const b = useBevel ? Math.min(bevel, lengthZ * 0.2) : 0;
  const depth = Math.max(0.0008, lengthZ - b * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    curveSegments: 6,
    bevelEnabled: useBevel,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 1,
  });
  geo.translate(0, 0, -depth * 0.5);
  const clean = sanitizeAndBoxProjectGeometry(geo, 9.0, uvBand, false);
  clean.userData.trimProjected = true;
  geo.dispose();
  return clean;
}

export function buildSafeLathe(
  pointsRY: [number, number][],
  radialSegments = 12,
  alignZ = false,
  uvBand: UvTrimBand = 3,
  uvScalePerMeter = 9.0
): THREE.BufferGeometry {
  const firstY = pointsRY[0][1];
  const lastY = pointsRY[pointsRY.length - 1][1];
  let ordered = pointsRY;
  const isSimpleOuter = pointsRY.every((p, i) => i === 0 || p[1] <= pointsRY[i - 1][1] + 1e-6);
  if (isSimpleOuter && firstY > lastY) {
    ordered = [...pointsRY].reverse();
  }

  const vecs = ordered.map(([r, y]) => new THREE.Vector2(Math.max(0.00005, r), y));
  const geo = new THREE.LatheGeometry(vecs, radialSegments);
  if (alignZ) {
    geo.rotateX(Math.PI / 2);
  }
  const clean = sanitizeAndBoxProjectGeometry(geo, uvScalePerMeter, uvBand, false);
  clean.userData.trimProjected = true;
  geo.dispose();
  return clean;
}

export function buildHollowTubeZ(
  outerRadius: number,
  innerRadius: number,
  zStart: number,
  zEnd: number,
  radialSegments = 12,
  frontCrownBevel = 0,
  uvBand: UvTrimBand = 3
): THREE.BufferGeometry {
  const segs = Math.min(18, Math.max(6, radialSegments));
  const ir = Math.min(innerRadius, outerRadius - 0.0006);
  const cb =
    frontCrownBevel > 0.0003
      ? Math.min(frontCrownBevel, (outerRadius - ir) * 0.45, Math.abs(zEnd - zStart) * 0.15)
      : 0;
  const pts: [number, number][] =
    cb > 0
      ? [
          [ir, zStart],
          [outerRadius, zStart],
          [outerRadius, zEnd - cb],
          [outerRadius - cb, zEnd],
          [ir, zEnd],
          [ir, zStart],
        ]
      : [
          [ir, zStart],
          [outerRadius, zStart],
          [outerRadius, zEnd],
          [ir, zEnd],
          [ir, zStart],
        ];
  const vecs = pts.map(([r, z]) => new THREE.Vector2(r, z));
  const geo = new THREE.LatheGeometry(vecs, segs);
  geo.rotateX(Math.PI / 2);
  const clean = sanitizeAndBoxProjectGeometry(geo, 8.0, uvBand, false);
  clean.userData.trimProjected = true;
  geo.dispose();
  return clean;
}

/**
 * Builds an exact point-to-point tapered strut from `p0` (radius `r0`) to `p1` (radius `r1`).
 * Guarantees zero floating gaps regardless of angle.
 */
export function buildStrutBetween(
  p0: [number, number, number],
  p1: [number, number, number],
  r0: number,
  r1: number,
  radialSegments = 12,
  uvBand: UvTrimBand = 3
): THREE.BufferGeometry {
  _vA.set(p0[0], p0[1], p0[2]);
  _vB.set(p1[0], p1[1], p1[2]);
  _dir.subVectors(_vB, _vA);
  const len = Math.max(0.0008, _dir.length());
  _dir.divideScalar(len);
  _mid.addVectors(_vA, _vB).multiplyScalar(0.5);
  _quat.setFromUnitVectors(_upY, _dir);

  const geo = new THREE.CylinderGeometry(r1, r0, len, radialSegments, 1, false);
  geo.applyQuaternion(_quat);
  geo.translate(_mid.x, _mid.y, _mid.z);
  const clean = sanitizeAndBoxProjectGeometry(geo, 9.0, uvBand, false);
  clean.userData.trimProjected = true;
  geo.dispose();
  return clean;
}

/**
 * Builds a lathe-turned teardrop/spherical bolt knob centered at `tipPos` and sleeved
 * back along `-axisFromRootToTip` so it welds onto a handle stem with zero gap.
 */
export function buildTurnedKnobAt(
  rootPos: [number, number, number],
  tipPos: [number, number, number],
  radius: number,
  neckRadius: number,
  radialSegments = 12,
  uvBand: UvTrimBand = 3
): THREE.BufferGeometry {
  _vA.set(rootPos[0], rootPos[1], rootPos[2]);
  _vB.set(tipPos[0], tipPos[1], tipPos[2]);
  _dir.subVectors(_vB, _vA).normalize();
  _quat.setFromUnitVectors(_upY, _dir);

  const pts = [
    new THREE.Vector2(0.0001, -radius * 1.35),
    new THREE.Vector2(neckRadius * 1.12, -radius * 1.35),
    new THREE.Vector2(neckRadius * 1.18, -radius * 0.82),
    new THREE.Vector2(radius * 0.76, -radius * 0.52),
    new THREE.Vector2(radius * 0.98, -radius * 0.14),
    new THREE.Vector2(radius, radius * 0.22),
    new THREE.Vector2(radius * 0.84, radius * 0.62),
    new THREE.Vector2(radius * 0.48, radius * 0.88),
    new THREE.Vector2(0.0001, radius * 0.96),
  ];
  const geo = new THREE.LatheGeometry(pts, radialSegments);
  geo.applyQuaternion(_quat);
  geo.translate(_vB.x, _vB.y, _vB.z);
  const clean = sanitizeAndBoxProjectGeometry(geo, 9.0, uvBand, false);
  clean.userData.trimProjected = true;
  geo.dispose();
  return clean;
}

export function buildHelicalSpringZ(
  coilRadius: number,
  _wireRadius: number,
  lengthZ: number,
  turns = 12
): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(coilRadius, coilRadius, lengthZ, 8, 1, false);
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, lengthZ * 0.5);
  const clean = sanitizeAndBoxProjectGeometry(
    geo,
    Math.max(8, (turns / Math.max(0.02, lengthZ)) * 0.35),
    0,
    false
  );
  clean.userData.trimProjected = true;
  geo.dispose();
  return clean;
}

export function buildCustomCadPartGroup(
  spec: CustomCadPartSpec,
  mats: ArmoryMaterials
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'CustomCadPart';
  group.userData.customCadId = spec.id;
  group.userData.customCadMode = spec.mode;

  if (spec.outerZY.length < 3) {
    return group;
  }

  const validHoles = spec.holesZY.filter((h) => h.length >= 3);
  const uvBand: UvTrimBand = spec.materialKey === 'polymerGrip' ? 2 : 3;
  const geo = extrudeSideProfile(
    spec.outerZY,
    Math.max(0.002, spec.widthX),
    Math.max(0, spec.bevel),
    validHoles,
    uvBand
  );

  const matMap: Record<CustomCadPartSpec['materialKey'], THREE.MeshStandardMaterial> = {
    slideSteel: mats.slideSteel,
    receiverShell: mats.receiverShell,
    darkGunmetal: mats.darkGunmetal,
    polymerGrip: mats.polymerGrip,
    machinedRail: mats.machinedRail,
    internalMechanism: mats.internalMechanism,
  };

  const mesh = new THREE.Mesh(geo, matMap[spec.materialKey] ?? mats.slideSteel);
  mesh.name = spec.name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'Custom_Extruded_CAD';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);

  return group;
}
