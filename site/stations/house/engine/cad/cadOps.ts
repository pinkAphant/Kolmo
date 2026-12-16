import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { triangleCorners } from '@khr3/c12';

/**
 * Exact 0.2 mm integer vertex snap scale (5000 units per metre).
 * Guarantees shared vertices along 3.000 m C12 cyclotomic edges meet without cracks.
 */
const VERTEX_SNAP_PER_METRE = 5000;
const CREASE_ANGLE_RAD = (28 * Math.PI) / 180;
const CREASE_COS = Math.cos(CREASE_ANGLE_RAD);

const _tmpColor = new THREE.Color();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _nA = new THREE.Vector3();
const _nB = new THREE.Vector3();
const _rotMat = new THREE.Matrix4();
const _euler = new THREE.Euler();

/** Convert exact integer millimetres to SI metres. */
export function mm(millimetres: number): number {
  return Math.round(millimetres) * 0.001;
}

/** Quantize a coordinate to the 0.2 mm shared CAD vertex lattice. */
export function snapCoord(meters: number): number {
  const q = Math.round(meters * VERTEX_SNAP_PER_METRE) / VERTEX_SNAP_PER_METRE;
  return Object.is(q, -0) ? 0 : q;
}

/** Quantize an sRGB hex color to 15-bit RGB555 (5 bits per channel, 0..31) in linear space. */
export function rgb555Linear(hex: string | number, brightness = 1.0): [number, number, number] {
  _tmpColor.set(hex);
  const sr = Math.min(1, Math.max(0, _tmpColor.r * brightness));
  const sg = Math.min(1, Math.max(0, _tmpColor.g * brightness));
  const sb = Math.min(1, Math.max(0, _tmpColor.b * brightness));
  const q5 = (c: number) => Math.round(c * 31) / 31;
  _tmpColor.setRGB(q5(sr), q5(sg), q5(sb), THREE.SRGBColorSpace);
  return [_tmpColor.r, _tmpColor.g, _tmpColor.b];
}

export function snapGeometryPositions(geometry: THREE.BufferGeometry): void {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(
      i,
      snapCoord(pos.getX(i)),
      snapCoord(pos.getY(i)),
      snapCoord(pos.getZ(i)),
    );
  }
  pos.needsUpdate = true;
}

/**
 * Dominant-normal world-metre box UVs so procedural RGB555 grain textures
 * tile uniformly across extrusions, boxes, and triangular prisms.
 */
export function applyBoxUVs(geometry: THREE.BufferGeometry, metersPerTile = 1.0): void {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return;
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  const norm = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const invScale = 1 / Math.max(0.05, metersPerTile);
  const uvs = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(norm.getX(i));
    const ay = Math.abs(norm.getY(i));
    const az = Math.abs(norm.getZ(i));

    if (ay >= ax && ay >= az) {
      uvs[i * 2] = x * invScale;
      uvs[i * 2 + 1] = z * invScale;
    } else if (ax >= az) {
      uvs[i * 2] = z * invScale;
      uvs[i * 2 + 1] = y * invScale;
    } else {
      uvs[i * 2] = x * invScale;
      uvs[i * 2 + 1] = y * invScale;
    }
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

/**
 * Computes `_cadBary` per-triangle barycentric coordinates on a non-indexed geometry,
 * suppressing internal coplanar quad/triangulation diagonals via 0.2 mm spatial edge hashing.
 */
export function applyCadCreaseAttributes(
  geometry: THREE.BufferGeometry,
  creaseCos = CREASE_COS,
): void {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return;
  const triCount = Math.floor(pos.count / 3);
  const faceNormals = new Float32Array(triCount * 3);

  const vKey = (vi: number): string => {
    const qx = Math.round(pos.getX(vi) * VERTEX_SNAP_PER_METRE);
    const qy = Math.round(pos.getY(vi) * VERTEX_SNAP_PER_METRE);
    const qz = Math.round(pos.getZ(vi) * VERTEX_SNAP_PER_METRE);
    return `${qx},${qy},${qz}`;
  };

  const edgeKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

  interface HalfEdgeRef {
    tri: number;
    oppLocal: 0 | 1 | 2;
  }
  const edgeMap = new Map<string, HalfEdgeRef[]>();

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _vB.sub(_vA);
    _vC.sub(_vA);
    _nA.crossVectors(_vB, _vC);
    const len = _nA.length();
    if (len > 1e-10) _nA.multiplyScalar(1 / len);
    else _nA.set(0, 1, 0);

    faceNormals[t * 3] = _nA.x;
    faceNormals[t * 3 + 1] = _nA.y;
    faceNormals[t * 3 + 2] = _nA.z;

    const k0 = vKey(i0);
    const k1 = vKey(i1);
    const k2 = vKey(i2);

    // Opposite local vertex 0 is edge (1,2); opposite 1 is (2,0); opposite 2 is (0,1)
    const e0 = edgeKey(k1, k2);
    const e1 = edgeKey(k2, k0);
    const e2 = edgeKey(k0, k1);

    const pushEdge = (ek: string, oppLocal: 0 | 1 | 2) => {
      let list = edgeMap.get(ek);
      if (!list) {
        list = [];
        edgeMap.set(ek, list);
      }
      list.push({ tri: t, oppLocal });
    };
    pushEdge(e0, 0);
    pushEdge(e1, 1);
    pushEdge(e2, 2);
  }

  // Standard barycentric assignment: vertex 0 = (1,0,0), vertex 1 = (0,1,0), vertex 2 = (0,0,1)
  // Raising the opposite vertex's component to 2.0 suppresses smoothstep edge ink on smooth/coplanar diagonals.
  const bary = new Float32Array(pos.count * 3);
  for (let t = 0; t < triCount; t++) {
    const b0 = t * 9;
    bary[b0] = 1;
    bary[b0 + 1] = 0;
    bary[b0 + 2] = 0;
    bary[b0 + 3] = 0;
    bary[b0 + 4] = 1;
    bary[b0 + 5] = 0;
    bary[b0 + 6] = 0;
    bary[b0 + 7] = 0;
    bary[b0 + 8] = 1;
  }

  for (const refs of edgeMap.values()) {
    if (refs.length !== 2) continue;
    const [a, b] = refs;
    _nA.set(faceNormals[a.tri * 3], faceNormals[a.tri * 3 + 1], faceNormals[a.tri * 3 + 2]);
    _nB.set(faceNormals[b.tri * 3], faceNormals[b.tri * 3 + 1], faceNormals[b.tri * 3 + 2]);
    if (_nA.dot(_nB) >= creaseCos) {
      // Suppress internal coplanar diagonal on both sharing triangles by holding opposite component at 1.0
      for (let local = 0; local < 3; local++) {
        if (local !== a.oppLocal) {
          bary[(a.tri * 3 + local) * 3 + a.oppLocal] = 1.0;
        }
        if (local !== b.oppLocal) {
          bary[(b.tri * 3 + local) * 3 + b.oppLocal] = 1.0;
        }
      }
    }
  }

  geometry.setAttribute('_cadBary', new THREE.BufferAttribute(bary, 3));
}

export interface CadPartOptions {
  readonly uvTileM?: number;
  readonly creaseAngleRad?: number;
  /** Subtle vertical AO gradient [bottomFactor, topFactor] baked into RGB555 vertex colors. */
  readonly aoVertical?: readonly [number, number];
}

/**
 * Converts a solid primitive into a non-indexed, 0.2 mm vertex-snapped, creased-normal,
 * RGB555 vertex-colored CAD part ready for `mergeCadParts`.
 */
export function finalizeCadPart(
  raw: THREE.BufferGeometry,
  colorHex: string | number,
  options?: CadPartOptions,
): THREE.BufferGeometry {
  const creaseRad = options?.creaseAngleRad ?? CREASE_ANGLE_RAD;
  const creased = toCreasedNormals(raw, creaseRad);
  if (creased !== raw) raw.dispose();

  const geo = creased.index ? creased.toNonIndexed() : creased;
  if (geo !== creased) creased.dispose();

  snapGeometryPositions(geo);
  applyBoxUVs(geo, options?.uvTileM ?? 1.0);

  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const minY = bb ? bb.min.y : 0;
  const spanY = bb ? Math.max(0.02, bb.max.y - bb.min.y) : 1;
  const [aoBot, aoTop] = options?.aoVertical ?? [0.91, 1.04];

  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const tY = Math.min(1, Math.max(0, (pos.getY(i) - minY) / spanY));
    const ny = norm ? norm.getY(i) : 0;
    const shade = (aoBot + (aoTop - aoBot) * tY) * (ny < -0.6 ? 0.88 : ny > 0.6 ? 1.03 : 0.98);
    const [r, g, b] = rgb555Linear(colorHex, shade);
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  applyCadCreaseAttributes(geo, Math.cos(creaseRad));
  return geo;
}

/** Merge multiple finalized CAD parts into a single multi-colored BufferGeometry and dispose inputs. */
export function mergeCadParts(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const p of parts) {
    const pos = p.getAttribute('position');
    if (pos) totalVerts += pos.count;
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  const outCol = new Float32Array(totalVerts * 3);
  const outBary = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const p of parts) {
    const pos = p.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos || pos.count === 0) {
      p.dispose();
      continue;
    }
    const norm = p.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const uv = p.getAttribute('uv') as THREE.BufferAttribute | undefined;
    const col = p.getAttribute('color') as THREE.BufferAttribute | undefined;
    const bary = p.getAttribute('_cadBary') as THREE.BufferAttribute | undefined;

    outPos.set(pos.array as Float32Array, offset * 3);
    if (norm) outNorm.set(norm.array as Float32Array, offset * 3);
    if (uv) outUv.set(uv.array as Float32Array, offset * 2);
    if (col) outCol.set(col.array as Float32Array, offset * 3);
    else outCol.fill(1, offset * 3, (offset + pos.count) * 3);
    if (bary) outBary.set(bary.array as Float32Array, offset * 3);
    else outBary.fill(1, offset * 3, (offset + pos.count) * 3);

    offset += pos.count;
    p.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  merged.setAttribute('_cadBary', new THREE.BufferAttribute(outBary, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Returns a clean glTF 2.0 export clone with standard attributes (`POSITION`, `NORMAL`, `TEXCOORD_0`, `COLOR_0`),
 * stripping internal shader-only `_cadBary` attributes before binary `.glb` packing.
 */
export function cloneForCleanGltfExport(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const clone = source.clone();
  if (clone.getAttribute('_cadBary')) {
    clone.deleteAttribute('_cadBary');
  }
  return clone;
}

/** Re-attaches `_cadBary` onto loaded KHR bundle meshes so Walk mode renders full CAD crease ink. */
export function ensureSceneCadAttributes(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    if (!obj.geometry.getAttribute('_cadBary')) {
      if (obj.geometry.index) {
        const nonIdx = obj.geometry.toNonIndexed();
        obj.geometry.dispose();
        obj.geometry = nonIdx;
      }
      applyCadCreaseAttributes(obj.geometry);
    }
  });
}

export function cadBox(
  w: number,
  h: number,
  d: number,
  cx: number,
  cy: number,
  cz: number,
  colorHex: string | number,
  rot?: { rx?: number; ry?: number; rz?: number },
  options?: CadPartOptions,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rot && (rot.rx || rot.ry || rot.rz)) {
    _euler.set(rot.rx ?? 0, rot.ry ?? 0, rot.rz ?? 0, 'YXZ');
    _rotMat.makeRotationFromEuler(_euler);
    g.applyMatrix4(_rotMat);
  }
  g.translate(cx, cy, cz);
  return finalizeCadPart(g, colorHex, options);
}

export function cadCylinder(
  rTop: number,
  rBottom: number,
  height: number,
  radialSegments: number,
  cx: number,
  cy: number,
  cz: number,
  colorHex: string | number,
  rot?: { rx?: number; ry?: number; rz?: number },
  options?: CadPartOptions,
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBottom, height, radialSegments);
  if (rot && (rot.rx || rot.ry || rot.rz)) {
    _euler.set(rot.rx ?? 0, rot.ry ?? 0, rot.rz ?? 0, 'YXZ');
    _rotMat.makeRotationFromEuler(_euler);
    g.applyMatrix4(_rotMat);
  }
  g.translate(cx, cy, cz);
  return finalizeCadPart(g, colorHex, options);
}

/** Extrudes a 2D polygon `[u, v][]` along +Z `[0..depth]` then transforms into target CAD coordinates. */
export function cadExtrudePolygon(
  points2D: ReadonlyArray<readonly [number, number]>,
  depth: number,
  colorHex: string | number,
  transform?: (geo: THREE.BufferGeometry) => void,
  options?: CadPartOptions & { bevel?: number },
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  points2D.forEach(([u, v], idx) => {
    if (idx === 0) shape.moveTo(u, v);
    else shape.lineTo(u, v);
  });
  shape.closePath();

  const bevel = options?.bevel ?? 0;
  const g = new THREE.ExtrudeGeometry(shape, {
    steps: 1,
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
  });
  if (transform) transform(g);
  return finalizeCadPart(g, colorHex, options);
}

/** Ordered +Y-up equilateral C12 3.0m triangle corners in Three.js XZ plane. */
export function orderedC12TriangleXZ(insetM = 0): [[number, number], [number, number], [number, number]] {
  const c = triangleCorners();
  const ax = c[1][0] - c[0][0];
  const az = c[1][2] - c[0][2];
  const bx = c[2][0] - c[0][0];
  const bz = c[2][2] - c[0][2];
  const ccw = az * bx - ax * bz >= 0 ? [c[0], c[1], c[2]] : [c[0], c[2], c[1]];
  // Centroid is (0, 0); inset moves vertices radially along corner direction (apothem inset = insetM => corner inset = 2 * insetM)
  const scale = insetM === 0 ? 1 : Math.max(0.05, (0.8660254037844386 - insetM) / 0.8660254037844386);
  return [
    [ccw[0][0] * scale, ccw[0][2] * scale],
    [ccw[1][0] * scale, ccw[1][2] * scale],
    [ccw[2][0] * scale, ccw[2][2] * scale],
  ];
}

/**
 * Exact C12 equilateral triangular prism between `yBottom` and `yTop`, optionally tapered
 * (`bottomInsetM` flares or rakes the underside like a chined watercraft prow!).
 */
export function cadTriFrustum(
  yBottom: number,
  yTop: number,
  topInsetM: number,
  bottomInsetM: number,
  colorHex: string | number,
  options?: CadPartOptions,
): THREE.BufferGeometry {
  const top = orderedC12TriangleXZ(topInsetM);
  const bot = orderedC12TriangleXZ(bottomInsetM);

  // Ensure counter-clockwise winding when viewed from outside (+Y for top, -Y for bottom, outward normals on 3 sides)
  const verts: number[] = [];
  const pushTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
  ) => {
    verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  const t0: [number, number, number] = [top[0][0], yTop, top[0][1]];
  const t1: [number, number, number] = [top[1][0], yTop, top[1][1]];
  const t2: [number, number, number] = [top[2][0], yTop, top[2][1]];

  const b0: [number, number, number] = [bot[0][0], yBottom, bot[0][1]];
  const b1: [number, number, number] = [bot[1][0], yBottom, bot[1][1]];
  const b2: [number, number, number] = [bot[2][0], yBottom, bot[2][1]];

  // Check top normal +Y
  _vA.set(t1[0] - t0[0], 0, t1[2] - t0[2]);
  _vB.set(t2[0] - t0[0], 0, t2[2] - t0[2]);
  const topUp = _vA.clone().cross(_vB).y >= 0;

  if (topUp) {
    pushTri(t0, t1, t2);
    pushTri(b0, b2, b1);
    const pairs: Array<[[number, number, number], [number, number, number], [number, number, number], [number, number, number]]> = [
      [b0, b1, t1, t0],
      [b1, b2, t2, t1],
      [b2, b0, t0, t2],
    ];
    for (const [p0, p1, p2, p3] of pairs) {
      pushTri(p0, p1, p2);
      pushTri(p0, p2, p3);
    }
  } else {
    pushTri(t0, t2, t1);
    pushTri(b0, b1, b2);
    const pairs: Array<[[number, number, number], [number, number, number], [number, number, number], [number, number, number]]> = [
      [b1, b0, t0, t1],
      [b2, b1, t1, t2],
      [b0, b2, t2, t0],
    ];
    for (const [p0, p1, p2, p3] of pairs) {
      pushTri(p0, p1, p2);
      pushTri(p0, p2, p3);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts), 3));
  g.computeVertexNormals();
  return finalizeCadPart(g, colorHex, options);
}
