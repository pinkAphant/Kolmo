import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type {
  BuiltBodyRig,
  GarmentFabricId,
  GarmentLayerIndex,
  GarmentMetadata,
  GarmentPresetActionId,
} from '../../types/bodySchema';
import { buildAnatomicalGarmentBase, extractMaskedGarmentFromBody } from './garmentMasker';
import { quadMeshToBufferGeometry, subdivideQuadMeshToTarget } from './quadSubdivider';
import { FABRIC_BEND_STIFFNESS, LAYER_CLEARANCE_MM, runLayeredShrinkwrap } from './shrinkwrapSolver';
import { buildFilteredBodyTargetGeometry, type GarmentArmFilterMode } from './garmentTransfer';

function ensureFileReader(): void {
  if (typeof globalThis.FileReader === 'undefined' && typeof Blob !== 'undefined') {
    class PolyfillFileReader {
      result: ArrayBuffer | string | null = null;
      onloadend: (() => void) | null = null;
      readAsArrayBuffer(blob: Blob): void {
        blob.arrayBuffer().then((buf) => {
          this.result = buf;
          this.onloadend?.();
        });
      }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = PolyfillFileReader;
  }
}

/**
 * Exports a lossless standalone HD Garment `.glb` (or post-fit Game LOD `.glb`)
 * preserving exact geometry, UVs, PBR fabric material, and `extras.khrGarment`.
 */
export async function exportGarmentGlb(
  geometry: THREE.BufferGeometry,
  meta: GarmentMetadata,
  variant: 'hd-master' | 'game-lod' = 'hd-master'
): Promise<ArrayBuffer> {
  ensureFileReader();
  const scene = new THREE.Group();
  scene.name = `Garment_${meta.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  scene.userData.khrGarment = { ...meta, variant };

  const mat = new THREE.MeshStandardMaterial({
    name: `Mat_Garment_${meta.fabric}`,
    color: new THREE.Color(meta.colorHex),
    roughness: meta.fabric === 'spandex' ? 0.35 : meta.fabric === 'armor' ? 0.3 : 0.78,
    metalness: meta.fabric === 'armor' ? 0.65 : 0.04,
    side: THREE.DoubleSide,
  });

  // Strip skinning attributes for standalone static garment mesh export (weights re-transfer on fit)
  const cleanGeo = geometry.clone();
  cleanGeo.deleteAttribute('skinIndex');
  cleanGeo.deleteAttribute('skinWeight');

  const mesh = new THREE.Mesh(cleanGeo, mat);
  mesh.name = `${scene.name}_${variant}`;
  mesh.userData.khrGarment = { ...meta, variant };
  scene.add(mesh);

  const exporter = new GLTFExporter();
  try {
    const res = await exporter.parseAsync(scene, { binary: true, trs: true });
    if (!(res instanceof ArrayBuffer)) {
      throw new Error('GLTFExporter failed to emit binary garment GLB');
    }
    return res;
  } finally {
    cleanGeo.dispose();
    mat.dispose();
  }
}

export interface TailoredOutfitGlbResult {
  readonly buffer: ArrayBuffer;
  readonly fileName: string;
  readonly meta: GarmentMetadata;
  readonly minSignedClearanceMm: number;
}

const PRESET_DEFAULTS: Record<
  GarmentPresetActionId,
  {
    readonly name: string;
    readonly layerIndex: GarmentLayerIndex;
    readonly fabric: GarmentFabricId;
    readonly armFilter: GarmentArmFilterMode;
  }
> = {
  'preset-tank': { name: 'TankTop', layerIndex: 1, fabric: 'cotton', armFilter: 'exclude-all-arms' },
  'preset-crop-jacket': { name: 'CropJacket', layerIndex: 2, fabric: 'jacket', armFilter: 'exclude-lower-arms' },
  'preset-cargo-pants': { name: 'CargoPants', layerIndex: 1, fabric: 'denim', armFilter: 'exclude-all-arms' },
  'preset-denim-shorts': { name: 'DenimShorts', layerIndex: 1, fabric: 'denim', armFilter: 'exclude-all-arms' },
  'preset-vest': { name: 'TacticalVest', layerIndex: 2, fabric: 'armor', armFilter: 'exclude-all-arms' },
  'preset-top': { name: 'FittedTop', layerIndex: 1, fabric: 'spandex', armFilter: 'exclude-all-arms' },
  'preset-briefs': { name: 'BaseShorts', layerIndex: 0, fabric: 'spandex', armFilter: 'exclude-all-arms' },
};

function smoothGarmentBoundarySeams(geo: THREE.BufferGeometry, passes = 4): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
  const idx = geo.getIndex();
  if (!pos || !idx) return;
  const vCount = pos.count;
  const triCount = Math.floor(idx.count / 3);
  const edgeUseCount = new Map<number, number>();
  const allNeighbors: Array<Set<number>> = Array.from({ length: vCount }, () => new Set<number>());

  const edgeKey = (u: number, v: number) => (u < v ? u * 131072 + v : v * 131072 + u);
  for (let t = 0; t < triCount; t++) {
    const a = idx.getX(t * 3);
    const b = idx.getX(t * 3 + 1);
    const c = idx.getX(t * 3 + 2);
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const k = edgeKey(u, v);
      edgeUseCount.set(k, (edgeUseCount.get(k) ?? 0) + 1);
      allNeighbors[u]!.add(v);
      allNeighbors[v]!.add(u);
    }
  }

  const boundaryNeighbors: Array<number[]> = Array.from({ length: vCount }, () => []);
  for (let t = 0; t < triCount; t++) {
    const a = idx.getX(t * 3);
    const b = idx.getX(t * 3 + 1);
    const c = idx.getX(t * 3 + 2);
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      if ((edgeUseCount.get(edgeKey(u, v)) ?? 0) === 1) {
        if (!boundaryNeighbors[u]!.includes(v)) boundaryNeighbors[u]!.push(v);
        if (!boundaryNeighbors[v]!.includes(u)) boundaryNeighbors[v]!.push(u);
      }
    }
  }

  const scratch = new Float32Array(vCount * 3);
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < vCount; i++) {
      const bNb = boundaryNeighbors[i]!;
      if (bNb.length >= 2) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const n of bNb) {
          sx += pos.getX(n);
          sy += pos.getY(n);
          sz += pos.getZ(n);
        }
        const inv = 1 / bNb.length;
        scratch[i * 3] = THREE.MathUtils.lerp(pos.getX(i), sx * inv, 0.52);
        scratch[i * 3 + 1] = THREE.MathUtils.lerp(pos.getY(i), sy * inv, 0.52);
        scratch[i * 3 + 2] = THREE.MathUtils.lerp(pos.getZ(i), sz * inv, 0.52);
      } else {
        const nb = allNeighbors[i]!;
        if (nb.size > 0) {
          let sx = 0;
          let sy = 0;
          let sz = 0;
          for (const n of nb) {
            sx += pos.getX(n);
            sy += pos.getY(n);
            sz += pos.getZ(n);
          }
          const inv = 1 / nb.size;
          scratch[i * 3] = THREE.MathUtils.lerp(pos.getX(i), sx * inv, 0.44);
          scratch[i * 3 + 1] = THREE.MathUtils.lerp(pos.getY(i), sy * inv, 0.44);
          scratch[i * 3 + 2] = THREE.MathUtils.lerp(pos.getZ(i), sz * inv, 0.44);
        } else {
          scratch[i * 3] = pos.getX(i);
          scratch[i * 3 + 1] = pos.getY(i);
          scratch[i * 3 + 2] = pos.getZ(i);
        }
      }
    }
    for (let i = 0; i < vCount; i++) {
      pos.setXYZ(i, scratch[i * 3]!, scratch[i * 3 + 1]!, scratch[i * 3 + 2]!);
    }
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}

function buildTailoredShellFromBody(
  targetRig: BuiltBodyRig,
  preset: GarmentPresetActionId,
  clearanceMm: number
): THREE.BufferGeometry | null {
  const sm = targetRig.skinnedMesh;
  const bodyGeo = sm.geometry;
  const pos = bodyGeo.getAttribute('position');
  const si = bodyGeo.getAttribute('skinIndex');
  const sw = bodyGeo.getAttribute('skinWeight');
  if (!pos || pos.count < 100) return null;

  targetRig.root.updateMatrixWorld(true);
  const skel = sm.skeleton ?? targetRig.skeleton;
  const armBones = new Set<number>();
  const headNeckBones = new Set<number>();
  const lowerArmHandBones = new Set<number>();
  const footBones = new Set<number>();
  skel.bones.forEach((b, idx) => {
    if (/upperarm|lowerarm|forearm|hand|thumb|index|middle|ring|pinky|little/i.test(b.name)) armBones.add(idx);
    if (/lowerarm|forearm|hand|thumb|index|middle|ring|pinky|little/i.test(b.name)) lowerArmHandBones.add(idx);
    if (/head|eye|jaw|teeth|tongue|neck/i.test(b.name)) headNeckBones.add(idx);
    if (/foot|ball|toe/i.test(b.name)) footBones.add(idx);
  });

  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    box.expandByPoint(v);
  }
  const minY = Number.isFinite(box.min.y) ? box.min.y : 0;
  const spanY = Math.max(0.5, (Number.isFinite(box.max.y) ? box.max.y : 1.704) - minY);

  const mask = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = (y - minY) / spanY;
    const nx = x / spanY;
    const nz = z / spanY;

    let armW = 0;
    let lowerArmW = 0;
    let headW = 0;
    let footW = 0;
    if (si && sw) {
      for (let k = 0; k < 4; k++) {
        const bi = Math.round(si.getComponent(i, k));
        const bw = sw.getComponent(i, k);
        if (armBones.has(bi)) armW += bw;
        if (lowerArmHandBones.has(bi)) lowerArmW += bw;
        if (headNeckBones.has(bi)) headW += bw;
        if (footBones.has(bi)) footW += bw;
      }
    }
    if (headW > 0.22 || footW > 0.45) continue;

    let keep = false;
    if (preset === 'preset-crop-jacket') {
      // Open-front cropped bolero jacket with unbroken deltoid caps and fitted short sleeves
      const inHeight = ny >= 0.655 && ny <= 0.888;
      const inSleeveSpan = Math.abs(nx) <= 0.195 && lowerArmW < 0.25;
      const openFrontZip = nz > -0.01 && Math.abs(nx) < 0.026;
      const collarScoop = ny > 0.818 && Math.abs(nx) < 0.062;
      keep = inHeight && inSleeveSpan && !openFrontZip && !collarScoop;
    } else if (preset === 'preset-tank' || preset === 'preset-top') {
      const inHeight = ny >= 0.575 && ny <= 0.822;
      const torsoOnly = armW < 0.28 && Math.abs(nx) <= 0.118;
      const neckScoop = ny > 0.765 && Math.abs(nx) < 0.048;
      keep = inHeight && torsoOnly && !neckScoop;
    } else if (preset === 'preset-vest') {
      const inHeight = ny >= 0.585 && ny <= 0.832;
      const torsoOnly = armW < 0.24 && Math.abs(nx) <= 0.115;
      const vNeck = ny > 0.735 && nz > -0.01 && Math.abs(nx) < (ny - 0.72) * 0.52;
      keep = inHeight && torsoOnly && !vNeck;
    } else if (preset === 'preset-cargo-pants') {
      keep = ny >= 0.075 && ny <= 0.585 && armW < 0.1;
    } else if (preset === 'preset-denim-shorts') {
      keep = ny >= 0.405 && ny <= 0.575 && armW < 0.1;
    } else if (preset === 'preset-briefs') {
      keep = ny >= 0.465 && ny <= 0.565 && armW < 0.1;
    }

    if (keep) mask[i] = 1;
  }

  const extracted = extractMaskedGarmentFromBody(bodyGeo, mask, clearanceMm + 3.5);
  if (extracted) smoothGarmentBoundarySeams(extracted, 6);
  return extracted;
}

/**
 * Tailors and exports 1 standalone `[1,1,1]` SI-meter `outfit.glb` (`extras.khrGarment`) directly
 * over `targetRig.skinnedMesh` in 100% pure TypeScript/Three.js (`three-mesh-bvh` XPBD shrinkwrap,
 * zero Blender `bpy`, zero skin-zone hiding).
 */
export async function tailorStandaloneOutfitGlb(
  targetRig: BuiltBodyRig,
  preset: GarmentPresetActionId,
  opts?: { colorHex?: string; targetQuads?: number; shrinkRatio?: number }
): Promise<TailoredOutfitGlbResult> {
  const cfg = PRESET_DEFAULTS[preset];
  const heightM = targetRig.anthropometrics.heightM;
  const inflateMm = 10;
  const shrinkRatio = opts?.shrinkRatio ?? 0.96;
  const targetQuads = opts?.targetQuads ?? 1600;
  const colorHex = opts?.colorHex ?? '#2563eb';
  const clearanceMm = LAYER_CLEARANCE_MM[cfg.layerIndex];

  const extractedShell = buildTailoredShellFromBody(targetRig, preset, clearanceMm);
  let garmentGeo: THREE.BufferGeometry;
  let quadCount: number;
  if (extractedShell) {
    garmentGeo = extractedShell;
    const idx = garmentGeo.getIndex();
    quadCount = Math.max(1, Math.round((idx ? idx.count / 3 : garmentGeo.getAttribute('position').count / 3) * 0.5));
  } else {
    const baseQuad = buildAnatomicalGarmentBase(preset, heightM, inflateMm);
    const denseQuad = subdivideQuadMeshToTarget(baseQuad, targetQuads);
    quadCount = denseQuad.quads.length / 4;
    garmentGeo = quadMeshToBufferGeometry(denseQuad);
  }
  const filteredBody = buildFilteredBodyTargetGeometry(targetRig.skinnedMesh, cfg.armFilter);

  try {
    const sw = runLayeredShrinkwrap(garmentGeo, filteredBody, {
      layerIndex: cfg.layerIndex,
      fabric: cfg.fabric,
      shrinkRatio,
      clearanceMm,
      iterations: 12,
    });

    // Transform from `targetRig.skinnedMesh` local space into `targetRig.root` [1,1,1] SI world space
    targetRig.root.updateMatrixWorld(true);
    targetRig.skinnedMesh.updateWorldMatrix(true, false);
    const bodyMeshRelToRoot = new THREE.Matrix4()
      .copy(targetRig.root.matrixWorld)
      .invert()
      .multiply(targetRig.skinnedMesh.matrixWorld);
    const exportGeo = garmentGeo.clone();
    exportGeo.applyMatrix4(bodyMeshRelToRoot);
    exportGeo.computeVertexNormals();

    const meta: GarmentMetadata = {
      version: 1,
      id: `garment_${cfg.name.toLowerCase()}_${Date.now().toString(36)}`,
      name: cfg.name,
      layerIndex: cfg.layerIndex,
      fabric: cfg.fabric,
      clearanceMm,
      inflateMm,
      shrinkRatio,
      bendStiffness: FABRIC_BEND_STIFFNESS[cfg.fabric],
      thicknessMm: 2.0,
      quadCount,
      targetHeightM: heightM,
      canonicalPose: 'vrm1-apose',
      colorHex,
    };

    const buffer = await exportGarmentGlb(exportGeo, meta, 'hd-master');
    exportGeo.dispose();
    return {
      buffer,
      fileName: `${cfg.name}_${heightM.toFixed(2)}m.glb`,
      meta,
      minSignedClearanceMm: sw.minSignedClearanceMm,
    };
  } finally {
    garmentGeo.dispose();
    if (filteredBody !== targetRig.skinnedMesh.geometry) filteredBody.dispose();
  }
}
