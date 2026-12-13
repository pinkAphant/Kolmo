import * as THREE from 'three';
import {
  buildLoftedSolid,
  evaluateNaca4,
  makeChamferBox,
  makeLathe,
  makeSweptTube,
  type Vec2,
  type Vec3,
} from '../cad/index.ts';
import { qMm } from './cadLoft.ts';

export { evaluateNaca4, qMm };

export interface TransformOpts {
  pos?: Vec3;
  rot?: Vec3;
}

const AIRCRAFT_CAD_OPTS = {
  snapToLattice: false,
  flatShading: true,
  uvTileM: 1 / 0.65,
  edgeInkDeg: 23,
  forceBoxUVs: true,
} as const;

function applyTransformOpts(mesh: THREE.Mesh, opts?: TransformOpts): THREE.Mesh {
  if (opts?.pos) {
    mesh.position.set(qMm(opts.pos[0]), qMm(opts.pos[1]), qMm(opts.pos[2]));
  }
  if (opts?.rot) {
    mesh.rotation.set(opts.rot[0], opts.rot[1], opts.rot[2]);
  }
  return mesh;
}

function wrapCadMesh(name: string, geo: THREE.BufferGeometry, mat: THREE.Material, opts?: TransformOpts): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return applyTransformOpts(mesh, opts);
}

export function loftClosedSectionRings(
  name: string,
  ringsInput: readonly (readonly Vec3[])[],
  mat: THREE.Material,
  opts?: TransformOpts & { capStart?: boolean; capEnd?: boolean }
): THREE.Mesh {
  const rings: Vec3[][] = ringsInput.map((r) => r.map((p) => [qMm(p[0]), qMm(p[1]), qMm(p[2])] as Vec3));
  const geo = buildLoftedSolid(rings, {
    ...AIRCRAFT_CAD_OPTS,
    capStart: opts?.capStart,
    capEnd: opts?.capEnd,
  });
  return wrapCadMesh(name, geo, mat, opts);
}

export function revolveProfile(
  name: string,
  profileRY: readonly [number, number][],
  segments: number,
  mat: THREE.Material,
  opts?: TransformOpts & { rotateX?: number; rotateZ?: number }
): THREE.Mesh {
  const closedProfile: Vec2[] = profileRY.map(([r, y]) => [Math.max(0, qMm(r)), qMm(y)]);
  if (closedProfile.length >= 3) {
    const first = closedProfile[0]!;
    const last = closedProfile[closedProfile.length - 1]!;
    const isAnnular = first[0] > 1e-4 && last[0] > 1e-4;
    const isClosed = Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-4;
    if (isAnnular && !isClosed) {
      closedProfile.push([first[0], first[1]]);
    }
  }

  const rotate: Vec3 | undefined =
    opts?.rotateX || opts?.rotateZ ? [opts.rotateX ?? 0, 0, opts.rotateZ ?? 0] : undefined;
  const geo = makeLathe(closedProfile, Math.max(6, Math.round(segments)), {
    ...AIRCRAFT_CAD_OPTS,
    ...(rotate ? { rotate } : {}),
  });
  return wrapCadMesh(name, geo, mat, opts);
}

export function sweepTube(
  name: string,
  pathPts: readonly Vec3[],
  radius: number,
  tubularSegments: number,
  radialSegments: number,
  mat: THREE.Material,
  opts?: TransformOpts
): THREE.Mesh {
  const snappedPts: Vec3[] = pathPts.map((p) => [qMm(p[0]), qMm(p[1]), qMm(p[2])]);
  const geo = makeSweptTube(snappedPts, Math.max(0.004, radius), {
    tubularSegments: Math.max(2, Math.round(tubularSegments)),
    radialSegments: Math.max(5, Math.round(radialSegments)),
    closed: false,
    cad: AIRCRAFT_CAD_OPTS,
  });
  return wrapCadMesh(name, geo, mat, opts);
}

export function buildChamferBox(
  name: string,
  size: Vec3,
  chamfer: number,
  mat: THREE.Material,
  opts?: TransformOpts
): THREE.Mesh {
  const safeSize: Vec3 = [
    Math.max(0.01, size[0]),
    Math.max(0.01, size[1]),
    Math.max(0.01, size[2]),
  ];
  const geo = makeChamferBox(safeSize, Math.max(0.001, chamfer), AIRCRAFT_CAD_OPTS);
  return wrapCadMesh(name, geo, mat, opts);
}
