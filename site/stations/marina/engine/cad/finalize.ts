import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { snapGeometryToLattice, VERTEX_LATTICE_STEPS_PER_M } from "./lattice.js";
import { resolveCadOptions, type SharedCadOptions } from "./options.js";

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _nrm = new THREE.Vector3();

/**
 * Projects deterministic tri-planar world-space box UVs onto a BufferGeometry
 * so procedural RGB555 Bayer surface grain scales uniformly across all CAD parts.
 */
export function applyBoxUVs(geometry: THREE.BufferGeometry, tileSizeM = 0.48): THREE.BufferGeometry {
  const pos = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return geometry;
  const invTile = 1 / Math.max(0.04, tileSizeM);
  const uvs = new Float32Array(pos.count * 2);
  const nrmAttr = geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;

  if (!geometry.index) {
    const triCount = Math.floor(pos.count / 3);
    for (let t = 0; t < triCount; t += 1) {
      const i0 = t * 3;
      _vA.fromBufferAttribute(pos, i0);
      _vB.fromBufferAttribute(pos, i0 + 1);
      _vC.fromBufferAttribute(pos, i0 + 2);
      _e1.subVectors(_vB, _vA);
      _e2.subVectors(_vC, _vA);
      _nrm.crossVectors(_e1, _e2);
      const ax = Math.abs(_nrm.x);
      const ay = Math.abs(_nrm.y);
      const az = Math.abs(_nrm.z);
      for (let k = 0; k < 3; k += 1) {
        const vi = i0 + k;
        const x = pos.getX(vi);
        const y = pos.getY(vi);
        const z = pos.getZ(vi);
        if (ay >= ax && ay >= az) {
          uvs[vi * 2] = x * invTile;
          uvs[vi * 2 + 1] = z * invTile;
        } else if (ax >= ay && ax >= az) {
          uvs[vi * 2] = z * invTile;
          uvs[vi * 2 + 1] = y * invTile;
        } else {
          uvs[vi * 2] = x * invTile;
          uvs[vi * 2 + 1] = y * invTile;
        }
      }
    }
  } else {
    for (let i = 0; i < pos.count; i += 1) {
      const nx = nrmAttr ? Math.abs(nrmAttr.getX(i)) : 0;
      const ny = nrmAttr ? Math.abs(nrmAttr.getY(i)) : 1;
      const nz = nrmAttr ? Math.abs(nrmAttr.getZ(i)) : 0;
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (ny >= nx && ny >= nz) {
        uvs[i * 2] = x * invTile;
        uvs[i * 2 + 1] = z * invTile;
      } else if (nx >= ny && nx >= nz) {
        uvs[i * 2] = z * invTile;
        uvs[i * 2 + 1] = y * invTile;
      } else {
        uvs[i * 2] = x * invTile;
        uvs[i * 2 + 1] = y * invTile;
      }
    }
  }
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  return geometry;
}

/**
 * Computes non-indexed barycentric coordinates (`_cadBary`) and sharp-crease edge masks (`_cadEdge`)
 * so CAD materials draw an exact `1.0 px` `fwidth()` screen-space ink seam along true panel borders
 * and dihedral creases while suppressing coplanar internal quad diagonals.
 */
export function applyCadCreaseAttributes(
  rawGeo: THREE.BufferGeometry,
  edgeInkDeg = 18,
): THREE.BufferGeometry {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  if (geo !== rawGeo) rawGeo.dispose();
  snapGeometryToLattice(geo);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return geo;

  const triCount = Math.floor(pos.count / 3);
  const faceNormals = new Float32Array(triCount * 3);
  const vertKeys = new Array<string>(pos.count);
  const quant = (v: number): number => Math.round(v * VERTEX_LATTICE_STEPS_PER_M);
  for (let i = 0; i < pos.count; i += 1) {
    vertKeys[i] = `${quant(pos.getX(i))},${quant(pos.getY(i))},${quant(pos.getZ(i))}`;
  }

  const edgeTris = new Map<string, number[]>();
  const makeEdgeKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

  for (let t = 0; t < triCount; t += 1) {
    const i0 = t * 3;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _e1.subVectors(_vB, _vA);
    _e2.subVectors(_vC, _vA);
    _nrm.crossVectors(_e1, _e2);
    const len = _nrm.length();
    if (len > 1e-10) {
      faceNormals[t * 3] = _nrm.x / len;
      faceNormals[t * 3 + 1] = _nrm.y / len;
      faceNormals[t * 3 + 2] = _nrm.z / len;
    }
    const k0 = vertKeys[i0]!;
    const k1 = vertKeys[i1]!;
    const k2 = vertKeys[i2]!;
    for (const ek of [makeEdgeKey(k0, k1), makeEdgeKey(k1, k2), makeEdgeKey(k2, k0)]) {
      const list = edgeTris.get(ek);
      if (list) list.push(t);
      else edgeTris.set(ek, [t]);
    }
  }

  const cosThresh = Math.cos(THREE.MathUtils.degToRad(edgeInkDeg));
  const isCreaseEdge = (t: number, edgeKey: string): number => {
    const adj = edgeTris.get(edgeKey);
    if (!adj || adj.length !== 2) return 1;
    const other = adj[0] === t ? adj[1]! : adj[0]!;
    const dot =
      faceNormals[t * 3]! * faceNormals[other * 3]! +
      faceNormals[t * 3 + 1]! * faceNormals[other * 3 + 1]! +
      faceNormals[t * 3 + 2]! * faceNormals[other * 3 + 2]!;
    return dot < cosThresh ? 1 : 0;
  };

  const bary = new Float32Array(pos.count * 3);
  const edgeMask = new Float32Array(pos.count * 3);
  for (let t = 0; t < triCount; t += 1) {
    const i0 = t * 3;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    const k0 = vertKeys[i0]!;
    const k1 = vertKeys[i1]!;
    const k2 = vertKeys[i2]!;
    const m0 = isCreaseEdge(t, makeEdgeKey(k1, k2));
    const m1 = isCreaseEdge(t, makeEdgeKey(k2, k0));
    const m2 = isCreaseEdge(t, makeEdgeKey(k0, k1));
    bary[i0 * 3] = 1;
    bary[i1 * 3 + 1] = 1;
    bary[i2 * 3 + 2] = 1;
    for (const vi of [i0, i1, i2]) {
      edgeMask[vi * 3] = m0;
      edgeMask[vi * 3 + 1] = m1;
      edgeMask[vi * 3 + 2] = m2;
    }
  }
  geo.setAttribute("_cadBary", new THREE.BufferAttribute(bary, 3));
  geo.setAttribute("_cadEdge", new THREE.BufferAttribute(edgeMask, 3));
  return geo;
}

function pruneDegenerateSnappedTriangles(rawGeo: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  const pos = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return geo;
  const triCount = Math.floor(pos.count / 3);
  let keepCount = 0;
  const keep = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t += 1) {
    const i0 = t * 3;
    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i0 + 1);
    _vC.fromBufferAttribute(pos, i0 + 2);
    _e1.subVectors(_vB, _vA);
    _e2.subVectors(_vC, _vA);
    if (_nrm.crossVectors(_e1, _e2).lengthSq() > 1e-18) {
      keep[t] = 1;
      keepCount += 1;
    }
  }
  if (keepCount === triCount) return geo;
  const outPos = new Float32Array(keepCount * 9);
  const uv = geo.getAttribute("uv") as THREE.BufferAttribute | undefined;
  const outUv = uv ? new Float32Array(keepCount * 6) : null;
  let w = 0;
  for (let t = 0; t < triCount; t += 1) {
    if (!keep[t]) continue;
    const src = t * 3;
    for (let k = 0; k < 3; k += 1) {
      outPos[w * 3] = pos.getX(src + k);
      outPos[w * 3 + 1] = pos.getY(src + k);
      outPos[w * 3 + 2] = pos.getZ(src + k);
      if (outUv && uv) {
        outUv[w * 2] = uv.getX(src + k);
        outUv[w * 2 + 1] = uv.getY(src + k);
      }
      w += 1;
    }
  }
  const clean = new THREE.BufferGeometry();
  clean.setAttribute("position", new THREE.BufferAttribute(outPos, 3));
  if (outUv) clean.setAttribute("uv", new THREE.BufferAttribute(outUv, 2));
  if (geo !== rawGeo) geo.dispose();
  return clean;
}

export function finalizeCadGeometry(
  rawGeo: THREE.BufferGeometry,
  options?: SharedCadOptions,
): THREE.BufferGeometry {
  const opts = resolveCadOptions(options);
  if (opts.rotate) {
    if (opts.rotate[0] !== 0) rawGeo.rotateX(opts.rotate[0]);
    if (opts.rotate[1] !== 0) rawGeo.rotateY(opts.rotate[1]);
    if (opts.rotate[2] !== 0) rawGeo.rotateZ(opts.rotate[2]);
  }
  if (opts.translate && (opts.translate[0] !== 0 || opts.translate[1] !== 0 || opts.translate[2] !== 0)) {
    rawGeo.translate(opts.translate[0], opts.translate[1], opts.translate[2]);
  }
  snapGeometryToLattice(rawGeo);
  const pruned = pruneDegenerateSnappedTriangles(rawGeo);
  if (pruned !== rawGeo) rawGeo.dispose();

  let geo: THREE.BufferGeometry;
  if (opts.flatShading) {
    geo = pruned.index ? pruned.toNonIndexed() : pruned;
    if (geo !== pruned) pruned.dispose();
    snapGeometryToLattice(geo);
    geo.computeVertexNormals();
  } else {
    const creased = toCreasedNormals(pruned, THREE.MathUtils.degToRad(opts.creaseDeg));
    if (creased !== pruned) pruned.dispose();
    geo = snapGeometryToLattice(creased);
  }

  if (opts.forceBoxUVs || !geo.getAttribute("uv")) {
    applyBoxUVs(geo, opts.uvTileM);
  }
  geo = applyCadCreaseAttributes(geo, opts.edgeInkDeg);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Prepares a cloned root hierarchy for clean standard glTF 2.0 export without internal shader attributes. */
export function prepareRootForGltfExport(root: THREE.Object3D): THREE.BufferGeometry[] {
  const tempGeometries: THREE.BufferGeometry[] = [];
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !(obj.geometry instanceof THREE.BufferGeometry)) return;
    const cloned = obj.geometry.clone();
    cloned.deleteAttribute("_cadBary");
    cloned.deleteAttribute("_cadEdge");
    if (!cloned.getAttribute("normal")) cloned.computeVertexNormals();
    obj.geometry = cloned;
    tempGeometries.push(cloned);
  });
  return tempGeometries;
}
