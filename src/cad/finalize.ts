import * as THREE from 'three';
import { mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { snapGeometryToLattice, VERTEX_LATTICE_STEPS_PER_M } from './lattice.ts';
import { applyBoxUVs, applyCadCreaseAttributes } from './ops.ts';
import { resolveCadOptions, type SharedCadOptions } from './options.ts';

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _nrm = new THREE.Vector3();

function pruneDegenerateSnappedTriangles(rawGeo: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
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

  const clean = new THREE.BufferGeometry();
  const outVertCount = keepCount * 3;
  for (const [attrName, rawAttr] of Object.entries(geo.attributes)) {
    const attr = rawAttr as THREE.BufferAttribute;
    const itemSize = attr.itemSize;
    const ArrayCtor = attr.array.constructor as new (length: number) => THREE.TypedArray;
    const outArr = new ArrayCtor(outVertCount * itemSize);
    const srcArr = attr.array as THREE.TypedArray;
    let w = 0;
    for (let t = 0; t < triCount; t += 1) {
      if (!keep[t]) continue;
      const srcBase = t * 3 * itemSize;
      const dstBase = w * 3 * itemSize;
      for (let k = 0; k < 3 * itemSize; k += 1) {
        outArr[dstBase + k] = srcArr[srcBase + k]!;
      }
      w += 1;
    }
    clean.setAttribute(attrName, new THREE.BufferAttribute(outArr, itemSize, attr.normalized));
  }
  if (geo !== rawGeo) geo.dispose();
  return clean;
}

/**
 * Lattice-snapped CAD geometry finisher (Marina / modular CAD pipeline):
 * - Applies optional `rotate` and `translate` transforms
 * - Snaps vertices onto the exact IEEE-754 dyadic integer sub-lattice (`1/1024 m`)
 * - Prunes degenerate snapped triangles
 * - Computes flat non-indexed face normals or `toCreasedNormals`
 * - Applies tri-planar box UVs (`applyBoxUVs`) and `_cadBary` / `_cadEdge` crease attributes
 */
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
  if (opts.skipFinalize) {
    if (opts.snapToLattice) {
      snapGeometryToLattice(rawGeo);
    }
    return rawGeo;
  }
  if (opts.snapToLattice) {
    snapGeometryToLattice(rawGeo);
  }
  const pruned = pruneDegenerateSnappedTriangles(rawGeo);
  if (pruned !== rawGeo) rawGeo.dispose();

  let geo: THREE.BufferGeometry;
  if (opts.flatShading) {
    geo = pruned.index ? pruned.toNonIndexed() : pruned;
    if (geo !== pruned) pruned.dispose();
    if (opts.snapToLattice) {
      snapGeometryToLattice(geo);
    }
    geo.computeVertexNormals();
  } else {
    const creased = toCreasedNormals(pruned, THREE.MathUtils.degToRad(opts.creaseDeg));
    if (creased !== pruned) pruned.dispose();
    geo = opts.snapToLattice ? snapGeometryToLattice(creased) : creased;
  }

  if (opts.forceBoxUVs || !geo.getAttribute('uv')) {
    applyBoxUVs(geo, opts.uvTileM);
  }
  if (opts.sharedVertices || opts.edgeInkDeg <= 0) {
    const welded = weldSharedVertices(geo);
    if (welded !== geo) geo.dispose();
    geo = welded;
  } else if (opts.snapToLattice) {
    snapGeometryToLattice(geo);
    geo = applyCadCreaseAttributes(geo, opts.edgeInkDeg, VERTEX_LATTICE_STEPS_PER_M);
  } else {
    geo = applyCadCreaseAttributes(geo, opts.edgeInkDeg);
  }
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Welds duplicate vertices with identical attributes into a compact indexed shared-vertex `BufferGeometry`.
 * Preserves position, normal, UV, color, and skinning attributes while reducing GPU and `.glb` vertex counts.
 */
export function weldSharedVertices(
  rawGeo: THREE.BufferGeometry,
  tolerance = 1e-5,
): THREE.BufferGeometry {
  if (rawGeo.index) return rawGeo;
  const pos = rawGeo.getAttribute('position');
  if (!pos || pos.count < 3) return rawGeo;
  const welded = mergeVertices(rawGeo, tolerance);
  welded.computeBoundingBox();
  welded.computeBoundingSphere();
  return welded;
}

/** Prepares a cloned root hierarchy for compact shared-vertex glTF 2.0 export without internal shader attributes. */
export function prepareRootForGltfExport(root: THREE.Object3D): THREE.BufferGeometry[] {
  const tempGeometries: THREE.BufferGeometry[] = [];
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !(obj.geometry instanceof THREE.BufferGeometry)) return;
    const cloned = obj.geometry.clone();
    cloned.deleteAttribute('_cadBary');
    cloned.deleteAttribute('_cadEdge');
    if (!cloned.getAttribute('normal')) cloned.computeVertexNormals();
    const welded = weldSharedVertices(cloned);
    if (welded !== cloned) cloned.dispose();
    obj.geometry = welded;
    tempGeometries.push(welded);
  });
  return tempGeometries;
}
