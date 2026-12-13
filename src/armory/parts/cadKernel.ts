import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  createShapeFromContours2D,
  ellipseProfile,
  ensureOutwardWinding,
  makeChamferBox,
  makeLathe,
  makeTaperedStrut,
  type HoleSpec2D,
  type Vec2,
} from "../../cad/index.ts";
import type { CustomCadPartSpec } from "../physicsSchema.ts";
import type { ArmoryMaterials } from "../materials.ts";

export type UvTrimBand = 0 | 1 | 2 | 3;

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _fn = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _upY = new THREE.Vector3(0, 1, 0);

function pingPong01(val: number): number {
  const m = ((val % 2) + 2) % 2;
  return m <= 1 ? m : 2 - m;
}

/**
 * Sanitizes triangles, emits exact per-triangle flat CAD face normals (zero smoothing),
 * analytical orthogonal tangents, and metric 4-band trim-sheet UVs.
 */
export function sanitizeAndBoxProjectGeometry(
  rawGeo: THREE.BufferGeometry,
  uvScalePerMeter = 8.0,
  uvBand: UvTrimBand = 3,
  preserveExistingUvs = false,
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
      const p = verts[v]!;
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
  out.setAttribute("position", new THREE.Float32BufferAttribute(validPositions, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(validNormals, 3));
  out.setAttribute("tangent", new THREE.Float32BufferAttribute(validTangents, 4));
  out.setAttribute("uv", new THREE.Float32BufferAttribute(validUvs, 2));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

export function projectPrimitive(
  rawGeo: THREE.BufferGeometry,
  uvBand: UvTrimBand = 3,
  uvScalePerMeter = 9.0,
): THREE.BufferGeometry {
  const clean = sanitizeAndBoxProjectGeometry(rawGeo, uvScalePerMeter, uvBand, false);
  clean.userData.trimProjected = true;
  rawGeo.dispose();
  return clean;
}

/**
 * Builds a watertight chamfered CAD block via shared `src/cad/makeChamferBox` (no lattice snap)
 * and projects it onto the requested armory trim-sheet UV band.
 */
export function buildMachinedBlock(
  widthX: number,
  heightY: number,
  depthZ: number,
  bevelM?: number,
  uvBand: UvTrimBand = 3,
  uvScalePerMeter = 9.0,
): THREE.BufferGeometry {
  const minDim = Math.min(widthX, heightY, depthZ);
  const b = bevelM ?? Math.min(0.0006, minDim * 0.14);
  const raw = makeChamferBox([widthX, heightY, depthZ], b, { snapToLattice: false });
  return projectPrimitive(raw, uvBand, uvScalePerMeter);
}

export function mergeClean(
  geometries: THREE.BufferGeometry[],
  defaultBand: UvTrimBand = 3,
  uvScalePerMeter = 8.0,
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
    throw new Error("mergeGeometries failed to merge procedural CAD parts");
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
  uvBand: UvTrimBand = 3,
): THREE.BufferGeometry {
  const validHoles = holesZY.filter((h) => h.length >= 3);
  const shape = createShapeFromContours2D(pointsZY, validHoles);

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
  ensureOutwardWinding(geo);
  return projectPrimitive(geo, uvBand, 9.0);
}

export interface CircularHole2D {
  kind: "circle";
  cx: number;
  cy: number;
  r: number;
  segments?: number;
}

export interface PolygonHole2D {
  kind: "poly";
  points: [number, number][];
}

export type Hole2D = CircularHole2D | PolygonHole2D;

export function extrudeFrontProfile(
  pointsXY: [number, number][],
  lengthZ: number,
  bevel = 0,
  holesXY: Hole2D[] = [],
  uvBand: UvTrimBand = 3,
): THREE.BufferGeometry {
  const mappedHoles: HoleSpec2D[] = holesXY.map((h) =>
    h.kind === "circle"
      ? {
          kind: "polygon",
          points: ellipseProfile(
            h.r,
            h.r,
            [h.cx, h.cy],
            Math.min(14, Math.max(6, h.segments ?? 12)),
          ),
        }
      : { kind: "polygon", points: h.points },
  );
  const shape = createShapeFromContours2D(pointsXY, mappedHoles);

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
  ensureOutwardWinding(geo);
  return projectPrimitive(geo, uvBand, 9.0);
}

function closeLatheProfileForSolid(pointsRY: readonly [number, number][]): Vec2[] {
  if (pointsRY.length < 2) return pointsRY.map(([r, y]) => [Math.max(0, r), y]);
  const first = pointsRY[0]!;
  const last = pointsRY[pointsRY.length - 1]!;
  const isSimpleDescending = pointsRY.every((p, i) => i === 0 || p[1] <= pointsRY[i - 1]![1] + 1e-6);
  const ordered: [number, number][] =
    isSimpleDescending && first[1] > last[1]
      ? [...pointsRY].reverse().map(([r, y]) => [r <= 0.00015 ? 0 : r, y])
      : pointsRY.map(([r, y]) => [r <= 0.00015 ? 0 : r, y]);

  const head = ordered[0]!;
  const tail = ordered[ordered.length - 1]!;
  const distEnds = Math.hypot(head[0] - tail[0], head[1] - tail[1]);
  if (distEnds <= 1e-5 || (head[0] <= 1e-5 && tail[0] <= 1e-5)) {
    return ordered;
  }

  const out: [number, number][] = [...ordered];
  if (head[0] > 1e-5 && tail[0] <= 1e-5) {
    out.unshift([0, head[1]]);
  } else if (head[0] <= 1e-5 && tail[0] > 1e-5) {
    out.push([0, tail[1]]);
  } else {
    // Open annular sleeve/shroud: close cleanly back along inner bore to first point
    out.push([head[0], head[1]]);
  }
  return out;
}

/**
 * Revolved axisymmetric CAD solid built via shared `src/cad/makeLathe` (exact outward winding,
 * watertight closed loop, zero lattice distortion) with trim-sheet projection.
 */
export function buildSafeLathe(
  pointsRY: [number, number][],
  radialSegments = 12,
  alignZ = false,
  uvBand: UvTrimBand = 3,
  uvScalePerMeter = 9.0,
): THREE.BufferGeometry {
  const closedProfile = closeLatheProfileForSolid(pointsRY);
  const segs = Math.max(4, Math.round(radialSegments));
  const raw = makeLathe(closedProfile, segs, {
    snapToLattice: false,
    rotate: alignZ ? [Math.PI / 2, 0, 0] : undefined,
  });
  return projectPrimitive(raw, uvBand, uvScalePerMeter);
}

/**
 * Watertight hollow bore tube along `+Z` with optional front crown bevel, built via `src/cad/makeLathe`.
 */
export function buildHollowTubeZ(
  outerRadius: number,
  innerRadius: number,
  zStart: number,
  zEnd: number,
  radialSegments = 12,
  frontCrownBevel = 0,
  uvBand: UvTrimBand = 3,
): THREE.BufferGeometry {
  const segs = Math.min(18, Math.max(6, radialSegments));
  const ir = Math.min(innerRadius, outerRadius - 0.0006);
  const cb =
    frontCrownBevel > 0.0003
      ? Math.min(frontCrownBevel, (outerRadius - ir) * 0.45, Math.abs(zEnd - zStart) * 0.15)
      : 0;
  const pts: Vec2[] =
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
  const raw = makeLathe(pts, segs, {
    snapToLattice: false,
    rotate: [Math.PI / 2, 0, 0],
  });
  return projectPrimitive(raw, uvBand, 8.0);
}

/**
 * Point-to-point tapered CAD strut delegating directly to `src/cad/makeTaperedStrut`.
 */
export function buildStrutBetween(
  p0: [number, number, number],
  p1: [number, number, number],
  r0: number,
  r1: number,
  radialSegments = 12,
  uvBand: UvTrimBand = 3,
): THREE.BufferGeometry {
  const raw = makeTaperedStrut(p0, p1, r0, r1, radialSegments, { snapToLattice: false });
  return projectPrimitive(raw, uvBand, 9.0);
}

/**
 * Lathe-turned teardrop/spherical bolt knob sleeved onto a handle stem via `src/cad/makeLathe`.
 */
export function buildTurnedKnobAt(
  rootPos: [number, number, number],
  tipPos: [number, number, number],
  radius: number,
  neckRadius: number,
  radialSegments = 12,
  uvBand: UvTrimBand = 3,
): THREE.BufferGeometry {
  _vA.set(rootPos[0], rootPos[1], rootPos[2]);
  _vB.set(tipPos[0], tipPos[1], tipPos[2]);
  _dir.subVectors(_vB, _vA).normalize();
  _quat.setFromUnitVectors(_upY, _dir);

  const pts: Vec2[] = [
    [0, -radius * 1.35],
    [neckRadius * 1.12, -radius * 1.35],
    [neckRadius * 1.18, -radius * 0.82],
    [radius * 0.76, -radius * 0.52],
    [radius * 0.98, -radius * 0.14],
    [radius, radius * 0.22],
    [radius * 0.84, radius * 0.62],
    [radius * 0.48, radius * 0.88],
    [0, radius * 0.96],
  ];
  const raw = makeLathe(pts, radialSegments, { snapToLattice: false });
  raw.applyQuaternion(_quat);
  raw.translate(_vB.x, _vB.y, _vB.z);
  return projectPrimitive(raw, uvBand, 9.0);
}

export function buildHelicalSpringZ(
  coilRadius: number,
  _wireRadius: number,
  lengthZ: number,
  turns = 12,
): THREE.BufferGeometry {
  const raw = makeTaperedStrut(
    [0, 0, 0],
    [0, 0, lengthZ],
    coilRadius,
    coilRadius,
    8,
    { snapToLattice: false },
  );
  return projectPrimitive(
    raw,
    0,
    Math.max(8, (turns / Math.max(0.02, lengthZ)) * 0.35),
  );
}

export function buildCustomCadPartGroup(
  spec: CustomCadPartSpec,
  mats: ArmoryMaterials,
): THREE.Group {
  const group = new THREE.Group();
  group.name = "CustomCadPart";
  group.userData.customCadId = spec.id;
  group.userData.customCadMode = spec.mode;

  if (spec.outerZY.length < 3) {
    return group;
  }

  const validHoles = spec.holesZY.filter((h) => h.length >= 3);
  const uvBand: UvTrimBand = spec.materialKey === "polymerGrip" ? 2 : 3;
  const geo = extrudeSideProfile(
    spec.outerZY,
    Math.max(0.002, spec.widthX),
    Math.max(0, spec.bevel),
    validHoles,
    uvBand,
  );

  const matMap: Record<CustomCadPartSpec["materialKey"], THREE.MeshStandardMaterial> = {
    slideSteel: mats.slideSteel,
    receiverShell: mats.receiverShell,
    darkGunmetal: mats.darkGunmetal,
    polymerGrip: mats.polymerGrip,
    machinedRail: mats.machinedRail,
    internalMechanism: mats.internalMechanism,
  };

  const mesh = new THREE.Mesh(geo, matMap[spec.materialKey] ?? mats.slideSteel);
  mesh.name = spec.name.replace(/[^a-zA-Z0-9_-]/g, "_") || "Custom_Extruded_CAD";
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);

  return group;
}
