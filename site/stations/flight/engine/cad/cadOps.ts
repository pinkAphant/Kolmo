import * as THREE from 'three';
import { decorateCadShellGeometry, ensureOutwardWinding, qMm, type MutableVec3, type Vec3 } from '../cadLoft';

export { qMm };

export interface TransformOpts {
  pos?: Vec3;
  rot?: Vec3;
}

function applyTransformOpts(mesh: THREE.Mesh, opts?: TransformOpts): THREE.Mesh {
  if (opts?.pos) {
    mesh.position.set(qMm(opts.pos[0]), qMm(opts.pos[1]), qMm(opts.pos[2]));
  }
  if (opts?.rot) {
    mesh.rotation.set(opts.rot[0], opts.rot[1], opts.rot[2]);
  }
  return mesh;
}

/**
 * Evaluates a NACA 4-digit airfoil section (`m` max camber, `p` camber position, `t` thickness/chord)
 * at normalized chord fraction `u in [0, 1]` (`0` = leading edge, `1` = trailing edge).
 */
export function evaluateNaca4(
  m: number,
  p: number,
  t: number,
  uRaw: number
): { yc: number; dyc: number; yt: number } {
  const u = THREE.MathUtils.clamp(uRaw, 0, 1);
  const yt =
    5 *
    t *
    (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u * u * u - 0.1015 * u * u * u * u);

  if (m <= 1e-6 || p <= 1e-4 || p >= 0.9999) {
    return { yc: 0, dyc: 0, yt };
  }
  if (u < p) {
    const yc = (m / (p * p)) * (2 * p * u - u * u);
    const dyc = ((2 * m) / (p * p)) * (p - u);
    return { yc, dyc, yt };
  }
  const denom = (1 - p) * (1 - p);
  const yc = (m / denom) * (1 - 2 * p + 2 * p * u - u * u);
  const dyc = ((2 * m) / denom) * (p - u);
  return { yc, dyc, yt };
}

/**
 * Lofts a sequence of closed N-vertex cross-section rings into a watertight, outward-wound
 * solid mesh with `1 mm` snapped coordinates and optional end caps (`capStart`, `capEnd`).
 */
export function loftClosedSectionRings(
  name: string,
  ringsInput: readonly (readonly Vec3[])[],
  mat: THREE.Material,
  opts?: TransformOpts & { capStart?: boolean; capEnd?: boolean }
): THREE.Mesh {
  const rings: MutableVec3[][] = ringsInput.map((r) => r.map((p) => [qMm(p[0]), qMm(p[1]), qMm(p[2])]));
  const ringLen = rings[0]?.length ?? 0;
  const positions: number[] = [];

  const pushTri = (a: Vec3, b: Vec3, c: Vec3) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  for (let s = 0; s + 1 < rings.length; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    for (let i = 0; i < ringLen; i++) {
      const j = (i + 1) % ringLen;
      const a = r0[i], b = r0[j], c = r1[j], d = r1[i];
      pushTri(a, b, c);
      pushTri(a, c, d);
    }
  }

  const capRing = (ring: readonly MutableVec3[], reverse: boolean) => {
    if (ringLen < 3) return;
    let cx = 0, cy = 0, cz = 0;
    for (const p of ring) {
      cx += p[0]; cy += p[1]; cz += p[2];
    }
    const center: Vec3 = [qMm(cx / ringLen), qMm(cy / ringLen), qMm(cz / ringLen)];
    for (let i = 0; i < ringLen; i++) {
      const j = (i + 1) % ringLen;
      if (reverse) pushTri(center, ring[j], ring[i]);
      else pushTri(center, ring[i], ring[j]);
    }
  };

  if (opts?.capStart !== false && rings.length > 0) {
    capRing(rings[0], true);
  }
  if (opts?.capEnd !== false && rings.length > 0) {
    capRing(rings[rings.length - 1], false);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  ensureOutwardWinding(geo);
  geo.computeVertexNormals();
  decorateCadShellGeometry(geo, 0.92);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return applyTransformOpts(mesh, opts);
}

/**
 * Revolves an `(r, y)` meridional profile around local `Y` into a strictly outward-wound solid.
 * Automatically normalizes top-to-bottom profiles to bottom-to-top order for `THREE.LatheGeometry`
 * so outer surfaces are never inverted or backface-culled.
 */
export function revolveProfile(
  name: string,
  profileRY: readonly [number, number][],
  segments: number,
  mat: THREE.Material,
  opts?: TransformOpts & { rotateX?: number; rotateZ?: number }
): THREE.Mesh {
  const closedProfile: [number, number][] = profileRY.map(([r, y]) => [Math.max(0, qMm(r)), qMm(y)]);
  if (closedProfile.length >= 3) {
    const first = closedProfile[0];
    const last = closedProfile[closedProfile.length - 1];
    const isAnnular = first[0] > 1e-4 && last[0] > 1e-4;
    const isClosed = Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-4;
    if (isAnnular && !isClosed) {
      closedProfile.push([first[0], first[1]]);
    }
  }

  let signedArea2 = 0;
  for (let i = 0; i + 1 < closedProfile.length; i++) {
    const [r0, y0] = closedProfile[i];
    const [r1, y1] = closedProfile[i + 1];
    signedArea2 += (r0 + r1) * (y1 - y0);
  }
  const ordered = signedArea2 < 0 ? [...closedProfile].reverse() : closedProfile;
  const pts = ordered.map(([r, y]) => new THREE.Vector2(r, y));

  const raw = new THREE.LatheGeometry(pts, Math.max(6, Math.round(segments)));
  if (opts?.rotateX) raw.rotateX(opts.rotateX);
  if (opts?.rotateZ) raw.rotateZ(opts.rotateZ);

  const geo = raw.index ? raw.toNonIndexed() : raw;
  if (raw.index) raw.dispose();

  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(i, qMm(pos.getX(i)), qMm(pos.getY(i)), qMm(pos.getZ(i)));
  }
  ensureOutwardWinding(geo);
  geo.computeVertexNormals();
  decorateCadShellGeometry(geo, 0.92);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return applyTransformOpts(mesh, opts);
}

/**
 * Sweeps a closed circular tube with flat end caps along a 3D Catmull-Rom or polyline path.
 */
export function sweepTube(
  name: string,
  pathPts: readonly Vec3[],
  radius: number,
  tubularSegments: number,
  radialSegments: number,
  mat: THREE.Material,
  opts?: TransformOpts
): THREE.Mesh {
  const vectors = pathPts.map((p) => new THREE.Vector3(qMm(p[0]), qMm(p[1]), qMm(p[2])));
  const curve = new THREE.CatmullRomCurve3(vectors, false, 'catmullrom', 0.25);
  const tSegs = Math.max(2, Math.round(tubularSegments));
  const rSegs = Math.max(5, Math.round(radialSegments));
  const r = Math.max(0.004, radius);

  const frames = curve.computeFrenetFrames(tSegs, false);
  const rings: MutableVec3[][] = [];

  for (let i = 0; i <= tSegs; i++) {
    const pt = curve.getPointAt(i / tSegs);
    const N = frames.normals[i];
    const B = frames.binormals[i];
    const ring: MutableVec3[] = [];
    for (let j = 0; j < rSegs; j++) {
      const a = (j / rSegs) * Math.PI * 2;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ring.push([
        qMm(pt.x + r * (cos * N.x + sin * B.x)),
        qMm(pt.y + r * (cos * N.y + sin * B.y)),
        qMm(pt.z + r * (cos * N.z + sin * B.z)),
      ]);
    }
    rings.push(ring);
  }

  return loftClosedSectionRings(name, rings, mat, opts);
}

/**
 * Builds an octagonal chamfer-beveled industrial CAD solid box (`size = [w, h, d]`)
 * with zero sharp zero-bevel primitive cube corners.
 */
export function buildChamferBox(
  name: string,
  size: Vec3,
  chamfer: number,
  mat: THREE.Material,
  opts?: TransformOpts
): THREE.Mesh {
  const hx = Math.max(0.005, size[0] * 0.5);
  const hy = Math.max(0.005, size[1] * 0.5);
  const hz = Math.max(0.005, size[2] * 0.5);
  const c = Math.max(0.001, Math.min(chamfer, hx * 0.45, hy * 0.45, hz * 0.45));

  const makeOctRing = (zVal: number, inset: number): Vec3[] => {
    const rx = Math.max(0.002, hx - inset);
    const ry = Math.max(0.002, hy - inset);
    const b = Math.min(c, rx * 0.48, ry * 0.48);
    return [
      [rx - b, ry, zVal],
      [-(rx - b), ry, zVal],
      [-rx, ry - b, zVal],
      [-rx, -(ry - b), zVal],
      [-(rx - b), -ry, zVal],
      [rx - b, -ry, zVal],
      [rx, -(ry - b), zVal],
      [rx, ry - b, zVal],
    ];
  };

  const rings: Vec3[][] = [
    makeOctRing(-hz, c * 0.65),
    makeOctRing(-hz + c, 0),
    makeOctRing(hz - c, 0),
    makeOctRing(hz, c * 0.65),
  ];

  return loftClosedSectionRings(name, rings, mat, opts);
}
