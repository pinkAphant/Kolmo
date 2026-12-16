import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Download, Link2, Link2Off, RotateCcw, UserRoundCheck } from 'lucide-react';
import * as THREE from 'three';
import {
  DEFAULT_KOLMO_BODY_RECIPE,
  compileKolmoBodyGlb,
  type KolmoBodyRecipe,
  type KolmoHomologousTemplate,
} from '../engine/people/kolmoBodyCompiler';
import {
  resolveKolmoBodyRecipe,
  smoothBand,
} from '../engine/people/kolmoHomologousTemplate';
import { loadKolmoHomologousTemplate } from '../engine/sampleAssets';
import { triggerBinaryDownload } from '../engine/bodyExporter';
import { useBodyStore } from '../store/useBodyStore';
import type { BuiltBodyRig, VrmHumanoidBoneName } from '../types/bodySchema';

type NumericRecipeKey = Exclude<keyof KolmoBodyRecipe, 'schema' | 'linkChestLR'>;

interface SliderSpec {
  readonly key: NumericRecipeKey;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit: 'm' | '%' | '×';
}

const FRAME_AND_STATURE_SLIDERS: readonly SliderSpec[] = [
  { key: 'heightM', label: 'Height', min: 1.35, max: 2.15, step: 0.01, unit: 'm' },
  { key: 'frameBlend', label: 'Frame', min: 0, max: 1, step: 0.01, unit: '%' },
];

const PROPORTION_SLIDERS: readonly SliderSpec[] = [
  { key: 'shoulderWidth', label: 'Shoulders', min: 0.78, max: 1.30, step: 0.01, unit: '×' },
  { key: 'waistGirth', label: 'Waist', min: 0.78, max: 1.38, step: 0.01, unit: '×' },
  { key: 'hipWidth', label: 'Hips / Pelvis', min: 0.78, max: 1.35, step: 0.01, unit: '×' },
  { key: 'muscle', label: 'Muscle / Bulk', min: 0.78, max: 1.45, step: 0.01, unit: '×' },
  { key: 'armLength', label: 'Arm Reach', min: 0.88, max: 1.15, step: 0.01, unit: '×' },
  { key: 'legLength', label: 'Leg Ratio', min: 0.90, max: 1.12, step: 0.01, unit: '×' },
];

function formatVal(val: number, unit: SliderSpec['unit']): string {
  if (unit === 'm') return `${val.toFixed(2)}m`;
  if (unit === '%') return `${Math.round(val * 100)}%`;
  return `${val.toFixed(2)}×`;
}

export interface CustomRigMorphCache {
  readonly rig: BuiltBodyRig;
  readonly baseHeightM: number;
  readonly boneNames: readonly string[];
  readonly boneRestNormWorld: Float32Array;
  readonly boneRestLocalQuat: Float32Array;
  readonly meshes: ReadonlyArray<{
    readonly mesh: THREE.SkinnedMesh;
    readonly restNormWorldPos: Float32Array;
    readonly leftChestMask: Float32Array;
    readonly rightChestMask: Float32Array;
    readonly torsoMask: Float32Array;
    readonly armWeight: Float32Array;
    readonly dominantBoneIdx: Uint16Array;
  }>;
}

const _v = new THREE.Vector3();
const _invMesh = new THREE.Matrix4();
const _parentWorld = new THREE.Vector3();
const _parentQuatInv = new THREE.Quaternion();
const _localPos = new THREE.Vector3();

export function captureCustomRigMorphCache(rig: BuiltBodyRig): CustomRigMorphCache {
  rig.root.updateMatrixWorld(true);
  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  rig.root.traverse((obj) => {
    const sm = obj as THREE.SkinnedMesh;
    if (sm.isSkinnedMesh && !obj.name.startsWith('Skinned_') && !obj.name.startsWith('Wardrobe_')) {
      skinnedMeshes.push(sm);
    }
  });
  if (skinnedMeshes.length === 0 && rig.skinnedMesh) skinnedMeshes.push(rig.skinnedMesh);

  const skel = rig.skeleton;
  const boneCount = skel.bones.length;
  const boneNames = skel.bones.map((b) => b.name);
  const roleByIdx = new Map<number, VrmHumanoidBoneName>();
  for (const [role, bObj] of Object.entries(rig.bones) as Array<[VrmHumanoidBoneName, THREE.Bone | undefined]>) {
    if (!bObj) continue;
    const idx = skel.bones.indexOf(bObj);
    if (idx >= 0) roleByIdx.set(idx, role);
  }

  const box = new THREE.Box3();
  for (const sm of skinnedMeshes) {
    const pos = sm.geometry.getAttribute('position');
    if (!pos) continue;
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(sm.matrixWorld);
      box.expandByPoint(_v);
    }
  }
  const baseMinY = Number.isFinite(box.min.y) ? box.min.y : 0;
  const baseHeightM = Math.max(0.4, (Number.isFinite(box.max.y) ? box.max.y : 1.75) - baseMinY);

  const boneRestNormWorld = new Float32Array(boneCount * 3);
  const boneRestLocalQuat = new Float32Array(boneCount * 4);
  for (let b = 0; b < boneCount; b++) {
    const bone = skel.bones[b];
    bone.getWorldPosition(_v);
    boneRestNormWorld[b * 3] = _v.x / baseHeightM;
    boneRestNormWorld[b * 3 + 1] = (_v.y - baseMinY) / baseHeightM;
    boneRestNormWorld[b * 3 + 2] = _v.z / baseHeightM;
    boneRestLocalQuat[b * 4] = bone.quaternion.x;
    boneRestLocalQuat[b * 4 + 1] = bone.quaternion.y;
    boneRestLocalQuat[b * 4 + 2] = bone.quaternion.z;
    boneRestLocalQuat[b * 4 + 3] = bone.quaternion.w;
  }

  const armBoneIndices = new Set<number>();
  for (let b = 0; b < boneCount; b++) {
    const lbl = `${boneNames[b]} ${roleByIdx.get(b) ?? ''}`;
    if (/upperarm|lowerarm|forearm|hand|thumb|index|middle|ring|pinky|little/i.test(lbl)) armBoneIndices.add(b);
  }

  const chestBone = rig.bones.chest ?? rig.bones.upperChest ?? rig.bones.spine;
  const neckBone = rig.bones.neck ?? rig.bones.head;
  const chestNormY = chestBone ? (chestBone.getWorldPosition(_v).y - baseMinY) / baseHeightM : 0.72;
  const neckNormY = neckBone ? (neckBone.getWorldPosition(_v).y - baseMinY) / baseHeightM : 0.84;

  const meshes = skinnedMeshes.map((sm) => {
    const pos = sm.geometry.getAttribute('position') as THREE.BufferAttribute;
    const si = sm.geometry.getAttribute('skinIndex');
    const sw = sm.geometry.getAttribute('skinWeight');
    const vCount = pos.count;
    const restNormWorldPos = new Float32Array(vCount * 3);
    const leftChestMask = new Float32Array(vCount);
    const rightChestMask = new Float32Array(vCount);
    const torsoMask = new Float32Array(vCount);
    const armWeight = new Float32Array(vCount);
    const dominantBoneIdx = new Uint16Array(vCount);

    for (let i = 0; i < vCount; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(sm.matrixWorld);
      const nx = _v.x / baseHeightM;
      const ny = (_v.y - baseMinY) / baseHeightM;
      const nz = _v.z / baseHeightM;
      restNormWorldPos[i * 3] = nx;
      restNormWorldPos[i * 3 + 1] = ny;
      restNormWorldPos[i * 3 + 2] = nz;

      let bestB = 0;
      let bestW = -1;
      let armW = 0;
      for (let k = 0; k < 4; k++) {
        const bi = si ? Math.round(si.getComponent(i, k)) : 0;
        const bw = sw ? sw.getComponent(i, k) : k === 0 ? 1 : 0;
        if (bw > bestW) { bestW = bw; bestB = bi; }
        if (armBoneIndices.has(bi)) armW += bw;
      }
      dominantBoneIdx[i] = bestB;
      armWeight[i] = Math.min(1, armW);
      const torsoOnly = 1 - THREE.MathUtils.clamp(armW * 2.2, 0, 1);
      torsoMask[i] = torsoOnly;

      const chestLo = Math.max(0.58, chestNormY - 0.085);
      const chestHi = Math.min(0.87, neckNormY - 0.015);
      if (torsoOnly > 1e-3 && ny > chestLo && ny < chestHi && nz > -0.015 && Math.abs(nx) < 0.16) {
        const wy = smoothBand(ny, chestLo, chestLo + 0.05) * (1 - smoothBand(ny, chestHi - 0.045, chestHi));
        const wz = smoothBand(nz, -0.008, 0.036);
        const wxOuter = 1 - smoothBand(Math.abs(nx), 0.115, 0.155);
        const env = torsoOnly * wy * wz * wxOuter;
        leftChestMask[i] = env * smoothBand(nx, -0.012, 0.014);
        rightChestMask[i] = env * (1 - smoothBand(nx, -0.014, 0.012));
      }
    }
    return { mesh: sm, restNormWorldPos, leftChestMask, rightChestMask, torsoMask, armWeight, dominantBoneIdx };
  });

  return { rig, baseHeightM, boneNames, boneRestNormWorld, boneRestLocalQuat, meshes };
}

export function applyCustomRigMorph(cache: CustomRigMorphCache, rawRecipe: Partial<KolmoBodyRecipe>): void {
  const r = resolveKolmoBodyRecipe(rawRecipe);
  const { rig } = cache;
  const skel = rig.skeleton;
  const boneCount = skel.bones.length;
  if (boneCount !== cache.boneNames.length) return;

  const h = r.heightM;
  const legSplitY = 0.50;
  const legDelta = (r.legLength - 1) * legSplitY;
  const mapNormY = (ny: number) =>
    ny <= legSplitY
      ? ny * r.legLength
      : legSplitY + legDelta + (ny - legSplitY) * Math.max(0.65, (1 - (legSplitY + legDelta)) / (1 - legSplitY));

  const frameDelta = (r.frameBlend - 0.5) * 2.0;
  const effShoulder = r.shoulderWidth * (1 - frameDelta * 0.055);
  const effHip = r.hipWidth * (1 + frameDelta * 0.065);
  const effWaist = r.waistGirth * (1 - frameDelta * 0.035);

  let shoulderPivotX = 0.095;
  for (let b = 0; b < boneCount; b++) {
    if (/upperarm/i.test(cache.boneNames[b])) {
      shoulderPivotX = Math.max(0.05, Math.abs(cache.boneRestNormWorld[b * 3]));
      break;
    }
  }

  const boneWorld = new Float32Array(boneCount * 3);
  for (let b = 0; b < boneCount; b++) {
    const name = cache.boneNames[b];
    let nx = cache.boneRestNormWorld[b * 3];
    const ny = mapNormY(cache.boneRestNormWorld[b * 3 + 1]);
    const nz = cache.boneRestNormWorld[b * 3 + 2];
    if (/clavicle|shoulder|upperarm|lowerarm|forearm|hand|thumb|index|middle|ring|pinky|little/i.test(name)) {
      const sign = nx >= 0 ? 1 : -1;
      const absX = Math.abs(nx);
      nx = absX <= shoulderPivotX + 1e-4
        ? nx * effShoulder
        : sign * (shoulderPivotX * effShoulder + (absX - shoulderPivotX) * r.armLength);
    } else if (/thigh|upperleg|upleg|calf|shin|lowerleg|foot|ball|toe/i.test(name)) {
      nx *= 1 + (effHip - 1) * 0.55;
    }
    boneWorld[b * 3] = nx * h;
    boneWorld[b * 3 + 1] = ny * h;
    boneWorld[b * 3 + 2] = nz * h;
  }

  for (let b = 0; b < boneCount; b++) {
    const bone = skel.bones[b];
    bone.quaternion.set(
      cache.boneRestLocalQuat[b * 4],
      cache.boneRestLocalQuat[b * 4 + 1],
      cache.boneRestLocalQuat[b * 4 + 2],
      cache.boneRestLocalQuat[b * 4 + 3]
    );
    bone.scale.set(1, 1, 1);
  }
  rig.root.updateMatrixWorld(true);

  for (let b = 0; b < boneCount; b++) {
    const bone = skel.bones[b];
    _localPos.set(boneWorld[b * 3], boneWorld[b * 3 + 1], boneWorld[b * 3 + 2]);
    if (bone.parent) {
      bone.parent.updateWorldMatrix(true, false);
      bone.parent.getWorldPosition(_parentWorld);
      bone.parent.getWorldQuaternion(_parentQuatInv).invert();
      _localPos.sub(_parentWorld).applyQuaternion(_parentQuatInv);
    }
    bone.position.copy(_localPos);
    bone.updateMatrixWorld(true);
  }

  const chestDeltaL = r.chestLeft - 0.5;
  const chestDeltaR = r.chestRight - 0.5;

  for (const field of cache.meshes) {
    const sm = field.mesh;
    const isEye = /eye|cornea|lash|teeth|tongue/i.test(sm.name);
    sm.updateWorldMatrix(true, false);
    _invMesh.copy(sm.matrixWorld).invert();
    const posAttr = sm.geometry.getAttribute('position') as THREE.BufferAttribute;

    for (let i = 0; i < posAttr.count; i++) {
      const i3 = i * 3;
      let nx = field.restNormWorldPos[i3];
      let ny = mapNormY(field.restNormWorldPos[i3 + 1]);
      let nz = field.restNormWorldPos[i3 + 2];

      if (!isEye) {
        const cDelta = field.leftChestMask[i] * chestDeltaL + field.rightChestMask[i] * chestDeltaR;
        if (Math.abs(cDelta) > 1e-4) {
          const zPush = cDelta >= 0 ? cDelta * 0.036 : cDelta * 0.044;
          nz = cDelta < 0 ? Math.max(0.012, nz + zPush) : nz + zPush;
          if (cDelta > 0) {
            ny -= cDelta * 0.006;
            nx += Math.sign(nx) * cDelta * 0.007;
          }
        }
        const torsoW = field.torsoMask[i];
        const armW = field.armWeight[i];
        const shoulderBand = smoothBand(ny, 0.72, 0.80) * (1 - smoothBand(ny, 0.85, 0.90));
        if (armW > 0.15) {
          const sign = nx >= 0 ? 1 : -1;
          const absX = Math.abs(nx);
          const reachX = absX <= shoulderPivotX
            ? nx * effShoulder
            : sign * (shoulderPivotX * effShoulder + (absX - shoulderPivotX) * r.armLength);
          nx = THREE.MathUtils.lerp(nx, reachX, armW);
        } else if (shoulderBand > 1e-3) {
          nx *= 1 + (effShoulder - 1) * shoulderBand * torsoW;
        }
        const waistBand = smoothBand(ny, 0.54, 0.61) * (1 - smoothBand(ny, 0.67, 0.74)) * torsoW;
        if (waistBand > 1e-3) {
          nx *= 1 + (effWaist - 1) * waistBand;
          nz *= 1 + (effWaist - 1) * 0.82 * waistBand;
        }
        const hipBand = smoothBand(ny, 0.42, 0.50) * (1 - smoothBand(ny, 0.57, 0.63)) * torsoW;
        if (hipBand > 1e-3) {
          nx *= 1 + (effHip - 1) * hipBand;
          nz *= 1 + (effHip - 1) * (nz < 0 ? 0.95 : 0.5) * hipBand;
        }
      }

      let wx = nx * h;
      let wy = ny * h;
      let wz = nz * h;

      if (!isEye && Math.abs(r.muscle - 1) > 1e-3) {
        const dom = field.dominantBoneIdx[i];
        const bName = cache.boneNames[dom] ?? '';
        if (!/head|eye|jaw|neck|thumb|index|middle|ring|pinky|little|foot|ball|toe/i.test(bName)) {
          const bx = boneWorld[dom * 3];
          const by = boneWorld[dom * 3 + 1];
          const bz = boneWorld[dom * 3 + 2];
          const isArm = /upperarm|lowerarm|forearm|hand/i.test(bName);
          const isLeg = /thigh|upperleg|upleg|calf|shin|lowerleg/i.test(bName);
          const mul = isArm || isLeg ? r.muscle - 1 : (r.muscle - 1) * 0.42;
          if (isArm) {
            wy = by + (wy - by) * (1 + mul);
            wz = bz + (wz - bz) * (1 + mul);
          } else {
            wx = bx + (wx - bx) * (1 + mul);
            wz = bz + (wz - bz) * (1 + mul);
          }
        }
      }

      _v.set(wx, wy, wz).applyMatrix4(_invMesh);
      posAttr.setXYZ(i, _v.x, _v.y, _v.z);
    }
    posAttr.needsUpdate = true;
    sm.geometry.computeVertexNormals();
    sm.geometry.computeBoundingBox();
    sm.geometry.computeBoundingSphere();
  }

  rig.root.updateMatrixWorld(true);
  skel.calculateInverses();
  for (const field of cache.meshes) field.mesh.bind(skel, field.mesh.matrixWorld);
}

export interface KolmogorovPeoplePanelProps {
  readonly activeRig?: BuiltBodyRig | null;
}

export function KolmogorovPeoplePanel(_props: KolmogorovPeoplePanelProps) {
  const { recipe, uploadedBody } = useBodyStore(
    useShallow((s) => ({
      recipe: s.kolmoBodyRecipe,
      uploadedBody: s.uploadedBody,
    }))
  );
  const {
    patchKolmoBodyRecipe,
    resetKolmoBodyRecipe,
    patchAnthropometrics,
    setUploadedBody,
    setStatusToast,
  } = useBodyStore.getState();

  const [busy, setBusy] = useState<'compile' | 'download' | null>(null);
  const templateRef = useRef<KolmoHomologousTemplate | null>(null);
  const isHomologousActive =
    uploadedBody?.presetId === 'kolmo-female' ||
    uploadedBody?.presetId === 'kolmo-male' ||
    uploadedBody?.presetId === 'kolmo-recipe';

  useEffect(() => {
    let cancelled = false;
    loadKolmoHomologousTemplate()
      .then((tmpl) => {
        if (!cancelled) templateRef.current = tmpl;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const compileAndCommit = async (mode: 'compile' | 'download') => {
    if (busy) return;
    setBusy(mode);
    try {
      const tmpl = templateRef.current ?? (await loadKolmoHomologousTemplate());
      templateRef.current = tmpl;
      const { buffer, recipe: resolved, triangleCount, boneCount } = await compileKolmoBodyGlb(recipe, tmpl);
      const fileName = `KolmoBody_${resolved.heightM.toFixed(2)}m.glb`;

      if (mode === 'compile') {
        patchAnthropometrics({
          heightM: resolved.heightM,
          scaleMultiplier: 1.0,
          shoulderScale: resolved.shoulderWidth,
          limbThickness: resolved.muscle,
        });
        setUploadedBody({
          name: fileName,
          ext: 'glb',
          buffer,
          uploadedAt: Date.now(),
          presetId: 'kolmo-recipe',
          kolmoRecipe: resolved,
        });
        setStatusToast({
          tone: 'ok',
          message: `Baked ${triangleCount.toLocaleString()}-tri body (${boneCount} bones + 10 finger sockets).`,
        });
      } else {
        triggerBinaryDownload(buffer, fileName);
        setStatusToast({ tone: 'ok', message: `Downloaded ${fileName}.` });
      }
    } catch (error) {
      setStatusToast({
        tone: 'error',
        message: `Body compiler failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-2.5 pb-3 border-b border-[var(--border-hairline)]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
          Proportions &amp; Contour
        </span>
        <button
          type="button"
          onClick={() => resetKolmoBodyRecipe()}
          title="Reset proportions to neutral 1.75m"
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
        >
          <RotateCcw className="w-2.5 h-2.5" />
          <span>Reset</span>
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1 text-[10px] font-medium">
        <button
          type="button"
          onClick={() =>
            patchKolmoBodyRecipe({
              ...DEFAULT_KOLMO_BODY_RECIPE,
              heightM: 1.7,
              frameBlend: 1.0,
              chestLeft: 1.0,
              chestRight: 1.0,
              linkChestLR: true,
            })
          }
          className="px-1.5 py-1 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--accent-signal)] cursor-pointer"
        >
          Femme
        </button>
        <button
          type="button"
          onClick={() =>
            patchKolmoBodyRecipe({
              ...DEFAULT_KOLMO_BODY_RECIPE,
              heightM: 1.76,
              frameBlend: 0.55,
              chestLeft: 0.0,
              chestRight: 0.0,
              linkChestLR: true,
            })
          }
          className="px-1.5 py-1 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--accent-signal)] cursor-pointer"
        >
          Enby / Flat
        </button>
        <button
          type="button"
          onClick={() =>
            patchKolmoBodyRecipe({
              ...DEFAULT_KOLMO_BODY_RECIPE,
              heightM: 1.83,
              frameBlend: 0.0,
              chestLeft: 0.0,
              chestRight: 0.0,
              linkChestLR: true,
            })
          }
          className="px-1.5 py-1 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)] text-[var(--ink-primary)] hover:border-[var(--accent-signal)] cursor-pointer"
        >
          Masc
        </button>
      </div>

      <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 font-mono text-[10px] tabular-nums">
        {FRAME_AND_STATURE_SLIDERS.map((s) => (
          <label key={s.key} className="space-y-0.5">
            <span className="flex justify-between gap-1 text-[var(--ink-muted)]">
              <span>{s.label}</span>
              <span className="text-[var(--ink-primary)]">{formatVal(recipe[s.key], s.unit)}</span>
            </span>
            <input
              type="range"
              min={s.min}
              max={s.max}
              step={s.step}
              value={recipe[s.key]}
              onChange={(e) => patchKolmoBodyRecipe({ [s.key]: Number.parseFloat(e.target.value) })}
              className="w-full"
            />
          </label>
        ))}
      </div>

      <div className="p-2 rounded bg-[var(--surface-canvas)] border border-[var(--border-hairline)] space-y-1.5 font-mono text-[10px] tabular-nums">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--ink-primary)] font-sans font-medium text-[10px]">
            Chest Contour (0% = Flat Closure)
          </span>
          <button
            type="button"
            onClick={() => patchKolmoBodyRecipe({ linkChestLR: !recipe.linkChestLR })}
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-sans cursor-pointer ${
              recipe.linkChestLR
                ? 'border-[var(--border-hairline)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                : 'border-[var(--accent-signal)] text-[var(--accent-signal)] bg-[var(--surface-control)]'
            }`}
          >
            {recipe.linkChestLR ? <Link2 className="w-2.5 h-2.5" /> : <Link2Off className="w-2.5 h-2.5" />}
            <span>{recipe.linkChestLR ? 'L+R Linked' : 'Unilateral L/R'}</span>
          </button>
        </div>

        {recipe.linkChestLR ? (
          <label className="block space-y-0.5">
            <span className="flex justify-between text-[var(--ink-muted)]">
              <span>Volume</span>
              <span className="text-[var(--ink-primary)]">{Math.round(recipe.chestLeft * 100)}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={1.35}
              step={0.01}
              value={recipe.chestLeft}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                patchKolmoBodyRecipe({ chestLeft: v, chestRight: v });
              }}
              className="w-full"
            />
          </label>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-0.5">
              <span className="flex justify-between text-[var(--ink-muted)]">
                <span>Left</span>
                <span className="text-[var(--ink-primary)]">{Math.round(recipe.chestLeft * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1.35}
                step={0.01}
                value={recipe.chestLeft}
                onChange={(e) => patchKolmoBodyRecipe({ chestLeft: Number.parseFloat(e.target.value) })}
                className="w-full"
              />
            </label>
            <label className="space-y-0.5">
              <span className="flex justify-between text-[var(--ink-muted)]">
                <span>Right</span>
                <span className="text-[var(--ink-primary)]">{Math.round(recipe.chestRight * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1.35}
                step={0.01}
                value={recipe.chestRight}
                onChange={(e) => patchKolmoBodyRecipe({ chestRight: Number.parseFloat(e.target.value) })}
                className="w-full"
              />
            </label>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 font-mono text-[10px] tabular-nums">
        {PROPORTION_SLIDERS.map((s) => (
          <label key={s.key} className="space-y-0.5">
            <span className="flex justify-between gap-1 text-[var(--ink-muted)]">
              <span>{s.label}</span>
              <span className="text-[var(--ink-primary)]">{formatVal(recipe[s.key], s.unit)}</span>
            </span>
            <input
              type="range"
              min={s.min}
              max={s.max}
              step={s.step}
              value={recipe[s.key]}
              onChange={(e) => patchKolmoBodyRecipe({ [s.key]: Number.parseFloat(e.target.value) })}
              className="w-full"
            />
          </label>
        ))}
      </div>

      {isHomologousActive && (
        <div className="flex gap-1.5 pt-0.5">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void compileAndCommit('compile')}
            className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded text-[11px] font-semibold bg-[var(--accent-signal)] text-[var(--surface-canvas)] disabled:opacity-50 cursor-pointer"
          >
            <UserRoundCheck className="w-3.5 h-3.5" />
            <span>{busy === 'compile' ? 'Baking…' : 'Bake Recipe → GLB'}</span>
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void compileAndCommit('download')}
            title="Download baked .GLB"
            className="px-2.5 py-1.5 rounded border border-[var(--border-hairline)] bg-[var(--surface-control)] text-[var(--ink-primary)] hover:border-[var(--accent-signal)] disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </section>
  );
}
